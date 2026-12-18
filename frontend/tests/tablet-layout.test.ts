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
 * style rule have no DOM in this suite. These tests read the source and check
 * that the text of each rule is there, so that it is not dropped. They do not
 * show that a screen is right. The check of a stored theme is a real test:
 * `tests/tweaks.test.ts`.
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
    // No second rule for the label of a button, in any form.
    expect(css.match(/^\.tsBtn\s*>\s*span[^{]*\{/gm)).toEqual(['.tsBtn > span:not(.tsBtn-spinner):has(> :nth-child(2)) {'])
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

  it('what the browser has stored goes through the check of `lib/tweaks.ts` (tested in tweaks.test.ts)', () => {
    const tweaks = read('components/shared/Tweaks.tsx')
    expect(tweaks).toMatch(/parseTweaks\(localStorage\.getItem\(TWEAKS_KEY\)\)/)
    // Nothing else in the component reads the stored value.
    expect(tweaks.match(/localStorage\.getItem\(/g)).toHaveLength(1)
    expect(tweaks).not.toMatch(/JSON\.parse\(/)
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

  it('the page of a failed upload has the same header', () => {
    const page = read('components/(recruiter)/FailedUploadView.tsx')
    for (const name of ['tsCD-header', 'tsCD-who', 'tsCD-actions']) {
      expect(page, name).toContain(`className="${name}"`)
    }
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
    const order = [1420, 1380, 1320, 1100, 1150, 900, 760].map((px) => css.indexOf(`@media (max-width: ${px}px) {`))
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
    expect(sidebar).toMatch(/aria-expanded=\{!collapsed\}/)
  })
})

describe('SYN-155 — a tablet held upright (768 px)', () => {
  it('the app and the style sheet both have 900 px for a narrow screen', () => {
    expect(NARROW_SCREEN).toBe('(max-width: 900px)')
    expect(media(900)).not.toBe('')
  })

  it('the sidebar starts collapsed on a narrow screen, and the button still opens it', () => {
    const layout = read('app/(recruiter)/layout.tsx')
    expect(layout).toMatch(/useMediaQuery\(NARROW_SCREEN\)/)
    expect(layout).toMatch(/const collapsed = chosen \?\? narrow/)
    expect(existsSync(join(ROOT, 'hooks/useMediaQuery.ts'))).toBe(true)
  })

  it('what the user chose is dropped when the screen goes from narrow to wide or back', () => {
    expect(read('app/(recruiter)/layout.tsx')).toMatch(/React\.useEffect\(\(\) => setChosen\(null\), \[narrow\]\)/)
  })

  it('the server draws the page for a wide screen: it does not know the width', () => {
    // The last argument of useSyncExternalStore is what the server and the first render in the browser use.
    expect(read('hooks/useMediaQuery.ts')).toMatch(/\(\) => false,\s*\)/)
  })

  it('the top bar shows the avatar without the name and the role, and a screen reader still reads them', () => {
    const meta = inMedia(900, '.tsTopBar-userMeta')
    expect(meta).toMatch(/clip-path:\s*inset\(50%\)/)
    // `display: none` would leave the button with the two letters of the avatar as its only name.
    expect(meta).not.toMatch(/display:\s*none/)
    // At no width: a rule for a phone must not remove them either.
    expect(css).not.toMatch(/\.tsTopBar-userMeta\s*\{[^}]*display:\s*none/)
  })

  it('the candidate page puts the resume above the analysis', () => {
    expect(inMedia(900, '.tsCD-body')).toMatch(/grid-template-columns:\s*1fr;/)
    expect(inMedia(900, '.tsCD-body')).toMatch(/overflow-y:\s*auto/)
    // The analysis must not keep a scroll of its own inside the page's scroll.
    expect(inMedia(900, '.tsCD-analysis')).toMatch(/overflow:\s*visible/)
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

  // Found by the audit of the claims: at 768 px the sort control read "Sort: Overall sc".
  it('the bar above the candidates wraps, and its sort control keeps its width', () => {
    expect(rule('.tsCands-toolbar')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule('.tsCands-toolbar > .tsField')).toMatch(/flex-shrink:\s*0/)
  })
})

describe('SYN-156 — the interview room on a tablet', () => {
  it('the header puts its buttons on a second row when they do not fit', () => {
    expect(rule('.tsConduct-head')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule('.tsConduct-actions')).toMatch(/flex-wrap:\s*wrap/)
    const room = read('components/(interviewer)/InterviewConduct.tsx')
    expect(room).toMatch(/className="tsConduct-actions"/)
    // The name and the job give way first: they shrink, and the buttons keep their size.
    expect(rule('.tsConduct-who')).toMatch(/min-width:\s*0/)
    expect(room).toMatch(/className="tsConduct-who"/)
  })

  it('the four tabs share the width of their pane on a narrow screen', () => {
    expect(inMedia(900, '.tsConduct-tabs .tsTab')).toMatch(/flex:\s*1 1 0/)
    // Without it a tab is as wide as its label and the last one leaves the pane.
    expect(inMedia(900, '.tsConduct-tabs .tsTab')).toMatch(/min-width:\s*0/)
  })

  it('the icon of a tab keeps its size when the label has little room', () => {
    expect(rule('.tsTab > svg')).toMatch(/flex-shrink:\s*0/)
  })
})

describe('SYN-158 — the list view of a job\'s candidates', () => {
  it('the column of the list can get narrower than a row would like', () => {
    // `1fr` alone is `minmax(auto, 1fr)`: the column grew to the 651 px that a row asked for.
    expect(rule('.tsCands-main')).toMatch(/grid-template-columns:\s*240px minmax\(0, 1fr\)/)
  })

  it('in a row the name gets its room first, and gives way with "…" only when the list is very narrow', () => {
    // A grid: the track of the name takes what the name asks for (80 px at least) before the
    // track of the skills gets anything. Two flex items would share a shortage, and the name
    // lost a tenth of a pixel and got its "…" beside a skill that was drawn.
    const row = rule('.tsCandRowFull')
    expect(row).toMatch(/display:\s*grid/)
    expect(row).toMatch(/grid-template-columns:\s*auto minmax\(80px, max-content\) minmax\(0, 1fr\) auto auto;/)
    expect(rule('.tsCandRowFull-who > div')).toMatch(/text-overflow:\s*ellipsis/)
    // The whole name is still there for a pointer.
    expect(read('components/(recruiter)/Candidates.tsx')).toMatch(/title=\{c\.name\}>\{c\.name\}/)
  })

  it('the skills of a row that do not fit are left out whole, not cut', () => {
    const skills = rule('.tsCandRowFull-skills')
    // The skills wrap, and the box is one line high: a skill on a second line is not drawn.
    expect(skills).toMatch(/flex-wrap:\s*wrap/)
    expect(skills).toMatch(/overflow:\s*hidden/)
    expect(skills).toMatch(/height:\s*23px/)
    expect(skills).toMatch(/min-width:\s*0/)
    // An empty first item keeps the first line, so a first skill that is too wide goes to the second.
    expect(rule('.tsCandRowFull-skills::before')).toMatch(/content:\s*""/)
    // A skill is not squeezed, and its height is fixed here, so that the one line is 23 px in any font.
    const chip = rule('.tsCandRowFull-skills .tsChip')
    expect(chip).toMatch(/flex-shrink:\s*0/)
    expect(chip).toMatch(/line-height:\s*15px/)
  })

  it('the score bar of a row is drawn only when the list is 700 px wide or more: the pill beside it has the score', () => {
    expect(rule('.tsCands-listView')).toMatch(/container-type:\s*inline-size/)
    // The row without the bar is the rule that every browser reads. A browser that does not know a
    // container query (Safari 15, on an older iPad) then draws no bar. With the bar as the first
    // rule, its row needed about 490 px and was wider than the list at 1024 and 768 px.
    expect(rule('.tsCandRowFull-bar')).toMatch(/display:\s*none/)
    const i = css.indexOf('@container (min-width: 700px) {')
    expect(i, 'the rule for a wide list').toBeGreaterThan(-1)
    const wide = css.slice(i, css.indexOf('\n}', i))
    expect(wide).toMatch(/\.tsCandRowFull-bar\s*\{\s*display:\s*block/)
    // With the bar the row has six parts; without it five: a sixth, empty track would leave a gap at the end.
    expect(wide).toMatch(/\.tsCandRowFull\s*\{\s*grid-template-columns:\s*auto minmax\(80px, max-content\) minmax\(0, 1fr\) auto auto auto;/)
    expect(css, 'no rule that takes the bar away for a narrow list').not.toContain('@container (max-width')
    // The order is the point: the rule with no bar comes first, and nothing but the wide list shows the bar.
    expect(css.indexOf('\n.tsCandRowFull-bar {'), 'no bar is the first rule').toBeGreaterThan(-1)
    expect(css.indexOf('\n.tsCandRowFull-bar {')).toBeLessThan(i)
    expect(css.match(/\.tsCandRowFull-bar\s*\{[^}]*display:\s*block/g), 'one rule shows the bar').toHaveLength(1)
  })

  it('the row uses the three class names', () => {
    const page = read('components/(recruiter)/Candidates.tsx')
    for (const name of ['tsCandRowFull-who', 'tsCandRowFull-skills', 'tsCandRowFull-bar']) {
      expect(page, name).toContain(`className="${name}"`)
    }
  })
})
