import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { cn, initials, formatDate, formatDateLong, formatTime, formatDateTime, formatRelative, localDayRange, humanize } from '@/lib/utils'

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

