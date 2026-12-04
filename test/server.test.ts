import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collect } from '../server/collect.ts'
import { openDb } from '../server/db.ts'
import type { Db } from '../server/db.ts'
import { createApp } from '../server/http.ts'
import type { App } from '../server/http.ts'
import { renderFiles } from '../server/publish.ts'
import type { Reporter } from '../server/report.ts'
import type { Source, SourceAdvisory } from '../server/types.ts'
import type { Notice } from '../src/types.ts'

function advisory(id: string, patched = '5.11.5', severity = 'high'): SourceAdvisory {
  return {
    sourceId: id,
    kind: 'advisory',
    packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: `>= 5.0.0, < ${patched}`, patched }],
    severity,
    ids: [id],
    cwes: [],
    title: null,
    url: `https://example.test/${id}`,
    publishedAt: '2026-10-07T10:00:00Z',
    updatedAt: null,
    withdrawnAt: null,
  }
}

type Harness = {
  db: Db
  app: App
  source: Source
  answer: SourceAdvisory[] | Error | null
  errors: unknown[]
  warnings: string[]
  changes: Notice[][]
  clock: Date
  run(): Promise<void>
}

function harness(): Harness {
  const db = openDb(':memory:')
  const state: Harness = {
    db,
    answer: [],
    errors: [],
    warnings: [],
    changes: [],
    clock: new Date('2026-11-25T10:00:00Z'),
    source: {
      id: 'test-source',
      vendor: true,
      license: 'CC0-1.0',
      snapshot: true,
      minIntervalMinutes: 5,
      enabled: true,
      async fetch() {
        if (state.answer instanceof Error) throw state.answer
        return state.answer === null ? null : { payload: state.answer }
      },
      parse: payload => payload as SourceAdvisory[],
    },
    app: undefined as unknown as App,
    async run() {
      state.clock = new Date(state.clock.getTime() + 10 * 60_000)
      const reporter: Reporter = { error: error => state.errors.push(error), warning: message => state.warnings.push(message) }
      await collect({
        db,
        sources: [state.source],
        reporter,
        now: () => state.clock,
        onChange: (changed) => {
          state.changes.push(changed)
          state.app.broadcast(changed)
        },
      })
    },
  }
  state.app = createApp({ db, sources: [state.source], published: () => renderFiles(db, 'https://bote.test'), heartbeatMs: 20 })
  return state
}

async function readEvents(response: Response, count: number): Promise<{ id?: string; event: string; data: any }[]> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  const events: { id?: string; event: string; data: any }[] = []
  let buffer = ''
  while (events.length < count) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
      const fields = Object.fromEntries(buffer.slice(0, end).split('\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]))
      events.push({ ...(fields.id ? { id: fields.id } : {}), event: fields.event!, data: JSON.parse(fields.data!) })
      buffer = buffer.slice(end + 2)
    }
  }
  await reader.cancel()
  return events
}

describe('collector and routes', () => {
  let h: Harness
  const get = (path: string, headers: Record<string, string> = {}) => h.app.fetch(new Request(`http://bote.test${path}`, { headers }))

  beforeEach(() => {
    h = harness()
  })
  afterEach(() => {
    h.app.close()
    h.db.close()
  })

  it('publishes collected notices in the file of their ecosystem', async () => {
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa')]
    await h.run()
    const packagist = await (await get('/v1/notices/packagist.json')).json()
    expect(packagist).toMatchObject({ seq: 1, ecosystem: 'Packagist', notices: [{ id: 'GHSA-aaaa-aaaa-aaaa', seq: 1 }] })
    expect((await (await get('/v1/notices/npm.json')).json()).notices).toEqual([])
  })

  it('answers a conditional request with 304', async () => {
    const first = await get('/v1/notices/packagist.json')
    const second = await get('/v1/notices/packagist.json', { 'if-none-match': first.headers.get('etag')! })
    expect(second.status).toBe(304)
  })

  it('numbers every change so that clients can catch up from any point', async () => {
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa'), advisory('GHSA-bbbb-bbbb-bbbb')]
    await h.run()
    await h.run()
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa'), advisory('GHSA-bbbb-bbbb-bbbb', '5.12.0')]
    await h.run()
    expect(h.changes.map(changed => changed.map(notice => notice.seq))).toEqual([[1, 2], [3]])
    const since = await (await get('/v1/notices?since=2')).json()
    expect(since.notices.map((notice: Notice) => [notice.id, notice.seq])).toEqual([['GHSA-bbbb-bbbb-bbbb', 3]])
    expect(since.generation).toBe(h.db.generation())
    expect((await get('/v1/notices?since=abc')).status).toBe(400)
  })

  it('withdraws a notice that the source no longer lists, and tells catching up clients', async () => {
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa'), advisory('GHSA-bbbb-bbbb-bbbb')]
    await h.run()
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa')]
    await h.run()
    expect((await (await get('/v1/notices/packagist.json')).json()).notices.map((notice: Notice) => notice.id)).toEqual(['GHSA-aaaa-aaaa-aaaa'])
    expect((await (await get('/v1/notices?since=2')).json()).notices).toMatchObject([{ id: 'GHSA-bbbb-bbbb-bbbb', withdrawn: true, seq: 3 }])
  })

  it('treats an empty answer as an error instead of withdrawing everything', async () => {
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa')]
    await h.run()
    h.answer = []
    await h.run()
    expect(h.errors).toHaveLength(1)
    expect((await (await get('/v1/notices/packagist.json')).json()).notices).toHaveLength(1)
  })

  it('keeps the notices of a failing source and reports the failure', async () => {
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa')]
    await h.run()
    h.answer = new Error('upstream is down')
    await h.run()
    expect(h.errors).toEqual([h.answer])
    expect((await (await get('/v1/notices/packagist.json')).json()).notices).toHaveLength(1)
    const health = await (await get('/health')).json()
    expect(health.sources).toMatchObject([{ source: 'test-source', count: 1, lastError: 'upstream is down' }])
  })

  it('reports a new data problem once, not on every run', async () => {
    h.answer = [{ ...advisory('GHSA-aaaa-aaaa-aaaa'), packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '5.x', patched: '5.11.5' }] }, advisory('GHSA-bbbb-bbbb-bbbb')]
    await h.run()
    h.answer = [...h.answer, advisory('GHSA-cccc-cccc-cccc')]
    await h.run()
    expect(h.warnings).toEqual(['Notice data problem: unparsed_range'])
    expect((await (await get('/health')).json()).issues).toEqual([{ source: 'test-source', code: 'unparsed_range', count: 1 }])
  })

  it('does not ask a source again before its interval has passed', async () => {
    let calls = 0
    h.source.fetch = async () => {
      calls++
      return null
    }
    await h.run()
    h.source.minIntervalMinutes = 60
    await h.run()
    expect(calls).toBe(1)
  })

  it('reports unhealthy until every source has succeeded recently', async () => {
    expect((await get('/health')).status).toBe(503)
    h.clock = new Date(Date.now() - 10 * 60_000)
    await h.run()
    expect((await get('/health')).status).toBe(200)
  })

  it('serves an RSS feed with one item per notice', async () => {
    h.answer = [advisory('GHSA-aaaa-aaaa-aaaa')]
    await h.run()
    const response = await get('/v1/feed.xml')
    const xml = await response.text()
    expect(response.headers.get('content-type')).toContain('rss+xml')
    expect(xml).toContain('<guid isPermaLink="false">GHSA-aaaa-aaaa-aaaa</guid>')
    expect(xml).toContain('<title>Vulnerability in craftcms/cms (high), fixed in 5.11.5</title>')
    expect(xml).toContain('craftcms/cms (Packagist): affected &#62;= 5.0.0, &#60; 5.11.5, fixed in 5.11.5')
  })

  describe('stream', () => {
    it('replays everything after the last seen number, then pushes live changes and heartbeats', async () => {
      h.answer = [advisory('GHSA-aaaa-aaaa-aaaa'), advisory('GHSA-bbbb-bbbb-bbbb')]
      await h.run()
      const response = await get('/v1/stream', { 'last-event-id': '1' })
      expect(response.headers.get('content-type')).toBe('text/event-stream')
      const events = readEvents(response, 4)
      h.answer = [...h.answer, advisory('GHSA-cccc-cccc-cccc')]
      await h.run()
      const received = await events
      expect(received[0]).toMatchObject({ event: 'hello', data: { generation: h.db.generation(), seq: 2 } })
      expect(received.filter(event => event.event === 'notice').map(event => [event.id, event.data.id]))
        .toEqual([['2', 'GHSA-bbbb-bbbb-bbbb'], ['3', 'GHSA-cccc-cccc-cccc']])
      expect(received.some(event => event.event === 'heartbeat' && 'lastSuccessAt' in event.data)).toBe(true)
    })

    it('limits open streams per address', async () => {
      const open = await Promise.all(Array.from({ length: 5 }, () => get('/v1/stream', { 'x-forwarded-for': '203.0.113.7' })))
      expect((await get('/v1/stream', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(429)
      expect((await get('/v1/stream', { 'x-forwarded-for': '203.0.113.8' })).status).toBe(200)
      await open[0]!.body!.cancel()
      expect((await get('/v1/stream', { 'x-forwarded-for': '203.0.113.7' })).status).toBe(200)
    })
  })

  it('accepts no writes', async () => {
    const response = await h.app.fetch(new Request('http://bote.test/v1/notices', { method: 'POST', body: '{}' }))
    expect([404, 405]).toContain(response.status)
  })
})

describe('restart', () => {
  it('builds the notices again on the first run after a start', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'bote-')), 'bote.db')
    const before = openDb(path)
    before.applyNotices([])
    expect(before.needsRebuild()).toBe(false)
    before.close()

    const after = openDb(path)
    expect(after.needsRebuild()).toBe(true)
    after.close()
  })
})

describe('parse version', () => {
  it('fetches every source again after an adapter changed, without starting a new generation', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'bote-')), 'bote.db')
    const before = openDb(path)
    before.sourceSucceeded('packagist-advisories', '2026-11-25T10:00:00Z', { advisories: [], snapshot: false, cursor: '1790000000' }, new Map([['https://example.test/a.json', '"abc"']]))
    const generation = before.generation()
    before.close()

    const stale = new Database(path)
    stale.prepare(`UPDATE meta SET value = 'old' WHERE key = 'parse_version'`).run()
    stale.close()

    const after = openDb(path)
    expect(after.etags().size).toBe(0)
    expect(after.sourceStates()[0]!.cursor).toBeNull()
    expect(after.generation()).toBe(generation)
    after.close()
  })

  it('keeps cursors and ETags while the parse version is unchanged', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'bote-')), 'bote.db')
    const before = openDb(path)
    before.sourceSucceeded('packagist-advisories', '2026-11-25T10:00:00Z', { advisories: [], snapshot: false, cursor: '1790000000' }, new Map([['https://example.test/a.json', '"abc"']]))
    before.close()

    const after = openDb(path)
    expect(after.etags().size).toBe(1)
    expect(after.sourceStates()[0]!.cursor).toBe('1790000000')
    after.close()
  })
})
