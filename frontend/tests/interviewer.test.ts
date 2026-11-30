import { describe, it, expect } from 'vitest'
import { interviewerLabel } from '@/lib/interviewer'

/**
 * SYN-082 — the interview page said "Interviewer: <the viewer's name>". A
 * recruiter who opened an interview saw their own name as the interviewer.
 * The label now comes from the interview: who it is assigned to.
 */
const interview = (over: Record<string, unknown> = {}) => ({ interviewer_id: 'u-1', interviewer_name: 'Priya Raman', interviewer_email: null, ...over })

describe('interviewerLabel — happy path', () => {
  it('names the team member the interview is assigned to, whoever is looking', () => {
    expect(interviewerLabel(interview(), 'recruiter-9')).toBe('Priya Raman')
  })
})

describe('interviewerLabel — positive variants', () => {
  it('says so when the viewer is the interviewer', () => {
    expect(interviewerLabel(interview(), 'u-1')).toBe('Priya Raman (you)')
  })

  it('someone invited to run it, with no account yet, is shown by address', () => {
    expect(interviewerLabel(interview({ interviewer_id: null, interviewer_name: null, interviewer_email: 'panel@example.com' }), 'recruiter-9'))
      .toBe('panel@example.com (invited)')
  })

  it('a name with spaces around it is tidied', () => {
    expect(interviewerLabel(interview({ interviewer_name: '  Priya Raman ' }), 'x')).toBe('Priya Raman')
  })
})

describe('interviewerLabel — empty', () => {
  it('an interview nobody is assigned to says so — never the viewer\'s name', () => {
    const nobody = interview({ interviewer_id: null, interviewer_name: null, interviewer_email: null })
    expect(interviewerLabel(nobody, 'recruiter-9')).toBe('Not assigned')
    expect(interviewerLabel(nobody, null)).toBe('Not assigned')
  })

  it('no interview yet (still loading) is the empty mark', () => {
    expect(interviewerLabel(null, 'u-1')).toBe('—')
    expect(interviewerLabel(undefined, 'u-1')).toBe('—')
  })
})

describe('interviewerLabel — boundaries and invalid input', () => {
  it('an assigned interviewer whose name did not come is "You" for themselves; for others the page says it has no name', () => {
    const noName = interview({ interviewer_name: null })
    expect(interviewerLabel(noName, 'u-1')).toBe('You')
    expect(interviewerLabel(noName, 'recruiter-9')).toBe('Name not available')
    expect(interviewerLabel(interview({ interviewer_name: '   ' }), 'recruiter-9')).toBe('Name not available')
  })

  it('a name wins over an address when both are there', () => {
    expect(interviewerLabel(interview({ interviewer_email: 'old@example.com' }), 'x')).toBe('Priya Raman')
  })

  it('values that are not text are ignored', () => {
    expect(interviewerLabel(interview({ interviewer_id: null, interviewer_name: 42, interviewer_email: {} }), 'x')).toBe('Not assigned')
  })

  it('no viewer id never matches an interview with no interviewer id', () => {
    expect(interviewerLabel(interview({ interviewer_id: null, interviewer_name: null, interviewer_email: 'p@example.com' }), undefined)).toBe('p@example.com (invited)')
  })
})

// Error contract: N/A — a pure function that never throws.
