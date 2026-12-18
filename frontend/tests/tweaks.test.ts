import { describe, it, expect } from 'vitest'
import { DEFAULT_TWEAKS, parseTweaks } from '@/lib/tweaks'

/**
 * SYN-151 — the theme and the density that the browser has stored. The value
 * goes into an attribute of the page that the style sheet reads, and anything
 * can be in localStorage: only an option that exists is applied.
 */
describe('parseTweaks — happy path and variants', () => {
  it('gives the two settings that were stored', () => {
    expect(parseTweaks('{"theme":"light","density":"compact"}')).toEqual({ theme: 'light', density: 'compact' })
    expect(parseTweaks('{"theme":"dark","density":"comfortable"}')).toEqual({ theme: 'dark', density: 'comfortable' })
  })

  it('keeps the setting that is right when the other one is not', () => {
    expect(parseTweaks('{"theme":"light","density":"huge"}')).toEqual({ theme: 'light', density: DEFAULT_TWEAKS.density })
    expect(parseTweaks('{"density":"compact"}')).toEqual({ theme: DEFAULT_TWEAKS.theme, density: 'compact' })
  })
})

describe('parseTweaks — nothing stored, and a stored text that is not the settings', () => {
  it('nothing stored is the defaults: dark and comfortable', () => {
    expect(DEFAULT_TWEAKS).toEqual({ theme: 'dark', density: 'comfortable' })
    for (const raw of [null, '', '{}']) expect(parseTweaks(raw), JSON.stringify(raw)).toEqual(DEFAULT_TWEAKS)
  })

  it('a text that is not JSON, or not an object, is the defaults and does not throw', () => {
    for (const raw of ['{', 'light', 'null', '7', '"light"', '[]', '["light","compact"]']) {
      expect(parseTweaks(raw), raw).toEqual(DEFAULT_TWEAKS)
    }
  })

  it('a value that is not one of the options is not applied', () => {
    const hostile = [
      '{"theme":"blue","density":"tiny"}',
      '{"theme":"Light","density":"COMPACT"}',
      '{"theme":" light","density":"compact "}',
      '{"theme":["light"],"density":{"0":"compact"}}',
      '{"theme":1,"density":true}',
      '{"theme":"light\\"] body{display:none} [x=\\"","density":"x"}',
    ]
    for (const raw of hostile) expect(parseTweaks(raw), raw).toEqual(DEFAULT_TWEAKS)
  })
})
