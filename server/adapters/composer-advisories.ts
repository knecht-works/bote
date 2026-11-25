import { z } from 'zod'
import { inRanges, parseRange } from '../../src/range/parse.ts'
import { isComparableVersion } from '../../src/version/index.ts'
import type { Adapter, SourceAdvisory } from '../types.ts'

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

function toAdvisory(entry: Row, severity: string | null, fallbackUrl: string): SourceAdvisory {
  const ghsa = entry.sources.map(source => source.remoteId).filter(id => id.startsWith('GHSA-'))
  return {
    sourceId: entry.advisoryId,
    kind: 'advisory',
    packages: [{ ecosystem: 'Packagist', name: entry.packageName, affected: entry.affectedVersions, patched: fixVersions(entry.affectedVersions) }],
    severity,
    ids: [entry.advisoryId, ...(entry.cve ? [entry.cve] : []), ...ghsa],
    cwes: [],
    title: null,
    url: entry.link ?? fallbackUrl,
    publishedAt: `${entry.reportedAt.replace(' ', 'T')}Z`,
    updatedAt: null,
    withdrawnAt: null,
  }
}

const rows = (payload: unknown) => Object.values(payloadSchema.parse(payload).advisories).flat()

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
      return toAdvisory(entry, severity, 'https://www.drupal.org/security')
    })
  },
}
