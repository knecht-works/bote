import { z } from 'zod'
import { fetchAll } from '../http-client.ts'
import type { Adapter, SourceAdvisory } from '../types.ts'

const FEED = 'https://feeds.craftcms.com/critical.atom'
const PLUGIN_LIST = 'https://packagist.org/packages/list.json?type=craft-plugin'
const PLUGIN_LINK = 'https://plugins.craftcms.com/'
const CORE_PACKAGES: Record<string, string> = { 'https://craftcms.com': 'craftcms/cms' }

const metadataUrl = (name: string) => `https://repo.packagist.org/p2/${name}.json`
const metadataSchema = z.object({
  packages: z.record(z.string(), z.array(z.object({
    version: z.string(),
    extra: z.unknown().optional(),
  }))),
})
const payloadSchema = z.object({
  feed: z.string(),
  candidates: z.record(z.string(), z.record(z.string(), z.array(z.string()))),
})

async function fetchMetadata(http: Parameters<typeof fetchAll>[0], names: string[]) {
  const bodies = await fetchAll(http, names.map(metadataUrl))
  return names.map((name, index) => ({ name, releases: metadataSchema.parse(JSON.parse(bodies[index]!)).packages[name] ?? [] }))
}

function field(entry: string, pattern: RegExp): string {
  const value = entry.match(pattern)?.[1]
  if (value === undefined) throw new Error(`Unexpected entry in the Craft critical feed: ${entry.slice(0, 200)}`)
  return value
}

export const craftCriticalFeed: Adapter<Record<string, never>> = {
  type: 'craft-critical-feed',

  // The cursor holds the handle of every known plugin package, so only new packages are looked up on Packagist.
  async fetch(_config, { http, cursor }) {
    const feed = await http.get(FEED)
    const list = await http.get(PLUGIN_LIST)
    if (feed === null || list === null) throw new Error('Unexpected 304 for the Craft critical feed')

    const handles = z.record(z.string(), z.string().nullable()).parse(cursor === null ? {} : JSON.parse(cursor))
    const names = z.object({ packageNames: z.array(z.string()) }).parse(JSON.parse(list.body)).packageNames
    for (const { name, releases } of await fetchMetadata(http, names.filter(candidate => !(candidate in handles)))) {
      handles[name] = z.object({ handle: z.string() }).safeParse(releases[0]?.extra).data?.handle ?? null
    }

    const wanted = new Set([...feed.body.matchAll(/href="https:\/\/plugins\.craftcms\.com\/([^"]+)"/g)].map(match => match[1]!))
    const candidates: Record<string, Record<string, string[]>> = {}
    const matching = Object.entries(handles).filter(([, handle]) => handle !== null && wanted.has(handle)).map(([pkg]) => pkg)
    for (const { name, releases } of await fetchMetadata(http, matching)) {
      (candidates[handles[name]!] ??= {})[name] = releases.map(release => release.version)
    }
    return { payload: { feed: feed.body, candidates }, cursor: JSON.stringify(handles) }
  },

  parse(payload) {
    const { feed, candidates } = payloadSchema.parse(payload)
    const entries = feed.match(/<entry>[\s\S]*?<\/entry>/g)
    if (entries === null) throw new Error('The Craft critical feed has no entries')

    return entries.map((entry): SourceAdvisory => {
      const [, name, version] = field(entry, /<title>([^<]+)<\/title>/).match(/^(.+) (\S+) \[CRITICAL\]$/) ?? []
      const link = field(entry, /<link rel="alternate" href="([^"]+)"/)
      if (name === undefined || version === undefined) throw new Error(`Unexpected title in the Craft critical feed: ${entry.slice(0, 200)}`)

      // Forks keep the handle of the original, so only a package that actually has this release counts.
      const releasing = link.startsWith(PLUGIN_LINK)
        ? Object.entries(candidates[link.slice(PLUGIN_LINK.length)] ?? {})
            .filter(([, versions]) => versions.some(candidate => candidate.replace(/^v/, '') === version))
            .map(([candidate]) => candidate)
        : [CORE_PACKAGES[link]].filter(candidate => candidate !== undefined)
      const pkg = releasing.length === 1 ? releasing[0]! : null

      return {
        sourceId: pkg === null ? `${link}@${version}` : `${pkg}@${version}`,
        kind: 'release_signal',
        packages: pkg === null ? [] : [{ ecosystem: 'Packagist', name: pkg, affected: null, patched: version }],
        severity: 'critical',
        ids: [],
        cwes: [],
        title: null,
        url: link,
        publishedAt: field(entry, /<updated>([^<]+)<\/updated>/),
        updatedAt: null,
        withdrawnAt: null,
      }
    })
  },
}
