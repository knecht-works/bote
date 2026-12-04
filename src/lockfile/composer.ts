import { z } from 'zod/mini'
import type { InstalledPackage } from '../types.ts'

const lockedPackage = z.object({ name: z.string(), version: z.string(), require: z.nullish(z.record(z.string(), z.string())), replace: z.nullish(z.record(z.string(), z.string())), conflict: z.nullish(z.record(z.string(), z.string())) })
const composerLock = z.object({
  'packages': z.array(lockedPackage),
  'packages-dev': z.nullish(z.array(lockedPackage)),
})

// php, ext-* and lib-* are platform requirements, not packages.
export const packageRequires = (require: Record<string, string> | null | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(require ?? {}).filter(([name]) => name.includes('/')).map(([name, constraint]) => [name.toLowerCase(), constraint]))
export const platformRequires = (require: Record<string, string> | null | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(require ?? {}).filter(([name]) => /^(?:php|ext-.+)$/i.test(name)).map(([name, constraint]) => [name.toLowerCase(), constraint]))

const toInstalled = (list: z.infer<typeof lockedPackage>[], dev: boolean): InstalledPackage[] =>
  list.map(({ name, version, require, replace, conflict }) => ({
    ecosystem: 'Packagist',
    name: name.toLowerCase(),
    version,
    dev,
    requires: packageRequires(require),
    ...(replace && Object.keys(replace).length > 0 ? { replaces: packageRequires(replace) } : {}),
    ...(conflict && Object.keys(conflict).length > 0 ? { conflicts: packageRequires(conflict) } : {}),
  }))

export function parseComposerLock(content: string): InstalledPackage[] {
  const lock = composerLock.parse(JSON.parse(content))
  return [...toInstalled(lock.packages, false), ...toInstalled(lock['packages-dev'] ?? [], true)]
}

const idList = z.optional(z.union([z.array(z.string()), z.pipe(z.record(z.string(), z.unknown()), z.transform(Object.keys))]))
const composerJson = z.object({
  config: z.optional(z.object({
    policy: z.optional(z.object({ advisories: z.optional(z.object({ 'ignore-id': idList })) })),
    audit: z.optional(z.object({ ignore: idList })),
  })),
})

export function parseComposerIgnores(content: string): string[] {
  const { config } = composerJson.parse(JSON.parse(content))
  return config?.policy?.advisories?.['ignore-id'] ?? config?.audit?.ignore ?? []
}
