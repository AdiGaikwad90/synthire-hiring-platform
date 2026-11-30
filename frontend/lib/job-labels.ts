import { humanize } from './utils'

/**
 * The names of the values a job and an interview are stored with — the one
 * place they are written. The job forms build their dropdowns from these lists
 * and every screen that shows a value takes its name from here.
 *
 * Each screen used to tidy the stored value its own way ("full time",
 * "Full Time", "bachelors"), and the job edit form kept its own lists, with
 * values the API refuses (SYN-025). The values mirror `createJobSchema`,
 * `updateJobSchema` (job status) and `INTERVIEW_STATUSES` in
 * `backend/src/types/api.ts`; `tests/job-labels.test.ts`
 * compares them with that file.
 */
export const EMPLOYMENT_TYPES = [
  { value: 'full_time', label: 'Full-time' },
  { value: 'part_time', label: 'Part-time' },
  { value: 'contract', label: 'Contract' },
] as const

export const EXPERIENCE_LEVELS = [
  { value: 'junior', label: 'Junior' },
  { value: 'mid', label: 'Mid' },
  { value: 'senior', label: 'Senior' },
  { value: 'lead', label: 'Lead / Staff' },
] as const

export const EDUCATION_REQUIREMENTS = [
  { value: 'none', label: 'None required' },
  { value: 'bachelors', label: "Bachelor's" },
  { value: 'masters', label: "Master's" },
  { value: 'phd', label: 'PhD' },
] as const

export const JOB_STATUSES = [
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'closed', label: 'Closed' },
] as const

export const INTERVIEW_STATUSES = [
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'completed', label: 'Completed' },
] as const

export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number]['value']
export type ExperienceLevel = (typeof EXPERIENCE_LEVELS)[number]['value']
export type EducationRequirement = (typeof EDUCATION_REQUIREMENTS)[number]['value']

type Options = readonly { value: string; label: string }[]

/** The name of a stored value. One this build does not know is made readable ("no_show" → "No show"); nothing is "". */
const labelIn = (options: Options) => (value: string | null | undefined): string => {
  if (typeof value !== 'string') return ''
  return options.find((o) => o.value === value)?.label ?? humanize(value)
}

export const employmentTypeLabel = labelIn(EMPLOYMENT_TYPES)
export const experienceLevelLabel = labelIn(EXPERIENCE_LEVELS)
export const educationLabel = labelIn(EDUCATION_REQUIREMENTS)
export const jobStatusLabel = labelIn(JOB_STATUSES)
export const interviewStatusLabel = labelIn(INTERVIEW_STATUSES)

// What the JD parser returns is free text from a model. These pick the option
// it becomes in the job form; the JD preview shows the same result.

export function normalizeEmploymentType(v: unknown): EmploymentType {
  const s = String(v ?? '').toLowerCase().replace(/[\s-]/g, '')
  if (s.includes('part')) return 'part_time'
  if (s.includes('contract') || s.includes('freelance')) return 'contract'
  return 'full_time'
}

export function normalizeExperienceLevel(v: unknown): ExperienceLevel {
  const s = String(v ?? '').toLowerCase()
  if (s.includes('lead') || s.includes('staff') || s.includes('principal')) return 'lead'
  if (s.includes('senior') || s.includes('sr')) return 'senior'
  if (s.includes('junior') || s.includes('jr') || s.includes('entry')) return 'junior'
  return 'mid'
}

/** "" means the JD names no requirement. */
export function normalizeEducation(v: unknown): EducationRequirement | '' {
  const s = String(v ?? '').toLowerCase()
  if (s.includes('phd') || s.includes('doctor')) return 'phd'
  if (s.includes('master') || s.includes('mba') || s.includes('msc')) return 'masters'
  if (s.includes('bachelor') || s.includes('degree') || s.includes('bs') || s.includes('ba')) return 'bachelors'
  if (s === 'none' || s === 'null' || !s) return ''
  return 'none'
}

/** The tabs of the job page, and which one `?tab=` in the address means. Anything else is the overview. */
export const JOB_TABS = ['overview', 'candidates', 'settings'] as const
export type JobTab = (typeof JOB_TABS)[number]

export function jobTab(param: string | null | undefined): JobTab {
  return JOB_TABS.find((tab) => tab === param) ?? 'overview'
}

