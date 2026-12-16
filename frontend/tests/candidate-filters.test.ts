import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NO_FILTERS, passesFilters, type CandidateFilterValues } from '@/lib/candidate-filters'
import type { ApiCandidateSummary } from '@/lib/api'

/**
 * SYN-112. Min years, Industry, "Must have led a team" and Education changed
 * nothing: the filter read only the score sliders. Min years and Education now
 * read the facts the list API derives from each resume; the other two had no
 * data behind them and are gone.
 */

const cand = (over: Partial<ApiCandidateSummary> = {}) => ({
  skills_score: 80, experience_score: 70, education_score: 60, achievements_score: 50,
  years_experience: 5, highest_degree: 'bachelors', ...over,
}) as ApiCandidateSummary
const f = (over: Partial<CandidateFilterValues>) => ({ ...NO_FILTERS, ...over })

describe('passesFilters — happy path', () => {
  it('keeps everyone with no filter set, data or not', () => {
    expect(passesFilters(cand(), NO_FILTERS)).toBe(true)
    expect(passesFilters(cand({ years_experience: null, highest_degree: null }), NO_FILTERS)).toBe(true)
  })

  it('narrows by years worked and by minimum degree', () => {
    expect(passesFilters(cand({ years_experience: 3 }), f({ minYears: 4 }))).toBe(false)
    expect(passesFilters(cand({ years_experience: 6.5 }), f({ minYears: 4 }))).toBe(true)
    expect(passesFilters(cand({ highest_degree: 'bachelors' }), f({ minDegree: 'masters' }))).toBe(false)
    expect(passesFilters(cand({ highest_degree: 'phd' }), f({ minDegree: 'masters' }))).toBe(true)
  })
})

describe('passesFilters — positive variants', () => {
  it('still narrows by each score', () => {
    expect(passesFilters(cand({ skills_score: 79 }), f({ minSkills: 80 }))).toBe(false)
    expect(passesFilters(cand({ experience_score: 69 }), f({ minExp: 70 }))).toBe(false)
    expect(passesFilters(cand({ education_score: 59 }), f({ minEdu: 60 }))).toBe(false)
    expect(passesFilters(cand({ achievements_score: 49 }), f({ minAch: 50 }))).toBe(false)
    expect(passesFilters(cand(), f({ minSkills: 80, minExp: 70, minEdu: 60, minAch: 50 }))).toBe(true)
  })
})

describe('passesFilters — boundaries', () => {
  it('keeps exactly the minimum, of years and of degree', () => {
    expect(passesFilters(cand({ years_experience: 4 }), f({ minYears: 4 }))).toBe(true)
    expect(passesFilters(cand({ highest_degree: 'masters' }), f({ minDegree: 'masters' }))).toBe(true)
    expect(passesFilters(cand({ highest_degree: 'high_school' }), f({ minDegree: 'high_school' }))).toBe(true)
  })
})

describe('passesFilters — no data', () => {
  it('leaves out a resume with no dates or no degree once that filter is set: no data is not a pass', () => {
    expect(passesFilters(cand({ years_experience: null }), f({ minYears: 1 }))).toBe(false)
    expect(passesFilters(cand({ highest_degree: null }), f({ minDegree: 'high_school' }))).toBe(false)
  })

  it('treats a missing score as 0, as before', () => {
    expect(passesFilters(cand({ skills_score: null }), f({ minSkills: 1 }))).toBe(false)
  })
})

describe('passesFilters — invalid input', () => {
  it('leaves out a degree it does not know once a minimum is set', () => {
    expect(passesFilters(cand({ highest_degree: 'diploma' as never }), f({ minDegree: 'high_school' }))).toBe(false)
  })
})

// Error contract: N/A — a pure predicate; it never throws.

describe('the filter panel (source)', () => {
  const page = readFileSync(join(__dirname, '..', 'components/(recruiter)/Candidates.tsx'), 'utf8')

  it('offers no filter that has no data behind it', () => {
    for (const gone of ['Industry', 'Must have led a team', 'leadership', 'industries']) {
      expect(page, `"${gone}" filtered nothing`).not.toContain(gone)
    }
  })

  it('filters the list with passesFilters', () => {
    expect(page).toMatch(/rawCandidates\.filter\(c => passesFilters\(c, filters\)\)/)
  })
})
