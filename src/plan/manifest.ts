import { z } from 'zod/mini'
import { packageRequires, platformRequires } from '../lockfile/composer.ts'

export type Manifest = {
  // What `composer update` and `npm update` stay within, dev requirements included.
  requires: Record<string, string>
  // The PHP version and extensions from config.platform, which Composer resolves against instead of the running PHP.
  platform: Record<string, string>
}

const requirements = z.optional(z.record(z.string(), z.string()))
const composerJson = z.object({ 'require': requirements, 'require-dev': requirements, 'config': z.optional(z.object({ platform: z.optional(z.record(z.string(), z.union([z.string(), z.literal(false)]))) })) })
const packageJson = z.object({ dependencies: requirements, devDependencies: requirements, optionalDependencies: requirements })

export function parseManifest(filename: string, content: string): Manifest {
  const basename = filename.split(/[\\/]/).pop()
  if (basename === 'composer.json') {
    const manifest = composerJson.parse(JSON.parse(content))
    const platform = Object.fromEntries(Object.entries(manifest.config?.platform ?? {}).filter((entry): entry is [string, string] => entry[1] !== false))
    return { requires: packageRequires({ ...manifest['require-dev'], ...manifest.require }), platform: platformRequires(platform) }
  }
  if (basename === 'package.json') {
    const manifest = packageJson.parse(JSON.parse(content))
    return { requires: { ...manifest.devDependencies, ...manifest.optionalDependencies, ...manifest.dependencies }, platform: {} }
  }
  throw new Error(`Unsupported manifest: ${filename}. Supported: composer.json, package.json`)
}
