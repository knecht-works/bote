import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatRanges, inRanges, parseRange } from '../src/range/parse.ts'
import type { Ecosystem, Range } from '../src/types.ts'

const golden: [Ecosystem, string, string | null, Range[], string[]][] = [
  ['Packagist', '>= 5.0.0, < 5.11.5', '5.11.5', [{ introduced: '5.0.0', fixed: '5.11.5' }], ['5.11.5']],
  ['Packagist', '>=6.7.0.0 <6.7.16.1', '6.7.16.1', [{ introduced: '6.7.0.0', fixed: '6.7.16.1' }], ['6.7.16.1']],
  ['Packagist', '>= 6.7.0.0, < 6.7.16.1', '>=6.7.16.1', [{ introduced: '6.7.0.0', fixed: '6.7.16.1' }], ['6.7.16.1']],
  ['Packagist', '<6.6.10.32', '6.6.10.32', [{ introduced: '0', fixed: '6.6.10.32' }], ['6.6.10.32']],
  ['Packagist', '<= 6.5.8.12', '6.5.8.13', [{ introduced: '0', lastAffected: '6.5.8.12' }], ['6.5.8.13']],
  ['Packagist', '>= 4.0.0-RC1, <= 4.17.14', '4.18.0', [{ introduced: '4.0.0-RC1', lastAffected: '4.17.14' }], ['4.18.0']],
  ['Packagist', '6.5.8.17', '6.5.8.18', [{ introduced: '6.5.8.17', lastAffected: '6.5.8.17' }], ['6.5.8.18']],
  ['Packagist', '<v13.40.0', '>=v13.40.0', [{ introduced: '0', fixed: '13.40.0' }], ['13.40.0']],
  ['Packagist', '>= 5.0.0-RC1, < 5.10', '5.10', [{ introduced: '5.0.0-RC1', fixed: '5.10' }], ['5.10']],
  ['Packagist', '<=4.9.5, 5.0.0-5.5.3', '4.9.6, 5.5.4',
    [{ introduced: '0', lastAffected: '4.9.5' }, { introduced: '5.0.0', lastAffected: '5.5.3' }], ['4.9.6', '5.5.4']],
  ['Packagist', '>=8.0.0, <8.75.0, >=7.0.0, <7.30.6, <6.20.42', '8.75.0, 7.30.6, 6.20.42',
    [{ introduced: '8.0.0', fixed: '8.75.0' }, { introduced: '7.0.0', fixed: '7.30.6' }, { introduced: '0', fixed: '6.20.42' }],
    ['6.20.42', '7.30.6', '8.75.0']],
  ['Packagist', '>= 4.7.1, < 4.9.8 || >= 5.0.0, < 5.6.4', '4.9.8, 5.6.4',
    [{ introduced: '4.7.1', fixed: '4.9.8' }, { introduced: '5.0.0', fixed: '5.6.4' }], ['4.9.8', '5.6.4']],
  ['Packagist', '>=2.0.0,<3.0.0|>=3.0.0,<3.31.1', '3.31.1', [{ introduced: '2.0.0', fixed: '3.0.0' }, { introduced: '3.0.0', fixed: '3.31.1' }], ['3.31.1']],
  ['Packagist', '>=11.3.0 <11.3.14 || 11.2.* || 9.*', '11.3.14',
    [{ introduced: '11.3.0', fixed: '11.3.14' }, { introduced: '11.2.0', fixed: '11.3.0' }, { introduced: '9.0.0', fixed: '10.0.0' }], ['11.3.14']],
  ['Packagist', '*', '1.0.0', [{ introduced: '0' }], ['1.0.0']],
  ['npm', '15.0.0-canary.0', '15.0.1', [{ introduced: '15.0.0-canary.0', lastAffected: '15.0.0-canary.0' }], ['15.0.1']],
  ['npm', '>=9.5.5 <=14.2.14', '14.2.15', [{ introduced: '9.5.5', lastAffected: '14.2.14' }], ['14.2.15']],
  ['npm', '>=6.2.0, <6.2.7', '>=6.2.7, <6.3.0', [{ introduced: '6.2.0', fixed: '6.2.7' }], ['6.2.7']],
  ['npm', '>= 16.0.0', null, [{ introduced: '16.0.0' }], []],
]

describe('parseRange', () => {
  it.each(golden)('%s %s', (ecosystem, affected, patched, ranges, patchedVersions) => {
    const result = parseRange(ecosystem, affected, patched)
    expect(result.ranges).toEqual(ranges)
    expect(result.patched).toEqual(patchedVersions)
    expect(result.confidence).toBe('parsed')
  })

  it('derives a lower bound per branch when only upper bounds are given', () => {
    const result = parseRange('npm', '<14.2.32, <15.4.7', '14.2.32, 15.4.7')
    expect(result.confidence).toBe('derived')
    expect(result.ranges).toEqual([{ introduced: '0', fixed: '14.2.32' }, { introduced: '15.0.0', fixed: '15.4.7' }])
  })

  it('never derives a lower bound next to an explicit interval, because that could hide affected versions', () => {
    expect(parseRange('npm', '>= 0, < 1.2.3 || >= 0, < 2.0.5', '1.2.3, 2.0.5')).toMatchObject({
      confidence: 'parsed',
      ranges: [{ introduced: '0', fixed: '1.2.3' }, { introduced: '0', fixed: '2.0.5' }],
    })
    expect(parseRange('npm', '= 1.5.0 || < 2.3.0', '2.3.0').ranges).toEqual([{ introduced: '1.5.0', lastAffected: '1.5.0' }, { introduced: '0', fixed: '2.3.0' }])
    expect(parseRange('npm', '>= 10.0.0 < 15.5.24 || < 16.3.3', '15.5.24, 16.3.3')).toMatchObject({ confidence: 'parsed', problems: ['patched_in_range'] })
  })

  it('merges bare upper bounds of the same branch into the highest one', () => {
    expect(parseRange('npm', '<13.5.0, <14.2.10, <14.2.32', '14.2.32').ranges)
      .toEqual([{ introduced: '0', fixed: '13.5.0' }, { introduced: '14.0.0', fixed: '14.2.32' }])
  })

  it('reads at least 96 percent of the distinct notations observed at real vendors, and never throws', () => {
    const observed = JSON.parse(readFileSync(new URL('./fixtures/ranges.json', import.meta.url), 'utf8')) as [Ecosystem, string | null, string | null][]
    const readable = observed.filter(([ecosystem, affected, patched]) => parseRange(ecosystem, affected, patched).confidence !== 'unparsed')
    expect(observed.length).toBeGreaterThan(500)
    expect(readable.length / observed.length).toBeGreaterThan(0.96)
  })

  it.each([
    ['npm', '10.x'],
    ['npm', '10.0.0 <= 12.0.10'],
    ['npm', '16.3.?'],
    ['npm', '> 3.21.5'],
    ['Packagist', ''],
    ['Packagist', '>= 5.0.0, < 4.0.0'],
  ] as [Ecosystem, string][])('keeps %s %s as unparsed instead of guessing', (ecosystem, affected) => {
    const result = parseRange(ecosystem, affected, '1.0.0')
    expect(result.confidence).toBe('unparsed')
    expect(result.ranges).toEqual([])
    expect(result.problems).toContain('unparsed_range')
  })

  it('reads ">" with an upper bound as ">=", covering the lower version too', () => {
    expect(parseRange('Packagist', '>2.0.0 <2.0.3', '2.0.3').ranges).toEqual([{ introduced: '2.0.0', fixed: '2.0.3' }])
    expect(parseRange('Packagist', '>8.7.3,<8.7.5', '8.7.5').ranges).toEqual([{ introduced: '8.7.3', fixed: '8.7.5' }])
  })

  it('drops an interval that holds no version and keeps the others', () => {
    expect(parseRange('Packagist', '<1.8.0 || >=2.0.0 <2.0.0-beta3', '1.8.0').ranges).toEqual([{ introduced: '0', fixed: '1.8.0' }])
  })

  it('reports a missing or unreadable fix version without dropping the range', () => {
    expect(parseRange('Packagist', '< 6.6.1.0', '').problems).toEqual(['missing_patched'])
    expect(parseRange('npm', '< 16.3.0', '16.3.?').problems).toEqual(['unparsed_patched'])
    expect(parseRange('npm', '<= 4.4.5', '> 4.4.5')).toMatchObject({ patched: [], problems: ['unparsed_patched'], confidence: 'parsed' })
  })

  it('flags a fix version that lies inside its own affected range', () => {
    expect(parseRange('Packagist', '<= 5.7.0', '5.7.0').problems).toEqual(['patched_in_range'])
  })
})

describe('inRanges', () => {
  const ranges: Range[] = [{ introduced: '0', lastAffected: '4.9.5' }, { introduced: '5.0.0', fixed: '5.5.4' }]

  it.each([['4.9.5', true], ['4.9.6', false], ['5.0.0', true], ['5.5.3', true], ['5.5.4', false], ['3.0.0', true]])(
    '%s is affected: %s', (version, affected) => {
      expect(inRanges('Packagist', version, ranges)).toBe(affected)
    })

  it('treats a four segment Composer version correctly', () => {
    expect(inRanges('Packagist', '6.7.16.0', [{ introduced: '6.7.0.0', fixed: '6.7.16.1' }])).toBe(true)
    expect(inRanges('Packagist', '6.7.16.1', [{ introduced: '6.7.0.0', fixed: '6.7.16.1' }])).toBe(false)
  })
})

describe('formatRanges', () => {
  it('renders ranges as readable constraints', () => {
    expect(formatRanges([{ introduced: '0', lastAffected: '4.9.5' }, { introduced: '5.0.0', fixed: '5.5.4' }, { introduced: '6.0.0', lastAffected: '6.0.0' }]))
      .toBe('<= 4.9.5 || >= 5.0.0, < 5.5.4 || = 6.0.0')
  })
})
