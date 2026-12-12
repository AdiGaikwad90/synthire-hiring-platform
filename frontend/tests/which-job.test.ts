import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-035 — the same person can be a candidate for two jobs. Kanban cards and
 * interview rows named the person and not the job, so two cards read
 * "Marcus Lee" and nothing told them apart.
 *
 * The screens are components (Tier D), so this reads their source for the
 * expression each card and row renders. It is a tripwire, not a proof: it
 * knows these rows only, and it cannot tell whether the title on the screen is
 * the right one — the API test (`job-title.test.ts`) and the live check do that.
 */
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

describe('which job — interview rows', () => {
  it('every kind of interview row on the interviews page renders the job', () => {
    const source = read('components/(interviewer)/InterviewerHome.tsx')
    // One name per row kind: today, upcoming, awaiting feedback, past.
    const rows = count(source, "{iv.candidate_name ?? 'Unknown'}")
    expect(rows).toBe(4)
    // The rendered expression, not a mention: each row's second line starts with the job.
    expect(count(source, '{joinPresent([iv.job_title,')).toBe(rows)
  })

  it("the dashboard's interviews of today render the job", () => {
    expect(read('components/(recruiter)/Dashboard.tsx')).toContain('{joinPresent([iv.job_title,')
  })
})

describe("the recruiter's interview list (SYN-055)", () => {
  it('/interviews renders the company-wide list, not the interviewer\'s own screen', () => {
    const page = read('app/(recruiter)/interviews/page.tsx')
    expect(page).toContain('<InterviewList />')
    expect(page).not.toContain('InterviewerHome')
  })

  it('a row renders the job, the interviewer from the interview, and the status', () => {
    const source = read('components/(recruiter)/InterviewList.tsx')
    expect(source).toContain('{joinPresent([iv.job_title,')
    expect(source).toContain('interviewerLabel(iv, user?.id)')
    expect(source).toContain('interviewStatusLabel(iv.status)')
    // Filtered by the API over the whole list, not over one page on hand.
    expect(source).toContain('useAllInterviews(')
    expect(source).toContain('localDaysRange(')
    // A first day after the last asks the API nothing: it would answer 422.
    expect(source).toContain('{ enabled: range !== null }')
  })
})

describe('which job — candidate cards and rows', () => {
  it('a kanban card renders the job of its candidate, from the row itself', () => {
    const source = read('components/(recruiter)/PipelineKanban.tsx')
    expect(source).toContain('const jobTitle = c.job_title?.trim()')
    expect(source).toContain('>{jobTitle}</span>')
    // Not looked up in the job list by the row's job id: a card must not wait for a second request, or lose its job when that fails.
    expect(source).not.toMatch(/\.get\(c\.job_id\)/)
  })

  it('a candidate in the search palette shows the job from its own row', () => {
    const source = read('components/shared/CommandPalette.tsx')
    expect(source).toContain('subtitle: joinPresent([c.job_title,')
    expect(source).not.toMatch(/\.get\(c\.job_id\)/)
  })

  it("the dashboard's top candidates render the job", () => {
    expect(read('components/(recruiter)/Dashboard.tsx')).toContain('{joinPresent([c.job_title,')
  })
})
