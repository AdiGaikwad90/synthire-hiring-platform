import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * SYN-111. A double click on "Create job" made two jobs, and "Save changes"
 * sent two PATCHes. Those buttons were disabled by the mutation's `isPending`,
 * which reaches the component only after TanStack Query notifies it (a
 * setTimeout) and React re-renders — two quick clicks both get through. A ref
 * is set in the click itself, so the second click sees it at once.
 *
 * These are `.tsx` components (Tier D, no DOM in this suite), so the test reads
 * the source, like dialogs-and-controls.test.ts: before each call that writes,
 * the handler must return when its ref is set, then set it. The real double
 * clicks were checked in Chrome.
 */
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

/**
 * The 600 characters before `call` hold `if (… <ref>.current) return` and then
 * `<ref>.current = true`. It takes the last such check, the one nearest the
 * call: a guard of the handler above must not count for this one.
 */
function guardBefore(src: string, call: string): string | null {
  const at = src.indexOf(call)
  if (at < 0) return null
  const before = src.slice(Math.max(0, at - 600), at)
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
  ])('%s: %s is guarded by a ref (%s)', (file, call) => {
    const src = read(file)
    const ref = guardBefore(src, call)
    expect(ref, `${call} in ${file} needs a ref checked and set right before it`).not.toBeNull()
    expect(src, `${file} must declare ${ref} as a ref`).toMatch(new RegExp(`const ${ref} = (React\\.)?useRef\\(false\\)`))
    expect(src, `${file} must release ${ref} when the request fails`).toContain(`${ref}.current = false`)
  })

  it('CandidateDetail does not send a stage the candidate is in, or is on the way to', () => {
    // Found live: the buttons stay on the page, and locally the first PATCH was
    // answered in ~20 ms. `moving` was clear again when the second click of a
    // double click landed, so it sent a second PATCH.
    const src = read('components/(recruiter)/CandidateDetail.tsx')
    expect(src).toMatch(/if \(asked\.current === status \|\| apiCandidate\?\.status === status\) return/)
    expect(src).toContain('asked.current = status')
    // A stage changed somewhere else (an interview scheduled) must not leave the button dead.
    expect(src).toMatch(/useEffect\(\(\) => \{ asked\.current = null;? \}, \[apiCandidate\?\.status\]\)/)
  })

  it('CandidateDetail sends Reject and Shortlist through one guarded handler', () => {
    const src = read('components/(recruiter)/CandidateDetail.tsx')
    expect(src.split('updateStage(').length - 1, 'one call site for both buttons').toBe(1)
  })
})
