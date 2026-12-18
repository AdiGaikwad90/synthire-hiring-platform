import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'
import { fitDocxFrame } from '@/lib/docx-frame'

/**
 * SYN-159 — a Word resume is shown as its own pages on the candidate page, the
 * page of a failed upload and the interview room. The drawing is tested in
 * docx-frame.test.ts; this file is for how the pages fit their box, and for
 * the three screens (components are Tier D, so those are tripwires on the source).
 */
describe('fitDocxFrame — how the pages fit their box', () => {
  it('at 100 % a page is as wide as the box, and the frame is as high as the box when it is drawn', () => {
    // 844 px of pages in a box 422 px wide: drawn at half size, so the frame is twice the height of the box.
    expect(fitDocxFrame({ w: 422, h: 600 }, 844)).toEqual({ scale: 0.5, shownWidth: 422, frameHeight: 1200 })
  })

  it('the zoom of the page makes the pages larger and smaller from there', () => {
    expect(fitDocxFrame({ w: 422, h: 600 }, 844, 200)).toEqual({ scale: 1, shownWidth: 844, frameHeight: 600 })
    expect(fitDocxFrame({ w: 422, h: 600 }, 844, 50)).toEqual({ scale: 0.25, shownWidth: 211, frameHeight: 2400 })
    // 556.4 px of pages: the part of a pixel is dropped, not rounded up.
    expect(fitDocxFrame({ w: 428, h: 647 }, 834, 130)?.shownWidth).toBe(556)
  })

  it('a box that is wider than the pages makes them larger: the pages always fill the width', () => {
    expect(fitDocxFrame({ w: 1688, h: 600 }, 844)).toEqual({ scale: 2, shownWidth: 1688, frameHeight: 300 })
  })

  it('the shown width is never more than the box at 100 %: a part of a pixel more would add a sideways scrollbar', () => {
    for (const w of [333, 427, 428, 911, 1001]) {
      const fit = fitDocxFrame({ w, h: 500 }, 844)!
      expect(fit.shownWidth, `box ${w}`).toBeLessThanOrEqual(w)
      expect(fit.shownWidth, `box ${w}`).toBeGreaterThanOrEqual(w - 1)
    }
  })

  it('a box with no size yet, or a width that is not a size, is nothing to draw', () => {
    for (const [box, width, zoom] of [[{ w: 0, h: 600 }, 844, 100], [{ w: 422, h: 0 }, 844, 100], [{ w: 422, h: 600 }, 0, 100], [{ w: 422, h: 600 }, NaN, 100], [{ w: 422, h: 600 }, 844, 0], [{ w: -5, h: 600 }, 844, 100]] as const) {
      expect(fitDocxFrame(box, width, zoom), JSON.stringify([box, width, zoom])).toBeNull()
    }
  })
})

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

describe('DocxPreview — the frame of a Word file', () => {
  const preview = read('components/shared/DocxPreview.tsx')

  it('puts what the file drew only into the locked frame', () => {
    expect(preview).toMatch(/<iframe\s+sandbox=\{DOCX_FRAME_SANDBOX\}\s+srcDoc=\{doc\.html\}/)
    expect(preview.match(/<iframe/g), 'one frame').toHaveLength(1)
    // Markup of the file in the app's own page would run with the user's session.
    expect(preview).not.toMatch(/dangerouslySetInnerHTML|innerHTML|allow-scripts|allow-same-origin/)
  })

  it('tells the screen when the file cannot be drawn, and not after the file has changed', () => {
    expect(preview).toMatch(/docxToFrame\(file\)\.then\(\s*\(drawn\) => \{ if \(!stale\) setDoc\(drawn\); \},\s*\(\) => \{ if \(!stale\) fail\.current\(\); \},?\s*\)/)
    expect(preview).toMatch(/return \(\) => \{ stale = true; \};\s*\}, \[file\]\)/)
  })

  it('fits the pages with fitDocxFrame, from the size of its own box', () => {
    expect(preview).toMatch(/const seen = new ResizeObserver\(measure\);\s*seen\.observe\(node\);/)
    expect(preview).toMatch(/fitDocxFrame\(box, doc\.width, zoom\)/)
    // The frame keeps the width of the pages and is drawn at the scale of the fit, from its top left corner.
    expect(preview).toMatch(/width: doc\.width, height: fit\.frameHeight,[^}]*transform: `scale\(\$\{fit\.scale\}\)`, transformOrigin: "0 0"/)
  })

  it('shows "Loading" in the place of the pages of the file before, while another file is drawn', () => {
    expect(preview).toMatch(/React\.useEffect\(\(\) => \{\s*setDoc\(null\);\s*if \(!file\) return;/)
  })
})

describe('the three screens show a Word file as pages, and say so when they cannot', () => {
  it('the candidate page: the pages follow the zoom of the page; the parsed resume and the note are for a file that failed', () => {
    const detail = read('components/(recruiter)/CandidateDetail.tsx')
    expect(detail).toMatch(/<DocxPreview file=\{resumeDocx\} zoom=\{zoom\} title="Resume" onFail=\{\(\) => setWordFailed\(true\)\}\/>/)
    expect(detail).toMatch(/fileExt === 'docx' && !wordFailed && !resumeError \? \(\s*<DocxPreview/)
    expect(detail).toMatch(/\{wordFailed && \(\s*<div[^>]*>\s*<span>\{WORD_PREVIEW_NOTE\}<\/span>/)
    // The file itself goes to the preview: a Word file has no address that a frame can show.
    expect(detail).toContain("if (fileExt === 'docx') setResumeDocx(blob);")
    // Another candidate's file starts with a clean state.
    expect(detail).toMatch(/setResumeDocx\(null\);\s*setWordFailed\(false\);/)
  })

  it('the interview room: the pages in the place of the PDF, and the parsed resume when they fail', () => {
    const room = read('components/(interviewer)/InterviewConduct.tsx')
    expect(room).toMatch(/<DocxPreview file=\{blob\} title="Resume" onFail=\{\(\) => setWordFailed\(true\)\}/)
    expect(room).toMatch(/\{wordFailed && <span>\{WORD_PREVIEW_NOTE\}<\/span>\}/)
    expect(room).toContain('.then(got => { setBlob(got); setBlobUrl(URL.createObjectURL(got)); })')
    // A PDF has no pages to fail, so only a Word file that failed leaves the viewer.
    expect(room).toContain('if (blobUrl && !loadError && (isPdf || !wordFailed)) {')
    expect(room, 'no text that says the file is a PDF while a Word file loads').not.toContain('Loading PDF')
  })

  it('the page of a failed upload: a file that is not a PDF is tried as pages, and one that is no Word file gets the old words', () => {
    const view = read('components/(recruiter)/FailedUploadView.tsx')
    // The words come first for a PDF that is not there yet, a file that did not load, and a file with no pages.
    expect(view).toMatch(/\) : page\.file\.preview \|\| fileError \|\| noPages \? \(\s*<div className="small"[^>]*>\s*\{fileError \?/)
    expect(view).toMatch(/\) : \(\s*<DocxPreview file=\{fileBlob\} title="The uploaded file" onFail=\{\(\) => setNoPages\(true\)\}/)
    const detail = read('components/(recruiter)/CandidateDetail.tsx')
    expect(detail).toMatch(/<FailedUploadView upload=\{apiCandidate\} jobTitle=\{appliedJob\?\.title\} fileUrl=\{resumeBlobUrl\} fileBlob=\{resumeDocx\} fileError=\{resumeError\}\/>/)
  })
})

/**
 * SYN-148 — the two download buttons of the candidate page did nothing with a
 * failure: the API did not give the file, nothing showed, the button looked dead.
 */
describe('the candidate page says when a download fails', () => {
  it('one download function for the two buttons, and it shows a message on a failure', () => {
    const detail = read('components/(recruiter)/CandidateDetail.tsx')
    expect(detail.match(/downloadResume\(/g), 'one call').toHaveLength(1)
    expect(detail).toMatch(/downloadResume\(actualId, resumeFilename\)\s*\.catch\(\(\) => toast\(\{ message: "Could not download the resume file\. Try again\.", variant: "error" \}\)\)/)
    expect(detail.match(/onClick=\{download\}/g), 'the two buttons').toHaveLength(2)
  })
})
