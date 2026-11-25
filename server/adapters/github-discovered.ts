import { z } from 'zod'
import { fetchAll, HttpError } from '../http-client.ts'
import type { Adapter, Http } from '../types.ts'
import { fetchRepositoryAdvisories, githubAdvisories } from './github-advisories.ts'

export type GithubDiscoveredConfig = {
  registry: { packagistType: string } | 'nuxt-modules'
  token: string | undefined
}

// One run stays far below the hourly GitHub budget, even before any answer is cached.
const BATCH = 1000
const CONCURRENCY = 8

const stateSchema = z.object({ repos: z.record(z.string(), z.string().nullable()), offset: z.number() })
const payloadSchema = z.array(z.object({ packages: z.array(z.string()), advisories: z.array(z.unknown()) }))

const githubRepo = (url: string | undefined) => url?.match(/github\.com[/:]([^/]+\/[^/#]+?)(?:\.git)?(?:[/#].*)?$/)?.[1]?.toLowerCase() ?? null

async function packagistRepos(http: Http, type: string, known: Record<string, string | null>): Promise<Record<string, string | null>> {
  const list = await http.get(`https://packagist.org/packages/list.json?type=${type}`)
  if (list === null) throw new Error('Unexpected 304 for the Packagist package list')
  const names = z.object({ packageNames: z.array(z.string()) }).parse(JSON.parse(list.body)).packageNames
  const unknown = names.filter(name => !(name in known))
  const bodies = await fetchAll(http, unknown.map(name => `https://repo.packagist.org/p2/${name}.json`))
  const metadata = z.object({ packages: z.record(z.string(), z.array(z.object({ source: z.unknown().optional() }))) })
  const found = unknown.map((name, index) => {
    const source = z.object({ url: z.string() }).safeParse(metadata.parse(JSON.parse(bodies[index]!)).packages[name]?.[0]?.source)
    return [name, githubRepo(source.data?.url)] as const
  })
  return Object.fromEntries([...names.map(name => [name, known[name] ?? null] as const), ...found])
}

async function nuxtRepos(http: Http): Promise<Record<string, string | null>> {
  const list = await http.get('https://api.nuxt.com/modules')
  if (list === null) throw new Error('Unexpected 304 for the Nuxt module list')
  const { modules } = z.object({ modules: z.array(z.object({ npm: z.string(), github: z.string() })) }).parse(JSON.parse(list.body))
  return Object.fromEntries(modules.map(module => [module.npm, githubRepo(module.github)]))
}

export const githubDiscovered: Adapter<GithubDiscoveredConfig> = {
  type: 'github-discovered',

  async fetch({ registry, token }, { http, cursor }) {
    const state = cursor === null ? { repos: {}, offset: 0 } : stateSchema.parse(JSON.parse(cursor))
    const repos = registry === 'nuxt-modules' ? await nuxtRepos(http) : await packagistRepos(http, registry.packagistType, state.repos)

    const packages = new Map<string, string[]>()
    for (const [name, repo] of Object.entries(repos)) {
      if (repo !== null) packages.set(repo, [...(packages.get(repo) ?? []), name])
    }
    const all = [...packages.keys()].toSorted()
    const offset = state.offset < all.length ? state.offset : 0
    const batch = all.slice(offset, offset + BATCH)

    const payload: z.infer<typeof payloadSchema> = []
    let next = 0
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      while (next < batch.length) {
        const repo = batch[next++]!
        // A repository that is gone or has moved to private answers 404 and simply has nothing to report.
        const advisories = await fetchRepositoryAdvisories(http, repo, token).catch((error: unknown) => {
          if (error instanceof HttpError && error.status === 404) return null
          throw error
        })
        if (advisories !== null && advisories.length > 0) payload.push({ packages: packages.get(repo)!, advisories })
      }
    }))
    return { payload, cursor: JSON.stringify({ repos, offset: offset + BATCH }) }
  },

  // Anyone can publish an advisory in their own repository, so it only counts for packages that live there.
  parse(payload) {
    return payloadSchema.parse(payload).flatMap(({ packages, advisories }) =>
      githubAdvisories.parse(advisories, { repo: '' })
        .map(advisory => ({ ...advisory, packages: advisory.packages.filter(pkg => packages.includes(pkg.name)) }))
        .filter(advisory => advisory.packages.length > 0))
  },
}
