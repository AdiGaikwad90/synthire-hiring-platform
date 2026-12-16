/**
 * Two facts the candidate filters need, read from the parsed resume (SYN-112).
 * The input is the model's JSON, so any field can be missing, not text, or
 * free-form. Both functions give null when nothing can be read: no data is not
 * zero years and not "no degree".
 */

/** English, Spanish and German month names, by their first letters: the resumes it gets are in all three. */
const MONTHS: Record<string, number> = {
  jan: 0, ene: 0, feb: 1, mar: 2, mär: 2, mrz: 2, apr: 3, abr: 3, may: 4, mai: 4, jun: 5, jul: 6,
  aug: 7, ago: 7, sep: 8, oct: 9, okt: 9, nov: 10, dec: 11, dic: 11, dez: 11,
}
const MONTH_NAME = new RegExp(`\\b(${Object.keys(MONTHS).join('|')})[a-z]*\\b`)
const ONGOING = /\b(present|presently|current|currently|now|today|ongoing|till date|to date|actualidad|actualmente|actual|la fecha|en curso|presente|hoy|heute|aktuell|derzeit|jetzt|laufend)\b/

/**
 * A date of a job as a month count (year × 12 + month). A year alone is read
 * as January. `now` is given for an end date only: there a word for "now" is
 * this month. A start date that holds one ("2019 – Present") is read by its year.
 * A full date is read day first: the number next to the year is the month.
 * ponytail: a month name it does not know (French "juin", Portuguese
 * "setembro") is read as January of its year; a job whose end then comes
 * before its start is skipped. Add the names to MONTHS when such resumes come in.
 * ponytail: a US date, month first, is misread: "06/15/2019" is read as
 * January 2019 and "01/12/2021" as December 2021. Nothing in a resume says
 * which order a date is in.
 */
function monthIndex(value: unknown, now: number | null): number | null {
  if (typeof value !== 'string') return null
  const s = value.toLowerCase()
  if (now !== null && ONGOING.test(s)) return now
  const year = s.match(/\b(19|20)\d{2}\b/)
  if (!year) return null
  const named = s.match(MONTH_NAME)
  const numeric = s.match(/\b(?:\d{4}[-/.](\d{1,2})|(\d{1,2})[-/.]\d{4})\b/)
  let month = named ? MONTHS[named[1]] : numeric ? Number(numeric[1] ?? numeric[2]) - 1 : 0
  if (month < 0 || month > 11) month = 0
  return Number(year[0]) * 12 + month
}

/**
 * Years worked, to one decimal: the jobs' spans with overlaps counted once.
 * Both end months count, as on a resume: "Jan 2019 – Dec 2022" is four years,
 * and a job that follows the month after joins the one before it.
 */
export function yearsOfExperience(experience: unknown, at: Date): number | null {
  if (!Array.isArray(experience)) return null
  const now = at.getUTCFullYear() * 12 + at.getUTCMonth()
  const spans: [number, number][] = []
  for (const job of experience) {
    const j = (job ?? {}) as Record<string, unknown>
    const from = monthIndex(j.from, null)
    const to = monthIndex(j.to, now)
    if (from === null || to === null || from > now) continue
    const end = Math.min(to, now)
    if (end >= from) spans.push([from, end + 1])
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

/**
 * Highest first. Before matching, dots are removed and a lone "b" or "m" joins
 * one of the endings in TAILS, so "Ph.D." is "phd", "M.A." is "ma", "B. Tech"
 * is "btech" and "M. B. A." is "mba".
 * "me" and "be" count only where they lead the text: elsewhere "ME" is
 * usually a major ("BS in ME"), and "be" is also a word ("to be awarded").
 * One more place counts: an "me" joined to a "be" by "/", "+", "&" or "-"
 * ("B.E./M.E.") is the second degree of two.
 */
const TAILS = /\b([bm]) +(?=(?:tech|sc|com|eng|phil|a|s|e|b ?a|ca|fa|sw|ph|bbs)\b)/g
const LEVELS: [DegreeLevel, RegExp][] = [
  ['phd', /\b(ph ?d|doctor|doctorate|doctorado|d ?phil|md|dr|jd(?! edwards)|pharmd)\b/],
  ['masters', /^\W*me\b|\bbe ?[/+&-] ?me\b|\b(m[aá]ster|masters|ms|msc|ma|mba|meng|mtech|mphil|mca|mcom|ll ?m|mfa|mph|msw|maestr[ií]a)\b/],
  ['bachelors', /^\W*be\b|\b(bachelor|bachelors|bs|bsc|ba|beng|btech|bca|bba|bcom|ll ?b|bfa|mbbs|licenciatura|licenciad[oa]|grado(?! (?:medio|superior))|ingenier[oa]|ingenier[ií]a)\b/],
  ['high_school', /\b(high school|secondary|ged|a[- ]levels?|abitur|associate|diploma|bachillerato|grado (?:medio|superior))\b/],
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
    const s = degree.toLowerCase().replace(/\./g, '').replace(TAILS, '$1').trim()
    const i = LEVELS.findIndex(([, re]) => re.test(s))
    if (i >= 0 && i < best) best = i
  }
  return best < LEVELS.length ? LEVELS[best][0] : null
}
