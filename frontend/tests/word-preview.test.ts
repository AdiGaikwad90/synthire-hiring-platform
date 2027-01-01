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
    // 1,260.7 px of frame for a box of 647 px: rounded up, so no line of the pane shows under the pages.
    expect(fitDocxFrame({ w: 428, h: 647 }, 834)?.frameHeight).toBe(1261)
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
    expect(preview).toMatch(/drawDocx\(file\)\.then\(\s*\(drawn\) => \{ if \(!stale\) setDoc\(drawn\); \},\s*\(\) => \{ if \(!stale\) fail\.current\(\); \},?\s*\)/)
    expect(preview).toMatch(/return \(\) => \{ stale = true; \};\s*\}, \[file\]\)/)
  })

  // SYN-163: a hand-made file can stop the page or crash its tab. Only these two calls keep the mark of a file.
  it('draws a file only with drawDocx, and watches the frame from before the browser draws it', () => {
    expect(preview).not.toContain('docxToFrame')
    // A layout effect runs before the browser draws; an effect can run after.
    expect(preview).toMatch(/React\.useLayoutEffect\(\(\) => \{\s*if \(!doc \|\| !frame\.current\) return;\s*return watchDocxFrame\(doc\.id, frame\.current, \(\) => \{ setDoc\(null\); fail\.current\(\); \}\);\s*\}, \[doc, shown\]\)/)
    expect(preview).toMatch(/const shown = Boolean\(doc && fit\);/)
    expect(preview).toMatch(/title=\{title\}\s+ref=\{frame\}/)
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

  it('the box that is seen cuts what is outside it and is in the middle, and the frame has a name', () => {
    // The frame keeps its full width under the scale: without the cut the pane scrolls sideways at 100 %.
    expect(preview).toContain('<div style={{ width: fit.shownWidth, height: box.h, overflow: "hidden", margin: "0 auto" }}>')
    expect(preview).toMatch(/srcDoc=\{doc\.html\}\s+title=\{title\}/)
  })

  // SYN-162: a link of the file cannot be pressed in the frame. Its address is in a list that the app draws.
  it('lists the addresses of the file under the pages, each with its host, and opens one in a tab that cannot reach the app', () => {
    expect(preview).toContain('<details className="tsDocx-links">')
    expect(preview).toMatch(/const \{ host, address \} = linkParts\(href\);/)
    expect(preview).toMatch(/<a href=\{href\} target="_blank" rel="noopener noreferrer" title=\{address\}>/)
    // A file with no link has no row, and a file with more links than the list takes says so.
    expect(preview).toMatch(/\{doc && doc\.links\.length > 0 && \(/)
    expect(preview).toMatch(/\{doc\.more > 0 && /)
  })

  it('the pages get the box without the row of the links', () => {
    expect(preview).toMatch(/const box = \{ w: outer\.w, h: Math\.max\(0, outer\.h - \(doc && doc\.links\.length > 0 \? LINKS_ROW : 0\)\) \};/)
  })

  it('stops watching its box when it leaves the page', () => {
    expect(preview).toMatch(/seen\.observe\(node\);\s*return \(\) => seen\.disconnect\(\);/)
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

  it('the candidate page: an answer for the candidate before is dropped, and a Word file never goes into the PDF frame', () => {
    const detail = read('components/(recruiter)/CandidateDetail.tsx')
    // An answer that comes after the page moved to another candidate: the file is not shown, and the error is not.
    expect(detail).toMatch(/\(blob\) => \{\s*if \(revoked\) return;\s*if \(fileExt === 'docx'\) setResumeDocx\(blob\);\s*else setResumeBlobUrl\(URL\.createObjectURL\(blob\)\);\s*\},/)
    expect(detail).toMatch(/\(e\) => \{\s*if \(!revoked\) setResumeError\(/)
    expect(detail).toMatch(/return \(\) => \{\s*revoked = true;/)
    // The type of the file is known when the candidate has loaded: the file is asked for then.
    expect(detail).toContain('}, [actualId, fileExt]);')
  })

  it('the interview room: the pages in the place of the PDF, and the parsed resume when they fail', () => {
    const room = read('components/(interviewer)/InterviewConduct.tsx')
    expect(room).toMatch(/<DocxPreview file=\{blob\} title="Resume" onFail=\{\(\) => setWordFailed\(true\)\}/)
    expect(room).toMatch(/\{wordFailed && <span>\{WORD_PREVIEW_NOTE\}<\/span>\}/)
    expect(room).toContain('.then(got => { setBlob(got); setBlobUrl(URL.createObjectURL(got)); })')
    // A PDF has no pages to fail, so only a Word file that failed leaves the viewer.
    expect(room).toContain('if (blobUrl && !loadError && (isPdf || !wordFailed)) {')
    expect(room, 'no text that says the file is a PDF while a Word file loads').not.toContain('Loading PDF')
    // A Word file is asked for too. Its download button is there with the note and without it.
    expect(room).toContain('if (!candidate?.id || !file || blobUrl) return;')
    expect(room).toMatch(/\{file\?\.ext === 'docx' && \(\s*<div[^>]*>\s*\{wordFailed && <span>\{WORD_PREVIEW_NOTE\}<\/span>\}\s*<Button [\s\S]{0,160}downloadResume\(candidate\.id, file\.filename\)[\s\S]{0,60}>Download \.docx<\/Button>/)
  })

  it('the page of a failed upload: a file that is not a PDF is tried as pages, and one that is no Word file gets the old words', () => {
    const view = read('components/(recruiter)/FailedUploadView.tsx')
    // The words come first for a PDF that is not there yet, a file that did not load, and a file with no pages.
    expect(view).toMatch(/\) : page\.file\.preview \|\| fileError \|\| noPages \? \(\s*<div className="small"[^>]*>\s*\{fileError \?/)
    expect(view).toMatch(/\) : \(\s*<DocxPreview file=\{fileBlob\} title="The uploaded file" onFail=\{\(\) => setNoPages\(true\)\}/)
    // The box of the pages has a height of its own: with none the pages are a strip.
    expect(view).toMatch(/onFail=\{\(\) => setNoPages\(true\)\}\s*style=\{\{ height: "70vh", /)
    const detail = read('components/(recruiter)/CandidateDetail.tsx')
    expect(detail).toMatch(/<FailedUploadView upload=\{apiCandidate\} jobTitle=\{appliedJob\?\.title\} fileUrl=\{resumeBlobUrl\} fileBlob=\{resumeDocx\} fileError=\{resumeError\}\/>/)
  })
})

/**
 * SYN-160 — a job description can be a Word file too. The job page offered it
 * for download only and hid a PDF behind "View"; the interview room put every
 * file into the frame for a PDF (Chrome: an empty frame and a download by
 * itself; WebKit: the bytes of the file as text) and named every download
 * "JobDescription.pdf".
 */
describe('the two screens that show the file of a job', () => {
  it('the job page: the file comes with the page, a PDF into the PDF frame and a Word file as its pages', () => {
    const jobs = read('components/(recruiter)/Jobs.tsx')
    // The file is asked for when the card is drawn, as a resume is on the candidate page, and is shown.
    expect(jobs).toMatch(/React\.useEffect\(\(\) => \{\s*if \(!hasFile\) return;\s*let stale = false;\s*apiFetchBlob\(`\/api\/jobs\/\$\{job\.id\}\/jd`\)\.then\(/)
    expect(jobs).toContain('const [open, setOpen] = React.useState(true);')
    // Only a PDF has an address that a frame can show.
    expect(jobs).toMatch(/\) : file\.ext === "pdf" \? \(\s*<iframe src=\{pdfFrameUrl\(url\)\}/)
    expect(jobs).toMatch(/<DocxPreview file=\{blob\} title=\{`Job description of \$\{job\.title\}`\} onFail=\{\(\) => setWordFailed\(true\)\}/)
    // The box of the pages has a height of its own: with none the pages are a strip.
    expect(jobs).toMatch(/onFail=\{\(\) => setWordFailed\(true\)\}\s*style=\{\{ height: 560, /)
    // A Word file that cannot be drawn: the note in the place of the pages. "Download" is always there.
    expect(jobs).toMatch(/\) : wordFailed \? \(\s*<div[^>]*>\{JD_WORD_NOTE\}<\/div>/)
    expect(jobs).not.toContain('a Word file cannot be shown here')
    expect(jobs).not.toContain('file.viewable')
  })

  it('the job page: the two columns become one when there is no room for two, so the pages stay readable on a tablet', () => {
    const jobs = read('components/(recruiter)/Jobs.tsx')
    // With "1fr 1fr" a column is never narrower than what is in it. The pages have the width that their box had, so
    // a window that got narrower kept the left column wide and left 145 px for the skills (seen at 1024 px).
    expect(jobs).toContain('gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))"')
    expect(jobs.slice(jobs.indexOf('function JobOverviewTab')), 'the overview has no grid of two fixed halves').not.toMatch(/gridTemplateColumns: "1fr 1fr", gap: 20/)
  })

  it('the job page: a file that did not load closes the card, so "View" asks again', () => {
    const jobs = read('components/(recruiter)/Jobs.tsx')
    expect(jobs).toMatch(/\(e\) => \{ if \(!stale\) \{ setError\(loadProblem\(e\)\); setOpen\(false\); \} \},/)
    expect(jobs).toMatch(/return \(\) => \{ stale = true; \};\s*\}, \[job\.id, hasFile\]\);/)
  })

  it('the interview room: a Word job description never goes into the PDF frame, and a download has the name of the file', () => {
    const room = read('components/(interviewer)/InterviewConduct.tsx')
    expect(room).toContain('const file = jdFile(job);')
    expect(room).toContain("if (file && blobUrl && !loadError && (file.ext === 'pdf' || !wordFailed)) {")
    expect(room).toMatch(/<DocxPreview file=\{blob\} title="Job Description" onFail=\{\(\) => setWordFailed\(true\)\}/)
    expect(room).not.toContain('JobDescription.pdf')
    expect(room.match(/<a href=\{blobUrl\} download=\{file\.filename\}>/g), 'the resume and the job description').toHaveLength(2)
  })

  it('the interview room: a file that is replaced while the room is open is fetched again, and a late answer is dropped', () => {
    const room = read('components/(interviewer)/InterviewConduct.tsx')
    // The type comes from the job, the bytes from one request: with no key a job that got a PDF in the place of
    // its Word file put the old Word file into the frame for a PDF. The card of the job page has the same key.
    expect(room).toContain('{tab === "jd" && <JobDescTab key={`${job?.jd_url}|${job?.updated_at}`} job={job}/>}')
    // An answer that comes after the tab was left makes no address that nothing takes back.
    expect(room).toMatch(/\.then\(got => \{ if \(!stale\) \{ setBlob\(got\); setBlobUrl\(URL\.createObjectURL\(got\)\); \} \}\)/)
  })

  it('the interview room: a Word job description that cannot be drawn shows the note, the file and the text of the job', () => {
    const room = read('components/(interviewer)/InterviewConduct.tsx')
    expect(room).toMatch(/\{file && wordFailed && blobUrl && \(\s*<div[^>]*>\s*<span>\{JD_WORD_NOTE\}<\/span>\s*<Button [\s\S]{0,140}saveFile\(blobUrl, file\.filename\)[\s\S]{0,20}>Download \.docx<\/Button>/)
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
