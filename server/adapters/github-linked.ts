import { parse } from 'yaml'
import { z } from 'zod'
import { HttpError } from '../http-client.ts'
import type { Adapter, Http } from '../types.ts'
import { FRIENDS_OF_PHP, linkedRepoAdvisory, OVERLAP_SECONDS, rows } from './composer-advisories.ts'
import { githubAdvisories, githubHeaders } from './github-advisories.ts'

export type GithubLinkedConfig = { token: string | undefined }

const CONCURRENCY = 8

const payloadSchema = z.array(z.object({ package: z.string(), advisoryId: z.string(), advisory: z.unknown() }))
const fileSchema = z.object({ ghsa: z.string().nullish() })

const repoOf = (link: string | null) => link?.match(/^https:\/\/github\.com\/(?!advisories\/)([^/]+\/[^/]+)\//)?.[1] ?? null

async function getOrMissing(http: Http, url: string, headers?: Record<string, string>) {
  return http.get(url, headers ? { headers } : {}).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) return null
    throw error
  })
}

// Packagist drops the `ghsa` field of the FriendsOfPHP file, which names the advisory when the link is a release or a commit.
async function ghsaOfFile(http: Http, path: string): Promise<string | null> {
  const file = await getOrMissing(http, `https://raw.githubusercontent.com/${FRIENDS_OF_PHP}/master/${path}`)
  return file === null ? null : fileSchema.parse(parse(file.body)).ghsa ?? null
}

// FriendsOfPHP points to repository advisories that GitHub never reviewed, so neither OSV nor Packagist carries their severity.
export const githubLinked: Adapter<GithubLinkedConfig> = {
  type: 'github-linked',

  async fetch({ token }, { http, cursor }) {
    const startedAt = Math.floor(Date.now() / 1000)
    const response = await http.get(`https://packagist.org/api/security-advisories/?updatedSince=${cursor ?? 0}`)
    if (response === null) throw new Error('Unexpected 304 for the Packagist advisories')
    const queue: { package: string; advisoryId: string; repo: string; ghsa: string | null; file: string }[] = []
    for (const entry of rows(JSON.parse(response.body))) {
      const file = entry.sources.find(source => source.name === FRIENDS_OF_PHP)
      const repo = repoOf(entry.link)
      if (!file || !repo) continue
      queue.push({ package: entry.packageName, advisoryId: entry.advisoryId, repo, ghsa: linkedRepoAdvisory(entry.link)?.ghsa ?? null, file: file.remoteId })
    }

    const payload: z.infer<typeof payloadSchema> = []
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const ghsa = next.ghsa ?? await ghsaOfFile(http, next.file)
        if (!ghsa) continue
        const found = await getOrMissing(http, `https://api.github.com/repos/${next.repo}/security-advisories/${ghsa}`, githubHeaders(token))
        if (found !== null) payload.push({ package: next.package, advisoryId: next.advisoryId, advisory: JSON.parse(found.body) })
      }
    }))
    return { payload, cursor: String(startedAt - OVERLAP_SECONDS) }
  },

  // The advisory may name its package differently or not at all; the Packagist row already gives the range.
  // The Packagist id joins the two when the row's link is not the advisory itself.
  parse(payload) {
    return payloadSchema.parse(payload).flatMap(({ package: name, advisoryId, advisory }) =>
      githubAdvisories.parse([advisory], { repo: '' }).map(parsed => ({
        ...parsed,
        ids: [...parsed.ids, advisoryId],
        packages: parsed.packages.filter(pkg => pkg.ecosystem === 'Packagist' && pkg.name.toLowerCase() === name.toLowerCase()),
      })))
  },
}
