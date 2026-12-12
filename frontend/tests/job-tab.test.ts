import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'
import { jobTab, jobTabHref, JOB_TABS } from '@/lib/job-tab'

/**
 * SYN-089 — the job page read `?tab=` once and kept the tab in state: a tab
 * click did not change the address, so a reload went back to the old tab, a
 * link to `?tab=candidates` for the job on screen changed nothing, and an
 * unknown name showed the tab bar with nothing under it.
 */
describe('jobTab — the tab the address names', () => {
  it('happy path: each known tab is itself', () => {
    for (const t of JOB_TABS) expect(jobTab(t)).toBe(t)
  })
  it('empty: no tab in the address is the overview', () => {
    for (const v of [null, undefined, '']) expect(jobTab(v)).toBe('overview')
  })
  it('invalid: an unknown name, or a known one in another case, is the overview', () => {
    for (const v of ['anything-else', 'Candidates', 'settings ', 'toString', '__proto__']) expect(jobTab(v), v).toBe('overview')
  })
})

describe('jobTabHref — the address a tab click writes', () => {
  it('the overview is the bare job address; the other tabs name themselves', () => {
    expect(jobTabHref('j1', 'overview')).toBe('/jobs/j1')
    expect(jobTabHref('j1', 'candidates')).toBe('/jobs/j1?tab=candidates')
    expect(jobTabHref('j1', 'settings')).toBe('/jobs/j1?tab=settings')
  })
  it('the job id is encoded', () => {
    expect(jobTabHref('a/b?c', 'settings')).toBe('/jobs/a%2Fb%3Fc?tab=settings')
  })
})

describe('the job page keeps its tab in the address', () => {
  it('JobDetail reads the tab from the address and has no tab state of its own', () => {
    const source = readFileSync(join(ROOT, 'components/(recruiter)/Jobs.tsx'), 'utf8')
    expect(source).toContain("jobTab(searchParams.get('tab'))")
    expect(source).not.toMatch(/useS_jobs<"overview"/)
  })
})
