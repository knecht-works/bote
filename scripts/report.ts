import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from '../server/db.ts'
import { parseLockfile } from '../src/lockfile/index.ts'
import { match } from '../src/match/match.ts'

const db = openDb(join(process.env.BOTE_DATA_DIR ?? 'data', 'bote.sqlite'))
const notices = db.activeNotices()
const affected = notices.flatMap(notice => notice.affected)
const count = <T>(items: T[], key: (item: T) => string) =>
  Object.fromEntries([...Map.groupBy(items, key)].map(([name, group]) => [name, group.length]).toSorted())
const readable = affected.filter(entry => entry.rangeConfidence !== 'unparsed').length

console.log('Notices', notices.length, count(notices, notice => notice.kind))
console.log('Severity', count(notices, notice => notice.severity))
console.log('Sources', count(notices.flatMap(notice => notice.sources), source => source))
console.log('Affected packages', affected.length, count(affected, entry => entry.rangeConfidence))
console.log(`Readable ranges ${(readable / affected.length * 100).toFixed(2)} %`)
console.log('Without fix version', affected.filter(entry => entry.patched.length === 0).length)
console.table(db.issueCounts())

for (const directory of process.argv.slice(2)) {
  const packages = ['composer.lock', 'package-lock.json'].map(name => join(directory, name)).filter(path => existsSync(path))
    .flatMap(path => parseLockfile(path, readFileSync(path, 'utf8')))
  const result = match(packages, notices, { signals: 'all' })
  console.log(`\n${directory}: ${packages.length} packages, ${result.findings.length} findings, ${result.skipped.length} skipped, ${result.suppressedSignals} hidden signals`)
  for (const finding of result.findings) {
    console.log(`  ${finding.severity.padEnd(8)} ${finding.status.padEnd(8)} ${finding.package}@${finding.installedVersion} -> ${finding.fixedVersion ?? '?'}  ${finding.id}  ${finding.title.slice(0, 70)}`)
  }
}
db.close()
