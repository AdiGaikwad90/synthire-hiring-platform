import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, EDUCATION_REQUIREMENTS, JOB_STATUSES, INTERVIEW_STATUSES,
  employmentTypeLabel, experienceLevelLabel, educationLabel, jobStatusLabel, interviewStatusLabel,
  normalizeEmploymentType, normalizeExperienceLevel, normalizeEducation, JOB_TABS, jobTab,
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
  /** The values of the first `<pattern>[ … ]` at or after `from` — each enum is read from the schema that owns it. */
  const apiList = (from: string, pattern: string) => {
    const start = api.indexOf(from)
    expect(start, `"${from}" not found in backend/src/types/api.ts`).toBeGreaterThanOrEqual(0)
    const match = new RegExp(`${pattern}\\[([^\\]]+)\\]`).exec(api.slice(start))
    expect(match, `${pattern} not found after "${from}"`).not.toBeNull()
    return match![1].split(',').map((v) => v.trim().replace(/'/g, ''))
  }

  it('offers exactly the employment types, experience levels and education requirements the API accepts for a job', () => {
    expect(values(EMPLOYMENT_TYPES)).toEqual(apiList('export const createJobSchema', '\\bemployment_type: z\\.enum\\('))
    expect(values(EXPERIENCE_LEVELS)).toEqual(apiList('export const createJobSchema', '\\bexperience_level: z\\.enum\\('))
    expect(values(EDUCATION_REQUIREMENTS)).toEqual(apiList('export const createJobSchema', '\\beducation_requirement: z\\.enum\\('))
  })

  it('offers exactly the job statuses and interview statuses the API accepts', () => {
    expect(values(JOB_STATUSES)).toEqual(apiList('export const updateJobSchema', '\\bstatus: z\\.enum\\('))
    expect(values(INTERVIEW_STATUSES)).toEqual(apiList('export const INTERVIEW_STATUSES', 'INTERVIEW_STATUSES = '))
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
    expect(employmentTypeLabel('zero-hours')).toBe('Zero hours')
    expect(jobStatusLabel('ARCHIVED')).toBe('ARCHIVED')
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

  it('invalid input: something that is not text is read as text, and nothing is the form\'s default', () => {
    expect(normalizeEmploymentType(42)).toBe('full_time')
    expect(normalizeEmploymentType({})).toBe('full_time')
    expect(normalizeExperienceLevel(42)).toBe('mid')
    expect(normalizeExperienceLevel('')).toBe('mid')
    expect(normalizeEducation('')).toBe('')
    expect(normalizeEducation('null')).toBe('')
    expect(normalizeEducation(undefined)).toBe('')
    expect(normalizeEducation(42)).toBe('none')
  })

  it('education: the short forms a JD uses', () => {
    expect(normalizeEducation('BS in Computer Science')).toBe('bachelors')
    expect(normalizeEducation('MBA')).toBe('masters')
    expect(normalizeEducation('A degree in a related field')).toBe('bachelors')
  })

  // Boundaries and an error contract: N/A — these map free text to one of a few
  // options and never throw.

  // A limitation, recorded, not endorsed: the match is on fragments, so any
  // text containing "ba" or "bs" reads as a bachelor's degree.
  it('limitation: "ba" inside another word counts as a bachelor\'s degree', () => {
    expect(normalizeEducation('Relevant background')).toBe('bachelors')
  })
})

/**
 * SYN-032 — the upload dialog's last button opens the job's candidates. The job
 * page read `?tab=` once, when it first rendered: a link to the candidates tab
 * of the job already on screen changed the address and nothing else.
 */
describe('jobTab — which tab of the job page an address means', () => {
  it('happy path: each tab by its name', () => {
    expect(JOB_TABS).toEqual(['overview', 'candidates', 'settings'])
    for (const tab of JOB_TABS) expect(jobTab(tab)).toBe(tab)
  })

  it('empty: no tab in the address is the overview', () => {
    expect(jobTab(null)).toBe('overview')
    expect(jobTab(undefined)).toBe('overview')
    expect(jobTab('')).toBe('overview')
  })

  it('invalid input: a tab that does not exist is the overview, not a blank page', () => {
    for (const bad of ['bogus', 'Candidates', ' candidates', 'candidates/', '__proto__', 'constructor']) {
      expect(jobTab(bad), bad).toBe('overview')
    }
  })

  // Boundaries and an error contract: N/A — three names, and it never throws.
})

