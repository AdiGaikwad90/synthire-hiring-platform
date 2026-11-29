import { describe, it, expect } from 'vitest'
import { STRONG_SCORE, strongUnreviewedInsight, avgDaysToHire, aiBudgetMeter, ratingAveragePercent, stageBreakdown, latestTrendPoint, monthLabel } from '@/lib/insights'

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

/**
 * SYN-014 — the sidebar showed "3,412 / 5,000 left" and a 68% bar for every
 * account. The meter now shows today's real AI usage, or nothing.
 */
describe('aiBudgetMeter', () => {
  const usage = (used: number, over: Partial<{ limit: number; enforced: boolean; exhausted: boolean; limited_by: 'company' | 'service' | null }> = {}) =>
    ({ used, limit: 10000, enforced: true, exhausted: false, resets_at: '2026-11-30T00:00:00.000Z', ...over })

  it('happy path: the share of the daily limit used so far', () => {
    expect(aiBudgetMeter(usage(3200))).toEqual({ percent: 32, exhausted: false, limitedBy: null })
  })

  it('positive variants: rounds to a whole percent', () => {
    expect(aiBudgetMeter(usage(3249))?.percent).toBe(32)
    expect(aiBudgetMeter(usage(3250))?.percent).toBe(33)
  })

  it('boundaries: nothing used is 0%, the limit is 100%, and over the limit stays at 100%', () => {
    expect(aiBudgetMeter(usage(0))?.percent).toBe(0)
    expect(aiBudgetMeter(usage(10000, { exhausted: true }))).toMatchObject({ percent: 100, exhausted: true })
    expect(aiBudgetMeter(usage(12500, { exhausted: true }))?.percent).toBe(100)
  })

  it('boundaries: "exhausted" is the server\'s word — 99% can already be used up', () => {
    expect(aiBudgetMeter(usage(9900, { exhausted: true }))).toMatchObject({ percent: 99, exhausted: true })
  })

  // SYN-046: the meter is the company's own allowance, and two limits can stop a resume.
  it('says which limit stops a resume: the company\'s own allowance, or the one all companies share', () => {
    expect(aiBudgetMeter(usage(5000, { limit: 5000, exhausted: true, limited_by: 'company' }))).toEqual({ percent: 100, exhausted: true, limitedBy: 'company' })
    // The company has used 2% of its own, but the service as a whole is at its cap.
    expect(aiBudgetMeter(usage(100, { limit: 5000, exhausted: true, limited_by: 'service' }))).toEqual({ percent: 2, exhausted: true, limitedBy: 'service' })
  })

  it('names no limit while nothing is exhausted, or when the server sends a value it does not know', () => {
    expect(aiBudgetMeter(usage(100, { limited_by: 'company' }))?.limitedBy).toBeNull()
    expect(aiBudgetMeter(usage(100, { exhausted: true }))?.limitedBy).toBeNull()
    expect(aiBudgetMeter(usage(100, { exhausted: true, limited_by: 'galaxy' as never }))?.limitedBy).toBeNull()
  })

  it('empty: no meter while the usage is unknown', () => {
    expect(aiBudgetMeter(undefined)).toBeNull()
    expect(aiBudgetMeter(null)).toBeNull()
  })

  it('no meter when the limit is switched off — a bar against a limit that is not applied would mislead', () => {
    expect(aiBudgetMeter(usage(500, { enforced: false }))).toBeNull()
  })

  it('invalid input: a limit of zero or less, or numbers that are not numbers, give no meter', () => {
    expect(aiBudgetMeter(usage(10, { limit: 0 }))).toBeNull()
    expect(aiBudgetMeter(usage(10, { limit: -1 }))).toBeNull()
    expect(aiBudgetMeter(usage(Number.NaN))).toBeNull()
    expect(aiBudgetMeter(usage(10, { limit: Number.NaN }))).toBeNull()
  })

  it('invalid input: a negative count is shown as 0%', () => {
    expect(aiBudgetMeter(usage(-50))?.percent).toBe(0)
  })
})

// Error contract: N/A — a pure function that never throws; bad values are ignored (see "invalid input").
describe('ratingAveragePercent — the "avg score" of interview feedback (SYN-023)', () => {
  it('happy path: four ratings out of 5 become a percentage', () => {
    expect(ratingAveragePercent([4, 3, 5, 4])).toBe(80)
  })

  it('positive variants: a category that is not rated yet is left out, not counted as zero', () => {
    // The bug: one 4/5 and three unrated showed "20% avg score".
    expect(ratingAveragePercent([4, 0, 0, 0])).toBe(80)
    expect(ratingAveragePercent([4, null, undefined, 0])).toBe(80)
    expect(ratingAveragePercent([5, 3, 0, 0])).toBe(80)
  })

  it('boundaries: the lowest and the highest rating, and rounding', () => {
    expect(ratingAveragePercent([1, 1, 1, 1])).toBe(20)
    expect(ratingAveragePercent([5, 5, 5, 5])).toBe(100)
    expect(ratingAveragePercent([3, 4, 4])).toBe(73) // 73.33 rounds down
    expect(ratingAveragePercent([3, 3, 4])).toBe(67) // 66.67 rounds up — cutting the decimals would give 66
    expect(ratingAveragePercent([4, 5])).toBe(90)
  })

  it('invalid input: values that are not a rating from 1 to 5 are ignored', () => {
    for (const bad of [NaN, Infinity, -1, 6, '4', {}, true]) {
      expect(ratingAveragePercent([bad as number, 4]), String(bad)).toBe(80)
    }
  })

  it('empty: no rating at all is null — no figure, not 0%', () => {
    expect(ratingAveragePercent([])).toBeNull()
    expect(ratingAveragePercent([0, 0, 0, 0])).toBeNull()
    expect(ratingAveragePercent([null, undefined])).toBeNull()
    expect(ratingAveragePercent(null)).toBeNull()
  })
})

/**
 * SYN-075 — the "Hiring funnel" card said "Conversion at each stage", but the
 * API returns one count per stage sorted by size, so each percentage compared a
 * stage with the next-largest bucket, and Rejected counted as a step. The
 * counts are where candidates are *now*; nothing records which stages a
 * candidate passed through, so no conversion can be worked out. The card now
 * shows each stage in pipeline order with its share of all candidates.
 */
const row = (status: string, count: number) => ({ status, count })
const pick = (rows: ReturnType<typeof stageBreakdown>) => rows.map((r) => [r.label, r.count, r.share])

describe('stageBreakdown — happy path', () => {
  it('puts the stages in pipeline order, whatever order the API sent, with each share of all candidates', () => {
    // As the API sends them: largest first.
    const got = stageBreakdown([row('rejected', 10), row('new', 6), row('hired', 2), row('shortlisted', 2)])
    expect(pick(got)).toEqual([
      ['New', 6, '30%'],
      ['Shortlisted', 2, '10%'],
      ['Scheduled', 0, '0%'],
      ['In Progress', 0, '0%'],
      ['Feedback', 0, '0%'],
      ['Hired', 2, '10%'],
      ['Rejected', 10, '50%'],
    ])
  })

  it('sizes each bar against the largest stage', () => {
    const got = stageBreakdown([row('new', 5), row('rejected', 20), row('hired', 10)])
    expect(got.map((r) => [r.status, r.width])).toEqual([
      ['new', 25], ['shortlisted', 0], ['scheduled', 0], ['inprogress', 0], ['feedback', 0], ['hired', 50], ['rejected', 100],
    ])
  })
})

describe('stageBreakdown — positive variants', () => {
  it('a single stage holds everyone', () => {
    const got = stageBreakdown([row('new', 3)])
    expect(got[0]).toEqual({ status: 'new', label: 'New', count: 3, share: '100%', width: 100 })
    expect(got).toHaveLength(7)
  })

  it('keeps a stage this build does not know, after the known ones', () => {
    const got = stageBreakdown([row('archived', 1), row('new', 3)])
    expect(pick(got).at(-1)).toEqual(['Archived', 1, '25%'])
    expect(got).toHaveLength(8)
  })
})

describe('stageBreakdown — boundaries', () => {
  it('a stage with candidates is never shown as 0%', () => {
    const got = stageBreakdown([row('new', 999), row('hired', 1)])
    expect(got.find((r) => r.status === 'hired')?.share).toBe('<1%')
    expect(got.find((r) => r.status === 'new')?.share).toBe('100%')
  })
})

describe('stageBreakdown — invalid input', () => {
  it('counts that are not positive whole numbers count as none', () => {
    const got = stageBreakdown([row('new', 4), row('hired', NaN), row('rejected', -3), { status: 'feedback', count: '2' as unknown as number }, { status: null as unknown as string, count: 5 }])
    expect(pick(got).filter(([, n]) => n !== 0)).toEqual([['New', 4, '100%']])
    expect(got).toHaveLength(7)
  })
})

describe('stageBreakdown — empty', () => {
  it('nothing to show while loading, with no rows, or with no candidates at all', () => {
    expect(stageBreakdown(undefined)).toEqual([])
    expect(stageBreakdown(null)).toEqual([])
    expect(stageBreakdown([])).toEqual([])
    expect(stageBreakdown([row('new', 0)])).toEqual([])
  })
})

/**
 * SYN-075 — the figure beside the time-to-hire trend was the last point of a
 * list that came newest first, so it was the oldest month's; it had no label,
 * and a month averaging 0 days hid it.
 */
const p = (month: string, avg_days: number) => ({ month, avg_days, count: 1 })

describe('latestTrendPoint — happy path', () => {
  it('is the newest month, named', () => {
    expect(latestTrendPoint([p('2026-09', 21), p('2026-10', 18.5), p('2026-11', 12)])).toEqual({ days: 12, month: 'Nov 2026' })
  })
})

describe('latestTrendPoint — positive variants', () => {
  it('finds the newest month whatever the order of the list', () => {
    expect(latestTrendPoint([p('2026-11', 12), p('2025-12', 30), p('2026-02', 18)])).toEqual({ days: 12, month: 'Nov 2026' })
  })

  it('one month of hires is that month', () => {
    expect(latestTrendPoint([p('2026-01', 7.5)])).toEqual({ days: 7.5, month: 'Jan 2026' })
  })
})

describe('latestTrendPoint — boundaries', () => {
  it('a month that averages 0 days is shown, not hidden', () => {
    expect(latestTrendPoint([p('2026-10', 9), p('2026-11', 0)])).toEqual({ days: 0, month: 'Nov 2026' })
  })
})

describe('latestTrendPoint — invalid input and empty', () => {
  it('skips a point with no usable month or average', () => {
    expect(latestTrendPoint([{ month: null as unknown as string, avg_days: 3 }, p('soon', 1), p('2026-10', 9), p('2026-11', NaN)])).toEqual({ days: 9, month: 'Oct 2026' })
  })

  it('is null while loading and when nobody has been hired', () => {
    expect(latestTrendPoint(undefined)).toBeNull()
    expect(latestTrendPoint(null)).toBeNull()
    expect(latestTrendPoint([])).toBeNull()
  })
})

describe('monthLabel', () => {
  it('names a month of the API (YYYY-MM)', () => {
    expect(monthLabel('2026-01')).toBe('Jan 2026')
    expect(monthLabel('2025-12')).toBe('Dec 2025')
  })

  it('returns anything else as it came, and nothing for nothing', () => {
    expect(monthLabel('2026-13')).toBe('2026-13')
    expect(monthLabel('soon')).toBe('soon')
    expect(monthLabel(null as unknown as string)).toBe('')
  })
})

