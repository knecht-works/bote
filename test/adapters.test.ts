import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { changelog } from '../server/adapters/changelog.ts'
import { drupalAdvisories, packagistAdvisories } from '../server/adapters/composer-advisories.ts'
import { craftCriticalFeed } from '../server/adapters/craft-critical-feed.ts'
import { statamicReleases } from '../server/adapters/statamic-releases.ts'
import { githubDiscovered } from '../server/adapters/github-discovered.ts'
import { githubAdvisories } from '../server/adapters/github-advisories.ts'
import { githubLinked } from '../server/adapters/github-linked.ts'
import { kirbySecurity } from '../server/adapters/kirby-security.ts'
import { osvDump } from '../server/adapters/osv-dump.ts'
import type { OsvDumpConfig } from '../server/adapters/osv-dump.ts'
import { HttpError } from '../server/http-client.ts'
import { buildNotices } from '../server/pipeline.ts'
import type { Http } from '../server/types.ts'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/advisories/${name}`, import.meta.url), 'utf8')

function fakeHttp(pages: Record<string, { body: string; link?: string } | null>): Http & { requested: string[] } {
  const requested: string[] = []
  return {
    requested,
    async get(url) {
      requested.push(url)
      const page = pages[url]
      if (page === undefined) throw new Error(`Unexpected request ${url}`)
      return page === null ? null : { body: page.body, headers: new Headers(page.link ? { link: page.link } : {}) }
    },
  }
}

describe('github-advisories adapter', () => {
  const config = { repo: 'craftcms/cms' }
  const first = 'https://api.github.com/repos/craftcms/cms/security-advisories?per_page=100&sort=updated&direction=desc'

  it('maps a repository advisory without touching versions', () => {
    const [advisory] = githubAdvisories.parse(JSON.parse(fixture('github-craftcms_cms.json')), config)
    expect(advisory).toEqual({
      sourceId: 'GHSA-4rg3-m2h8-grqw',
      kind: 'advisory',
      packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 5.0.0, < 5.11.5', patched: '5.11.5' }],
      severity: 'medium',
      ids: ['GHSA-4rg3-m2h8-grqw'],
      cwes: ['CWE-862'],
      title: '"charts/get-new-users-data" lacks a "viewUsers" check',
      url: 'https://github.com/craftcms/cms/security/advisories/GHSA-4rg3-m2h8-grqw',
      publishedAt: '2026-11-02T19:04:30Z',
      updatedAt: '2026-11-02T19:04:30Z',
      withdrawnAt: null,
    })
  })

  it('rejects a payload whose shape has changed', () => {
    expect(() => githubAdvisories.parse([{ id: 1 }], config)).toThrow()
    expect(() => githubAdvisories.parse({ message: 'Not Found' }, config)).toThrow()
  })

  it('follows pagination and reports an unchanged list', async () => {
    const http = fakeHttp({
      [first]: { body: '[{"a":1}]', link: '<https://api.github.com/page2>; rel="next", <https://api.github.com/page9>; rel="last"' },
      'https://api.github.com/page2': { body: '[{"a":2}]' },
    })
    expect(await githubAdvisories.fetch(config, { http, cursor: null })).toEqual({ payload: [{ a: 1 }, { a: 2 }] })
    expect(await githubAdvisories.fetch(config, { http: fakeHttp({ [first]: null }), cursor: null })).toBeNull()
  })
})

const advisoriesUrl = (repo: string) => `https://api.github.com/repos/${repo}/security-advisories?per_page=100&sort=updated&direction=desc`
const metadata = (name: string, url: string) => ({ body: JSON.stringify({ packages: { [name]: [{ source: { url } }] } }) })

describe('github-discovered adapter', () => {
  it('finds the repositories of all packages of a type and reads those that changed', async () => {
    const http = fakeHttp({
      'https://packagist.org/packages/list.json?type=craft-plugin': { body: '{"packageNames":["craftcms/cms","known/unchanged","new/gone","no/repo"]}' },
      'https://repo.packagist.org/p2/craftcms/cms.json': metadata('craftcms/cms', 'https://github.com/CraftCMS/cms.git'),
      'https://repo.packagist.org/p2/new/gone.json': metadata('new/gone', 'https://github.com/new/gone'),
      'https://repo.packagist.org/p2/no/repo.json': metadata('no/repo', 'https://gitlab.com/no/repo.git'),
      [advisoriesUrl('craftcms/cms')]: { body: fixture('github-craftcms_cms.json') },
      [advisoriesUrl('known/unchanged')]: null,
    })
    const missing = http.get
    http.get = async (url, options) => {
      if (url === advisoriesUrl('new/gone')) throw new HttpError(url, 404)
      return missing(url, options)
    }
    const config = { registry: { packagistType: 'craft-plugin' }, token: 'secret' }
    const fetched = await githubDiscovered.fetch(config, { http, cursor: '{"repos":{"known/unchanged":"known/unchanged"},"offset":0}' })

    expect(JSON.parse(fetched!.cursor!).repos).toEqual({ 'craftcms/cms': 'craftcms/cms', 'known/unchanged': 'known/unchanged', 'new/gone': 'new/gone', 'no/repo': null })
    expect(githubDiscovered.parse(fetched!.payload, config).map(advisory => advisory.sourceId)).toContain('GHSA-4rg3-m2h8-grqw')
    expect(http.requested).not.toContain('https://repo.packagist.org/p2/known/unchanged.json')
  })

  it('ignores an advisory about a package that does not live in the repository', () => {
    const advisories = JSON.parse(fixture('github-craftcms_cms.json'))
    expect(githubDiscovered.parse([{ packages: ['someone/plugin'], advisories }], { registry: 'nuxt-modules', token: undefined })).toEqual([])
  })

  it('reads the Nuxt module list', async () => {
    const http = fakeHttp({
      'https://api.nuxt.com/modules': { body: '{"modules":[{"npm":"@nuxt/image","github":"https://github.com/nuxt/image"}]}' },
      [advisoriesUrl('nuxt/image')]: null,
    })
    const fetched = await githubDiscovered.fetch({ registry: 'nuxt-modules', token: 'secret' }, { http, cursor: null })
    expect(fetched).toEqual({ payload: [], cursor: '{"repos":{"@nuxt/image":"nuxt/image"},"offset":1000}' })
  })
})

describe('changelog adapter', () => {
  const config = { repo: 'craftcms/cms', branch: '5.x', path: 'CHANGELOG.md', ecosystem: 'Packagist', package: 'craftcms/cms', pattern: 'craft' } as const
  const signals = changelog.parse(fixture('craft-changelog.md'), config)

  it('yields one release signal per release that the vendor marked as a security fix', () => {
    expect(signals.map(signal => signal.sourceId)).toEqual(['craftcms/cms@5.12.3', 'craftcms/cms@5.12.2', 'craftcms/cms@5.11.5', 'craftcms/cms@5.11.2'])
  })

  it('takes the highest stated severity, and critical from the heading', () => {
    expect(signals.map(signal => signal.severity)).toEqual(['low', 'moderate', 'high', 'critical'])
  })

  it('collects the advisory ids mentioned in the lines', () => {
    expect(signals[0]!.ids).toEqual([])
    expect(signals[2]).toMatchObject({
      kind: 'release_signal',
      ids: ['GHSA-cphx-cx67-jcqj', 'GHSA-4rg3-m2h8-grqw'],
      packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: null, patched: '5.11.5' }],
      publishedAt: '2026-10-07T00:00:00Z',
      url: 'https://github.com/craftcms/cms/releases/tag/5.11.5',
    })
  })

  it('fails loudly when the file no longer looks like a changelog', () => {
    expect(() => changelog.parse('<html>404</html>', config)).toThrow('No dated release headings')
  })
})

describe('craft-critical-feed adapter', () => {
  const candidates = {
    'seomatic': { 'nystudio107/craft-seomatic': ['5.1.24', '5.1.23'], 'someone/seomatic-fork': ['5.1.20'] },
    'clicky-analytics': { 'vendor/clicky': ['v1.1.0'], 'other/clicky': ['1.1.0'] },
  }
  const signals = craftCriticalFeed.parse({ feed: fixture('craft-critical.atom'), candidates }, {})
  const bySource = (id: string) => signals.find(signal => signal.sourceId === id)

  it('maps a plugin release to its Composer package through the plugin handle', () => {
    expect(bySource('nystudio107/craft-seomatic@5.1.23')).toEqual({
      sourceId: 'nystudio107/craft-seomatic@5.1.23',
      kind: 'release_signal',
      packages: [{ ecosystem: 'Packagist', name: 'nystudio107/craft-seomatic', affected: null, patched: '5.1.23' }],
      severity: 'critical',
      ids: [],
      cwes: [],
      title: null,
      url: 'https://plugins.craftcms.com/seomatic',
      publishedAt: '2026-11-23T20:26:50+00:00',
      updatedAt: null,
      withdrawnAt: null,
    })
  })

  it('names Craft itself the same way as the changelog, so both become one notice', () => {
    expect(bySource('craftcms/cms@5.11.2')?.packages).toEqual([{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: null, patched: '5.11.2' }])
  })

  it('keeps a release without a package when the handle is unknown or fits several packages', () => {
    expect(bySource('https://plugins.craftcms.com/saml-sp@5.2.8')?.packages).toEqual([])
    expect(bySource('https://plugins.craftcms.com/clicky-analytics@1.1.0')?.packages).toEqual([])
    expect(signals).toHaveLength(4)
  })

  it('fails loudly when the feed changes its shape', () => {
    expect(() => craftCriticalFeed.parse({ feed: '<feed></feed>', candidates: {} }, {})).toThrow('no entries')
    expect(() => craftCriticalFeed.parse({ feed: '<entry><title>SEOmatic 5.1.23</title><link rel="alternate" href="x"/></entry>', candidates: {} }, {})).toThrow('Unexpected title')
  })

  it('looks up only packages it has not seen and remembers their handles', async () => {
    const http = fakeHttp({
      'https://feeds.craftcms.com/critical.atom': { body: fixture('craft-critical.atom') },
      'https://packagist.org/packages/list.json?type=craft-plugin': { body: '{"packageNames":["nystudio107/craft-seomatic","known/plugin","new/plugin"]}' },
      'https://repo.packagist.org/p2/new/plugin.json': { body: '{"packages":{"new/plugin":[{"version":"1.0.0","extra":{"handle":"new-plugin"}}]}}' },
      'https://repo.packagist.org/p2/nystudio107/craft-seomatic.json': { body: '{"packages":{"nystudio107/craft-seomatic":[{"version":"5.1.23","extra":{"handle":"seomatic"}}]}}' },
    })
    const fetched = await craftCriticalFeed.fetch({}, { http, cursor: '{"nystudio107/craft-seomatic":"seomatic","known/plugin":null}' })
    expect(JSON.parse(fetched!.cursor!)).toEqual({ 'nystudio107/craft-seomatic': 'seomatic', 'known/plugin': null, 'new/plugin': 'new-plugin' })
    expect((fetched!.payload as { candidates: unknown }).candidates).toEqual({ seomatic: { 'nystudio107/craft-seomatic': ['5.1.23'] } })
    expect(http.requested).not.toContain('https://repo.packagist.org/p2/known/plugin.json')
  })
})

describe('drupal-advisories adapter', () => {
  const advisories = drupalAdvisories.parse(JSON.parse(fixture('drupal-advisories.json')), {})

  it('maps a Drupal advisory with its fix versions and the severity from the scale Drupal uses', () => {
    expect(advisories[0]).toEqual({
      sourceId: 'SA-CORE-2020-006',
      kind: 'advisory',
      packages: [{ ecosystem: 'Packagist', name: 'drupal/core', affected: '>= 8.0.0 <8.8.8 || >= 8.9.0 <8.9.1 || >=9.0.0 <9.0.1', patched: '8.8.8, 8.9.1, 9.0.1' }],
      severity: 'low',
      ids: ['SA-CORE-2020-006', 'CVE-2020-13665'],
      cwes: [],
      title: 'Drupal core: Access bypass',
      url: 'https://www.drupal.org/sa-core-2020-006',
      publishedAt: '2020-06-17T18:10:58Z',
      updatedAt: null,
      withdrawnAt: null,
    })
    expect(advisories[1]).toMatchObject({ severity: 'critical', ids: ['SA-CONTRIB-2019-019'] })
  })

  it('names no fix version for a module that is affected in every version', () => {
    expect(advisories[2]!.packages).toEqual([{ ecosystem: 'Packagist', name: 'drupal/link_click_count', affected: '*', patched: null }])
  })
})

describe('packagist-advisories adapter', () => {
  const advisories = packagistAdvisories.parse(JSON.parse(fixture('packagist-advisories.json')), {})

  it('keeps what FriendsOfPHP reports and leaves rows that only GitHub knows to OSV', () => {
    expect(advisories.map(advisory => advisory.sourceId)).toEqual(['PKSA-tfq6-ydd8-dhbf', 'PKSA-2rqz-j593-s85p'])
    expect(advisories[1]).toMatchObject({ severity: 'medium', ids: ['PKSA-2rqz-j593-s85p', 'CVE-2026-55877', 'GHSA-6v8j-33hc-mv84'] })
  })

  it('keeps the FriendsOfPHP title, which the Unlicense covers', () => {
    expect(advisories[1]!.title).toBe('symfony/ux-icons XSS via unsanitized SVG content in local files and Iconify on-demand responses')
  })

  it('does not take the start of the next branch for a fix version', () => {
    expect(advisories[0]!.packages[0]).toMatchObject({ name: 'twig/twig', patched: '3.31.1' })
  })

  it('asks only for changes since the last run and accepts an empty answer', async () => {
    const http = fakeHttp({ 'https://packagist.org/api/security-advisories/?updatedSince=1790000000': { body: '{"advisories":[]}' } })
    const fetched = await packagistAdvisories.fetch({}, { http, cursor: '1790000000' })
    expect(packagistAdvisories.parse(fetched!.payload, {})).toEqual([])
    expect(Number(fetched!.cursor)).toBeGreaterThan(1790000000)
  })
})

const linkedRow = (ghsa: string, sources = [{ name: 'FriendsOfPHP/security-advisories', remoteId: `spomky-labs/cbor-php/${ghsa}.yaml` }]) => ({
  advisoryId: `PKSA-${ghsa}`,
  packageName: 'spomky-labs/cbor-php',
  title: 'Map keys collide',
  link: `https://github.com/Spomky-Labs/cbor-php/security/advisories/${ghsa}`,
  cve: null,
  affectedVersions: '<3.3.4',
  reportedAt: '2026-08-31 18:59:12',
  severity: null,
  sources,
})

describe('github-linked adapter', () => {
  const packagist = { advisories: { 'spomky-labs/cbor-php': [linkedRow('GHSA-388j-mw2g-rx5f'), linkedRow('GHSA-gone-gone-gone'), linkedRow('GHSA-only-gith-ubxx', [])] } }
  const repoAdvisory = {
    ghsa_id: 'GHSA-388j-mw2g-rx5f',
    summary: 'Map keys are stored as native PHP array offsets',
    cve_id: null,
    html_url: 'https://github.com/Spomky-Labs/cbor-php/security/advisories/GHSA-388j-mw2g-rx5f',
    severity: 'medium',
    published_at: '2026-08-31T18:00:00Z',
    updated_at: '2026-08-31T18:00:00Z',
    withdrawn_at: null,
    cwe_ids: ['CWE-20'],
    vulnerabilities: [{ package: { ecosystem: 'composer', name: 'Spomky-Labs/cbor-php' }, vulnerable_version_range: '< 3.3.4', patched_versions: '3.3.4' }],
  }
  const api = 'https://api.github.com/repos/Spomky-Labs/cbor-php/security-advisories'

  it('takes the severity of the repository advisory a FriendsOfPHP entry links to and merges them by the GHSA id in the link', async () => {
    const http = fakeHttp({
      'https://packagist.org/api/security-advisories/?updatedSince=0': { body: JSON.stringify(packagist) },
      [`${api}/GHSA-388j-mw2g-rx5f`]: { body: JSON.stringify(repoAdvisory) },
    })
    const gone: Http = { get: url => url.endsWith('GHSA-gone-gone-gone') ? Promise.reject(new HttpError(url, 404)) : http.get(url) }
    const fetched = await githubLinked.fetch({ token: 'secret' }, { http: gone, cursor: null })
    expect(http.requested).not.toContain(`${api}/GHSA-only-gith-ubxx`)

    const linked = githubLinked.parse(fetched!.payload, { token: 'secret' })
    expect(linked.map(a => [a.sourceId, a.packages.map(p => p.name)])).toEqual([['GHSA-388j-mw2g-rx5f', ['Spomky-Labs/cbor-php']]])

    const fromPackagist = packagistAdvisories.parse(packagist, {})[0]!
    expect(fromPackagist.ids).toEqual(['PKSA-GHSA-388j-mw2g-rx5f'])
    const { notices } = buildNotices([
      { source: 'packagist-advisories', firstSeenAt: '2026-09-01T00:00:00Z', advisory: fromPackagist },
      { source: 'github-linked', firstSeenAt: '2026-09-01T00:00:00Z', advisory: linked[0]! },
    ], new Map([['github-linked', { vendor: true, license: 'NOASSERTION' }], ['packagist-advisories', { vendor: false, license: 'Unlicense' }]]))
    expect(notices.map(n => [n.id, n.severity, n.sources])).toEqual([['GHSA-388j-mw2g-rx5f', 'moderate', ['github-linked', 'packagist-advisories']]])
  })

  it('reads the GHSA id from the FriendsOfPHP file when the entry links to a release', async () => {
    const release = 'https://github.com/PHPMailer/PHPMailer/releases/tag/v7.4.0'
    const row = (advisoryId: string, file: string) => ({
      ...linkedRow('', [{ name: 'FriendsOfPHP/security-advisories', remoteId: `phpmailer/phpmailer/${file}` }]),
      advisoryId,
      packageName: 'phpmailer/phpmailer',
      title: 'PHPMailer will read any additional data in the input buffer after STARTTLS',
      link: release,
      affectedVersions: '<7.4.0',
    })
    const packagistRows = { advisories: { 'phpmailer/phpmailer': [row('PKSA-21th-zvqq-b2bv', '2026-12-04-6.yaml'), row('PKSA-nogh-sa00-0000', '2026-12-04-9.yaml')] } }
    const raw = 'https://raw.githubusercontent.com/FriendsOfPHP/security-advisories/master/phpmailer/phpmailer'
    const http = fakeHttp({
      'https://packagist.org/api/security-advisories/?updatedSince=0': { body: JSON.stringify(packagistRows) },
      [`${raw}/2026-12-04-6.yaml`]: { body: `title: STARTTLS\nlink: ${release}\ncve:\nghsa: GHSA-48ww-9fvv-776g\nreference: composer://phpmailer/phpmailer\n` },
      [`${raw}/2026-12-04-9.yaml`]: { body: `title: Other\nlink: ${release}\ncve:\nreference: composer://phpmailer/phpmailer\n` },
      'https://api.github.com/repos/PHPMailer/PHPMailer/security-advisories/GHSA-48ww-9fvv-776g': { body: JSON.stringify({
        ...repoAdvisory,
        ghsa_id: 'GHSA-48ww-9fvv-776g',
        html_url: 'https://github.com/PHPMailer/PHPMailer/security/advisories/GHSA-48ww-9fvv-776g',
        severity: 'low',
        vulnerabilities: [{ package: { ecosystem: 'composer', name: 'phpmailer/phpmailer' }, vulnerable_version_range: '<= 7.3.0', patched_versions: '7.4.0' }],
      }) },
    })
    const linked = githubLinked.parse((await githubLinked.fetch({ token: 'secret' }, { http, cursor: null }))!.payload, { token: 'secret' })

    const { notices } = buildNotices([
      ...packagistAdvisories.parse(packagistRows, {}).map(advisory => ({ source: 'packagist-advisories', firstSeenAt: '2026-12-05T00:00:00Z', advisory })),
      ...linked.map(advisory => ({ source: 'github-linked', firstSeenAt: '2026-12-05T00:00:00Z', advisory })),
    ], new Map([['github-linked', { vendor: true, license: 'NOASSERTION' }], ['packagist-advisories', { vendor: false, license: 'Unlicense' }]]))
    expect(notices.map(n => [n.id, n.severity, n.sources])).toEqual([
      ['GHSA-48ww-9fvv-776g', 'low', ['github-linked', 'packagist-advisories']],
      ['PKSA-nogh-sa00-0000', 'unknown', ['packagist-advisories']],
    ])
  })
})

describe('statamic-releases adapter', () => {
  it('turns each release that Statamic flags as a security release into a release signal', () => {
    const payload = { data: [
      { version: '6.44.0', date: '2026-11-24', changelog: 'x', security: false },
      { version: '6.35.1', date: '2026-10-06', changelog: 'x', security: true },
    ] }
    expect(statamicReleases.parse(payload, { package: 'statamic/cms' })).toEqual([{
      sourceId: 'statamic/cms@6.35.1',
      kind: 'release_signal',
      packages: [{ ecosystem: 'Packagist', name: 'statamic/cms', affected: null, patched: '6.35.1' }],
      severity: null,
      ids: [],
      cwes: [],
      title: null,
      url: 'https://github.com/statamic/cms/releases/tag/v6.35.1',
      publishedAt: '2026-10-06T00:00:00Z',
      updatedAt: null,
      withdrawnAt: null,
    }])
  })
})

describe('kirby-security adapter', () => {
  it('maps incidents with their constraints and ids from the link', () => {
    const [incident] = kirbySecurity.parse(JSON.parse(fixture('kirby-security.json')), { url: '', package: 'getkirby/cms' })
    expect(incident).toMatchObject({
      sourceId: 'GHSA-4wg7-c5fw-wm4q',
      ids: ['GHSA-4wg7-c5fw-wm4q'],
      packages: [{ ecosystem: 'Packagist', name: 'getkirby/cms', affected: '>= 4.7.1, < 4.9.8 || >= 5.0.0, < 5.6.4', patched: '4.9.8, 5.6.4' }],
      severity: 'low',
      title: "File existence disclosure via the router for PHP's built-in server",
      publishedAt: null,
    })
  })
})

describe('osv adapter', () => {
  const config: OsvDumpConfig = { ecosystem: 'Packagist', idPrefixes: ['GHSA-'] }
  const base = 'https://osv-vulnerabilities.storage.googleapis.com/Packagist'

  it('turns OSV events into constraints and keeps the licensed GHSA title', () => {
    const records = JSON.parse(fixture('osv-packagist.json'))
    const advisories = osvDump.parse(records, config)
    expect(advisories).toHaveLength(records.length)
    const grav = osvDump.parse([{
      id: 'GHSA-2c4f-86xc-cr74',
      aliases: ['CVE-2026-61453'],
      summary: 'Grav: XSS Blueprint Validation Bypass',
      published: '2026-09-16T22:13:17Z',
      modified: '2026-09-16T22:30:08Z',
      affected: [
        { package: { ecosystem: 'Packagist', name: 'getgrav/grav' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '1.7.5' }, { introduced: '2.0.0' }, { fixed: '2.0.1' }] }] },
        { package: { ecosystem: 'npm', name: 'grav' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }] }] },
      ],
      database_specific: { severity: 'MODERATE', cwe_ids: ['CWE-79'] },
    }], config)
    expect(grav).toEqual([{
      sourceId: 'GHSA-2c4f-86xc-cr74',
      kind: 'advisory',
      packages: [{ ecosystem: 'Packagist', name: 'getgrav/grav', affected: '>= 0, < 1.7.5 || >= 2.0.0, < 2.0.1', patched: '1.7.5, 2.0.1' }],
      severity: 'MODERATE',
      ids: ['GHSA-2c4f-86xc-cr74', 'CVE-2026-61453'],
      cwes: ['CWE-79'],
      title: 'Grav: XSS Blueprint Validation Bypass',
      url: 'https://github.com/advisories/GHSA-2c4f-86xc-cr74',
      publishedAt: '2026-09-16T22:13:17Z',
      updatedAt: '2026-09-16T22:30:08Z',
      withdrawnAt: null,
    }])
  })

  it('fetches only records changed since the cursor and skips foreign id prefixes', async () => {
    const http = fakeHttp({
      [`${base}/modified_id.csv`]: { body: '2026-11-24T22:45:04.2Z,GHSA-new\n2026-11-24T21:00:00Z,MAL-2026-1\n2026-11-20T00:00:00Z,GHSA-old\n' },
      [`${base}/GHSA-new.json`]: { body: '{"id":"GHSA-new"}' },
    })
    const fetched = await osvDump.fetch(config, { http, cursor: '2026-11-22T00:00:00Z' })
    expect(fetched).toEqual({ payload: [{ id: 'GHSA-new' }], cursor: '2026-11-24T22:45:04.2Z' })
    expect(http.requested).toEqual([`${base}/modified_id.csv`, `${base}/GHSA-new.json`])
  })

  it('reports no change when a cached change list is older than the cursor', async () => {
    const http = fakeHttp({ [`${base}/modified_id.csv`]: { body: '2026-11-20T00:00:00Z,GHSA-old\n' } })
    expect(await osvDump.fetch(config, { http, cursor: '2026-11-22T00:00:00Z' })).toBeNull()
  })

  it('fails on an empty change list', async () => {
    const http = fakeHttp({ [`${base}/modified_id.csv`]: { body: '' } })
    await expect(osvDump.fetch(config, { http, cursor: '2026-11-22T00:00:00Z' })).rejects.toThrow('OSV change list for Packagist is empty')
  })
})
