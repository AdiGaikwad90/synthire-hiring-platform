import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'
import { resumeFile } from '@/lib/resume-file'

describe('resumeFile — which file a candidate has, and what to call it', () => {
  it('a Word resume cannot be shown in the page, only downloaded', () => {
    expect(resumeFile({ resume_url: 'resumes/c1/x.docx' }, 'Priya Raman'))
      .toEqual({ ext: 'docx', viewable: false, filename: 'Priya_Raman_Resume.docx' })
  })

  it('anything else is served as a PDF, which the page shows', () => {
    expect(resumeFile({ resume_url: 'resumes/c1/x.pdf' }, 'Priya Raman'))
      .toEqual({ ext: 'pdf', viewable: true, filename: 'Priya_Raman_Resume.pdf' })
  })

  it('no stored file is no file', () => {
    for (const c of [{}, { resume_url: null }, { resume_url: '' }, null, undefined]) {
      expect(resumeFile(c as any, 'A'), JSON.stringify(c)).toBeNull()
    }
  })
})

/**
 * SYN-061 — the interview room showed only the parsed data for a Word resume:
 * no note that it cannot be previewed and no way to get the file, which the
 * candidate page offers. Components are Tier D, so this is a tripwire on the
 * source: both screens use the one helper and the one note.
 */
describe('Word resumes — the note and the download on both screens', () => {
  const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
  for (const path of ['components/(recruiter)/CandidateDetail.tsx', 'components/(interviewer)/InterviewConduct.tsx']) {
    it(`${path} says a Word file cannot be previewed and offers the download`, () => {
      const source = read(path)
      expect(source).toContain('{WORD_PREVIEW_NOTE}')
      expect(source).toContain('downloadResume(')
      expect(source).toContain('Download .docx')
    })
  }
})
