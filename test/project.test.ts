import { describe, expect, it } from 'vitest'
import type { Release } from '../src/plan/versions.ts'
import { createPlanner } from '../src/project/planner.ts'
import { affects, planProject } from '../src/project/project.ts'
import { parseRange } from '../src/range/parse.ts'
import type { Ecosystem, Notice } from '../src/types.ts'

function notice(id: string, name: string, affected: string, patched: string | null, ecosystem: Ecosystem = 'Packagist', severity: Notice['severity'] = 'high'): Notice {
  const range = parseRange(ecosystem, affected, patched)
  return {
    id,
    ids: [id],
    related: [],
    kind: 'advisory',
    affected: [{ ecosystem, name, ranges: range.ranges, rangeConfidence: range.confidence, affectedRaw: affected, patchedRaw: patched, affectedText: affected, patched: range.patched }],
    severity,
    sourceSeverity: severity,
    title: `Issue in ${name}`,
    titleSource: 'generated',
    url: `https://example.test/${id}`,
    sources: ['test'],
    license: 'CC-BY-4.0',
    publishedAt: '2026-11-01T00:00:00Z',
    modifiedAt: '2026-11-01T00:00:00Z',
    withdrawn: false,
    seq: 1,
  }
}

const registry = (releases: Record<string, Release[]>) => async (_: Ecosystem, name: string) => releases[name] ?? []

const composerLock = (packages: { name: string; version: string; require?: Record<string, string> }[], dev: typeof packages = []) =>
  JSON.stringify({ 'packages': packages, 'packages-dev': dev })

const packageLock = (packages: Record<string, { version: string; dependencies?: Record<string, string>; dev?: boolean }>) =>
  JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...Object.fromEntries(Object.entries(packages).map(([name, p]) => [`node_modules/${name}`, p])) } })

const bunLock = (
  deps: Record<string, string>,
  packages: Record<string, [string, string, Record<string, unknown>, string]>,
) => JSON.stringify({ lockfileVersion: 1, workspaces: { '': { name: 'app', dependencies: deps } }, packages })

describe('planProject', () => {
  const files = {
    'composer.json': JSON.stringify({ 'require': { 'vendor/app': '^1.0' }, 'require-dev': { 'vendor/tool': '^1.0' }, 'config': { audit: { ignore: ['IGNORED'] } } }),
    'composer.lock': composerLock(
      [{ name: 'vendor/app', version: '1.0.0', require: { 'vendor/lib': '^1.0' } }, { name: 'vendor/lib', version: '1.0.0' }],
      [{ name: 'vendor/tool', version: '1.0.0' }],
    ),
  }
  const versions = registry({
    'vendor/app': [{ version: '1.0.0', requires: { 'vendor/lib': '^1.0' } }, { version: '1.1.0', requires: { 'vendor/lib': '^1.1' } }],
    'vendor/lib': [{ version: '1.0.0', requires: {} }, { version: '1.1.0', requires: {} }],
    'vendor/tool': [{ version: '1.0.0', requires: {} }, { version: '1.1.0', requires: {} }],
  })

  it('plans the lockfile against its manifest and leaves Composer dev packages and ignored ids out', async () => {
    const plan = await planProject(files, {
      versions,
      notices: [
        notice('LIB', 'vendor/lib', '<1.1.0', '1.1.0', 'Packagist', 'critical'),
        notice('TOOL', 'vendor/tool', '<1.1.0', '1.1.0'),
        notice('IGNORED', 'vendor/app', '<1.1.0', '1.1.0'),
      ],
    })
    expect(plan.lockfiles).toEqual([{ manager: 'composer', ecosystem: 'Packagist', lockfile: 'composer.lock', command: 'composer update' }])
    expect(plan.problems).toEqual([])
    expect(plan.issues.map(i => i.id)).toEqual(['LIB'])
    expect(plan.actions).toEqual([{ kind: 'refresh', manager: 'composer', package: 'vendor/lib', installed: '1.0.0', target: '1.1.0', severity: 'critical', closes: ['LIB'], open: [] }])
    expect(plan.closable).toEqual(['LIB'])
    expect(plan.installed.map(p => p.name)).toEqual(['vendor/app', 'vendor/lib'])
    expect(plan.ignoreIds).toEqual(['IGNORED'])
    expect(plan.seq).toBe(1)
  })

  it('reports a file it cannot read instead of failing', async () => {
    const plan = await planProject({ ...files, 'composer.lock': '{' }, { versions, notices: [] })
    expect(plan.lockfiles).toEqual([])
    expect(plan.problems.map(p => p.file)).toEqual(['composer.lock'])
  })

  it('takes the lockfile of the package manager package.json names, and only one per ecosystem', async () => {
    const npmFiles = {
      'package.json': JSON.stringify({ packageManager: 'npm@11.0.0', dependencies: { lib: '^1.0.0' } }),
      'package-lock.json': packageLock({ lib: { version: '1.0.0' } }),
      'yarn.lock': 'not read',
    }
    const plan = await planProject(npmFiles, {
      versions: registry({ lib: [{ version: '1.0.0', requires: {} }, { version: '1.0.1', requires: {} }] }),
      notices: [notice('NPM', 'lib', '<1.0.1', '1.0.1', 'npm')],
    })
    expect(plan.lockfiles.map(l => l.manager)).toEqual(['npm'])
    expect(plan.problems).toEqual([])
    expect(plan.actions.map(a => `${a.kind} ${a.package} ${a.target}`)).toEqual(['update lib 1.0.1'])
  })

  it('plans only the asked ecosystems', async () => {
    const plan = await planProject({ ...files, 'package.json': '{}', 'package-lock.json': packageLock({}) }, { versions, notices: [], ecosystems: ['npm'] })
    expect(plan.lockfiles.map(l => l.manager)).toEqual(['npm'])
  })

  it('does not count a held back fix as closable', async () => {
    const plan = await planProject({
      'composer.json': JSON.stringify({ require: { 'vendor/app': '^1.0', 'vendor/other': '^1.0' } }),
      'composer.lock': composerLock([
        { name: 'vendor/app', version: '1.0.0', require: { 'vendor/lib': '1.0.0' } },
        { name: 'vendor/other', version: '1.0.0', require: { 'vendor/lib': '^1.0' } },
        { name: 'vendor/lib', version: '1.0.0' },
      ]),
    }, {
      versions: registry({
        'vendor/app': [{ version: '1.0.0', requires: { 'vendor/lib': '1.0.0' } }],
        'vendor/other': [{ version: '1.0.0', requires: { 'vendor/lib': '^1.0' } }],
        'vendor/lib': [{ version: '1.0.0', requires: {} }, { version: '1.1.0', requires: {} }],
      }),
      notices: [notice('LIB', 'vendor/lib', '<1.1.0', '1.1.0')],
    })
    expect(plan.actions.map(a => a.kind)).toEqual(['blocked'])
    expect(plan.closable).toEqual([])
  })

  it('plans a Bun project with direct updates and transitive refreshes', async () => {
    const plan = await planProject({
      'package.json': JSON.stringify({ dependencies: { app: '^1.0.0' } }),
      'bun.lock': bunLock({ app: '^1.0.0' }, {
        app: ['app@1.0.0', '', { dependencies: { sub: '^1.0.0' } }, 'sha512-a'],
        sub: ['sub@1.0.0', '', {}, 'sha512-b'],
      }),
    }, {
      versions: registry({
        app: [{ version: '1.0.0', requires: { sub: '^1.0.0' } }, { version: '1.1.0', requires: { sub: '^1.0.0' } }],
        sub: [{ version: '1.0.0', requires: {} }, { version: '1.0.1', requires: {} }],
      }),
      notices: [
        notice('APP-1', 'app', '<1.1.0', '1.1.0', 'npm', 'high'),
        notice('SUB-1', 'sub', '<1.0.1', '1.0.1', 'npm', 'moderate'),
      ],
    })
    expect(plan.lockfiles).toEqual([{ manager: 'bun', ecosystem: 'npm', lockfile: 'bun.lock', command: 'bun update' }])
    expect(plan.problems).toEqual([])
    expect(plan.actions).toEqual([
      { kind: 'update', manager: 'bun', package: 'app', installed: '1.0.0', target: '1.1.0', severity: 'high', closes: ['APP-1'], open: [], brings: [] },
      { kind: 'refresh', manager: 'bun', package: 'sub', installed: '1.0.0', target: '1.0.1', severity: 'moderate', closes: ['SUB-1'], open: [] },
    ])
    expect(plan.closable).toEqual(['APP-1', 'SUB-1'])
  })

  it('prefers bun.lock over a stale package-lock.json and honors packageManager: bun', async () => {
    const withStaleNpm = await planProject({
      'package.json': JSON.stringify({ dependencies: { lib: '^1.0.0' } }),
      'bun.lock': bunLock({ lib: '^1.0.0' }, { lib: ['lib@1.0.1', '', {}, 'sha512-a'] }),
      'package-lock.json': packageLock({ lib: { version: '1.0.0' } }),
    }, {
      versions: registry({ lib: [{ version: '1.0.0', requires: {} }, { version: '1.0.1', requires: {} }] }),
      notices: [notice('LIB-1', 'lib', '<1.0.1', '1.0.1', 'npm')],
    })
    expect(withStaleNpm.lockfiles.map(l => l.manager)).toEqual(['bun'])
    expect(withStaleNpm.actions).toEqual([])

    const preferredBun = await planProject({
      'package.json': JSON.stringify({ packageManager: 'bun@1.4.0', dependencies: { lib: '^1.0.0' } }),
      'bun.lock': bunLock({ lib: '^1.0.0' }, { lib: ['lib@1.0.1', '', {}, 'sha512-a'] }),
      'pnpm-lock.yaml': 'not read',
    }, {
      versions: registry({ lib: [{ version: '1.0.1', requires: {} }] }),
      notices: [],
    })
    expect(preferredBun.lockfiles.map(l => l.manager)).toEqual(['bun'])
    expect(preferredBun.problems).toEqual([])
  })

  it('reports binary bun.lockb as a problem when no text npm lockfile is present', async () => {
    const onlyBinary = await planProject({ 'package.json': '{}', 'bun.lockb': true }, { versions, notices: [] })
    expect(onlyBinary.lockfiles).toEqual([])
    expect(onlyBinary.problems).toEqual([{
      file: 'bun.lockb',
      message: expect.stringContaining('bun install --save-text-lockfile'),
    }])

    const withText = await planProject({
      'package.json': '{}',
      'bun.lock': bunLock({}, {}),
      'bun.lockb': true,
    }, { versions, notices: [] })
    expect(withText.lockfiles.map(l => l.manager)).toEqual(['bun'])
    expect(withText.problems).toEqual([])

    const packagistOnly = await planProject({ 'bun.lockb': true }, { versions, notices: [], ecosystems: ['Packagist'] })
    expect(packagistOnly.problems).toEqual([])
  })
})

describe('affects', () => {
  const plan = { installed: [{ ecosystem: 'Packagist' as const, name: 'vendor/lib', version: '1.0.0' }], ignoreIds: ['IGNORED'] }

  it('matches a later notice against the planned packages', () => {
    expect(affects(plan, notice('NEW', 'vendor/lib', '<1.1.0', '1.1.0'))).toBe(true)
    expect(affects(plan, notice('OTHER', 'vendor/other', '<1.1.0', '1.1.0'))).toBe(false)
    expect(affects(plan, notice('IGNORED', 'vendor/lib', '<1.1.0', '1.1.0'))).toBe(false)
  })
})

describe('createPlanner', () => {
  it('plans on a worker thread and reports a failure instead of hanging', async () => {
    const planner = createPlanner()
    const files = { 'composer.lock': composerLock([{ name: 'vendor/lib', version: '1.0.0' }]) }
    const plan = await planner.plan(files, { notices: [] })
    expect(plan.lockfiles.map(l => l.manager)).toEqual(['composer'])
    expect((await planner.plan({ 'composer.lock': '{' }, { notices: [] })).problems.map(p => p.file)).toEqual(['composer.lock'])
    expect((await planner.plan({ 'bun.lockb': true }, { notices: [] })).problems.map(p => p.file)).toEqual(['bun.lockb'])
    planner.close()
  })
})
