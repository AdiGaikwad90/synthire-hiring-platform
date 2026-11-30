import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-031 — the app had no icon, so every page load asked for /favicon.ico and
 * got a 404 (an error in the console of every page). The icon is a plain file,
 * `public/icon.svg`, linked from every page by the root layout's metadata.
 *
 * It is NOT `app/icon.svg`: Next turns that file into a route, `/icon.svg`, and
 * the Cloudflare Pages build (`next-on-pages`) refuses a route that does not run
 * on the edge runtime — "The following routes were not configured to run with
 * the Edge Runtime: /icon.svg". That stopped the production frontend deploy on
 * 2026-11-30; `next dev`, lint, typecheck and these tests had all passed.
 */
describe('the app has an icon (SYN-031)', () => {
  it('public/icon.svg exists and is an SVG image', () => {
    const path = join(ROOT, 'public/icon.svg')
    expect(existsSync(path)).toBe(true)
    const svg = readFileSync(path, 'utf8')
    expect(svg.trimStart().startsWith('<svg')).toBe(true)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    // An icon is fetched by the browser on its own: no script, nothing loaded from elsewhere.
    expect(svg).not.toMatch(/<script|href=|url\(\s*['"]?https?:/i)
  })

  it('every page links it', () => {
    expect(readFileSync(join(ROOT, 'app/layout.tsx'), 'utf8')).toMatch(/icons:\s*\{\s*icon:\s*["']\/icon\.svg["']\s*\}/)
  })

  it('no icon file is in app/, where Next makes a route of it that the Pages build refuses', () => {
    const routes = readdirSync(join(ROOT, 'app')).filter((name) => /^(icon|apple-icon|favicon)\d*\./.test(name))
    expect(routes).toEqual([])
  })
})
