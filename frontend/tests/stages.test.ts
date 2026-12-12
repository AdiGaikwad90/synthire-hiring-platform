import { describe, it, expect } from 'vitest'
import { STAGES, STAGE_LABELS, STAGE_FILTER_OPTIONS, stageLabel, stageTone, stageEvent } from '@/lib/stages'

/**
 * SYN-006. The Candidates page had its own list of stages for the filter —
 * "Applied" (`applied`) and "Interviewing" (`interviewing`) — which the app
 * never stores, so both came back empty and five real stages could not be
 * picked. The card badge checked for `interviewing` too. Filter, badge and
 * stage pill now all read one list.
 */

// The stages the API accepts: CANDIDATE_STAGES in backend/src/types/api.ts.
const API_STAGES = ['new', 'shortlisted', 'scheduled', 'inprogress', 'feedback', 'hired', 'rejected']

describe('STAGES', () => {
  it('is exactly the list the API accepts, in pipeline order', () => {
    expect([...STAGES]).toEqual(API_STAGES)
  })

  it('has a label for every stage', () => {
    for (const stage of STAGES) expect(STAGE_LABELS[stage], stage).toMatch(/^[A-Z]/)
  })
})

describe('STAGE_FILTER_OPTIONS', () => {
  it('offers "All Stages" (no filter) first, then every real stage', () => {
    expect(STAGE_FILTER_OPTIONS[0]).toEqual({ value: '', label: 'All Stages' })
    expect(STAGE_FILTER_OPTIONS.slice(1).map((o) => o.value)).toEqual(API_STAGES)
  })

  it('offers nothing the API would refuse', () => {
    for (const { value } of STAGE_FILTER_OPTIONS) {
      expect(value === '' || API_STAGES.includes(value), `"${value}" is not a stage`).toBe(true)
    }
    const values = STAGE_FILTER_OPTIONS.map((o) => o.value)
    expect(values).not.toContain('applied')
    expect(values).not.toContain('interviewing')
  })

  it('labels each option the way the rest of the app names the stage', () => {
    expect(STAGE_FILTER_OPTIONS.find((o) => o.value === 'inprogress')?.label).toBe('In Progress')
    expect(STAGE_FILTER_OPTIONS.find((o) => o.value === 'new')?.label).toBe('New')
  })
})

describe('stageLabel', () => {
  it('names a real stage', () => {
    expect(stageLabel('inprogress')).toBe('In Progress')
    expect(stageLabel('shortlisted')).toBe('Shortlisted')
  })

  // A value the app does not know (older data) is shown as-is rather than hidden or crashing.
  it('falls back to the raw value, capitalised, for anything else', () => {
    expect(stageLabel('archived')).toBe('Archived')
    expect(stageLabel('')).toBe('')
    for (const v of [null, undefined]) expect(stageLabel(v)).toBe('')
  })
})

describe('stageTone', () => {
  it.each([
    ['new', 'neutral'], ['shortlisted', 'success'], ['scheduled', 'primary'], ['inprogress', 'primary'],
    ['feedback', 'primary'], ['hired', 'success'], ['rejected', 'danger'],
  ] as const)('%s → %s', (stage, tone) => {
    expect(stageTone(stage)).toBe(tone)
  })

  it('is neutral for a value it does not know, including the old made-up ones', () => {
    for (const v of ['interviewing', 'applied', '', null, undefined]) expect(stageTone(v), String(v)).toBe('neutral')
  })
})

/**
 * SYN-013 — the dashboard's activity feed said "<name> moved to <status>" for
 * every row, including candidates that were only ever in New ("moved to new").
 */
describe('stageEvent', () => {
  it('happy path: a candidate past New moved to that stage, named as every other screen names it', () => {
    expect(stageEvent('shortlisted')).toEqual({ action: 'moved to Shortlisted in', type: 'move' })
    expect(stageEvent('inprogress')).toEqual({ action: 'moved to In Progress in', type: 'move' })
  })

  it('positive variants: every stage past New reads "moved to <its label>"', () => {
    for (const stage of STAGES.filter((s) => s !== 'new')) {
      expect(stageEvent(stage).action, stage).toBe(`moved to ${STAGE_LABELS[stage]} in`)
    }
  })

  it('a candidate in New did not move anywhere: it is a new candidate', () => {
    expect(stageEvent('new')).toEqual({ action: 'is a new candidate for', type: 'screen' })
  })

  it('without a job to name, the action does not end in "in" or "for" (SYN-092)', () => {
    // The activity feed's job title is null when the candidate's job is not of the same company.
    expect(stageEvent('feedback', false).action).toBe('moved to Feedback')
    expect(stageEvent('new', false).action).toBe('is a new candidate')
    expect(stageEvent('applied', false).action).toBe('was updated')
    expect(stageEvent('feedback', true).action).toBe('moved to Feedback in')
  })

  it('hired and rejected carry their own tone', () => {
    expect(stageEvent('hired').type).toBe('offer')
    expect(stageEvent('rejected').type).toBe('reject')
  })

  it('empty and invalid input: an unknown or missing stage is "was updated", not a raw value', () => {
    for (const bad of [undefined, null, '', 'applied', 'NEW']) {
      expect(stageEvent(bad as never), String(bad)).toEqual({ action: 'was updated in', type: 'move' })
    }
  })
})
