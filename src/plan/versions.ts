import { z } from 'zod/mini'
import { packageRequires, platformRequires } from '../lockfile/composer.ts'
import type { Ecosystem } from '../types.ts'

export type Release = { version: string; requires: Record<string, string>; platform?: Record<string, string>; conflicts?: Record<string, string> }
export type VersionsOptions = { fetch?: typeof fetch }

const ranges = z.optional(z.record(z.string(), z.string()))
const npmDocument = z.object({
  versions: z.record(z.string(), z.object({ dependencies: ranges, optionalDependencies: ranges, peerDependencies: ranges })),
})
const packagistDocument = z.object({ packages: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) })

// Packagist's p2 files are minified: every entry repeats only what changed since the previous one.
function expandPackagist(entries: Record<string, unknown>[]): Release[] {
  let current: Record<string, unknown> = {}
  return entries.map((entry) => {
    current = { ...current, ...entry }
    for (const [key, value] of Object.entries(entry)) if (value === '__unset') delete current[key]
    const require = z.catch(ranges, undefined).parse(current.require)
    const conflict = z.catch(ranges, undefined).parse(current.conflict)
    return { version: String(current.version), requires: packageRequires(require), platform: platformRequires(require), ...(conflict ? { conflicts: packageRequires(conflict) } : {}) }
  })
}

// Every published release with its requirements, or none when the registry does not know the package.
export async function loadVersions(ecosystem: Ecosystem, name: string, options: VersionsOptions = {}): Promise<Release[]> {
  const doFetch = options.fetch ?? fetch
  const url = ecosystem === 'npm'
    ? `https://registry.npmjs.org/${name.replace('/', '%2f')}`
    : `https://repo.packagist.org/p2/${name.toLowerCase()}.json`
  const response = await doFetch(url, ecosystem === 'npm' ? { headers: { accept: 'application/vnd.npm.install-v1+json' } } : {})
  if (response.status === 404) return []
  if (!response.ok) throw new Error(`GET ${url} failed with ${response.status}`)

  if (ecosystem === 'npm') {
    return Object.entries(npmDocument.parse(await response.json()).versions).map(([version, release]) => ({
      version,
      requires: { ...release.peerDependencies, ...release.optionalDependencies, ...release.dependencies },
    }))
  }
  return expandPackagist(packagistDocument.parse(await response.json()).packages[name.toLowerCase()] ?? [])
}
