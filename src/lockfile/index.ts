import type { InstalledPackage } from '../types.ts'
import { parseComposerLock } from './composer.ts'
import { parsePackageLock } from './npm.ts'

export function parseLockfile(filename: string, content: string): InstalledPackage[] {
  const basename = filename.split(/[\\/]/).pop()
  if (basename === 'composer.lock') return parseComposerLock(content)
  if (basename === 'package-lock.json') return parsePackageLock(content)
  throw new Error(`Unsupported lockfile: ${filename}. Supported: composer.lock, package-lock.json`)
}
