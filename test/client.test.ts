import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collect } from '../server/collect.ts'
import { openDb } from '../server/db.ts'
import type { Db } from '../server/db.ts'
import { createApp } from '../server/http.ts'
import type { App } from '../server/http.ts'
import { renderFiles } from '../server/publish.ts'
import type { Source, SourceAdvisory } from '../server/types.ts'
import { loadNotices, subscribe, watchNotices } from '../src/index.ts'
import type { Notice } from '../src/index.ts'

const run = promisify(execFile)

function advisory(id: string, severity = 'high'): SourceAdvisory {
  return {
    sourceId: id,
    kind: 'advisory',
    packages: [{ ecosystem: 'Packagist', name: 'craftcms/cms', affected: '>= 5.0.0, < 5.11.5', patched: '5.11.5' }],
    severity,
    ids: [id],
    cwes: ['CWE-89'],
    title: null,
    url: `https://example.test/${id}`,
    publishedAt: '2026-10-07T10:00:00Z',
    updatedAt: null,
    withdrawnAt: null,
  }
}

const project = (version: string, composerJson = '{}') => {
  const directory = mkdtempSync(join(tmpdir(), 'bote-project-'))
  writeFileSync(join(directory, 'composer.lock'), JSON.stringify({ 'packages': [{ name: 'craftcms/cms', version }], 'packages-dev': [] }))
  writeFileSync(join(directory, 'composer.json'), composerJson)
  return directory
}


describe('client against a running server', () => {
  let db: Db
  let app: App
  let server: Server
  let baseUrl: string
  let answer: SourceAdvisory[]
  let clock: number
  let requests: { url: string; status: number }[]

  const source: Source = {
    id: 'test-source',
    vendor: true,
    license: 'CC0-1.0',
    snapshot: true,
    minIntervalMinutes: 5,
    enabled: true,
    fetch: async () => ({ payload: answer }),
    parse: payload => payload as SourceAdvisory[],
  }
  const collectNow = () => {
    clock += 10 * 60_000
    return collect({ db, sources: [source], reporter: { error: (error) => { throw error }, warning: () => {} }, now: () => new Date(clock), onChange: changed => app.broadcast(changed) })
  }

  beforeEach(async () => {
    db = openDb(':memory:')
    app = createApp({ db, sources: [source], published: () => renderFiles(db, 'https://bote.test') })
    answer = [advisory('GHSA-aaaa-aaaa-aaaa')]
    clock = Date.parse('2026-11-25T10:00:00Z')
    requests = []
    server = createServer(async (request, response) => {
      const result = await app.fetch(new Request(`http://localhost${request.url}`, { headers: request.headers as Record<string, string> }))
      requests.push({ url: request.url!, status: result.status })
      response.writeHead(result.status, Object.fromEntries(result.headers))
      if (!result.body) return response.end()
      const reader = result.body.getReader()
      request.on('close', () => void reader.cancel())
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        response.write(value)
      }
      response.end()
    })
    await new Promise<void>(resolve => server.listen(0, resolve))
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`
    await collectNow()
  })
  afterEach(async () => {
    app.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    db.close()
  })

  it('loads the notices of the requested ecosystems', async () => {
    expect((await loadNotices({ baseUrl })).map(notice => notice.id)).toEqual(['GHSA-aaaa-aaaa-aaaa'])
    expect(await loadNotices({ baseUrl, ecosystems: ['npm'] })).toEqual([])
  })

  it('reuses its cache when nothing changed', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'bote-cache-'))
    const first = await loadNotices({ baseUrl, cacheDir, ecosystems: ['Packagist'] })
    const second = await loadNotices({ baseUrl, cacheDir, ecosystems: ['Packagist'] })
    expect(second).toEqual(first)
    expect(requests.map(request => request.status)).toEqual([200, 304])
  })

  it('fails instead of returning nothing when the server answers with an error', async () => {
    await expect(loadNotices({ baseUrl: `${baseUrl}/missing` })).rejects.toThrow('failed with 404')
  })

  it('asks the public server unless told otherwise', async () => {
    const asked: string[] = []
    const fetchStub = (async (url: string) => {
      asked.push(url)
      return Response.json({ notices: [] })
    }) as typeof fetch
    await loadNotices({ ecosystems: ['npm'], fetch: fetchStub })
    expect(asked).toEqual(['https://bote.knecht.works/v1/notices/npm.json'])
  })

  it('delivers missed and new notices to a subscriber', async () => {
    const received: Notice[] = []
    const errors: Error[] = []
    const subscription = subscribe({ baseUrl, since: 0, onNotice: notice => received.push(notice), onError: error => errors.push(error) })
    await expect.poll(() => received.map(notice => notice.id)).toEqual(['GHSA-aaaa-aaaa-aaaa'])
    answer = [...answer, advisory('GHSA-bbbb-bbbb-bbbb')]
    await collectNow()
    await expect.poll(() => received.map(notice => [notice.id, notice.seq])).toEqual([['GHSA-aaaa-aaaa-aaaa', 1], ['GHSA-bbbb-bbbb-bbbb', 2]])
    subscription.close()
    expect(errors).toEqual([])
  })

  it('reconnects after the connection drops and continues where it stopped', async () => {
    const received: Notice[] = []
    const errors: Error[] = []
    const subscription = subscribe({ baseUrl, since: 0, maxBackoffMs: 20, onNotice: notice => received.push(notice), onError: error => errors.push(error) })
    await expect.poll(() => received).toHaveLength(1)
    server.closeAllConnections()
    answer = [...answer, advisory('GHSA-bbbb-bbbb-bbbb')]
    await collectNow()
    await expect.poll(() => received.map(notice => notice.id)).toEqual(['GHSA-aaaa-aaaa-aaaa', 'GHSA-bbbb-bbbb-bbbb'])
    subscription.close()
    expect(errors.length).toBeGreaterThan(0)
  })

  it('loads everything again when the server was rebuilt', async () => {
    const received: Notice[] = []
    const errors: Error[] = []
    const subscription = subscribe({ baseUrl, since: 40, maxBackoffMs: 20, onNotice: notice => received.push(notice), onError: error => errors.push(error) })
    await expect.poll(() => received.map(notice => notice.id)).toEqual(['GHSA-aaaa-aaaa-aaaa'])
    subscription.close()
    expect(errors[0]!.message).toContain('rebuilt')
  })

  it('keeps the loaded notices current and replays what came after since', async () => {
    answer = [...answer, advisory('GHSA-bbbb-bbbb-bbbb')]
    await collectNow()
    const received: string[] = []
    const watch = watchNotices({ baseUrl, since: 1, onNotice: notice => received.push(notice.id) })
    expect((await watch.notices()).map(n => n.id).toSorted()).toEqual(['GHSA-aaaa-aaaa-aaaa', 'GHSA-bbbb-bbbb-bbbb'])
    await expect.poll(() => received).toEqual(['GHSA-bbbb-bbbb-bbbb'])
    answer = [advisory('GHSA-bbbb-bbbb-bbbb'), advisory('GHSA-cccc-cccc-cccc')]
    await collectNow()
    await expect.poll(async () => (await watch.notices()).map(n => n.id).toSorted()).toEqual(['GHSA-bbbb-bbbb-bbbb', 'GHSA-cccc-cccc-cccc'])
    watch.close()
  })

  const cli = (directory: string, ...args: string[]) =>
    run(process.execPath, ['src/cli.ts', 'check', directory, '--url', baseUrl, ...args]).then(
      ({ stdout }) => ({ code: 0, stdout }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, stdout: error.stdout + error.stderr }),
    )
  describe('bote check', () => {
    it('exits with 1 and names the fix when a project is affected', async () => {
      const { code, stdout } = await cli(project('5.9.0'))
      expect(code).toBe(1)
      expect(stdout).toContain('HIGH     craftcms/cms@5.9.0  SQL Injection in craftcms/cms (high), fixed in 5.11.5')
      expect(stdout).toContain('update to 5.11.5')
    })

    it('exits with 0 for a patched project, a lower severity than asked for, or an ignored id', async () => {
      expect((await cli(project('5.11.5'))).code).toBe(0)
      expect((await cli(project('5.9.0'), '--fail-on', 'critical')).code).toBe(0)
      const ignoring = project('5.9.0', JSON.stringify({ config: { audit: { ignore: ['GHSA-aaaa-aaaa-aaaa'] } } }))
      expect((await cli(ignoring)).code).toBe(0)
    })

    it('prints machine readable findings with --json', async () => {
      const { stdout } = await cli(project('5.9.0'), '--json')
      expect(JSON.parse(stdout).findings).toMatchObject([{ id: 'GHSA-aaaa-aaaa-aaaa', status: 'affected', fixedVersion: '5.11.5' }])
    })

    it('exits with 2 when there is nothing to check', async () => {
      const { code, stdout } = await cli(mkdtempSync(join(tmpdir(), 'bote-empty-')))
      expect(code).toBe(2)
      expect(stdout).toContain('No composer.lock, package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock')
    })

    it('checks a Bun project and ignores a stale package-lock.json beside bun.lock', async () => {
      answer = [{
        sourceId: 'GHSA-npm-1',
        kind: 'advisory',
        packages: [{ ecosystem: 'npm', name: 'zod', affected: '< 3.24.2', patched: '3.24.2' }],
        severity: 'high',
        ids: ['GHSA-npm-1'],
        cwes: [],
        title: 'Issue in zod',
        url: 'https://example.test/GHSA-npm-1',
        publishedAt: '2026-10-07T10:00:00Z',
        updatedAt: null,
        withdrawnAt: null,
      }]
      await collectNow()

      const affected = mkdtempSync(join(tmpdir(), 'bote-bun-affected-'))
      writeFileSync(join(affected, 'bun.lock'), JSON.stringify({
        lockfileVersion: 1,
        workspaces: { '': { name: 'app', dependencies: { zod: '^3.24.0' } } },
        packages: { zod: ['zod@3.24.1', '', {}, 'sha512-x'] },
      }))
      const bad = await cli(affected)
      expect(bad.code).toBe(1)
      expect(bad.stdout).toContain('HIGH     zod@3.24.1')

      const withStaleNpm = mkdtempSync(join(tmpdir(), 'bote-bun-stale-'))
      writeFileSync(join(withStaleNpm, 'bun.lock'), JSON.stringify({
        lockfileVersion: 1,
        workspaces: { '': { name: 'app', dependencies: { zod: '^3.24.0' } } },
        packages: { zod: ['zod@3.24.2', '', {}, 'sha512-x'] },
      }))
      writeFileSync(join(withStaleNpm, 'package-lock.json'), JSON.stringify({
        lockfileVersion: 3,
        packages: { '': {}, 'node_modules/zod': { version: '3.24.1' } },
      }))
      expect((await cli(withStaleNpm)).code).toBe(0)
    })

    it('exits with 2 and a migration hint when only binary bun.lockb exists', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'bote-bun-lockb-'))
      writeFileSync(join(directory, 'bun.lockb'), Buffer.from([0x00, 0x01, 0x02]))
      const { code, stdout } = await cli(directory)
      expect(code).toBe(2)
      expect(stdout).toContain('bun install --save-text-lockfile')
    })
  })
})
