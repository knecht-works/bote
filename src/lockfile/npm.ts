import { z } from 'zod/mini'
import type { InstalledPackage } from '../types.ts'

const ranges = z.optional(z.record(z.string(), z.string()))
const lockedPackage = z.object({
  name: z.optional(z.string()),
  version: z.optional(z.string()),
  dev: z.optional(z.boolean()),
  link: z.optional(z.boolean()),
  dependencies: ranges,
  optionalDependencies: ranges,
  peerDependencies: ranges,
})
type LegacyDependency = { version?: string | undefined; dev?: boolean | undefined; requires?: Record<string, string> | undefined; dependencies?: Record<string, LegacyDependency> | undefined }
const legacyDependency: z.ZodMiniType<LegacyDependency> = z.object({
  version: z.optional(z.string()),
  dev: z.optional(z.boolean()),
  requires: ranges,
  dependencies: z.optional(z.lazy(() => z.record(z.string(), legacyDependency))),
})
const packageLock = z.object({
  packages: z.optional(z.record(z.string(), lockedPackage)),
  dependencies: z.optional(z.record(z.string(), legacyDependency)),
})

export function parsePackageLock(content: string): InstalledPackage[] {
  const lock = packageLock.parse(JSON.parse(content))
  if (!lock.packages && !lock.dependencies) throw new Error('package-lock.json has neither "packages" nor "dependencies"')

  const installed = new Map<string, InstalledPackage>()
  const add = (name: string, version: string, dev: boolean, requires: Record<string, string>) => {
    const key = `${name}@${version}`
    const existing = installed.get(key)
    installed.set(key, { ecosystem: 'npm', name, version, dev: dev && (existing?.dev ?? true), requires: { ...existing?.requires, ...requires } })
  }

  if (lock.packages) {
    for (const [path, entry] of Object.entries(lock.packages)) {
      const marker = path.lastIndexOf('node_modules/')
      if (marker === -1 || entry.link || entry.version === undefined) continue
      const requires = { ...entry.peerDependencies, ...entry.optionalDependencies, ...entry.dependencies }
      add(entry.name ?? path.slice(marker + 'node_modules/'.length), entry.version, entry.dev === true, requires)
    }
  }
  else {
    const walk = (dependencies: Record<string, LegacyDependency>) => {
      for (const [name, entry] of Object.entries(dependencies)) {
        if (entry.version !== undefined) add(name, entry.version, entry.dev === true, entry.requires ?? {})
        if (entry.dependencies) walk(entry.dependencies)
      }
    }
    walk(lock.dependencies!)
  }
  return [...installed.values()]
}
