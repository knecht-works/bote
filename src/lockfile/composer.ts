import { z } from 'zod'
import type { InstalledPackage } from '../types.ts'

const lockedPackage = z.object({ name: z.string(), version: z.string(), require: z.record(z.string(), z.string()).nullish(), replace: z.record(z.string(), z.string()).nullish(), conflict: z.record(z.string(), z.string()).nullish() })
const composerLock = z.object({
  'packages': z.array(lockedPackage),
  'packages-dev': z.array(lockedPackage).nullish(),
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

const idList = z.union([z.array(z.string()), z.record(z.string(), z.unknown()).transform(Object.keys)]).optional()
const composerJson = z.object({
  config: z.object({
    policy: z.object({ advisories: z.object({ 'ignore-id': idList }).optional() }).optional(),
    audit: z.object({ ignore: idList }).optional(),
  }).optional(),
})

export function parseComposerIgnores(content: string): string[] {
  const { config } = composerJson.parse(JSON.parse(content))
  return config?.policy?.advisories?.['ignore-id'] ?? config?.audit?.ignore ?? []
}
