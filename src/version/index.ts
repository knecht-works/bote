import type { Ecosystem } from '../types.ts'
import { compareComposerVersions, parseComposerVersion } from './composer.ts'
import { compareNpmVersions, parseNpmVersion } from './npm.ts'

export function isComparableVersion(ecosystem: Ecosystem, version: string): boolean {
  return ecosystem === 'npm' ? parseNpmVersion(version) !== null : parseComposerVersion(version) !== null
}

export function compareVersions(ecosystem: Ecosystem, a: string, b: string): number {
  if (ecosystem === 'npm') {
    const left = parseNpmVersion(a)
    const right = parseNpmVersion(b)
    if (left === null || right === null) throw new Error(`Not a comparable npm version: ${left === null ? a : b}`)
    return compareNpmVersions(left, right)
  }
  const left = parseComposerVersion(a)
  const right = parseComposerVersion(b)
  if (left === null || right === null) throw new Error(`Not a comparable Composer version: ${left === null ? a : b}`)
  return compareComposerVersions(left, right)
}

export function isStableVersion(ecosystem: Ecosystem, version: string): boolean {
  if (ecosystem === 'npm') {
    const parsed = parseNpmVersion(version)
    return parsed !== null && !parsed.includes('-')
  }
  return (parseComposerVersion(version)?.stability ?? 0) >= 4
}
