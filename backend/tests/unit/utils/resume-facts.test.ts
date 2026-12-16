import { describe, it, expect } from 'vitest'
import { yearsOfExperience, highestDegree } from '../../../src/utils/resume-facts'

/**
 * SYN-112. The candidate filters "Min years" and "Education" read nothing:
 * the list rows carried neither. These two read them from the parsed resume —
 * the model's JSON, so any field can be missing, not text, or free-form.
 */

const NOW = new Date('2026-12-16T12:00:00Z')
const job = (from: unknown, to: unknown) => ({ company: 'Acme', role: 'Engineer', from, to })

describe('yearsOfExperience — happy path', () => {
  it('adds up the jobs, in years to one decimal', () => {
    expect(yearsOfExperience([job('Jan 2018', 'Jan 2020'), job('Mar 2020', 'Sep 2023')], NOW)).toBe(5.5)
  })

  it('counts a current job up to now', () => {
    for (const to of ['Present', 'current', 'Now', 'Today', 'ongoing']) {
      expect(yearsOfExperience([job('Dec 2024', to)], NOW), to).toBe(2)
    }
  })
})

describe('yearsOfExperience — positive variants', () => {
  it('reads full month names, numeric months and years alone', () => {
    expect(yearsOfExperience([job('September 2019', 'March 2021')], NOW)).toBe(1.5)
    expect(yearsOfExperience([job('2019-09', '2021-03')], NOW)).toBe(1.5)
    expect(yearsOfExperience([job('09/2019', '3/2021')], NOW)).toBe(1.5)
    expect(yearsOfExperience([job('2019-09-15', '2021-03-01')], NOW)).toBe(1.5)
    // A year alone is read as January: "2016 – 2019" is three years.
    expect(yearsOfExperience([job('2016', '2019')], NOW)).toBe(3)
  })

  it('reads Spanish and German month names and words for "now" (the resumes it gets include both)', () => {
    expect(yearsOfExperience([job('Abr 2021', 'Actualidad'), job('Sep 2018', 'Mar 2021')], NOW)).toBe(8.2)
    expect(yearsOfExperience([job('Ene 2020', 'Dic 2020')], NOW)).toBe(0.9)
    expect(yearsOfExperience([job('Okt 2019', 'heute')], NOW)).toBe(7.2)
    expect(yearsOfExperience([job('Mär 2020', 'Dez 2020'), job('Mai 2024', 'aktuell')], NOW)).toBe(3.3)
  })

  it('counts overlapping jobs once', () => {
    expect(yearsOfExperience([job('Jan 2018', 'Jan 2022'), job('Jan 2020', 'Jan 2021')], NOW)).toBe(4)
    expect(yearsOfExperience([job('Jan 2020', 'Jan 2022'), job('Jan 2018', 'Jan 2021')], NOW)).toBe(4)
  })

  it('keeps the gap between two jobs out', () => {
    expect(yearsOfExperience([job('Jan 2015', 'Jan 2016'), job('Jan 2020', 'Jan 2021')], NOW)).toBe(2)
  })
})

describe('yearsOfExperience — boundaries', () => {
  it('gives 0 for a job that starts and ends in the same month', () => {
    expect(yearsOfExperience([job('May 2020', 'May 2020')], NOW)).toBe(0)
  })

  it('stops a job at now when its end is in the future, and skips one that starts in the future', () => {
    expect(yearsOfExperience([job('Dec 2024', 'Dec 2030')], NOW)).toBe(2)
    expect(yearsOfExperience([job('Jan 2030', 'Present')], NOW)).toBeNull()
  })
})

describe('yearsOfExperience — invalid input', () => {
  it('skips a job without a readable start or end, or that ends before it starts', () => {
    expect(yearsOfExperience([job('', 'Present'), job('sometime', '2020'), job('2019', 'n/a'), job('2021', '2019')], NOW)).toBeNull()
    expect(yearsOfExperience([job(2019, 2021), job(null, undefined), null, 'text'], NOW)).toBeNull()
  })

  it('counts the readable jobs and skips the rest', () => {
    expect(yearsOfExperience([job('Jan 2020', 'Jan 2021'), job('unknown', 'Present')], NOW)).toBe(1)
  })

  it('ignores a month number out of range and reads the year', () => {
    expect(yearsOfExperience([job('2019-13', '2021-00')], NOW)).toBe(2)
  })

  it('gives null for anything that is not a list', () => {
    for (const v of [null, undefined, '[]', 42, {}]) expect(yearsOfExperience(v, NOW), String(v)).toBeNull()
  })
})

describe('yearsOfExperience — empty', () => {
  it('gives null for no jobs: no data is not zero years', () => {
    expect(yearsOfExperience([], NOW)).toBeNull()
  })
})

const edu = (degree: unknown) => ({ school: 'Uni', degree, field: 'CS', year: '2018' })

describe('highestDegree — happy path', () => {
  it('gives the highest level of all entries', () => {
    expect(highestDegree([edu('B.Sc. Computer Science'), edu('M.S.'), edu('High School Diploma')])).toBe('masters')
  })
})

describe('highestDegree — positive variants', () => {
  it.each([
    ['Ph.D.', 'phd'], ['Doctor of Philosophy', 'phd'], ['Doctorate in Physics', 'phd'], ['DPhil', 'phd'], ['MD', 'phd'], ['Doctorado', 'phd'], ['Dr. rer. nat.', 'phd'],
    ['Master of Science', 'masters'], ["Master's", 'masters'], ['MBA', 'masters'], ['M.Tech', 'masters'], ['MSc', 'masters'], ['M.A.', 'masters'], ['M.Eng', 'masters'], ['Máster en Datos', 'masters'], ['MPhil', 'masters'],
    ['Bachelor of Engineering', 'bachelors'], ["Bachelor's degree", 'bachelors'], ['B.Tech', 'bachelors'], ['BS', 'bachelors'], ['B.A.', 'bachelors'], ['B.E.', 'bachelors'], ['BCom', 'bachelors'], ['Licenciatura en Economía', 'bachelors'], ['Grado en Ingeniería Informática', 'bachelors'], ['LLB', 'bachelors'],
    ['High School Diploma', 'high_school'], ['Secondary School Certificate', 'high_school'], ['GED', 'high_school'], ['A-Levels', 'high_school'], ['Abitur', 'high_school'], ['Associate Degree', 'high_school'], ['Diploma in Mechanical Engineering', 'high_school'],
  ])('reads "%s" as %s', (degree, level) => {
    expect(highestDegree([edu(degree)])).toBe(level)
  })
})

describe('highestDegree — boundaries', () => {
  it('does not take a word that only contains a degree for one', () => {
    // "Medicine" holds "med", "Basic" holds "ba", "Mass Communication" holds "ma".
    expect(highestDegree([edu('Medicine course'), edu('Basic training'), edu('Mass Communication certificate')])).toBeNull()
  })
})

describe('highestDegree — invalid input', () => {
  it('skips an entry whose degree is missing, not text or unknown', () => {
    expect(highestDegree([edu(''), edu(null), edu(42), { school: 'Uni' }, null, 'text', edu('Certificate in Sales')])).toBeNull()
  })

  it('gives null for anything that is not a list', () => {
    for (const v of [null, undefined, '[]', 42, {}]) expect(highestDegree(v), String(v)).toBeNull()
  })
})

describe('highestDegree — empty', () => {
  it('gives null for no entries', () => {
    expect(highestDegree([])).toBeNull()
  })
})

// Error contract: N/A — both are total functions; bad input gives null, never a throw.
