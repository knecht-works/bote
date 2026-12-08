import { z } from 'zod/mini'
import type { InstalledPackage } from '../types.ts'
import { dependencyOf } from './yarn.ts'

const ranges = z.optional(z.record(z.string(), z.string()))
const workspace = z.object({
  name: z.optional(z.string()),
  dependencies: ranges,
  devDependencies: ranges,
  optionalDependencies: ranges,
  peerDependencies: ranges,
})
const packageInfo = z.object({
  dependencies: ranges,
  optionalDependencies: ranges,
  peerDependencies: ranges,
})
const bunLock = z.object({
  lockfileVersion: z.number(),
  workspaces: z.record(z.string(), workspace),
  packages: z.optional(z.record(z.string(), z.array(z.unknown()))),
})

// bun.lock is JSONC (trailing commas and comments).
function parseJsonc(content: string): unknown {
  const input = content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content
  const noComments: string[] = []
  let start = 0
  let i = 0
  while (i < input.length) {
    const ch = input[i]!
    if (ch === '"') {
      i++
      while (i < input.length) {
        if (input[i] === '\\') i += 2
        else if (input[i] === '"') {
          i++
          break
        }
        else i++
      }
    }
    else if (ch === '/' && input[i + 1] === '/') {
      noComments.push(input.slice(start, i))
      i += 2
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') i++
      start = i
    }
    else if (ch === '/' && input[i + 1] === '*') {
      noComments.push(input.slice(start, i), ' ')
      const end = input.indexOf('*/', i + 2)
      if (end === -1) throw new SyntaxError('Unterminated comment in bun.lock')
      i = end + 2
      start = i
    }
    else {
      i++
    }
  }
  noComments.push(input.slice(start))
  const stripped = noComments.join('')

  const json: string[] = []
  let prev = ''
  start = 0
  i = 0
  while (i < stripped.length) {
    const ch = stripped[i]!
    if (ch === '"') {
      i++
      while (i < stripped.length) {
        if (stripped[i] === '\\') i += 2
        else if (stripped[i] === '"') {
          i++
          break
        }
        else i++
      }
      prev = '"'
    }
    else if (ch === ',') {
      let j = i + 1
      while (j < stripped.length && (stripped[j] === ' ' || stripped[j] === '\t' || stripped[j] === '\r' || stripped[j] === '\n')) j++
      const next = stripped[j]
      if ((next === '}' || next === ']') && prev !== '' && prev !== '{' && prev !== '[' && prev !== ',') {
        json.push(stripped.slice(start, i))
        i++
        start = i
        continue
      }
      prev = ch
      i++
    }
    else {
      if (ch !== ' ' && ch !== '\t' && ch !== '\r' && ch !== '\n') prev = ch
      i++
    }
  }
  json.push(stripped.slice(start))
  return JSON.parse(json.join(''))
}

function parseNpmSpec(spec: string): { name: string; version: string } | null {
  if (spec.startsWith('@root:')) return null
  const at = spec.indexOf('@', 1)
  if (at <= 0) return null
  const name = spec.slice(0, at)
  const version = spec.slice(at + 1)
  if (!version || version.includes(':') || /^[./]/.test(version)) return null
  return { name, version }
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf('/')
  if (slash === -1) return ''
  const prev = path.lastIndexOf('/', slash - 1)
  if (path[prev + 1] === '@') return prev === -1 ? '' : path.slice(0, prev)
  return path.slice(0, slash)
}

export function parseBunLock(content: string): InstalledPackage[] {
  const lock = bunLock.parse(parseJsonc(content))
  const rawPackages = lock.packages ?? {}
  const pkgKeys = new Set(Object.keys(rawPackages))
  const graph = new Map<string, z.infer<typeof packageInfo>>()
  const npmEntries: { path: string; name: string; version: string; info: z.infer<typeof packageInfo> }[] = []

  for (const [path, tuple] of Object.entries(rawPackages)) {
    const spec = tuple[0]
    if (typeof spec !== 'string') continue
    // Only npm entries put the registry string at index 1; git, file, link, tarball, root and v0 workspace entries put the info object there.
    if (typeof tuple[1] === 'string') {
      const parsed = parseNpmSpec(spec)
      if (!parsed) continue
      const info = packageInfo.parse(tuple[2] ?? {})
      graph.set(path, info)
      npmEntries.push({ path, ...parsed, info })
    }
    else if (typeof tuple[1] === 'object' && tuple[1] !== null) {
      const parsed = packageInfo.safeParse(tuple[1])
      if (parsed.success) graph.set(path, parsed.data)
    }
  }

  const resolvePath = (from: string, depName: string): string | null => {
    let prefix = from
    for (;;) {
      const candidate = prefix ? `${prefix}/${depName}` : depName
      if (pkgKeys.has(candidate)) return candidate
      if (!prefix) return null
      prefix = parentOf(prefix)
    }
  }

  const production = new Set<string>()
  const pending: string[] = []
  for (const [wsPath, ws] of Object.entries(lock.workspaces)) {
    const from = wsPath === '' ? '' : (ws.name ?? '')
    for (const depName of Object.keys({ ...ws.dependencies, ...ws.optionalDependencies, ...ws.peerDependencies })) {
      const resolved = resolvePath(from, depName)
      if (resolved) pending.push(resolved)
    }
  }
  for (let path = pending.pop(); pending.length > 0 || path; path = pending.pop()) {
    if (!path || production.has(path)) continue
    production.add(path)
    const info = graph.get(path)
    for (const depName of Object.keys({ ...info?.dependencies, ...info?.optionalDependencies, ...info?.peerDependencies })) {
      const resolved = resolvePath(path, depName)
      if (resolved) pending.push(resolved)
    }
  }

  const installed = new Map<string, InstalledPackage>()
  for (const { path, name, version, info } of npmEntries) {
    const requires = Object.fromEntries(
      Object.entries({ ...info.peerDependencies, ...info.optionalDependencies, ...info.dependencies })
        .map(([depName, range]) => dependencyOf(depName, range)),
    )
    const dev = !production.has(path)
    const key = `${name}@${version}`
    const existing = installed.get(key)
    installed.set(key, {
      ecosystem: 'npm',
      name,
      version,
      dev: dev && (existing?.dev ?? true),
      requires: { ...existing?.requires, ...requires },
    })
  }
  return [...installed.values()]
}
