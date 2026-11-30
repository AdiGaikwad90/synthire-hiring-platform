import { joinPresent } from './utils'

/**
 * One education entry of a parsed resume, as every screen shows it (SYN-036).
 *
 * Four places drew an entry, each its own way: two left the field of study out
 * ("B.S." for a B.S. in Computer Engineering), and the one that showed it
 * printed it twice when the degree already named it.
 *
 * The entry is JSON the model wrote: `school`, `degree`, `field`, `year` now;
 * `institution`, `from`, `to` in older rows. Anything else is ignored.
 */
export interface EducationDisplay {
  /** The degree and its field: "B.S. · Computer Engineering". */
  qualification: string
  school: string
  /** "2017", or "2010 – 2015". */
  dates: string
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''

export function educationDisplay(entry: unknown): EducationDisplay {
  const e: Record<string, unknown> = entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {}
  const degree = text(e.degree)
  const field = text(e.field)
  const range = joinPresent([text(e.from), text(e.to)], ' – ')
  return {
    // "M.S. Computer Science" already names its field.
    qualification: degree.toLowerCase().includes(field.toLowerCase()) ? degree : joinPresent([degree, field]),
    school: text(e.institution) || text(e.school),
    dates: range || text(e.year),
  }
}
