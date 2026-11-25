import { inRanges } from '../range/parse.ts'
import type { AffectedPackage, Finding, InstalledPackage, MatchResult, Notice, Severity } from '../types.ts'
import { compareVersions, isComparableVersion } from '../version/index.ts'

export type MatchOptions = { ignoreIds?: string[]; signals?: 'high' | 'all' | 'none' }

const severityOrder: Severity[] = ['critical', 'high', 'unknown', 'moderate', 'low']

function major(version: string): string {
  return version.replace(/^v/, '').split('.')[0]!
}

function fixedVersion(installed: InstalledPackage, patched: string[]): string | null {
  const above = patched
    .filter(version => compareVersions(installed.ecosystem, version, installed.version) > 0)
    .toSorted((a, b) => compareVersions(installed.ecosystem, a, b))
  return above.find(version => major(version) === major(installed.version)) ?? above[0] ?? null
}

function packageKey(ecosystem: string, name: string): string {
  return `${ecosystem}:${ecosystem === 'Packagist' ? name.toLowerCase() : name}`
}

export function match(packages: InstalledPackage[], notices: Notice[], options: MatchOptions = {}): MatchResult {
  const signals = options.signals ?? 'high'
  const ignored = new Set(options.ignoreIds)
  const byPackage = new Map<string, { notice: Notice; affected: AffectedPackage }[]>()
  for (const notice of notices) {
    if (notice.withdrawn) continue
    for (const affected of notice.affected) {
      const key = packageKey(affected.ecosystem, affected.name)
      byPackage.set(key, [...(byPackage.get(key) ?? []), { notice, affected }])
    }
  }

  const result: MatchResult = { findings: [], skipped: [], suppressedSignals: 0 }
  for (const installed of packages) {
    const candidates = byPackage.get(packageKey(installed.ecosystem, installed.name))
    if (!candidates) continue
    const comparable = isComparableVersion(installed.ecosystem, installed.version)

    const hits: { notice: Notice; affected: AffectedPackage; finding: Finding }[] = []
    for (const { notice, affected } of candidates) {
      const unknown = affected.rangeConfidence === 'unparsed'
      if (!unknown && !comparable) continue
      if (!unknown && !inRanges(installed.ecosystem, installed.version, affected.ranges)) continue
      const isIgnored = [notice.id, ...notice.ids].some(id => ignored.has(id))
      hits.push({
        notice,
        affected,
        finding: {
          id: notice.id,
          ids: notice.ids,
          kind: notice.kind,
          ecosystem: installed.ecosystem,
          package: installed.name,
          installedVersion: installed.version,
          dev: installed.dev,
          status: isIgnored ? 'ignored' : unknown ? 'unknown' : 'affected',
          ...(isIgnored ? { statusReason: 'ignored_by_project' } : unknown ? { statusReason: 'unparsed_range' } : {}),
          severity: notice.severity,
          sourceSeverity: notice.sourceSeverity,
          fixedVersion: comparable ? fixedVersion(installed, affected.patched) : null,
          patched: affected.patched,
          title: notice.title,
          url: notice.url,
          publishedAt: notice.publishedAt,
        },
      })
    }

    if (!comparable && candidates.some(({ affected }) => affected.rangeConfidence !== 'unparsed')) {
      result.skipped.push({ package: installed.name, version: installed.version, reason: 'version_not_comparable' })
    }

    const advisories = hits.filter(hit => hit.notice.kind === 'advisory')
    for (const hit of hits) {
      if (hit.notice.kind === 'release_signal') {
        const covered = advisories.some(advisory =>
          [advisory.notice.id, ...advisory.notice.ids].some(id => hit.notice.related.includes(id))
          || advisory.affected.patched.some(version => hit.affected.patched.includes(version)))
        if (covered) continue
        if (signals === 'none' || (signals === 'high' && !['critical', 'high', 'unknown'].includes(hit.notice.severity))) {
          result.suppressedSignals++
          continue
        }
      }
      result.findings.push(hit.finding)
    }
  }

  result.findings.sort((a, b) =>
    severityOrder.indexOf(a.severity) - severityOrder.indexOf(b.severity) || a.package.localeCompare(b.package) || a.id.localeCompare(b.id))
  return result
}
