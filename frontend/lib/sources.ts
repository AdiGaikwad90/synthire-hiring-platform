/**
 * Where a candidate came from (SYN-041), chosen in the upload dialog. Keep it in
 * step with CANDIDATE_SOURCES in backend/src/types/api.ts: the API refuses any
 * other value (tests/sources.test.ts compares the two).
 */
export const CANDIDATE_SOURCES = ['direct', 'linkedin', 'referral', 'job_board', 'agency', 'other'] as const
export type CandidateSource = (typeof CANDIDATE_SOURCES)[number]

const LABELS: Record<CandidateSource, string> = {
  direct: 'Applied directly',
  linkedin: 'LinkedIn',
  referral: 'Referral',
  job_board: 'Job board',
  agency: 'Agency',
  other: 'Other',
}

/** A source's name; "Not recorded" for none, or a value this list does not know. */
export const sourceLabel = (source: string | null | undefined): string =>
  (CANDIDATE_SOURCES as readonly string[]).includes(source ?? '') ? LABELS[source as CandidateSource] : 'Not recorded'
