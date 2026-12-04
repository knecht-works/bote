import { changelog } from './adapters/changelog.ts'
import { drupalAdvisories, packagistAdvisories } from './adapters/composer-advisories.ts'
import { craftCriticalFeed } from './adapters/craft-critical-feed.ts'
import { githubAdvisories } from './adapters/github-advisories.ts'
import { githubDiscovered } from './adapters/github-discovered.ts'
import type { GithubDiscoveredConfig } from './adapters/github-discovered.ts'
import { githubLinked } from './adapters/github-linked.ts'
import { kirbySecurity } from './adapters/kirby-security.ts'
import { osvDump } from './adapters/osv-dump.ts'
import { statamicReleases } from './adapters/statamic-releases.ts'
import { defineSource } from './types.ts'
import type { Source } from './types.ts'

const VENDOR_LICENSE = 'CC0-1.0'
// Vendors state no license for the advisory text that bote passes on as the title.
const VENDOR_TEXT_LICENSE = 'NOASSERTION'

const advisoryRepos = [
  'craftcms/cms',
  'craftcms/commerce',
  'getkirby/kirby',
  'laravel/framework',
  'laravel/reverb',
  'livewire/livewire',
  'filamentphp/filament',
  'statamic/cms',
  'symfony/symfony',
  'symfony/ux',
  'twigphp/Twig',
  'TYPO3/typo3',
  'nuxt/nuxt',
  'vercel/next.js',
  'vitejs/vite',
  'nitrojs/nitro',
  'h3js/h3',
  'vuejs/core',
  'react/react',
]

const registries: Record<string, GithubDiscoveredConfig['registry']> = {
  'craft-plugins': { packagistType: 'craft-plugin' },
  'statamic-addons': { packagistType: 'statamic-addon' },
  'kirby-plugins': { packagistType: 'kirby-plugin' },
  'nuxt-modules': 'nuxt-modules',
}

export function createSources(env: Record<string, string | undefined>): Source[] {
  const disabled = new Set((env.BOTE_DISABLE_SOURCES ?? '').split(',').map(id => id.trim()).filter(Boolean))
  const vendor = { vendor: true, license: VENDOR_LICENSE, snapshot: true }

  const sources = [
    ...advisoryRepos.map(repo => defineSource(
      githubAdvisories,
      { repo, token: env.GITHUB_TOKEN },
      { ...vendor, license: VENDOR_TEXT_LICENSE, id: `github-advisories:${repo}`, minIntervalMinutes: 5 },
    )),

    // Thousands of repositories only fit into the GitHub budget of a token, where an unchanged answer is free.
    ...Object.entries(registries).map(([name, registry]) => defineSource(
      githubDiscovered,
      { registry, token: env.GITHUB_TOKEN },
      { id: `github-discovered:${name}`, vendor: true, license: VENDOR_TEXT_LICENSE, snapshot: false, minIntervalMinutes: 60, enabled: Boolean(env.GITHUB_TOKEN) },
    )),

    defineSource(
      githubLinked,
      { token: env.GITHUB_TOKEN },
      { id: 'github-linked', vendor: true, license: VENDOR_TEXT_LICENSE, snapshot: false, minIntervalMinutes: 60, enabled: Boolean(env.GITHUB_TOKEN) },
    ),

    defineSource(
      kirbySecurity,
      { url: 'https://getkirby.com/security.json', package: 'getkirby/cms' },
      { ...vendor, license: VENDOR_TEXT_LICENSE, id: 'kirby-security', minIntervalMinutes: 60 },
    ),

    ...['5.x', '4.x'].map(branch => defineSource(
      changelog,
      { repo: 'craftcms/cms', branch, path: 'CHANGELOG.md', ecosystem: 'Packagist', package: 'craftcms/cms', pattern: 'craft' },
      { ...vendor, id: `changelog:craftcms/cms@${branch}`, minIntervalMinutes: 60 },
    )),

    // The feed only holds the latest 20 releases, so it is no snapshot and runs often enough to miss none.
    defineSource(
      craftCriticalFeed,
      {},
      { id: 'craft-critical-feed', vendor: true, license: VENDOR_LICENSE, snapshot: false, minIntervalMinutes: 30 },
    ),

    defineSource(
      statamicReleases,
      { package: 'statamic/cms' },
      { ...vendor, id: 'statamic-releases:statamic/cms', minIntervalMinutes: 60 },
    ),

    defineSource(drupalAdvisories, {}, { ...vendor, license: VENDOR_TEXT_LICENSE, id: 'drupal-advisories', minIntervalMinutes: 15 }),

    defineSource(
      packagistAdvisories,
      {},
      { id: 'packagist-advisories', vendor: false, license: 'Unlicense', snapshot: false, minIntervalMinutes: 60 },
    ),

    ...(['Packagist', 'npm'] as const).map(ecosystem => defineSource(
      osvDump,
      { ecosystem, idPrefixes: ['GHSA-'] },
      { id: `osv:${ecosystem}`, vendor: false, license: 'CC-BY-4.0', snapshot: false, minIntervalMinutes: 10 },
    )),
  ]
  return sources.map(source => ({ ...source, enabled: source.enabled && !disabled.has(source.id) }))
}
