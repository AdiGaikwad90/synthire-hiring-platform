/**
 * The job page's tabs live in the address (`/jobs/:id?tab=candidates`), so a
 * reload, Back and a link all open the tab they name (SYN-089).
 */
export const JOB_TABS = ['overview', 'candidates', 'settings'] as const
export type JobTab = (typeof JOB_TABS)[number]

/** The tab the address names; anything else is the overview. */
export function jobTab(value: string | null | undefined): JobTab {
  return (JOB_TABS as readonly string[]).includes(value ?? '') ? (value as JobTab) : 'overview'
}

/** The address of a job's tab: the overview is the bare job address. */
export function jobTabHref(jobId: string, tab: JobTab): string {
  const base = `/jobs/${encodeURIComponent(jobId)}`
  return tab === 'overview' ? base : `${base}?tab=${tab}`
}
