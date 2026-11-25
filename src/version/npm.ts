import semver from 'semver'

export function parseNpmVersion(raw: string): string | null {
  const version = raw.trim().replace(/^[v=]+/, '')
  const partial = /^(\d+)(?:\.(\d+))?$/.exec(version)
  if (partial) return `${partial[1]}.${partial[2] ?? 0}.0`
  return semver.valid(version, { loose: true })
}

export function compareNpmVersions(a: string, b: string): number {
  return semver.compare(a, b)
}
