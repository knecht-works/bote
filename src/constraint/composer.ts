import { compareComposerVersions, parseComposerVersion } from '../version/composer.ts'
import type { ComposerVersion } from '../version/composer.ts'

type Test = (version: ComposerVersion) => boolean

const DEV = 0
const STABLE = 4
const at = (numbers: number[], stability = DEV): ComposerVersion => ({ numbers: [numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0], stability, stabilityNumbers: [] })
const cmp = (a: ComposerVersion, b: ComposerVersion) => compareComposerVersions(a, b)

// The given parts of a version, so that ~1.2 and ~1.2.0 can mean different ranges. Like Composer,
// a bound without a stability includes the prereleases of its own version ("-dev").
function parts(raw: string): { numbers: number[]; version: ComposerVersion; bound: ComposerVersion } | null {
  const version = parseComposerVersion(raw.replace(/-dev$/i, ''))
  if (!version) return null
  const numbers = raw.replace(/^v/i, '').split(/[^\d.]/)[0]!.split('.').filter(Boolean).map(Number)
  const explicit = version.stability !== STABLE || /stable/i.test(raw)
  return { numbers, version, bound: explicit ? version : { ...version, stability: DEV, stabilityNumbers: [] } }
}

function bump(numbers: number[], index: number): ComposerVersion {
  return at([...numbers.slice(0, index), numbers[index]! + 1])
}

const between = (lo: ComposerVersion, hi: ComposerVersion): Test => v => cmp(v, lo) >= 0 && cmp(v, hi) < 0

function term(raw: string): Test | null {
  if (raw === '*' || raw === 'x') return () => true

  const wildcard = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?\.[*x]$/i.exec(raw)
  if (wildcard) {
    const numbers = wildcard.slice(1).filter(part => part !== undefined).map(Number)
    return between(at(numbers), bump(numbers, numbers.length - 1))
  }

  const [, operator = '', rest = ''] = /^(\^|~|>=|<=|!=|==|<>|>|<|=)?(.*)$/.exec(raw)!
  const parsed = parts(rest)
  if (!parsed) return null
  const { numbers, version, bound } = parsed

  switch (operator) {
    case '^': {
      const first = numbers.findIndex(part => part !== 0)
      return between(bound, bump(numbers, first === -1 ? numbers.length - 1 : first))
    }
    case '~':
      return between(bound, bump(numbers, Math.max(numbers.length - 2, 0)))
    case '>=': return v => cmp(v, bound) >= 0
    case '>': return v => cmp(v, version) > 0
    case '<=': return v => cmp(v, version) <= 0
    case '<': return v => cmp(v, bound) < 0
    case '!=':
    case '<>': return v => cmp(v, version) !== 0
    default: return v => cmp(v, version) === 0
  }
}

function hyphen(group: string): Test | null {
  const range = /^(\S+)\s+-\s+(\S+)$/.exec(group)
  if (!range) return null
  const lo = parts(range[1]!)
  const hi = parts(range[2]!)
  if (!lo || !hi) return null
  // A partial upper bound covers the whole branch: 1.0 - 2.0 allows 2.0.5.
  if (hi.numbers.length < 3) return between(lo.bound, bump(hi.numbers, hi.numbers.length - 1))
  return v => cmp(v, lo.bound) >= 0 && cmp(v, hi.version) <= 0
}

function compile(constraint: string): Test | null {
  const cleaned = constraint
    .replace(/\s+as\s+\S+/gi, '')
    .replace(/@(?:dev|alpha|beta|rc|stable)\b/gi, '')
    .replace(/(>=|<=|!=|==|<>|>|<|=|\^|~)\s+/g, '$1')
    .trim()
  if (cleaned === '') return () => true

  const alternatives: Test[] = []
  for (const group of cleaned.split(/\s*\|\|?\s*/)) {
    const range = hyphen(group)
    if (range) {
      alternatives.push(range)
      continue
    }
    const tests = group.split(/\s*,\s*|\s+/).filter(Boolean).map(term)
    if (tests.length === 0 || tests.some(test => test === null)) return null
    alternatives.push(v => tests.every(test => test!(v)))
  }
  return v => alternatives.some(test => test(v))
}

// Null when the constraint names a branch or something else without a version range.
export function composerSatisfies(version: string, constraint: string): boolean | null {
  const parsed = parseComposerVersion(version)
  const test = compile(constraint)
  return parsed && test ? test(parsed) : null
}
