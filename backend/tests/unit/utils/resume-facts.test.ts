import { describe, it, expect } from 'vitest'
import { yearsOfExperience, highestDegree } from '../../../src/utils/resume-facts'

/**
 * SYN-112. The candidate filters "Min years" and "Education" read nothing:
 * the list rows carried neither. These two read them from the parsed resume —
 * the model's JSON, so any field can be missing, not text, or free-form.
 *
 * Years count both end months, as a resume does: "Jan 2019 – Dec 2022" is four
 * years, not 3.9, and four such jobs in a row are four years, not 3.7. With the
 * end month left out, Min years 4 dropped someone who worked four years.
 */

const NOW = new Date('2026-12-16T12:00:00Z')
const job = (from: unknown, to: unknown) => ({ company: 'Acme', role: 'Engineer', from, to })

describe('yearsOfExperience — happy path', () => {
  it('adds up the jobs, in years to one decimal', () => {
    expect(yearsOfExperience([job('Jan 2018', 'Jan 2020'), job('Mar 2020', 'Sep 2023')], NOW)).toBe(5.7)
  })

  it('counts a current job up to now', () => {
    for (const to of ['Present', 'current', 'Now', 'Today', 'ongoing', 'Till date', 'to date', 'Presently', 'Actualmente', 'a la fecha', 'en curso', 'laufend']) {
      expect(yearsOfExperience([job('Dec 2024', to)], NOW), to).toBe(2.1)
    }
  })

  it('counts the end month: a calendar year is one year, and four in a row are four', () => {
    expect(yearsOfExperience([job('Jan 2019', 'Dec 2022')], NOW)).toBe(4)
    expect(yearsOfExperience([job('Jan 2019', 'Dec 2019'), job('Jan 2020', 'Dec 2020'), job('Jan 2021', 'Dec 2021'), job('Jan 2022', 'Dec 2022')], NOW)).toBe(4)
  })
})

describe('yearsOfExperience — positive variants', () => {
  it('reads full month names, numeric months and years alone', () => {
    expect(yearsOfExperience([job('September 2019', 'March 2021')], NOW)).toBe(1.6)
    expect(yearsOfExperience([job('2019-09', '2021-03')], NOW)).toBe(1.6)
    expect(yearsOfExperience([job('09/2019', '3/2021')], NOW)).toBe(1.6)
    expect(yearsOfExperience([job('2019-09-15', '2021-03-01')], NOW)).toBe(1.6)
    // A full date is read day first: the number next to the year is the month.
    expect(yearsOfExperience([job('15/09/2019', '01/03/2021')], NOW)).toBe(1.6)
    // A year alone is read as January: "2016 – 2019" is January to January, 37 months.
    expect(yearsOfExperience([job('2016', '2019')], NOW)).toBe(3.1)
  })

  it('reads Spanish and German month names and words for "now" (the resumes it gets include both)', () => {
    expect(yearsOfExperience([job('Abr 2021', 'Actualidad'), job('Sep 2018', 'Mar 2021')], NOW)).toBe(8.3)
    expect(yearsOfExperience([job('Ene 2020', 'Dic 2020')], NOW)).toBe(1)
    // "Hasta la fecha" is the usual Spanish end of a current job.
    expect(yearsOfExperience([job('Ene 2020', 'Hasta la fecha')], NOW)).toBe(7)
    expect(yearsOfExperience([job('Okt 2019', 'heute')], NOW)).toBe(7.3)
    expect(yearsOfExperience([job('Mär 2020', 'Dez 2020'), job('Mai 2024', 'aktuell')], NOW)).toBe(3.5)
  })

  it('reads the year of a start date that also holds a word for "now"', () => {
    // The parse can put the whole range in `from`. Read as "now", the job was 0 years.
    expect(yearsOfExperience([job('2019 – Present', 'Present')], NOW)).toBe(8)
  })

  it('counts overlapping jobs once', () => {
    expect(yearsOfExperience([job('Jan 2018', 'Jan 2022'), job('Jan 2020', 'Jan 2021')], NOW)).toBe(4.1)
    expect(yearsOfExperience([job('Jan 2020', 'Jan 2022'), job('Jan 2018', 'Jan 2021')], NOW)).toBe(4.1)
  })

  it('keeps the gap between two jobs out', () => {
    expect(yearsOfExperience([job('Jan 2015', 'Jan 2016'), job('Jan 2020', 'Jan 2021')], NOW)).toBe(2.2)
  })

  it('pins a limit: a month name in a language it does not know is read as January', () => {
    // French "juin 2019 – août 2021" is 27 months; read as January to January it is 25.
    expect(yearsOfExperience([job('juin 2019', 'août 2021')], NOW)).toBe(2.1)
    // A name that starts like a known one is read: French "mars" and "septembre".
    expect(yearsOfExperience([job('mars 2019', 'septembre 2019')], NOW)).toBe(0.6)
    // Portuguese "março" is read as March and "setembro" as January: the end is before the start, so the job is skipped.
    expect(yearsOfExperience([job('março 2019', 'setembro 2019')], NOW)).toBeNull()
    // Spanish "Setiembre" too: only "Septiembre" is known. 16 months are read as two years.
    // "set" is not added as a month: it also starts English words ("set to end Dec 2020").
    expect(yearsOfExperience([job('Setiembre 2019', 'Dic 2020')], NOW)).toBe(2)
  })

  it('pins a limit: a US date, month first, is misread', () => {
    // The day is over 12, so it is no month: January of the year.
    expect(yearsOfExperience([job('06/15/2019', '03/01/2021')], NOW)).toBe(2.1)
    // The day is 1 to 12, so it is read as the month: 14 months are read as three years.
    expect(yearsOfExperience([job('12/01/2019', '01/12/2021')], NOW)).toBe(3)
  })
})

describe('yearsOfExperience — boundaries', () => {
  it('counts one month for a job that starts and ends in the same month', () => {
    expect(yearsOfExperience([job('May 2020', 'May 2020')], NOW)).toBe(0.1)
  })

  it('stops a job at now when its end is in the future, and skips one that starts in the future', () => {
    expect(yearsOfExperience([job('Dec 2024', 'Dec 2030')], NOW)).toBe(2.1)
    expect(yearsOfExperience([job('Jan 2030', 'Present')], NOW)).toBeNull()
  })
})

describe('yearsOfExperience — invalid input', () => {
  it('skips a job without a readable start or end, or that ends before it starts', () => {
    expect(yearsOfExperience([job('', 'Present'), job('sometime', '2020'), job('2019', 'n/a'), job('2021', '2019')], NOW)).toBeNull()
    expect(yearsOfExperience([job(2019, 2021), job(null, undefined), null, 'text'], NOW)).toBeNull()
  })

  it('counts the readable jobs and skips the rest', () => {
    expect(yearsOfExperience([job('Jan 2020', 'Jan 2021'), job('unknown', 'Present')], NOW)).toBe(1.1)
  })

  it('ignores a month number out of range and reads the year', () => {
    expect(yearsOfExperience([job('2019-13', '2021-00')], NOW)).toBe(2.1)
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
    ['Ph.D.', 'phd'], ['Doctor of Philosophy', 'phd'], ['Doctorate in Physics', 'phd'], ['DPhil', 'phd'], ['MD', 'phd'], ['Doctorado', 'phd'], ['Dr. rer. nat.', 'phd'], ['JD', 'phd'], ['PharmD', 'phd'], ['Ph. D.', 'phd'], ['Ph D', 'phd'], ['D. Phil.', 'phd'],
    ['Master of Science', 'masters'], ["Master's", 'masters'], ['MBA', 'masters'], ['M.Tech', 'masters'], ['MSc', 'masters'], ['M.A.', 'masters'], ['M.Eng', 'masters'], ['Máster en Datos', 'masters'], ['MPhil', 'masters'], ['M. Tech', 'masters'], ['M Sc', 'masters'], ['M.E.', 'masters'], ['ME', 'masters'], ['MPH', 'masters'], ['MSW', 'masters'], ['Maestría en Finanzas', 'masters'], ['ME (Computer Science)', 'masters'], ['M.E. in CSE', 'masters'], ['M E', 'masters'], ['LL. M. in Tax Law', 'masters'], ['M. B. A.', 'masters'], ['M B A', 'masters'], ['M SW', 'masters'], ['M PH', 'masters'], ['B.E./M.E.', 'masters'], ['B.E. + M.E. Dual Degree', 'masters'], ['Dual Degree (B.E. & M.E.)', 'masters'], ['Integrated BE-ME', 'masters'], ['"M.E." Structural', 'masters'],
    ['Bachelor of Engineering', 'bachelors'], ["Bachelor's degree", 'bachelors'], ['B.Tech', 'bachelors'], ['BS', 'bachelors'], ['B.A.', 'bachelors'], ['B.E.', 'bachelors'], ['BCom', 'bachelors'], ['Licenciatura en Economía', 'bachelors'], ['Grado en Ingeniería Informática', 'bachelors'], ['LLB', 'bachelors'], ['B. Tech', 'bachelors'], ['B Tech', 'bachelors'], ['B Sc', 'bachelors'], ['MBBS', 'bachelors'], ['Ingeniero Industrial', 'bachelors'], ['Ingeniería en Sistemas', 'bachelors'], ['Ingenieria de Software', 'bachelors'], ['B. E. in Civil', 'bachelors'], ['LL. B.', 'bachelors'], ['Licenciado en Derecho', 'bachelors'], ['Licenciada en Química', 'bachelors'], ['B. B. A.', 'bachelors'], ['(B.E.) Mechanical Engineering', 'bachelors'], ['M BBS', 'bachelors'],
    ['High School Diploma', 'high_school'], ['Secondary School Certificate', 'high_school'], ['GED', 'high_school'], ['A-Levels', 'high_school'], ['Abitur', 'high_school'], ['Associate Degree', 'high_school'], ['Diploma in Mechanical Engineering', 'high_school'], ['Bachillerato', 'high_school'], ['Ciclo Formativo de Grado Superior', 'high_school'], ['Técnico de Grado Medio en Sistemas', 'high_school'],
  ])('reads "%s" as %s', (degree, level) => {
    expect(highestDegree([edu(degree)])).toBe(level)
  })
})

describe('highestDegree — boundaries', () => {
  it('does not take a word that only contains a degree for one', () => {
    // "Medicine" holds "med", "Basic" holds "ba", "Mass Communication" holds "ma".
    expect(highestDegree([edu('Medicine course'), edu('Basic training'), edu('Mass Communication certificate')])).toBeNull()
    // A lone "B" or "M" joins the next word ("B Tech"); that must not make a degree of these.
    expect(highestDegree([edu('Pre-Med track'), edu('Plan B certificate'), edu('Vitamin M study')])).toBeNull()
    // "JD Edwards" is a product, not a Juris Doctor.
    expect(highestDegree([edu('JD Edwards certificate')])).toBeNull()
  })

  it('reads "ME" and "BE" as a degree only where they lead the text: after another degree they are a major or a word', () => {
    // "ME" is mechanical engineering here. Read as a master's, a bachelor passed "Master's or higher".
    for (const d of ['BS in ME', 'B.Tech (ME)', 'BTech, ME', 'B.E. Mechanical (ME)']) expect(highestDegree([edu(d)]), d).toBe('bachelors')
    expect(highestDegree([edu('Diploma in ME')])).toBe('high_school')
    // "be" is also an English word.
    expect(highestDegree([edu('High School Diploma (to be awarded)')])).toBe('high_school')
  })

  it('pins a limit: a product or a title that reads like a degree counts as one', () => {
    // A word list cannot tell "MS Office" from an M.S., or "Dr." in a name from a doctorate.
    expect(highestDegree([edu('MS Office certificate')])).toBe('masters')
    expect(highestDegree([edu('Course with Dr. Smith')])).toBe('phd')
    // A lone "B" joins a lone "A" wherever the two stand.
    expect(highestDegree([edu('Grade B A-Levels')])).toBe('bachelors')
  })

  it('pins a limit: an "M.E." or "B.E." is read only where it leads the text, or as "M.E." joined to a "B.E."', () => {
    // After a comma "ME" can be a major ("BTech, ME"), so the lower level is kept.
    expect(highestDegree([edu('B.E, M.E')])).toBe('bachelors')
    expect(highestDegree([edu('Bachelor of Engineering / M.E.')])).toBe('bachelors')
    expect(highestDegree([edu('Integrated M.E.')])).toBeNull()
    expect(highestDegree([edu('Engineering degree (B.E.)')])).toBeNull()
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
