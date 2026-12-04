import { parseAllDocuments } from 'yaml'
import { z } from 'zod'
import type { InstalledPackage } from '../types.ts'

const versions = z.record(z.string(), z.string()).optional()
const entry = z.object({
  dev: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
  dependencies: versions,
  optionalDependencies: versions,
  peerDependencies: versions,
})
const importer = z.object({
  dependencies: z.record(z.string(), z.union([z.string(), z.object({ version: z.string() })])).optional(),
  optionalDependencies: z.record(z.string(), z.union([z.string(), z.object({ version: z.string() })])).optional(),
})
const lockfile = z.object({
  lockfileVersion: z.union([z.string(), z.number()]),
  importers: z.record(z.string(), importer).optional(),
  dependencies: importer.shape.dependencies,
  optionalDependencies: importer.shape.optionalDependencies,
  packages: z.record(z.string(), entry.nullable()).optional(),
  snapshots: z.record(z.string(), entry.nullable()).optional(),
})

// Lockfile 5 writes /name/1.0.0_peer, 6 writes /name@1.0.0(peer) and 9 name@1.0.0(peer).
function parseKey(key: string, legacy: boolean): { name: string; version: string } | null {
  const path = key.replace(/^\//, '')
  const split = legacy ? path.lastIndexOf('/') : path.lastIndexOf('@', path.includes('(') ? path.indexOf('(') : undefined)
  if (split <= 0) return null
  const version = path.slice(split + 1).replace(legacy ? /_.*$/ : /\(.*$/, '')
  return /^\d/.test(version) ? { name: path.slice(0, split), version } : null
}

// A dependency is written as the version it resolved to, or as name@version when it is an alias.
function resolve(name: string, value: string, legacy: boolean): { name: string; version: string; key: string } | null {
  if (/^(link|file):/.test(value)) return null
  const aliased = legacy ? value.startsWith('/') : /^\/?(@[^@]+|[^@(]+)@\d/.test(value)
  const key = aliased ? value.replace(/^\//, '') : legacy ? `${name}/${value}` : `${name}@${value}`
  const parsed = parseKey(key, legacy)
  return parsed ? { ...parsed, key } : null
}

// The resolved versions stand in for the ranges, which pnpm keeps only for the project's own dependencies.
export function parsePnpmLock(content: string): InstalledPackage[] {
  // pnpm 10 puts its own config dependencies into a document of their own before the project's.
  const documents = parseAllDocuments(content, { schema: 'failsafe' }).map(document => document.toJS() as unknown)
  const lock = lockfile.parse(documents.findLast(document => typeof document === 'object' && document !== null && ('packages' in document || 'importers' in document)) ?? documents.at(-1))
  const legacy = Number.parseFloat(String(lock.lockfileVersion)) < 6
  const graph = new Map<string, z.infer<typeof entry>>()
  for (const [key, value] of Object.entries(lock.snapshots ?? lock.packages ?? {})) {
    graph.set(key.replace(/^\//, ''), { ...lock.packages?.[key], ...value })
  }

  // Lockfile 9 dropped the dev flag: a package is a dev one when no production dependency leads to it.
  const production = new Set<string>()
  const roots = Object.values(lock.importers ?? { '.': { dependencies: lock.dependencies, optionalDependencies: lock.optionalDependencies } })
  const pending = roots.flatMap(project => Object.entries({ ...project.dependencies, ...project.optionalDependencies })
    .map(([name, spec]) => resolve(name, typeof spec === 'string' ? spec : spec.version, legacy)?.key))
  for (let key = pending.pop(); pending.length > 0 || key; key = pending.pop()) {
    if (!key || production.has(key)) continue
    production.add(key)
    const node = graph.get(key)
    for (const [name, value] of Object.entries({ ...node?.dependencies, ...node?.optionalDependencies })) pending.push(resolve(name, value, legacy)?.key)
  }

  const installed = new Map<string, InstalledPackage>()
  for (const [key, node] of graph) {
    const parsed = parseKey(key, legacy)
    if (!parsed) continue
    const requires: Record<string, string> = { ...node?.peerDependencies }
    for (const [name, value] of Object.entries({ ...node?.optionalDependencies, ...node?.dependencies })) {
      const dependency = resolve(name, value, legacy)
      if (dependency) requires[dependency.name] = dependency.version
    }
    const dev = node?.dev ?? (lock.snapshots ? !production.has(key) : false)
    const id = `${parsed.name}@${parsed.version}`
    const existing = installed.get(id)
    installed.set(id, { ecosystem: 'npm', ...parsed, dev: dev && (existing?.dev ?? true), requires: { ...existing?.requires, ...requires } })
  }
  return [...installed.values()]
}
