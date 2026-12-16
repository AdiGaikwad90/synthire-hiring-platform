import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * SYN-110. `.tsx` components are Tier D (no DOM in this suite), so this reads
 * the source, like dialogs-and-controls.test.ts. The API refuses an
 * interviewer's cancel or reschedule (role-scoping.test.ts); this pins that
 * the page does not offer them, and that a cancelled interview takes no
 * feedback. The screens were checked in Chrome.
 */
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('SYN-110 — the interview page', () => {
  const page = read('components/(interviewer)/InterviewConduct.tsx')

  it('offers Reschedule and Cancel only to a recruiter or admin, on a scheduled interview', () => {
    // `user &&` first: while the user is loading, `user?.role !== 'interviewer'` is true.
    expect(page).toMatch(/user && user\.role !== 'interviewer' && interview\.status === 'scheduled' && <InterviewChangeButtons/)
  })

  it('offers no timer and no meeting link on a cancelled interview', () => {
    // "Join meeting" on a cancelled interview invites people to a meeting that is off.
    expect(page).toMatch(/\{interview\.status !== 'cancelled' && \(\s*<>\s*\{\/\* Timer \*\/\}/)
  })

  it('takes feedback only while the interview is scheduled', () => {
    expect(page).toMatch(/disabled=\{interview\.status !== 'scheduled'\}/)
    expect(page).toContain("'Interview cancelled'")
  })
})
