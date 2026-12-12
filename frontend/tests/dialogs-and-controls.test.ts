import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * SYN-099, SYN-100, SYN-103. These are `.tsx` components (Tier D, no DOM in
 * this suite), so the tests read the source — like no-dead-controls.test.ts.
 * They fail if the fix is removed; they cannot prove how a screen reader
 * speaks the result (that was checked in the browser).
 */
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('SYN-099 — deleting an interview round asks first', () => {
  const settings = read('components/(recruiter)/Settings.tsx')

  it('the trash button opens a confirmation, it does not delete', () => {
    const trash = settings.match(/label=\{`Delete \$\{r\.name\}`\}[^>]*onClick=\{([^}]*\})/)
    expect(trash, 'the round delete button').not.toBeNull()
    expect(trash![1]).not.toMatch(/remove\(|deleteType\.mutate/)
  })

  it('the delete runs from a ConfirmDialog that says what happens to scheduled interviews', () => {
    expect(settings).toMatch(/<ConfirmDialog[\s\S]*?deleteType\.mutate/)
    expect(settings).toMatch(/no longer name a round/)
  })
})

describe('SYN-100 — dialogs and icon buttons for screen readers and keyboards', () => {
  const modal = read('components/ui/modal.tsx')

  it('a dialog is announced as a modal dialog, named by its title', () => {
    expect(modal).toMatch(/role="dialog"/)
    expect(modal).toMatch(/aria-modal="true"/)
    expect(modal).toMatch(/aria-labelledby=/)
  })

  it('focus moves into the dialog when it opens, and back when it closes', () => {
    expect(modal).toMatch(/\.focus\(\)/)
    expect(modal).toMatch(/document\.activeElement/)
  })

  it('the resume zoom buttons say what they do', () => {
    const detail = read('components/(recruiter)/CandidateDetail.tsx')
    expect(detail).toMatch(/<IconButton [^\n]*label="Zoom out"/)
    expect(detail).toMatch(/<IconButton [^\n]*label="Zoom in"/)
  })

  it('every raw tsIconBtn button has an aria-label (IconButton requires one)', () => {
    let count = 0
    const files = readdirSync(join(__dirname, '..', 'components'), { recursive: true, encoding: 'utf8' })
      .filter(f => f.endsWith('.tsx'))
    for (const f of files) {
      // A whole opening tag, across lines; `=>` inside a handler does not end it.
      const tags = (read(join('components', f)).match(/<button\b(?:=>|[^>])*>/g) ?? []).filter(t => t.includes('tsIconBtn'))
      for (const tag of tags) expect(tag, `${f}: ${tag}`).toMatch(/aria-label=/)
      count += tags.length
    }
    expect(count, 'the scan finds the raw icon buttons (7 on 2026-12-12)').toBeGreaterThanOrEqual(7)
  })
})

describe('SYN-103 — the dashboard does not say "Welcome back" to a first visit', () => {
  it('the greeting makes no claim about earlier visits', () => {
    expect(read('components/(recruiter)/Dashboard.tsx')).not.toMatch(/Welcome back/)
  })
})
