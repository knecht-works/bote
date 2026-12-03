import { z } from 'zod'
import type { Adapter, SourceAdvisory } from '../types.ts'

export type KirbySecurityConfig = { url: string; package: string }

const payloadSchema = z.object({
  incidents: z.array(z.object({
    affected: z.string(),
    fixed: z.string(),
    description: z.string().nullish(),
    link: z.string(),
    severity: z.string().nullable(),
    cve: z.string().nullable(),
  })),
})

export const kirbySecurity: Adapter<KirbySecurityConfig> = {
  type: 'kirby-security',

  async fetch({ url }, { http }) {
    const response = await http.get(url, { conditional: true })
    return response === null ? null : { payload: JSON.parse(response.body) }
  },

  parse(payload, config) {
    return payloadSchema.parse(payload).incidents.map((incident): SourceAdvisory => {
      const ghsa = incident.link.match(/GHSA(?:-[0-9a-z]{4}){3}/)?.[0]
      const ids = [ghsa, incident.cve].filter(id => typeof id === 'string')
      return {
        sourceId: ids[0] ?? incident.link,
        kind: 'advisory',
        packages: [{ ecosystem: 'Packagist', name: config.package, affected: incident.affected, patched: incident.fixed }],
        severity: incident.severity,
        ids,
        cwes: [],
        title: incident.description?.trim() || null,
        url: incident.link,
        publishedAt: null,
        updatedAt: null,
        withdrawnAt: null,
      }
    })
  },
}
