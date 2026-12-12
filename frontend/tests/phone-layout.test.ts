import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * SYN-077, SYN-093 — the landing page and the account pages (sign-in, sign-up,
 * forgot and reset password, invitation) are read on phones by people who have
 * not signed in yet. At 390 px the sign-in form ran 22 px off the screen, the
 * landing page's illustration lay over its text and the feature cards stayed
 * in three columns: the stylesheet had no rule for a narrow screen.
 *
 * Layout is checked live (TESTING.md §10); this pins the rules so they are not
 * dropped. It reads the narrow-screen block of globals.css.
 */
const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8')
const start = css.indexOf('@media (max-width: 760px)')
const block = start < 0 ? '' : css.slice(start, css.indexOf('\n}\n', start))
const rule = (selector: string) => {
  const i = block.indexOf(selector + ' {')
  return i < 0 ? '' : block.slice(i, block.indexOf('}', i))
}

describe('narrow screens (SYN-077, SYN-093)', () => {
  it('has a narrow-screen block', () => {
    expect(block).not.toBe('')
  })

  it('puts the account pages in one column', () => {
    expect(rule('.tsLogin')).toMatch(/grid-template-columns:\s*1fr;/)
    // body does not scroll, so without this the lower fields could not be reached.
    expect(rule('.tsLogin')).toMatch(/overflow-y:\s*auto/)
  })

  it('puts the landing hero in one column, without the illustration', () => {
    expect(rule('.tsLanding-hero')).toMatch(/grid-template-columns:\s*1fr;/)
    expect(rule('.tsLanding-heroVis')).toMatch(/display:\s*none/)
  })

  it('puts the landing feature cards in one column, and only those', () => {
    expect(rule('.tsLanding-features .tsGrid-3')).toMatch(/grid-template-columns:\s*1fr;/)
  })
})
