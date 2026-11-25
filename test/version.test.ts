import { describe, expect, it } from 'vitest'
import truth from './fixtures/composer-versions.json' with { type: 'json' }
import { compareVersions, isComparableVersion } from '../src/version/index.ts'

describe('Composer versions', () => {
  it('agrees with composer/semver on which versions are comparable', () => {
    const disagreements = Object.entries(truth.comparable)
      .filter(([version, comparable]) => isComparableVersion('Packagist', version) !== comparable)
      .map(([version]) => version)
    expect(disagreements).toEqual([])
  })

  it('agrees with composer/semver on every pairwise comparison', () => {
    const symbols = { '-1': '<', '0': '=', '1': '>' } as const
    const disagreements: string[] = []
    truth.versions.forEach((a, i) => {
      truth.versions.forEach((b, j) => {
        const actual = symbols[String(compareVersions('Packagist', a, b)) as keyof typeof symbols]
        if (actual !== truth.matrix[i]![j]) disagreements.push(`${a} ${actual} ${b}, expected ${truth.matrix[i]![j]}`)
      })
    })
    expect(disagreements).toEqual([])
  })
})

describe('npm versions', () => {
  it('orders prereleases before their release', () => {
    expect(compareVersions('npm', '15.0.0-canary.0', '15.0.0')).toBe(-1)
    expect(compareVersions('npm', 'v4.4.5', '4.4.5')).toBe(0)
  })

  it('reads calendar versions with leading zeros as they appear in advisories', () => {
    expect(compareVersions('npm', '2026.04.1', '2026.4.1')).toBe(0)
    expect(compareVersions('npm', '2026.04.1', '2026.5.0')).toBe(-1)
  })

  it('rejects versions that are not semver', () => {
    expect(isComparableVersion('npm', '10.x')).toBe(false)
    expect(() => compareVersions('npm', '10.x', '1.0.0')).toThrow()
  })
})
