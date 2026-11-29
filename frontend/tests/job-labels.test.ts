import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, EDUCATION_REQUIREMENTS, JOB_STATUSES,
  employmentTypeLabel, experienceLevelLabel, educationLabel, jobStatusLabel, interviewStatusLabel,
  normalizeEmploymentType, normalizeExperienceLevel, normalizeEducation,
} from '@/lib/job-labels'

/**
 * SYN-025 — stored values reached the screen as they are stored: "full_time ·
 * senior" in the JD preview, "bachelors" and "full time" on the job page,
 * "scheduled" on an interview. Each screen had its own way of tidying them, and
 * the job edit form had its own lists — with "Internship", "Entry" and
 * "Principal", which the API refuses, and without "Junior", so a junior job
 * opened with no level selected.
 */
const values = (options: readonly { value: string }[]) => options.map((o) => o.value)

describe('the option lists are the API\'s', () => {
  // The lists mirror the enums of createJobSchema / updateJobSchema. Read from
  // the backend source so that a value added there fails here, not in a 422.
  const api = readFileSync(fileURLToPath(new URL('../../backend/src/types/api.ts', import.meta.url)), 'utf8')
  const apiEnum = (field: string) => {
    const match = new RegExp(`${field}: z\\.enum\\(\\[([^\\]]+)\\]\\)`).exec(api)
    expect(match, `${field} enum not found in backend/src/types/api.ts`).not.toBeNull()
    return match![1].split(',').map((v) => v.trim().replace(/'/g, ''))
  }

  it('offers exactly the employment types, experience levels, education requirements and job statuses the API accepts', () => {
    expect(values(EMPLOYMENT_TYPES)).toEqual(apiEnum('employment_type'))
    expect(values(EXPERIENCE_LEVELS)).toEqual(apiEnum('experience_level'))
    expect(values(EDUCATION_REQUIREMENTS)).toEqual(apiEnum('education_requirement'))
    expect(values(JOB_STATUSES)).toEqual(apiEnum('status'))
  })
})

describe('labels — happy path', () => {
  it('names each stored value the way the forms do', () => {
    expect(employmentTypeLabel('full_time')).toBe('Full-time')
    expect(employmentTypeLabel('part_time')).toBe('Part-time')
    expect(employmentTypeLabel('contract')).toBe('Contract')
    expect(experienceLevelLabel('junior')).toBe('Junior')
    expect(experienceLevelLabel('senior')).toBe('Senior')
    expect(experienceLevelLabel('lead')).toBe('Lead / Staff')
    expect(educationLabel('bachelors')).toBe("Bachelor's")
    expect(educationLabel('masters')).toBe("Master's")
    expect(educationLabel('phd')).toBe('PhD')
    expect(educationLabel('none')).toBe('None required')
    expect(jobStatusLabel('active')).toBe('Active')
    expect(jobStatusLabel('paused')).toBe('Paused')
    expect(interviewStatusLabel('scheduled')).toBe('Scheduled')
    expect(interviewStatusLabel('completed')).toBe('Completed')
  })

  it('every option has a label that is not its stored value', () => {
    for (const option of [...EMPLOYMENT_TYPES, ...EXPERIENCE_LEVELS, ...EDUCATION_REQUIREMENTS, ...JOB_STATUSES]) {
      expect(option.label, option.value).not.toBe(option.value)
      expect(option.label, option.value).not.toContain('_')
    }
  })
})

describe('labels — invalid input and empty', () => {
  it('a value this build does not know is shown readable, never with an underscore', () => {
    expect(employmentTypeLabel('fixed_term')).toBe('Fixed term')
    expect(experienceLevelLabel('principal')).toBe('Principal')
    expect(interviewStatusLabel('no_show')).toBe('No show')
  })

  it('nothing stored is nothing shown — the caller leaves the row out', () => {
    for (const label of [employmentTypeLabel, experienceLevelLabel, educationLabel, jobStatusLabel, interviewStatusLabel]) {
      expect(label(null)).toBe('')
      expect(label(undefined)).toBe('')
      expect(label('')).toBe('')
      expect(label(42 as unknown as string)).toBe('')
    }
  })
})

/**
 * What the JD parser returns is free text from a model. These decide which
 * option of the form it becomes — and the JD preview shows the same result, so
 * the preview and the form cannot disagree.
 */
describe('normalize — what a parsed JD becomes', () => {
  it('employment type', () => {
    expect(normalizeEmploymentType('full_time')).toBe('full_time')
    expect(normalizeEmploymentType('Full-time')).toBe('full_time')
    expect(normalizeEmploymentType('Part Time')).toBe('part_time')
    expect(normalizeEmploymentType('Contract')).toBe('contract')
    expect(normalizeEmploymentType('freelance')).toBe('contract')
    // Anything unrecognised, and nothing at all, is the form's default.
    expect(normalizeEmploymentType('permanent')).toBe('full_time')
    expect(normalizeEmploymentType(null)).toBe('full_time')
  })

  it('experience level', () => {
    expect(normalizeExperienceLevel('Senior')).toBe('senior')
    expect(normalizeExperienceLevel('Sr. Engineer')).toBe('senior')
    expect(normalizeExperienceLevel('Staff')).toBe('lead')
    expect(normalizeExperienceLevel('Principal')).toBe('lead')
    expect(normalizeExperienceLevel('Entry level')).toBe('junior')
    expect(normalizeExperienceLevel('jr')).toBe('junior')
    expect(normalizeExperienceLevel('mid')).toBe('mid')
    expect(normalizeExperienceLevel(undefined)).toBe('mid')
  })

  it('education', () => {
    expect(normalizeEducation("Bachelor's degree")).toBe('bachelors')
    expect(normalizeEducation('MSc')).toBe('masters')
    expect(normalizeEducation('PhD')).toBe('phd')
    expect(normalizeEducation('Doctorate')).toBe('phd')
    expect(normalizeEducation('none')).toBe('')
    expect(normalizeEducation(null)).toBe('')
    expect(normalizeEducation('High school diploma')).toBe('none')
  })

  // A limitation, recorded, not endorsed: the match is on fragments, so any
  // text containing "ba" or "bs" reads as a bachelor's degree.
  it('limitation: "ba" inside another word counts as a bachelor\'s degree', () => {
    expect(normalizeEducation('Relevant background')).toBe('bachelors')
  })
})
