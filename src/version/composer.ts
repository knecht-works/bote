const STABILITY_RANK: Record<string, number> = { dev: 0, alpha: 1, beta: 2, rc: 3, stable: 4, patch: 5 }
const STABILITY_ALIAS: Record<string, string> = { a: 'alpha', b: 'beta', p: 'patch', pl: 'patch' }

const VERSION = /^v?(\d{1,5})(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:[._-]?(stable|beta|b|rc|alpha|a|patch|pl|p)((?:[.-]?\d+)*))?$/i

export type ComposerVersion = { numbers: [number, number, number, number]; stability: number; stabilityNumbers: number[] }

export function parseComposerVersion(raw: string): ComposerVersion | null {
  const version = raw.trim().replace(/\+[0-9A-Za-z.-]+$/, '')
  const match = VERSION.exec(version)
  if (!match) return null
  const modifier = (match[5] ?? 'stable').toLowerCase()
  const stability = STABILITY_RANK[STABILITY_ALIAS[modifier] ?? modifier]
  if (stability === undefined) return null
  return {
    numbers: [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0), Number(match[4] ?? 0)],
    stability,
    stabilityNumbers: (match[6] ?? '').split(/[.-]/).filter(Boolean).map(Number),
  }
}

export function compareComposerVersions(a: ComposerVersion, b: ComposerVersion): number {
  for (let i = 0; i < 4; i++) {
    const diff = a.numbers[i]! - b.numbers[i]!
    if (diff !== 0) return Math.sign(diff)
  }
  if (a.stability !== b.stability) return Math.sign(a.stability - b.stability)
  const length = Math.max(a.stabilityNumbers.length, b.stabilityNumbers.length)
  for (let i = 0; i < length; i++) {
    const left = a.stabilityNumbers[i]
    const right = b.stabilityNumbers[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    if (left !== right) return Math.sign(left - right)
  }
  return 0
}
