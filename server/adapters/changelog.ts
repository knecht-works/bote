import { z } from 'zod'
import type { Adapter, SourceAdvisory } from '../types.ts'

type Pattern = { securityLine: RegExp; severity: RegExp; criticalHeading: RegExp }

const patterns = {
  craft: {
    securityLine: /\[(?:low|moderate|medium|high|critical)-severity\]\(/i,
    severity: /\b(low|moderate|medium|high|critical)-severity\b/gi,
    criticalHeading: /\[CRITICAL\]/,
  },
} satisfies Record<string, Pattern>

export type ChangelogConfig = {
  repo: string
  branch: string
  path: string
  ecosystem: 'Packagist' | 'npm'
  package: string
  pattern: keyof typeof patterns
}

const HEADING = /^## \[?v?(\d[^\s\]]*)\]?\s+-\s+(\d{4}-\d{2}-\d{2})(.*)$/
const severityRank = ['low', 'moderate', 'medium', 'high', 'critical']

export const changelog: Adapter<ChangelogConfig> = {
  type: 'changelog',

  async fetch({ repo, branch, path }, { http }) {
    const response = await http.get(`https://raw.githubusercontent.com/${repo}/${branch}/${path}`, { conditional: true })
    return response === null ? null : { payload: response.body }
  },

  parse(payload, config) {
    const pattern: Pattern = patterns[config.pattern]
    const advisories: SourceAdvisory[] = []
    let release: { version: string; date: string; critical: boolean; lines: string[] } | null = null
    let releases = 0

    const close = () => {
      if (release === null || (release.lines.length === 0 && !release.critical)) return
      const severities = release.lines.flatMap(line => [...line.matchAll(pattern.severity)].map(match => match[1]!.toLowerCase()))
      const highest = severities.toSorted((a, b) => severityRank.indexOf(b) - severityRank.indexOf(a))[0] ?? null
      advisories.push({
        sourceId: `${config.package}@${release.version}`,
        kind: 'release_signal',
        packages: [{ ecosystem: config.ecosystem, name: config.package, affected: null, patched: release.version }],
        severity: release.critical ? 'critical' : highest,
        ids: [...new Set(release.lines.flatMap(line => line.match(/GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}/g) ?? []))],
        cwes: [],
        title: null,
        url: `https://github.com/${config.repo}/releases/tag/${release.version}`,
        publishedAt: `${release.date}T00:00:00Z`,
        updatedAt: null,
        withdrawnAt: null,
      })
    }

    for (const line of z.string().parse(payload).split('\n')) {
      if (line.startsWith('## ')) {
        close()
        const heading = line.match(HEADING)
        release = heading ? { version: heading[1]!, date: heading[2]!, critical: pattern.criticalHeading.test(heading[3]!), lines: [] } : null
        if (heading) releases++
      }
      else if (release !== null && pattern.securityLine.test(line)) {
        release.lines.push(line)
      }
    }
    close()

    if (releases === 0) throw new Error(`No dated release headings found in ${config.repo}/${config.branch}/${config.path}`)
    return advisories
  },
}
