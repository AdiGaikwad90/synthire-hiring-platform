import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAILED_ADVICE, failedUploadLabel, failedUploadPage } from '../lib/failed-upload'

/**
 * SYN-128. "View file" on a failed upload opened the candidate page: the name
 * "Upload failed", a note about Word files on a file that was not Word, "Scoring
 * failed", empty cards, and a dialog "Delete Upload failed?". A failed upload is
 * not a candidate (SYN-008), so it has a short page of its own: the reason, the
 * file, and the two things a recruiter can do with it.
 *
 * `failedUploadPage()` decides what the page says and is tested for real. The
 * view is a `.tsx` component (Tier D, no DOM in this suite), so its source is
 * read. The page was checked in Chrome.
 */
const refused = 'This file does not look like a resume, so no candidate was added.'

describe('failedUploadPage — happy path', () => {
  it('gives the reason, the advice and the file of an upload that the document check refused', () => {
    expect(failedUploadPage({
      name: 'Processing...', processing_status: 'error', processing_error: refused,
      resume_url: 'resumes/c1/j1/x.pdf', can_add_anyway: true,
    })).toEqual({
      nameRead: null,
      fileName: null,
      reason: refused,
      advice: FAILED_ADVICE.addAnyway,
      file: { preview: true, filename: 'failed-upload.pdf' },
    })
  })
})

describe('failedUploadPage — positive variants', () => {
  it('keeps a name that was read before the failure', () => {
    const page = failedUploadPage({ name: 'Priya Sharma', processing_status: 'error', processing_error: 'Scoring failed', resume_url: 'r/x.pdf' })
    expect(page.nameRead).toBe('Priya Sharma')
    expect(page.advice).toBe(FAILED_ADVICE.retry)
  })

  // The API stores a file that starts with "PK" as .docx: a real Word file, or a spreadsheet.
  // A browser cannot show it in a frame, and the page must not call it a Word file.
  it('offers a file stored as .docx for download only, under a name that says nothing of its kind', () => {
    expect(failedUploadPage({ processing_status: 'error', resume_url: 'r/x.docx' }).file).toEqual({ preview: false, filename: 'failed-upload.docx' })
  })

  it('says the same for a failure with another reason, with or without the flag', () => {
    for (const can of [false, undefined]) {
      expect(failedUploadPage({ processing_status: 'error', processing_error: 'No readable text found in the resume', resume_url: 'r/x.pdf', can_add_anyway: can }).advice, String(can)).toBe(FAILED_ADVICE.retry)
    }
  })
})

// The words themselves. The tests above compare with the constants, so they
// pass when the two texts change places or name a button that is not there.
describe('FAILED_ADVICE — what the page tells the recruiter to do', () => {
  it('names "Add anyway" for a file that the check refused, and a new upload for any other failure', () => {
    expect(FAILED_ADVICE.addAnyway).toBe('If this file is one person\'s resume, choose "Add anyway". If it is not, remove it.')
    expect(FAILED_ADVICE.retry).toBe('Remove it, then upload the resume again.')
    const row = { name: 'Processing...', processing_status: 'error', processing_error: refused, resume_url: 'resumes/c1/j1/x.pdf' }
    expect(failedUploadPage({ ...row, can_add_anyway: true }).advice).toContain('choose "Add anyway"')
    expect(failedUploadPage({ ...row, can_add_anyway: false }).advice).toBe('Remove it, then upload the resume again.')
  })
})

describe('failedUploadPage — empty and invalid input', () => {
  it('has no file when none was stored', () => {
    for (const url of [null, undefined, '']) {
      expect(failedUploadPage({ processing_status: 'error', resume_url: url }).file, String(url)).toBeNull()
    }
  })

  it('gives a plain reason when the row has none', () => {
    for (const reason of [null, undefined, '', '   ']) {
      expect(failedUploadPage({ processing_status: 'error', processing_error: reason }).reason, JSON.stringify(reason)).toBe('Processing failed')
    }
  })

  it('reads no name from a placeholder, in any spelling', () => {
    for (const name of ['Processing...', 'processing...', 'Not provided', 'Unknown candidate', '', '  ', null, undefined]) {
      expect(failedUploadPage({ name, processing_status: 'error' }).nameRead, JSON.stringify(name)).toBeNull()
    }
  })

  it('trims the reason and the name', () => {
    const page = failedUploadPage({ name: '  Priya Sharma ', processing_status: 'error', processing_error: '  Scoring failed  ' })
    expect([page.nameRead, page.reason]).toEqual(['Priya Sharma', 'Scoring failed'])
  })
})

/**
 * SYN-116. Three failed uploads read "Upload failed · uploaded <time>" and could
 * not be told apart. The API now gives the name the file had (`file_name`).
 */
describe('failedUploadPage — the name the file had (SYN-116)', () => {
  const row = { name: 'Processing...', processing_status: 'error', processing_error: refused, resume_url: 'resumes/c1/j1/x.pdf' }

  it('happy path: gives the name the file had', () => {
    expect(failedUploadPage({ ...row, file_name: 'Asha Rao - CV (final).pdf' }).fileName).toBe('Asha Rao - CV (final).pdf')
  })

  it('positive variants: beside a name that was read from the file, and with no stored file', () => {
    const page = failedUploadPage({ ...row, name: 'Asha Rao', file_name: 'cv.pdf', resume_url: null })
    expect(page).toMatchObject({ nameRead: 'Asha Rao', fileName: 'cv.pdf', file: null })
  })

  it('empty and invalid input: null for a row from before the name was stored, a blank name, or something that is not text', () => {
    for (const file_name of [undefined, null, '', '   ', 42 as unknown as string]) {
      expect(failedUploadPage({ ...row, file_name }).fileName, String(file_name)).toBeNull()
    }
  })

  it('trims the name', () => {
    expect(failedUploadPage({ ...row, file_name: '  cv.pdf ' }).fileName).toBe('cv.pdf')
  })

  // The name the file had is a label on the page. The download keeps the name
  // the app gives it: text from a request does not become a file name on disk.
  it('does not change the name of the download', () => {
    expect(failedUploadPage({ ...row, file_name: 'Asha Rao - CV (final).pdf' }).file).toEqual({ preview: true, filename: 'failed-upload.pdf' })
  })
})

describe('failedUploadLabel — what a failed upload is called in the list (SYN-116)', () => {
  it('happy path: the name its file had', () => {
    expect(failedUploadLabel({ file_name: 'Asha Rao - CV (final).pdf', name: null })).toBe('Asha Rao - CV (final).pdf')
  })

  it('boundaries: a name of 200 characters is the label whole', () => {
    const long = `${'a'.repeat(196)}.pdf`
    expect(failedUploadLabel({ file_name: long, name: null })).toBe(long)
  })

  // The file name tells two uploads apart; the same person can be uploaded twice.
  it('positive variants: the file name comes before a name that was read from the file', () => {
    expect(failedUploadLabel({ file_name: 'cv-v2.pdf', name: 'Asha Rao' })).toBe('cv-v2.pdf')
  })

  it('a row from before the name was stored: the name that was read, if there is one', () => {
    expect(failedUploadLabel({ file_name: null, name: 'Asha Rao' })).toBe('Asha Rao')
    expect(failedUploadLabel({ name: ' Asha Rao ' })).toBe('Asha Rao')
    // A file name of nothing but spaces is no name: it does not hide the name that was read.
    for (const blank of ['', '   ']) expect(failedUploadLabel({ file_name: blank, name: 'Asha Rao' }), JSON.stringify(blank)).toBe('Asha Rao')
  })

  it('empty and invalid input: "Upload failed" when there is neither', () => {
    for (const upload of [{}, { file_name: null, name: null }, { file_name: '  ', name: '' }, { file_name: 42 as unknown as string, name: undefined }]) {
      expect(failedUploadLabel(upload), JSON.stringify(upload)).toBe('Upload failed')
    }
  })
})

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('SYN-116 — a failed upload shows the name its file had', () => {
  const list = read('components/(recruiter)/FailedUploads.tsx')
  const view = read('components/(recruiter)/FailedUploadView.tsx')

  // A long name with no space must wrap, or it pushes the row's buttons off the screen.
  it('the list names each row with failedUploadLabel(), and lets a long name wrap', () => {
    expect(list).toMatch(/<div style=\{\{ fontSize: 13, fontWeight: 500, overflowWrap: "anywhere" \}\}>\s+\{failedUploadLabel\(f\)\}/)
    expect(list).not.toContain('f.name')
    expect(list).not.toContain('FAILED_NAME')
  })

  // Seen live: beside three buttons that do not wrap, the text of a row in a
  // narrow pane was one character wide, and a name of 200 characters was 3,530 px
  // high. The row wraps now: the text keeps 240 px (or the whole row, when the
  // row is narrower), and the buttons, as one group, go under it.
  it('the row gives the text room: the buttons go under it, together, when both do not fit', () => {
    expect(list).toContain('<div key={f.id} style={{ display: "flex", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>')
    expect(list).toContain('<div style={{ flex: 1, minWidth: "min(240px, 100%)" }}>')
    const group = '<div style={{ display: "flex", gap: 12, marginLeft: "auto", flexWrap: "wrap", justifyContent: "flex-end" }}>'
    expect(list).toContain(group)
    // The three buttons of a row are inside that group.
    const inGroup = list.slice(list.indexOf(group), list.indexOf('</div>', list.indexOf(group)))
    for (const label of ['View file', 'Add anyway', 'Remove']) expect(inGroup, label).toContain(label)
    // The text is first in the row, so the group is beside it on the right, or under it.
    expect(list.indexOf('<div style={{ flex: 1, minWidth: "min(240px, 100%)" }}>')).toBeLessThan(list.indexOf(group))
  })

  // The name is drawn once in a row, as the row's label: not as a tooltip, and not in place of the time.
  it('the list draws the name once, beside the time of the upload', () => {
    expect(list.match(/failedUploadLabel\(/g)).toHaveLength(1)
    expect(list).toContain('<span className="small" style={{ color: "var(--muted)", fontWeight: 400 }}> · uploaded {formatDateTime(f.created_at)}</span>')
    expect(list).not.toMatch(/file_name|title=\{/)
  })

  // A name of 200 characters with no space must fold. Nothing in the list or on the page may keep it on one line or cut it.
  it('nothing keeps a long name on one line or hides the part that does not fit', () => {
    for (const [what, src] of [['the list', list], ['the page', view]] as const) {
      expect(src, what).not.toMatch(/whiteSpace|nowrap|textOverflow|ellipsis|overflow: "hidden"|overflowX|lineClamp/)
    }
  })

  // The frame's title is for a screen reader: it says what the frame is, in the app's own words.
  it('the page draws the name in one place, and the frame keeps its own title', () => {
    expect(view.match(/page\.fileName/g)).toHaveLength(2)
    expect(view).toContain('<iframe src={pdfFrameUrl(fileUrl)} title="The uploaded file"')
    expect(view).not.toContain('file_name')
  })

  it('the page shows the name under "The uploaded file", only when there is one, and lets it wrap', () => {
    // The heading and the name are one plain block beside the Download button: no style of its own that could cut or hide the name.
    expect(view).toMatch(/justifyContent: "space-between", gap: 12 \}\}>\s+<div>\s+<div className="h3">The uploaded file<\/div>\s+\{page\.fileName && \(\s+<div className="small" style=\{\{ color: "var\(--muted\)", overflowWrap: "anywhere" \}\}>\{page\.fileName\}<\/div>\s+\)\}\s+<\/div>\s+\{page\.file && \(/)
  })
})

describe('SYN-128 — a failed upload has a page of its own', () => {
  const detail = read('components/(recruiter)/CandidateDetail.tsx')
  const view = read('components/(recruiter)/FailedUploadView.tsx')

  it('the candidate page hands a failed row to the failed-upload view before it draws anything of a candidate', () => {
    const handOff = detail.indexOf('if (shown.state === "failed") return <FailedUploadView')
    expect(handOff, 'the hand-off').toBeGreaterThan(-1)
    expect(handOff, 'before the candidate layout').toBeLessThan(detail.indexOf('<div className="tsCD">'))
    // What the candidate page said about a failed row is gone with it.
    expect(detail).not.toContain('Upload failed')
    expect(detail).not.toContain('delete it here')
    expect(detail.match(/shown\.state === "failed"/g), 'one place').toHaveLength(1)
  })

  it('the view offers nothing of a candidate: no score, stage, tabs, interview or parsed resume', () => {
    for (const word of ['ScoreRing', 'ScorePill', 'StagePill', 'ScheduleModal', 'ResumePreview', 'WORD_PREVIEW_NOTE', 'tsTab', 'AI-screened', 'Scoring', 'Word']) {
      expect(view, `"${word}" must not be in the view`).not.toContain(word)
    }
    expect(view, 'what it says comes from failedUploadPage()').toContain('failedUploadPage(upload)')
  })

  it('the removal asks first, in the words of the failed-uploads list', () => {
    expect(view).toContain('title="Remove this failed upload?"')
    expect(view).toContain('The stored file is deleted with it. To try again, upload the resume once more.')
    expect(view).toMatch(/<ConfirmDialog[\s\S]*?onConfirm=\{removeIt\}/)
    expect(view).not.toMatch(/Delete \$\{/)
    // The button on the page opens the dialog and sends nothing.
    expect(view).toMatch(/onClick=\{\(\) => \{ setRemoveError\(null\); setConfirming\(true\); \}\}/)
  })

  it('"Add anyway" shows only when the API says that it applies, and never to an interviewer', () => {
    // `inTag`: up to the end of the button's own opening tag, past the icon inside it.
    const inTag = String.raw`<Button(?:(?!</Button>)[\s\S])*?`
    expect(view).toMatch(new RegExp(String.raw`\{canAct && upload\.can_add_anyway && \(\s*${inTag}onClick=\{addAnyway\}`))
    expect(view).toMatch(new RegExp(String.raw`\{canAct && \(\s*${inTag}onClick=\{\(\) => \{ setRemoveError`))
    expect(view.match(/addAnyway\b/g), 'one caller of addAnyway').toHaveLength(2)
    expect(view).toContain("const canAct = !!user && user.role !== 'interviewer';")
  })

  it('the file is shown in a frame, offered for download, or said to be missing', () => {
    expect(view, 'no stored file').toContain('The file was not stored, so there is nothing to view.')
    expect(view, 'a frame only for a file a browser can show').toMatch(/page\.file\.preview && fileUrl \?\s*\(\s*<iframe/)
    expect(view, 'a download that tells the user when it fails').toMatch(/downloadResume\(upload\.id, page\.file\.filename\)\.catch\(/)
  })

  // From here: the lines that the first claims audit changed with no test failing.
  it('the confirm step: "Keep it" only closes it, "Remove" sends, and a refusal shows in the dialog', () => {
    for (const line of ['open={confirming}', 'confirmLabel="Remove"', 'cancelLabel="Keep it"', 'pending={remove.isPending}', 'error={removeError}', 'onClose={() => setConfirming(false)}', 'onConfirm={removeIt}']) {
      expect(view, line).toContain(`        ${line}\n`)
    }
    expect(view.match(/removeIt\b/g), 'removeIt is made once and used once').toHaveLength(2)
  })

  it('a removal that worked goes back to where the upload was listed; one that failed stays and says why', () => {
    expect(view).toContain(`const back = upload.job_id ? jobTabHref(upload.job_id, 'candidates') : "/candidates";`)
    expect(view).toMatch(/onSuccess: \(\) => \{\s+toast\(\{ message: "Failed upload removed\." \}\);\s+router\.push\(back\);\s+\},/)
    expect(view).toMatch(/onError: \(e\) => \{\s+removing\.current = false;\s+setRemoveError\(apiErrorMessage\(e, "The failed upload could not be removed\."\)\);\s+\},/)
    expect(view).toContain('label="Back to candidates" onClick={() => router.push(back)}')
  })

  it('"Add anyway" says what happened, also when the API refuses, and calls the route of the API', () => {
    expect(view).toContain(`      onSuccess: () => toast({ message: "Sent for processing. It now shows with the job's candidates." }),\n`)
    expect(view).toContain('      onError: (e) => toast({ message: `Could not add it: ${apiErrorMessage(e, "please try again")}`, variant: "error" }),\n')
    expect(read('lib/api.ts')).toContain("addAnyway: (id: string) => apiFetch<{ candidateId: string }>(`/api/candidates/${id}/add-anyway`, { method: 'POST' }),")
  })

  it('the page says when the file was uploaded, for which job, the reason, the advice, and a name that was read', () => {
    expect(view).toContain('Uploaded {formatDateTime(upload.created_at)}\n')
    expect(view).toContain('{jobTitle && <> · Job: <span style={{ color: "var(--text-2)", fontWeight: 500 }}>{jobTitle}</span></>}')
    expect(view).toContain('<div style={{ fontSize: 14, overflowWrap: "anywhere" }}>{page.reason}</div>')
    expect(view).toContain('<div className="small" style={{ color: "var(--text-2)", marginTop: 6 }}>{page.advice}</div>')
    expect(view).toMatch(/\{page\.nameRead && \(\s+<div className="small" style=\{\{ color: "var\(--muted\)", marginTop: 6, overflowWrap: "anywhere" \}\}>\s+Name read from the file: \{page\.nameRead\}\s+<\/div>\s+\)\}/)
    expect(detail, 'the candidate page gives the view the job and the loaded file').toContain('<FailedUploadView upload={apiCandidate} jobTitle={appliedJob?.title} fileUrl={resumeBlobUrl} fileBlob={resumeDocx} fileError={resumeError}/>')
  })

  // The reason is part of the page from the start. role="alert" made a screen reader interrupt with it each time the page opened.
  it('the reason is plain text of the page, not an alert', () => {
    expect(view).not.toContain('role="alert"')
    expect(view).toContain('<div className="tsFlagBox" style={{ background: "var(--danger-bg)", borderColor: "var(--danger-border)" }}>')
  })

  it('"Download file" shows only for a stored file', () => {
    expect(view).toMatch(/\{page\.file && \(\s+<Button variant="secondary" size="sm" icon=\{<Icon\.Download size=\{12\}\/>\} onClick=\{download\}>Download file<\/Button>\s+\)\}/)
  })

  // A PDF that did not load said "This file cannot be shown here", the words for a file type with no preview.
  it('a file with no preview, a file that did not load, and a file that is still loading each have their own words', () => {
    // A file that did not load says so, whatever its type (SYN-159: the other files are tried as pages first).
    expect(view).toMatch(/\{fileError \? "The file could not be loaded\. Download it to check it\."\s+: !page\.file\.preview \? "This file cannot be shown here\. Download it to check it\."\s+: "Loading the file…"\}/)
  })

  it('the list and the page ask before a removal, and answer for "Add anyway", in the same words', () => {
    const list = read('components/(recruiter)/FailedUploads.tsx')
    for (const words of [
      'Remove this failed upload?',
      'The stored file is deleted with it. To try again, upload the resume once more.',
      'Keep it',
      `"Sent for processing. It now shows with the job's candidates."`,
      '`Could not add it: ${apiErrorMessage(e, "please try again")}`',
      'title="Process this file as a resume"',
    ]) {
      expect(view, `the page: ${words}`).toContain(words)
      expect(list, `the list: ${words}`).toContain(words)
    }
  })

  // From here: the lines that the second claims audit changed with no test failing.
  it('the page is called "Failed upload", with the badge "Not a candidate"', () => {
    expect(view).toContain('<div className="h2" style={{ fontSize: 20 }}>Failed upload</div>')
    expect(view).toContain('<Badge variant="danger">Not a candidate</Badge>')
  })

  it('the file card asks first if a file was stored, and the frame shows the loaded file under its own title', () => {
    expect(view).toContain('{!page.file ? (')
    expect(view).toContain('<iframe src={pdfFrameUrl(fileUrl)} title="The uploaded file"')
  })

  it('the two requests and the download are for this upload', () => {
    expect(view).toContain('remove.mutate(upload.id, {')
    expect(view).toContain('add.mutate(upload.id, guardedBy(adding, {')
    expect(view).toContain('if (!page.file) return;')
    expect(view.match(/upload\.job_id/g), 'the job is used only for the way back').toHaveLength(2)
  })

  // A ref stops a second click (SYN-111). A button that is switched off for good would stop the first one too.
  it('"Add anyway" and "Remove" are never switched off', () => {
    expect(view).not.toMatch(/\bdisabled\b/)
  })

  it('the candidate page loads the file of a failed row like the file of any row', () => {
    expect(detail).toContain("const fileExt = resumeFile(apiCandidate, '')?.ext;")
    expect(detail).toContain('if (!actualId || !fileExt) return;')
  })

  it('a row that is still in processing keeps the Delete button of the candidate page, for a recruiter and an admin', () => {
    expect(detail).toMatch(/\{user && user\.role !== 'interviewer' && \(\s+<IconButton icon=\{<Icon\.Trash size=\{15\}\/>\} label="Delete candidate" onClick=\{\(\) => \{ setDeleteError\(null\); setConfirmDelete\(true\); \}\} \/>\s+\)\}/)
  })
})
