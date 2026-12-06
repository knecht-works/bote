import { describe, expect, it } from 'vitest'
import { buildNotices } from '../server/pipeline.ts'
import type { Contribution, SourceInfo } from '../server/pipeline.ts'
import type { SourceAdvisory } from '../server/types.ts'

const sources = new Map<string, SourceInfo>([
  ['github-advisories:craftcms/cms', { vendor: true, license: 'CC0-1.0' }],
  ['changelog:craftcms/cms@5.x', { vendor: true, license: 'CC0-1.0' }],
  ['osv:Packagist', { vendor: false, license: 'CC-BY-4.0' }],
])

function advisory(overrides: Partial<SourceAdvisory>): SourceAdvisory {
  return {
    sourceId: 'GHSA-aaaa-aaaa-aaaa',
    kind: 'advisory',
    packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 5.0.0, < 5.11.5', patched: '5.11.5' }],
    severity: 'high',
    ids: ['GHSA-aaaa-aaaa-aaaa'],
    cwes: ['CWE-89'],
    title: null,
    url: 'https://github.com/craftcms/cms/security/advisories/GHSA-aaaa-aaaa-aaaa',
    publishedAt: '2026-10-07T10:00:00Z',
    updatedAt: '2026-10-08T10:00:00Z',
    withdrawnAt: null,
    ...overrides,
  }
}

const vendor = (overrides: Partial<SourceAdvisory> = {}): Contribution =>
  ({ source: 'github-advisories:craftcms/cms', firstSeenAt: '2026-11-01T00:00:00Z', advisory: advisory(overrides) })
const osv = (overrides: Partial<SourceAdvisory> = {}): Contribution => ({
  source: 'osv:Packagist',
  firstSeenAt: '2026-11-01T00:00:00Z',
  advisory: advisory({
    ids: ['GHSA-aaaa-aaaa-aaaa', 'CVE-2026-1000'],
    title: 'Craft CMS has a SQL injection',
    severity: 'HIGH',
    url: 'https://github.com/advisories/GHSA-aaaa-aaaa-aaaa',
    ...overrides,
  }),
})
const signal = (overrides: Partial<SourceAdvisory> = {}): Contribution => ({
  source: 'changelog:craftcms/cms@5.x',
  firstSeenAt: '2026-11-01T00:00:00Z',
  advisory: advisory({
    sourceId: 'craftcms/cms@5.11.5',
    kind: 'release_signal',
    packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: null, patched: '5.11.5' }],
    ids: [],
    cwes: [],
    url: 'https://github.com/craftcms/cms/releases/tag/5.11.5',
    publishedAt: '2026-10-07T00:00:00Z',
    updatedAt: null,
    ...overrides,
  }),
})

describe('buildNotices', () => {
  it('builds one notice from a vendor advisory with a generated title', () => {
    const { notices, issues } = buildNotices([vendor()], sources)
    expect(issues).toEqual([])
    expect(notices).toEqual([{
      id: 'GHSA-aaaa-aaaa-aaaa',
      ids: ['GHSA-aaaa-aaaa-aaaa'],
      related: [],
      kind: 'advisory',
      affected: [{
        ecosystem: 'Packagist',
        name: 'craftcms/cms',
        ranges: [{ introduced: '5.0.0', fixed: '5.11.5' }],
        rangeConfidence: 'parsed',
        affectedRaw: '>= 5.0.0, < 5.11.5',
        patchedRaw: '5.11.5',
        affectedText: '>= 5.0.0, < 5.11.5',
        patched: ['5.11.5'],
      }],
      severity: 'high',
      sourceSeverity: 'high',
      title: 'SQL Injection in craftcms/cms (high), fixed in 5.11.5',
      titleSource: 'generated',
      url: 'https://github.com/craftcms/cms/security/advisories/GHSA-aaaa-aaaa-aaaa',
      sources: ['github-advisories:craftcms/cms'],
      license: 'CC0-1.0',
      publishedAt: '2026-10-07T10:00:00Z',
      modifiedAt: '2026-10-08T10:00:00Z',
      withdrawn: false,
    }])
  })

  it('merges two sources that share an id into one notice where the vendor wins', () => {
    const { notices, issues } = buildNotices([
      osv({ packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 5.0.0, < 5.11.4', patched: '5.11.4' }] }),
      vendor(),
    ], sources)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      id: 'GHSA-aaaa-aaaa-aaaa',
      ids: ['CVE-2026-1000', 'GHSA-aaaa-aaaa-aaaa'],
      sources: ['github-advisories:craftcms/cms', 'osv:Packagist'],
      title: 'Craft CMS has a SQL injection',
      titleSource: 'source',
      license: 'CC-BY-4.0',
      url: 'https://github.com/craftcms/cms/security/advisories/GHSA-aaaa-aaaa-aaaa',
    })
    expect(notices[0]!.affected[0]!.patched).toEqual(['5.11.5'])
    expect(issues.map(issue => issue.code)).toEqual(['range_mismatch'])
  })

  it('extends a range that ends below its fix up to the fix', () => {
    const { notices } = buildNotices([vendor({ packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '<= 5.11.1', patched: '5.11.4' }] })], sources)
    expect(notices[0]!.affected[0]).toMatchObject({ ranges: [{ introduced: '0', fixed: '5.11.4' }], affectedText: '< 5.11.4' })
  })

  it('keeps the gap below a fix when another affected range starts in it', () => {
    const { notices } = buildNotices([vendor({ packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 4.0.0, < 4.1.0 || >= 4.5.0, < 4.5.3', patched: '4.5.3' }] })], sources)
    expect(notices[0]!.affected[0]!.affectedText).toBe('>= 4.0.0, < 4.1.0 || >= 4.5.0, < 4.5.3')
  })

  it('prefers a range that a ">" did not widen over one from the same kind of source', () => {
    const widened = osv({ packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>5.11.3, <5.11.5', patched: '5.11.5' }] })
    const exact = { ...osv({ packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 5.11.4, < 5.11.5', patched: '5.11.5' }] }), source: 'packagist' }
    const { notices } = buildNotices([widened, exact], new Map([...sources, ['packagist', { vendor: false, license: 'Unlicense' }]]))
    expect(notices[0]!.affected[0]!.affectedText).toBe('>= 5.11.4, < 5.11.5')
  })

  it('takes the license from the source whose title it shows', () => {
    const { notices } = buildNotices([vendor({ title: 'SQL injection in the element index' }), osv()], sources)
    expect(notices[0]).toMatchObject({ title: 'SQL injection in the element index', titleSource: 'source', license: 'CC0-1.0' })
  })

  it('falls back to OSV only when the vendor range is unreadable, and records why', () => {
    const { notices, issues } = buildNotices([vendor({ packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '5.x', patched: '5.11.5' }] }), osv()], sources)
    expect(notices[0]!.affected[0]).toMatchObject({ rangeConfidence: 'parsed', ranges: [{ introduced: '5.0.0', fixed: '5.11.5' }] })
    expect(issues.map(issue => issue.code)).toEqual(['unparsed_range', 'range_taken_from_other_source'])
  })

  it('publishes an unreadable range unparsed with its raw text', () => {
    const { notices, issues } = buildNotices([vendor({ packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '5.x', patched: null }] })], sources)
    expect(notices[0]!.affected[0]).toMatchObject({ rangeConfidence: 'unparsed', ranges: [], affectedRaw: '5.x', affectedText: '5.x', patched: [] })
    expect(issues.map(issue => issue.code)).toEqual(['unparsed_range', 'missing_patched'])
  })

  it('combines several entries of one package and keeps all affected packages', () => {
    const { notices } = buildNotices([vendor({
      packages: [
        { ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 4.0.0, < 4.17.0', patched: '4.17.0' },
        { ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 5.0.0, < 5.11.5', patched: '5.11.5' },
        { ecosystem: 'npm', name: '@craftcms/vue', affected: '< 1.2.0', patched: '1.2.0' },
        { ecosystem: 'pip', name: 'unrelated', affected: '< 1', patched: '1' },
      ],
    })], sources)
    expect(notices[0]!.affected.map(affected => [affected.name, affected.affectedText, affected.patched])).toEqual([
      ['craftcms/cms', '>= 4.0.0, < 4.17.0 || >= 5.0.0, < 5.11.5', ['4.17.0', '5.11.5']],
      ['@craftcms/vue', '< 1.2.0', ['1.2.0']],
    ])
    expect(notices[0]!.title).toBe('SQL Injection in craftcms/cms and 1 more (high), fixed in 4.17.0, 5.11.5')
  })

  it('never guesses a severity', () => {
    const { notices } = buildNotices([vendor({ severity: null, cwes: [] })], sources)
    expect(notices[0]).toMatchObject({ severity: 'unknown', sourceSeverity: null, title: 'Vulnerability in craftcms/cms, fixed in 5.11.5' })
    expect(buildNotices([vendor({ severity: 'medium' })], sources).notices[0]!.severity).toBe('moderate')
  })

  it('lets the vendor decide about withdrawal, and OSV only where no vendor reports', () => {
    expect(buildNotices([vendor({ withdrawnAt: '2026-11-01T00:00:00Z' }), osv()], sources).notices[0]!.withdrawn).toBe(true)
    expect(buildNotices([vendor(), osv({ withdrawnAt: '2026-11-01T00:00:00Z' })], sources).notices[0]!.withdrawn).toBe(false)
    expect(buildNotices([osv({ withdrawnAt: '2026-11-01T00:00:00Z' })], sources).notices[0]!.withdrawn).toBe(true)
  })

  it('treats a package as unreadable when one of its entries has no range, instead of publishing half of it', () => {
    const { notices, issues } = buildNotices([vendor({
      packages: [
        { ecosystem: 'Packagist', name: 'craftcms/cms', affected: null, patched: '4.17.0' },
        { ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 5.0.0, < 5.11.5', patched: '5.11.5' },
      ],
    })], sources)
    expect(notices[0]!.affected[0]).toMatchObject({ rangeConfidence: 'unparsed', patched: ['4.17.0', '5.11.5'] })
    expect(issues.map(issue => issue.code)).toEqual(['unparsed_range'])
  })

  it('records an advisory that names no package instead of dropping it silently', () => {
    const { notices, issues } = buildNotices([vendor({ packages: [] })], sources)
    expect(notices).toEqual([])
    expect(issues.map(issue => issue.code)).toEqual(['no_affected_package'])
  })

  it('uses the first sighting as publication date when no source states one', () => {
    expect(buildNotices([vendor({ publishedAt: null, updatedAt: null })], sources).notices[0]).toMatchObject({
      publishedAt: '2026-11-01T00:00:00Z',
      modifiedAt: '2026-11-01T00:00:00Z',
    })
  })

  it('turns a release signal into its own notice with a derived range and a stable id', () => {
    const { notices } = buildNotices([signal({ ids: ['GHSA-zzzz-zzzz-zzzz'] })], sources)
    expect(notices[0]).toMatchObject({
      id: 'BOTE-REL-ae745e33',
      kind: 'release_signal',
      related: ['GHSA-zzzz-zzzz-zzzz'],
      title: 'Security release craftcms/cms 5.11.5 (high)',
      affected: [{ ranges: [{ introduced: '5.0.0', fixed: '5.11.5' }], rangeConfidence: 'derived', affectedRaw: null, patched: ['5.11.5'] }],
    })
    expect(buildNotices([signal()], sources).notices[0]!.id).toBe(notices[0]!.id)
  })

  it('records a release signal whose package could not be determined instead of dropping it silently', () => {
    const { notices, issues } = buildNotices([signal({ sourceId: 'https://plugins.craftcms.com/saml-sp@5.2.8', packages: [] })], sources)
    expect(notices).toEqual([])
    expect(issues.map(issue => issue.code)).toEqual(['no_affected_package'])
  })

  it('keeps a release signal next to an advisory and links the advisory with the same fix version', () => {
    const { notices } = buildNotices([signal(), vendor()], sources)
    expect(notices.map(notice => notice.kind).toSorted()).toEqual(['advisory', 'release_signal'])
    expect(notices.find(notice => notice.kind === 'release_signal')!.related).toEqual(['GHSA-aaaa-aaaa-aaaa'])
  })
})
