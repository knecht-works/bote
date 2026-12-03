import { describe, expect, it } from 'vitest'
import { parseManifest } from '../src/plan/manifest.ts'
import { planUpdates } from '../src/plan/plan.ts'
import { loadVersions } from '../src/plan/versions.ts'
import type { Release } from '../src/plan/versions.ts'
import { parseRange } from '../src/range/parse.ts'
import type { Ecosystem, InstalledPackage, Notice } from '../src/types.ts'

function notice(id: string, name: string, affected: string, patched: string | null, ecosystem: Ecosystem = 'Packagist'): Notice {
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
  }
}

const composer = (name: string, version: string, requires: Record<string, string> = {}): InstalledPackage =>
  ({ ecosystem: 'Packagist', name, version, dev: false, requires })
const npm = (name: string, version: string, requires: Record<string, string> = {}): InstalledPackage =>
  ({ ecosystem: 'npm', name, version, dev: false, requires })
const summary = (fix: { package: string; installed: string; target: string; closes: { id: string }[] }) =>
  `${fix.package} ${fix.installed} -> ${fix.target} closes ${fix.closes.map(f => f.id).join(',')}`
const fakeVersions = (registry: Record<string, Release[]>) => async (name: string) => registry[name] ?? []

describe('planUpdates', () => {
  const packages = [
    composer('craftcms/cms', '5.10.9', { 'twig/twig': '~3.27.0', 'enshrined/svg-sanitize': '~0.22.0', 'spomky-labs/cbor-php': '^3.0' }),
    composer('spomky-labs/cbor-php', '3.2.3'),
    composer('twig/twig', '3.27.0'),
    composer('enshrined/svg-sanitize', '0.22.0'),
    composer('web-auth/webauthn-lib', '5.3.13', { 'spomky-labs/pki-framework': '^1.0' }),
    composer('spomky-labs/pki-framework', '1.6.0'),
    composer('vendor/seo', '2.0.0', { 'vendor/old': '^1.0' }),
    composer('vendor/old', '1.0.0'),
    composer('vendor/nofix', '1.0.0'),
  ]
  const notices = [
    notice('CRAFT-1', 'craftcms/cms', '>= 5.0.0, < 5.11.5', '5.11.5'),
    notice('TWIG-1', 'twig/twig', '< 3.31.1', '3.31.1'),
    notice('SVG-1', 'enshrined/svg-sanitize', '< 1.0.0', '1.0.0'),
    notice('CBOR-1', 'spomky-labs/cbor-php', '< 3.3.5', '3.3.5'),
    notice('PKI-1', 'spomky-labs/pki-framework', '< 1.6.2', '1.6.2'),
    notice('OLD-1', 'vendor/old', '< 2.0.0', '2.0.0'),
    notice('NOFIX-1', 'vendor/nofix', '<= 1.0.0', null),
  ]
  const versions = fakeVersions({
    'craftcms/cms': [
      { version: '6.0.0-beta1', requires: {} },
      { version: '5.12.5', requires: { 'twig/twig': '~3.31.1', 'enshrined/svg-sanitize': '^1.0.0', 'spomky-labs/cbor-php': '^3.4' } },
      { version: '5.11.5', requires: { 'twig/twig': '~3.28.0', 'enshrined/svg-sanitize': '^1.0.0' } },
      { version: '5.11.0', requires: { 'twig/twig': '~3.28.0', 'enshrined/svg-sanitize': '~0.22.0' } },
      { version: '5.10.9', requires: { 'twig/twig': '~3.27.0', 'enshrined/svg-sanitize': '~0.22.0' } },
    ],
    'spomky-labs/cbor-php': [{ version: '3.3.5', requires: {} }, { version: '3.4.0', requires: {} }],
    'vendor/seo': [{ version: '2.0.0', requires: { 'vendor/old': '^1.0' } }, { version: '2.1.0', requires: { 'vendor/old': '^1.0' } }],
  })
  const roots = { 'craftcms/cms': '^5.5.9', 'vendor/seo': '^2.0', 'web-auth/webauthn-lib': '^5.0', 'vendor/nofix': '^1.0' }

  it('updates the requiring package to the lowest release that allows every fix', async () => {
    const plan = await planUpdates('Packagist', packages, notices, { roots, versions })
    expect(plan.updates).toHaveLength(1)
    expect(summary(plan.updates[0]!)).toBe('craftcms/cms 5.10.9 -> 5.12.5 closes CRAFT-1')
    expect(plan.updates[0]).toMatchObject({ constraint: '^5.5.9', constraintAllows: true })
    expect(plan.updates[0]!.unlocks.map(summary)).toEqual([
      'twig/twig 3.27.0 -> 3.31.1 closes TWIG-1',
      'enshrined/svg-sanitize 0.22.0 -> 1.0.0 closes SVG-1',
    ])
  })

  it('separates fixes of a plain update, blocked fixes and packages without a fix', async () => {
    const plan = await planUpdates('Packagist', packages, notices, { roots, versions })
    expect(plan.transitive.map(summary)).toEqual([
      'spomky-labs/cbor-php 3.2.3 -> 3.4.0 closes CBOR-1',
      'spomky-labs/pki-framework 1.6.0 -> 1.6.2 closes PKI-1',
    ])
    expect(plan.blocked).toHaveLength(1)
    expect(plan.blocked[0]).toMatchObject({ package: 'vendor/old', target: '2.0.0', blockedBy: { package: 'vendor/seo', version: '2.0.0', constraint: '^1.0' } })
    expect(plan.unfixed.map(p => p.package)).toEqual(['vendor/nofix'])
  })

  it('raises a fix instead of blocking it when a requirer wants a newer release', async () => {
    const plan = await planUpdates('Packagist', packages, notices, { roots, versions })
    expect(plan.blocked.map(fix => fix.package)).toEqual(['vendor/old'])
  })

  it('tells when the manifest constraint has to change first', async () => {
    const plan = await planUpdates('Packagist', packages, notices, { roots: { ...roots, 'craftcms/cms': '~5.10.0' }, versions })
    expect(plan.updates[0]).toMatchObject({ package: 'craftcms/cms', target: '5.12.5', constraintAllows: false })
  })

  it('plans npm updates against the copy each package actually uses', async () => {
    const plan = await planUpdates('npm', [
      npm('nuxt', '3.0.0', { h3: '^1.0.0' }),
      npm('h3', '1.0.0'),
      npm('legacy', '1.0.0', { h3: '^0.8.0' }),
      npm('h3', '0.8.0'),
    ], [notice('H3-1', 'h3', '>= 1.0.0, < 2.0.0', '2.0.0', 'npm')], {
      roots: { nuxt: '^3.0.0' },
      versions: fakeVersions({ nuxt: [{ version: '3.0.0', requires: { h3: '^1.0.0' } }, { version: '3.1.0', requires: { h3: '^2.0.0' } }] }),
    })
    expect(plan.updates.map(summary)).toEqual(['nuxt 3.0.0 -> 3.1.0 closes '])
    expect(plan.updates[0]!.unlocks.map(summary)).toEqual(['h3 1.0.0 -> 2.0.0 closes H3-1'])
  })
})

describe('parseManifest', () => {
  it('reads the production requirements of composer.json and package.json', () => {
    expect(parseManifest('composer.json', JSON.stringify({ 'require': { 'php': '^8.2', 'CraftCMS/cms': '^5.5' }, 'require-dev': { 'phpunit/phpunit': '^11' } })))
      .toEqual({ 'craftcms/cms': '^5.5' })
    expect(parseManifest('package.json', JSON.stringify({ dependencies: { nuxt: '^4' }, devDependencies: { vitest: '^5' } }))).toEqual({ nuxt: '^4' })
    expect(() => parseManifest('Gemfile', '')).toThrow('Unsupported manifest')
  })
})

const respond = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status })

describe('loadVersions', () => {
  it('expands the minified Packagist metadata', async () => {
    const body = {
      minified: 'composer/2.0',
      packages: { 'twig/twig': [
        { version: 'v3.31.1', require: { 'php': '>=8.1', 'symfony/polyfill-mbstring': '^1.3' } },
        { version: 'v3.31.0' },
        { version: 'v3.0.0', require: '__unset' },
      ] },
    }
    expect(await loadVersions('Packagist', 'twig/twig', { fetch: respond(body) })).toEqual([
      { version: 'v3.31.1', requires: { 'symfony/polyfill-mbstring': '^1.3' } },
      { version: 'v3.31.0', requires: { 'symfony/polyfill-mbstring': '^1.3' } },
      { version: 'v3.0.0', requires: {} },
    ])
  })

  it('reads the abbreviated npm metadata and returns nothing for an unknown package', async () => {
    let asked = ''
    const fetch = async (url: string | URL | Request) => {
      asked = String(url)
      return new Response(JSON.stringify({ versions: { '1.0.0': { dependencies: { h3: '^1' }, peerDependencies: { vue: '^3' } } } }))
    }
    expect(await loadVersions('npm', '@nuxt/kit', { fetch })).toEqual([{ version: '1.0.0', requires: { h3: '^1', vue: '^3' } }])
    expect(asked).toBe('https://registry.npmjs.org/@nuxt%2fkit')
    expect(await loadVersions('npm', 'missing', { fetch: respond({}, 404) })).toEqual([])
  })
})
