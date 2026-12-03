import semver from 'semver'
import { parseNpmVersion } from '../version/npm.ts'

// Null for aliases, git, file and tag specs, which name no version range.
export function npmSatisfies(version: string, range: string): boolean | null {
  const parsed = parseNpmVersion(version)
  if (!parsed || semver.validRange(range, { loose: true }) === null) return null
  return semver.satisfies(parsed, range, { loose: true })
}
