import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseComposerIgnores } from '../src/lockfile/composer.ts'
import { parseLockfile } from '../src/lockfile/index.ts'
import { isComparableVersion } from '../src/version/index.ts'

describe('parseLockfile', () => {
  it('reads composer.lock with requirements and flags dev packages', () => {
    const lock = JSON.stringify({
      'packages': [
        { name: 'CraftCMS/cms', version: '5.9.0', require: { 'php': '^8.2', 'ext-json': '*', 'Twig/Twig': '~3.27.0' } },
        { name: 'vendor/branch', version: 'dev-main' },
      ],
      'packages-dev': [{ name: 'phpunit/phpunit', version: 'v11.0.1' }],
    })
    expect(parseLockfile('/project/composer.lock', lock)).toEqual([
      { ecosystem: 'Packagist', name: 'craftcms/cms', version: '5.9.0', dev: false, requires: { 'twig/twig': '~3.27.0' } },
      { ecosystem: 'Packagist', name: 'vendor/branch', version: 'dev-main', dev: false, requires: {} },
      { ecosystem: 'Packagist', name: 'phpunit/phpunit', version: 'v11.0.1', dev: true, requires: {} },
    ])
  })

  it('reads package-lock.json with nested, scoped, aliased and linked packages', () => {
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'project' },
        'packages/local': { version: '1.0.0' },
        'node_modules/local': { link: true, resolved: 'packages/local' },
        'node_modules/next': { version: '15.4.6', dependencies: { postcss: '8.4.31' }, peerDependencies: { react: '^19' } },
        'node_modules/@nuxt/schema': { version: '4.4.5', dev: true },
        'node_modules/micromatch/node_modules/picomatch': { version: '2.3.2', dev: true },
        'node_modules/picomatch': { version: '2.3.2' },
        'node_modules/alias': { name: 'vite', version: '6.2.0', devOptional: true },
      },
    })
    expect(parseLockfile('package-lock.json', lock)).toEqual([
      { ecosystem: 'npm', name: 'next', version: '15.4.6', dev: false, requires: { postcss: '8.4.31', react: '^19' } },
      { ecosystem: 'npm', name: '@nuxt/schema', version: '4.4.5', dev: true, requires: {} },
      { ecosystem: 'npm', name: 'picomatch', version: '2.3.2', dev: false, requires: {} },
      { ecosystem: 'npm', name: 'vite', version: '6.2.0', dev: false, requires: {} },
    ])
  })

  it('reads the legacy package-lock.json layout', () => {
    const lock = JSON.stringify({
      lockfileVersion: 1,
      dependencies: { vite: { version: '4.0.0', dev: true, requires: { esbuild: '^0.16.0' }, dependencies: { esbuild: { version: '0.16.0', dev: true } } } },
    })
    expect(parseLockfile('package-lock.json', lock).map(p => `${p.name}@${p.version} ${JSON.stringify(p.requires)}`))
      .toEqual(['vite@4.0.0 {"esbuild":"^0.16.0"}', 'esbuild@0.16.0 {}'])
  })

  it('rejects files it does not understand', () => {
    expect(() => parseLockfile('yarn.lock', '')).toThrow('Unsupported lockfile')
    expect(() => parseLockfile('composer.lock', '{}')).toThrow()
    expect(() => parseLockfile('package-lock.json', '{}')).toThrow('neither')
  })
})

describe('lockfiles of real projects', () => {
  const root = new URL('./fixtures/lockfiles/', import.meta.url)

  it.each(readdirSync(root))('%s: every installed version is comparable or a dev branch', (project) => {
    const packages = ['composer.lock', 'package-lock.json']
      .flatMap(name => parseLockfile(name, readFileSync(new URL(`${project}/${name}`, root), 'utf8')))
    expect(packages.length).toBeGreaterThan(20)
    const unreadable = packages
      .filter(({ ecosystem, version }) => !isComparableVersion(ecosystem, version) && !/^dev-|-dev$/.test(version))
      .map(({ name, version }) => `${name}@${version}`)
    expect(unreadable).toEqual([])
  })
})

describe('parseComposerIgnores', () => {
  it('prefers the Composer 2.10 policy key', () => {
    const json = JSON.stringify({ config: { policy: { advisories: { 'ignore-id': ['GHSA-aaaa-bbbb-cccc'] } }, audit: { ignore: ['CVE-2020-1'] } } })
    expect(parseComposerIgnores(json)).toEqual(['GHSA-aaaa-bbbb-cccc'])
  })

  it('falls back to config.audit.ignore as list or as map with reasons', () => {
    expect(parseComposerIgnores(JSON.stringify({ config: { audit: { ignore: ['CVE-2020-1'] } } }))).toEqual(['CVE-2020-1'])
    expect(parseComposerIgnores(JSON.stringify({ config: { audit: { ignore: { 'CVE-2020-2': 'not reachable' } } } }))).toEqual(['CVE-2020-2'])
    expect(parseComposerIgnores('{}')).toEqual([])
  })
})
