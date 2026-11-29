/** The longest search term `GET /api/candidates?search=` accepts (`listCandidatesSchema`, backend). */
export const SEARCH_MAX_CHARS = 100

/** The term as the palette sends it: trimmed and cut to what the API accepts. '' means "no search". */
export function searchTerm(input: string | null | undefined): string {
  return (input ?? '').trim().slice(0, SEARCH_MAX_CHARS)
}

/**
 * Jobs whose title, department or location contains the term, any case — the
 * fields the API's own job search reads. The job list is loaded whole
 * (`useJobs()`), so filtering it here covers every job (SYN-022).
 */
export function matchJobs<T extends { title: string; department?: string | null; location?: string | null }>(
  jobs: readonly T[] | null | undefined,
  term: string,
): T[] {
  const needle = searchTerm(term).toLowerCase()
  if (!needle) return []
  return (jobs ?? []).filter((j) =>
    [j.title, j.department, j.location].some((v) => (v ?? '').toLowerCase().includes(needle)))
}
