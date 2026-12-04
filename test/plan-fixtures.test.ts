import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { planUpdates } from '../src/plan/plan.ts'
import { compareVersions } from '../src/version/index.ts'
import type { PlanFixture } from '../scripts/record-plan-fixture.ts'

// Recorded from real projects with scripts/record-plan-fixture.ts; the truth comes from Composer and npm themselves.
const root = new URL('./fixtures/plans/', import.meta.url)
const fixtures = existsSync(root) ? readdirSync(root).filter(file => file.endsWith('.json.gz')) : []
// Misses the planner is known to make, so that a change shows up as a new one.
const known = existsSync(new URL('known-misses.json', root)) ? JSON.parse(readFileSync(new URL('known-misses.json', root), 'utf8')) as Record<string, string[]> : {}
const unknown = (file: string, kind: string, wrong: string[]) => wrong.map(entry => `${kind}: ${entry}`).filter(entry => !known[file]?.includes(entry))

// The truth judges only findings with a fixed version.
const judged = <T extends { fixedVersion: string | null }>(fix: { closes: T[] }) => fix.closes.filter(f => f.fixedVersion !== null)

describe.each(fixtures)('plan of %s', (file) => {
  const fixture = JSON.parse(gunzipSync(readFileSync(new URL(file, root))).toString('utf8')) as PlanFixture
  const plan = planUpdates(fixture.ecosystem, fixture.packages, fixture.notices, {
    roots: fixture.roots,
    platform: fixture.platform,
    dev: fixture.ecosystem === 'npm' ? undefined : false,
    versions: async name => fixture.registry[name] ?? [],
  })
  const truthOf = (fix: { package: string; installed: string }) => fixture.truth[`${fix.package}@${fix.installed}`]
  const verdicts = (fix: { package: string; installed: string }) => Object.values(truthOf(fix)?.fixable ?? {})
  // What Composer says about the highest fixed version the planned release reaches.
  const verdictAt = (fix: { package: string; installed: string; target: string }) => Object.entries(truthOf(fix)?.fixable ?? {})
    .filter(([version]) => compareVersions(fixture.ecosystem, version, fix.target) <= 0)
    .toSorted(([a], [b]) => compareVersions(fixture.ecosystem, b, a))[0]?.[1]

  it('promises a plain update only what the plain update brings', async () => {
    const wrong = (await plan).transitive
      .filter(fix => judged(fix).some(f => !truthOf(fix)?.plainCloses.includes(f.id)))
      .map(fix => `${fix.package} ${fix.installed} -> ${fix.target}`)
    expect(unknown(file, 'transitive', wrong)).toEqual([])
  })

  it('blocks only fixes that nothing can install', async () => {
    const { blocked } = await plan
    const wrong = blocked
      .filter(fix => verdicts(fix).includes(true) || (!verdicts(fix).includes('removed') && (truthOf(fix)?.plainCloses.length ?? 0) > 0))
      .map(fix => `${fix.package} ${fix.installed} -> ${fix.target} by ${JSON.stringify(fix.blockedBy)}`)
    expect(unknown(file, 'blocked', wrong)).toEqual([])
  })

  it('suggests only updates that can be installed', async () => {
    const wrong = (await plan).updates
      .flatMap(update => [update, ...update.unlocks])
      .filter(fix => fix.closes.length > 0 && verdictAt(fix) === false && !judged(fix).every(f => truthOf(fix)?.plainCloses.includes(f.id)))
      .map(fix => `${fix.package} ${fix.installed} -> ${fix.target}`)
    expect(unknown(file, 'update', wrong)).toEqual([])
  })
})
