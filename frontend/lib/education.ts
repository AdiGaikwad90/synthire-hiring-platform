import { joinPresent } from './utils'

/**
 * One education entry of a parsed resume, as every screen shows it (SYN-036).
 *
 * Four places drew an entry, each its own way: three left the field of study
 * out ("B.S." for a B.S. in Computer Engineering), and the one that showed it
 * printed it twice when the degree already named it.
 *
 * The entry is JSON the model wrote — `school`, `degree`, `field`, `year` —
 * so any of it can be missing or not text.
 */
export interface EducationDisplay {
  /** The degree and its field: "B.S. · Computer Engineering". */
  qualification: string
  school: string
  dates: string
}

/** The value as trimmed text; a number as its digits; anything else as nothing. */
const text = (value: unknown): string => joinPresent([typeof value === 'string' || typeof value === 'number' ? value : null])

/**
 * True when the degree already says the field: "M.S. Computer Science" says
 * "Computer Science". Whole words only — "Art" is not said by "Bachelor of
 * Fine Arts", nor "CS" by "Physics" — or a real field of study would be hidden.
 */
function names(degree: string, field: string): boolean {
  const literal = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // No lookbehind: Safari before 16.4 does not have it.
  return new RegExp(`(^|[^\\p{L}\\p{N}])${literal}($|[^\\p{L}\\p{N}])`, 'iu').test(degree)
}

export function educationDisplay(entry: unknown): EducationDisplay {
  const e = (entry ?? {}) as Record<string, unknown>
  const degree = text(e.degree)
  const field = text(e.field)
  return {
    qualification: field && names(degree, field) ? degree : joinPresent([degree, field]),
    school: text(e.school),
    dates: text(e.year),
  }
}
