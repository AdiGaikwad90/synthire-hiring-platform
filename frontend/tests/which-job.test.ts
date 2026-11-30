import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-035 — the same person can be a candidate for two jobs. Kanban cards and
 * interview rows named the person and not the job, so two cards read
 * "Marcus Lee" and nothing told them apart.
 *
 * The screens are components (Tier D), so this reads their source: every place
 * that names the candidate of a card or of an interview row names the job too.
 * It cannot tell whether the title on the screen is the right one — the API
 * test (`interview-job-title.test.ts`) and the live check do that.
 */
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const count = (source: string, needle: string) => source.split(needle).length - 1

describe('which job — interview rows', () => {
  it('every kind of interview row on the interviews page names the job', () => {
    const source = read('components/(interviewer)/InterviewerHome.tsx')
    // One name per row kind: today, upcoming, awaiting feedback, completed.
    const rows = count(source, "{iv.candidate_name ?? 'Unknown'}")
    expect(rows).toBe(4)
    expect(count(source, 'iv.job_title')).toBe(rows)
  })

  it("the dashboard's interviews of today name the job", () => {
    expect(read('components/(recruiter)/Dashboard.tsx')).toContain('iv.job_title')
  })
})

describe('which job — kanban cards', () => {
  it('a card names the job of its candidate', () => {
    expect(read('components/(recruiter)/PipelineKanban.tsx')).toContain('jobTitles.get(c.job_id)')
  })
})
