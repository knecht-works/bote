import { createHash } from 'node:crypto'
import { H3 } from 'h3'
import type { Notice } from '../src/types.ts'
import type { Db } from './db.ts'
import type { Published } from './publish.ts'
import type { Source } from './types.ts'

export type AppOptions = {
  db: Db
  sources: Source[]
  published(): Published
  heartbeatMs?: number
  maxStreamsPerIp?: number
  maxStreams?: number
}

export type App = { h3: H3; fetch(request: Request): Response | Promise<Response>; broadcast(notices: Notice[]): void; close(): void }

const contentTypes: Record<string, string> = { json: 'application/json; charset=utf-8', xml: 'application/rss+xml; charset=utf-8' }
const STALE_AFTER_INTERVALS = 3
const MAX_QUEUED_EVENTS = 1000

export function createApp({ db, sources, published, heartbeatMs = 30_000, maxStreamsPerIp = 5, maxStreams = 5000 }: AppOptions): App {
  const app = new H3()
  const encoder = new TextEncoder()
  const streams = new Map<ReadableStreamDefaultController<Uint8Array>, string>()

  const sseEvent = (event: string, data: unknown, id?: number) =>
    encoder.encode(`${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  const lastSuccessAt = () => {
    const states = new Map(db.sourceStates().map(state => [state.source, state.lastSuccessAt]))
    const successes = sources.filter(source => source.enabled).map(source => states.get(source.id) ?? null)
    return successes.includes(null) ? null : successes.toSorted()[0] ?? null
  }
  const status = () => ({ generation: db.generation(), seq: db.seq(), lastSuccessAt: lastSuccessAt() })

  const send = (controller: ReadableStreamDefaultController<Uint8Array>, chunk: Uint8Array) => {
    try {
      if ((controller.desiredSize ?? 0) < -MAX_QUEUED_EVENTS) controller.close()
      else controller.enqueue(chunk)
    }
    catch {
      // The client is gone. It catches up through Last-Event-ID when it reconnects.
      streams.delete(controller)
    }
  }

  const heartbeat = setInterval(() => {
    const chunk = sseEvent('heartbeat', status())
    for (const controller of streams.keys()) send(controller, chunk)
  }, heartbeatMs)
  heartbeat.unref()

  const file = (path: string) => (event: { req: Request }) => {
    const body = published().files[path]!
    const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`
    const headers = { 'etag': etag, 'cache-control': 'public, max-age=60', 'content-type': contentTypes[path.split('.').pop()!]! }
    if (event.req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers })
    return new Response(body, { headers })
  }

  app.get('/v1/notices/packagist.json', file('v1/notices/packagist.json'))
  app.get('/v1/notices/npm.json', file('v1/notices/npm.json'))
  app.get('/v1/feed.xml', file('v1/feed.xml'))

  app.get('/v1/notices', (event) => {
    const since = Number(new URL(event.req.url).searchParams.get('since') ?? '0')
    if (!Number.isInteger(since) || since < 0) return Response.json({ error: 'since must be a non-negative integer' }, { status: 400 })
    return Response.json({ ...status(), notices: db.noticesSince(since) })
  })

  app.get('/v1/stream', (event) => {
    const forwarded = event.req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
    const ip = forwarded || (event.req as { ip?: string }).ip || 'unknown'
    const open = [...streams.values()].filter(value => value === ip).length
    if (streams.size >= maxStreams || open >= maxStreamsPerIp) {
      return Response.json({ error: 'Too many open streams' }, { status: 429, headers: { 'retry-after': '60' } })
    }

    const url = new URL(event.req.url)
    const requested = event.req.headers.get('last-event-id') ?? url.searchParams.get('since')
    const since = requested === null ? db.seq() : Number(requested)
    if (!Number.isInteger(since) || since < 0) return Response.json({ error: 'since must be a non-negative integer' }, { status: 400 })

    let own: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        own = controller
        controller.enqueue(sseEvent('hello', status()))
        for (const notice of db.noticesSince(since)) controller.enqueue(sseEvent('notice', notice, notice.seq))
        streams.set(controller, ip)
      },
      cancel() {
        streams.delete(own)
      },
    })
    event.req.signal.addEventListener('abort', () => streams.delete(own))
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
    })
  })

  app.get('/health', () => {
    const states = new Map(db.sourceStates().map(state => [state.source, state]))
    const now = Date.now()
    const report = sources.filter(source => source.enabled).map((source) => {
      const state = states.get(source.id)
      const stale = !state?.lastSuccessAt || now - Date.parse(state.lastSuccessAt) > source.minIntervalMinutes * 60_000 * STALE_AFTER_INTERVALS + 60_000
      return { source: source.id, ok: !stale, count: state?.count ?? 0, lastSuccessAt: state?.lastSuccessAt ?? null, lastError: state?.lastError ?? null }
    })
    const ok = report.every(entry => entry.ok)
    return Response.json({ ok, ...status(), issues: db.issueCounts(), sources: report }, { status: ok ? 200 : 503 })
  })

  return {
    h3: app,
    fetch: request => app.fetch(request),
    broadcast(notices) {
      for (const notice of notices) {
        const chunk = sseEvent('notice', notice, notice.seq)
        for (const controller of streams.keys()) send(controller, chunk)
      }
    },
    close() {
      clearInterval(heartbeat)
      for (const controller of streams.keys()) controller.close()
      streams.clear()
    },
  }
}
