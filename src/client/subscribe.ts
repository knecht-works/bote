import { setTimeout as sleep } from 'node:timers/promises'
import type { Notice } from '../types.ts'
import { resolveBaseUrl } from './load.ts'

export type SubscribeOptions = {
  baseUrl?: string
  since?: number
  generation?: string
  onState?(state: { generation: string; seq: number }): void
  onNotice(notice: Notice): void
  onError(error: Error): void
  fetch?: typeof fetch
  silenceTimeoutMs?: number
  maxBackoffMs?: number
}

export function subscribe(options: SubscribeOptions): { close(): void } {
  const url = `${resolveBaseUrl(options.baseUrl)}/v1/stream`
  const doFetch = options.fetch ?? fetch
  const silenceTimeoutMs = options.silenceTimeoutMs ?? 90_000
  const maxBackoffMs = options.maxBackoffMs ?? 60_000
  const closed = new AbortController()
  let since = options.since
  let generation = options.generation ?? null

  const handle = (event: string, data: string) => {
    if (event === 'notice') {
      const notice = JSON.parse(data) as Notice
      options.onNotice(notice)
      since = notice.seq
    }
    else if (event === 'hello') {
      const hello = JSON.parse(data) as { generation: string; seq: number }
      const rebuilt = (generation !== null && generation !== hello.generation) || (since !== undefined && hello.seq < since)
      generation = hello.generation
      options.onState?.(hello)
      if (rebuilt) {
        since = 0
        throw new Error('Bote was rebuilt, loading all notices again')
      }
    }
  }

  const connect = async () => {
    const silence = new AbortController()
    let timer = setTimeout(() => silence.abort(new Error('Stream went silent')), silenceTimeoutMs)
    try {
      const response = await doFetch(url, {
        headers: { accept: 'text/event-stream', ...(since === undefined ? {} : { 'last-event-id': String(since) }) },
        signal: AbortSignal.any([closed.signal, silence.signal]),
      })
      if (!response.ok || !response.body) throw new Error(`GET ${url} failed with ${response.status}`)

      let buffer = ''
      for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
        clearTimeout(timer)
        timer = setTimeout(() => silence.abort(new Error('Stream went silent')), silenceTimeoutMs)
        buffer += chunk
        for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
          const lines = buffer.slice(0, end).split('\n')
          buffer = buffer.slice(end + 2)
          const field = (name: string) => lines.find(line => line.startsWith(`${name}: `))?.slice(name.length + 2)
          const data = field('data')
          if (data !== undefined) handle(field('event') ?? 'message', data)
        }
      }
      throw new Error('Stream ended')
    }
    finally {
      clearTimeout(timer)
    }
  }

  void (async () => {
    let backoff = 1000
    while (!closed.signal.aborted) {
      const started = Date.now()
      try {
        await connect()
      }
      catch (error) {
        if (closed.signal.aborted) return
        options.onError(error instanceof Error ? error : new Error(String(error)))
      }
      backoff = Date.now() - started > 60_000 ? 1000 : Math.min(backoff * 2, maxBackoffMs)
      await sleep(backoff, undefined, { signal: closed.signal }).catch(() => {})
    }
  })()

  return { close: () => closed.abort() }
}
