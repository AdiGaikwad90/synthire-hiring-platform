import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CANDIDATE_SOURCES, sourceLabel } from '@/lib/sources'
import { sourceBreakdown, roundPassRates } from '@/lib/insights'

/**
 * SYN-041 — Analytics showed "Source tracking coming soon" and "No round data
 * yet" for every account. The upload now records a source; the two cards draw
 * `GET /api/analytics/sources` and `GET /api/analytics/rounds`.
 */
describe('CANDIDATE_SOURCES', () => {
  it('is the same list as the API and the database accept', () => {
    const backend = readFileSync(join(__dirname, '../../backend/src/types/api.ts'), 'utf8')
    const listed = backend.match(/CANDIDATE_SOURCES = \[([^\]]*)\]/)![1].match(/'([^']+)'/g)!.map((s) => s.slice(1, -1))
    expect([...CANDIDATE_SOURCES]).toEqual(listed)
  })

  it('every source has a label; no source and an unknown one are "Not recorded"', () => {
    for (const s of CANDIDATE_SOURCES) expect(sourceLabel(s), s).not.toMatch(/_|Not recorded/)
    expect(sourceLabel('job_board')).toBe('Job board')
    for (const bad of [null, undefined, '', 'facebook']) expect(sourceLabel(bad as never), String(bad)).toBe('Not recorded')
  })
})

describe('sourceBreakdown', () => {
  it('happy path: one bar per source against the largest, its share of all candidates, hires and average score in the note', () => {
    expect(sourceBreakdown([
      { source: 'linkedin', candidates: 3, hired: 0, avg_score: 70 },
      { source: 'referral', candidates: 1, hired: 1, avg_score: 80.5 },
    ])).toEqual([
      { status: 'linkedin', label: 'LinkedIn', note: 'avg score 70', count: 3, share: '75%', width: 100 },
      { status: 'referral', label: 'Referral', note: '1 hired · avg score 81', count: 1, share: '25%', width: (1 / 3) * 100 },
    ])
  })

  it('variants: no source is "Not recorded"; no score yet says nothing about a score; nothing to add is no note', () => {
    expect(sourceBreakdown([{ source: 'agency', candidates: 1, hired: 0, avg_score: null }])[0].note).toBeUndefined()
    expect(sourceBreakdown([{ source: null, candidates: 2, hired: 2, avg_score: null }])).toEqual([
      { status: '', label: 'Not recorded', note: '2 hired', count: 2, share: '100%', width: 100 },
    ])
  })

  it('empty and invalid input: nothing to draw', () => {
    for (const bad of [undefined, null, [], [{ source: 'x', candidates: 0, hired: 0, avg_score: null }], [{ source: 'x', candidates: 'a' }]]) {
      expect(sourceBreakdown(bad as never), JSON.stringify(bad)).toEqual([])
    }
  })
})

describe('roundPassRates', () => {
  it('happy path: per round, the share of feedback that recommends hiring, as the bar and the figure', () => {
    expect(roundPassRates([
      { round_id: 'r1', round: 'Phone screen', feedback: 3, recommended: 1 },
      { round_id: 'r2', round: 'Onsite', feedback: 2, recommended: 2 },
    ])).toEqual([
      { status: 'r1', label: 'Phone screen', note: '1 of 3 recommend hiring', count: 3, share: '33%', width: (1 / 3) * 100 },
      { status: 'r2', label: 'Onsite', note: '2 of 2 recommend hiring', count: 2, share: '100%', width: 100 },
    ])
  })

  it('boundary: a few among many is "<1%", not "0%" beside a bar', () => {
    expect(roundPassRates([{ round_id: 'r', round: 'R', feedback: 300, recommended: 1 }])[0].share).toBe('<1%')
  })

  it('boundary and variant: none recommended is 0%; an interview with no round is "No round set"', () => {
    expect(roundPassRates([{ round_id: null, round: null, feedback: 4, recommended: 0 }])).toEqual([
      { status: '', label: 'No round set', note: '0 of 4 recommend hiring', count: 4, share: '0%', width: 0 },
    ])
  })

  it('empty and invalid input: nothing to draw', () => {
    for (const bad of [undefined, null, [], [{ round_id: 'r', round: 'R', feedback: 0, recommended: 0 }], [{ round: 'R', feedback: 2, recommended: 3 }]]) {
      expect(roundPassRates(bad as never), JSON.stringify(bad)).toEqual([])
    }
  })
})

describe('the upload dialog and the Analytics page', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
  it('the upload dialog offers the sources and sends the one chosen', () => {
    const modal = read('components/(recruiter)/ResumeBatchModal.tsx')
    expect(modal).toMatch(/CANDIDATE_SOURCES/)
    expect(modal).toMatch(/source/)
  })

  it('the Analytics page draws both cards from the API, with no placeholder left', () => {
    const page = read('components/(recruiter)/Analytics.tsx')
    expect(page).not.toMatch(/coming soon|No round data yet/i)
    expect(page).toMatch(/useSources\(\)/)
    expect(page).toMatch(/useRoundPassRates\(\)/)
  })
})
