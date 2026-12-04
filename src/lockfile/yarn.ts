import { parse } from 'yaml'
import { z } from 'zod/mini'
import type { InstalledPackage } from '../types.ts'

// "string-width-cjs": "npm:string-width@^4.2.0" installs string-width.
export function dependencyOf(name: string, range: string): [string, string] {
  if (!range.startsWith('npm:')) return [name, range]
  const spec = range.slice('npm:'.length)
  const at = spec.lastIndexOf('@')
  return at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [name, spec]
}

const dependencies = (entries: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(entries ?? {}).map(([name, range]) => dependencyOf(name, range)))

function collect(entries: { name: string; version: string; requires: Record<string, string> }[]): InstalledPackage[] {
  const installed = new Map<string, InstalledPackage>()
  for (const { name, version, requires } of entries) {
    const key = `${name}@${version}`
    installed.set(key, { ecosystem: 'npm', name, version, dev: false, requires: { ...installed.get(key)?.requires, ...requires } })
  }
  return [...installed.values()]
}

// The name of a descriptor like "@babel/core@^7.0.0" or "alias@npm:real@^1.0.0", null for git and file sources.
export function descriptorName(descriptor: string): string | null {
  const at = descriptor.indexOf('@', 1)
  const range = descriptor.slice(at + 1)
  if (range.startsWith('npm:')) {
    const real = range.slice('npm:'.length)
    const inner = real.indexOf('@', 1)
    return inner > 0 ? real.slice(0, inner) : descriptor.slice(0, at)
  }
  return /^[a-z]+:/.test(range) && !range.startsWith('npm:') ? null : descriptor.slice(0, at)
}

const unquote = (text: string) => text.startsWith('"') ? text.slice(1, -1) : text

function parseClassic(content: string): InstalledPackage[] {
  const entries: { name: string; version: string; requires: Record<string, string> }[] = []
  let current: { name: string | null; version?: string; requires: Record<string, string> } | null = null
  let section: string | null = null
  const flush = () => {
    if (current?.name && current.version) entries.push({ name: current.name, version: current.version, requires: current.requires })
  }
  for (const line of content.split(/\r?\n/)) {
    if (line.trim() === '' || line.startsWith('#')) continue
    const indent = line.length - line.trimStart().length
    const text = line.trim()
    if (indent === 0) {
      flush()
      const first = unquote(text.slice(0, -1).split(/,\s*/)[0]!.trim())
      current = { name: descriptorName(first), requires: {} }
      section = null
    }
    else if (indent === 2 && current) {
      // Some tools quote the field names too.
      const field = text.match(/^("[^"]+"|\S+?)(:|\s+(.+))$/)
      section = field?.[2] === ':' ? unquote(field[1]!) : null
      if (field && unquote(field[1]!) === 'version' && field[3]) current.version = unquote(field[3])
    }
    else if (indent === 4 && current && (section === 'dependencies' || section === 'optionalDependencies')) {
      const match = text.match(/^("[^"]+"|\S+)\s+(.+)$/)
      if (!match) continue
      const [name, range] = dependencyOf(unquote(match[1]!), unquote(match[2]!))
      current.requires[name] = range
    }
  }
  flush()
  return collect(entries)
}

const ranges = z.optional(z.record(z.string(), z.string()))
const berryEntry = z.object({
  version: z.optional(z.string()),
  resolution: z.optional(z.string()),
  linkType: z.optional(z.string()),
  dependencies: ranges,
  peerDependencies: ranges,
  optionalDependencies: ranges,
})

// Berry writes "npm:^1.0.0" for a plain range.
const strip = (list: Record<string, string> | undefined) =>
  Object.fromEntries(Object.entries(list ?? {}).map(([name, range]) => [name, range.startsWith('npm:') && !range.slice(4).includes('@') ? range.slice(4) : range]))

function parseBerry(content: string): InstalledPackage[] {
  const document = z.record(z.string(), z.unknown()).parse(parse(content, { schema: 'failsafe' }))
  const entries = []
  for (const [key, value] of Object.entries(document)) {
    if (key === '__metadata') continue
    const entry = berryEntry.parse(value)
    const resolution = entry.resolution ?? ''
    if (entry.linkType === 'soft' || entry.version === undefined || !/@(npm|patch):/.test(resolution)) continue
    const name = resolution.slice(0, resolution.indexOf('@', 1))
    entries.push({ name, version: entry.version, requires: dependencies({ ...strip(entry.peerDependencies), ...strip(entry.optionalDependencies), ...strip(entry.dependencies) }) })
  }
  return collect(entries)
}

// yarn.lock does not tell dev packages apart, so every package counts as a production one.
export function parseYarnLock(content: string): InstalledPackage[] {
  return /^__metadata:/m.test(content) ? parseBerry(content) : parseClassic(content)
}
