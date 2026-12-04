export type Ecosystem = 'Packagist' | 'npm'

export type Severity = 'critical' | 'high' | 'moderate' | 'low' | 'unknown'

export type Range = { introduced: string; fixed?: string; lastAffected?: string }

export type AffectedPackage = {
  ecosystem: Ecosystem
  name: string
  ranges: Range[]
  rangeConfidence: 'parsed' | 'derived' | 'unparsed'
  affectedRaw: string | null
  patchedRaw: string | null
  affectedText: string
  patched: string[]
}

export type Notice = {
  id: string
  ids: string[]
  related: string[]
  kind: 'advisory' | 'release_signal'
  affected: AffectedPackage[]
  severity: Severity
  sourceSeverity: string | null
  title: string
  titleSource: 'generated' | 'source'
  url: string
  sources: string[]
  license: string
  publishedAt: string
  modifiedAt: string
  withdrawn: boolean
  seq: number
}

export type InstalledPackage = { ecosystem: Ecosystem; name: string; version: string; dev: boolean; requires?: Record<string, string>; replaces?: Record<string, string>; conflicts?: Record<string, string> }

export type Finding = {
  id: string
  ids: string[]
  kind: 'advisory' | 'release_signal'
  ecosystem: Ecosystem
  package: string
  installedVersion: string
  dev: boolean
  status: 'affected' | 'ignored' | 'unknown'
  statusReason?: string
  severity: Severity
  sourceSeverity: string | null
  fixedVersion: string | null
  patched: string[]
  title: string
  url: string
  publishedAt: string
}

export type MatchResult = {
  findings: Finding[]
  skipped: { package: string; version: string; reason: string }[]
  suppressedSignals: number
}
