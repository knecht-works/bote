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
  // False plans only the fixes of production packages; dev packages still constrain them.
  dev?: boolean
  // The PHP version and extensions to resolve against, like Composer's config.platform: { php: '8.2' }.
  platform?: Record<string, string>
  versions?: (name: string) => Promise<Release[]>
  fetch?: typeof fetch
}

export type PlannedFix = { package: string; installed: string; target: string; closes: Finding[]; open: Finding[] }
export type PlannedUpdate = PlannedFix & { constraint: string; constraintAllows: boolean; unlocks: PlannedFix[] }
// package@version requires `on` (a dependency, or php and extensions) as constraint, which excludes the fix.
export type Blocker = { package: string; version: string; on: string; constraint: string }
export type BlockedFix = PlannedFix & { blockedBy: Blocker }
export type UnfixedPackage = { package: string; installed: string; open: Finding[] }
export type UpdatePlan = {
  // Packages of the manifest to update, with the fixes they make possible.
  updates: PlannedUpdate[]
  // Fixes that a plain `composer update`, `npm update` or `pnpm update` brings; with yarn, resolving the package and its requirers again.
  transitive: PlannedFix[]
  // Fixes that no release of a requiring package allows yet, or none that runs on the platform.
  blocked: BlockedFix[]
  // Fixes that depend on a package the registry does not know, such as one from a private repository.
  unresolved: BlockedFix[]
  unfixed: UnfixedPackage[]
}

const MAX_DEPTH = 8
const MAX_TRIES = 5
const key = (p: InstalledPackage) => `${p.name}@${p.version}`

export async function planUpdates(ecosystem: Ecosystem, packages: InstalledPackage[], notices: Notice[], options: PlanOptions): Promise<UpdatePlan> {
  // laravel/framework replaces illuminate/view at its own version, so a requirement on one is a requirement on the other.
  const replacedBy = new Map<string, string | null>()
  for (const p of packages) {
    if (p.ecosystem !== ecosystem) continue
    for (const [name, version] of Object.entries(p.replaces ?? {})) replacedBy.set(name, version === 'self.version' ? p.name : null)
  }
  const redirect = (requires: Record<string, string>) => replacedBy.size === 0
    ? requires
    : Object.fromEntries(Object.entries(requires).flatMap(([name, constraint]) => {
        const replacer = replacedBy.get(name)
        return replacer === undefined ? [[name, constraint]] : replacer === null ? [] : [[replacer, constraint]]
      }))
  const installed = packages.filter(p => p.ecosystem === ecosystem).map(p => ({
    ...p,
    ...(p.requires ? { requires: redirect(p.requires) } : {}),
    ...(p.conflicts ? { conflicts: redirect(p.conflicts) } : {}),
  }))
  const normalize = (name: string) => ecosystem === 'Packagist' ? name.toLowerCase() : name
  const roots = new Map(Object.entries(options.roots).map(([name, constraint]) => [normalize(name), constraint]))
  // The same versions and constraints are compared over and over while lifting, and parsing them is the slow part.
  const compared = new Map<string, number>()
  const cmp = (a: string, b: string) => {
    const pair = `${a} ${b}`
    if (!compared.has(pair)) compared.set(pair, compareVersions(ecosystem, a, b))
    return compared.get(pair)!
  }
  const satisfied = new Map<string, boolean>()
  const allows = (version: string, constraint: string | undefined) => {
    if (constraint === undefined) return true
    const pair = `${version} ${constraint}`
    if (!satisfied.has(pair)) satisfied.set(pair, satisfies(ecosystem, version, constraint) !== false)
    return satisfied.get(pair)!
  }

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
        .map(r => ({ ...r, requires: redirect(r.requires), ...(r.conflicts ? { conflicts: redirect(r.conflicts) } : {}) }))
        .toSorted((a, b) => cmp(a.version, b.version))))
    }
    return releaseCache.get(name)!
  }

  // A requirer whose constraint excludes the installed version uses another copy (npm nests those).
  const requiring = Map.groupBy(installed.flatMap(r => Object.keys(r.requires ?? {}).map(name => [name, r] as const)), ([name]) => name)
  const requirersCache = new Map<string, InstalledPackage[]>()
  const copies = Map.groupBy(installed.filter(p => isComparableVersion(ecosystem, p.version)), p => p.name)
  const higher = (p: InstalledPackage) => isComparableVersion(ecosystem, p.version) ? (copies.get(p.name) ?? []).filter(q => cmp(q.version, p.version) > 0) : []
  // npm resolves a range to the highest copy that fits it, so a requirer uses only that one.
  const uses = (r: InstalledPackage, p: InstalledPackage) => {
    const range = r.requires![p.name]
    if (!allows(p.version, range)) return false
    return ecosystem !== 'npm' || !higher(p).some(q => allows(q.version, range))
  }
  const requirersOf = (p: InstalledPackage) => {
    if (!requirersCache.has(key(p))) requirersCache.set(key(p), (requiring.get(p.name) ?? []).map(([, r]) => r).filter(r => uses(r, p)))
    return requirersCache.get(key(p))!
  }

  let needs = new Map<string, string>()
  const driversOf = new Map<string, Set<string>>()
  // A fix that gets blocked leaves behind neither the versions nor the drivers its lift recorded.
  const checkpoint = () => {
    const saved = { needs: new Map(needs), drivers: new Map([...driversOf].map(([k, v]) => [k, [...v]])) }
    return () => {
      needs = saved.needs
      for (const [k, set] of driversOf) {
        set.clear()
        for (const driver of saved.drivers.get(k) ?? []) set.add(driver)
      }
    }
  }
  const raise = (p: InstalledPackage, version: string) => {
    const current = needs.get(key(p))
    if (!current || cmp(version, current) > 0) needs.set(key(p), version)
  }

  const platform = Object.entries(options.platform ?? {})
  const runs = (release: Release) => platform.every(([name, version]) => {
    const required = release.platform?.[name]
    return required === undefined || satisfies('Packagist', version, required) !== false
  })
  const platformBlocker = (name: string, release: Release): Blocker => {
    const [on] = platform.find(([n, v]) => satisfies('Packagist', v, release.platform?.[n] ?? '*') === false)!
    return { package: name, version: release.version, on, constraint: release.platform![on]! }
  }

  // pnpm keeps only the resolved versions, so the ranges come from the published release.
  async function rangeOf(r: InstalledPackage, name: string): Promise<string | undefined> {
    return (await releases(r.name)).find(x => x.version === r.version)?.requires[name] ?? r.requires?.[name]
  }

  // npm update moves a package to the newest release its requirers allow, and that release's ranges hold then.
  // The requirers drift too; one met again further up a cycle keeps the ranges of its installed release.
  const drifts = new Map<string, Promise<Release | undefined>>()
  const drifting = new Set<string>()
  const drift = (r: InstalledPackage) => {
    if (!drifts.has(key(r))) drifts.set(key(r), driftOf(r))
    return drifts.get(key(r))!
  }
  async function driftOf(r: InstalledPackage): Promise<Release | undefined> {
    if (!isComparableVersion(ecosystem, r.version)) return undefined
    drifting.add(key(r))
    const ranges: (string | undefined)[] = []
    for (const x of requirersOf(r)) ranges.push(drifting.has(key(x)) ? await rangeOf(x, r.name) : (await drift(x))?.requires[r.name] ?? await rangeOf(x, r.name))
    drifting.delete(key(r))
    const root = roots.get(r.name)
    if (root !== undefined && allows(r.version, root)) ranges.push(root)
    if (ranges.length === 0) return undefined
    return (await releases(r.name)).findLast(x => cmp(x.version, r.version) >= 0 && ranges.every(range => range === undefined || allows(x.version, range)))
  }

  // A requirer that is already being raised is held to the release it is raised to.
  async function constraintOf(r: InstalledPackage, name: string): Promise<string | undefined> {
    const planned = needs.get(key(r))
    if (!planned || planned === r.version) {
      const drifted = ecosystem === 'npm' ? await drift(r) : undefined
      return drifted ? drifted.requires[name] : r.requires?.[name]
    }
    const release = (await releases(r.name)).find(x => x.version === planned)
    return release ? release.requires[name] : r.requires?.[name]
  }

  type Lifted = { drivers: Set<string> } | { blockedBy: Blocker; unlisted?: true }

  const instanceOf = (name: string) => installed.find(p => p.name === name)
  const planned = (p: InstalledPackage) => needs.get(key(p)) ?? p.version
  // Composer moves a package down when nothing the manifest names holds it up, as it does with monolog 3 for Craft 4.
  async function lower(p: InstalledPackage, constraint: string): Promise<Release | undefined> {
    if (ecosystem === 'npm' || !isComparableVersion(ecosystem, planned(p))) return undefined
    const below = (await releases(p.name)).filter(x => cmp(x.version, planned(p)) < 0 && allows(x.version, constraint) && allows(x.version, roots.get(p.name)) && runs(x))
    for (const release of below.toReversed()) {
      let held = false
      for (const r of requirersOf(p)) if (!allows(release.version, await constraintOf(r, p.name))) held = true
      if (!held) return release
    }
    return undefined
  }

  // Composer installs one copy per package, so a release that needs a version of something no release can give is
  // out, and one that needs fewer raises is tried first. npm nests copies instead.
  async function ordered(owner: string, list: Release[]): Promise<Release[]> {
    if (ecosystem === 'npm') return list.slice(0, MAX_TRIES)
    const self = instanceOf(owner)
    const requirers = self ? requirersOf(self) : []
    const scored: { release: Release; raises: number }[] = []
    for (const release of list) {
      // A requirer that excludes the release has to move too, and so does a manifest constraint.
      let raises = allows(release.version, roots.get(owner)) ? 0 : 1
      for (const r of requirers) if (!allows(release.version, await constraintOf(r, owner))) raises++
      let possible = true
      for (const [name, constraint] of Object.entries(release.requires)) {
        const other = instanceOf(name)
        if (!other || allows(planned(other), constraint)) continue
        raises++
        const own = await releases(name)
        if (own.length > 0 && isComparableVersion(ecosystem, planned(other)) && !own.some(x => cmp(x.version, planned(other)) >= 0 && allows(x.version, constraint)) && !(await lower(other, constraint))) possible = false
      }
      if (possible) scored.push({ release, raises })
    }
    return scored.toSorted((a, b) => a.raises - b.raises).slice(0, MAX_TRIES).map(entry => entry.release)
  }

  // Releases from version on that the constraint and the platform allow, those that fit the plan first.
  async function candidates(name: string, version: string, constraint: string | undefined): Promise<Release[] | Blocker | null> {
    const allowed = (await releases(name)).filter(release => cmp(release.version, version) >= 0 && allows(release.version, constraint))
    const running = allowed.filter(runs)
    if (running.length === 0) return allowed[0] ? platformBlocker(name, allowed[0]) : null
    const tries = await ordered(name, running)
    return tries.length > 0 ? tries : null
  }

  // Tries one release after the other, like Composer does, and takes back what a failed try planned.
  async function attempt(list: Release[], drivers: Set<string>, step: (release: Release) => Promise<Lifted>): Promise<Lifted> {
    let first: Lifted | null = null
    for (const release of list) {
      const snapshot = new Map(needs)
      const known = new Set(drivers)
      const result = await step(release)
      if (!('blockedBy' in result)) return result
      needs = snapshot
      drivers.clear()
      for (const driver of known) drivers.add(driver)
      first ??= result
    }
    return first!
  }

  // Moves p to the lowest release from version on that the constraint allows and whose requirements can be met.
  // Null when the constraint excludes every release from version on.
  async function move(p: InstalledPackage, version: string, constraint: string | undefined, chain: string[], drivers: Set<string>): Promise<Lifted | null> {
    const from = isComparableVersion(ecosystem, planned(p)) && cmp(planned(p), version) > 0 ? planned(p) : version
    const list = await releases(p.name)
    // npm gives a requirer its own copy when another fix raised the shared one past its range.
    if (ecosystem === 'npm' && from !== version && !allows(from, constraint)) {
      const own = allows(version, constraint) || list.some(release => cmp(release.version, version) >= 0 && allows(release.version, constraint))
      return own ? { drivers } : null
    }
    if (list.length === 0 || (ecosystem === 'npm' && platform.length === 0 && allows(from, constraint))) {
      if (!allows(from, constraint)) return null
      raise(p, from)
      return { drivers }
    }
    const found = await candidates(p.name, from, constraint)
    if (found === null) return null
    if (!Array.isArray(found)) return { blockedBy: found }
    return attempt(found, drivers, async (release) => {
      raise(p, release.version)
      return (await settle(p, chain, drivers)) ?? { drivers }
    })
  }

  // Raises what the release p is planned at requires beyond the planned versions of the other packages.
  async function settle(p: InstalledPackage, chain: string[], drivers: Set<string>): Promise<Lifted | null> {
    if (ecosystem === 'npm') return null
    const release = (await releases(p.name)).find(x => x.version === planned(p))
    for (const [name, constraint] of Object.entries(release?.requires ?? {})) {
      const other = instanceOf(name)
      if (!other || allows(planned(other), constraint)) continue
      const blockedBy = { package: p.name, version: planned(p), on: name, constraint }
      if (chain.length >= MAX_DEPTH || !isComparableVersion(ecosystem, other.version)) return { blockedBy }
      // A package being lifted further up the chain may go higher still; its requirers are checked there.
      if (chain.includes(name)) {
        const moved = await move(other, planned(other), constraint, [...chain, p.name], drivers)
        if (!moved || 'blockedBy' in moved) return moved ?? { blockedBy }
        continue
      }
      if ((await releases(name)).length === 0) return { blockedBy, unlisted: true }
      const own = await releases(name)
      const down = own.some(x => cmp(x.version, planned(other)) >= 0 && allows(x.version, constraint)) ? undefined : await lower(other, constraint)
      if (down) {
        needs.set(key(other), down.version)
        const settled = await settle(other, [...chain, p.name], drivers)
        if (settled) return settled
        continue
      }
      const lifted = await lift(other, planned(other), [...chain, p.name], constraint, blockedBy)
      if ('blockedBy' in lifted) return lifted
      for (const driver of lifted.drivers) drivers.add(driver)
    }
    return null
  }

  const conflictsOf = async (q: InstalledPackage) => planned(q) === q.version ? q.conflicts : (await releases(q.name)).find(x => x.version === planned(q))?.conflicts
  // Composer refuses two packages that conflict, so once a fix is planned the one in conflict moves past it.
  async function unclash(drivers: Set<string>): Promise<Lifted> {
    for (let round = 0; round < MAX_TRIES; round++) {
      let clash: { by: InstalledPackage; other: InstalledPackage; constraint: string } | null = null
      for (const by of installed) {
        if (clash || (!needs.has(key(by)) && !by.conflicts)) continue
        for (const [name, constraint] of Object.entries((await conflictsOf(by)) ?? {})) {
          const other = instanceOf(name)
          if (!other || (!needs.has(key(by)) && !needs.has(key(other)))) continue
          if (satisfies(ecosystem, planned(other), constraint) === true) clash ??= { by, other, constraint }
        }
      }
      if (!clash) return { drivers }
      const { by, other, constraint } = clash
      const blockedBy = { package: by.name, version: planned(by), on: other.name, constraint: `not ${constraint}` }
      const out = isComparableVersion(ecosystem, planned(other)) ? (await releases(other.name)).find(x => cmp(x.version, planned(other)) > 0 && runs(x) && satisfies(ecosystem, x.version, constraint) !== true) : undefined
      if (!out) return { blockedBy }
      const lifted = await lift(other, out.version, [])
      if ('blockedBy' in lifted) return lifted
      for (const driver of lifted.drivers) drivers.add(driver)
    }
    return { drivers }
  }

  // Composer drops a package that nothing requires any more, like a bundle a plugin's next major no longer needs.
  async function gone(r: InstalledPackage): Promise<boolean> {
    if (ecosystem === 'npm' || roots.has(r.name)) return false
    const requirers = requirersOf(r)
    if (requirers.length === 0) return false
    for (const rr of requirers) {
      if (planned(rr) === rr.version) return false
      const release = (await releases(rr.name)).find(x => x.version === planned(rr))
      if (!release || release.requires[r.name] !== undefined) return false
    }
    return true
  }

  // Raises every requirer of r to a release that does without r. Null when none has one.
  async function drop(r: InstalledPackage, chain: string[], drivers: Set<string>): Promise<Lifted | null> {
    if (ecosystem === 'npm' || roots.has(r.name) || requirersOf(r).length === 0 || chain.length >= MAX_DEPTH) return null
    const snapshot = new Map(needs)
    const known = new Set(drivers)
    let failed: Lifted | null = null
    for (const rr of requirersOf(r)) {
      if (chain.includes(rr.name) || !isComparableVersion(ecosystem, rr.version)) break
      const without = (await releases(rr.name)).filter(x => cmp(x.version, planned(rr)) >= 0 && x.requires[r.name] === undefined && runs(x))
      const tries = await ordered(rr.name, without)
      if (tries.length === 0) break
      const lifted = await attempt(tries, drivers, release => lift(rr, release.version, [...chain, r.name]))
      if ('blockedBy' in lifted) {
        failed = lifted
        break
      }
      for (const driver of driversOf.get(key(rr)) ?? []) drivers.add(driver)
    }
    if (await gone(r)) return { drivers }
    needs = snapshot
    drivers.clear()
    for (const driver of known) drivers.add(driver)
    return failed
  }

  // npm update takes a requirer to a release whose range may land on p's copy, and npm and yarn share one copy where they can.
  async function joining(p: InstalledPackage): Promise<InstalledPackage[]> {
    if (ecosystem !== 'npm') return []
    const current = new Set(requirersOf(p))
    const found: InstalledPackage[] = []
    for (const [, r] of requiring.get(p.name) ?? []) {
      if (current.has(r) || needs.has(key(r))) continue
      const range = (await drift(r))?.requires[p.name]
      if (range === undefined || range === r.requires![p.name] || !allows(p.version, range)) continue
      if (!higher(p).some(q => allows(q.version, range))) found.push(r)
    }
    return found
  }

  // Raises p to version and every requirer that stands in the way, up to the packages someone updates by hand.
  async function lift(p: InstalledPackage, version: string, chain: string[], constraint?: string, excluded?: Blocker): Promise<Lifted> {
    const drivers = driversOf.get(key(p)) ?? new Set<string>()
    driversOf.set(key(p), drivers)
    const start = await move(p, version, constraint, chain, drivers)
    if (start === null) {
      if (excluded) return { blockedBy: excluded }
      raise(p, version)
    }
    else if ('blockedBy' in start) {
      return start
    }
    // A requirer the registry does not know decides first: past it, nothing can be told.
    const unknown = new Set<InstalledPackage>()
    for (const r of requirersOf(p)) if (!isComparableVersion(ecosystem, r.version) || (await releases(r.name)).length === 0) unknown.add(r)
    for (const r of [...requirersOf(p).toSorted((a, b) => Number(unknown.has(b)) - Number(unknown.has(a))), ...await joining(p)]) {
      if (await gone(r)) {
        // Gone only because what raises its requirers comes along.
        for (const rr of requirersOf(r)) for (const driver of driversOf.get(key(rr)) ?? []) drivers.add(driver)
        continue
      }
      const required = await constraintOf(r, p.name)
      const moved = await move(p, version, required, chain, drivers)
      if (moved && 'blockedBy' in moved) return moved
      if (moved) {
        // Allowed only by the release r is raised to: the fix comes with whatever raises r.
        const unplanned = ecosystem === 'npm' ? (await drift(r))?.requires[p.name] ?? r.requires?.[p.name] : r.requires?.[p.name]
        if (!allows(planned(p), unplanned)) for (const driver of driversOf.get(key(r)) ?? []) drivers.add(driver)
        continue
      }
      const blockedBy = { package: r.name, version: planned(r), on: p.name, constraint: required! }
      if (chain.includes(r.name) || chain.length >= MAX_DEPTH) return { blockedBy }
      const list = await releases(r.name)
      // A branch or git checkout has no release line to move along.
      if (list.length === 0 || !isComparableVersion(ecosystem, r.version)) return { blockedBy, unlisted: true }
      const own = await releases(p.name)
      // The fix is a minimum: a requirer that pins a later release of p allows it too.
      const later = own.filter(release => cmp(release.version, planned(p)) >= 0)
      const fits = new Map<string | undefined, boolean>()
      // A release that no longer needs p leaves npm free to bring an old p back through packages the plan does not know.
      const allowsFix = (wanted: string | undefined) => {
        if (wanted === undefined && ecosystem === 'npm') return false
        if (!fits.has(wanted)) fits.set(wanted, allows(planned(p), wanted) || later.some(release => allows(release.version, wanted)))
        return fits.get(wanted)!
      }
      // npm update takes r to its drift release anyway, so nothing below it is a way out.
      const floor = ecosystem === 'npm' && !needs.has(key(r)) ? (await drift(r))?.version ?? planned(r) : planned(r)
      const allowing = list.filter(release => cmp(release.version, floor) >= 0 && allowsFix(release.requires[p.name]))
      const running = allowing.filter(runs)
      const tries = await ordered(r.name, running)
      const lifted = tries.length === 0
        ? { blockedBy: running.length === 0 && allowing[0] ? platformBlocker(r.name, allowing[0]) : blockedBy }
        : await attempt(tries, drivers, async (release) => {
          const result = await lift(r, release.version, [...chain, p.name])
          if ('blockedBy' in result) return result
          return (await move(p, version, await constraintOf(r, p.name), chain, drivers)) ?? { blockedBy }
        })
      if ('blockedBy' in lifted) {
        if (ecosystem === 'npm' && list.some(release => cmp(release.version, floor) >= 0 && release.requires[p.name] === undefined && runs(release))) return { blockedBy, unlisted: true }
        const dropped = await drop(r, [...chain, p.name], drivers)
        if (!dropped || 'blockedBy' in dropped) return dropped && 'unlisted' in dropped ? dropped : lifted
      }
      for (const driver of driversOf.get(key(r)) ?? []) drivers.add(driver)
    }
    if (roots.has(p.name) || drivers.size === 0) drivers.add(p.name)
    return { drivers }
  }

  const before = openFindings(installed)
  let fixes: { p: InstalledPackage; target: string; drivers: Set<string> }[] = []
  const blocked: { p: InstalledPackage; target: string; blockedBy: Blocker }[] = []
  const unresolved: typeof blocked = []
  const unfixed: UnfixedPackage[] = []
  for (const p of installed) {
    const findings = before.get(key(p))
    if (!findings || (options.dev === false && p.dev)) continue
    // When the release that closes everything is out of reach, one that closes some of it may not be.
    const targets = [...new Set(findings.map(f => f.fixedVersion).filter(v => v !== null))].toSorted(cmp).toReversed()
    if (targets.length === 0) {
      unfixed.push({ package: p.name, installed: p.version, open: findings })
      continue
    }
    let first: { result: Lifted; target: string } | null = null
    for (const target of targets) {
      const restore = checkpoint()
      const lifted = await lift(p, target, [])
      const result = 'blockedBy' in lifted ? lifted : await unclash(lifted.drivers)
      if (!('blockedBy' in result)) {
        fixes.push({ p, target, drivers: result.drivers })
        first = null
        break
      }
      restore()
      // A lower fix that waits on an unknown package is not out of reach, only out of sight.
      if (!first || ('unlisted' in result && !('unlisted' in first.result))) first = { result, target }
    }
    if (first && 'blockedBy' in first.result) {
      const list = 'unlisted' in first.result ? unresolved : blocked
      list.push({ p, target: first.target, blockedBy: first.result.blockedBy })
    }
  }

  // A later fix can raise a requirer past the release an earlier fix picked for it: lift again until nothing moves.
  for (let pass = 0; pass < 3; pass++) {
    const moved = JSON.stringify([...needs])
    const broken = new Set<(typeof fixes)[number]>()
    for (const fix of fixes) {
      const restore = checkpoint()
      const result = await lift(fix.p, fix.target, [])
      if ('blockedBy' in result) {
        restore()
        broken.add(fix)
        const list = 'unlisted' in result ? unresolved : blocked
        list.push({ p: fix.p, target: fix.target, blockedBy: result.blockedBy })
      }
      else {
        for (const driver of result.drivers) fix.drivers.add(driver)
      }
    }
    fixes = fixes.filter(fix => !broken.has(fix))
    if (JSON.stringify([...needs]) === moved) break
  }

  const targets = new Map([...[...blocked, ...unresolved].map(({ p, target }) => [key(p), target] as const), ...needs])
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
    unresolved: unresolved.map(({ p, target, blockedBy }) => ({ ...plannedFix(p, target), blockedBy })),
    unfixed,
  }
}
