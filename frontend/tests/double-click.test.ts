import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { guardedBy, withinDoubleClick } from '../lib/utils'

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
    ['components/(recruiter)/TeamSettings.tsx', 'revoke.mutate(', 'Withdraw invitation, from its confirm step (SYN-130)'],
    // Built guarded in SYN-110; listed so the guard is not dropped.
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'cancel.mutate(', 'Cancel interview (two emails)'],
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'reschedule.mutate(', 'Move interview (two emails)'],
    // Built guarded in SYN-106; listed so the guard is not dropped.
    ['components/(recruiter)/FailedUploads.tsx', 'add.mutate(', 'Add anyway (a resume is parsed and scored)'],
    ['components/(recruiter)/FailedUploadView.tsx', 'add.mutate(', 'Add anyway on the page of a failed upload (SYN-128)'],
    ['components/(recruiter)/FailedUploadView.tsx', 'remove.mutate(', 'Remove on the page of a failed upload, from its confirm step (SYN-128)'],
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
    ['components/(recruiter)/FailedUploadView.tsx', 'removing', 'the page moves to the job'],
  ])('%s: %s is cleared only when the request fails (%s)', (file, ref) => {
    const src = read(file)
    // Releasing it after a success would let a click during a slow navigation write again.
    expect(src, `${file} must not release ${ref} after a success`).not.toContain(`guardedBy(${ref}`)
    // One clear, and it opens the catch block or the onError callback: not a
    // finally, an onSettled or an onSuccess.
    expect(src.split(`${ref}.current = false`).length - 1, `${file} clears ${ref} in one place`).toBe(1)
    // One set too: a second one, before the check, leaves the button dead.
    expect(src.match(new RegExp(`${ref}\\.current\\s*=\\s*true`, 'g')), `${file} sets ${ref} in one place`).toHaveLength(1)
    expect(src, `${file} must clear ${ref} first thing on the failure path`)
      .toMatch(new RegExp(`(?:catch \\([^)]*\\)|onError: \\([^)]*\\) =>) \\{\\s*${ref}\\.current = false`))
  })

  it.each([
    ['components/(recruiter)/TeamSettings.tsx', 'invite.mutate(', 'sending', 'Send again stays in its row'],
    ['components/(recruiter)/TeamSettings.tsx', 'revoke.mutate(', 'withdrawingNow', 'the confirm step closes a render after the answer'],
    ['components/(recruiter)/Settings.tsx', 'createType.mutate(', 'saving', 'the dialog closes a render after the answer'],
    ['components/(recruiter)/Settings.tsx', 'updateType.mutate(', 'saving', 'the dialog closes a render after the answer'],
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'cancel.mutate(', 'sending', 'the buttons go a render after the answer'],
    ['components/(recruiter)/InterviewChangeButtons.tsx', 'reschedule.mutate(', 'sending', 'the dialog closes a render after the answer'],
    ['components/(recruiter)/FailedUploads.tsx', 'add.mutate(', 'adding', 'the row goes when the list is loaded again'],
    ['components/(recruiter)/FailedUploadView.tsx', 'add.mutate(', 'adding', 'the page changes when the candidate is loaded again'],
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

/**
 * SYN-138. "Continue" and "Create job" are one button slot in the Create job
 * form: at step 3 the first click of a double click moved the form to the
 * review step, and the second click landed on "Create job" there. The job was
 * created and the recruiter never saw the review. The same double click on an
 * earlier step moved two steps.
 *
 * Both buttons ignore a click that comes less than a double click after the
 * form moved forward. The time rule is tested for real; the form is a `.tsx`
 * component, so its handlers are read from the source. The real double clicks,
 * Enter twice and a held Enter key were checked in Chrome.
 */
describe('withinDoubleClick — was a moment less than a double click ago', () => {
  afterEach(() => { vi.useRealTimers() })

  it('is true for 500 ms after the moment, and false from then on', () => {
    vi.useFakeTimers()
    const at = Date.now()
    expect(withinDoubleClick(at), 'at the moment').toBe(true)
    vi.advanceTimersByTime(499)
    expect(withinDoubleClick(at), 'one millisecond before the end').toBe(true)
    vi.advanceTimersByTime(1)
    expect(withinDoubleClick(at), 'at the end').toBe(false)
    vi.advanceTimersByTime(60_000)
    expect(withinDoubleClick(at), 'a minute later').toBe(false)
  })

  it('is false for a ref that was never set (0)', () => {
    vi.useFakeTimers()
    expect(withinDoubleClick(0)).toBe(false)
  })

  // A clock that is set back must not leave the button dead until it catches up.
  it('is false for a moment that is more than a double click in the future', () => {
    vi.useFakeTimers()
    expect(withinDoubleClick(Date.now() + 500), 'the clock went back 500 ms').toBe(false)
    expect(withinDoubleClick(Date.now() + 3_600_000), 'the clock went back an hour').toBe(false)
    expect(withinDoubleClick(Date.now() + 499), 'a small correction still counts').toBe(true)
  })
})

describe('SYN-138 — a double click on Continue does not also press what the next step puts there', () => {
  const src = read('components/(recruiter)/JobForm.tsx')

  it('Continue and Create job both start by ignoring a click that comes too soon after a step', () => {
    expect(src).toMatch(/const steppedAt = React\.useRef\(0\)/)
    expect(src, 'Continue').toMatch(/const goNext = \(\) => \{\s*if \(withinDoubleClick\(steppedAt\.current\)\) return;/)
    expect(src, 'Create job').toMatch(/const handleSubmit = async \(\) => \{\s*if \(withinDoubleClick\(steppedAt\.current\)\) return;/)
    // The buttons call those two handlers themselves: a copy of one without the check brings the fault back.
    expect(src, 'Continue').toContain('<Button variant="primary" onClick={goNext}>')
    expect(src, 'Create job').toContain('<Button variant="primary" onClick={handleSubmit} loading={createJob.isPending}>')
  })

  it('the moment is noted where the form moves forward, and nowhere else', () => {
    // Not on Back and not on a failed check of the step: neither puts a new button under the pointer.
    // Any spelling of an assignment counts.
    expect(src.match(/steppedAt\.current\s*=(?!=)/g), 'one place').toHaveLength(1)
    // After the check of the step — a step with an error stays — and before the step changes.
    expect(src).toMatch(/if \(Object\.keys\(e\)\.length > 0\) return;\s*steppedAt\.current = Date\.now\(\);\s*setStep\(s => Math\.min\(TOTAL_STEPS, s \+ 1\)\)/)
  })

  it('Back moves at once: it has no check and notes nothing', () => {
    expect(src).toContain('const goBack = () => setStep(s => Math.max(1, s - 1));')
  })

  it('a key that is held down does not press the step buttons again', () => {
    // Enter on a focused button clicks it on each repeat of the key. The guard is
    // on the element that holds the three step buttons and nothing else. Not on one
    // button: React keeps the DOM button when Continue becomes Create job, so a
    // guard on Continue alone is gone at step 4. Not on a parent that holds a
    // field: a held Backspace must go on deleting.
    expect(src).toMatch(new RegExp([
      String.raw`onKeyDown=\{e => \{ if \(e\.repeat\) e\.preventDefault\(\); \}\}>`,
      String.raw`<Button variant="secondary" onClick=\{goBack\}[\s\S]*?</Button>`,
      String.raw`\{step < TOTAL_STEPS \? \(`,
      String.raw`<Button variant="primary" onClick=\{goNext\}>[\s\S]*?</Button>`,
      String.raw`\) : \(`,
      String.raw`<Button variant="primary" onClick=\{handleSubmit\}[\s\S]*?</Button>`,
      String.raw`\)\}`,
      String.raw`</div>`,
    ].join(String.raw`\s*`)))
    expect(src.match(/\.repeat\b/g), 'one guard').toHaveLength(1)
  })
})
