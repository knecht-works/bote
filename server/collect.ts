import type { Notice } from '../src/types.ts'
import type { Db } from './db.ts'
import { createHttp } from './http-client.ts'
import { buildNotices } from './pipeline.ts'
import type { Reporter } from './report.ts'
import type { Source } from './types.ts'

export type CollectorOptions = {
  db: Db
  sources: Source[]
  reporter: Reporter
  onChange(changed: Notice[]): void
  fetch?: typeof fetch
  now?: () => Date
}

const QUIET_ISSUES = new Set(['range_mismatch', 'unsupported_package'])

export function rebuild({ db, sources, reporter, onChange }: Pick<CollectorOptions, 'db' | 'sources' | 'reporter' | 'onChange'>): Notice[] {
  const byId = new Map(sources.map(source => [source.id, source]))
  const { notices, issues } = buildNotices(db.contributions(), byId)
  const changed = db.applyNotices(notices)
  const groups = new Map<string, string[]>()
  for (const issue of db.replaceIssues(issues)) {
    const unfixedElsewhere = issue.code === 'missing_patched' && !byId.get(issue.source)?.vendor
    if (QUIET_ISSUES.has(issue.code) || unfixedElsewhere) continue
    const key = `${issue.source}\n${issue.code}`
    groups.set(key, [...(groups.get(key) ?? []), `${issue.noticeId} ${issue.raw}`])
  }
  for (const [key, entries] of groups) {
    const [source, code] = key.split('\n') as [string, string]
    reporter.warning(`Notice data problem: ${code}`, { source, code }, { count: entries.length, entries: entries.slice(0, 50) })
  }
  if (changed.length > 0) onChange(changed)
  return changed
}

export async function collect(options: CollectorOptions): Promise<void> {
  const { db, sources, reporter } = options
  const now = options.now ?? (() => new Date())
  const states = new Map(db.sourceStates().map(state => [state.source, state]))

  for (const source of sources) {
    const state = states.get(source.id)
    const due = !state?.lastAttemptAt || now().getTime() - Date.parse(state.lastAttemptAt) >= source.minIntervalMinutes * 60_000 - 5000
    if (!source.enabled || !due) continue
    try {
      const http = createHttp(db.etags(), options.fetch ? { fetch: options.fetch } : {})
      const fetched = await source.fetch({ http, cursor: state?.cursor ?? null })
      if (fetched === null) {
        db.sourceSucceeded(source.id, now().toISOString(), null, http.newEtags)
        continue
      }
      const advisories = source.parse(fetched.payload)
      if (source.snapshot && advisories.length === 0 && (state?.count ?? 0) > 0) {
        throw new Error(`Source returned no entries where it had ${state!.count} before`)
      }
      db.sourceSucceeded(source.id, now().toISOString(), { advisories, snapshot: source.snapshot, cursor: fetched.cursor }, http.newEtags)
    }
    catch (error) {
      db.sourceFailed(source.id, now().toISOString(), error instanceof Error ? error.message : String(error))
      reporter.error(error, { source: source.id })
    }
  }

  // The flag survives a failed rebuild, so the next run tries again even when every source answers 304.
  if (db.needsRebuild()) rebuild(options)
}
