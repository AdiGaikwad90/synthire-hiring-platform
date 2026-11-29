import { describe, it, expect } from 'vitest'
import { STRONG_SCORE, strongUnreviewedInsight, avgDaysToHire } from '@/lib/insights'

/**
 * SYN-011 — the dashboard's "AI Insights" card named three invented people and
 * an invented role for every account. The card now states one thing the data
 * supports: how many scored candidates are strong and still not reviewed.
 */
const c = (name: string, overall_score: number | null, processing_status = 'complete') => ({ name, overall_score, processing_status })

describe('strongUnreviewedInsight — happy path', () => {
  it('counts the strong candidates and names the highest three with their scores', () => {
    const got = strongUnreviewedInsight(7, [c('Marcus Lee', 92), c('Priya Raman', 88.4), c('Dana Cho', 86)])
    expect(got).toEqual({
      count: '7 candidates',
      rest: `scored ${STRONG_SCORE}% or more and are still waiting for review.`,
      detail: 'Highest: Marcus Lee (92%), Priya Raman (88%) and Dana Cho (86%).',
    })
  })
})

describe('strongUnreviewedInsight — positive variants', () => {
  it('uses the singular for one candidate', () => {
    expect(strongUnreviewedInsight(1, [c('Marcus Lee', 92)])).toEqual({
      count: '1 candidate',
      rest: `scored ${STRONG_SCORE}% or more and is still waiting for review.`,
      detail: 'Highest: Marcus Lee (92%).',
    })
  })

  it('joins two names with "and"', () => {
    expect(strongUnreviewedInsight(2, [c('A B', 90), c('C D', 85)])?.detail).toBe('Highest: A B (90%) and C D (85%).')
  })

  it('names at most three, even when given more', () => {
    const got = strongUnreviewedInsight(9, [c('A', 99), c('B', 98), c('C', 97), c('D', 96)])
    expect(got?.detail).toBe('Highest: A (99%), B (98%) and C (97%).')
  })
})

describe('strongUnreviewedInsight — boundaries', () => {
  it('prints a score as a whole number', () => {
    expect(strongUnreviewedInsight(1, [c('A', 80.5)])?.detail).toBe('Highest: A (81%).')
  })
})

describe('strongUnreviewedInsight — empty', () => {
  it('has nothing to say when no candidate qualifies', () => {
    expect(strongUnreviewedInsight(0, [])).toBeNull()
  })

  it('has nothing to say while the count is unknown', () => {
    expect(strongUnreviewedInsight(undefined, [])).toBeNull()
    expect(strongUnreviewedInsight(undefined, [c('A', 99)])).toBeNull()
  })

  it('gives the count without names when the rows have not arrived', () => {
    expect(strongUnreviewedInsight(4, [])).toEqual({
      count: '4 candidates',
      rest: `scored ${STRONG_SCORE}% or more and are still waiting for review.`,
      detail: '',
    })
  })
})

describe('strongUnreviewedInsight — invalid input', () => {
  it('leaves out a row with no score, and calls a candidate with no name "Unknown candidate"', () => {
    // An unscored row cannot be "highest". A scored one whose resume gave no
    // name is real and stays, under the name every other screen uses for it.
    const got = strongUnreviewedInsight(3, [c('Processing...', null, 'pending'), c('Unknown Candidate', 90), c('Dana Cho', 86)])
    expect(got?.detail).toBe('Highest: Unknown candidate (90%) and Dana Cho (86%).')
  })

  it('treats a count that is negative, fractional or not a number as nothing to say', () => {
    expect(strongUnreviewedInsight(-1, [])).toBeNull()
    expect(strongUnreviewedInsight(2.5, [])).toBeNull()
    expect(strongUnreviewedInsight(Number.NaN, [])).toBeNull()
  })
})

/**
 * SYN-012 — the dashboard printed "26 days" for every account. The API sends
 * avg_time_to_hire_days = 0 both when nobody was hired and when a hire took
 * less than a day, so the hired count has to tell them apart.
 */
describe('avgDaysToHire', () => {
  const summary = (total_hired: number, avg_time_to_hire_days: number) => ({ total_hired, avg_time_to_hire_days })

  it('happy path: rounds the average to whole days', () => {
    expect(avgDaysToHire(summary(4, 25.6))).toBe(26)
  })

  it('boundaries: a same-day hire is 0 days, not "unknown"', () => {
    expect(avgDaysToHire(summary(1, 0))).toBe(0)
    expect(avgDaysToHire(summary(2, 0.4))).toBe(0)
  })

  it('empty: nobody hired yet is unknown, whatever the average field holds', () => {
    expect(avgDaysToHire(summary(0, 0))).toBeNull()
    expect(avgDaysToHire(summary(0, 12))).toBeNull()
  })

  it('invalid input: no summary, or an average that is not a number, is unknown', () => {
    expect(avgDaysToHire(undefined)).toBeNull()
    expect(avgDaysToHire(null)).toBeNull()
    expect(avgDaysToHire(summary(3, Number.NaN))).toBeNull()
    expect(avgDaysToHire({ total_hired: 3, avg_time_to_hire_days: null as unknown as number })).toBeNull()
  })
})
