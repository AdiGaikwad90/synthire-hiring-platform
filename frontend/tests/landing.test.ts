import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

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
const source = readFileSync(fileURLToPath(new URL('../components/(auth)/Landing.tsx', import.meta.url)), 'utf8')

const absent = (phrases: (string | RegExp)[]) => {
  for (const phrase of phrases) {
    const found = typeof phrase === 'string' ? source.toLowerCase().includes(phrase.toLowerCase()) : phrase.test(source)
    expect(found, `"${phrase}" must not be on the landing page`).toBe(false)
  }
}

describe('Landing page — only what the product does (SYN-076)', () => {
  it('names no real company and no invented customer', () => {
    absent(['Stripe', 'Vercel', 'Linear', 'Notion', 'Figma', 'Plaid', 'OpenAI', 'Greenhouse', 'Ashby', 'Slack', 'Camila Restrepo', 'Trusted by', 'customer rating', 'Customers'])
  })

  it('states no figure that nobody measured', () => {
    absent(['10×', '10x', '1,000', '90 seconds', 'top 5%', '70%', '500+', '2.1M', '4.9', 'in minutes', '3 weeks'])
  })

  it('offers no trial, plan, price, integration or certification that does not exist', () => {
    absent(['trial', 'Pricing', 'per-seat', '/ seat', /\$\d/, 'Starter', 'Professional', 'AI screens', 'SOC 2', 'GDPR', 'newsletter', 'Subscribe', 'Changelog', 'Careers', 'open-source', 'Resume Breakdown 2.0', 'offer'])
  })

  it('has no link or button that goes nowhere', () => {
    absent(['href="#"', 'coming soon', 'Watch demo', 'Learn more'])
    const buttons = source.match(/<(?:button|Button|IconButton)\b[^>]*/g) ?? []
    expect(buttons.length).toBeGreaterThan(0)
    for (const tag of buttons) expect(tag, `${tag} needs an onClick`).toContain('onClick')
  })

  it('still sends a visitor to sign up and to sign in', () => {
    expect(source).toContain('"/signup"')
    expect(source).toContain('"/login"')
  })
})
