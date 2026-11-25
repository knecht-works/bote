import { z } from 'zod'
import type { InstalledPackage } from '../types.ts'

const lockedPackage = z.object({
  name: z.string().optional(),
  version: z.string().optional(),
  dev: z.boolean().optional(),
  link: z.boolean().optional(),
})
type LegacyDependency = { version?: string | undefined; dev?: boolean | undefined; dependencies?: Record<string, LegacyDependency> | undefined }
const legacyDependency: z.ZodType<LegacyDependency> = z.object({
  version: z.string().optional(),
  dev: z.boolean().optional(),
  dependencies: z.lazy(() => z.record(z.string(), legacyDependency)).optional(),
})
const packageLock = z.object({
  packages: z.record(z.string(), lockedPackage).optional(),
  dependencies: z.record(z.string(), legacyDependency).optional(),
})

export function parsePackageLock(content: string): InstalledPackage[] {
  const lock = packageLock.parse(JSON.parse(content))
  if (!lock.packages && !lock.dependencies) throw new Error('package-lock.json has neither "packages" nor "dependencies"')

  const installed = new Map<string, InstalledPackage>()
  const add = (name: string, version: string, dev: boolean) => {
    const key = `${name}@${version}`
    installed.set(key, { ecosystem: 'npm', name, version, dev: dev && (installed.get(key)?.dev ?? true) })
  }

  if (lock.packages) {
    for (const [path, entry] of Object.entries(lock.packages)) {
      const marker = path.lastIndexOf('node_modules/')
      if (marker === -1 || entry.link || entry.version === undefined) continue
      add(entry.name ?? path.slice(marker + 'node_modules/'.length), entry.version, entry.dev === true)
    }
  }
  else {
    const walk = (dependencies: Record<string, LegacyDependency>) => {
      for (const [name, entry] of Object.entries(dependencies)) {
        if (entry.version !== undefined) add(name, entry.version, entry.dev === true)
        if (entry.dependencies) walk(entry.dependencies)
      }
    }
    walk(lock.dependencies!)
  }
  return [...installed.values()]
}
