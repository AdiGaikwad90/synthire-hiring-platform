import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { releaseSoon } from '../lib/utils'

/**
 * SYN-111. A double click on "Create job" made two jobs, and "Save changes"
 * sent two PATCHes. Those buttons were disabled by the mutation's `isPending`,
 * which reaches the component only after TanStack Query notifies it (a
 * setTimeout) and React re-renders — two quick clicks both get through. A ref
 * is set in the click itself, so the second click sees it at once.
 *
 * These are `.tsx` components (Tier D, no DOM in this suite), so the test reads
 * the source, like dialogs-and-controls.test.ts: just before each call that
 * writes, a check must return when a ref is set, and then the ref is set. It
 * cannot see more than that: not that the check comes after the handler's own
 * validation, and not on which path the ref is cleared. The real double clicks
 * were checked in Chrome.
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
    expect(src, `${file} must clear ${ref} somewhere (when the request fails)`).toContain(`${ref}.current = false`)
  })

  it.each([
    ['components/(recruiter)/TeamSettings.tsx', 'invite.mutate(', 'Send again stays in its row'],
    ['components/(recruiter)/Settings.tsx', 'createType.mutate(', 'the dialog closes a render after the answer'],
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'cancel.mutate(', 'the buttons go a render after the answer'],
    ['components/(recruiter)/FailedUploads.tsx', 'add.mutate(', 'the row goes when the list is loaded again'],
    ['components/(recruiter)/CandidateDetail.tsx', 'updateStage(', 'Reject and Shortlist stay on the page'],
  ])('%s: a control that is still on screen after the answer keeps its ref for a moment after a success (%s)', (file, call) => {
    // Found live: "Send again" stays in its row, and locally the answer came in
    // ~30 ms. A double click at human speed (the second click ~150 ms after the
    // first) found the ref clear again and sent a second invitation email.
    const src = read(file)
    const ref = guardBefore(src, call)
    expect(src, `${file} must release ${ref} with releaseSoon() after a success`).toContain(`releaseSoon(${ref})`)
    const lines = src.split('\n')
    // After a failure the button must work again at once: a retry is not a double click.
    const slowOnFailure = lines.filter((l) => /onError|onSettled/.test(l) && l.includes(`releaseSoon(${ref})`))
    expect(slowOnFailure, `${file} must not hold ${ref} after a failure`).toEqual([])
    const clearedOnSuccess = lines.filter((l) => /onSuccess|onSettled/.test(l) && l.includes(`${ref}.current = false`))
    expect(clearedOnSuccess, `${file} must not clear ${ref} at once after a success`).toEqual([])
  })

  it('Settings changes the round order with its own mutation', () => {
    // A second mutate() on one useMutation observer drops the callbacks of the
    // call before it. With one observer for Save round and for the order arrows,
    // an arrow clicked while a save was in flight left the Save round ref set
    // for the rest of the visit: every later Save round did nothing.
    const src = read('components/(recruiter)/Settings.tsx')
    expect(src).toContain('reorderType.mutateAsync(')
    expect(src).not.toContain('updateType.mutateAsync(')
  })

  it('CandidateDetail does not send the stage the candidate is in', () => {
    // Found live: the buttons stay on the page, and locally the first PATCH was
    // answered in ~20 ms. `moving` was clear again when the second click of a
    // double click landed, so it sent a second PATCH. The ref now stays set for
    // a moment after the answer (above); by then the page has the new stage.
    const src = read('components/(recruiter)/CandidateDetail.tsx')
    expect(src).toMatch(/if \(apiCandidate\?\.status === status \|\| moving\.current\) return/)
  })

  it('CandidateDetail sends Reject and Shortlist through one guarded handler', () => {
    const src = read('components/(recruiter)/CandidateDetail.tsx')
    expect(src.split('updateStage(').length - 1, 'one call site for both buttons').toBe(1)
  })
})

describe('releaseSoon — a guard stays set through the rest of a double click', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps the guard set for 500 ms after the answer, then clears it', () => {
    // 500 ms is the longest double click a system allows by default.
    vi.useFakeTimers()
    const guard = { current: true }
    releaseSoon(guard)
    expect(guard.current, 'at the answer').toBe(true)
    vi.advanceTimersByTime(499)
    expect(guard.current, 'one millisecond before the end').toBe(true)
    vi.advanceTimersByTime(1)
    expect(guard.current, 'at the end').toBe(false)
  })
})
