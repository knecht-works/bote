import { z } from 'zod'
import type { Adapter, Http, SourceAdvisory } from '../types.ts'

export type OsvDumpConfig = { ecosystem: 'Packagist' | 'npm'; idPrefixes: string[] }

const BASE = 'https://osv-vulnerabilities.storage.googleapis.com'
const CONCURRENCY = 16

const event = z.object({ introduced: z.string().optional(), fixed: z.string().optional(), last_affected: z.string().optional() })
const payloadSchema = z.array(z.object({
  id: z.string(),
  aliases: z.array(z.string()).optional(),
  summary: z.string().optional(),
  published: z.string().optional(),
  modified: z.string(),
  withdrawn: z.string().optional(),
  affected: z.array(z.object({
    package: z.object({ ecosystem: z.string(), name: z.string() }).optional(),
    ranges: z.array(z.object({ type: z.string(), events: z.array(event) })).optional(),
    versions: z.array(z.string()).optional(),
  })).optional(),
  database_specific: z.object({ severity: z.string().nullish(), cwe_ids: z.array(z.string()).nullish() }).optional(),
}))

type OsvAffected = NonNullable<z.infer<typeof payloadSchema>[number]['affected']>[number]

function toConstraints(affected: OsvAffected): { affected: string | null; patched: string | null } {
  const intervals: string[] = []
  const fixed: string[] = []
  for (const range of (affected.ranges ?? []).filter(({ type }) => type !== 'GIT')) {
    let introduced: string | null = null
    const flush = (upper: string | null) => {
      if (introduced === null) return
      intervals.push([`>= ${introduced}`, upper].filter(Boolean).join(', '))
      introduced = null
    }
    for (const step of range.events) {
      if (step.introduced !== undefined) {
        flush(null)
        introduced = step.introduced
      }
      else if (step.fixed !== undefined) {
        fixed.push(step.fixed)
        flush(`< ${step.fixed}`)
      }
      else if (step.last_affected !== undefined) {
        flush(`<= ${step.last_affected}`)
      }
    }
    flush(null)
  }
  if (intervals.length === 0) intervals.push(...(affected.versions ?? []).map(version => `= ${version}`))
  return { affected: intervals.join(' || ') || null, patched: fixed.join(', ') || null }
}

async function fetchRecords(http: Http, urls: string[]): Promise<unknown[]> {
  const records: unknown[] = Array.from({ length: urls.length })
  let next = 0
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < urls.length) {
      const index = next++
      const response = await http.get(urls[index]!)
      if (response === null) throw new Error(`Unexpected 304 for ${urls[index]}`)
      records[index] = JSON.parse(response.body)
    }
  }))
  return records
}

export const osvDump: Adapter<OsvDumpConfig> = {
  type: 'osv',

  async fetch({ ecosystem, idPrefixes }, { http, cursor }) {
    const list = await http.get(`${BASE}/${ecosystem}/modified_id.csv`, { conditional: true })
    if (list === null) return null

    const since = cursor === null ? 0 : Date.parse(cursor)
    const ids: string[] = []
    let newest: string | null = null
    for (const line of list.body.split('\n')) {
      if (line === '') continue
      const comma = line.indexOf(',')
      const modified = line.slice(0, comma)
      const id = line.slice(comma + 1).trim()
      const time = Date.parse(modified)
      if (comma === -1 || Number.isNaN(time)) throw new Error(`Unexpected line in OSV change list for ${ecosystem}: ${line.slice(0, 80)}`)
      if (time < since) break
      newest ??= modified
      if (idPrefixes.some(prefix => id.startsWith(prefix))) ids.push(id)
    }
    if (newest === null) throw new Error(`OSV change list for ${ecosystem} is empty`)

    const payload = await fetchRecords(http, ids.map(id => `${BASE}/${ecosystem}/${id}.json`))
    return { payload, cursor: newest }
  },

  parse(payload, config) {
    return payloadSchema.parse(payload).map((record): SourceAdvisory => {
      const isGhsa = record.id.startsWith('GHSA-')
      return {
        sourceId: record.id,
        kind: 'advisory',
        packages: (record.affected ?? [])
          .filter(affected => affected.package?.ecosystem === config.ecosystem)
          .map(affected => ({ ecosystem: config.ecosystem, name: affected.package!.name, ...toConstraints(affected) })),
        severity: record.database_specific?.severity ?? null,
        ids: [record.id, ...(record.aliases ?? [])],
        cwes: record.database_specific?.cwe_ids ?? [],
        title: isGhsa ? record.summary ?? null : null,
        url: isGhsa ? `https://github.com/advisories/${record.id}` : `https://osv.dev/vulnerability/${record.id}`,
        publishedAt: record.published ?? null,
        updatedAt: record.modified,
        withdrawnAt: record.withdrawn ?? null,
      }
    })
  },
}
