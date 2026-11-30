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
 * The values below are the shape the parser stores: school, degree, field, year.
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

  it('a degree that names the field in other letters, or with punctuation around it, still names it', () => {
    expect(educationDisplay({ degree: 'MASTER OF ARTS', field: 'Arts' }).qualification).toBe('MASTER OF ARTS')
    expect(educationDisplay({ degree: 'B.Tech (Computer Science)', field: 'Computer Science' }).qualification).toBe('B.Tech (Computer Science)')
    expect(educationDisplay({ degree: 'BSc, Physics', field: 'physics' }).qualification).toBe('BSc, Physics')
  })

  it('takes a year given as a number', () => {
    expect(educationDisplay({ degree: 'BA', year: 2023 }).dates).toBe('2023')
  })
})

describe('educationDisplay — boundaries', () => {
  it('a field alone, or a degree alone, is shown as it is', () => {
    expect(educationDisplay({ field: 'Graphic Design' }).qualification).toBe('Graphic Design')
    expect(educationDisplay({ degree: 'BA' }).qualification).toBe('BA')
  })

  // The field is "already named" only as whole words. As letters inside another
  // word it is a different thing, and hiding it would lose the field of study.
  it('a field that is only letters inside a word of the degree is shown', () => {
    expect(educationDisplay({ degree: 'Bachelor of Fine Arts', field: 'Art' }).qualification).toBe('Bachelor of Fine Arts · Art')
    expect(educationDisplay({ degree: 'Bachelor of Engineering', field: 'EE' }).qualification).toBe('Bachelor of Engineering · EE')
    expect(educationDisplay({ degree: 'B.Sc. Physics', field: 'CS' }).qualification).toBe('B.Sc. Physics · CS')
    expect(educationDisplay({ degree: 'MBA', field: 'BA' }).qualification).toBe('MBA · BA')
  })

  it('a field with characters that mean something in a pattern is read as text', () => {
    expect(educationDisplay({ degree: 'B.S.', field: 'C++ (Systems)' }).qualification).toBe('B.S. · C++ (Systems)')
    expect(educationDisplay({ degree: 'Diploma in C++ (Systems)', field: 'C++ (Systems)' }).qualification).toBe('Diploma in C++ (Systems)')
    expect(educationDisplay({ degree: 'BA', field: '.*' }).qualification).toBe('BA · .*')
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
    expect(educationDisplay({ school: { name: 'MIT' }, degree: ['BA'], field: null, year: NaN }))
      .toEqual({ qualification: '', school: '', dates: '' })
  })
})

// Error contract: N/A — it never throws.

describe('education on the screens', () => {
  // The screens are components (Tier D), so this reads their source. Each place that
  // drew an entry by hand read `.degree` itself; they all go through the helper now.
  it('no component reads `.degree` itself, under any name', () => {
    for (const file of sourceFiles('components')) {
      expect(readFileSync(file, 'utf8'), `${file} must use educationDisplay()`).not.toMatch(/\.degree\b/)
    }
  })

  it('the candidate page (three places) and the interview room (one) use the helper', () => {
    const uses = (path: string) => readFileSync(join(ROOT, path), 'utf8').split('educationDisplay(').length - 1
    expect(uses('components/(recruiter)/CandidateDetail.tsx')).toBe(3)
    expect(uses('components/(interviewer)/InterviewConduct.tsx')).toBe(1)
  })
})
