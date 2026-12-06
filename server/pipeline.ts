import { createHash } from 'node:crypto'
import { formatRanges, parseRange } from '../src/range/parse.ts'
import type { ParsedRange } from '../src/range/parse.ts'
import type { AffectedPackage, Ecosystem, Notice, Range, Severity } from '../src/types.ts'
import { compareVersions, isComparableVersion } from '../src/version/index.ts'
import type { SourceAdvisory } from './types.ts'

export type Contribution = { source: string; firstSeenAt: string; advisory: SourceAdvisory }
export type SourceInfo = { vendor: boolean; license: string }
export type Issue = { source: string; noticeId: string; code: string; raw: string }
export type BuiltNotice = Omit<Notice, 'seq'>

const severities: Record<string, Severity> = {
  'critical': 'critical',
  'high': 'high',
  'moderate': 'moderate',
  'medium': 'moderate',
  'low': 'low',
}

export function mapSeverity(raw: string | null): Severity {
  return severities[raw?.trim().toLowerCase() ?? ''] ?? 'unknown'
}

const weaknesses: Record<string, string> = {
  'CWE-20': 'Improper Input Validation',
  'CWE-22': 'Path Traversal',
  'CWE-23': 'Path Traversal',
  'CWE-74': 'Injection',
  'CWE-77': 'Command Injection',
  'CWE-78': 'OS Command Injection',
  'CWE-79': 'Cross-Site Scripting',
  'CWE-80': 'Cross-Site Scripting',
  'CWE-83': 'Cross-Site Scripting',
  'CWE-89': 'SQL Injection',
  'CWE-94': 'Code Injection',
  'CWE-116': 'Improper Output Encoding',
  'CWE-200': 'Information Disclosure',
  'CWE-269': 'Privilege Escalation',
  'CWE-284': 'Improper Access Control',
  'CWE-285': 'Improper Authorization',
  'CWE-287': 'Improper Authentication',
  'CWE-288': 'Authentication Bypass',
  'CWE-306': 'Missing Authentication',
  'CWE-346': 'Origin Validation Error',
  'CWE-352': 'Cross-Site Request Forgery',
  'CWE-400': 'Denial of Service',
  'CWE-434': 'Unrestricted File Upload',
  'CWE-444': 'HTTP Request Smuggling',
  'CWE-470': 'Unsafe Reflection',
  'CWE-502': 'Deserialization of Untrusted Data',
  'CWE-524': 'Cache Poisoning',
  'CWE-601': 'Open Redirect',
  'CWE-639': 'Insecure Direct Object Reference',
  'CWE-770': 'Denial of Service',
  'CWE-862': 'Missing Authorization',
  'CWE-863': 'Incorrect Authorization',
  'CWE-915': 'Mass Assignment',
  'CWE-918': 'Server-Side Request Forgery',
  'CWE-1321': 'Prototype Pollution',
  'CWE-1333': 'Regular Expression Denial of Service',
  'CWE-1336': 'Template Injection',
}

export function generateTitle(notice: Pick<Notice, 'kind' | 'affected' | 'severity'>, cwes: string[]): string {
  const first = notice.affected[0]!
  const more = notice.affected.length > 1 ? ` and ${notice.affected.length - 1} more` : ''
  const level = notice.severity === 'unknown' ? '' : ` (${notice.severity})`
  if (notice.kind === 'release_signal') return `Security release ${first.name} ${first.patched.join(', ')}${level}`
  const weakness = cwes.map(cwe => weaknesses[cwe]).find(Boolean) ?? 'Vulnerability'
  const fix = first.patched.length > 0 ? `, fixed in ${first.patched.join(', ')}` : ''
  return `${weakness} in ${first.name}${more}${level}${fix}`
}

type Candidate = { contribution: Contribution; affectedRaw: string | null; patchedRaw: string | null; parsed: ParsedRange }

const isEcosystem = (value: string): value is Ecosystem => value === 'Packagist' || value === 'npm'
const usable = ({ parsed }: Candidate) => parsed.confidence !== 'unparsed' && !parsed.problems.includes('patched_in_range')

const isBlank = (value: string | null) => value === null || value.trim() === ''

function joinAffected(values: (string | null)[]): string | null {
  return values.some(isBlank) ? null : values.join(' || ')
}

function joinPatched(values: (string | null)[]): string | null {
  const present = values.filter(value => !isBlank(value))
  return present.length > 0 ? present.join(', ') : null
}

// A maintainer often names the last version they tested ("<= 7.1.1, fixed in 7.4.0"); the releases in between are affected too.
// Another range starting in the gap means the gap is a branch that was never affected.
function reachFix(ecosystem: Ecosystem, ranges: Range[], patched: string[]): Range[] {
  return ranges.map((range) => {
    const upper = range.fixed ?? range.lastAffected
    if (upper === undefined) return range
    const fix = patched.filter(version => compareVersions(ecosystem, version, upper) > 0).toSorted((a, b) => compareVersions(ecosystem, a, b))[0]
    if (fix === undefined || patched.includes(upper)) return range
    const inGap = ranges.some(other => other !== range && other.introduced !== '0'
      && compareVersions(ecosystem, other.introduced, upper) >= 0 && compareVersions(ecosystem, other.introduced, fix) < 0)
    return inGap ? range : { introduced: range.introduced, fixed: fix }
  })
}

function candidates(group: Contribution[], issues: Issue[], noticeId: string): Map<string, { ecosystem: Ecosystem; name: string; list: Candidate[] }> {
  const packages = new Map<string, { ecosystem: Ecosystem; name: string; list: Candidate[] }>()
  for (const contribution of group) {
    const own = new Map<string, { ecosystem: Ecosystem; name: string; affected: (string | null)[]; patched: (string | null)[] }>()
    for (const pkg of contribution.advisory.packages) {
      if (!isEcosystem(pkg.ecosystem) || pkg.name === '') {
        issues.push({ source: contribution.source, noticeId, code: 'unsupported_package', raw: `${pkg.ecosystem}:${pkg.name}` })
        continue
      }
      const name = pkg.ecosystem === 'Packagist' ? pkg.name.toLowerCase() : pkg.name
      const entry = own.get(`${pkg.ecosystem}:${name}`) ?? { ecosystem: pkg.ecosystem, name, affected: [], patched: [] }
      entry.affected.push(pkg.affected)
      entry.patched.push(pkg.patched)
      own.set(`${pkg.ecosystem}:${name}`, entry)
    }
    for (const [key, { ecosystem, name, affected, patched }] of own) {
      const affectedRaw = joinAffected(affected)
      const patchedRaw = joinPatched(patched)
      const entry = packages.get(key) ?? { ecosystem, name, list: [] }
      entry.list.push({ contribution, affectedRaw, patchedRaw, parsed: parseRange(ecosystem, affectedRaw, patchedRaw) })
      packages.set(key, entry)
    }
  }
  return packages
}

function buildAdvisory(group: Contribution[], sources: Map<string, SourceInfo>, issues: Issue[]): BuiltNotice | null {
  const ids = [...new Set(group.flatMap(({ advisory }) => advisory.ids))].toSorted()
  const id = ids.find(value => value.startsWith('GHSA-')) ?? ids.find(value => value.startsWith('CVE-')) ?? group[0]!.advisory.sourceId

  const affected: AffectedPackage[] = []
  for (const { ecosystem, name, list } of candidates(group, issues, id).values()) {
    const first = list[0]!
    const vendor = (candidate: Candidate) => sources.get(candidate.contribution.source)!.vendor
    const best = list.find(usable)
    const exact = best?.parsed.widened ? list.find(candidate => usable(candidate) && !candidate.parsed.widened && vendor(candidate) === vendor(best)) : undefined
    const picked = exact ?? best ?? list.find(({ parsed }) => parsed.confidence !== 'unparsed') ?? first
    for (const code of first.parsed.problems) {
      issues.push({ source: first.contribution.source, noticeId: id, code, raw: `${name}: ${first.affectedRaw} -> ${first.patchedRaw}` })
    }
    if (picked !== first) {
      issues.push({ source: first.contribution.source, noticeId: id, code: 'range_taken_from_other_source', raw: `${name}: ${picked.contribution.source}` })
    }
    const other = list.find(candidate => candidate !== picked && usable(candidate))
    if (usable(picked) && other && formatRanges(other.parsed.ranges) !== formatRanges(picked.parsed.ranges)) {
      issues.push({
        source: picked.contribution.source,
        noticeId: id,
        code: 'range_mismatch',
        raw: `${name}: ${formatRanges(picked.parsed.ranges)} vs ${other.contribution.source}: ${formatRanges(other.parsed.ranges)}`,
      })
    }
    const ranges = reachFix(ecosystem, picked.parsed.ranges, picked.parsed.patched)
    affected.push({
      ecosystem,
      name,
      ranges,
      rangeConfidence: picked.parsed.confidence,
      affectedRaw: picked.affectedRaw,
      patchedRaw: picked.patchedRaw,
      affectedText: picked.parsed.confidence === 'unparsed' ? picked.affectedRaw ?? '' : formatRanges(ranges),
      patched: picked.parsed.patched,
    })
  }
  if (affected.length === 0) {
    if (group.every(({ advisory }) => advisory.packages.length === 0)) {
      issues.push({ source: group[0]!.source, noticeId: id, code: 'no_affected_package', raw: group[0]!.advisory.url })
    }
    return null
  }

  const vendors = group.filter(({ source }) => sources.get(source)!.vendor)
  const rated = group.find(({ advisory }) => mapSeverity(advisory.severity) !== 'unknown') ?? group[0]!
  const severity = mapSeverity(rated.advisory.severity)
  const titled = group.find(({ advisory }) => advisory.title !== null)
  const foreign = group.find(({ source }) => !sources.get(source)!.vendor)
  const published = group.map(({ advisory }) => advisory.publishedAt).filter(value => value !== null).toSorted()[0]
    ?? group.map(({ firstSeenAt }) => firstSeenAt).toSorted()[0]!
  const modified = group.flatMap(({ advisory }) => [advisory.updatedAt, advisory.publishedAt]).filter(value => value !== null).toSorted().at(-1) ?? published

  return {
    id,
    ids,
    related: [],
    kind: 'advisory',
    affected,
    severity,
    sourceSeverity: rated.advisory.severity,
    title: titled?.advisory.title ?? generateTitle({ kind: 'advisory', affected, severity }, [...new Set(group.flatMap(({ advisory }) => advisory.cwes))]),
    titleSource: titled ? 'source' : 'generated',
    url: group[0]!.advisory.url,
    sources: [...new Set(group.map(({ source }) => source))],
    license: sources.get((titled ?? foreign ?? group[0]!).source)!.license,
    publishedAt: published,
    modifiedAt: modified,
    withdrawn: (vendors.length > 0 ? vendors : group).every(({ advisory }) => advisory.withdrawnAt !== null),
  }
}

function buildSignal({ source, advisory, firstSeenAt }: Contribution, sources: Map<string, SourceInfo>, issues: Issue[]): BuiltNotice | null {
  const id = `BOTE-REL-${createHash('sha256').update(advisory.sourceId).digest('hex').slice(0, 8)}`
  const affected: AffectedPackage[] = []
  for (const pkg of advisory.packages) {
    if (!isEcosystem(pkg.ecosystem) || pkg.patched === null) {
      issues.push({ source, noticeId: id, code: 'unsupported_package', raw: `${pkg.ecosystem}:${pkg.name}` })
      continue
    }
    const version = pkg.patched.replace(/^v/, '')
    const comparable = isComparableVersion(pkg.ecosystem, version)
    if (!comparable) issues.push({ source, noticeId: id, code: 'unparsed_range', raw: `${pkg.name}: ${pkg.patched}` })
    const ranges = comparable ? [{ introduced: `${version.split('.')[0]}.0.0`, fixed: version }] : []
    affected.push({
      ecosystem: pkg.ecosystem,
      name: pkg.ecosystem === 'Packagist' ? pkg.name.toLowerCase() : pkg.name,
      ranges,
      rangeConfidence: comparable ? 'derived' : 'unparsed',
      affectedRaw: null,
      patchedRaw: pkg.patched,
      affectedText: formatRanges(ranges),
      patched: comparable ? [version] : [],
    })
  }
  if (affected.length === 0) {
    if (advisory.packages.length === 0) issues.push({ source, noticeId: id, code: 'no_affected_package', raw: `${advisory.sourceId} ${advisory.url}` })
    return null
  }

  const severity = mapSeverity(advisory.severity)
  const published = advisory.publishedAt ?? firstSeenAt
  return {
    id,
    ids: [id],
    related: [...advisory.ids].toSorted(),
    kind: 'release_signal',
    affected,
    severity,
    sourceSeverity: advisory.severity,
    title: generateTitle({ kind: 'release_signal', affected, severity }, []),
    titleSource: 'generated',
    url: advisory.url,
    sources: [source],
    license: sources.get(source)!.license,
    publishedAt: published,
    modifiedAt: advisory.updatedAt ?? published,
    withdrawn: advisory.withdrawnAt !== null,
  }
}

function groupByIds(contributions: Contribution[]): Contribution[][] {
  const parent = new Map<string, string>()
  const find = (key: string): string => {
    let root = key
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!
    parent.set(key, root)
    return root
  }
  for (const { advisory } of contributions) {
    const [first, ...rest] = advisory.ids.length > 0 ? advisory.ids : [advisory.sourceId]
    for (const id of rest) parent.set(find(id), find(first!))
  }
  const groups = new Map<string, Contribution[]>()
  for (const contribution of contributions) {
    const root = find(contribution.advisory.ids[0] ?? contribution.advisory.sourceId)
    groups.set(root, [...(groups.get(root) ?? []), contribution])
  }
  return [...groups.values()]
}

// Read at every rebuild, so an entry stored before its link counted still merges with the advisory it links to.
function withLinkedGhsa(contribution: Contribution): Contribution {
  const ghsa = contribution.advisory.url.match(/^https:\/\/github\.com\/(?:[^/]+\/[^/]+\/security\/)?advisories\/(GHSA-[\w-]+)$/)?.[1]
  if (contribution.advisory.kind !== 'advisory' || !ghsa || contribution.advisory.ids.includes(ghsa)) return contribution
  return { ...contribution, advisory: { ...contribution.advisory, ids: [...contribution.advisory.ids, ghsa] } }
}

export function buildNotices(contributions: Contribution[], sources: Map<string, SourceInfo>): { notices: BuiltNotice[]; issues: Issue[] } {
  const order = [...sources.keys()]
  const rank = ({ source }: Contribution) => (sources.get(source)!.vendor ? 0 : order.length) + order.indexOf(source)
  const known = contributions.filter(({ source }) => sources.has(source)).map(withLinkedGhsa).toSorted((a, b) => rank(a) - rank(b))

  const issues: Issue[] = []
  const advisories = groupByIds(known.filter(({ advisory }) => advisory.kind === 'advisory'))
    .map(group => buildAdvisory(group, sources, issues))
    .filter(notice => notice !== null)
  const signalSources = new Map(known.filter(({ advisory }) => advisory.kind === 'release_signal')
    .toReversed().map(contribution => [contribution.advisory.sourceId, contribution]))
  const signals = [...signalSources.values()]
    .map(contribution => buildSignal(contribution, sources, issues))
    .filter(notice => notice !== null)

  for (const signal of signals) {
    const sameFix = advisories.filter(advisory => !advisory.withdrawn && advisory.affected.some(affected =>
      signal.affected.some(own => own.ecosystem === affected.ecosystem && own.name === affected.name && own.patched.some(version => affected.patched.includes(version)))))
    signal.related = [...new Set([...signal.related, ...sameFix.map(advisory => advisory.id)])].toSorted()
  }

  const notices = [...advisories, ...signals].toSorted((a, b) => a.id.localeCompare(b.id))
  const duplicate = notices.find((notice, index) => notice.id === notices[index + 1]?.id)
  if (duplicate) throw new Error(`Two notices resolve to the same id ${duplicate.id}`)
  return { notices, issues }
}
