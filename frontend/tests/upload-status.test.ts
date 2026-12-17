import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { uploadRow, uploadPollInterval, isSettledUploadStatus, UPLOAD_POLL_TICKS, UPLOAD_POLL_MS } from '@/lib/upload-status'
import { UPLOAD_STATUS_LABELS, batchOutcome } from '@/lib/upload-status'
import {
  UPLOAD_SLOW_POLL_MS, UPLOAD_PROGRESS_IDS_MAX, MAX_UPLOAD_BYTES, NO_UPLOAD_PROGRESS,
  mergeProgress, pendingUploadIds, fileSizeLabel, pickedFileProblem, withoutRepeats,
} from '@/lib/upload-status'

/**
 * SYN-005. The upload dialog kept its own row state with hand-rolled 2-second
 * timers, never told the candidate lists anything had changed, and showed a
 * failure as the bare word "error". The row is now DERIVED from three facts —
 * was the upload accepted, what does the candidate say, how many checks have
 * run — so there is no state to drift and nothing to clean up.
 */

const row = (over: Partial<Parameters<typeof uploadRow>[0]> = {}) =>
  uploadRow({ accepted: true, uploadError: null, candidate: null, ticks: 1, ...over })

describe('uploadRow — happy path', () => {
  it('shows the score once the candidate is processed', () => {
    expect(row({ candidate: { processing_status: 'complete', overall_score: 82 } }))
      .toEqual({ status: 'done', score: 82, sub: 'Score: 82%' })
  })
})

describe('uploadRow — positive variants (each stage of the pipeline)', () => {
  it('is "uploading" until the server has accepted the file', () => {
    expect(row({ accepted: false })).toEqual({ status: 'uploading', score: null })
  })

  it.each([['queued', 'queued'], ['parsing', 'parsing'], ['scoring', 'scoring']] as const)(
    'processing_status %s → %s', (processing_status, status) => {
      expect(row({ candidate: { processing_status } })).toEqual({ status, score: null })
    })

  it('is "queued" while accepted but not yet checked, or in a status it does not know', () => {
    expect(row({ candidate: null, ticks: 0 }).status).toBe('queued')
    expect(row({ candidate: { processing_status: 'pending' } }).status).toBe('queued')
    expect(row({ candidate: { processing_status: null } }).status).toBe('queued')
  })

  it('is done without a score when scoring produced none', () => {
    expect(row({ candidate: { processing_status: 'complete', overall_score: null } })).toEqual({ status: 'done', score: null })
  })

  it('keeps a score of 0 — zero is a result, not a missing value', () => {
    expect(row({ candidate: { processing_status: 'complete', overall_score: 0 } }))
      .toEqual({ status: 'done', score: 0, sub: 'Score: 0%' })
  })
})

describe('uploadRow — failures say why', () => {
  it('shows the server\'s reason when the upload itself was refused', () => {
    expect(row({ accepted: false, uploadError: 'Unsupported file type' }))
      .toEqual({ status: 'error', score: null, sub: 'Unsupported file type' })
  })

  it('shows the stored reason when processing failed', () => {
    expect(row({ candidate: { processing_status: 'error', processing_error: 'No readable text found in the resume' } }))
      .toEqual({ status: 'error', score: null, sub: 'No readable text found in the resume' })
  })

  it('falls back to a plain message when no reason was recorded', () => {
    for (const processing_error of [null, undefined, '', '   ']) {
      expect(row({ candidate: { processing_status: 'error', processing_error } }).sub, JSON.stringify(processing_error))
        .toBe('Processing failed')
    }
    expect(row({ accepted: false, uploadError: '' }).status, 'an empty upload error is not an error').toBe('uploading')
  })

  it('never shows a score on a failed row, even if an old one is still stored', () => {
    expect(row({ candidate: { processing_status: 'error', overall_score: 77 } }).score).toBeNull()
  })
})

// Since SYN-115 `ticks` is the number of checks in a row in which no file of
// the batch changed state — 2 minutes of nothing moving, not 2 minutes since
// the upload. A batch that is moving is followed for as long as it takes.
describe('uploadRow — boundaries (2 minutes with nothing moving)', () => {
  it('keeps the live status on the last check inside the window', () => {
    expect(row({ candidate: { processing_status: 'scoring' }, ticks: UPLOAD_POLL_TICKS }).status).toBe('scoring')
  })

  // Processing runs on a queue and can outlast the dialog (retries, or waiting
  // for the daily AI budget): running out of checks is not a failure.
  it('becomes "background" one check later — the queue may still be working', () => {
    expect(row({ candidate: { processing_status: 'queued' }, ticks: UPLOAD_POLL_TICKS + 1 }).status).toBe('background')
  })

  // The count belongs to the batch. A file accepted after the batch stood still
  // (more files added in the same dialog) has not been checked yet: it is new.
  it('does not call a file that was never answered for "background"', () => {
    expect(row({ candidate: null, ticks: UPLOAD_POLL_TICKS + 1 }).status).toBe('queued')
  })

  it('still reports a finished or failed candidate after the window', () => {
    expect(row({ candidate: { processing_status: 'complete', overall_score: 60 }, ticks: UPLOAD_POLL_TICKS + 5 }).status).toBe('done')
    expect(row({ candidate: { processing_status: 'error' }, ticks: UPLOAD_POLL_TICKS + 5 }).status).toBe('error')
  })
})

/**
 * SYN-139 — one check for the whole batch, however many files it has.
 * SYN-115 — the dialog stopped following files 2 minutes after the upload, so a
 * batch of more than about four ended as "Taking longer than usual". It now
 * follows every file until it settles, and only checks less often when nothing
 * has moved for 2 minutes.
 */
describe('uploadPollInterval', () => {
  it('checks every 2 seconds while a file is in progress and the batch is moving', () => {
    expect(uploadPollInterval(1, 0)).toBe(UPLOAD_POLL_MS)
    expect(uploadPollInterval(30, UPLOAD_POLL_TICKS)).toBe(UPLOAD_POLL_MS)
  })

  it('checks less often, but does not stop, once nothing has moved for the window', () => {
    expect(uploadPollInterval(1, UPLOAD_POLL_TICKS + 1)).toBe(UPLOAD_SLOW_POLL_MS)
    expect(uploadPollInterval(3, UPLOAD_POLL_TICKS * 50)).toBe(UPLOAD_SLOW_POLL_MS)
    expect(UPLOAD_SLOW_POLL_MS).toBeGreaterThan(UPLOAD_POLL_MS)
  })

  it('stops when no file is in progress, whatever the count of quiet checks', () => {
    expect(uploadPollInterval(0, 0)).toBe(false)
    expect(uploadPollInterval(0, UPLOAD_POLL_TICKS + 1)).toBe(false)
  })
})

const seen = (id: string, processing_status: string, over: { processing_error?: string | null; overall_score?: number | null } = {}) =>
  ({ id, processing_status, processing_error: null, overall_score: null, ...over })

describe('mergeProgress — happy path', () => {
  it('keeps the answer for each file asked about, and counts a first sighting as a move', () => {
    const next = mergeProgress(NO_UPLOAD_PROGRESS, ['a', 'b'], [seen('a', 'queued'), seen('b', 'parsing')])
    expect(next).toEqual({ byId: { a: seen('a', 'queued'), b: seen('b', 'parsing') }, quiet: 0 })
  })

  it('starts the quiet count again when one file changed state', () => {
    const known = { byId: { a: seen('a', 'queued'), b: seen('b', 'parsing') }, quiet: 7 }
    const next = mergeProgress(known, ['a', 'b'], [seen('a', 'queued'), seen('b', 'scoring')])
    expect(next.quiet).toBe(0)
    expect(next.byId.b.processing_status).toBe('scoring')
  })
})

describe('mergeProgress — positive variants', () => {
  it('adds one to the quiet count when no file changed state', () => {
    const known = { byId: { a: seen('a', 'queued') }, quiet: 7 }
    expect(mergeProgress(known, ['a'], [seen('a', 'queued')])).toEqual({ byId: known.byId, quiet: 8 })
  })

  it('keeps what it knew about a file it did not ask about', () => {
    const known = { byId: { done: seen('done', 'complete', { overall_score: 82 }), a: seen('a', 'queued') }, quiet: 2 }
    const next = mergeProgress(known, ['a'], [seen('a', 'parsing')])
    expect(next.byId.done).toEqual(seen('done', 'complete', { overall_score: 82 }))
  })

  it('does not change the object it was given', () => {
    const known = { byId: { a: seen('a', 'queued') }, quiet: 1 }
    mergeProgress(known, ['a'], [seen('a', 'complete', { overall_score: 50 })])
    expect(known).toEqual({ byId: { a: seen('a', 'queued') }, quiet: 1 })
  })
})

describe('mergeProgress — empty and missing', () => {
  // The upload was deleted from another screen while the dialog followed it.
  it('settles a file the answer leaves out as failed, with a reason, so it is not asked about for ever', () => {
    const next = mergeProgress({ byId: { a: seen('a', 'queued') }, quiet: 4 }, ['a', 'b'], [seen('b', 'queued')])
    expect(next.byId.a).toEqual({ id: 'a', processing_status: 'error', processing_error: 'This upload was removed', overall_score: null })
    expect(next.quiet).toBe(0)
    expect(pendingUploadIds(['a', 'b'], next.byId)).toEqual(['b'])
  })

  it('counts a check that asked about nothing as quiet', () => {
    expect(mergeProgress({ byId: {}, quiet: 3 }, [], [])).toEqual({ byId: {}, quiet: 4 })
  })

  it('ignores an answer for a file it did not ask about', () => {
    expect(mergeProgress(NO_UPLOAD_PROGRESS, ['a'], [seen('a', 'queued'), seen('zz', 'complete')]).byId).toEqual({ a: seen('a', 'queued') })
  })
})

describe('pendingUploadIds', () => {
  const byId = { q: seen('q', 'queued'), p: seen('p', 'parsing'), s: seen('s', 'scoring'), c: seen('c', 'complete'), e: seen('e', 'error') }

  it('lists the files that are not finished and not failed, in the order given', () => {
    expect(pendingUploadIds(['c', 'q', 'e', 'p', 's'], byId)).toEqual(['q', 'p', 's'])
  })

  it('lists a file that was never answered for', () => {
    expect(pendingUploadIds(['new', 'c'], byId)).toEqual(['new'])
  })

  it('is empty for no files, and when every file has settled', () => {
    expect(pendingUploadIds([], byId)).toEqual([])
    expect(pendingUploadIds(['c', 'e'], byId)).toEqual([])
  })

  // The API takes at most this many ids in one request. The rest wait their
  // turn: they are asked about as earlier files settle, so a batch of any size
  // is still one request a check.
  it('asks about no more files than one request takes', () => {
    const many = Array.from({ length: UPLOAD_PROGRESS_IDS_MAX + 5 }, (_, i) => `f${i}`)
    expect(pendingUploadIds(many, {})).toEqual(many.slice(0, UPLOAD_PROGRESS_IDS_MAX))
    expect(pendingUploadIds(many, { f0: seen('f0', 'complete') })).toEqual(many.slice(1, UPLOAD_PROGRESS_IDS_MAX + 1))
  })

  it('uses the limit the API has', () => {
    const api = readFileSync(join(__dirname, '../../backend/src/types/api.ts'), 'utf8')
    expect(api).toContain(`export const PROCESSING_IDS_MAX = ${UPLOAD_PROGRESS_IDS_MAX}\n`)
  })
})

/**
 * The dialog and its hook are `.tsx`/hook code with no DOM in this suite
 * (Tier D), so these read the source, like double-click.test.ts. The real
 * behaviour — requests counted, files listed and removed, a double click on
 * "Upload" — was checked in Chrome.
 */
describe('the upload dialog — what its source must keep', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
  const hook = read('hooks/queries/useCandidates.ts')
  const dialog = read('components/(recruiter)/ResumeBatchModal.tsx')

  it('follows a batch with one query that asks the batch route, not one query a file', () => {
    const body = hook.slice(hook.indexOf('export function useUploadProgress'), hook.indexOf('export function useDeleteCandidate'))
    expect(body).toContain('candidatesApi.processing(')
    expect(body).not.toContain('candidatesApi.get(')
    expect(hook).not.toContain('useQueries')
  })

  it('only lists the files that are picked: the upload starts in startUpload(), from the "Upload" button', () => {
    expect(dialog).toContain('<Dropzone onFiles={addFiles} multiple ')
    const add = dialog.slice(dialog.indexOf('const addFiles'), dialog.indexOf('const startUpload'))
    expect(add).not.toContain('mutate')
    expect(dialog.match(/upload\.mutateAsync\(/g)).toHaveLength(1)
    expect(dialog.indexOf('upload.mutateAsync(')).toBeGreaterThan(dialog.indexOf('const startUpload'))
    expect(dialog).toContain('onClick={startUpload}')
  })

  it('checks each picked file in the browser and uploads only the ones with no problem', () => {
    expect(dialog).toContain('problem: await pickedFileProblem(file)')
    expect(dialog).toContain('const ready = picked.filter((p) => !p.problem)')
    expect(dialog).toMatch(/const batch = ready\.map\(/)
  })

  // The second click of a double click on "Upload" must not send the batch
  // again, and must do nothing else. Found in Chrome: the dialog gets smaller
  // when the upload starts, so that click landed on the backdrop and closed it.
  it('ignores a second click on "Upload", and for that moment every way to close or reset the dialog', () => {
    const start = dialog.slice(dialog.indexOf('const startUpload'), dialog.indexOf('const rows ='))
    expect(start).toMatch(/if \([^)]*withinDoubleClick\(startedAt\.current\)\) return;\s+startedAt\.current = Date\.now\(\);/)
    expect(dialog).toContain('const unlessJustStarted = (act: () => void) => () => { if (!withinDoubleClick(startedAt.current)) act(); };')
    expect(dialog).toContain('const close = unlessJustStarted(onClose);')
    // The backdrop, the X and Escape close through <Modal onClose>.
    expect(dialog).toContain('onClose={close}')
    // Every click handler in the dialog is the guarded close, a guarded action,
    // "Upload" itself, or the removal of a picked file (there is none after the start).
    const jsx = dialog.slice(dialog.indexOf('return (\n    <Modal'))
    const handlers = [...jsx.matchAll(/on(?:Click|Close|Remove)=\{(.*?)\}(?=>| |$)/gm)].map((m) => m[1])
    expect(handlers.length).toBeGreaterThanOrEqual(8)
    const allowed = /^(close|startUpload|unlessJustStarted\(.*\)|remove\(p\))$/
    expect(handlers.filter((h) => !allowed.test(h))).toEqual([])
  })

  // When a row goes, the next row's remove button is where the pointer is: the
  // second click of a double click must not take that file off the list too.
  it('takes one file off the list for a double click on its remove button', () => {
    const remove = dialog.slice(dialog.indexOf('const remove ='), dialog.indexOf('const ready ='))
    expect(remove).toMatch(/if \(withinDoubleClick\(removedAt\.current\)\) return;\s+removedAt\.current = Date\.now\(\);\s+setPicked\(\(list\) => list\.filter\(\(x\) => x !== p\)\);/)
    expect(dialog).toContain('const removedAt = React.useRef(0);')
    expect(dialog.match(/removedAt\.current = /g)).toHaveLength(1)
    expect(dialog).toContain('onRemove={remove(p)}')
  })
})

/** SYN-115 — a file under 1 KB showed "0 KB", and a 5 MB file "5120 KB". */
describe('fileSizeLabel', () => {
  it.each([
    [0, 'under 1 KB'],
    [1, 'under 1 KB'],
    [1023, 'under 1 KB'],
    [1024, '1 KB'],
    [1536, '1 KB'],
    [22_589, '22 KB'],
    [1024 * 1024 - 1, '1023 KB'],
    [1024 * 1024, '1.0 MB'],
    [5.25 * 1024 * 1024, '5.3 MB'],
    [10 * 1024 * 1024, '10.0 MB'],
  ])('%d bytes → %s', (bytes, label) => expect(fileSizeLabel(bytes)).toBe(label))

  it('says nothing wrong for a size that is not a number', () => {
    expect(fileSizeLabel(Number.NaN)).toBe('under 1 KB')
    expect(fileSizeLabel(-5)).toBe('under 1 KB')
  })
})

/**
 * SYN-115 — size and type were checked only by the server, after the whole
 * file was sent. The browser now makes the same checks first, on the same
 * evidence: the size, and the file's first bytes (not its name), as
 * detectFileType() in backend/src/services/parsing/detector.ts does.
 */
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37] // %PDF-1.7
const DOCX = [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00] // PK.. (a zip)
const file = (bytes: number[], name = 'resume.pdf') => new File([new Uint8Array(bytes)], name)
/** A file of a given size without the bytes, for the size limit. */
const sized = (size: number, bytes = PDF) => ({ size, slice: () => new Blob([new Uint8Array(bytes)]) })

describe('pickedFileProblem — files the server takes', () => {
  it('passes a PDF and a Word (.docx) file', async () => {
    expect(await pickedFileProblem(file(PDF))).toBeNull()
    expect(await pickedFileProblem(file(DOCX, 'resume.docx'))).toBeNull()
  })

  // The server reads the first bytes, not the name: so does this check.
  it('passes a PDF whose name has another ending, or none', async () => {
    expect(await pickedFileProblem(file(PDF, 'resume.txt'))).toBeNull()
    expect(await pickedFileProblem(file(PDF, 'resume'))).toBeNull()
  })

  it('passes a file of exactly the size limit', async () => {
    expect(await pickedFileProblem(sized(MAX_UPLOAD_BYTES))).toBeNull()
  })
})

describe('pickedFileProblem — files the server refuses', () => {
  it('names a file that is not a PDF or a .docx, whatever its name says', async () => {
    const png = [0x89, 0x50, 0x4e, 0x47]
    const oldDoc = [0xd0, 0xcf, 0x11, 0xe0]
    // "%PDX" and "P" without "K": every byte the server reads is read here too.
    const almostPdf = [0x25, 0x50, 0x44, 0x58], threeOfPdf = [0x25, 0x50, 0x44], pOnly = [0x50, 0x44]
    for (const [bytes, name] of [[png, 'photo.png'], [png, 'renamed.pdf'], [oldDoc, 'resume.doc'], [[0x68, 0x69], 'note.txt'], [[0x25], 'one-byte.pdf'],
      [almostPdf, 'almost.pdf'], [threeOfPdf, 'three-bytes.pdf'], [pOnly, 'starts-with-p.docx']] as const) {
      expect(await pickedFileProblem(file([...bytes], name)), name).toBe('Not a PDF or Word (.docx) file')
    }
  })

  it('names an empty file', async () => {
    expect(await pickedFileProblem(file([], 'empty.pdf'))).toBe('The file is empty')
  })

  it('names a file over the size limit, without reading it', async () => {
    let read = false
    const big = { size: MAX_UPLOAD_BYTES + 1, slice: () => { read = true; return new Blob([new Uint8Array(PDF)]) } }
    expect(await pickedFileProblem(big)).toBe('Larger than 10 MB')
    expect(read).toBe(false)
  })

  it('names a file the browser cannot read', async () => {
    const unreadable = { size: 100, slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }) as unknown as Blob }
    expect(await pickedFileProblem(unreadable)).toBe('The file could not be read')
  })

  it('uses the size limit the API has', () => {
    const toml = readFileSync(join(__dirname, '../../backend/wrangler.toml'), 'utf8')
    const limits = [...toml.matchAll(/^MAX_UPLOAD_BYTES = "(\d+)"/gm)].map((m) => Number(m[1]))
    expect(limits.length).toBeGreaterThanOrEqual(3)
    expect(new Set(limits)).toEqual(new Set([MAX_UPLOAD_BYTES]))
  })
})

/** Picking adds to the list, so the same file can be picked twice. */
describe('withoutRepeats', () => {
  const pick = (name: string, size: number, lastModified = 1) => ({ name, size, lastModified })

  it('keeps the new files that are not in the list yet', () => {
    const a = pick('a.pdf', 10), b = pick('b.pdf', 20), c = pick('c.pdf', 30)
    expect(withoutRepeats([a], [b, c])).toEqual([b, c])
  })

  it('leaves out a file that is already in the list, and one given twice', () => {
    const a = pick('a.pdf', 10), b = pick('b.pdf', 20)
    expect(withoutRepeats([a], [pick('a.pdf', 10), b, pick('b.pdf', 20)])).toEqual([b])
  })

  it('keeps a file with the same name but another size or another date: it is another file', () => {
    const a = pick('a.pdf', 10)
    const longer = pick('a.pdf', 11), newer = pick('a.pdf', 10, 2)
    expect(withoutRepeats([a], [longer, newer])).toEqual([longer, newer])
  })

  it('is empty for nothing new', () => {
    expect(withoutRepeats([pick('a.pdf', 10)], [])).toEqual([])
  })
})

describe('isSettledUploadStatus', () => {
  it.each(['done', 'error', 'background'] as const)('%s is settled', (s) => expect(isSettledUploadStatus(s)).toBe(true))
  it.each(['uploading', 'queued', 'parsing', 'scoring'] as const)('%s is not', (s) => expect(isSettledUploadStatus(s)).toBe(false))
})

/**
 * SYN-025 — a file row with nothing else to say printed its state as the code
 * holds it: "120 KB · queued", "· background".
 */
describe('UPLOAD_STATUS_LABELS', () => {
  it('names every state a row can be in, in words a recruiter reads', () => {
    expect(UPLOAD_STATUS_LABELS).toEqual({
      uploading: 'Uploading',
      queued: 'Waiting to be read',
      parsing: 'Reading the resume',
      scoring: 'Scoring against the job',
      done: 'Done',
      error: 'Failed',
      background: 'Taking longer than usual',
    })
  })
})

/**
 * SYN-032 — when every file had settled the dialog said "Complete" and
 * "Done — 0 strong matches", also when every file had failed or was still
 * being processed, and its last button read as if it added the candidates.
 */
const rowsOf = (...rows: [status: string, score?: number | null][]) => rows.map(([status, score]) => ({ status, score: score ?? null })) as Parameters<typeof batchOutcome>[0]

describe('batchOutcome — happy path', () => {
  it('every resume scored: complete, with the counts of strong and medium matches, and candidates to view', () => {
    expect(batchOutcome(rowsOf(['done', 92], ['done', 71], ['done', 40]))).toEqual({
      finished: true,
      summary: 'Done — 1 strong match (≥80%), 1 medium (60–79%).',
      canViewCandidates: true,
    })
  })
})

describe('batchOutcome — positive variants', () => {
  it('some failed, some scored: still complete, and the scored ones can be viewed', () => {
    const got = batchOutcome(rowsOf(['done', 85], ['error']))
    expect(got.finished).toBe(true)
    expect(got.canViewCandidates).toBe(true)
    expect(got.summary).toBe('Done — 1 strong match (≥80%), 0 medium (60–79%). 1 could not be processed.')
  })

  it('a resume still being processed after the dialog stopped waiting is not "complete", and it is a candidate to view', () => {
    expect(batchOutcome(rowsOf(['done', 85], ['background']))).toEqual({
      finished: false,
      summary: '1 resume is still being processed. It is among the job\'s candidates and updates when it is done.',
      canViewCandidates: true,
    })
    expect(batchOutcome(rowsOf(['background'], ['background'])).summary)
      .toBe('2 resumes are still being processed. They are among the job\'s candidates and update when they are done.')
  })

  it('a file that failed is still named when another is being processed', () => {
    expect(batchOutcome(rowsOf(['background'], ['error'])).summary)
      .toBe('1 resume is still being processed. It is among the job\'s candidates and updates when it is done. 1 could not be processed.')
  })
})

describe('batchOutcome — boundaries', () => {
  it('scores exactly at 60 and 80 are medium and strong', () => {
    expect(batchOutcome(rowsOf(['done', 80], ['done', 60], ['done', 79.9], ['done', 59.9])).summary)
      .toBe('Done — 1 strong match (≥80%), 2 medium (60–79%).')
  })

  it('a resume processed without a score counts as processed, not as a match', () => {
    expect(batchOutcome(rowsOf(['done', null]))).toEqual({ finished: true, summary: 'Done — 0 strong matches (≥80%), 0 medium (60–79%).', canViewCandidates: true })
  })
})

describe('batchOutcome — empty and error contract', () => {
  it('nothing scored and nothing still running: not "Done — 0 strong matches", and no candidates to view', () => {
    expect(batchOutcome(rowsOf(['error'], ['error']))).toEqual({
      finished: true,
      summary: 'None of the 2 resumes could be processed. The reason is beside each file.',
      canViewCandidates: false,
    })
    expect(batchOutcome(rowsOf(['error'])).summary).toBe('The resume could not be processed. The reason is beside the file.')
  })

  it('no files at all', () => {
    expect(batchOutcome([])).toEqual({ finished: true, summary: '', canViewCandidates: false })
  })

  // Invalid input: N/A — the rows come from uploadRow(), which only gives these states.
})

