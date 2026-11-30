import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-031 — the app had no icon, so every page load asked for /favicon.ico and
 * got a 404 (an error in the console of every page). Next serves `app/icon.svg`
 * and links it from every page.
 */
describe('the app has an icon (SYN-031)', () => {
  it('app/icon.svg exists and is an SVG image', () => {
    const path = join(ROOT, 'app/icon.svg')
    expect(existsSync(path)).toBe(true)
    const svg = readFileSync(path, 'utf8')
    expect(svg.trimStart().startsWith('<svg')).toBe(true)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    // An icon is fetched by the browser on its own: no script, nothing loaded from elsewhere.
    expect(svg).not.toMatch(/<script|href=|url\(\s*['"]?https?:/i)
  })
})
