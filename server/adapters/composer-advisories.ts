import { z } from 'zod'
import { inRanges, parseRange } from '../../src/range/parse.ts'
import { isComparableVersion } from '../../src/version/index.ts'
import type { Adapter, SourceAdvisory } from '../types.ts'

export const FRIENDS_OF_PHP = 'FriendsOfPHP/security-advisories'
export const OVERLAP_SECONDS = 3600

const row = z.object({
  advisoryId: z.string(),
  packageName: z.string(),
  title: z.string(),
  link: z.string().nullable(),
  cve: z.string().nullable(),
  affectedVersions: z.string(),
  reportedAt: z.string(),
  severity: z.string().nullish(),
  sources: z.array(z.object({ name: z.string(), remoteId: z.string() })),
})
type Row = z.infer<typeof row>
const payloadSchema = z.object({ advisories: z.union([z.record(z.string(), z.array(row)), z.array(z.never())]) })

const drupalSeverities: Record<string, string> = {
  'Highly critical': 'critical',
  'Critical': 'high',
  'Moderately critical': 'moderate',
  'Less critical': 'low',
  'Not critical': 'low',
}

// The format names no fix version. An upper bound is one unless another branch still covers it.
function fixVersions(affected: string): string | null {
  const { ranges } = parseRange('Packagist', affected, null)
  const upper = [...affected.matchAll(/<(?!=)\s*v?([^\s,|]+)/g)].map(match => match[1]!)
  return upper.filter(version => isComparableVersion('Packagist', version) && !inRanges('Packagist', version, ranges)).join(', ') || null
}

export function linkedRepoAdvisory(link: string | null): { repo: string; ghsa: string } | null {
  const [, repo, ghsa] = link?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/security\/advisories\/(GHSA-[\w-]+)$/) ?? []
  return repo && ghsa ? { repo, ghsa } : null
}

function toAdvisory(entry: Row, severity: string | null, title: string | null, fallbackUrl: string): SourceAdvisory {
  const linked = linkedRepoAdvisory(entry.link)?.ghsa
  const ghsa = [...new Set([...entry.sources.map(source => source.remoteId).filter(id => id.startsWith('GHSA-')), ...(linked ? [linked] : [])])]
  return {
    sourceId: entry.advisoryId,
    kind: 'advisory',
    packages: [{ ecosystem: 'Packagist', name: entry.packageName, affected: entry.affectedVersions, patched: fixVersions(entry.affectedVersions) }],
    severity,
    ids: [entry.advisoryId, ...(entry.cve ? [entry.cve] : []), ...ghsa],
    cwes: [],
    title,
    url: entry.link ?? fallbackUrl,
    publishedAt: `${entry.reportedAt.replace(' ', 'T')}Z`,
    updatedAt: null,
    withdrawnAt: null,
  }
}

export const rows = (payload: unknown) => Object.values(payloadSchema.parse(payload).advisories).flat()

export const drupalAdvisories: Adapter<Record<string, never>> = {
  type: 'drupal-advisories',

  async fetch(_config, { http }) {
    const response = await http.get('https://packages.drupal.org/8/security-advisories?updatedSince=0', { conditional: true })
    return response === null ? null : { payload: JSON.parse(response.body) }
  },

  parse(payload) {
    return rows(payload).map((entry) => {
      const stated = entry.title.match(/ - ((?:Highly |Moderately |Less |Not )?critical) - /i)?.[1]
      const severity = Object.entries(drupalSeverities).find(([name]) => name.toLowerCase() === stated?.toLowerCase())?.[1] ?? null
      // "Drupal core - Less critical - Access bypass - SA-CORE-2020-006": severity and id have their own fields.
      const [, project, problem] = entry.title.match(/^(.+?) - (?:Highly |Moderately |Less |Not )?critical - (.+?)(?: - SA-[\w-]+)?$/i) ?? []
      return toAdvisory(entry, severity, project ? `${project}: ${problem}` : entry.title, 'https://www.drupal.org/security')
    })
  },
}

export const packagistAdvisories: Adapter<Record<string, never>> = {
  type: 'packagist-advisories',

  // Packagist sends no ETag, so the cursor asks only for what changed since the last run.
  async fetch(_config, { http, cursor }) {
    const startedAt = Math.floor(Date.now() / 1000)
    const response = await http.get(`https://packagist.org/api/security-advisories/?updatedSince=${cursor ?? 0}`)
    if (response === null) throw new Error('Unexpected 304 for the Packagist advisories')
    return { payload: JSON.parse(response.body), cursor: String(startedAt - OVERLAP_SECONDS) }
  },

  // Rows that only GitHub knows arrive through OSV already, with the title that its license covers.
  parse(payload) {
    return rows(payload)
      .filter(entry => entry.sources.some(source => source.name === FRIENDS_OF_PHP))
      .map(entry => toAdvisory(entry, entry.severity ?? null, entry.title.trim() || null, `https://packagist.org/packages/${entry.packageName}`))
  },
}
