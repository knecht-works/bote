import { z } from 'zod'
import { packageRequires } from '../lockfile/composer.ts'

const requirements = z.record(z.string(), z.string()).optional()
const composerJson = z.object({ require: requirements })
const packageJson = z.object({ dependencies: requirements, optionalDependencies: requirements })

// The production requirements of the project itself: what `composer update` and `npm update` stay within.
export function parseManifest(filename: string, content: string): Record<string, string> {
  const basename = filename.split(/[\\/]/).pop()
  if (basename === 'composer.json') return packageRequires(composerJson.parse(JSON.parse(content)).require)
  if (basename === 'package.json') {
    const manifest = packageJson.parse(JSON.parse(content))
    return { ...manifest.optionalDependencies, ...manifest.dependencies }
  }
  throw new Error(`Unsupported manifest: ${filename}. Supported: composer.json, package.json`)
}
