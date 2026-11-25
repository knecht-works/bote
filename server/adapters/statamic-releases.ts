import { z } from 'zod'
import type { Adapter, SourceAdvisory } from '../types.ts'

export type StatamicReleasesConfig = { package: string }

const payloadSchema = z.object({
  data: z.array(z.object({ version: z.string(), date: z.string(), security: z.boolean() })),
})

export const statamicReleases: Adapter<StatamicReleasesConfig> = {
  type: 'statamic-releases',

  async fetch(config, { http }) {
    const response = await http.get(`https://statamic.com/api/v1/marketplace/packages/${config.package}/releases`)
    if (response === null) throw new Error('Unexpected 304 for the Statamic releases')
    return { payload: JSON.parse(response.body) }
  },

  parse(payload, config) {
    return payloadSchema.parse(payload).data.filter(release => release.security).map((release): SourceAdvisory => {
      const version = release.version.replace(/^v/, '')
      return {
        sourceId: `${config.package}@${version}`,
        kind: 'release_signal',
        packages: [{ ecosystem: 'Packagist', name: config.package, affected: null, patched: version }],
        severity: null,
        ids: [],
        cwes: [],
        title: null,
        url: `https://github.com/${config.package}/releases/tag/v${version}`,
        publishedAt: `${release.date}T00:00:00Z`,
        updatedAt: null,
        withdrawnAt: null,
      }
    })
  },
}
