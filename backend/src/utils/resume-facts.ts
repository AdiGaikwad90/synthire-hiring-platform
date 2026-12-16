/**
 * Two facts the candidate filters need, read from the parsed resume (SYN-112).
 * The input is the model's JSON, so any field can be missing, not text, or
 * free-form. Both functions give null when nothing can be read: no data is not
 * zero years and not "no degree".
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const ONGOING = /\b(present|current|currently|now|today|ongoing)\b/

/**
 * A date of a job as a month count (year × 12 + month). A year alone is read
 * as January, so "2016 – 2019" is three years.
 * ponytail: English month names and numeric months only; another language's
 * month name falls back to January of its year.
 */
function monthIndex(value: unknown, now: number): number | null {
  if (typeof value !== 'string') return null
  const s = value.toLowerCase()
  if (ONGOING.test(s)) return now
  const year = s.match(/\b(19|20)\d{2}\b/)
  if (!year) return null
  const named = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/)
  const numeric = s.match(/\b(?:\d{4}[-/.](\d{1,2})|(\d{1,2})[-/.]\d{4})\b/)
  let month = named ? MONTHS.indexOf(named[1]) : numeric ? Number(numeric[1] ?? numeric[2]) - 1 : 0
  if (month < 0 || month > 11) month = 0
  return Number(year[0]) * 12 + month
}

/** Years worked, to one decimal: the jobs' spans with overlaps counted once. */
export function yearsOfExperience(experience: unknown, at: Date): number | null {
  if (!Array.isArray(experience)) return null
  const now = at.getUTCFullYear() * 12 + at.getUTCMonth()
  const spans: [number, number][] = []
  for (const job of experience) {
    const j = (job ?? {}) as Record<string, unknown>
    const from = monthIndex(j.from, now)
    const to = monthIndex(j.to, now)
    if (from === null || to === null || from > now) continue
    const end = Math.min(to, now)
    if (end >= from) spans.push([from, end])
  }
  if (spans.length === 0) return null
  spans.sort((a, b) => a[0] - b[0])
  let months = 0
  let [start, end] = spans[0]
  for (const [s, e] of spans.slice(1)) {
    if (s <= end) { end = Math.max(end, e); continue }
    months += end - start
    ;[start, end] = [s, e]
  }
  months += end - start
  return Math.round((months / 12) * 10) / 10
}

export type DegreeLevel = 'high_school' | 'bachelors' | 'masters' | 'phd'

/** Highest first. Dots are removed before matching, so "Ph.D." is "phd" and "M.A." is "ma". */
const LEVELS: [DegreeLevel, RegExp][] = [
  ['phd', /\b(phd|doctor|doctorate|doctorado|dphil|md|dr)\b/],
  ['masters', /\b(m[aá]ster|masters|ms|msc|ma|mba|meng|mtech|mphil|mca|mcom|llm|mfa)\b/],
  ['bachelors', /\b(bachelor|bachelors|bs|bsc|ba|be|beng|btech|bca|bba|bcom|llb|bfa|licenciatura)\b/],
  ['high_school', /\b(high school|secondary|ged|a[- ]levels?|abitur|associate|diploma|bachillerato)\b/],
]

/**
 * The highest degree level any education entry names.
 * ponytail: a word list, not a model call; a degree it does not know is null.
 */
export function highestDegree(education: unknown): DegreeLevel | null {
  if (!Array.isArray(education)) return null
  let best = LEVELS.length
  for (const entry of education) {
    const degree = ((entry ?? {}) as Record<string, unknown>).degree
    if (typeof degree !== 'string') continue
    const s = degree.toLowerCase().replace(/\./g, '')
    const i = LEVELS.findIndex(([, re]) => re.test(s))
    if (i >= 0 && i < best) best = i
  }
  return best < LEVELS.length ? LEVELS[best][0] : null
}
