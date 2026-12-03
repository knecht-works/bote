import type { Ecosystem } from '../types.ts'
import { composerSatisfies } from './composer.ts'
import { npmSatisfies } from './npm.ts'

export function satisfies(ecosystem: Ecosystem, version: string, constraint: string): boolean | null {
  return ecosystem === 'npm' ? npmSatisfies(version, constraint) : composerSatisfies(version, constraint)
}
