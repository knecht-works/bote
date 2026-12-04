import { createHash, randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import type { Notice } from '../src/types.ts'
import type { BuiltNotice, Contribution, Issue } from './pipeline.ts'
import type { SourceAdvisory } from './types.ts'

export type SourceState = {
  source: string
  cursor: string | null
  count: number
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
}

export type Db = ReturnType<typeof openDb>

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS contributions (source TEXT NOT NULL, source_id TEXT NOT NULL, json TEXT NOT NULL, first_seen_at TEXT NOT NULL, PRIMARY KEY (source, source_id));
  CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, json TEXT NOT NULL, hash TEXT NOT NULL, seq INTEGER NOT NULL, withdrawn INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS notices_seq ON notices (seq);
  CREATE TABLE IF NOT EXISTS source_state (source TEXT PRIMARY KEY, cursor TEXT, count INTEGER NOT NULL DEFAULT 0, last_attempt_at TEXT, last_success_at TEXT, last_error TEXT);
  CREATE TABLE IF NOT EXISTS http_cache (url TEXT PRIMARY KEY, etag TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS issues (source TEXT NOT NULL, notice_id TEXT NOT NULL, code TEXT NOT NULL, raw TEXT NOT NULL, PRIMARY KEY (source, notice_id, code, raw));
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

// Bump when an adapter maps its source differently: the next run fetches and parses every source again.
export const PARSE_VERSION = '2'

const toNotices = (rows: unknown[]) => (rows as { json: string }[]).map(row => JSON.parse(row.json) as Notice)
const issueKey = (issue: Issue) => JSON.stringify([issue.source, issue.noticeId, issue.code, issue.raw])

export function openDb(path: string) {
  const sqlite = new Database(path)
  sqlite.pragma('journal_mode = WAL')
  sqlite.exec(SCHEMA)
  sqlite.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('generation', ?), ('seq', '0')`).run(randomUUID())
  // A deploy can change how notices are built, so the first run after a start builds them again.
  sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('needs_rebuild', '1') ON CONFLICT (key) DO UPDATE SET value = '1'`).run()

  const meta = (key: string) => (sqlite.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string }).value

  const parsedWith = sqlite.prepare(`SELECT value FROM meta WHERE key = 'parse_version'`).get() as { value: string } | undefined
  if (parsedWith?.value !== PARSE_VERSION) {
    sqlite.transaction(() => {
      sqlite.exec('DELETE FROM http_cache; UPDATE source_state SET cursor = NULL;')
      sqlite.prepare(`INSERT INTO meta (key, value) VALUES ('parse_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).run(PARSE_VERSION)
    })()
  }

  return {
    close: () => sqlite.close(),
    generation: () => meta('generation'),
    seq: () => Number(meta('seq')),
    needsRebuild: () => meta('needs_rebuild') === '1',

    etags(): Map<string, string> {
      return new Map((sqlite.prepare('SELECT url, etag FROM http_cache').all() as { url: string; etag: string }[]).map(row => [row.url, row.etag]))
    },

    sourceStates(): SourceState[] {
      return sqlite.prepare(`SELECT source, cursor, count, last_attempt_at AS lastAttemptAt, last_success_at AS lastSuccessAt, last_error AS lastError
        FROM source_state ORDER BY source`).all() as SourceState[]
    },

    sourceFailed(source: string, at: string, error: string) {
      sqlite.prepare(`INSERT INTO source_state (source, last_attempt_at, last_error) VALUES (?, ?, ?)
        ON CONFLICT (source) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, last_error = excluded.last_error`).run(source, at, error)
    },

    // Advisories, cursor and ETags are stored together so that a failed run is fetched again in full.
    sourceSucceeded: sqlite.transaction((source: string, at: string, result: { advisories: SourceAdvisory[]; snapshot: boolean; cursor?: string | undefined } | null, etags: Map<string, string>) => {
      if (result !== null) {
        sqlite.prepare(`UPDATE meta SET value = '1' WHERE key = 'needs_rebuild'`).run()
        const upsert = sqlite.prepare(`INSERT INTO contributions (source, source_id, json, first_seen_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (source, source_id) DO UPDATE SET json = excluded.json`)
        for (const advisory of result.advisories) upsert.run(source, advisory.sourceId, JSON.stringify(advisory), at)
        if (result.snapshot) {
          const keep = new Set(result.advisories.map(advisory => advisory.sourceId))
          const remove = sqlite.prepare('DELETE FROM contributions WHERE source = ? AND source_id = ?')
          for (const { source_id } of sqlite.prepare('SELECT source_id FROM contributions WHERE source = ?').all(source) as { source_id: string }[]) {
            if (!keep.has(source_id)) remove.run(source, source_id)
          }
        }
      }
      sqlite.prepare(`INSERT INTO source_state (source, cursor, count, last_attempt_at, last_success_at, last_error)
        VALUES (@source, @cursor, (SELECT COUNT(*) FROM contributions WHERE source = @source), @at, @at, NULL)
        ON CONFLICT (source) DO UPDATE SET cursor = COALESCE(excluded.cursor, cursor), count = excluded.count,
          last_attempt_at = excluded.last_attempt_at, last_success_at = excluded.last_success_at, last_error = NULL`)
        .run({ source, cursor: result?.cursor ?? null, at })
      const saveEtag = sqlite.prepare('INSERT INTO http_cache (url, etag) VALUES (?, ?) ON CONFLICT (url) DO UPDATE SET etag = excluded.etag')
      for (const [url, etag] of etags) saveEtag.run(url, etag)
    }),

    contributions(): Contribution[] {
      return (sqlite.prepare('SELECT source, json, first_seen_at FROM contributions ORDER BY source, source_id').all() as { source: string; json: string; first_seen_at: string }[])
        .map(row => ({ source: row.source, firstSeenAt: row.first_seen_at, advisory: JSON.parse(row.json) as SourceAdvisory }))
    },

    applyNotices: sqlite.transaction((built: BuiltNotice[]): Notice[] => {
      const existing = new Map((sqlite.prepare('SELECT id, hash, withdrawn, json FROM notices').all() as { id: string; hash: string; withdrawn: number; json: string }[])
        .map(row => [row.id, row]))
      const save = sqlite.prepare(`INSERT INTO notices (id, json, hash, seq, withdrawn) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET json = excluded.json, hash = excluded.hash, seq = excluded.seq, withdrawn = excluded.withdrawn`)
      let seq = Number(meta('seq'))
      const changed: Notice[] = []
      const store = (notice: BuiltNotice) => {
        const hash = createHash('sha256').update(JSON.stringify(notice)).digest('hex')
        if (existing.get(notice.id)?.hash === hash) return
        const stored: Notice = { ...notice, seq: ++seq }
        save.run(stored.id, JSON.stringify(stored), hash, stored.seq, stored.withdrawn ? 1 : 0)
        changed.push(stored)
      }

      const ids = new Set(built.map(notice => notice.id))
      built.forEach(store)
      for (const row of existing.values()) {
        if (ids.has(row.id) || row.withdrawn === 1) continue
        const { seq: _seq, ...gone } = JSON.parse(row.json) as Notice
        store({ ...gone, withdrawn: true })
      }
      sqlite.prepare(`UPDATE meta SET value = ? WHERE key = 'seq'`).run(String(seq))
      sqlite.prepare(`UPDATE meta SET value = '0' WHERE key = 'needs_rebuild'`).run()
      return changed
    }),

    replaceIssues: sqlite.transaction((issues: Issue[]): Issue[] => {
      const before = new Set((sqlite.prepare('SELECT source, notice_id AS noticeId, code, raw FROM issues').all() as Issue[]).map(issueKey))
      sqlite.prepare('DELETE FROM issues').run()
      const insert = sqlite.prepare('INSERT OR IGNORE INTO issues (source, notice_id, code, raw) VALUES (?, ?, ?, ?)')
      for (const issue of issues) insert.run(issue.source, issue.noticeId, issue.code, issue.raw)
      return issues.filter(issue => !before.has(issueKey(issue)))
    }),

    issueCounts(): { source: string; code: string; count: number }[] {
      return sqlite.prepare('SELECT source, code, COUNT(*) AS count FROM issues GROUP BY source, code ORDER BY source, code').all() as { source: string; code: string; count: number }[]
    },

    noticesSince(seq: number): Notice[] {
      return toNotices(sqlite.prepare('SELECT json FROM notices WHERE seq > ? ORDER BY seq').all(seq))
    },

    activeNotices(): Notice[] {
      return toNotices(sqlite.prepare('SELECT json FROM notices WHERE withdrawn = 0 ORDER BY id').all())
    },
  }
}
