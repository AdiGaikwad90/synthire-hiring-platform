import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-091 — a user could not change their own name or sign-in address: no
 * screen offered it. `/account` is for every role, so it lives in the
 * `(interviewer)` group (top bar only), which must let a recruiter stay on it.
 * The link that confirms a new address opens `/confirm-email/<token>`.
 *
 * The screens are components (Tier D): these read their source. They are a
 * tripwire for the wiring; the live check covers what the screens do.
 */
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

describe('the account page is reachable by every role (SYN-091)', () => {
  it('/account renders the Account screen', () => {
    expect(read('app/(interviewer)/account/page.tsx')).toContain('<Account />')
  })

  it('the top bar menu links it for every role, not only where Settings is offered', () => {
    const source = read('components/shared/Navigation.tsx')
    const account = source.indexOf("router.push('/account')")
    expect(account, 'no Account item in the menu').toBeGreaterThan(-1)
    // Before the Settings block, which is for recruiters and admins only.
    expect(account).toBeLessThan(source.indexOf('{canOpenSettings && ('))
  })

  it('the (interviewer) layout does not send a recruiter away from /account', () => {
    expect(read('app/(interviewer)/layout.tsx')).toMatch(/pathname !== ['"]\/account['"]/)
  })
})

describe('the link that confirms a new address (SYN-091)', () => {
  it('has its page, outside the signed-in area', () => {
    expect(existsSync(join(ROOT, 'app/(auth)/confirm-email/[token]/page.tsx'))).toBe(true)
  })

  it('is confirmed by a click, not on page load: mail scanners open links', () => {
    const source = read('components/(auth)/ConfirmEmail.tsx')
    expect(source).toContain('type="submit"')
    expect(source).not.toMatch(/useEffect\([^)]*confirm/s)
  })
})
