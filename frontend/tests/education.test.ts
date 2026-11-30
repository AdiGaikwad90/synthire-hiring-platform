import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { educationDisplay } from '@/lib/education'
import { ROOT, sourceFiles } from './source-files'

/**
 * SYN-036 — a candidate's education read "B.S." on the Overview and the Resume
 * breakdown, while the parsed resume had the field of study ("Computer
 * Engineering"): four places drew an education entry, each its own way, and
 * only one showed the field — and that one printed it twice when the degree
 * already named it ("M.S. Computer Science · Computer Science").
 *
 * The values below are the shapes the parser really stores (school, degree,
 * field, year), plus the older keys some rows still carry (institution, from, to).
 */
describe('educationDisplay — happy path', () => {
  it('gives the degree with its field, the school, and the year', () => {
    expect(educationDisplay({ school: 'University of Washington', degree: 'B.S.', field: 'Computer Engineering', year: '2017' }))
      .toEqual({ qualification: 'B.S. · Computer Engineering', school: 'University of Washington', dates: '2017' })
  })
})

describe('educationDisplay — positive variants', () => {
  it('does not repeat a field the degree already names', () => {
    expect(educationDisplay({ degree: 'M.S. Computer Science', field: 'Computer Science' }).qualification).toBe('M.S. Computer Science')
    expect(educationDisplay({ degree: 'b.tech computer engineering', field: 'Computer Engineering' }).qualification).toBe('b.tech computer engineering')
  })

  it('reads the older keys: institution, from and to', () => {
    expect(educationDisplay({ institution: 'MIT', degree: 'PhD', field: 'Physics', from: '2010', to: '2015' }))
      .toEqual({ qualification: 'PhD · Physics', school: 'MIT', dates: '2010 – 2015' })
  })

  it('prefers institution over school, and a range over a single year', () => {
    const shown = educationDisplay({ institution: 'MIT', school: 'Other', degree: 'BA', from: '2010', year: '2014' })
    expect(shown.school).toBe('MIT')
    expect(shown.dates).toBe('2010')
  })

  it('takes a year given as a number', () => {
    expect(educationDisplay({ degree: 'BA', year: 2023 }).dates).toBe('2023')
    expect(educationDisplay({ degree: 'BA', from: 2019, to: 2023 }).dates).toBe('2019 – 2023')
  })
})

describe('educationDisplay — boundaries', () => {
  it('a field alone, or a degree alone, is shown as it is', () => {
    expect(educationDisplay({ field: 'Graphic Design' }).qualification).toBe('Graphic Design')
    expect(educationDisplay({ degree: 'BA' }).qualification).toBe('BA')
  })

  it('an end year alone is still a date', () => {
    expect(educationDisplay({ degree: 'BA', to: '2023' }).dates).toBe('2023')
  })

  it('spaces around a value are dropped, and a value of spaces is nothing', () => {
    expect(educationDisplay({ school: '  MIT ', degree: ' BA ', field: '   ', year: ' 2020 ' }))
      .toEqual({ qualification: 'BA', school: 'MIT', dates: '2020' })
  })
})

describe('educationDisplay — empty', () => {
  it('an entry with nothing in it gives three empty texts, never "undefined"', () => {
    expect(educationDisplay({})).toEqual({ qualification: '', school: '', dates: '' })
  })
})

describe('educationDisplay — invalid input', () => {
  // The column is JSON the model wrote: an entry can be anything.
  it('an entry that is not an object gives three empty texts', () => {
    for (const entry of [null, undefined, 'B.S.', 42, ['B.S.'], true]) {
      expect(educationDisplay(entry), JSON.stringify(entry)).toEqual({ qualification: '', school: '', dates: '' })
    }
  })

  it('values that are not text or a number are ignored', () => {
    expect(educationDisplay({ school: { name: 'MIT' }, degree: ['BA'], field: null, year: NaN, from: {}, to: false }))
      .toEqual({ qualification: '', school: '', dates: '' })
  })
})

// Error contract: N/A — it never throws.

describe('education on the screens', () => {
  // The screens are components (Tier D), so this reads their source. Each place that
  // drew an entry by hand read `.degree` itself; they all go through the helper now.
  it('no component reads the degree of an entry itself', () => {
    for (const file of sourceFiles('components')) {
      expect(readFileSync(file, 'utf8'), `${file} must use educationDisplay()`).not.toMatch(/\be\.degree\b/)
    }
  })

  it('the candidate page (three places) and the interview room (one) use the helper', () => {
    const uses = (path: string) => readFileSync(join(ROOT, path), 'utf8').split('educationDisplay(').length - 1
    expect(uses('components/(recruiter)/CandidateDetail.tsx')).toBe(3)
    expect(uses('components/(interviewer)/InterviewConduct.tsx')).toBe(1)
  })
})
