import { satisfies } from '../constraint/index.ts'
import { match } from '../match/match.ts'
import type { MatchOptions } from '../match/match.ts'
import type { Ecosystem, Finding, InstalledPackage, Notice } from '../types.ts'
import { compareVersions, isComparableVersion, isStableVersion } from '../version/index.ts'
import { loadVersions } from './versions.ts'
import type { Release } from './versions.ts'

export type PlanOptions = MatchOptions & {
  // The requirements of composer.json or package.json, see parseManifest.
  roots: Record<string, string>
  versions?: (name: string) => Promise<Release[]>
  fetch?: typeof fetch
}

export type PlannedFix = { package: string; installed: string; target: string; closes: Finding[]; open: Finding[] }
export type PlannedUpdate = PlannedFix & { constraint: string; constraintAllows: boolean; unlocks: PlannedFix[] }
export type Blocker = { package: string; version: string; constraint: string }
export type BlockedFix = PlannedFix & { blockedBy: Blocker }
export type UnfixedPackage = { package: string; installed: string; open: Finding[] }
export type UpdatePlan = {
  // Packages of the manifest to update, with the fixes they make possible.
  updates: PlannedUpdate[]
  // Fixes that a plain `composer update` or `npm update` brings.
  transitive: PlannedFix[]
  // Fixes that no release of a requiring package allows yet.
  blocked: BlockedFix[]
  unfixed: UnfixedPackage[]
}

const MAX_DEPTH = 8
const key = (p: InstalledPackage) => `${p.name}@${p.version}`

export async function planUpdates(ecosystem: Ecosystem, packages: InstalledPackage[], notices: Notice[], options: PlanOptions): Promise<UpdatePlan> {
  const installed = packages.filter(p => p.ecosystem === ecosystem)
  const normalize = (name: string) => ecosystem === 'Packagist' ? name.toLowerCase() : name
  const roots = new Map(Object.entries(options.roots).map(([name, constraint]) => [normalize(name), constraint]))
  const cmp = (a: string, b: string) => compareVersions(ecosystem, a, b)
  const highest = (versions: string[]) => versions.toSorted(cmp).at(-1)
  const allows = (version: string, constraint: string | undefined) => constraint === undefined || satisfies(ecosystem, version, constraint) !== false

  const openFindings = (list: InstalledPackage[]) => {
    const byKey = new Map<string, Finding[]>()
    for (const f of match(list, notices, options).findings) {
      if (f.status === 'ignored') continue
      const k = `${f.package}@${f.installedVersion}`
      byKey.set(k, [...(byKey.get(k) ?? []), f])
    }
    return byKey
  }

  const releaseCache = new Map<string, Promise<Release[]>>()
  const releases = (name: string) => {
    if (!releaseCache.has(name)) {
      const load = options.versions ?? (n => loadVersions(ecosystem, n, { fetch: options.fetch }))
      releaseCache.set(name, load(name).then(list => list
        .filter(r => isComparableVersion(ecosystem, r.version) && isStableVersion(ecosystem, r.version))
        .toSorted((a, b) => cmp(a.version, b.version))))
    }
    return releaseCache.get(name)!
  }

  // A requirer whose constraint excludes the installed version uses another copy (npm nests those).
  const requirersOf = (p: InstalledPackage) => installed.filter(r => r.requires?.[p.name] !== undefined && allows(p.version, r.requires[p.name]))

  let needs = new Map<string, string>()
  const raise = (p: InstalledPackage, version: string) => {
    const current = needs.get(key(p))
    if (!current || cmp(version, current) > 0) needs.set(key(p), version)
  }

  // A fix version is a minimum: a requirer that wants a higher release of p raises it instead of blocking it.
  async function within(p: InstalledPackage, version: string, constraint: string | undefined) {
    if (allows(version, constraint)) return version
    return (await releases(p.name)).find(release => cmp(release.version, version) >= 0 && allows(release.version, constraint))?.version
  }

  // Raises p to version and every requirer that stands in the way, up to the packages someone updates by hand.
  async function lift(p: InstalledPackage, version: string, chain: string[]): Promise<{ drivers: Set<string> } | { blockedBy: Blocker }> {
    raise(p, version)
    const drivers = new Set<string>()
    for (const r of requirersOf(p)) {
      const constraint = r.requires![p.name]!
      const raised = await within(p, version, constraint)
      if (raised) {
        raise(p, raised)
        continue
      }
      const blockedBy = { package: r.name, version: r.version, constraint }
      if (chain.includes(r.name) || chain.length >= MAX_DEPTH) return { blockedBy }
      const floor = needs.get(key(r)) ?? r.version
      const candidate = (await releases(r.name)).find(release => cmp(release.version, floor) >= 0 && allows(version, release.requires[p.name]))
      if (!candidate) return { blockedBy }
      const lifted = await lift(r, candidate.version, [...chain, p.name])
      if ('blockedBy' in lifted) return lifted
      for (const driver of lifted.drivers) drivers.add(driver)
    }
    if (roots.has(p.name) || drivers.size === 0) drivers.add(p.name)
    return { drivers }
  }

  const before = openFindings(installed)
  let fixes: { p: InstalledPackage; target: string; drivers: Set<string> }[] = []
  const blocked: { p: InstalledPackage; target: string; blockedBy: Blocker }[] = []
  const unfixed: UnfixedPackage[] = []
  for (const p of installed) {
    const findings = before.get(key(p))
    if (!findings) continue
    const target = highest(findings.map(f => f.fixedVersion).filter(v => v !== null))
    if (!target) {
      unfixed.push({ package: p.name, installed: p.version, open: findings })
      continue
    }
    const snapshot = new Map(needs)
    const result = await lift(p, target, [])
    if ('blockedBy' in result) {
      needs = snapshot
      blocked.push({ p, target, blockedBy: result.blockedBy })
    }
    else {
      fixes.push({ p, target, drivers: result.drivers })
    }
  }

  // A later fix can raise a requirer past the release an earlier fix picked for it.
  const broken = new Set<(typeof fixes)[number]>()
  for (const fix of fixes) {
    for (const r of requirersOf(fix.p)) {
      const final = needs.get(key(r))
      if (!final || final === r.version) continue
      const constraint = (await releases(r.name)).find(release => release.version === final)?.requires[fix.p.name]
      const raised = await within(fix.p, needs.get(key(fix.p))!, constraint)
      if (raised) {
        raise(fix.p, raised)
        continue
      }
      broken.add(fix)
      blocked.push({ p: fix.p, target: fix.target, blockedBy: { package: r.name, version: final, constraint: constraint! } })
      break
    }
  }
  fixes = fixes.filter(fix => !broken.has(fix))

  const targets = new Map([...blocked.map(({ p, target }) => [key(p), target] as const), ...needs])
  const after = openFindings(installed.filter(p => targets.has(key(p))).map(p => ({ ...p, version: targets.get(key(p))! })))
  const plannedFix = (p: InstalledPackage, target: string): PlannedFix => {
    const stillOpen = new Set((after.get(`${p.name}@${target}`) ?? []).map(f => f.id))
    const findings = before.get(key(p)) ?? []
    return { package: p.name, installed: p.version, target, closes: findings.filter(f => !stillOpen.has(f.id)), open: findings.filter(f => stillOpen.has(f.id)) }
  }

  const updates: PlannedUpdate[] = []
  for (const [name, constraint] of roots) {
    const driven = fixes.filter(fix => fix.drivers.has(name))
    const root = installed.find(p => p.name === name && allows(p.version, constraint)) ?? installed.find(p => p.name === name)
    if (!root || driven.length === 0) continue
    const target = needs.get(key(root)) ?? root.version
    updates.push({
      ...plannedFix(root, target),
      constraint,
      constraintAllows: allows(target, constraint),
      unlocks: driven.filter(fix => fix.p !== root).map(fix => plannedFix(fix.p, needs.get(key(fix.p))!)),
    })
  }

  return {
    updates,
    transitive: fixes.filter(fix => ![...fix.drivers].some(d => roots.has(d))).map(fix => plannedFix(fix.p, needs.get(key(fix.p))!)),
    blocked: blocked.map(({ p, target, blockedBy }) => ({ ...plannedFix(p, target), blockedBy })),
    unfixed,
  }
}
