import { z } from 'zod'
import { HttpError } from '../http-client.ts'
import type { Adapter } from '../types.ts'
import { FRIENDS_OF_PHP, linkedRepoAdvisory, OVERLAP_SECONDS, rows } from './composer-advisories.ts'
import { githubAdvisories, githubHeaders } from './github-advisories.ts'

export type GithubLinkedConfig = { token: string | undefined }

const CONCURRENCY = 8

const payloadSchema = z.array(z.object({ package: z.string(), advisory: z.unknown() }))

// FriendsOfPHP points to repository advisories that GitHub never reviewed, so neither OSV nor Packagist carries their severity.
export const githubLinked: Adapter<GithubLinkedConfig> = {
  type: 'github-linked',

  async fetch({ token }, { http, cursor }) {
    const startedAt = Math.floor(Date.now() / 1000)
    const response = await http.get(`https://packagist.org/api/security-advisories/?updatedSince=${cursor ?? 0}`)
    if (response === null) throw new Error('Unexpected 304 for the Packagist advisories')
    const linked = new Map<string, { package: string; url: string }>()
    for (const entry of rows(JSON.parse(response.body))) {
      const link = linkedRepoAdvisory(entry.link)
      if (!link || !entry.sources.some(source => source.name === FRIENDS_OF_PHP)) continue
      linked.set(link.ghsa, { package: entry.packageName, url: `https://api.github.com/repos/${link.repo}/security-advisories/${link.ghsa}` })
    }

    const queue = [...linked.values()]
    const payload: z.infer<typeof payloadSchema> = []
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const found = await http.get(next.url, { headers: githubHeaders(token) }).catch((error: unknown) => {
          if (error instanceof HttpError && error.status === 404) return null
          throw error
        })
        if (found !== null) payload.push({ package: next.package, advisory: JSON.parse(found.body) })
      }
    }))
    return { payload, cursor: String(startedAt - OVERLAP_SECONDS) }
  },

  // The advisory may name its package differently or not at all; the Packagist row already gives the range.
  parse(payload) {
    return payloadSchema.parse(payload).flatMap(({ package: name, advisory }) =>
      githubAdvisories.parse([advisory], { repo: '' }).map(parsed => ({
        ...parsed,
        packages: parsed.packages.filter(pkg => pkg.ecosystem === 'Packagist' && pkg.name.toLowerCase() === name.toLowerCase()),
      })))
  },
}
