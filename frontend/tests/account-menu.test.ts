import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-104. The account menu's trigger (avatar and name, top right) was a
 * `<div onClick>`: Tab did not reach it and Enter or Space did nothing, so a
 * keyboard user could not reach Account, Settings or Sign out. Navigation is a
 * `.tsx` component (no DOM in this suite), so this reads the source; the
 * keyboard was checked in the browser.
 */
const nav = readFileSync(join(ROOT, 'components/shared/Navigation.tsx'), 'utf8')
const trigger = nav.match(/<(\w+)\b(?:=>|[^>])*className="tsTopBar-user"(?:=>|[^>])*>/)

describe('the account menu trigger (SYN-104)', () => {
  it('is a button, so Tab reaches it and Enter or Space opens the menu', () => {
    expect(trigger, 'the tsTopBar-user element').not.toBeNull()
    expect(trigger![1]).toBe('button')
    expect(trigger![0]).toMatch(/type="button"/)
  })

  it('says whether the menu is open, and which element the menu is', () => {
    expect(trigger![0]).toMatch(/aria-expanded=\{menuOpen\}/)
    expect(trigger![0]).toMatch(/aria-controls=/)
  })

  it('Escape closes the menu and gives focus back to the trigger', () => {
    expect(nav).toMatch(/e\.key === "Escape"/)
    expect(nav).toMatch(/triggerRef\.current\?\.focus\(\)/)
  })
})
