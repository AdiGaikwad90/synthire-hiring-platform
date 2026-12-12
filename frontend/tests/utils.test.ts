import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, sourceFiles } from './source-files'
import { cn, initials, formatDate, formatDateLong, formatTime, formatDateTime, formatRelative, localDayRange, localDaysRange, localDayKey, isLocalToday, greeting, monthName, humanize, plural, joinPresent, uniqueTexts } from '@/lib/utils'

/**
 * These formatters are the fix for 11 inline `toLocaleDateString()` calls in 4
 * different formats, 5 of which were bare calls that rendered per the VIEWER's
 * browser locale. The point of the helpers is that output is identical for
 * every user, so that is what these tests pin.
 */

const ISO = '2026-09-08T14:30:00.000Z'

describe('cn', () => {
  it('joins class names', () => {
    expect(cn('a', 'b')).toBe('a b')
  })

  it('drops falsy values', () => {
    expect(cn('a', false && 'b', null, undefined, 'c')).toBe('a c')
  })

  it('lets a later tailwind class win over an earlier conflicting one', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4')
  })

  it('returns empty string for no input', () => {
    expect(cn()).toBe('')
  })
})

describe('initials', () => {
  it('takes the first letter of the first two words', () => {
    expect(initials('Ada Lovelace')).toBe('AL')
  })

  it('caps at two letters for longer names', () => {
    expect(initials('Ada Byron King Lovelace')).toBe('AB')
  })

  it('handles a single name', () => {
    expect(initials('Ada')).toBe('A')
  })

  it('collapses extra whitespace instead of producing undefined', () => {
    expect(initials('  Ada   Lovelace  ')).toBe('AL')
  })

  it('returns empty string for empty-ish input rather than throwing', () => {
    for (const v of ['', '   ', null as unknown as string, undefined as unknown as string]) {
      expect(() => initials(v)).not.toThrow()
      expect(initials(v)).toBe('')
    }
  })

  it('uppercases', () => {
    expect(initials('ada lovelace')).toBe('AL')
  })
})

describe('formatDate', () => {
  it('renders the documented shape', () => {
    expect(formatDate(ISO)).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/)
  })

  it('accepts a Date and an ISO string identically', () => {
    expect(formatDate(new Date(ISO))).toBe(formatDate(ISO))
  })

  // The whole reason these helpers exist: a bare toLocaleDateString() follows
  // the viewer's locale, so two users saw different text for the same date.
  it('is locale-independent — pinned to en-US, not the runtime default', () => {
    expect(formatDate('2026-01-02T00:00:00.000Z')).toContain('Jan')
  })

  it('returns an em dash rather than "Invalid Date"', () => {
    for (const bad of ['', 'not-a-date', null, undefined]) {
      expect(formatDate(bad), `input ${JSON.stringify(bad)}`).toBe('—')
    }
  })
})

describe('formatDateLong', () => {
  it('includes the weekday and full month', () => {
    const out = formatDateLong(ISO)
    expect(out).toMatch(/day/)
    expect(out).toMatch(/September/)
  })

  it('degrades to an em dash on bad input', () => {
    expect(formatDateLong('garbage')).toBe('—')
  })
})

describe('formatTime', () => {
  it('renders hour and minute only', () => {
    expect(formatTime(ISO)).toMatch(/^\d{2}:\d{2}\s?(AM|PM)$/)
  })

  it('degrades to an em dash on bad input', () => {
    expect(formatTime(null)).toBe('—')
  })
})

describe('formatDateTime', () => {
  it('includes both the date and the time', () => {
    const out = formatDateTime(ISO)
    expect(out).toMatch(/Sep/)
    expect(out).toMatch(/\d{2}:\d{2}/)
  })

  it('degrades to an em dash on bad input', () => {
    expect(formatDateTime(undefined)).toBe('—')
  })
})

describe('every formatter, hostile input', () => {
  const fns = { formatDate, formatDateLong, formatTime, formatDateTime }
  const hostile = ['', '   ', 'null', 'undefined', 'NaN', '0000-00-00', '2026-13-45', null, undefined]

  for (const [name, fn] of Object.entries(fns)) {
    it(`${name} never throws and never leaks "Invalid Date"`, () => {
      for (const v of hostile) {
        expect(() => fn(v as string), `${name}(${JSON.stringify(v)})`).not.toThrow()
        expect(fn(v as string), `${name}(${JSON.stringify(v)})`).not.toContain('Invalid')
      }
    })
  }
})

/**
 * SYN-010 — the dashboard's "Interviews today" counted every interview ever
 * scheduled. "Today" is the VIEWER's day, so the browser turns it into two
 * instants and the API filters by them.
 */
describe('localDayRange', () => {
  // TZ is whatever the machine runs in; the assertions hold in any zone.
  it('happy path: starts at local midnight and ends at the next local midnight', () => {
    const now = new Date(2026, 10, 29, 15, 45, 12)
    const { from, to } = localDayRange(now)
    expect(new Date(from)).toEqual(new Date(2026, 10, 29, 0, 0, 0, 0))
    expect(new Date(to)).toEqual(new Date(2026, 10, 30, 0, 0, 0, 0))
  })

  it('returns ISO instants the API accepts', () => {
    const { from, to } = localDayRange(new Date(2026, 10, 29, 15, 45))
    for (const v of [from, to]) expect(v).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it('boundaries: the first and last millisecond of a day map to that same day', () => {
    const first = localDayRange(new Date(2026, 10, 29, 0, 0, 0, 0))
    const last = localDayRange(new Date(2026, 10, 29, 23, 59, 59, 999))
    expect(first).toEqual(last)
  })

  it('boundaries: the last day of a month and of a year roll over', () => {
    expect(new Date(localDayRange(new Date(2026, 10, 30, 12)).to)).toEqual(new Date(2026, 11, 1))
    expect(new Date(localDayRange(new Date(2026, 11, 31, 12)).to)).toEqual(new Date(2027, 0, 1))
  })

  it('defaults to now', () => {
    const { from, to } = localDayRange()
    expect(Date.parse(from)).toBeLessThanOrEqual(Date.now())
    expect(Date.parse(to)).toBeGreaterThan(Date.now())
  })
})

/**
 * SYN-055 — the recruiter's interview list is filtered by two calendar days the
 * viewer picks (`<input type="date">` values), both included. The API takes two
 * instants, `from` inclusive and `to` exclusive, so the last day ends at the
 * next local midnight.
 */
describe('localDaysRange — happy path and variants', () => {
  it('starts at local midnight of the first day and ends at local midnight after the last', () => {
    const r = localDaysRange('2026-11-02', '2026-11-05')
    expect(new Date(r!.from!)).toEqual(new Date(2026, 10, 2))
    expect(new Date(r!.to!)).toEqual(new Date(2026, 10, 6))
  })

  it('a single day: the same date twice is that whole day', () => {
    const r = localDaysRange('2026-11-29', '2026-11-29')
    expect(r).toEqual(localDayRange(new Date(2026, 10, 29, 12)))
  })

  it('one end only: the other is left out, so the range is open on that side', () => {
    expect(localDaysRange('2026-11-02', '')).toEqual({ from: new Date(2026, 10, 2).toISOString() })
    expect(localDaysRange('', '2026-11-05')).toEqual({ to: new Date(2026, 10, 6).toISOString() })
  })
})

describe('localDaysRange — boundaries', () => {
  it('the last day of a month and of a year roll over', () => {
    expect(new Date(localDaysRange('', '2026-11-30')!.to!)).toEqual(new Date(2026, 11, 1))
    expect(new Date(localDaysRange('', '2026-12-31')!.to!)).toEqual(new Date(2027, 0, 1))
  })
})

describe('localDaysRange — empty, invalid and error contract', () => {
  it('no dates: no filter', () => {
    expect(localDaysRange('', '')).toEqual({})
  })

  it('a value that is not a real calendar day is ignored, not sent', () => {
    for (const v of ['2026-02-30', '2026-13-01', 'abc', '2026-1-5', ' 2026-11-02']) {
      expect(localDaysRange(v, ''), v).toEqual({})
    }
  })

  it('a first day after the last day is refused (null): the API would answer 422', () => {
    expect(localDaysRange('2026-11-06', '2026-11-05')).toBeNull()
  })
})

describe('localDayKey (SYN-102)', () => {
  // Pinned to a zone ahead of UTC: local midnight there is the day before in
  // UTC, so a UTC-date version fails here — it would not on CI, which runs in UTC.
  beforeAll(() => { vi.stubEnv('TZ', 'Asia/Kolkata') })
  afterAll(() => { vi.unstubAllEnvs() })

  it("is the viewer's calendar day as YYYY-MM-DD, zero-padded", () => {
    expect(localDayKey(new Date(2026, 0, 5, 9, 30))).toBe('2026-01-05')
    expect(localDayKey(new Date(2026, 11, 31, 12))).toBe('2026-12-31')
  })

  it('takes the local day at both ends of it, not the UTC date', () => {
    expect(localDayKey(new Date(2026, 10, 2, 0, 0, 0))).toBe('2026-11-02')
    expect(localDayKey(new Date(2026, 10, 2, 23, 59, 59))).toBe('2026-11-02')
  })

  it('round-trips: the interview list filtered on the key shows the range the dashboard counts as today', () => {
    for (const now of [new Date(2026, 10, 2, 0, 0), new Date(2026, 10, 2, 23, 59), new Date(2026, 1, 28, 12), new Date(2026, 11, 31, 23, 30)]) {
      const k = localDayKey(now)
      expect(localDaysRange(k, k), now.toString()).toEqual(localDayRange(now))
    }
  })

  it('is empty for an invalid date, not "NaN-NaN-NaN"', () => {
    expect(localDayKey(new Date(NaN))).toBe('')
  })
})

describe('the dashboard\'s "and N more" opens today\'s interviews (SYN-102)', () => {
  const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')
  it('the link passes today as both days', () => {
    const dash = read('components/(recruiter)/Dashboard.tsx')
    const more = dash.match(/router\.push\(([^\n]*?)\)\}>and \{/)
    expect(more, 'the "and N more" link').not.toBeNull()
    expect(more![1]).toMatch(/^`\/interviews\?from=\$\{localDayKey\(\)\}&to=\$\{localDayKey\(\)\}`$/)
  })
  it('the interview list starts from the days in the address', () => {
    const list = read('components/(recruiter)/InterviewList.tsx')
    expect(list).toMatch(/useSearchParams\(\)/)
    expect(list).toMatch(/useState\([^\n]*urlDay\("from"\)/)
    expect(list).toMatch(/useState\([^\n]*urlDay\("to"\)/)
  })
  it('a day in the address that is not a real day is ignored, so the fields and "Clear dates" agree', () => {
    // The list keeps a day only when localDaysRange accepts it as a first day.
    const list = read('components/(recruiter)/InterviewList.tsx')
    expect(list).toMatch(/localDaysRange\(v, ""\)\.from \? v : ""/)
    for (const v of ['garbage', '2026-02-30', '2026-13-01', '']) expect(localDaysRange(v, '')!.from, v).toBeUndefined()
  })
})

/**
 * SYN-013 — the activity feed printed raw ISO strings ("2026-10-05T12:55:49.080Z").
 */
describe('formatRelative', () => {
  const NOW = new Date('2026-11-29T12:00:00.000Z')
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
  const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR

  it('happy path: minutes, hours and days ago', () => {
    expect(formatRelative(ago(5 * MIN), NOW)).toBe('5 min ago')
    expect(formatRelative(ago(3 * HOUR), NOW)).toBe('3 h ago')
    expect(formatRelative(ago(2 * DAY), NOW)).toBe('2 days ago')
  })

  it('positive variants: accepts a Date, and uses the singular for one day', () => {
    expect(formatRelative(new Date(NOW.getTime() - 90 * MIN), NOW)).toBe('1 h ago')
    expect(formatRelative(ago(DAY), NOW)).toBe('1 day ago')
  })

  it('boundaries: under a minute is "Just now"; each unit starts exactly at its threshold', () => {
    expect(formatRelative(ago(0), NOW)).toBe('Just now')
    expect(formatRelative(ago(59_999), NOW)).toBe('Just now')
    expect(formatRelative(ago(MIN), NOW)).toBe('1 min ago')
    expect(formatRelative(ago(HOUR - 1), NOW)).toBe('59 min ago')
    expect(formatRelative(ago(HOUR), NOW)).toBe('1 h ago')
    expect(formatRelative(ago(DAY - 1), NOW)).toBe('23 h ago')
    expect(formatRelative(ago(7 * DAY - 1), NOW)).toBe('6 days ago')
  })

  it('boundaries: a week or more ago is the date', () => {
    expect(formatRelative(ago(7 * DAY), NOW)).toBe(formatDate(ago(7 * DAY)))
    expect(formatRelative('2025-01-15T09:00:00.000Z', NOW)).toBe(formatDate('2025-01-15T09:00:00.000Z'))
  })

  it('a time clearly in the future is shown as a date and time, never as "ago"', () => {
    for (const ahead of [2 * MIN, 2 * HOUR]) {
      const later = new Date(NOW.getTime() + ahead).toISOString()
      expect(formatRelative(later, NOW), String(ahead)).toBe(formatDateTime(later))
    }
  })

  it('boundaries: up to a minute ahead is clock skew between browser and server — "Just now", not a date', () => {
    for (const ahead of [1, 1_000, 30_000, MIN]) {
      expect(formatRelative(new Date(NOW.getTime() + ahead).toISOString(), NOW), String(ahead)).toBe('Just now')
    }
    expect(formatRelative(new Date(NOW.getTime() + MIN + 1).toISOString(), NOW)).not.toBe('Just now')
  })

  it('empty and invalid input: an em dash, never "Invalid Date" or "NaN"', () => {
    for (const bad of [null, undefined, '', 'not a date']) expect(formatRelative(bad as never, NOW), String(bad)).toBe('—')
  })

  it('defaults to the current time', () => {
    expect(formatRelative(new Date(Date.now() - 5 * MIN))).toBe('5 min ago')
  })
})

/**
 * A column filled by the database default (`datetime('now')`: users,
 * companies, email logs) holds "2026-11-29 06:30:00" — UTC, with no zone
 * marker. `new Date()` reads that as LOCAL time, wrong by the viewer's UTC
 * offset. No screen shows such a column yet; this keeps the first one that
 * does (a team list) from being hours off.
 *
 * The zone is pinned: in UTC the two readings are the same instant, so the
 * test could not fail on CI, which runs in UTC.
 */
describe('every formatter — a database timestamp without a zone is UTC', () => {
  beforeAll(() => { vi.stubEnv('TZ', 'Asia/Kolkata') })
  afterAll(() => { vi.unstubAllEnvs() })

  it('runs in a zone that is not UTC', () => {
    expect(new Date('2026-11-29T00:00:00').getTimezoneOffset()).not.toBe(0)
  })

  it('reads "YYYY-MM-DD HH:MM:SS" as the same instant as its ISO form', () => {
    const NOW = new Date('2026-11-29T06:35:00.000Z')
    expect(formatRelative('2026-11-29 06:30:00', NOW)).toBe('5 min ago')
    expect(formatDateTime('2026-11-29 06:30:00')).toBe(formatDateTime('2026-11-29T06:30:00.000Z'))
    expect(formatDate('2026-11-29 23:30:00')).toBe(formatDate('2026-11-29T23:30:00.000Z'))
  })

  it('leaves a string that already carries a zone alone', () => {
    expect(formatDateTime('2026-11-29T06:30:00+05:30')).toBe(formatDateTime('2026-11-29T01:00:00.000Z'))
  })
})

/** One way to make a stored code readable — three files each had their own (SYN-025). */
describe('humanize', () => {
  it('turns a stored code into words with a capital first letter', () => {
    expect(humanize('no_show')).toBe('No show')
    expect(humanize('weekly-digest')).toBe('Weekly digest')
    expect(humanize('years_relevant')).toBe('Years relevant')
    expect(humanize('skills')).toBe('Skills')
  })

  it('boundaries and invalid input: one letter, repeated separators, nothing at all', () => {
    expect(humanize('a')).toBe('A')
    expect(humanize('__in__progress__')).toBe('In progress')
    expect(humanize('')).toBe('')
    expect(humanize(null as unknown as string)).toBe('')
    expect(humanize(42 as unknown as string)).toBe('')
  })
})

/**
 * SYN-026 — the scheduling calendar named its month with
 * `toLocaleString('default', …)`, which follows the browser's language: a
 * French browser would show "novembre" in an English screen.
 */
describe('monthName', () => {
  it('names a month by its number, 1 to 12, in English whatever the browser\'s language', () => {
    expect(monthName(1)).toBe('January')
    expect(monthName(9)).toBe('September')
    expect(monthName(12)).toBe('December')
  })

  it('boundaries and invalid input: anything that is not a month number is the empty mark', () => {
    for (const bad of [0, 13, -1, 1.5, NaN, Infinity, null, undefined, '3']) {
      expect(monthName(bad as number), String(bad)).toBe('—')
    }
  })
})

/**
 * SYN-026 — interview lists showed "10/28/2026, 2:00:00 PM": `toLocaleString()`
 * on a date, which follows the language of the viewer's browser. The rule is
 * that a component never turns a date into text itself; this reads the
 * components and holds them to it.
 *
 * It reads one line at a time: a call split over two lines passes, and so does
 * a date built by hand from `getMonth()` and `getDate()`. It does not read
 * `.ts` files (hooks, `lib/`).
 */
describe('components format dates through @/lib/utils', () => {
  // A date turned into text in place. `count.toLocaleString()` on a number is not one.
  const BARE_DATE = /\.toLocale(?:Date|Time)String\(|new Date\(.*\)\??\.toLocaleString\(|\.to(?:Date|UTC|Time)String\(|Intl\.DateTimeFormat|\.toISOString\(\)\.(?:split|slice|substring)\(/
  const isComment = (line: string) => /^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)

  /** `file: the line, trimmed` → why it may stay. Each must still be there, so the list shrinks. */
  const EXCEPTIONS: Record<string, string> = {
  }

  const offenders = [...sourceFiles('components'), ...sourceFiles('app')].flatMap((file) =>
    readFileSync(join(ROOT, file), 'utf8').split('\n')
      .filter((line) => BARE_DATE.test(line) && !isComment(line))
      .map((line) => `${file}: ${line.trim()}`))

  it('no component under components/ or app/ turns a date into text itself', () => {
    expect(sourceFiles('components').length).toBeGreaterThan(20)
    expect(offenders.filter((entry) => !(entry in EXCEPTIONS))).toEqual([])
  })

  it('has no exception that no longer applies', () => {
    expect(Object.keys(EXCEPTIONS).filter((entry) => !offenders.includes(entry))).toEqual([])
  })

  it('the pattern catches the shapes it is for, and leaves a number and a comment alone', () => {
    for (const line of [
      '{new Date(iv.scheduled_at).toLocaleString()}',
      '{new Date(Date.parse(iv.scheduled_at)).toLocaleString()}',
      '{new Date(iv.scheduled_at)?.toLocaleString()}',
      "{new Date(calYear, calMonth - 1, 1).toLocaleString('default', { month: 'long' })}",
      'const day = date.toLocaleDateString()',
      'const at = when.toLocaleTimeString("en-US")',
      '{d.toDateString()}',
      '{d.toTimeString()}',
      "const fmt = new Intl.DateTimeFormat('en-US', { month: 'long' })",
      "const day = new Date().toISOString().split('T')[0]",
      'const day = at.toISOString().slice(0, 10)',
    ]) expect(BARE_DATE.test(line) && !isComment(line), line).toBe(true)
    for (const line of [
      '{d.count.toLocaleString()}',
      '{formatDateTime(iv.scheduled_at)}',
      'scheduled_at: instant.toISOString(),',
      '// never write d.toLocaleDateString() in a component',
      '{/* d.toLocaleDateString() follows the browser */}',
    ]) expect(BARE_DATE.test(line) && !isComment(line), line).toBe(false)
  })
})

/**
 * SYN-029 — "1 applicants", "1 ITEMS", "1 candidates across 1 jobs": counts
 * with a fixed plural; and "30 min ·", "· Seattle, WA": a separator printed
 * whether or not there was something on each side of it.
 */
describe('plural', () => {
  it('happy path: a count with its noun', () => {
    expect(plural(3, 'candidate')).toBe('3 candidates')
  })

  it('boundaries: exactly one is singular; none is plural', () => {
    expect(plural(1, 'candidate')).toBe('1 candidate')
    expect(plural(0, 'candidate')).toBe('0 candidates')
    expect(plural(2, 'candidate')).toBe('2 candidates')
  })

  it('positive variants: a plural that is not "+s", and a large count', () => {
    expect(plural(2, 'match', 'matches')).toBe('2 matches')
    expect(plural(1, 'match', 'matches')).toBe('1 match')
    expect(plural(1200, 'resume')).toBe('1,200 resumes')
  })

  it('invalid input: a count that is not a number is none', () => {
    for (const bad of [NaN, null, undefined, 'x']) expect(plural(bad as number, 'job'), String(bad)).toBe('0 jobs')
  })

  // Error contract: N/A — it never throws.
})

describe('joinPresent', () => {
  it('happy path: the values that are there, with the separator between them only', () => {
    expect(joinPresent(['Data Platform', 'Remote', 'Full-time'])).toBe('Data Platform · Remote · Full-time')
  })

  it('a missing value leaves no separator behind, at either end or in the middle', () => {
    expect(joinPresent([null, 'Seattle, WA'])).toBe('Seattle, WA')
    expect(joinPresent(['30 min', ''])).toBe('30 min')
    expect(joinPresent(['Data Platform', undefined, '  ', 'Remote'])).toBe('Data Platform · Remote')
  })

  it('positive variants: one value, numbers, another separator, values tidied', () => {
    expect(joinPresent(['Remote'])).toBe('Remote')
    expect(joinPresent([2019, 'MIT'])).toBe('2019 · MIT')
    expect(joinPresent(['a', 'b'], ', ')).toBe('a, b')
    expect(joinPresent(['  Remote  ', 'Full-time'])).toBe('Remote · Full-time')
  })

  it('empty: nothing present is an empty string — the caller leaves the line out', () => {
    expect(joinPresent([])).toBe('')
    expect(joinPresent([null, undefined, '', false as unknown as string])).toBe('')
  })

  it('a zero is a value', () => {
    expect(joinPresent([0, 'years'])).toBe('0 · years')
  })

  it('invalid input: a number that is not a number is missing, like any other missing value', () => {
    expect(joinPresent([NaN, 'a', Infinity])).toBe('a')
  })

  it('a date range is two values with a dash: one side missing leaves the other alone', () => {
    expect(joinPresent(['2019', '2021'], ' – ')).toBe('2019 – 2021')
    expect(joinPresent(['2019', ''], ' – ')).toBe('2019')
    expect(joinPresent([null, '2021'], ' – ')).toBe('2021')
  })

  // Error contract: N/A — it never throws.
})

/**
 * SYN-031 — a resume that lists "SQL" twice gave two chips with the same React
 * key (a console warning on the interview page), and the same skill twice on
 * screen.
 */
describe('uniqueTexts', () => {
  it('happy path: keeps the first of each value, in order', () => {
    expect(uniqueTexts(['SQL', 'Python', 'SQL', 'Go'])).toEqual(['SQL', 'Python', 'Go'])
  })

  it('positive variants: the same word in another case or with spaces is the same value', () => {
    expect(uniqueTexts(['SQL', 'sql', ' Sql '])).toEqual(['SQL'])
    expect(uniqueTexts(['  Go ', 'Rust'])).toEqual(['Go', 'Rust'])
  })

  it('boundaries: one value, and a list with nothing repeated, come back as they are', () => {
    expect(uniqueTexts(['Go'])).toEqual(['Go'])
    expect(uniqueTexts(['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
  })

  it('empty and invalid input: nothing, blanks, and values that are not text are left out', () => {
    expect(uniqueTexts([])).toEqual([])
    expect(uniqueTexts(null)).toEqual([])
    expect(uniqueTexts(undefined)).toEqual([])
    expect(uniqueTexts(['', '  ', null, 42, 'Go'] as unknown as string[])).toEqual(['Go'])
    expect(uniqueTexts('SQL' as unknown as string[])).toEqual([])
  })

  // Error contract: N/A — it never throws.
})


/**
 * SYN-065 — the interviewer's "Today" compared `scheduled_at` with today's date
 * in UTC, so in India an interview between midnight and 5:30 AM local counted
 * as the day before. "Today" is the viewer's calendar day, the same two local
 * midnights `localDayRange()` gives the API.
 */
describe('isLocalToday', () => {
  // Pinned to a zone that is not UTC: in UTC the local day and the UTC day are
  // the same, so a UTC version would pass on CI, which runs in UTC.
  beforeAll(() => { vi.stubEnv('TZ', 'Asia/Kolkata') })
  afterAll(() => { vi.unstubAllEnvs() })
  let now: Date
  beforeAll(() => { now = new Date(2026, 9, 26, 0, 30) })

  it('runs in a zone that is not UTC', () => {
    expect(new Date(2026, 9, 26).getTimezoneOffset()).not.toBe(0)
  })
  it('happy path: a time earlier in the same local day is today', () => {
    expect(isLocalToday(new Date(2026, 9, 26, 0, 10).toISOString(), now)).toBe(true)
  })
  it('positive variant: later the same day, and a database timestamp without a zone', () => {
    expect(isLocalToday(new Date(2026, 9, 26, 23, 0).toISOString(), now)).toBe(true)
    const sameInstant = new Date(2026, 9, 26, 9, 0).toISOString().replace('T', ' ').slice(0, 19)
    expect(isLocalToday(sameInstant, now)).toBe(true)
  })
  it('boundaries: local midnight starts the day, the next midnight does not belong to it', () => {
    expect(isLocalToday(new Date(2026, 9, 26, 0, 0).toISOString(), now)).toBe(true)
    expect(isLocalToday(new Date(2026, 9, 25, 23, 59, 59, 999).toISOString(), now)).toBe(false)
    expect(isLocalToday(new Date(2026, 9, 27, 0, 0).toISOString(), now)).toBe(false)
  })
  it('invalid and empty: not today', () => {
    for (const v of ['', 'not a date', null, undefined]) expect(isLocalToday(v as any, now), String(v)).toBe(false)
  })
})

describe('greeting', () => {
  it('follows the hour of the viewer\'s clock', () => {
    expect(greeting(new Date(2026, 9, 26, 0, 0))).toBe('Good morning')
    expect(greeting(new Date(2026, 9, 26, 11, 59))).toBe('Good morning')
    expect(greeting(new Date(2026, 9, 26, 12, 0))).toBe('Good afternoon')
    expect(greeting(new Date(2026, 9, 26, 17, 59))).toBe('Good afternoon')
    expect(greeting(new Date(2026, 9, 26, 18, 0))).toBe('Good evening')
  })
})

/**
 * SYN-062 — the dashboard's date was rendered on the server (UTC) and again in
 * the browser; near midnight the two differed and React logged error #418.
 * Clock text comes from `useNow()`, which is null until the page is mounted.
 */
describe('clock text is rendered in the browser only', () => {
  const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
  for (const path of ['components/(recruiter)/Dashboard.tsx', 'components/(interviewer)/InterviewerHome.tsx', 'components/(recruiter)/InterviewList.tsx']) {
    it(`${path} reads the clock through useNow()`, () => {
      const source = read(path)
      expect(source).toContain('useNow()')
      expect(source).not.toContain('formatDateLong(new Date())')
      expect(source).not.toContain("toISOString().split('T')[0]")
      expect(source).not.toContain('new Date().getHours()')
    })
  }
})
