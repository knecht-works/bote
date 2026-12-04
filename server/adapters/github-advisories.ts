import { z } from 'zod'
import type { Adapter, Http, SourceAdvisory } from '../types.ts'

export type GithubAdvisoriesConfig = { repo: string; token?: string | undefined }

const payloadSchema = z.array(z.object({
  ghsa_id: z.string(),
  summary: z.string().nullish(),
  cve_id: z.string().nullable(),
  html_url: z.string(),
  severity: z.string().nullable(),
  published_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  withdrawn_at: z.string().nullable(),
  cwe_ids: z.array(z.string()).nullable(),
  vulnerabilities: z.array(z.object({
    package: z.object({ ecosystem: z.string(), name: z.string().nullable() }).nullable(),
    vulnerable_version_range: z.string().nullable(),
    patched_versions: z.string().nullable(),
  })).nullable(),
}))

const ecosystems: Record<string, string> = { composer: 'Packagist', npm: 'npm' }

function nextPage(link: string | null): string | null {
  return link?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null
}

export const githubHeaders = (token: string | undefined) => ({
  'accept': 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  ...(token ? { authorization: `Bearer ${token}` } : {}),
})

export async function fetchRepositoryAdvisories(http: Http, repo: string, token: string | undefined): Promise<unknown[] | null> {
  const headers = githubHeaders(token)
  // sort=updated puts every change on the first page, so its ETag covers the whole list
  const first = `https://api.github.com/repos/${repo}/security-advisories?per_page=100&sort=updated&direction=desc`
  let response = await http.get(first, { headers, conditional: true })
  if (response === null) return null

  const advisories: unknown[] = []
  for (;;) {
    advisories.push(...z.array(z.unknown()).parse(JSON.parse(response.body)))
    const next = nextPage(response.headers.get('link'))
    if (next === null) return advisories
    response = await http.get(next, { headers })
    if (response === null) throw new Error(`Unexpected 304 for ${next}`)
  }
}

export const githubAdvisories: Adapter<GithubAdvisoriesConfig> = {
  type: 'github-advisories',

  async fetch({ repo, token }, { http }) {
    const payload = await fetchRepositoryAdvisories(http, repo, token)
    return payload === null ? null : { payload }
  },

  parse(payload) {
    return payloadSchema.parse(payload).map((advisory): SourceAdvisory => ({
      sourceId: advisory.ghsa_id,
      kind: 'advisory',
      packages: (advisory.vulnerabilities ?? []).map(({ package: pkg, vulnerable_version_range, patched_versions }) => ({
        ecosystem: ecosystems[pkg?.ecosystem ?? ''] ?? pkg?.ecosystem ?? '',
        name: pkg?.name ?? '',
        affected: vulnerable_version_range,
        patched: patched_versions,
      })),
      severity: advisory.severity,
      ids: [advisory.ghsa_id, ...(advisory.cve_id ? [advisory.cve_id] : [])],
      cwes: advisory.cwe_ids ?? [],
      title: advisory.summary?.trim() || null,
      url: advisory.html_url,
      publishedAt: advisory.published_at,
      updatedAt: advisory.updated_at,
      withdrawnAt: advisory.withdrawn_at,
    }))
  },
}
