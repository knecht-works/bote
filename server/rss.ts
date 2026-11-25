import type { Notice } from '../src/types.ts'

const escape = (text: string) => text.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)

export function renderFeed(notices: Notice[], publicUrl: string): string {
  const items = notices
    .filter(notice => !notice.withdrawn && (notice.kind === 'advisory' || notice.severity === 'critical' || notice.severity === 'high'))
    .toSorted((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id))
    .slice(0, 100)
    .map((notice) => {
      const packages = notice.affected
        .map(affected => `${affected.name} (${affected.ecosystem}): affected ${affected.affectedText || 'unknown'}, fixed in ${affected.patched.join(', ') || 'unknown'}`)
        .join('; ')
      return [
        '<item>',
        `<title>${escape(notice.title)}</title>`,
        `<link>${escape(notice.url)}</link>`,
        `<guid isPermaLink="false">${escape(notice.id)}</guid>`,
        `<pubDate>${new Date(notice.publishedAt).toUTCString()}</pubDate>`,
        `<category>${notice.severity}</category>`,
        `<description>${escape(`${packages}. Severity: ${notice.severity}.`)}</description>`,
        '</item>',
      ].join('')
    })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0"><channel>',
    '<title>Bote security notices</title>',
    `<link>${escape(publicUrl)}</link>`,
    '<description>Security notices for PHP and Node web stacks. Provided without warranty.</description>',
    ...items,
    '</channel></rss>',
  ].join('\n')
}
