import { describe, expect, it } from 'vitest'
import truth from './fixtures/composer-constraints.json' with { type: 'json' }
import { satisfies } from '../src/constraint/index.ts'

describe('Composer constraints', () => {
  it('agrees with composer/semver for every constraint it can read', () => {
    const disagreements: string[] = []
    for (const [constraint, row] of Object.entries(truth.constraints)) {
      truth.versions.forEach((version, i) => {
        const actual = satisfies('Packagist', version, constraint)
        if (actual !== null && actual !== (row![i] === '1')) disagreements.push(`${version} ${actual ? 'in' : 'not in'} ${constraint}`)
      })
    }
    expect(disagreements).toEqual([])
  })

  it('reads every constraint except branch names', () => {
    const unread = Object.keys(truth.constraints).filter(constraint => satisfies('Packagist', '1.0.0', constraint) === null)
    expect(unread).toEqual(['1.0.x-dev', 'dev-main'])
  })
})

describe('npm ranges', () => {
  it('checks semver ranges and leaves specs without a range unanswered', () => {
    expect(satisfies('npm', '3.31.1', '^3.27.0')).toBe(true)
    expect(satisfies('npm', '4.0.0', '^3.27.0')).toBe(false)
    expect(satisfies('npm', 'v1.6.2', '>=1.0.0 <2')).toBe(true)
    expect(satisfies('npm', '1.0.0', 'npm:other@^1.0.0')).toBeNull()
    expect(satisfies('npm', '1.0.0', 'github:owner/repo')).toBeNull()
  })
})
