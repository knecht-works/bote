import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import * as Sentry from '@sentry/node'
import { Cron } from 'croner'
import type { Notice } from '../src/types.ts'
import { serve } from 'h3'
import { collect } from './collect.ts'
import { openDb } from './db.ts'
import { createApp } from './http.ts'
import { renderFiles, writeFiles } from './publish.ts'
import { initReporting } from './report.ts'
import { createSources } from './sources.ts'

const dataDir = process.env.BOTE_DATA_DIR ?? 'data'
const publicUrl = process.env.BOTE_PUBLIC_URL ?? 'http://localhost:3000'
const publicDir = join(dataDir, 'public')

mkdirSync(dataDir, { recursive: true })
const reporter = initReporting(process.env.SENTRY_DSN)
const db = openDb(join(dataDir, 'bote.sqlite'))
const sources = createSources(process.env)

let published = renderFiles(db, publicUrl)
const app = createApp({ db, sources, published: () => published, maxStreamsPerIp: Number(process.env.BOTE_MAX_STREAMS_PER_IP) || undefined })

const onChange = (changed: Notice[]) => {
  published = renderFiles(db, publicUrl)
  writeFiles(publicDir, published)
  app.broadcast(changed)
  console.log(`${changed.length} notices changed, seq ${published.seq}`)
}

writeFiles(publicDir, published)

const run = () => Sentry.withMonitor(
  'bote-collector',
  () => collect({ db, sources, reporter, onChange }),
  { schedule: { type: 'crontab', value: '* * * * *' }, checkinMargin: 5, maxRuntime: 30 },
)
const job = new Cron('* * * * *', { protect: true, catch: error => reporter.error(error, { source: 'collector' }) }, run)
void job.trigger()

serve(app.h3, { port: Number(process.env.PORT ?? 3000) })
