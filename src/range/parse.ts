import type { Ecosystem, Range } from '../types.ts'
import { compareVersions, isComparableVersion } from '../version/index.ts'

export type RangeProblem = 'unparsed_range' | 'unparsed_patched' | 'missing_patched' | 'patched_in_range'

export type ParsedRange = {
  ranges: Range[]
  confidence: 'parsed' | 'derived' | 'unparsed'
  // A ">" read as ">=" covers one version more than the source says.
  widened: boolean
  patched: string[]
  problems: RangeProblem[]
}

type Interval = { lo?: string; hi?: string; hiInclusive?: boolean; loExclusive?: boolean }
type Token = { operator: string; version: string }

const TOKEN = /(>=|<=|>|<|==|=)?\s*(v?\d[0-9A-Za-z.+-]*)/g

function tokenize(segment: string): Token[] | null {
  const tokens = [...segment.matchAll(TOKEN)].map(match => ({ operator: match[1] ?? '', version: match[2]!.replace(/^v/, '') }))
  if (segment.replace(TOKEN, '').trim() !== '') return null
  return tokens
}

function splitHyphenRange(ecosystem: Ecosystem, token: string): [string, string] | null {
  for (let i = token.indexOf('-'); i !== -1; i = token.indexOf('-', i + 1)) {
    const left = token.slice(0, i)
    const right = token.slice(i + 1)
    if (/^\d+\.\d+/.test(right) && isComparableVersion(ecosystem, left) && isComparableVersion(ecosystem, right)) return [left, right]
  }
  return null
}

function parseIntervals(ecosystem: Ecosystem, raw: string): Interval[] | null {
  const intervals: Interval[] = []
  for (const group of raw.split(/\|\|?/)) {
    let current: Interval = {}
    const flush = () => {
      if (current.lo !== undefined || current.hi !== undefined) intervals.push(current)
      current = {}
    }
    for (const segment of group.split(',')) {
      const wildcard = segment.trim().match(/^(?:(\d+)\.(?:(\d+)\.)?)?\*$/)
      if (wildcard) {
        flush()
        const [, major, minor] = wildcard
        if (major === undefined) intervals.push({ lo: '0' })
        else if (minor === undefined) intervals.push({ lo: `${major}.0.0`, hi: `${Number(major) + 1}.0.0` })
        else intervals.push({ lo: `${major}.${minor}.0`, hi: `${major}.${Number(minor) + 1}.0` })
        continue
      }
      const tokens = tokenize(segment)
      if (!tokens || tokens.length === 0) return null
      const bare = tokens.filter(token => token.operator === '')
      if (bare.length > 0) {
        if (tokens.length !== 1) return null
        flush()
        const version = bare[0]!.version
        if (isComparableVersion(ecosystem, version)) intervals.push({ lo: version, hi: version, hiInclusive: true })
        else {
          const range = splitHyphenRange(ecosystem, version)
          if (!range) return null
          intervals.push({ lo: range[0], hi: range[1], hiInclusive: true })
        }
        continue
      }
      for (const { operator, version } of tokens) {
        if (!isComparableVersion(ecosystem, version)) return null
        if (operator === '>=' || operator === '>') {
          if (current.lo !== undefined || current.hi !== undefined) flush()
          current.lo = version
          current.loExclusive = operator === '>'
        }
        else if (operator === '<' || operator === '<=') {
          if (current.hi !== undefined) flush()
          current.hi = version
          current.hiInclusive = operator === '<='
        }
        else {
          flush()
          intervals.push({ lo: version, hi: version, hiInclusive: true })
        }
      }
    }
    flush()
  }
  // A lone "> 3.21.5" often means "fixed after 3.21.5"; with an upper bound, ">" is read as ">=" and covers one version too many.
  if (intervals.some(({ loExclusive, hi }) => loExclusive && hi === undefined)) return null
  // Drupal writes ">=2.0.0 <2.0.0-beta3" for the prereleases of 2.0.0: such an empty interval drops out, the rest stays.
  const valid = intervals.filter(({ lo, hi, hiInclusive }) =>
    lo === undefined || hi === undefined || compareVersions(ecosystem, lo, hi) < (hiInclusive ? 1 : 0))
  return valid.length === 0 ? null : valid
}

function branchStart(version: string, previous: string): string | null {
  const [major, minor] = version.split('.').map(part => Number.parseInt(part, 10))
  const [previousMajor, previousMinor] = previous.split('.').map(part => Number.parseInt(part, 10))
  if (major !== previousMajor) return `${major}.0.0`
  if (minor !== previousMinor) return `${major}.${minor ?? 0}.0`
  return null
}

function deriveLowerBounds(ecosystem: Ecosystem, intervals: Interval[]): { intervals: Interval[]; derived: boolean } {
  const open = intervals.filter(interval => interval.lo === undefined).toSorted((a, b) => compareVersions(ecosystem, a.hi!, b.hi!))
  if (open.length < 2 || open.length !== intervals.length) return { intervals, derived: false }
  const dropped = new Set<Interval>()
  for (let i = 1; i < open.length; i++) {
    const start = branchStart(open[i]!.hi!, open[i - 1]!.hi!)
    if (start !== null) {
      open[i]!.lo = start
    }
    else {
      const inherited = open[i - 1]!.lo
      if (inherited !== undefined) open[i]!.lo = inherited
      dropped.add(open[i - 1]!)
    }
  }
  return { intervals: intervals.filter(interval => !dropped.has(interval)), derived: true }
}

function parsePatched(ecosystem: Ecosystem, raw: string | null): { patched: string[]; problem?: RangeProblem } {
  if (raw === null || raw.trim() === '') return { patched: [], problem: 'missing_patched' }
  const patched = new Set<string>()
  let unparsed = false
  for (const segment of raw.split(',')) {
    const tokens = tokenize(segment)
    if (!tokens || tokens.length === 0) {
      unparsed = true
      continue
    }
    for (const { operator, version } of tokens) {
      if (operator === '<' || operator === '<=') continue
      if (operator === '>' || !isComparableVersion(ecosystem, version)) unparsed = true
      else patched.add(version)
    }
  }
  return {
    patched: [...patched].toSorted((a, b) => compareVersions(ecosystem, a, b)),
    ...(unparsed ? { problem: 'unparsed_patched' as const } : {}),
  }
}

export function inRanges(ecosystem: Ecosystem, version: string, ranges: Range[]): boolean {
  return ranges.some(({ introduced, fixed, lastAffected }) =>
    (introduced === '0' || compareVersions(ecosystem, version, introduced) >= 0)
    && (fixed === undefined || compareVersions(ecosystem, version, fixed) < 0)
    && (lastAffected === undefined || compareVersions(ecosystem, version, lastAffected) <= 0))
}

export function formatRanges(ranges: Range[]): string {
  return ranges.map(({ introduced, fixed, lastAffected }) => {
    if (lastAffected === introduced) return `= ${introduced}`
    return [
      introduced === '0' ? null : `>= ${introduced}`,
      fixed === undefined ? null : `< ${fixed}`,
      lastAffected === undefined ? null : `<= ${lastAffected}`,
    ].filter(Boolean).join(', ') || '*'
  }).join(' || ')
}

export function parseRange(ecosystem: Ecosystem, affectedRaw: string | null, patchedRaw: string | null): ParsedRange {
  const { patched, problem } = parsePatched(ecosystem, patchedRaw)
  const problems: RangeProblem[] = problem ? [problem] : []
  const parsed = affectedRaw === null ? null : parseIntervals(ecosystem, affectedRaw)
  if (!parsed) return { ranges: [], confidence: 'unparsed', widened: false, patched, problems: ['unparsed_range', ...problems] }

  const { intervals, derived } = deriveLowerBounds(ecosystem, parsed)
  const ranges = intervals.map(({ lo, hi, hiInclusive }): Range => ({
    introduced: lo ?? '0',
    ...(hi === undefined ? {} : hiInclusive ? { lastAffected: hi } : { fixed: hi }),
  }))
  if (patched.some(version => inRanges(ecosystem, version, ranges))) problems.push('patched_in_range')
  return { ranges, confidence: derived ? 'derived' : 'parsed', widened: intervals.some(interval => interval.loExclusive === true), patched, problems }
}
