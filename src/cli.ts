#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadNotices } from './client/load.ts'
import { parseComposerIgnores } from './lockfile/composer.ts'
import { BINARY_BUN_LOCKFILE_MESSAGE, parseLockfile } from './lockfile/index.ts'
import { match } from './match/match.ts'
import { packageManagerOf, SOURCES } from './project/project.ts'
import type { MatchResult, Severity } from './types.ts'

const USAGE = `Usage: bote check [dir] [options]

  --url <url>         Bote server, defaults to $BOTE_URL or https://bote.knecht.works
  --fail-on <level>   Exit with 1 from this severity: critical, high, moderate, low (default high)
  --signals <mode>    Release signals to show: high, all, none (default high)
  --cache-dir <dir>   Keep downloaded notices between runs
  --json              Print the result as JSON`

const failLevels: Record<string, Severity[]> = {
  critical: ['critical'],
  high: ['critical', 'high', 'unknown'],
  moderate: ['critical', 'high', 'unknown', 'moderate'],
  low: ['critical', 'high', 'unknown', 'moderate', 'low'],
}

function printText(result: MatchResult): void {
  for (const finding of result.findings) {
    const fix = finding.fixedVersion ? `update to ${finding.fixedVersion}` : 'no fix version known'
    const marks = [finding.status === 'affected' ? null : finding.status, finding.dev ? 'dev' : null, finding.kind === 'release_signal' ? 'release signal' : null].filter(Boolean)
    console.log(`${finding.severity.toUpperCase().padEnd(8)} ${finding.package}@${finding.installedVersion}  ${finding.title}`)
    console.log(`         ${finding.id}  ${fix}${marks.length > 0 ? `  [${marks.join(', ')}]` : ''}  ${finding.url}`)
  }
  for (const skipped of result.skipped) console.log(`SKIPPED  ${skipped.package}@${skipped.version}  ${skipped.reason}`)
  if (result.suppressedSignals > 0) console.log(`${result.suppressedSignals} low rated release signals hidden, show them with --signals all`)
  console.log(`${result.findings.length} findings, ${result.skipped.length} skipped`)
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'url': { type: 'string' },
      'fail-on': { type: 'string', default: 'high' },
      'signals': { type: 'string', default: 'high' },
      'cache-dir': { type: 'string' },
      'json': { type: 'boolean', default: false },
      'help': { type: 'boolean', default: false },
    },
  })
  const failOn = failLevels[values['fail-on']]
  const signals = values.signals
  if (values.help || positionals[0] !== 'check' || !failOn || (signals !== 'high' && signals !== 'all' && signals !== 'none')) {
    console.error(USAGE)
    return values.help ? 0 : 2
  }

  const directory = positionals[1] ?? '.'
  const packageJson = join(directory, 'package.json')
  const preferred = existsSync(packageJson) ? packageManagerOf(readFileSync(packageJson, 'utf8')) : null
  const ordered = [...SOURCES.filter(s => s.manager === preferred), ...SOURCES.filter(s => s.manager !== preferred)]
  const lockfiles: string[] = []
  const seen = new Set<string>()
  for (const source of ordered) {
    if (seen.has(source.ecosystem)) continue
    const path = join(directory, source.lockfile)
    if (!existsSync(path)) continue
    seen.add(source.ecosystem)
    lockfiles.push(path)
  }
  if (lockfiles.length === 0) {
    if (existsSync(join(directory, 'bun.lockb'))) throw new Error(BINARY_BUN_LOCKFILE_MESSAGE)
    throw new Error(`No composer.lock, package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock found in ${directory}`)
  }
  const packages = lockfiles.flatMap(path => parseLockfile(path, readFileSync(path, 'utf8')))
  const composerJson = join(directory, 'composer.json')
  const ignoreIds = existsSync(composerJson) ? parseComposerIgnores(readFileSync(composerJson, 'utf8')) : []

  const notices = await loadNotices({
    ...(values.url ? { baseUrl: values.url } : {}),
    ...(values['cache-dir'] ? { cacheDir: values['cache-dir'] } : {}),
  })
  const result = match(packages, notices, { ignoreIds, signals })

  if (values.json) console.log(JSON.stringify(result, null, 2))
  else printText(result)
  return result.findings.some(finding => finding.status !== 'ignored' && failOn.includes(finding.severity)) ? 1 : 0
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 2
  },
)
