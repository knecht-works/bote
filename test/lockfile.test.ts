import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseComposerIgnores } from '../src/lockfile/composer.ts'
import { parseLockfile } from '../src/lockfile/index.ts'
import { isComparableVersion } from '../src/version/index.ts'

describe('parseLockfile', () => {
  it('reads composer.lock with requirements, replacements and conflicts and flags dev packages', () => {
    const lock = JSON.stringify({
      'packages': [
        { name: 'CraftCMS/cms', version: '5.9.0', require: { 'php': '^8.2', 'ext-json': '*', 'Twig/Twig': '~3.27.0' } },
        { name: 'vendor/branch', version: 'dev-main' },
        { name: 'laravel/framework', version: 'v10.0.0', replace: { 'Illuminate/View': 'self.version' }, conflict: { 'tightenco/collect': '<5.5.33' } },
      ],
      'packages-dev': [{ name: 'phpunit/phpunit', version: 'v11.0.1' }],
    })
    expect(parseLockfile('/project/composer.lock', lock)).toEqual([
      { ecosystem: 'Packagist', name: 'craftcms/cms', version: '5.9.0', dev: false, requires: { 'twig/twig': '~3.27.0' } },
      { ecosystem: 'Packagist', name: 'vendor/branch', version: 'dev-main', dev: false, requires: {} },
      { ecosystem: 'Packagist', name: 'laravel/framework', version: 'v10.0.0', dev: false, requires: {}, replaces: { 'illuminate/view': 'self.version' }, conflicts: { 'tightenco/collect': '<5.5.33' } },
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

  it('reads yarn.lock v1 with aliases and skips git sources', () => {
    const lock = [
      '# yarn lockfile v1',
      '',
      '"@babel/core@^7.0.0", "@babel/core@^7.1.0":',
      '  version "7.2.0"',
      '  dependencies:',
      '    debug "^4.1.0"',
      '    "string-width-cjs" "npm:string-width@^4.2.0"',
      '',
      '"string-width-cjs@npm:string-width@^4.2.0":',
      '  "version" "4.2.3"',
      '',
      '"widget@github:acme/widget#main":',
      '  version "0.0.0"',
      '',
    ].join('\n')
    expect(parseLockfile('yarn.lock', lock)).toEqual([
      { ecosystem: 'npm', name: '@babel/core', version: '7.2.0', dev: false, requires: { 'debug': '^4.1.0', 'string-width': '^4.2.0' } },
      { ecosystem: 'npm', name: 'string-width', version: '4.2.3', dev: false, requires: {} },
    ])
  })

  it('reads yarn.lock of yarn 2 and later and skips workspaces', () => {
    const lock = [
      '__metadata:',
      '  version: 8',
      '',
      '"debug@npm:4, debug@npm:^4.3.0":',
      '  version: 4.3.4',
      '  resolution: "debug@npm:4.3.4"',
      '  dependencies:',
      '    ms: "npm:2.1.2"',
      '  peerDependencies:',
      '    supports-color: "*"',
      '',
      '"fsevents@patch:fsevents@npm%3A2.3.3#~builtin<compat/fsevents>":',
      '  version: 2.3.3',
      '  resolution: "fsevents@patch:fsevents@npm%3A2.3.3#~builtin<compat/fsevents>::version=2.3.3"',
      '',
      '"project@workspace:.":',
      '  version: 0.0.0-use.local',
      '  resolution: "project@workspace:."',
      '  linkType: soft',
      '',
    ].join('\n')
    expect(parseLockfile('yarn.lock', lock)).toEqual([
      { ecosystem: 'npm', name: 'debug', version: '4.3.4', dev: false, requires: { 'supports-color': '*', 'ms': '2.1.2' } },
      { ecosystem: 'npm', name: 'fsevents', version: '2.3.3', dev: false, requires: {} },
    ])
  })

  it('reads pnpm-lock.yaml 9 and tells dev packages by what leads to them', () => {
    const lock = [
      'lockfileVersion: \'9.0\'',
      'importers:',
      '  .:',
      '    dependencies:',
      '      next:',
      '        specifier: ^15.0.0',
      '        version: 15.3.8(react@19.1.0)',
      '      vite:',
      '        specifier: npm:rolldown-vite@7.2.5',
      '        version: rolldown-vite@7.2.5',
      '      local:',
      '        specifier: workspace:*',
      '        version: link:packages/local',
      '    devDependencies:',
      '      vitest:',
      '        specifier: ^3.0.0',
      '        version: 3.0.0',
      'packages:',
      '  next@15.3.8:',
      '    resolution: {integrity: sha512-x}',
      '    peerDependencies:',
      '      react: ^19',
      '  react@19.1.0:',
      '    resolution: {integrity: sha512-x}',
      '  rolldown-vite@7.2.5:',
      '    resolution: {integrity: sha512-x}',
      '  vitest@3.0.0:',
      '    resolution: {integrity: sha512-x}',
      'snapshots:',
      '  next@15.3.8(react@19.1.0):',
      '    dependencies:',
      '      react: 19.1.0',
      '  react@19.1.0: {}',
      '  rolldown-vite@7.2.5: {}',
      '  vitest@3.0.0:',
      '    dependencies:',
      '      next: 15.3.8(react@19.1.0)',
      '',
    ].join('\n')
    expect(parseLockfile('pnpm-lock.yaml', lock)).toEqual([
      { ecosystem: 'npm', name: 'next', version: '15.3.8', dev: false, requires: { react: '19.1.0' } },
      { ecosystem: 'npm', name: 'react', version: '19.1.0', dev: false, requires: {} },
      { ecosystem: 'npm', name: 'rolldown-vite', version: '7.2.5', dev: false, requires: {} },
      { ecosystem: 'npm', name: 'vitest', version: '3.0.0', dev: true, requires: { next: '15.3.8' } },
    ])
  })

  it('reads the older pnpm-lock.yaml layouts with their dev flag', () => {
    const v6 = ['lockfileVersion: \'6.0\'', 'packages:', '  /@babel/core@7.2.0(supports-color@9.0.0):', '    dependencies:', '      debug: 4.3.4', '    dev: true', '  /debug@4.3.4:', '    dev: false', ''].join('\n')
    const v5 = ['lockfileVersion: 5.4', 'packages:', '  /@babel/core/7.2.0_supports-color@9.0.0:', '    dependencies:', '      debug: 4.3.4', '    dev: true', '  /debug/4.3.4:', '    dev: false', ''].join('\n')
    const expected = [
      { ecosystem: 'npm', name: '@babel/core', version: '7.2.0', dev: true, requires: { debug: '4.3.4' } },
      { ecosystem: 'npm', name: 'debug', version: '4.3.4', dev: false, requires: {} },
    ]
    expect(parseLockfile('pnpm-lock.yaml', v6)).toEqual(expected)
    expect(parseLockfile('pnpm-lock.yaml', v5)).toEqual(expected)
  })

  it('reads bun.lock with JSONC comments, trailing commas, aliases, scoped, optional and peer deps and skips non-npm sources', () => {
    const lock = [
      '// generated by bun',
      '{',
      '  "lockfileVersion": 1,',
      '  "workspaces": {',
      '    "": {',
      '      "name": "app",',
      '      "dependencies": {',
      '        "@acme/cli": "^1.0.0",',
      '        "str-width": "npm:string-width@^4.2.0",',
      '        "local-pkg": "workspace:*",',
      '        "widget": "github:acme/widget#main",',
      '      },',
      '      "devDependencies": {',
      '        "vitest": "^3.0.0",',
      '      },',
      '    },',
      '    "packages/local": {',
      '      "name": "local-pkg",',
      '      "version": "1.0.0",',
      '    },',
      '  },',
      '  "packages": {',
      '    /* scoped prod package with peer, optional and aliased dependency */',
      '    "@acme/cli": ["@acme/cli@1.2.3", "", { "dependencies": { "sw-cjs": "npm:string-width@^4.2.0" }, "optionalDependencies": { "fsevents": "^2.3.0" }, "peerDependencies": { "react": "^19.0.0" } }, "sha512-aaa"],',
      '    "str-width": ["string-width@4.2.3", "", {}, "sha512-bbb"],',
      '    "fsevents": ["fsevents@2.3.3", "", { "os": "darwin" }, "sha512-ccc"],',
      '    "react": ["react@19.1.0", "", {}, "sha512-ddd"],',
      '    "vitest": ["vitest@3.0.0", "", {}, "sha512-eee"],',
      '    "local-pkg": ["local-pkg@workspace:packages/local"],',
      '    "widget": ["widget@github:acme/widget#deadbeef", {}, "acme-widget-deadbeef", "sha512-fff"],',
      '    "git-dep": ["git-dep@git+https://example.test/repo.git#abc", {}, "git-dep-abc"],',
      '    "file-dep": ["file-dep@file:../local-dep", {}],',
      '    "link-dep": ["link-dep@link:../linked-dep", {}],',
      '    "tar-dep": ["tar-dep@https://example.test/pkg.tgz", {}, "sha512-ggg"],',
      '    "root-self": ["@root:", {}],',
      '  },',
      '}',
    ].join('\n')
    expect(parseLockfile('bun.lock', lock)).toEqual([
      { ecosystem: 'npm', name: '@acme/cli', version: '1.2.3', dev: false, requires: { 'react': '^19.0.0', 'fsevents': '^2.3.0', 'string-width': '^4.2.0' } },
      { ecosystem: 'npm', name: 'string-width', version: '4.2.3', dev: false, requires: {} },
      { ecosystem: 'npm', name: 'fsevents', version: '2.3.3', dev: false, requires: {} },
      { ecosystem: 'npm', name: 'react', version: '19.1.0', dev: false, requires: {} },
      { ecosystem: 'npm', name: 'vitest', version: '3.0.0', dev: true, requires: {} },
    ])
  })

  it('rejects files it does not understand', () => {
    expect(() => parseLockfile('Gemfile.lock', '')).toThrow('Unsupported lockfile')
    expect(() => parseLockfile('bun.lockb', '')).toThrow('bun install --save-text-lockfile')
    expect(() => parseLockfile('bun.lock', '{}')).toThrow()
    expect(() => parseLockfile('bun.lock', '/* unterminated')).toThrow()
    expect(() => parseLockfile('composer.lock', '{}')).toThrow()
    expect(() => parseLockfile('package-lock.json', '{}')).toThrow('neither')
  })
})

describe('real bun.lock fixtures', () => {
  const root = new URL('./fixtures/bun/', import.meta.url)

  it('parses a simple project with npm alias, file dep, optional, peer and dev dependencies', () => {
    const packages = parseLockfile('bun.lock', readFileSync(new URL('simple/bun.lock', root), 'utf8'))
    expect(packages.find(p => p.name === 'zod')).toEqual({ ecosystem: 'npm', name: 'zod', version: '3.24.2', dev: false, requires: {} })
    expect(packages.find(p => p.name === 'lodash')).toEqual({ ecosystem: 'npm', name: 'lodash', version: '4.17.21', dev: false, requires: {} })
    expect(packages.find(p => p.name === 'typescript')).toEqual({ ecosystem: 'npm', name: 'typescript', version: '5.8.2', dev: false, requires: {} })
    expect(packages.find(p => p.name === '@types/bun')).toEqual({ ecosystem: 'npm', name: '@types/bun', version: '1.2.5', dev: true, requires: { 'bun-types': '1.2.5' } })
    expect(packages.find(p => p.name === 'undici-types')).toEqual({ ecosystem: 'npm', name: 'undici-types', version: '6.20.0', dev: true, requires: {} })
    expect(packages.some(p => p.name === 'isarray')).toBe(false)
    expect(packages.every(p => isComparableVersion('npm', p.version))).toBe(true)
  })

  it('parses a workspace monorepo with nested copies reached through a file dependency', () => {
    const packages = parseLockfile('bun.lock', readFileSync(new URL('monorepo/bun.lock', root), 'utf8'))
    expect(packages.some(p => p.name === '@repo/ui' || p.name === 'api' || p.name === '@api/sdk')).toBe(false)
    expect(packages.filter(p => p.name === 'is-odd').map(p => `${p.version}:${p.dev}`)).toEqual(['0.1.2:false', '3.0.1:false'])
    expect(packages.filter(p => p.name === 'is-number').map(p => `${p.version}:${p.dev}`)).toEqual(['3.0.0:false', '6.0.0:false'])
    expect(packages.find(p => p.name === 'is-even')?.requires).toEqual({ 'is-odd': '^0.1.2' })
    expect(packages.every(p => isComparableVersion('npm', p.version))).toBe(true)
  })

  it('parses the Bun repository monorepo lockfile with scoped, optional and peer deps', () => {
    const packages = parseLockfile('bun.lock', readFileSync(new URL('bun-repo/bun.lock', root), 'utf8'))
    expect(packages.length).toBeGreaterThan(35)
    expect(packages.some(p => p.name === 'bun-types')).toBe(false)
    expect(packages.find(p => p.name === '@types/node')).toEqual({ ecosystem: 'npm', name: '@types/node', version: '26.2.0', dev: false, requires: { 'undici-types': '~8.3.0' } })
    expect(packages.find(p => p.name === 'undici-types')?.dev).toBe(false)
    expect(packages.find(p => p.name === 'react-dom')).toEqual({
      ecosystem: 'npm',
      name: 'react-dom',
      version: '18.3.1',
      dev: true,
      requires: { 'react': '^18.3.1', 'loose-envify': '^1.1.0', 'scheduler': '^0.23.2' },
    })
    expect(packages.find(p => p.name === 'esbuild')?.requires?.['@esbuild/darwin-arm64']).toBe('0.21.5')
    expect(packages.every(p => isComparableVersion('npm', p.version))).toBe(true)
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
