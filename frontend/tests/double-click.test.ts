import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { guardedBy } from '../lib/utils'

/**
 * SYN-111. A double click on "Create job" made two jobs, and "Save changes"
 * sent two PATCHes. Those buttons were disabled by the mutation's `isPending`,
 * which reaches the component only after TanStack Query notifies it (a
 * setTimeout) and React re-renders — two quick clicks both get through. A ref
 * is set in the click itself, so the second click sees it at once.
 *
 * These are `.tsx` components (Tier D, no DOM in this suite), so the test reads
 * the source, like dialogs-and-controls.test.ts: just before each call that
 * writes, a check must return when a ref is set, and then the ref is set. A
 * control that is still on screen after the answer hands its callbacks to
 * guardedBy(), which is tested for real below. The test cannot see that the
 * check comes after the handler's own validation. The real double clicks were
 * checked in Chrome.
 */
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

/**
 * The text before `call` — at most 600 characters, and never further back than
 * the write call above it — holds `if (… <ref>.current) return` and then
 * `<ref>.current = true`. So the guard of the handler above does not count
 * for this one.
 */
function guardBefore(src: string, call: string): string | null {
  const at = src.indexOf(call)
  if (at < 0) return null
  const above = Math.max(src.lastIndexOf('.mutate(', at - 1), src.lastIndexOf('.mutateAsync(', at - 1))
  const before = src.slice(Math.max(0, at - 600, above + 1), at)
  const check = [...before.matchAll(/if \((?:[^()]*\|\| )?(\w+)\.current\) return;?/g)].pop()
  if (!check) return null
  const ref = check[1]
  return before.indexOf(`${ref}.current = true`, check.index) > check.index ? ref : null
}

const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

describe('SYN-111 — a write button sends once, however fast it is clicked', () => {
  it.each([
    ['components/(recruiter)/JobForm.tsx', 'createJob.mutateAsync(', 'Create job'],
    ['components/(recruiter)/JobEditForm.tsx', 'updateJob.mutate(', 'Save changes'],
    ['components/(recruiter)/CandidateDetail.tsx', 'updateStage(', 'Reject / Shortlist'],
    ['components/(recruiter)/ScheduleModal.tsx', 'scheduleInterview(', 'Schedule (an interview and its emails)'],
    ['components/(recruiter)/Settings.tsx', 'createType.mutate(', 'Add round'],
    ['components/(recruiter)/TeamSettings.tsx', 'invite.mutate(', 'Invite / re-invite (an email)'],
    // Built guarded in SYN-110; listed so the guard is not dropped.
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'cancel.mutate(', 'Cancel interview (two emails)'],
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'reschedule.mutate(', 'Move interview (two emails)'],
    // Built guarded in SYN-106; listed so the guard is not dropped.
    ['components/(recruiter)/FailedUploads.tsx', 'add.mutate(', 'Add anyway (a resume is parsed and scored)'],
  ])('%s: %s is guarded by a ref (%s)', (file, call) => {
    const src = read(file)
    const ref = guardBefore(src, call)
    expect(ref, `${call} in ${file} needs a ref checked and set right before it`).not.toBeNull()
    expect(src, `${file} must declare ${ref} as a ref`).toMatch(new RegExp(`const ${ref} = (React\\.)?useRef\\(false\\)`))
  })

  it.each([
    ['components/(recruiter)/JobForm.tsx', 'creating', 'the page moves to the new job'],
    ['components/(recruiter)/JobEditForm.tsx', 'saving', 'the page moves to the job'],
    ['components/(recruiter)/ScheduleModal.tsx', 'sending', 'the dialog unmounts'],
  ])('%s: %s is cleared only when the request fails (%s)', (file, ref) => {
    const src = read(file)
    // Releasing it after a success would let a click during a slow navigation write again.
    expect(src, `${file} must not release ${ref} after a success`).not.toContain(`guardedBy(${ref}`)
    // One clear, and it opens the catch block or the onError callback: not a
    // finally, an onSettled or an onSuccess.
    expect(src.split(`${ref}.current = false`).length - 1, `${file} clears ${ref} in one place`).toBe(1)
    expect(src, `${file} must clear ${ref} first thing on the failure path`)
      .toMatch(new RegExp(`(?:catch \\([^)]*\\)|onError: \\([^)]*\\) =>) \\{\\s*${ref}\\.current = false`))
  })

  it.each([
    ['components/(recruiter)/TeamSettings.tsx', 'invite.mutate(', 'sending', 'Send again stays in its row'],
    ['components/(recruiter)/Settings.tsx', 'createType.mutate(', 'saving', 'the dialog closes a render after the answer'],
    ['components/(recruiter)/Settings.tsx', 'updateType.mutate(', 'saving', 'the dialog closes a render after the answer'],
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'cancel.mutate(', 'sending', 'the buttons go a render after the answer'],
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'reschedule.mutate(', 'sending', 'the dialog closes a render after the answer'],
    ['components/(recruiter)/FailedUploads.tsx', 'add.mutate(', 'adding', 'the row goes when the list is loaded again'],
    ['components/(recruiter)/CandidateDetail.tsx', 'updateStage(', 'moving', 'Reject and Shortlist stay on the page'],
  ])('%s: %s hands its callbacks to guardedBy(%s) — %s', (file, call, ref) => {
    // Found live: "Send again" stays in its row, and locally the answer came in
    // ~30 ms. A double click at human speed (the second click ~150 ms after the
    // first) found the ref clear again and sent a second invitation email.
    // guardedBy() holds the ref for a moment after a success, and frees it at
    // once after a failure. Nothing else in the file may release the ref.
    const src = read(file)
    expect(src, `${call} in ${file} must pass guardedBy(${ref}, …) as its callbacks`)
      .toMatch(new RegExp(`${escape(call)}[^;]*?guardedBy\\(${ref},`))
    expect(src, `${file} must leave the release of ${ref} to guardedBy()`).not.toContain(`${ref}.current = false`)
    // A second caller of the same mutation, outside the ref, would drop these callbacks.
    expect(src.split(call).length - 1, `${file} calls ${call} in one place`).toBe(1)
  })

  it('Settings.tsx saves an edited round behind the same guard as a new one', () => {
    // The add / edit branch comes after the ref is set, so both calls are behind it.
    const src = read('components/(recruiter)/Settings.tsx')
    const set = src.indexOf('saving.current = true')
    expect(set).toBeGreaterThan(-1)
    expect(src.slice(set, src.indexOf('updateType.mutate('))).toContain('if (editing === "new")')
  })

  it('Settings changes the round order with its own mutation', () => {
    // A second mutate() on one useMutation observer drops the callbacks of the
    // call before it. With one observer for Save round and for the order arrows,
    // an arrow clicked while an edited round was being saved left the Save round
    // ref set for the rest of the visit: every later Save round did nothing.
    const src = read('components/(recruiter)/Settings.tsx')
    expect(src).toContain('reorderType.mutateAsync(')
    expect(src).not.toContain('updateType.mutateAsync(')
  })

})

describe('guardedBy — the callbacks of a write behind a click guard', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps the guard set for 500 ms after a success, then clears it', () => {
    // 500 ms is the longest double click a system allows by default.
    vi.useFakeTimers()
    const guard = { current: true }
    const onSuccess = vi.fn()
    guardedBy(guard, { onSuccess }).onSuccess('the answer')
    expect(onSuccess).toHaveBeenCalledWith('the answer')
    expect(guard.current, 'at the answer').toBe(true)
    vi.advanceTimersByTime(499)
    expect(guard.current, 'one millisecond before the end').toBe(true)
    vi.advanceTimersByTime(1)
    expect(guard.current, 'at the end').toBe(false)
  })

  it('clears the guard at once after a failure: a retry is not a double click', () => {
    vi.useFakeTimers()
    const guard = { current: true }
    const onError = vi.fn()
    const failure = new Error('offline')
    guardedBy(guard, { onError }).onError(failure)
    expect(guard.current).toBe(false)
    expect(onError).toHaveBeenCalledWith(failure)
  })

  it('releases the guard when the caller gives no callbacks, or one that throws', () => {
    vi.useFakeTimers()
    const quiet = { current: true }
    guardedBy(quiet).onSuccess(undefined)
    vi.advanceTimersByTime(500)
    expect(quiet.current, 'no callbacks, success').toBe(false)

    const failed = { current: true }
    guardedBy(failed).onError(undefined)
    expect(failed.current, 'no callbacks, failure').toBe(false)

    const thrown = { current: true }
    expect(() => guardedBy(thrown, { onSuccess: () => { throw new Error('toast broke') } }).onSuccess(undefined)).toThrow('toast broke')
    vi.advanceTimersByTime(500)
    expect(thrown.current, 'a callback that throws').toBe(false)
  })
})
