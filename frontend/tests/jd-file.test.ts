import { describe, it, expect } from 'vitest'
import { JD_WORD_NOTE, jdFile } from '@/lib/jd-file'

/**
 * SYN-033 — a job description uploaded with a job was kept, but the job page
 * had no way to open it: only the interview room showed it. The job page now
 * offers the file to view (a PDF) and to download, under a name that says
 * which job it is — and with the right ending: the interview room saves a Word
 * file as "JobDescription.pdf".
 *
 * SYN-160 — a Word job description is drawn as its pages on both screens, so the
 * helper no longer says "cannot be viewed"; the screens ask for the type (`ext`).
 */
const job = (jd_url: string | null, title: string | null = 'Senior Data Engineer') => ({ title, jd_url })

describe('jdFile — happy path', () => {
  it('a PDF is named as one, and is saved under the job\'s name', () => {
    expect(jdFile(job('jd/c1/j1.pdf'))).toEqual({
      ext: 'pdf', kind: 'PDF', filename: 'Senior Data Engineer - job description.pdf',
    })
  })
})

describe('jdFile — positive variants', () => {
  it('a Word file is named as one and keeps its ending; nothing says that it cannot be viewed', () => {
    expect(jdFile(job('jd/c1/j1.docx'))).toEqual({
      ext: 'docx', kind: 'Word (.docx)', filename: 'Senior Data Engineer - job description.docx',
    })
  })

  // The API tests for a lower-case ".docx" and serves everything else as a PDF.
  // Stored names are made by the API, in lower case; the page reads them the same way.
  it('the ending is read as the API reads it: only a lower-case .docx is a Word file', () => {
    expect(jdFile(job('jd/c1/j1.DOCX'))?.ext).toBe('pdf')
    expect(jdFile(job('jd/c1/j1.PDF'))?.ext).toBe('pdf')
  })
})

describe('jdFile — empty', () => {
  it('a job with no file has nothing to offer', () => {
    expect(jdFile(job(null))).toBeNull()
    expect(jdFile(job(''))).toBeNull()
    expect(jdFile(null)).toBeNull()
    expect(jdFile(undefined)).toBeNull()
  })

  it('a job with no title still gets a file name', () => {
    expect(jdFile(job('jd/c1/j1.pdf', null))?.filename).toBe('Job description.pdf')
    expect(jdFile(job('jd/c1/j1.pdf', '   '))?.filename).toBe('Job description.pdf')
  })
})

describe('jdFile — boundaries', () => {
  it('a title of 80 characters is kept whole; a longer one is cut to 80, and the ending stays', () => {
    expect(jdFile(job('jd/c1/j1.pdf', 'x'.repeat(80)))?.filename).toBe(`${'x'.repeat(80)} - job description.pdf`)
    expect(jdFile(job('jd/c1/j1.pdf', 'x'.repeat(81)))?.filename).toBe(`${'x'.repeat(80)} - job description.pdf`)
    expect(jdFile(job('jd/c1/j1.docx', 'x'.repeat(300)))?.filename).toBe(`${'x'.repeat(80)} - job description.docx`)
  })

  it('a cut that ends on a space leaves no space before the rest of the name', () => {
    expect(jdFile(job('jd/c1/j1.pdf', `${'x'.repeat(79)} yyy`))?.filename).toBe(`${'x'.repeat(79)} - job description.pdf`)
  })

  // The API serves every stored file that is not .docx as a PDF; the page says the same.
  it('any other ending is treated as the API treats it: a PDF', () => {
    expect(jdFile(job('jd/c1/j1'))?.ext).toBe('pdf')
    expect(jdFile(job('jd/c1/j1.doc'))?.ext).toBe('pdf')
  })
})

describe('jdFile — invalid and hostile input', () => {
  // The title is typed by a recruiter and becomes a file name on someone's disk.
  it('characters a file name cannot hold, and path parts, are taken out of the title', () => {
    expect(jdFile(job('jd/c1/j1.pdf', '../../etc/passwd'))?.filename).toBe('etc passwd - job description.pdf')
    expect(jdFile(job('jd/c1/j1.pdf', 'C:\\\\Windows\\\\cmd.exe'))?.filename).toBe('C Windows cmd.exe - job description.pdf')
    expect(jdFile(job('jd/c1/j1.pdf', 'Lead <Engineer> "Platform" | A/B?*'))?.filename).toBe('Lead Engineer Platform A B - job description.pdf')
    expect(jdFile(job('jd/c1/j1.pdf', 'Data\nEngineer\t(Remote)'))?.filename).toBe('Data Engineer (Remote) - job description.pdf')
    expect(jdFile(job('jd/c1/j1.pdf', '...'))?.filename).toBe('Job description.pdf')
  })

  it('dots and spaces at either end of the title are dropped', () => {
    expect(jdFile(job('jd/c1/j1.pdf', '..Engineer...'))?.filename).toBe('Engineer - job description.pdf')
    expect(jdFile(job('jd/c1/j1.pdf', ' Engineer. '))?.filename).toBe('Engineer - job description.pdf')
  })

  it('control characters are taken out, not only line breaks', () => {
    expect(jdFile(job('jd/c1/j1.pdf', 'Data\u0001Engineer\u001f'))?.filename).toBe('Data Engineer - job description.pdf')
    expect(jdFile(job('jd/c1/j1.pdf', 'Data\u007fEngineer'))?.filename).toBe('Data Engineer - job description.pdf')
  })

  // U+202E turns the rest of a name around on screen: "…\u202Efdp.exe" reads as "…exe.pdf".
  it('characters that change the direction of the text are taken out', () => {
    expect(jdFile(job('jd/c1/j1.pdf', 'Lead\u202Eexe\u2066.\u200f'))?.filename).toBe('Lead exe - job description.pdf')
  })

  it('values that are not text are ignored', () => {
    expect(jdFile({ title: 42 as unknown as string, jd_url: 'jd/c1/j1.pdf' })?.filename).toBe('Job description.pdf')
    expect(jdFile({ title: 'Job', jd_url: 42 as unknown as string })).toBeNull()
  })
})

// Error contract: N/A — it never throws.

describe('JD_WORD_NOTE — for a Word job description that could not be drawn', () => {
  it('says what is wrong and what to do, and does not speak of a resume', () => {
    expect(JD_WORD_NOTE).toBe('This Word file cannot be shown as pages. Download it to read it.')
  })
})
