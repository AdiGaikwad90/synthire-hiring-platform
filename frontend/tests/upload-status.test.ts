import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { uploadRow, uploadPollInterval, isSettledUploadStatus, UPLOAD_POLL_TICKS, UPLOAD_POLL_MS } from '@/lib/upload-status'
import { UPLOAD_STATUS_LABELS, batchOutcome } from '@/lib/upload-status'
import {
  UPLOAD_SLOW_POLL_MS, UPLOAD_PROGRESS_IDS_MAX, MAX_UPLOAD_BYTES, NO_UPLOAD_PROGRESS,
  mergeProgress, pendingUploadIds, fileSizeLabel, pickedFileProblem, withoutRepeats,
} from '@/lib/upload-status'
import { UPLOAD_STOP_TICKS, checkUploads, nextUploadCheck, restartChecks, pickedFileKey } from '@/lib/upload-status'
import type { UploadProgress, UploadProgressItem } from '@/lib/upload-status'

/**
 * SYN-005. The upload dialog kept its own row state with hand-rolled 2-second
 * timers, never told the candidate lists anything had changed, and showed a
 * failure as the bare word "error". The row is now DERIVED from three facts —
 * was the upload accepted, what does the candidate say, how long has the batch
 * stood still — so there is no state to drift and nothing to clean up.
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

  // Whatever the file was doing: a retry leaves it in "parsing" or "scoring".
  it('becomes "background" from every state in progress', () => {
    for (const processing_status of ['queued', 'parsing', 'scoring', 'pending']) {
      expect(row({ candidate: { processing_status }, ticks: UPLOAD_POLL_TICKS + 1 }).status, processing_status).toBe('background')
    }
  })

  // The count belongs to the batch. A file accepted after the batch stood still
  // (more files added in the same dialog) has not been checked yet: it is new.
  it('does not call a file that was never answered for "background"', () => {
    expect(row({ candidate: null, ticks: UPLOAD_POLL_TICKS + 1 }).status).toBe('queued')
  })

  // After the last check no row is followed any more — also a file that was
  // never answered for, because every check failed.
  it('calls every file in progress "background" once the checks have stopped', () => {
    expect(row({ candidate: null, ticks: UPLOAD_STOP_TICKS }).status).toBe('queued')
    expect(row({ candidate: null, ticks: UPLOAD_STOP_TICKS + 1 }).status).toBe('background')
    expect(row({ accepted: false, ticks: UPLOAD_STOP_TICKS + 1 }).status, 'a file still being sent is not followed yet').toBe('uploading')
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
 * follows a batch for as long as it moves. When nothing has moved for 2
 * minutes it checks less often, and after 30 more minutes it stops.
 */
describe('uploadPollInterval', () => {
  it('checks every 2 seconds while a file is in progress and the batch is moving', () => {
    expect(uploadPollInterval(1, 0)).toBe(UPLOAD_POLL_MS)
    expect(uploadPollInterval(30, UPLOAD_POLL_TICKS)).toBe(UPLOAD_POLL_MS)
  })

  it('checks less often once nothing has moved for the window', () => {
    expect(uploadPollInterval(1, UPLOAD_POLL_TICKS + 1)).toBe(UPLOAD_SLOW_POLL_MS)
    expect(uploadPollInterval(3, UPLOAD_STOP_TICKS)).toBe(UPLOAD_SLOW_POLL_MS)
    expect(UPLOAD_SLOW_POLL_MS).toBeGreaterThan(UPLOAD_POLL_MS)
  })

  // A file can wait a day for the AI allowance of the next day. A dialog left
  // open does not check all that time: each check reads rows of the database.
  it('stops after 30 more minutes in which nothing moved', () => {
    expect(uploadPollInterval(1, UPLOAD_STOP_TICKS + 1)).toBe(false)
    expect(uploadPollInterval(100, UPLOAD_STOP_TICKS * 9)).toBe(false)
    expect((UPLOAD_STOP_TICKS - UPLOAD_POLL_TICKS) * UPLOAD_SLOW_POLL_MS).toBe(30 * 60 * 1000)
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
  it('settles a file the answer leaves out as failed, with a reason, so it is not asked about again', () => {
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
 * What useUploadProgress() does, without React: one check, then the wait that
 * nextUploadCheck() gives, until it says stop. `answer` is the API: what it
 * says at check `n` about the ids asked for, or an Error for a check that fails.
 */
async function follow(ids: string[], answer: (asked: string[], n: number) => UploadProgressItem[] | Error) {
  let known = NO_UPLOAD_PROGRESS
  let requests = 0
  const checks: { asked: string[] | null; wait: number | false }[] = []
  for (let n = 0; n < 1000; n++) {
    let asked: string[] | null = null
    known = await checkUploads(() => known, ids, async (list) => {
      requests++
      asked = list
      const said = answer(list, n)
      if (said instanceof Error) throw said
      return { items: said }
    })
    const wait = nextUploadCheck(ids, known)
    checks.push({ asked, wait })
    if (wait === false) break
  }
  return { known, checks, requests }
}
const count = (waits: (number | false)[], wait: number | false) => waits.filter((w) => w === wait).length

describe('checkUploads and nextUploadCheck — a batch from its first check to its last', () => {
  it('asks only about the files still in progress, and stops when the last one settles', async () => {
    const at = (n: number): Record<string, UploadProgressItem> => ({
      a: n >= 1 ? seen('a', 'complete', { overall_score: 82 }) : seen('a', 'queued'),
      b: n >= 3 ? seen('b', 'complete', { overall_score: 40 }) : seen('b', 'parsing'),
      c: n >= 5 ? seen('c', 'error', { processing_error: 'No readable text found in the resume' }) : seen('c', 'queued'),
    })
    const { known, checks, requests } = await follow(['a', 'b', 'c'], (asked, n) => asked.map((id) => at(n)[id]))

    expect(requests, 'one request a check').toBe(6)
    expect(checks.map((c) => c.asked)).toEqual([['a', 'b', 'c'], ['a', 'b', 'c'], ['b', 'c'], ['b', 'c'], ['c'], ['c']])
    expect(checks.map((c) => c.wait)).toEqual([UPLOAD_POLL_MS, UPLOAD_POLL_MS, UPLOAD_POLL_MS, UPLOAD_POLL_MS, UPLOAD_POLL_MS, false])
    expect(known.byId).toEqual(at(5))
  })

  // 2 minutes every 2 seconds, 30 minutes every 10 seconds, then no more: the
  // files are among the job's candidates, and that list keeps itself up to date.
  it('checks a batch that stands still fast, then slowly, then not at all', async () => {
    const { checks, requests } = await follow(['a'], () => [seen('a', 'queued')])
    const waits = checks.map((c) => c.wait)

    expect(requests, 'one request a check').toBe(242)
    expect(waits.slice(0, 61).every((w) => w === UPLOAD_POLL_MS), 'the first sighting and 60 quiet checks').toBe(true)
    expect(waits.slice(61, 241).every((w) => w === UPLOAD_SLOW_POLL_MS), '180 slow checks').toBe(true)
    expect(waits.slice(241)).toEqual([false])
    expect(checks.every((c) => c.asked?.join() === 'a')).toBe(true)
  })

  // The API refuses (a 503 from the daily allowance) or the request fails on
  // the network: the dialog used to go on every 2 seconds, with a retry each
  // time, for as long as it was open. (A browser that reports itself offline
  // is another case: React Query then sends no check, and nothing is counted.)
  it('counts a check that fails as a quiet one: one request a check, slower after 2 minutes, then no more', async () => {
    const { known, checks, requests } = await follow(['a', 'b'], () => new Error('503'))
    const waits = checks.map((c) => c.wait)

    expect(requests, 'a check that fails is not sent again').toBe(241)
    expect(count(waits, UPLOAD_POLL_MS)).toBe(60)
    expect(count(waits, UPLOAD_SLOW_POLL_MS)).toBe(180)
    expect(waits.at(-1)).toBe(false)
    expect(checks).toHaveLength(241)
    expect(checks.every((c) => c.asked?.join() === 'a,b'), 'each check asked once').toBe(true)
    expect(known).toEqual({ byId: {}, quiet: 241 })
  })

  it('loses nothing in a check that fails: what it knew stays, and the next answer counts', async () => {
    const known = { byId: { a: seen('a', 'parsing') }, quiet: 4 }
    const failed = await checkUploads(() => known, ['a'], async () => { throw new Error('network') })
    expect(failed).toEqual({ byId: known.byId, quiet: 5 })

    const next = await checkUploads(() => failed, ['a'], async () => ({ items: [seen('a', 'complete', { overall_score: 71 })] }))
    expect(next).toEqual({ byId: { a: seen('a', 'complete', { overall_score: 71 }) }, quiet: 0 })
  })

  it('counts an answer it cannot read as a failed check', async () => {
    const known = { byId: { a: seen('a', 'queued') }, quiet: 2 }
    for (const answer of [{}, { items: null }, null, 'Bad gateway']) {
      const next = await checkUploads(() => known, ['a'], async () => answer as never)
      expect(next, JSON.stringify(answer)).toEqual({ byId: known.byId, quiet: 3 })
    }
  })

  // "Upload more" is accepted while a check is out. The answer is added to
  // what is known when it comes, not to what was known when the check left —
  // or the last check before the stop takes the restart back.
  it('keeps a restart that was made while the request was out', async () => {
    let known: UploadProgress = { byId: { a: seen('a', 'queued') }, quiet: UPLOAD_STOP_TICKS }
    const restart = () => { known = restartChecks(known)! }

    const answered = await checkUploads(() => known, ['a', 'new'], async () => { restart(); return { items: [seen('a', 'queued'), seen('new', 'queued')] } })
    expect(answered.quiet, 'the new file is a move').toBe(0)

    known = { byId: { a: seen('a', 'queued') }, quiet: UPLOAD_STOP_TICKS }
    const still = await checkUploads(() => known, ['a'], async () => { restart(); return { items: [seen('a', 'queued')] } })
    expect(still).toEqual({ byId: known.byId, quiet: 1 })
    expect(nextUploadCheck(['a'], still)).toBe(UPLOAD_POLL_MS)

    known = { byId: { a: seen('a', 'queued') }, quiet: UPLOAD_STOP_TICKS }
    const failed = await checkUploads(() => known, ['a'], async () => { restart(); throw new Error('network') })
    expect(failed).toEqual({ byId: known.byId, quiet: 1 })
  })

  it('sends no request when no file is in progress', async () => {
    const known = { byId: { a: seen('a', 'complete', { overall_score: 9 }) }, quiet: 0 }
    let asked = 0
    expect(await checkUploads(() => known, ['a'], async () => { asked++; return { items: [] } })).toEqual({ byId: known.byId, quiet: 1 })
    expect(await checkUploads(() => NO_UPLOAD_PROGRESS, [], async () => { asked++; return { items: [] } })).toEqual({ byId: {}, quiet: 1 })
    expect(asked).toBe(0)
  })

  it('checks at once-a-2-seconds before the first answer, and not at all with no files', () => {
    expect(nextUploadCheck(['a'], undefined)).toBe(UPLOAD_POLL_MS)
    expect(nextUploadCheck([], undefined)).toBe(false)
    expect(nextUploadCheck(['a'], { byId: { a: seen('a', 'error') }, quiet: 0 })).toBe(false)
  })
})

describe('restartChecks', () => {
  it('starts the quiet count again and keeps every answer', () => {
    const known = { byId: { a: seen('a', 'queued') }, quiet: 77 }
    expect(restartChecks(known)).toEqual({ byId: known.byId, quiet: 0 })
    expect(known.quiet, 'the object given is not changed').toBe(77)
  })

  // An upload accepted now is a move. Without this a batch whose checks had
  // stopped kept the next one ("Upload more") from ever being checked.
  it('makes a batch whose checks had stopped be checked again', () => {
    const stopped = { byId: { old: seen('old', 'queued') }, quiet: UPLOAD_STOP_TICKS + 1 }
    expect(nextUploadCheck(['old', 'new'], stopped)).toBe(false)
    expect(nextUploadCheck(['old', 'new'], restartChecks(stopped))).toBe(UPLOAD_POLL_MS)
  })

  it('has nothing to restart before the first answer', () => {
    expect(restartChecks(undefined)).toBeUndefined()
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
    expect(body).toContain('candidatesApi.processing')
    expect(body).not.toContain('candidatesApi.get(')
    expect(hook).not.toContain('useQueries')
  })

  // The hook only joins the tested functions to React Query. Each check gets
  // what the last one knew — without it a settled file is asked about again and
  // the quiet count never grows — and the wait is the one nextUploadCheck() gives.
  it('makes each check with checkUploads() from what it knew, and waits what nextUploadCheck() says', () => {
    const body = hook.slice(hook.indexOf('export function useUploadProgress'), hook.indexOf('export function useDeleteCandidate'))
    expect(body).toContain('queryFn: () => checkUploads(() => qc.getQueryData<UploadProgress>(queryKey) ?? NO_UPLOAD_PROGRESS, ids.current, candidatesApi.processing),')
    expect(body).toContain('refetchInterval: (query) => nextUploadCheck(ids.current, query.state.data),')
    expect(body.match(/refetchInterval/g)).toHaveLength(1)
    expect(body.match(/queryFn/g)).toHaveLength(1)
    // The ids the next check reads are the ones of the last render.
    expect(body).toContain('React.useEffect(() => { ids.current = candidateIds })')
  })

  // The restart runs when the count of accepted uploads changes, and only
  // then: the key is the same array on every render, or the effect would run
  // on each one and the quiet count would never grow.
  it('starts the checks again when an upload is accepted, and only then', () => {
    const body = hook.slice(hook.indexOf('export function useUploadProgress'), hook.indexOf('export function useDeleteCandidate'))
    expect(body).toContain('React.useEffect(() => { qc.setQueryData<UploadProgress>(queryKey, restartChecks) }, [candidateIds.length, qc, queryKey])')
    expect(body).toContain("const queryKey = React.useMemo(() => ['upload-progress', id], [id])")
  })

  // The hook's two other rules. No check before a file is accepted, and the
  // first one at once when it is. Lists and counts follow each file that settles (SYN-005).
  it('checks only when there is an upload to follow, and refreshes the lists each time a file settles', () => {
    const body = hook.slice(hook.indexOf('export function useUploadProgress'), hook.indexOf('export function useDeleteCandidate'))
    expect(body).toContain('enabled: candidateIds.length > 0,')
    expect(body).toContain("const settled = Object.values(progress.byId).filter((c) => candidatePollInterval(c.processing_status) === false).length")
    expect(body).toMatch(/React\.useEffect\(\(\) => \{\s+if \(settled > 0\) invalidateCandidateViews\(qc\)\s+\}, \[settled, qc\]\)/)
  })

  // React Query's defaults are part of the rule: no interval check in a hidden
  // tab, and one check when the tab is shown again or the network comes back.
  it('leaves the focus, reconnect and hidden-tab rules to React Query', () => {
    const body = hook.slice(hook.indexOf('export function useUploadProgress'), hook.indexOf('export function useDeleteCandidate'))
    for (const option of ['refetchOnWindowFocus', 'refetchOnReconnect', 'refetchIntervalInBackground', 'refetchOnMount', 'staleTime', 'retry']) {
      expect(body, `${option} must not be set for the upload checks`).not.toContain(option)
    }
  })

  it('says why "Upload" is off without a job, and how many listed files will be left out', () => {
    expect(dialog).toMatch(/\{picked\.length > 0 && !job && \(\s+<div className="small" role="alert"[^>]*>\s+Choose a job first — resumes are scored against a job\.\s+<\/div>/)
    expect(dialog).toContain('{plural(ready.length, "file")} to upload')
    expect(dialog).toContain("{ready.length < picked.length && ` · ${picked.length - ready.length} can't be uploaded and will be left out`}")
  })

  // A resume dropped on the zone is listed, not sent: the zone must not say "upload".
  it('says "Drop to add" over the resume zone, "Drop to upload" over the JD zone', () => {
    const zone = read('components/(recruiter)/Dropzone.tsx')
    expect(zone).toContain('{over ? (multiple ? "Drop to add" : "Drop to upload") : multiple ? "Drag & drop resumes here" : "Drag & drop a JD here"}')
  })

  it('gives each row the quiet count of the batch', () => {
    expect(dialog).toContain('ticks: progress.quiet,')
    expect(dialog).toContain('candidate: (f.candidateId && progress.byId[f.candidateId]) || null,')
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

  it('lists a file once, with its size in words, and empties the list when the upload starts', () => {
    expect(dialog).toContain('const fresh = new Set(withoutRepeats(list.map((p) => p.file), checked.map((c) => c.file)));')
    expect(dialog).toContain('return [...list, ...checked.filter((c) => fresh.has(c.file))];')
    expect(dialog).toContain('key={pickedFileKey(p.file)}')
    expect(dialog).toContain('size={fileSizeLabel(p.file.size)}')
    expect(dialog).toContain('size: fileSizeLabel(file.size),')
    const start = dialog.slice(dialog.indexOf('const startUpload'), dialog.indexOf('const rows ='))
    expect(start).toContain('setPicked([]);')
  })

  it('keeps "Upload" off without a job or without a file that can be sent', () => {
    expect(dialog).toContain('disabled={!job || ready.length === 0} onClick={startUpload}>')
    const start = dialog.slice(dialog.indexOf('const startUpload'), dialog.indexOf('const rows ='))
    expect(start).toContain('if (!job || ready.length === 0 || withinDoubleClick(startedAt.current)) return;')
  })

  // A file that was removed from the list can be picked again: the browser
  // reports no change for the same file unless the input was emptied.
  it('empties the file input after each pick', () => {
    const zone = read('components/(recruiter)/Dropzone.tsx')
    expect(zone).toMatch(/onChange=\{\(e\) => \{\s+handleFiles\(e\.target\.files\);\s+(?:\/\/[^\n]*\s+)?e\.target\.value = "";\s+\}\}/)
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
describe('pickedFileKey', () => {
  it('is the same for the same name, size and date, and differs when one of them differs', () => {
    const f = { name: 'cv.pdf', size: 2048, lastModified: 17 }
    expect(pickedFileKey(f)).toBe('cv.pdf|2048|17')
    expect(pickedFileKey({ ...f })).toBe(pickedFileKey(f))
    for (const other of [{ ...f, name: 'cv2.pdf' }, { ...f, size: 2049 }, { ...f, lastModified: 18 }]) {
      expect(pickedFileKey(other), JSON.stringify(other)).not.toBe(pickedFileKey(f))
    }
  })
})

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

