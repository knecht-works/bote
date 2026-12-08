import { parseComposerIgnores } from '../lockfile/composer.ts'
import { BINARY_BUN_LOCKFILE_MESSAGE, parseLockfile } from '../lockfile/index.ts'
import { match } from '../match/match.ts'
import { parseManifest } from '../plan/manifest.ts'
import type { Manifest } from '../plan/manifest.ts'
import { planUpdates } from '../plan/plan.ts'
import type { Blocker, PlannedFix } from '../plan/plan.ts'
import { loadVersions } from '../plan/versions.ts'
import type { Release } from '../plan/versions.ts'
import type { Ecosystem, Finding, Notice, Severity } from '../types.ts'

export const PROJECT_FILES = ['composer.json', 'composer.lock', 'package.json', 'bun.lock', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json'] as const
export type ProjectFile = typeof PROJECT_FILES[number]
export const PRESENCE_FILES = ['bun.lockb'] as const
export type PresenceFile = typeof PRESENCE_FILES[number]
export type ProjectFiles = Partial<Record<ProjectFile, string | null>> & Partial<Record<PresenceFile, boolean | null>>

export type PackageManager = 'composer' | 'npm' | 'pnpm' | 'yarn' | 'bun'

// In the order the package managers are picked when package.json names none: bun can emit a yarn.lock alongside bun.lock and keeps migrated lockfiles, and a stale package-lock.json loses to all of them.
export const SOURCES: { manager: PackageManager; ecosystem: Ecosystem; lockfile: ProjectFile; manifest: ProjectFile }[] = [
  { manager: 'composer', ecosystem: 'Packagist', lockfile: 'composer.lock', manifest: 'composer.json' },
  { manager: 'bun', ecosystem: 'npm', lockfile: 'bun.lock', manifest: 'package.json' },
  { manager: 'pnpm', ecosystem: 'npm', lockfile: 'pnpm-lock.yaml', manifest: 'package.json' },
  { manager: 'yarn', ecosystem: 'npm', lockfile: 'yarn.lock', manifest: 'package.json' },
  { manager: 'npm', ecosystem: 'npm', lockfile: 'package-lock.json', manifest: 'package.json' },
]

const UPDATE_COMMAND: Record<PackageManager, string> = { composer: 'composer update', npm: 'npm update', pnpm: 'pnpm update', yarn: 'yarn install', bun: 'bun update' }

// Worst first. A range that cannot be read counts above moderate, as in match.
export const SEVERITIES: Severity[] = ['critical', 'high', 'unknown', 'moderate', 'low']

export type ProjectOptions = {
  notices: Notice[]
  // Only plan these, for example the ecosystem that runs in production.
  ecosystems?: Ecosystem[]
  versions?: (ecosystem: Ecosystem, name: string) => Promise<Release[]>
  fetch?: typeof fetch
}

export type ProjectIssue = { id: string; title: string; url: string; severity: Severity }

export type ActionKind = 'update' | 'refresh' | 'blocked' | 'unresolved' | 'unfixed'
export const ACTION_KINDS: ActionKind[] = ['update', 'refresh', 'blocked', 'unresolved', 'unfixed']

export type ProjectAction = {
  kind: ActionKind
  manager: PackageManager
  package: string
  installed: string
  // Null when no release fixes any of the issues yet.
  target: string | null
  severity: Severity
  closes: string[]
  open: string[]
  // update: the manifest constraint, set when it has to change before the update installs.
  constraint?: string
  // update: the dependencies the update moves along.
  brings?: { package: string; installed: string; target: string }[]
  blockedBy?: Blocker
}

export type LockfileResult = { manager: PackageManager; ecosystem: Ecosystem; lockfile: ProjectFile; command: string }

export type ProjectPlan = {
  lockfiles: LockfileResult[]
  // Files that were there but could not be read.
  problems: { file: ProjectFile | PresenceFile; message: string }[]
  issues: ProjectIssue[]
  actions: ProjectAction[]
  // Issue ids that the update and refresh actions close everywhere they occur.
  closable: string[]
  // What a later notice is matched against, see affects().
  installed: { ecosystem: Ecosystem; name: string; version: string }[]
  ignoreIds: string[]
  // The highest sequence number of the notices planned against: subscribe from here to catch up.
  seq: number
}

function read<T>(file: ProjectFile, content: string | null | undefined, parse: (content: string) => T, problems: ProjectPlan['problems']): T | null {
  if (!content) return null
  try {
    return parse(content)
  }
  catch (error) {
    problems.push({ file, message: error instanceof Error ? error.message : String(error) })
    return null
  }
}

export function packageManagerOf(content: string | null | undefined): string | null {
  try {
    const { packageManager } = JSON.parse(content ?? '{}') as { packageManager?: unknown }
    return typeof packageManager === 'string' ? packageManager.split('@')[0]! : null
  }
  catch {
    return null
  }
}

const worst = (severities: Severity[]): Severity => SEVERITIES.find(s => severities.includes(s)) ?? 'unknown'

export async function planProject(files: ProjectFiles, options: ProjectOptions): Promise<ProjectPlan> {
  const problems: ProjectPlan['problems'] = []
  const ecosystems = options.ecosystems ?? ['Packagist', 'npm']
  const preferred = packageManagerOf(files['package.json'])
  const sources = [...SOURCES.filter(s => s.manager === preferred), ...SOURCES.filter(s => s.manager !== preferred)]
    .filter(s => ecosystems.includes(s.ecosystem) && files[s.lockfile])

  const ignoreIds = read('composer.json', files['composer.json'], parseComposerIgnores, problems) ?? []
  const lockfiles: LockfileResult[] = []
  const installed: ProjectPlan['installed'] = []
  const issues = new Map<string, ProjectIssue>()
  const actions: ProjectAction[] = []

  for (const source of sources) {
    if (lockfiles.some(l => l.ecosystem === source.ecosystem)) continue
    const packages = read(source.lockfile, files[source.lockfile], content => parseLockfile(source.lockfile, content), problems)
    if (!packages) continue
    const manifest: Manifest = read(source.manifest, files[source.manifest], content => parseManifest(source.manifest, content), problems) ?? { requires: {}, platform: {} }
    // require-dev never reaches production, while a Node build bundles its devDependencies.
    const dev = source.ecosystem === 'npm'
    lockfiles.push({ manager: source.manager, ecosystem: source.ecosystem, lockfile: source.lockfile, command: UPDATE_COMMAND[source.manager] })
    installed.push(...packages.filter(p => dev || !p.dev).map(p => ({ ecosystem: p.ecosystem, name: p.name, version: p.version })))

    const plan = await planUpdates(source.ecosystem, packages, options.notices, {
      roots: manifest.requires,
      platform: manifest.platform,
      ...(dev ? {} : { dev: false }),
      ignoreIds: source.ecosystem === 'Packagist' ? ignoreIds : [],
      versions: options.versions ? name => options.versions!(source.ecosystem, name) : name => loadVersions(source.ecosystem, name, { fetch: options.fetch }),
    })

    const ids = (findings: Finding[]) => {
      for (const f of findings) if (!issues.has(f.id)) issues.set(f.id, { id: f.id, title: f.title, url: f.url, severity: f.severity })
      return [...new Set(findings.map(f => f.id))]
    }
    const action = (kind: ActionKind, fix: Pick<PlannedFix, 'package' | 'installed' | 'closes' | 'open'> & { target: string | null }, extra: Partial<ProjectAction> = {}): ProjectAction => {
      const closes = ids(fix.closes)
      const open = ids(fix.open).filter(id => !closes.includes(id))
      return { kind, manager: source.manager, package: fix.package, installed: fix.installed, target: fix.target, severity: worst([...closes, ...open].map(id => issues.get(id)!.severity)), closes, open, ...extra }
    }

    actions.push(
      ...plan.updates.map(u => action('update', {
        ...u,
        closes: [...u.closes, ...u.unlocks.flatMap(f => f.closes)],
        open: [...u.open, ...u.unlocks.flatMap(f => f.open)],
      }, {
        ...(u.constraintAllows ? {} : { constraint: u.constraint }),
        brings: u.unlocks.map(f => ({ package: f.package, installed: f.installed, target: f.target })),
      })),
      ...plan.transitive.map(f => action('refresh', f)),
      ...plan.blocked.map(f => action('blocked', f, { blockedBy: f.blockedBy })),
      ...plan.unresolved.map(f => action('unresolved', f, { blockedBy: f.blockedBy })),
      ...plan.unfixed.map(f => action('unfixed', { ...f, target: null, closes: [] })),
    )
  }

  if (ecosystems.includes('npm') && files['bun.lockb'] && !files['bun.lock'] && !lockfiles.some(l => l.ecosystem === 'npm')) {
    problems.push({ file: 'bun.lockb', message: BINARY_BUN_LOCKFILE_MESSAGE })
  }

  const sorted = actions.toSorted((a, b) => ACTION_KINDS.indexOf(a.kind) - ACTION_KINDS.indexOf(b.kind)
    || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)
    || a.package.localeCompare(b.package))
  const fixing = (a: ProjectAction) => a.kind === 'update' || a.kind === 'refresh'
  const stillOpen = new Set(sorted.flatMap(a => fixing(a) ? a.open : [...a.closes, ...a.open]))
  const closable = [...new Set(sorted.filter(fixing).flatMap(a => a.closes))].filter(id => !stillOpen.has(id))

  return {
    lockfiles,
    problems,
    issues: [...issues.values()].toSorted((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)),
    actions: sorted,
    closable,
    installed,
    ignoreIds,
    seq: options.notices.reduce((max, n) => Math.max(max, n.seq), 0),
  }
}

// Whether a notice published after the plan concerns the project, without planning it again.
export function affects(plan: Pick<ProjectPlan, 'installed' | 'ignoreIds'>, notice: Notice): boolean {
  const packages = plan.installed.map(p => ({ ...p, dev: false }))
  return match(packages, [notice], { ignoreIds: plan.ignoreIds }).findings.some(f => f.status !== 'ignored')
}
