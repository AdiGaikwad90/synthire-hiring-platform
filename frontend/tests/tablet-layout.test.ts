import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, sourceFiles } from './source-files'
import { NARROW_SCREEN } from '../lib/screen'

/**
 * SYN-150 to SYN-156 — layout faults found by measuring every screen in the
 * browser at 1440, 1366, 1280, 1024 and 768 px: a text against a pill, a
 * floating button on a page's own button, a score on an email, example cards
 * on a headline, buttons outside the screen.
 *
 * The proof is that measurement (TESTING.md §10): a `.tsx` component and a
 * style rule have no DOM in this suite. These tests read the source and pin
 * each rule, so that it is not dropped. They do not show that a screen is right.
 */
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')
const css = read('app/globals.css')

/** The declarations of the first rule with exactly this selector, outside any `@media` block. */
const rule = (selector: string, from = css) => {
  const i = from.indexOf(`\n${selector} {`)
  return i < 0 ? '' : from.slice(i, from.indexOf('}', i))
}
/** The text of the `@media (max-width: Npx)` block. */
const media = (px: number) => {
  const start = css.indexOf(`@media (max-width: ${px}px) {`)
  return start < 0 ? '' : css.slice(start, css.indexOf('\n}\n', start))
}
const inMedia = (px: number, selector: string) => {
  const block = media(px)
  const i = block.indexOf(`${selector} {`)
  return i < 0 ? '' : block.slice(i, block.indexOf('}', i))
}

describe('SYN-150 — a button with two things in its label', () => {
  it('lays the parts of the label out with the gap of the button', () => {
    const label = rule('.tsBtn > span:not(.tsBtn-spinner):has(> :nth-child(2))')
    expect(label, 'the rule for a label of two elements').not.toBe('')
    expect(label).toMatch(/display:\s*inline-flex/)
    expect(label).toMatch(/gap:\s*inherit/)
  })

  it('a label of a text and one icon keeps its size', () => {
    // The rule for every label made "Continue", "Create job" and "Start free" 5 to 7 px wider (measured).
    expect(rule('.tsBtn > span:not(.tsBtn-spinner)')).toBe('')
  })
})

describe('SYN-151 — theme and density are in the account menu, not in a floating button', () => {
  it('no page has a button that floats over it', () => {
    for (const file of [...sourceFiles('app'), ...sourceFiles('components')]) {
      const source = read(file)
      expect(source.includes('tsTweaksFab'), `${file} must not have the floating button`).toBe(false)
      expect(/<TweaksPanel\b/.test(source), `${file} must not render the floating panel`).toBe(false)
    }
  })

  it('every page still applies the theme and the density that the browser has stored', () => {
    expect(read('app/layout.tsx')).toMatch(/<ApplyTweaks\s*\/>/)
  })

  it('the account menu has the two settings', () => {
    const nav = read('components/shared/Navigation.tsx')
    expect(nav).toMatch(/<TweaksMenu\s*\/>/)
    const tweaks = read('components/shared/Tweaks.tsx')
    expect(tweaks).toMatch(/label="Theme"/)
    expect(tweaks).toMatch(/label="Density"/)
    // Each option says whether it is the one in use: colour alone does not.
    expect(tweaks).toMatch(/aria-pressed=\{value === o\.value\}/)
  })

  it('a stored value that is not one of the options is not applied', () => {
    const tweaks = read('components/shared/Tweaks.tsx')
    expect(tweaks).toMatch(/THEMES\.includes\(/)
    expect(tweaks).toMatch(/DENSITIES\.includes\(/)
  })
})

describe('SYN-152 — the candidate page at 1024 px', () => {
  it('the header puts the score and the buttons on a second row when they do not fit', () => {
    expect(rule('.tsCD-header')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule('.tsCD-who')).toMatch(/flex:\s*1 1 320px/)
    expect(rule('.tsCD-actions')).toMatch(/margin-left:\s*auto/)
    const page = read('components/(recruiter)/CandidateDetail.tsx')
    expect(page).toMatch(/className="tsCD-who"/)
    expect(page).toMatch(/className="tsCD-actions"/)
  })

  it('a long file name is shortened, and the zoom and download controls keep their size', () => {
    expect(rule('.tsCD-fileName')).toMatch(/text-overflow:\s*ellipsis/)
    expect(rule('.tsZoom')).toMatch(/flex-shrink:\s*0/)
    const page = read('components/(recruiter)/CandidateDetail.tsx')
    // The whole name is still there for a pointer and for a screen reader.
    expect(page).toMatch(/className="tsCD-fileName" title=\{resumeFilename\}/)
  })

  it('a long label of the score breakdown stays off its points, and the points stay on one line', () => {
    expect(rule('.tsScoreBar-head')).toMatch(/gap:\s*10px/)
    expect(rule('.tsScoreBar-val')).toMatch(/white-space:\s*nowrap/)
  })
})

describe('SYN-153 — the landing page between a phone and a wide screen', () => {
  it('makes the example cards smaller in steps, so they stay off the text beside them', () => {
    for (const px of [1420, 1380, 1320]) {
      expect(inMedia(px, '.tsHeroVis'), `the step at ${px}px`).toMatch(/zoom:\s*0\.\d+/)
    }
  })

  it('puts the cards under the text at 1100 px and less', () => {
    expect(inMedia(1100, '.tsLanding-hero')).toMatch(/grid-template-columns:\s*1fr;/)
    expect(inMedia(1100, '.tsHeroVis')).toMatch(/zoom:\s*1;/)
  })

  it('keeps the rules for a phone after the rules for wider screens, so that the phone rules win', () => {
    const order = [1420, 1380, 1320, 1100, 900, 760].map((px) => css.indexOf(`@media (max-width: ${px}px) {`))
    expect(order.every((i) => i >= 0), 'each block is there').toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })
})

describe('SYN-154 — the collapsed sidebar', () => {
  it('puts the button under the logo: the two do not fit side by side in 64 px', () => {
    expect(rule('.tsSidebar-collapsed .tsSidebar-top')).toMatch(/flex-direction:\s*column/)
  })

  it('the button says what it will do', () => {
    const sidebar = read('components/shared/Sidebar.tsx')
    expect(sidebar).toMatch(/aria-label=\{collapsed \? "Expand sidebar" : "Collapse sidebar"\}/)
  })
})

describe('SYN-155 — a tablet held upright (768 px)', () => {
  it('the app and the style sheet use one width for a narrow screen', () => {
    expect(NARROW_SCREEN).toBe('(max-width: 900px)')
    expect(media(900)).not.toBe('')
  })

  it('the sidebar starts collapsed on a narrow screen, and the button still opens it', () => {
    const layout = read('app/(recruiter)/layout.tsx')
    expect(layout).toMatch(/useMediaQuery\(NARROW_SCREEN\)/)
    expect(layout).toMatch(/const collapsed = chosen \?\? narrow/)
    expect(existsSync(join(ROOT, 'hooks/useMediaQuery.ts'))).toBe(true)
  })

  it('the top bar shows the avatar without the name and the role, and a screen reader still reads them', () => {
    const meta = inMedia(900, '.tsTopBar-userMeta')
    expect(meta).toMatch(/clip-path:\s*inset\(50%\)/)
    // `display: none` would leave the button with the two letters of the avatar as its only name.
    expect(meta).not.toMatch(/display:\s*none/)
  })

  it('the candidate page puts the resume above the analysis', () => {
    expect(inMedia(900, '.tsCD-body')).toMatch(/grid-template-columns:\s*1fr;/)
    expect(inMedia(900, '.tsCD-body')).toMatch(/overflow-y:\s*auto/)
  })

  // The two were found after the first fixes, by a search for a page that scrolls sideways.
  it('the dashboard puts its two columns one above the other before the right one is cut', () => {
    expect(inMedia(1150, '.tsDashGrid')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
  })

  it('the candidates of a job get the full width before their cards are cut: the summary of the job goes above', () => {
    expect(inMedia(1150, '.tsCands-layout')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/)
    // Above the list the summary must not stay fixed while the list scrolls under it.
    expect(inMedia(1150, '.tsJobDetail')).toMatch(/position:\s*static/)
  })
})

describe('SYN-156 — the interview room on a tablet', () => {
  it('the header puts its buttons on a second row when they do not fit', () => {
    expect(rule('.tsConduct-head')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule('.tsConduct-actions')).toMatch(/flex-wrap:\s*wrap/)
    expect(read('components/(interviewer)/InterviewConduct.tsx')).toMatch(/className="tsConduct-actions"/)
  })

  it('the four tabs share the width of their pane on a narrow screen', () => {
    expect(inMedia(900, '.tsConduct-tabs .tsTab')).toMatch(/flex:\s*1 1 0/)
  })

  it('the icon of a tab keeps its size when the label has little room', () => {
    expect(rule('.tsTab > svg')).toMatch(/flex-shrink:\s*0/)
  })
})
