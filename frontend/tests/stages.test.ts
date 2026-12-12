import { describe, it, expect } from 'vitest'
import { STAGES, STAGE_LABELS, STAGE_FILTER_OPTIONS, stageLabel, stageTone, activityEvent } from '@/lib/stages'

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
 * SYN-056 — the dashboard's activity feed reads the audit log: one row per
 * action, with who did it. Before, it showed each candidate's latest update
 * with no actor (SYN-013), and the wording guessed the action from the stage.
 */
describe('activityEvent', () => {
  const row = (over: Partial<Parameters<typeof activityEvent>[0]> = {}) =>
    ({ action: 'stage_changed', actorName: 'Priya Shah', candidateName: 'Dana Cho', jobTitle: 'Platform Engineer', toStage: 'shortlisted', ...over })

  it('happy path: the actor moved the candidate to the stage, named as every other screen names it', () => {
    expect(activityEvent(row())).toEqual({ who: 'Priya Shah', action: 'moved Dana Cho to Shortlisted in', type: 'move' })
    expect(activityEvent(row({ toStage: 'inprogress' })).action).toBe('moved Dana Cho to In Progress in')
  })

  it('positive variants: each recorded action has its own phrase and icon', () => {
    expect(activityEvent(row({ action: 'candidate_added', toStage: null }))).toEqual({ who: 'Priya Shah', action: 'added Dana Cho to', type: 'screen' })
    expect(activityEvent(row({ action: 'interview_scheduled', toStage: null }))).toEqual({ who: 'Priya Shah', action: 'scheduled an interview with Dana Cho for', type: 'interview' })
    expect(activityEvent(row({ action: 'feedback_submitted', toStage: null }))).toEqual({ who: 'Priya Shah', action: 'sent feedback on Dana Cho for', type: 'interview' })
    expect(activityEvent(row({ action: 'candidate_deleted', candidateName: null, toStage: null }))).toEqual({ who: 'Priya Shah', action: 'deleted a candidate from', type: 'neutral' })
    for (const stage of STAGES) {
      expect(activityEvent(row({ toStage: stage })).action, stage).toBe(`moved Dana Cho to ${STAGE_LABELS[stage]} in`)
    }
  })

  it('hired and rejected carry their own tone', () => {
    expect(activityEvent(row({ toStage: 'hired' })).type).toBe('offer')
    expect(activityEvent(row({ toStage: 'rejected' })).type).toBe('reject')
  })

  it('a row from before the log recorded actors names the candidate, as the feed did before', () => {
    expect(activityEvent(row({ actorName: null }))).toEqual({ who: 'Dana Cho', action: 'moved to Shortlisted in', type: 'move' })
    expect(activityEvent(row({ actorName: null, action: 'candidate_added', toStage: null }))).toEqual({ who: 'Dana Cho', action: 'is a new candidate for', type: 'screen' })
    expect(activityEvent(row({ actorName: null, action: 'interview_scheduled', toStage: null })).who).toBe('Someone')
    // A backfilled row of an old status that is not a stage reads as the old feed did.
    expect(activityEvent(row({ actorName: null, toStage: 'applied' }))).toEqual({ who: 'Dana Cho', action: 'was updated in', type: 'move' })
  })

  it('a deleted candidate is not named', () => {
    expect(activityEvent(row({ candidateName: null })).action).toBe('moved a deleted candidate to Shortlisted in')
    expect(activityEvent(row({ candidateName: null, actorName: null })).who).toBe('A deleted candidate')
  })

  it('without a job to name, the action does not end in "in", "to", "for" or "from" (SYN-092)', () => {
    expect(activityEvent(row({ jobTitle: null })).action).toBe('moved Dana Cho to Shortlisted')
    expect(activityEvent(row({ jobTitle: null, action: 'candidate_added' })).action).toBe('added Dana Cho')
    expect(activityEvent(row({ jobTitle: null, action: 'interview_scheduled' })).action).toBe('scheduled an interview with Dana Cho')
    expect(activityEvent(row({ jobTitle: null, action: 'candidate_deleted', candidateName: null })).action).toBe('deleted a candidate')
    expect(activityEvent(row({ jobTitle: null, actorName: null, action: 'candidate_added' })).action).toBe('is a new candidate')
  })

  it('empty and invalid input: an unknown action or stage is "updated", never a raw value', () => {
    for (const bad of [undefined, null, '', 'applied', 'NEW']) {
      expect(activityEvent(row({ toStage: bad as never })).action, String(bad)).toBe('updated Dana Cho in')
      expect(activityEvent(row({ action: bad as never })).action, String(bad)).toBe('updated Dana Cho in')
    }
  })
})
