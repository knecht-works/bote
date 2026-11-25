import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ecosystem, Notice } from '../types.ts'

export type LoadOptions = { baseUrl?: string; ecosystems?: Ecosystem[]; cacheDir?: string; fetch?: typeof fetch }

type Cached = { etag: string; notices: Notice[] }

export function resolveBaseUrl(baseUrl: string | undefined): string {
  const url = baseUrl ?? process.env.BOTE_URL
  if (!url) throw new Error('No Bote server given. Pass baseUrl or set BOTE_URL.')
  return url.replace(/\/+$/, '')
}

async function readCache(path: string): Promise<Cached | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Cached
  }
  catch (error) {
    // A missing or damaged cache only costs one full download.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

export async function loadNotices(options: LoadOptions = {}): Promise<Notice[]> {
  const baseUrl = resolveBaseUrl(options.baseUrl)
  const doFetch = options.fetch ?? fetch
  const byId = new Map<string, Notice>()

  for (const ecosystem of options.ecosystems ?? ['Packagist', 'npm']) {
    const url = `${baseUrl}/v1/notices/${ecosystem.toLowerCase()}.json`
    const cachePath = options.cacheDir ? join(options.cacheDir, `${ecosystem.toLowerCase()}.json`) : null
    const cached = cachePath ? await readCache(cachePath) : null
    const response = await doFetch(url, { headers: cached ? { 'if-none-match': cached.etag } : {} })

    let notices: Notice[]
    if (response.status === 304 && cached) {
      notices = cached.notices
    }
    else if (response.ok) {
      notices = (await response.json() as { notices: Notice[] }).notices
      const etag = response.headers.get('etag')
      if (cachePath && etag) {
        await mkdir(options.cacheDir!, { recursive: true })
        await writeFile(cachePath, JSON.stringify({ etag, notices } satisfies Cached))
      }
    }
    else {
      throw new Error(`GET ${url} failed with ${response.status}`)
    }
    for (const notice of notices) byId.set(notice.id, notice)
  }
  return [...byId.values()]
}
