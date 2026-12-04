// Freezes a real project into test/fixtures/plans/<name>.<composer|npm|pnpm|yarn>.json.gz: its packages, the registry releases
// and notices the planner reads, and what the package manager itself says is possible. Reads the project only; the
// package managers run on copies in a temporary directory. Packages from private repositories and those of the agency get invented names.
//
//   node scripts/record-plan-fixture.ts <project dir> <fixture name> [out dir]
//   RECORD_ONLY=npm,pnpm,yarn records only those lockfiles.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { loadNotices } from '../src/client/load.ts'
import { parseLockfile } from '../src/lockfile/index.ts'
import { descriptorName } from '../src/lockfile/yarn.ts'
import { satisfies } from '../src/constraint/index.ts'
import { match } from '../src/match/match.ts'
import { parseManifest } from '../src/plan/manifest.ts'
import { planUpdates } from '../src/plan/plan.ts'
import { loadVersions } from '../src/plan/versions.ts'
import type { Release } from '../src/plan/versions.ts'
import type { Ecosystem, InstalledPackage, Notice } from '../src/types.ts'
import { compareVersions, isComparableVersion, isStableVersion } from '../src/version/index.ts'

// fixable maps each fixed version to whether anything installs it; 'removed' when Composer or npm get there only by
// dropping the package or one that requires it, null when it could not tell.
export type PlanTruth = { plainCloses: string[]; fixable: Record<string, boolean | 'removed' | null> }
export type PlanFixture = {
  ecosystem: Ecosystem
  packages: InstalledPackage[]
  roots: Record<string, string>
  platform: Record<string, string>
  registry: Record<string, Release[]>
  notices: Notice[]
  truth: Record<string, PlanTruth>
}

const run = promisify(execFile)
const [source, name, outDir] = process.argv.slice(2)
if (!source || !name) throw new Error('Usage: node scripts/record-plan-fixture.ts <project dir> <fixture name> [out dir]')
const project = resolve(source)
const read = (file: string) => existsSync(join(project, file)) ? readFileSync(join(project, file), 'utf8') : null
const key = (p: { name: string; version: string }) => `${p.name}@${p.version}`

async function record(lockName: string): Promise<PlanFixture | null> {
  const ecosystem: Ecosystem = lockName === 'composer.lock' ? 'Packagist' : 'npm'
  const manifestName = ecosystem === 'npm' ? 'package.json' : 'composer.json'
  const lock = read(lockName)
  const manifestContent = read(manifestName)
  if (!lock || !manifestContent) return null

  const packages = parseLockfile(lockName, lock)
  const manifest = parseManifest(manifestName, manifestContent)
  const ddev = read('.ddev/config.yaml')?.match(/^php_version:\s*["']?([\d.]+)/m)?.[1]
  // Without a pinned PHP, take the newest one that the project and everything locked run on.
  const php = ddev ? `${ddev}.99` : ecosystem === 'Packagist' ? newestPhp(manifestContent, lock) : undefined
  const platform = { ...manifest.platform, ...(!manifest.platform.php && ecosystem === 'Packagist' ? { php } : {}) }
  const names = new Set(packages.map(p => p.name))
  const notices = (await loadNotices({ ecosystems: [ecosystem] })).filter(n => n.affected.some(a => names.has(a.name)))

  const fetched = new Map<string, Release[]>()
  const versions = async (n: string) => {
    for (let attempt = 1; !fetched.has(n); attempt++) {
      try {
        fetched.set(n, await loadVersions(ecosystem, n))
      }
      catch (error) {
        if (attempt === 5) throw error
        await new Promise(done => setTimeout(done, attempt * 2000))
      }
    }
    return fetched.get(n)!
  }
  const dev = ecosystem === 'npm' ? undefined : false
  await planUpdates(ecosystem, packages, notices, { roots: manifest.requires, platform, versions, dev })

  const findings = match(packages.filter(p => ecosystem === 'npm' || !p.dev), notices).findings.filter(f => f.status !== 'ignored')
  const vulnerable = Map.groupBy(findings, f => `${f.package}@${f.installedVersion}`)
  const targets = new Map([...vulnerable].flatMap(([k, list]) => {
    const fixes = [...new Set(list.map(f => f.fixedVersion).filter(v => v !== null))].toSorted((a, b) => compareVersions(ecosystem, b, a))
    return fixes.length ? [[k, fixes] as const] : []
  }))

  // Releases the planner may look at after a change, not only those it looks at today.
  const ancestors = new Set<string>()
  const pending = [...vulnerable.values()].map(list => list[0]!.package)
  for (let n = pending.pop(); n; n = pending.pop()) {
    if (ancestors.has(n)) continue
    ancestors.add(n)
    for (const p of packages) if (p.requires?.[n] !== undefined) pending.push(p.name)
  }
  const wanted = ecosystem === 'npm' ? ancestors : names
  const missing = [...wanted].filter(n => !fetched.has(n))
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let n = missing.pop(); n; n = missing.pop()) await versions(n)
  }))

  const truth = ecosystem === 'npm'
    ? await npmTruth(lockName, packages, lock, manifestContent, vulnerable, targets, notices, ancestors).catch((error: unknown) => {
      console.warn(`update of ${lockName} failed, no fixture: ${String(error).slice(0, 300)}`)
      return null
    })
    : await composerTruth(lock, manifestContent, platform.php, vulnerable, targets, notices)
  if (!truth) return null

  const minimum = new Map<string, string>()
  for (const p of packages) {
    if (!isComparableVersion(ecosystem, p.version)) continue
    const current = minimum.get(p.name)
    if (!current || compareVersions(ecosystem, p.version, current) < 0) minimum.set(p.name, p.version)
  }
  const replaced = new Set(packages.flatMap(p => Object.keys(p.replaces ?? {})))
  const registry: Record<string, Release[]> = {}
  for (const [n, list] of fetched) {
    if (list.length === 0) continue
    const floor = minimum.get(n)
    const stable = list.filter(r => isComparableVersion(ecosystem, r.version) && isStableVersion(ecosystem, r.version))
    // Composer may move a package down, so keep the newest release of every older minor.
    const latestOfMinor = new Map<string, Release>()
    for (const r of stable) {
      const minor = r.version.replace(/^v/, '').split('.').slice(0, 2).join('.')
      const kept = latestOfMinor.get(minor)
      if (!kept || compareVersions(ecosystem, r.version, kept.version) > 0) latestOfMinor.set(minor, r)
    }
    const older = new Set(ecosystem === 'Packagist' ? latestOfMinor.values() : [])
    registry[n] = stable
      .filter(r => !floor || compareVersions(ecosystem, r.version, floor) >= 0 || older.has(r))
      .map(r => ({
        version: r.version,
        requires: Object.fromEntries(Object.entries(r.requires).filter(([d]) => names.has(d) || replaced.has(d))),
        ...(r.conflicts ? { conflicts: Object.fromEntries(Object.entries(r.conflicts).filter(([d]) => names.has(d) || replaced.has(d))) } : {}),
        ...(r.platform && Object.keys(r.platform).length ? { platform: r.platform } : {}),
      }))
  }

  const rename = new Map<string, string>()
  for (const p of packages) {
    if (rename.has(p.name) || (!/fredmansky/i.test(p.name) && (await versions(p.name)).length > 0)) continue
    rename.set(p.name, ecosystem === 'npm' ? `acme-package-${rename.size + 1}` : `acme/package-${rename.size + 1}`)
  }
  const anonymous = (n: string) => rename.get(n) ?? n
  // A private package's git or hosted source names where it lives.
  const hosted = (n: string, range: string) => rename.has(n) && /^[a-z+]+:/.test(range) && !range.startsWith('npm:') ? `git+https://example.com/${anonymous(n)}.git` : range
  const renameKeys = (entries: Record<string, string>) => Object.fromEntries(Object.entries(entries).map(([k, v]) => [anonymous(k), hosted(k, v)]))
  const anonymousKey = (k: string) => {
    const at = k.lastIndexOf('@')
    return `${anonymous(k.slice(0, at))}${k.slice(at)}`
  }

  return {
    ecosystem,
    packages: packages.map(p => ({
      ...p,
      name: anonymous(p.name),
      // A private package's own version and branch names say nothing the planner needs.
      version: rename.has(p.name) && !isComparableVersion(ecosystem, p.version) ? 'dev-main' : p.version,
      requires: renameKeys(p.requires ?? {}),
      ...(p.replaces ? { replaces: renameKeys(p.replaces) } : {}),
      ...(p.conflicts ? { conflicts: renameKeys(p.conflicts) } : {}),
    })),
    roots: renameKeys(manifest.requires),
    platform,
    registry: Object.fromEntries(Object.entries(registry).map(([n, list]) => [anonymous(n), list.map(r => ({ ...r, requires: renameKeys(r.requires), ...(r.conflicts ? { conflicts: renameKeys(r.conflicts) } : {}) }))])),
    // Only what matching reads; titles and sources would only make the file bigger.
    notices: notices.map(n => ({
      ...n,
      related: [],
      title: '',
      url: '',
      sources: [],
      affected: n.affected.map(a => ({ ...a, name: anonymous(a.name), affectedText: '' })),
    })),
    truth: Object.fromEntries(Object.entries(truth).map(([k, v]) => [anonymousKey(k), v])),
  }
}

function newestPhp(manifestContent: string, lock: string) {
  const json = JSON.parse(manifestContent) as { require?: Record<string, string> }
  const locked = lock.startsWith('{') ? JSON.parse(lock) as { 'packages'?: { require?: Record<string, string> }[]; 'packages-dev'?: { require?: Record<string, string> }[] } : {}
  const constraints = [json.require?.php, ...[...locked.packages ?? [], ...locked['packages-dev'] ?? []].map(p => p.require?.php)].filter(c => c !== undefined)
  const versions = ['8.5', '8.4', '8.3', '8.2', '8.1', '8.0', '7.4', '7.3', '7.2', '7.1', '7.0', '5.6'].map(v => `${v}.99`)
  return versions.find(v => constraints.every(c => satisfies('Packagist', v, c) !== false)) ?? '8.3.99'
}

const closedIds = (before: { id: string; fixedVersion: string | null }[], after: Set<string>) =>
  before.filter(f => f.fixedVersion !== null && !after.has(f.id)).map(f => f.id)

async function composer(dir: string, args: string[]) {
  try {
    const { stdout, stderr } = await run('composer', ['update', '--dry-run', '--no-scripts', '--no-plugins', '--no-audit', '--no-interaction', '--no-progress', '--ignore-platform-req=ext-*', ...args], { cwd: dir, maxBuffer: 64 << 20, timeout: 600_000 })
    return { ok: true, infeasible: false, output: stdout + stderr }
  }
  catch (error) {
    const output = `${(error as { stdout?: string }).stdout ?? ''}${(error as { stderr?: string }).stderr ?? ''}`
    return { ok: false, infeasible: /could not be resolved/i.test(output), output }
  }
}
const upgrades = (output: string) => new Map([...output.matchAll(/(?:Upgrading|Downgrading) (\S+) \((\S+) => (\S+)\)/g)].map(m => [m[1]!.toLowerCase(), m[3]!]))

async function composerTruth(lock: string, manifestContent: string, php: string | undefined, vulnerable: Map<string, ReturnType<typeof match>['findings']>, targets: Map<string, string[]>, notices: Notice[]) {
  const base = JSON.parse(manifestContent)
  // Composer 2.10 refuses vulnerable releases, and roave/security-advisories only lists conflicts: neither is what is asked here.
  base.config = { ...base.config, 'platform': { ...base.config?.platform, ...(php ? { php } : {}) }, 'audit': { ...base.config?.audit, 'block-insecure': false } }
  for (const section of ['require', 'require-dev']) delete base[section]?.['roave/security-advisories']
  for (const repo of Array.isArray(base.repositories) ? base.repositories : Object.values(base.repositories ?? {})) {
    const entry = repo as { type?: string; url?: string }
    if (entry.type === 'path' && entry.url) entry.url = resolve(project, entry.url)
  }
  const lockedPackages = parseLockfile('composer.lock', lock)
  const locked = new Map(lockedPackages.map(p => [p.name, p.version]))
  const requirersOf = (n: string) => lockedPackages.filter(p => p.requires?.[n] !== undefined).map(p => p.name)
  const workdir = (variant: string, edit: (json: Record<string, Record<string, string>>) => void) => {
    const dir = mkdtempSync(join(tmpdir(), `bote-${variant}-`))
    const json = structuredClone(base)
    edit(json)
    writeFileSync(join(dir, 'composer.json'), JSON.stringify(json, null, 2))
    writeFileSync(join(dir, 'composer.lock'), lock)
    return dir
  }

  const plain = await composer(workdir('plain', () => {}), [])
  if (!plain.ok) console.warn(`plain composer update failed:\n${plain.output.slice(0, 2000)}`)
  const reached = upgrades(plain.output)
  const plainRemoved = new Set([...plain.output.matchAll(/Removing (\S+) \(/g)].map(m => m[1]!.toLowerCase()))
  // Whether any release of anything allows the fix: every root may move past its constraint.
  const loose = workdir('loose', (json) => {
    for (const section of [json.require, json['require-dev']]) {
      for (const n of Object.keys(section ?? {})) {
        const version = locked.get(n.toLowerCase())
        if (n.includes('/') && version && isComparableVersion('Packagist', version)) section![n] = `>=${version}`
      }
    }
  })

  const truth: Record<string, PlanTruth> = {}
  const queue = [...targets]
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const [k, versions] = item
      const before = vulnerable.get(k)!
      const n = before[0]!.package
      const version = reached.get(n)
      const after = new Set(plainRemoved.has(n) ? [] : version ? match([{ ecosystem: 'Packagist', name: n, version, dev: false }], notices).findings.map(f => f.id) : before.map(f => f.id))
      truth[k] = { plainCloses: plain.ok ? closedIds(before, after) : [], fixable: {} }
      // Like the planner, a lower fixed version counts when the higher ones are out of reach.
      for (const target of versions) {
        const attempt = await composer(loose, ['--with', `${n}:>=${target}`])
        // Composer may get there only by dropping the package or one that requires it, which the planner never suggests.
        const dropped = new Set([...attempt.output.matchAll(/Removing (\S+) \(/g)].map(m => m[1]!.toLowerCase()))
        const removed = attempt.ok && (dropped.has(n) || requirersOf(n).some(r => dropped.has(r)))
        truth[k].fixable[target] = removed ? 'removed' : attempt.ok ? true : attempt.infeasible ? false : null
        console.log(`${k} -> ${target}: plain ${version ?? '-'}, fixable ${truth[k].fixable[target]}`)
        if (attempt.ok) break
      }
    }
  }))
  // Parallel runs share Composer's cache and now and then fail on it: a no is only a no when it holds up on its own.
  for (const [k, entry] of Object.entries(truth)) {
    const n = vulnerable.get(k)![0]!.package
    for (const [target, fixable] of Object.entries(entry.fixable)) {
      if (fixable !== false) continue
      const again = await composer(loose, ['--with', `${n}:>=${target}`])
      entry.fixable[target] = again.ok ? true : again.infeasible ? false : null
    }
  }
  return truth
}

// What each package manager runs to update everything within the ranges, without touching package.json.
async function updateLock(dir: string, lockName: string, lock: string, manifestContent: string, refresh: Set<string>) {
  const options = { cwd: dir, maxBuffer: 64 << 20, timeout: 900_000, env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', COREPACK_ENABLE_STRICT: '0', npm_config_manage_package_manager_versions: 'false' } }
  if (lockName === 'package-lock.json') {
    const update = (extra: string[]) => run('npm', ['update', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', ...extra], options)
    // Projects with peer conflicts only ever install with --legacy-peer-deps.
    await update([]).catch((error: { stderr?: string }) => /ERESOLVE/.test(error.stderr ?? '') ? update(['--legacy-peer-deps']) : Promise.reject(error))
  }
  else if (lockName === 'pnpm-lock.yaml') {
    const importers = lock.split(/^importers:$/m)[1]?.split(/^\S/m)[0]?.match(/^ {2}\S.*:$/gm) ?? []
    if (importers.length > 1) throw new Error('workspace projects need their packages')
    // A project's engines may ask for a newer pnpm than the one installed here.
    const pinned = (JSON.parse(manifestContent) as { packageManager?: string }).packageManager?.match(/^pnpm@(\d+\.\d+\.\d+)/)?.[1]
    await run(pinned ? 'corepack' : 'pnpm', [...pinned ? [`pnpm@${pinned}`] : [], 'update', '--lockfile-only', '--ignore-scripts'], options)
  }
  else {
    // yarn keeps a locked package as long as it fits, so the entries of the vulnerable ones go and get resolved again.
    const kept = lock.split(/(?:\r?\n){2,}/).filter(block => !block.split(/\r?\n/)[0]!.split(/,\s*/).some(descriptor => refresh.has(descriptorName(descriptor.replace(/^"|"?:?$/g, '')) ?? '')))
    writeFileSync(join(dir, lockName), `${kept.join('\n\n')}\n`)
    const berry = /^__metadata:/m.test(lock)
    const pinned = (JSON.parse(manifestContent) as { packageManager?: string }).packageManager?.match(/^yarn@(\d+\.\d+\.\d+)/)?.[1]
    const yarn = `yarn@${pinned && pinned.startsWith('1.') !== berry ? pinned : berry ? '4.9.2' : '1.22.22'}`
    await run('corepack', berry ? [yarn, 'install', '--mode=update-lockfile'] : [yarn, 'install', '--ignore-scripts', '--ignore-engines', '--non-interactive'], options)
  }
  return readFileSync(join(dir, lockName), 'utf8')
}

async function npmTruth(lockName: string, packages: InstalledPackage[], lock: string, manifestContent: string, vulnerable: Map<string, ReturnType<typeof match>['findings']>, targets: Map<string, string[]>, notices: Notice[], ancestors: Set<string>) {
  const updated = async (manifest: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'bote-npm-'))
    writeFileSync(join(dir, 'package.json'), manifest)
    writeFileSync(join(dir, lockName), lock)
    // The plan may raise a requirer within its range too, which yarn does only when that one is resolved again as well.
    const content = await updateLock(dir, lockName, lock, manifest, ancestors).finally(() => rmSync(dir, { recursive: true, force: true }))
    // Every lockfile records the ranges of the project, so it stays the same only when the package manager gave up without
    // saying so (pnpm 10 on some peer trees).
    if (manifest !== manifestContent && content === lock) throw new Error('the lockfile was not written')
    return parseLockfile(lockName, content)
  }
  const after = await updated(manifestContent)
  // Whether any release of anything allows the fix: every dependency of the project may move past its range.
  const json = JSON.parse(manifestContent) as Record<string, Record<string, string> | undefined>
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [n, range] of Object.entries(json[section] ?? {})) {
      const copy = packages.find(p => p.name === n && satisfies('npm', p.version, range) === true)
      if (copy && isComparableVersion('npm', copy.version)) json[section]![n] = `>=${copy.version}`
    }
  }
  const loose = await updated(JSON.stringify(json, null, 2)).catch((error: unknown) => {
    console.warn(`loose update failed: ${String(error).slice(0, 300)}`)
    return null
  })

  // The copies that took the place of k; older copies that were there before keep their own issues, and none left means k is gone.
  const isNew = (p: InstalledPackage) => !packages.some(q => key(q) === key(p))
  const successors = (list: InstalledPackage[], k: string, n: string, version: string) => {
    if (list.some(p => key(p) === k)) return null
    const copies = list.filter(p => p.name === n && (isNew(p) || compareVersions('npm', p.version, version) >= 0))
    const fresh = copies.filter(p => isNew(p) && compareVersions('npm', p.version, version) >= 0)
    return fresh.length > 0 ? fresh : copies
  }
  const truth: Record<string, PlanTruth> = {}
  for (const [k, versions] of targets) {
    const before = vulnerable.get(k)!
    const n = before[0]!.package
    const version = before[0]!.installedVersion
    const plain = successors(after, k, n, version)
    const open = new Set(plain ? match(plain, notices).findings.map(f => f.id) : before.map(f => f.id))
    const requirers = packages.filter(p => p.requires?.[n] !== undefined && satisfies('npm', version, p.requires[n]!) !== false)
    const removedIn = (list: InstalledPackage[]) => !list.some(p => key(p) === k) && (!list.some(p => p.name === n) || requirers.some(r => !list.some(p => p.name === r.name)))
    const reached = loose && successors(loose, k, n, version)
    truth[k] = {
      plainCloses: closedIds(before, open),
      fixable: Object.fromEntries(versions.map(target => [target,
        loose === null ? (removedIn(after) ? 'removed' : null)
        : removedIn(loose) || reached?.length === 0 ? 'removed'
        // Which new copy took the place of k is not written down; that one of them reaches the target shows it can be installed.
        : reached !== null && reached!.some(p => compareVersions('npm', p.version, target) >= 0)])),
    }
  }
  return truth
}

const out = outDir ? resolve(outDir) : new URL('../test/fixtures/plans/', import.meta.url).pathname
mkdirSync(out, { recursive: true })
const suffixes = { 'composer.lock': 'composer', 'package-lock.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn' }
const only = process.env.RECORD_ONLY?.split(',')
for (const [lockName, suffix] of Object.entries(suffixes)) {
  if (only && !only.includes(suffix)) continue
  const fixture = await record(lockName)
  if (!fixture) continue
  const file = join(out, `${name}.${suffix}.json.gz`)
  writeFileSync(file, gzipSync(JSON.stringify(fixture), { level: 9 }))
  console.log(`wrote ${file}: ${fixture.packages.length} packages, ${Object.keys(fixture.truth).length} fixes, ${Object.keys(fixture.registry).length} registry entries`)
}
