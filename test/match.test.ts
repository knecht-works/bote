import { describe, expect, it } from 'vitest'
import { match } from '../src/match/match.ts'
import { parseRange } from '../src/range/parse.ts'
import type { Ecosystem, InstalledPackage, Notice } from '../src/types.ts'

function notice(id: string, name: string, affected: string, patched: string | null, overrides: Partial<Notice> = {}, ecosystem: Ecosystem = 'Packagist'): Notice {
  const range = parseRange(ecosystem, affected, patched)
  return {
    id,
    ids: [id],
    related: [],
    kind: 'advisory',
    affected: [{ ecosystem, name, ranges: range.ranges, rangeConfidence: range.confidence, affectedRaw: affected, patchedRaw: patched, affectedText: affected, patched: range.patched }],
    severity: 'high',
    sourceSeverity: 'high',
    title: `Issue in ${name}`,
    titleSource: 'generated',
    url: `https://example.test/${id}`,
    sources: ['test'],
    license: 'CC-BY-4.0',
    publishedAt: '2026-11-01T00:00:00Z',
    modifiedAt: '2026-11-01T00:00:00Z',
    withdrawn: false,
    seq: 1,
    ...overrides,
  }
}

const signal = (severity: Notice['severity'], overrides: Partial<Notice> = {}) =>
  notice('BOTE-REL-12345678', 'craftcms/cms', '>= 5.0.0, < 5.11.5', '5.11.5', { kind: 'release_signal', severity, ...overrides })
const craft = (version: string, dev = false): InstalledPackage => ({ ecosystem: 'Packagist', name: 'craftcms/cms', version, dev })

describe('match', () => {
  const advisory = notice('GHSA-aaaa-aaaa-aaaa', 'craftcms/cms', '>= 4.0.0, < 4.17.0 || >= 5.0.0, < 5.11.5', '4.17.0, 5.11.5')

  it('reports an installed package inside an affected range with the fix of its own branch', () => {
    const { findings } = match([craft('5.9.0')], [advisory])
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ id: 'GHSA-aaaa-aaaa-aaaa', package: 'craftcms/cms', installedVersion: '5.9.0', status: 'affected', fixedVersion: '5.11.5', dev: false })
    expect(match([craft('4.2.0')], [advisory]).findings[0]!.fixedVersion).toBe('4.17.0')
  })

  it('reports nothing for a patched version, another package or a withdrawn notice', () => {
    expect(match([craft('5.11.5')], [advisory]).findings).toEqual([])
    expect(match([{ ...craft('5.9.0'), name: 'craftcms/commerce' }], [advisory]).findings).toEqual([])
    expect(match([craft('5.9.0')], [{ ...advisory, withdrawn: true }]).findings).toEqual([])
  })

  it('does not match a Packagist notice against an npm package of the same name', () => {
    expect(match([{ ecosystem: 'npm', name: 'craftcms/cms', version: '5.9.0', dev: false }], [advisory]).findings).toEqual([])
  })

  it('carries the dev flag into the finding', () => {
    expect(match([craft('5.9.0', true)], [advisory]).findings[0]!.dev).toBe(true)
  })

  it('marks a finding as ignored when any id of the notice is on the ignore list', () => {
    const withCve = { ...advisory, ids: ['GHSA-aaaa-aaaa-aaaa', 'CVE-2026-0001'] }
    expect(match([craft('5.9.0')], [withCve], { ignoreIds: ['CVE-2026-0001'] }).findings[0]).toMatchObject({ status: 'ignored' })
  })

  it('reports unknown instead of safe when the range could not be parsed', () => {
    const unreadable = notice('GHSA-bbbb-bbbb-bbbb', 'next', '10.x', null, {}, 'npm')
    const { findings } = match([{ ecosystem: 'npm', name: 'next', version: '15.0.0', dev: false }], [unreadable])
    expect(findings[0]).toMatchObject({ status: 'unknown', statusReason: 'unparsed_range', fixedVersion: null })
  })

  it('lists a non comparable installed version as skipped, never as unaffected', () => {
    const result = match([craft('dev-main')], [advisory])
    expect(result.findings).toEqual([])
    expect(result.skipped).toEqual([{ package: 'craftcms/cms', version: 'dev-main', reason: 'version_not_comparable' }])
  })

  describe('release signals', () => {
    it('shows high, critical and unknown signals by default and counts the rest', () => {
      expect(match([craft('5.9.0')], [signal('high')]).findings).toHaveLength(1)
      expect(match([craft('5.9.0')], [signal('unknown')]).findings).toHaveLength(1)
      expect(match([craft('5.9.0')], [signal('low')])).toMatchObject({ findings: [], suppressedSignals: 1 })
    })

    it('honours signals all and none', () => {
      expect(match([craft('5.9.0')], [signal('low')], { signals: 'all' }).findings).toHaveLength(1)
      expect(match([craft('5.9.0')], [signal('critical')], { signals: 'none' })).toMatchObject({ findings: [], suppressedSignals: 1 })
    })

    it('hides a signal once an advisory with the same fix version or a related id matches', () => {
      expect(match([craft('5.9.0')], [signal('high'), advisory]).findings.map(f => f.id)).toEqual(['GHSA-aaaa-aaaa-aaaa'])
      const other = notice('GHSA-cccc-cccc-cccc', 'craftcms/cms', '>= 5.0.0, < 5.12.0', '5.12.0')
      expect(match([craft('5.9.0')], [signal('high', { related: ['GHSA-cccc-cccc-cccc'] }), other]).findings.map(f => f.id)).toEqual(['GHSA-cccc-cccc-cccc'])
      expect(match([craft('5.9.0')], [signal('high'), other]).findings).toHaveLength(2)
    })
  })
})
