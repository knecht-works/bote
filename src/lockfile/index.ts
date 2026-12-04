import type { InstalledPackage } from '../types.ts'
import { parseComposerLock } from './composer.ts'
import { parsePackageLock } from './npm.ts'
import { parsePnpmLock } from './pnpm.ts'
import { parseYarnLock } from './yarn.ts'

export function parseLockfile(filename: string, content: string): InstalledPackage[] {
  const basename = filename.split(/[\\/]/).pop()
  if (basename === 'composer.lock') return parseComposerLock(content)
  if (basename === 'package-lock.json') return parsePackageLock(content)
  if (basename === 'yarn.lock') return parseYarnLock(content)
  if (basename === 'pnpm-lock.yaml') return parsePnpmLock(content)
  throw new Error(`Unsupported lockfile: ${filename}. Supported: composer.lock, package-lock.json, yarn.lock, pnpm-lock.yaml`)
}
