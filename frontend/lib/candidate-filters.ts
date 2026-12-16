import type { ApiCandidateSummary } from './api'

/** Lowest first; the order is the rank (SYN-112). Values match the API's `highest_degree`. */
export const DEGREE_LEVELS = [
  { value: 'high_school', label: 'High school' },
  { value: 'bachelors', label: "Bachelor's" },
  { value: 'masters', label: "Master's" },
  { value: 'phd', label: 'PhD' },
] as const
export type DegreeLevel = (typeof DEGREE_LEVELS)[number]['value']

/** The job's candidate filters. `minOverall` goes to the API as `min_score`; the rest apply here. */
export interface CandidateFilterValues {
  minOverall: number; minSkills: number; minExp: number; minEdu: number; minAch: number
  minYears: number
  /** '' is any degree, and keeps a resume with none. */
  minDegree: DegreeLevel | ''
}

export const NO_FILTERS: CandidateFilterValues = { minOverall: 0, minSkills: 0, minExp: 0, minEdu: 0, minAch: 0, minYears: 0, minDegree: '' }

/** True once any filter is off its default: then an empty list means "none match", not "none uploaded". */
export const anyFilterSet = (f: CandidateFilterValues): boolean =>
  (Object.keys(NO_FILTERS) as (keyof CandidateFilterValues)[]).some((k) => f[k] !== NO_FILTERS[k])

const rank = (level: string | null | undefined) => DEGREE_LEVELS.findIndex((d) => d.value === level)

/**
 * Once a filter is set, a resume that gives no dates (or no degree it can
 * read) is left out: no data is not a pass. With the filter at its default it
 * is kept.
 */
export function passesFilters(c: ApiCandidateSummary, f: CandidateFilterValues): boolean {
  if (f.minSkills > 0 && (c.skills_score ?? 0) < f.minSkills) return false
  if (f.minExp > 0 && (c.experience_score ?? 0) < f.minExp) return false
  if (f.minEdu > 0 && (c.education_score ?? 0) < f.minEdu) return false
  if (f.minAch > 0 && (c.achievements_score ?? 0) < f.minAch) return false
  if (f.minYears > 0 && !(c.years_experience != null && c.years_experience >= f.minYears)) return false
  if (f.minDegree && !(rank(c.highest_degree) >= rank(f.minDegree))) return false
  return true
}
