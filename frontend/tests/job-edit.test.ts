import { describe, it, expect } from 'vitest'
import { jobUpdatePayload } from '@/lib/job-edit'

/**
 * SYN-079 — the job edit form left an empty "Education requirement" or
 * "Min. years experience" out of the request, so a value once saved could
 * never be cleared. Every field is sent: an empty education requirement as
 * `null` (none stated), an empty minimum as 0 (no minimum).
 */
const form = { title: 'Data Engineer', education_requirement: 'masters', min_years_experience: '5', status: 'active' }

describe('jobUpdatePayload', () => {
  it('happy path: the values as typed, the minimum as a number', () => {
    expect(jobUpdatePayload(form)).toEqual({ title: 'Data Engineer', education_requirement: 'masters', min_years_experience: 5, status: 'active' })
  })
  it('empty: no education requirement is sent as null, so the saved one is cleared', () => {
    expect(jobUpdatePayload({ ...form, education_requirement: '' }).education_requirement).toBeNull()
  })
  it('empty: no minimum is sent as 0, so the saved one is cleared', () => {
    for (const v of ['', null, undefined]) expect(jobUpdatePayload({ ...form, min_years_experience: v }).min_years_experience, String(v)).toBe(0)
  })
  it('boundaries: 0 stays 0, a number stays a number', () => {
    expect(jobUpdatePayload({ ...form, min_years_experience: '0' }).min_years_experience).toBe(0)
    expect(jobUpdatePayload({ ...form, min_years_experience: 7 }).min_years_experience).toBe(7)
  })
  it('invalid: a minimum that is not a number is sent as typed, for the API to refuse', () => {
    expect(jobUpdatePayload({ ...form, min_years_experience: 'abc' }).min_years_experience).toBeNaN()
  })
})
