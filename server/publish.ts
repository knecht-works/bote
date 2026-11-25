import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Ecosystem, Notice } from '../src/types.ts'
import type { Db } from './db.ts'
import { renderFeed } from './rss.ts'

export type Published = { files: Record<string, string>; seq: number }

const ecosystemFiles: Record<Ecosystem, string> = { Packagist: 'v1/notices/packagist.json', npm: 'v1/notices/npm.json' }

export function renderFiles(db: Db, publicUrl: string): Published {
  const notices = db.activeNotices()
  const seq = db.seq()
  const bestand = (ecosystem: Ecosystem, list: Notice[]) => JSON.stringify({
    generation: db.generation(),
    seq,
    ecosystem,
    notices: list.filter(notice => notice.affected.some(affected => affected.ecosystem === ecosystem)),
  })
  return {
    seq,
    files: {
      [ecosystemFiles.Packagist]: bestand('Packagist', notices),
      [ecosystemFiles.npm]: bestand('npm', notices),
      'v1/feed.xml': renderFeed(notices, publicUrl),
    },
  }
}

export function writeFiles(directory: string, { files }: Published): void {
  for (const [path, content] of Object.entries(files)) {
    const target = join(directory, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(`${target}.tmp`, content)
    renameSync(`${target}.tmp`, target)
  }
}
