import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { sourceFiles } from './source-files'

/**
 * SYN-076 — the public landing page stated as fact things the product does not
 * do or have: speeds nobody measured, customers and a quotation it never had,
 * a trial, priced plans and integrations with no billing behind them, a
 * compliance badge, and links and buttons that went nowhere.
 *
 * The page is static text in a component (Tier D — nothing to render-test), so
 * this reads the source: the retired claims must not come back, and nothing on
 * the page may be a dead end. It does not prove a new sentence true — read the
 * page against the product when changing it.
 */
const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8')
const source = read('components/(auth)/Landing.tsx')

/** A string is matched in any case, anywhere; use a regex where a word could be part of an honest one ("industrial"). */
const absent = (phrases: (string | RegExp)[], text = source, where = 'the landing page') => {
  for (const phrase of phrases) {
    const found = typeof phrase === 'string' ? text.toLowerCase().includes(phrase.toLowerCase()) : phrase.test(text)
    expect(found, `"${phrase}" must not be on ${where}`).toBe(false)
  }
}

describe('Landing page — only what the product does (SYN-076)', () => {
  it('names no real company and no invented customer', () => {
    absent(['Stripe', 'Vercel', /\bLinear\b/, /\bNotion\b/, 'Figma', 'Plaid', 'OpenAI', 'Greenhouse', 'Ashby', /\bSlack\b/, 'Camila Restrepo', 'Trusted by', 'customer rating', 'Customers'])
  })

  it('states no figure that nobody measured', () => {
    absent(['10×', '10x', '1,000', '90 seconds', 'top 5%', /\b70%/, '500+', '2.1M', 'in minutes', '3 weeks'])
  })

  it('offers no trial, plan, price, integration or certification that does not exist', () => {
    absent([/\btrial\b/i, 'Pricing', 'per-seat', '/ seat', /\$\d/, 'AI screens', 'SOC 2', 'GDPR', 'newsletter', 'Subscribe', 'Changelog', 'Careers', 'open-source', 'Resume Breakdown 2.0'])
  })

  it('has no link or button that goes nowhere', () => {
    absent(['href="#"', 'coming soon', 'Watch demo', 'Learn more'])
    // Reads each tag up to its first ">", which is the one in "=>": enough while onClick comes first.
    const buttons = source.match(/<(?:button|Button|IconButton)\b[^>]*/g) ?? []
    expect(buttons.length).toBeGreaterThan(0)
    for (const tag of buttons) expect(tag, `${tag} needs an onClick`).toContain('onClick')
  })

  // The same sentence stood beside the sign-in and sign-up forms.
  it('the sign-in and sign-up pages state no figure that nobody measured either', () => {
    for (const path of ['components/(auth)/AuthLayout.tsx', 'components/(auth)/LoginForm.tsx', 'app/(auth)/signup/page.tsx']) {
      absent(['1,000', 'in minutes', 'ridiculously fast', '10×'], read(path), path)
    }
  })

  // SYN-083: the sign-up form still promised a trial after the landing page stopped,
  // and the sign-in form had a "Remember me for 30 days" box that nothing read.
  it('the sign-up form promises no trial and no terms of payment', () => {
    absent([/\btrial\b/i, 'credit card', /\bfree for\b/i, /\bdays? free\b/i, /no (card|payment)/i], read('components/(auth)/SignupForm.tsx'), 'the sign-up form')
  })

  it('the sign-in form has no "Remember me" choice that changes nothing', () => {
    const form = read('components/(auth)/LoginForm.tsx')
    absent(['Remember me'], form, 'the sign-in form')
    // What it says instead is how long a session really lasts.
    expect(form).toContain('{SESSION_NOTE}')
  })

  // SYN-053, SYN-054: links to Terms and Privacy pages that do not exist, an "I agree" box
  // for them, and Google and LinkedIn buttons that only said "coming soon".
  it('the sign-in and sign-up forms offer no sign-in method and no document that does not exist', () => {
    for (const path of ['components/(auth)/LoginForm.tsx', 'components/(auth)/SignupForm.tsx']) {
      absent([/coming soon/i, /Continue with (Google|LinkedIn)/, /continue with/i, /Terms/, /Privacy/, /I agree/i], read(path), path)
    }
  })

  // SYN-038: "© 2025" stood in five emails long after 2025, and "© 2026" here was on the same road.
  // A copyright line with no year cannot go out of date.
  it('no screen prints a copyright year that someone typed', () => {
    for (const file of [...sourceFiles('components'), ...sourceFiles('app')]) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/(©|&copy;|&#169;)[^<{]*\d{4}/)
    }
    expect(source).toContain('© Synthire')
  })

  it('still sends a visitor to sign up and to sign in', () => {
    expect(source).toContain('"/signup"')
    expect(source).toContain('"/login"')
  })
})
