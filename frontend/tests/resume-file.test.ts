import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, sourceFiles } from './source-files'
import { WORD_PREVIEW_NOTE, pdfFrameUrl, resumeFile } from '@/lib/resume-file'

describe('resumeFile — which file a candidate has, and what to call it', () => {
  it('a Word resume is not a file that the browser shows in a frame by itself', () => {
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
 * SYN-147 — Chrome's PDF viewer opened in the frame with its panel of page
 * pictures and its own bar, and about 125 px of a resume was left to see.
 */
describe('pdfFrameUrl — the address of a PDF for a frame', () => {
  it('asks the viewer for no bar, no side panel and a page as wide as the frame', () => {
    expect(pdfFrameUrl('blob:http://localhost:3000/abc')).toBe('blob:http://localhost:3000/abc#toolbar=0&navpanes=0&view=FitH')
  })

  it('every frame of the app that shows a PDF uses it', () => {
    const frames: Record<string, number> = {
      'components/(recruiter)/CandidateDetail.tsx': 1,
      'components/(recruiter)/FailedUploadView.tsx': 1,
      'components/(recruiter)/Jobs.tsx': 1,
      'components/(interviewer)/InterviewConduct.tsx': 2,
    }
    for (const path of [...sourceFiles('components'), ...sourceFiles('app')]) {
      const source = readFileSync(join(ROOT, path), 'utf8')
      // A frame with an address. The frame of a Word file has `srcDoc` and no address.
      const withAddress = source.match(/<iframe\b[^>]*?\bsrc=\{[^}]*\}/g) ?? []
      expect(withAddress, path).toHaveLength(frames[path] ?? 0)
      for (const frame of withAddress) expect(frame, path).toMatch(/\bsrc=\{pdfFrameUrl\(\w+\)\}$/)
    }
  })
})

/**
 * The job page saved a job description file with a link that was not in the
 * page, which some browsers do not save from. saveFile() is the one function
 * that saves a file (its own test is in resume-download.test.ts).
 */
describe('saveFile — each screen saves a file with it', () => {
  it('no screen makes a link in code to save a file: such a link is not in the page', () => {
    for (const path of [...sourceFiles('components'), ...sourceFiles('app')]) {
      expect(readFileSync(join(ROOT, path), 'utf8'), path).not.toMatch(/createElement\((["'])a\1\)/)
    }
  })

  it('the job page saves the job description file with it', () => {
    expect(readFileSync(join(ROOT, 'components/(recruiter)/Jobs.tsx'), 'utf8')).toContain('saveFile(fileUrl, file.filename)')
  })
})

/**
 * SYN-061 — the interview room showed only the parsed data for a Word resume:
 * no note that it cannot be previewed and no way to get the file, which the
 * candidate page offers. Components are Tier D, so this is a tripwire on the
 * source: both screens use the one helper and the one note.
 *
 * SYN-159 — a Word resume is shown as its own pages now. The note is for a file
 * that cannot be drawn, and it must not say that no Word file has a preview.
 */
describe('Word resumes — the note and the download on both screens', () => {
  it('the note is about this file, not about every Word file', () => {
    expect(WORD_PREVIEW_NOTE).toBe('This Word file cannot be shown as pages. Showing the parsed resume instead.')
  })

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

/**
 * SYN-063 — the parsed resume on the candidate page showed the AI's verdict
 * ("Strong fit with 6 years…") under "Summary", as if the candidate wrote it.
 * The parser keeps no summary of the resume's own, so the parsed resume has no
 * Summary section; the verdict is shown in the "AI summary" card only.
 */
describe('the parsed resume shows what the resume says, not the AI', () => {
  it('ResumePreview renders no AI analysis', () => {
    const source = readFileSync(join(ROOT, 'components/(recruiter)/CandidateDetail.tsx'), 'utf8')
    const start = source.indexOf('const ResumePreview')
    expect(start).toBeGreaterThan(-1)
    const preview = source.slice(start, source.indexOf('\n);', start))
    expect(preview).not.toMatch(/ai_analysis|Summary/)
  })
})
