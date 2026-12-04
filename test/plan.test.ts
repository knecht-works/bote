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

const conflictPlan = (serializer: Release[]) => planUpdates('Packagist', [
  composer('vendor/app', '1.0.0', { 'symfony/mime': '^5.0', 'symfony/serializer': '^5.0' }),
  composer('symfony/mime', '5.1.8'),
  composer('symfony/serializer', '5.0.0'),
], [notice('MIME-1', 'symfony/mime', '< 5.4.55', '5.4.55')], {
  roots: { 'vendor/app': '^1.0' },
  versions: fakeVersions({
    'symfony/mime': [{ version: '5.4.55', requires: {}, conflicts: { 'symfony/serializer': '<5.4.35' } }],
    'symfony/serializer': serializer,
  }),
})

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
  const registry: Record<string, Release[]> = {
    'craftcms/cms': [
      { version: '6.0.0-beta1', requires: {} },
      { version: '5.12.5', requires: { 'twig/twig': '~3.31.1', 'enshrined/svg-sanitize': '^1.0.0', 'spomky-labs/cbor-php': '^3.4' } },
      { version: '5.11.5', requires: { 'twig/twig': '~3.28.0', 'enshrined/svg-sanitize': '^1.0.0' } },
      { version: '5.11.0', requires: { 'twig/twig': '~3.28.0', 'enshrined/svg-sanitize': '~0.22.0' } },
      { version: '5.10.9', requires: { 'twig/twig': '~3.27.0', 'enshrined/svg-sanitize': '~0.22.0' } },
    ],
    'spomky-labs/cbor-php': [{ version: '3.3.5', requires: {} }, { version: '3.4.0', requires: {} }],
    'twig/twig': ['3.27.0', '3.28.0', '3.31.1'].map(version => ({ version, requires: {} })),
    'enshrined/svg-sanitize': ['0.22.0', '1.0.0'].map(version => ({ version, requires: {} })),
    'spomky-labs/pki-framework': ['1.6.0', '1.6.2'].map(version => ({ version, requires: {} })),
    'vendor/seo': [{ version: '2.0.0', requires: { 'vendor/old': '^1.0' } }, { version: '2.1.0', requires: { 'vendor/old': '^1.0' } }],
  }
  const versions = fakeVersions(registry)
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
    expect(plan.blocked[0]).toMatchObject({ package: 'vendor/old', target: '2.0.0', blockedBy: { package: 'vendor/seo', version: '2.0.0', on: 'vendor/old', constraint: '^1.0' } })
    expect(plan.unfixed.map(p => p.package)).toEqual(['vendor/nofix'])
  })

  it('raises a fix instead of blocking it when a requirer wants a newer release', async () => {
    const plan = await planUpdates('Packagist', packages, notices, { roots, versions })
    expect(plan.blocked.map(fix => fix.package)).toEqual(['vendor/old'])
  })

  it('skips releases that need a newer PHP and blocks the fix when none is left', async () => {
    const onPhp82 = fakeVersions({
      ...registry,
      'craftcms/cms': [
        { version: '5.12.5', requires: { 'twig/twig': '~3.31.1', 'enshrined/svg-sanitize': '^1.0.0' }, platform: { php: '^8.4' } },
        { version: '5.11.5', requires: { 'twig/twig': '~3.28.0', 'enshrined/svg-sanitize': '^1.0.0' }, platform: { php: '^8.2' } },
      ],
    })
    const plan = await planUpdates('Packagist', packages, notices, { roots, versions: onPhp82, platform: { php: '8.2.10' } })
    expect(summary(plan.updates[0]!)).toBe('craftcms/cms 5.10.9 -> 5.11.5 closes CRAFT-1')
    expect(plan.blocked.find(fix => fix.package === 'twig/twig')?.blockedBy).toEqual({ package: 'craftcms/cms', version: '5.12.5', on: 'php', constraint: '^8.4' })
  })

  it('raises packages released in lockstep that require each other exactly', async () => {
    const plan = await planUpdates('npm', [
      npm('vue', '3.5.13', { '@vue/shared': '3.5.13', '@vue/server-renderer': '3.5.13' }),
      npm('@vue/server-renderer', '3.5.13', { 'vue': '3.5.13', '@vue/shared': '3.5.13' }),
      npm('@vue/shared', '3.5.13'),
    ], [notice('VUE-1', '@vue/shared', '< 3.5.46', '3.5.46', 'npm')], {
      roots: { vue: '^3.5.0' },
      versions: fakeVersions({
        'vue': [{ version: '3.5.46', requires: { '@vue/shared': '3.5.46', '@vue/server-renderer': '3.5.46' } }],
        '@vue/server-renderer': [{ version: '3.5.46', requires: { 'vue': '3.5.46', '@vue/shared': '3.5.46' } }],
      }),
    })
    expect(plan.blocked).toEqual([])
    expect(plan.updates.map(summary)).toEqual(['vue 3.5.13 -> 3.5.46 closes '])
  })

  it('raises a requirer further when the release an earlier fix picked still excludes a later one', async () => {
    const plan = await planUpdates('Packagist', [
      composer('verbb/formie', '2.2.21', { 'dompdf/dompdf': '^1.0.2 || ^2.0.3' }),
      composer('dompdf/dompdf', '2.0.8'),
    ], [notice('DOMPDF-1', 'dompdf/dompdf', '< 3.1.6', '3.1.6'), notice('FORMIE-1', 'verbb/formie', '< 3.0.0', '3.0.0')], {
      roots: { 'verbb/formie': '^2.2.21' },
      versions: fakeVersions({ 'verbb/formie': [
        { version: '3.0.0', requires: { 'dompdf/dompdf': '^1.0.2 || ^2.0.3' } },
        { version: '3.1.30', requires: { 'dompdf/dompdf': '^1.0.2 || ^2.0.3 || ^3.0' } },
      ] }),
    })
    expect(plan.blocked).toEqual([])
    expect(plan.updates[0]).toMatchObject({ package: 'verbb/formie', target: '3.1.30', constraintAllows: false })
  })

  it('raises the packages a raised release requires, past the manifest if it has to', async () => {
    const plan = await planUpdates('Packagist', [
      composer('craftcms/cms', '3.9.15'),
      composer('solspace/craft-freeform', '3.13.0', { 'craftcms/cms': '^3.5' }),
    ], [notice('FREEFORM-1', 'solspace/craft-freeform', '< 4.1.30', '4.1.30')], {
      roots: { 'craftcms/cms': '3.9.15', 'solspace/craft-freeform': '^3.0 || ^4.0' },
      versions: fakeVersions({
        'craftcms/cms': ['3.9.15', '4.0.0', '4.18.9'].map(version => ({ version, requires: {} })),
        'solspace/craft-freeform': [{ version: '4.1.30', requires: { 'craftcms/cms': '^4.0.0' } }],
      }),
    })
    expect(plan.updates.map(u => `${u.package} -> ${u.target} ${u.constraintAllows}`)).toEqual(['craftcms/cms -> 4.0.0 false', 'solspace/craft-freeform -> 4.1.30 true'])
    expect(plan.updates[0]!.unlocks.map(fix => fix.package)).toEqual(['solspace/craft-freeform'])
  })

  it('keeps dev packages as constraints but plans only production fixes when asked', async () => {
    const plan = await planUpdates('Packagist', [
      composer('vendor/lib', '1.0.0'),
      { ...composer('vendor/devtool', '1.0.0', { 'vendor/lib': '~1.0.0' }), dev: true },
    ], [notice('LIB-1', 'vendor/lib', '< 1.1.0', '1.1.0'), notice('TOOL-1', 'vendor/devtool', '< 2.0.0', '2.0.0')], {
      roots: { 'vendor/lib': '^1.0', 'vendor/devtool': '^1.0' },
      dev: false,
      versions: fakeVersions({ 'vendor/lib': [{ version: '1.1.0', requires: {} }], 'vendor/devtool': [{ version: '1.1.0', requires: { 'vendor/lib': '^1.1' } }] }),
    })
    expect(plan.updates.map(summary)).toEqual(['vendor/lib 1.0.0 -> 1.1.0 closes LIB-1', 'vendor/devtool 1.0.0 -> 1.1.0 closes '])
    expect(plan.updates[1]!.unlocks.map(summary)).toEqual(['vendor/lib 1.0.0 -> 1.1.0 closes LIB-1'])
  })

  it('reports a fix as unresolved when a requiring package is not in the registry', async () => {
    const plan = await planUpdates('Packagist', [composer('vendor/private', '1.0.0', { 'vendor/old': '^1.0' }), composer('vendor/old', '1.0.0')], notices, {
      roots: { 'vendor/private': '^1.0' },
      versions: fakeVersions({}),
    })
    expect(plan.blocked).toEqual([])
    expect(plan.unresolved[0]).toMatchObject({ package: 'vendor/old', blockedBy: { package: 'vendor/private' } })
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
      roots: { nuxt: '~3.0.0' },
      versions: fakeVersions({ nuxt: [{ version: '3.0.0', requires: { h3: '^1.0.0' } }, { version: '3.1.0', requires: { h3: '^2.0.0' } }] }),
    })
    expect(plan.updates.map(summary)).toEqual(['nuxt 3.0.0 -> 3.1.0 closes '])
    expect(plan.updates[0]!.unlocks.map(summary)).toEqual(['h3 1.0.0 -> 2.0.0 closes H3-1'])
  })

  it('moves a package down when the raised release needs an older one and nothing holds it up', async () => {
    const plan = await planUpdates('Packagist', [
      composer('craftcms/cms', '3.9.15'),
      composer('monolog/monolog', '3.9.0'),
      composer('google/cloud-core', '1.60.0', { 'monolog/monolog': '^2.9|^3.0' }),
      composer('vendor/plugin', '1.0.0', { 'craftcms/cms': '^3.0' }),
    ], [notice('CRAFT-1', 'craftcms/cms', '< 4.16.19', '4.16.19')], {
      roots: { 'craftcms/cms': '3.9.15', 'google/cloud-core': '^1.60', 'vendor/plugin': '^1.0' },
      versions: fakeVersions({
        'craftcms/cms': [{ version: '4.16.19', requires: { 'monolog/monolog': '^2.3' } }],
        'monolog/monolog': ['2.10.0', '3.9.0'].map(version => ({ version, requires: {} })),
        'google/cloud-core': [{ version: '1.60.0', requires: { 'monolog/monolog': '^2.9|^3.0' } }],
        'vendor/plugin': [{ version: '2.0.0', requires: { 'craftcms/cms': '^4.0' } }],
      }),
    })
    expect(plan.blocked).toEqual([])
    expect(plan.updates.map(summary)).toEqual(['craftcms/cms 3.9.15 -> 4.16.19 closes CRAFT-1', 'vendor/plugin 1.0.0 -> 2.0.0 closes '])
  })

  it('checks a requirer at the release npm update takes it to', async () => {
    const plan = await planUpdates('npm', [
      npm('lint-staged', '13.1.0', { micromatch: '^4.0.5' }),
      npm('micromatch', '4.0.5'),
    ], [notice('MM-1', 'micromatch', '< 4.0.8', '4.0.8', 'npm')], {
      roots: { 'lint-staged': '^13.1.0' },
      versions: fakeVersions({
        'lint-staged': [
          { version: '13.1.0', requires: { micromatch: '^4.0.5' } },
          { version: '13.3.0', requires: { micromatch: '4.0.5' } },
          { version: '15.2.10', requires: { micromatch: '~4.0.8' } },
        ],
        'micromatch': [{ version: '4.0.8', requires: {} }],
      }),
    })
    expect(plan.transitive).toEqual([])
    expect(plan.updates.map(summary)).toEqual(['lint-staged 13.1.0 -> 15.2.10 closes '])
    expect(plan.updates[0]!.unlocks.map(summary)).toEqual(['micromatch 4.0.5 -> 4.0.8 closes MM-1'])

  })

  it('holds a package to what requirers of the packages it replaces allow', async () => {
    const plan = await planUpdates('Packagist', [
      { ...composer('laravel/framework', '10.0.0'), replaces: { 'illuminate/view': 'self.version' } },
      composer('vendor/menu', '1.0.0', { 'illuminate/view': '^10.0' }),
    ], [notice('LARAVEL-1', 'laravel/framework', '< 11.0.0', '11.0.0')], {
      roots: { 'laravel/framework': '^10.0', 'vendor/menu': '^1.0' },
      versions: fakeVersions({
        'laravel/framework': ['10.0.0', '11.0.0'].map(version => ({ version, requires: {} })),
        'vendor/menu': [{ version: '1.0.0', requires: { 'illuminate/view': '^10.0' } }],
      }),
    })
    expect(plan.updates).toEqual([])
    expect(plan.blocked[0]).toMatchObject({ package: 'laravel/framework', blockedBy: { package: 'vendor/menu', on: 'laravel/framework' } })
  })

  it('moves a package out of a conflict with the raised release, or blocks when none gets out', async () => {
    expect((await conflictPlan([{ version: '5.4.35', requires: {} }])).transitive.map(summary)).toEqual(['symfony/mime 5.1.8 -> 5.4.55 closes MIME-1'])
    expect((await conflictPlan([])).blocked[0]).toMatchObject({ package: 'symfony/mime', blockedBy: { package: 'symfony/mime', on: 'symfony/serializer', constraint: 'not <5.4.35' } })
  })

  it('prefers the release the requirers already allow over one that needs fewer raises', async () => {
    const plan = await planUpdates('Packagist', [
      composer('laravel/framework', '10.0.0', { 'symfony/http-kernel': '^6.2' }),
      composer('symfony/http-kernel', '6.4.50', { 'symfony/http-foundation': '^6.4' }),
      composer('symfony/http-foundation', '6.4.50'),
    ], [notice('KERNEL-1', 'symfony/http-kernel', '< 6.4.51', '6.4.51')], {
      roots: { 'laravel/framework': '^10.0' },
      versions: fakeVersions({
        'laravel/framework': [{ version: '10.0.0', requires: { 'symfony/http-kernel': '^6.2' } }],
        'symfony/http-kernel': [
          { version: '6.4.51', requires: { 'symfony/http-foundation': '^6.4.51' } },
          { version: '7.0.0', requires: { 'symfony/http-foundation': '^6.4|^7.0' } },
        ],
        'symfony/http-foundation': [{ version: '6.4.51', requires: {} }],
      }),
    })
    expect(plan.blocked).toEqual([])
    expect(plan.transitive.map(summary)).toEqual(['symfony/http-kernel 6.4.50 -> 6.4.51 closes KERNEL-1'])
  })

  it('prefers raising a dependency over a release the manifest excludes', async () => {
    const plan = await planUpdates('Packagist', [
      composer('verbb/formie', '3.1.53', { 'verbb/base': '^3.0.20' }),
      composer('verbb/base', '3.0.20'),
    ], [notice('FORMIE-1', 'verbb/formie', '>= 3.0.0, < 3.3.0', '3.3.0')], {
      roots: { 'verbb/formie': '^3.1.53' },
      versions: fakeVersions({
        'verbb/formie': [
          { version: '3.3.0', requires: { 'verbb/base': '^3.0.23' } },
          { version: '4.0.0', requires: { 'verbb/base': '^3.0.20' } },
        ],
        'verbb/base': [{ version: '3.0.23', requires: {} }],
      }),
    })
    expect(plan.updates.map(u => `${u.package} -> ${u.target} ${u.constraintAllows}`)).toEqual(['verbb/formie -> 3.3.0 true'])
  })

  it('caps a shared npm copy at what a requirer asks for after its own requirer moves', async () => {
    const plan = await planUpdates('npm', [
      npm('webpack-dev-server', '3.11.0', { sockjs: '0.3.20' }),
      npm('sockjs', '0.3.20', { 'websocket-driver': '0.6.5' }),
      npm('faye-websocket', '0.11.3', { 'websocket-driver': '>=0.5.1' }),
      npm('websocket-driver', '0.6.5'),
      npm('websocket-driver', '0.7.4'),
    ], [notice('WD-1', 'websocket-driver', '< 0.7.5', '0.7.5', 'npm'), notice('WD-2', 'websocket-driver', '< 0.8.2', '0.8.2', 'npm')], {
      roots: { 'webpack-dev-server': '^3.11.0', 'faye-websocket': '^0.11.3' },
      versions: fakeVersions({
        'webpack-dev-server': [{ version: '3.11.0', requires: { sockjs: '0.3.20' } }, { version: '3.11.3', requires: { sockjs: '^0.3.21' } }],
        'sockjs': [{ version: '0.3.20', requires: { 'websocket-driver': '0.6.5' } }, { version: '0.3.24', requires: { 'websocket-driver': '^0.7.4' } }],
        'faye-websocket': [{ version: '0.11.3', requires: { 'websocket-driver': '>=0.5.1' } }],
        'websocket-driver': ['0.6.5', '0.7.4', '0.7.5', '0.8.2'].map(version => ({ version, requires: {} })),
      }),
    })
    expect(plan.transitive.filter(fix => fix.installed === '0.7.4').map(summary)).toEqual(['websocket-driver 0.7.4 -> 0.7.5 closes WD-1'])
  })

  it('cannot tell where npm takes a package that a requirer\'s next release no longer needs', async () => {
    const plan = await planUpdates('npm', [
      npm('roadhog', '1.2.2', { 'webpack-dev-server': '^2.4.5' }),
      npm('webpack-dev-server', '2.8.1'),
    ], [notice('WDS-1', 'webpack-dev-server', '< 3.1.11', '3.1.11', 'npm')], {
      roots: { roadhog: '^1.2.1' },
      versions: fakeVersions({
        'roadhog': [{ version: '1.2.2', requires: { 'webpack-dev-server': '^2.4.5' } }, { version: '2.4.9', requires: { 'af-webpack': '^0.17.0' } }],
        'webpack-dev-server': [{ version: '3.1.11', requires: {} }],
      }),
    })
    expect(plan.updates).toEqual([])
    expect(plan.blocked).toEqual([])
    expect(plan.unresolved[0]).toMatchObject({ package: 'webpack-dev-server', blockedBy: { package: 'roadhog' } })
  })
  it('forgets the roots a blocked fix tried to move', async () => {
    const plan = await planUpdates('Packagist', [
      composer('vendor/core', '1.0.0', { 'twig/twig': '1.0.*' }),
      composer('twig/twig', '1.0.0'),
      composer('vendor/form', '2.0.0', { 'vendor/core': '^1.0', 'vendor/plugin': '^1.0' }),
      composer('vendor/seo', '4.0.0', { 'vendor/plugin': '^1.0' }),
      composer('vendor/plugin', '1.0.0'),
      composer('vendor/blog', '1.0.0', { 'vendor/core': '^1.0' }),
    ], [notice('TWIG-1', 'twig/twig', '< 1.1.0', '1.1.0'), notice('FORM-1', 'vendor/form', '< 2.0.1', '2.0.1')], {
      roots: { 'vendor/core': '^1.0', 'vendor/form': '^2.0', 'vendor/seo': '^4.0', 'vendor/blog': '^1.0' },
      versions: fakeVersions({
        'twig/twig': [{ version: '1.1.0', requires: {} }],
        'vendor/core': [{ version: '2.0.0', requires: { 'twig/twig': '^1.1' } }],
        'vendor/form': [
          { version: '2.0.1', requires: { 'vendor/core': '^1.0', 'vendor/plugin': '^1.0' } },
          { version: '3.0.0', requires: { 'vendor/core': '^2.0', 'vendor/plugin': '^2.0' } },
        ],
        'vendor/seo': [{ version: '5.0.0', requires: { 'vendor/plugin': '^2.0' } }],
        'vendor/plugin': [{ version: '1.0.0', requires: {} }, { version: '2.0.0', requires: {} }],
        'vendor/blog': [{ version: '1.0.0', requires: { 'vendor/core': '^1.0' } }],
      }),
    })
    expect(plan.updates.map(summary)).toEqual(['vendor/form 2.0.0 -> 2.0.1 closes FORM-1'])
  })
})

describe('parseManifest', () => {
  it('reads the requirements of composer.json and package.json', () => {
    const composerJson = { 'require': { 'php': '^8.2', 'CraftCMS/cms': '^5.5' }, 'require-dev': { 'phpunit/phpunit': '^11' }, 'config': { platform: { 'php': '8.2', 'ext-gd': false } } }
    expect(parseManifest('composer.json', JSON.stringify(composerJson))).toEqual({ requires: { 'phpunit/phpunit': '^11', 'craftcms/cms': '^5.5' }, platform: { php: '8.2' } })
    expect(parseManifest('package.json', JSON.stringify({ dependencies: { nuxt: '^4' }, devDependencies: { vitest: '^5' } }))).toEqual({ requires: { vitest: '^5', nuxt: '^4' }, platform: {} })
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
      { version: 'v3.31.1', requires: { 'symfony/polyfill-mbstring': '^1.3' }, platform: { php: '>=8.1' } },
      { version: 'v3.31.0', requires: { 'symfony/polyfill-mbstring': '^1.3' }, platform: { php: '>=8.1' } },
      { version: 'v3.0.0', requires: {}, platform: {} },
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
