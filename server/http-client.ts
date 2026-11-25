import { setTimeout as sleep } from 'node:timers/promises'
import type { Http } from './types.ts'

const USER_AGENT = 'bote (+https://github.com/knecht-works/bote)'
const ATTEMPTS = 4

export class HttpError extends Error {
  status: number

  constructor(url: string, status: number) {
    super(`GET ${url} failed with ${status}`)
    this.status = status
  }
}

export async function fetchAll(http: Http, urls: string[], concurrency = 16): Promise<string[]> {
  const bodies: string[] = Array.from({ length: urls.length })
  let next = 0
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < urls.length) {
      const index = next++
      const response = await http.get(urls[index]!)
      if (response === null) throw new Error(`Unexpected 304 for ${urls[index]}`)
      bodies[index] = response.body
    }
  }))
  return bodies
}

export type EtagHttp = Http & { newEtags: Map<string, string> }

export function createHttp(etags: ReadonlyMap<string, string>, options: { fetch?: typeof fetch } = {}): EtagHttp {
  const doFetch = options.fetch ?? fetch
  const newEtags = new Map<string, string>()

  return {
    newEtags,
    async get(url, { headers = {}, conditional = false } = {}) {
      const etag = conditional ? etags.get(url) : undefined
      for (let attempt = 1; ; attempt++) {
        const response = await doFetch(url, {
          headers: { 'user-agent': USER_AGENT, ...headers, ...(etag ? { 'if-none-match': etag } : {}) },
          signal: AbortSignal.timeout(60_000),
        })
        if (response.status === 304) return null
        if (response.ok) {
          const responseEtag = response.headers.get('etag')
          if (conditional && responseEtag) newEtags.set(url, responseEtag)
          return { body: await response.text(), headers: response.headers }
        }
        const retryAfter = Number(response.headers.get('retry-after'))
        const limited = response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
        if ((!limited && response.status < 500) || attempt === ATTEMPTS || retryAfter > 120) {
          throw new HttpError(url, response.status)
        }
        await sleep(retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** (attempt - 1))
      }
    },
  }
}
