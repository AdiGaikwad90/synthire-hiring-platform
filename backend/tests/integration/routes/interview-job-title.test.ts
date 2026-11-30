import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import {
  seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, insertInterview, signTestToken, authHeader,
} from '../../setup/factories'

/**
 * SYN-035 — an interview row named the candidate but not the job. The same
 * person applies to more than one job, so two rows read "Marcus Lee" and
 * nothing told them apart. An interviewer cannot list jobs to look the title
 * up, so the API now carries it: `job_title`.
 *
 * 401 is in auth-matrix.test.ts and the interviewer's own-interviews rule in
 * role-scoping.test.ts. Invalid input: N/A — these are reads with no new input.
 */
type Interview = { id: string; job_id: string; job_title: string | null; candidate_name: string | null }

let companyId: string
let recruiterId: string
let jobId: string
let candidateId: string
let token: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Platform Engineer' }))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId, 'Marcus Lee')
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
})

const one = async (id: string, t = token) => {
  const res = await SELF.fetch(`https://test.local/api/interviews/${id}`, { headers: authHeader(t) })
  return { status: res.status, interview: ((await res.json()) as { data: Interview }).data }
}
const all = async (t = token) => {
  const res = await SELF.fetch('https://test.local/api/interviews?limit=100', { headers: authHeader(t) })
  return ((await res.json()) as { data: { items: Interview[] } }).data.items
}

describe('job_title — happy path', () => {
  it('GET /api/interviews gives each interview the title of its job', async () => {
    const id = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })

    const rows = await all()

    expect(rows.map((r) => [r.id, r.job_title])).toEqual([[id, 'Platform Engineer']])
  })

  it('GET /api/interviews/:id gives it too', async () => {
    const id = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })

    const { status, interview } = await one(id)

    expect(status).toBe(200)
    expect(interview.job_title).toBe('Platform Engineer')
  })
})

describe('job_title — positive variants', () => {
  it('the same person on two jobs: each interview names its own job', async () => {
    const otherJob = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Data Engineer' }))).id
    const sameNameOtherJob = await insertCandidate(env.DB, companyId, otherJob, 'Marcus Lee')
    const a = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    const b = await insertInterview(env.DB, { companyId, jobId: otherJob, candidateId: sameNameOtherJob, interviewerId: recruiterId })

    const titles = new Map((await all()).map((r) => [r.id, r.job_title]))

    expect(titles.get(a)).toBe('Platform Engineer')
    expect(titles.get(b)).toBe('Data Engineer')
  })

  it('an interviewer gets the job title of an interview that is theirs', async () => {
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewerToken = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    const id = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId })

    expect((await all(interviewerToken)).map((r) => r.job_title)).toEqual(['Platform Engineer'])
    expect((await one(id, interviewerToken)).interview.job_title).toBe('Platform Engineer')
  })

  it('a title is given as it was typed — the page shows it as text', async () => {
    const title = 'Engineer <b>II</b> & "Lead"'
    await env.DB.prepare('UPDATE jobs SET title = ? WHERE id = ?').bind(title, jobId).run()
    const id = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })

    expect((await one(id)).interview.job_title).toBe(title)
  })
})

describe('job_title — tenant boundary', () => {
  // A row that points at a job of another company (hand-made: the API refuses to create one).
  // The title of that job must never leave its company.
  it("an interview that points at another company's job gets no title", async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const theirJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId, { title: 'Secret Project Lead' }))).id
    const id = await insertInterview(env.DB, { companyId, jobId: theirJob, candidateId, interviewerId: recruiterId })

    const { interview } = await one(id)
    expect(interview.job_title).toBeNull()
    expect((await all()).find((r) => r.id === id)?.job_title).toBeNull()
  })

  it("another company cannot read the interview, or its job's title", async () => {
    const id = await insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId: recruiterId })
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })

    const res = await SELF.fetch(`https://test.local/api/interviews/${id}`, { headers: authHeader(otherToken) })

    expect(res.status).toBe(404)
    expect(JSON.stringify(await res.json())).not.toContain('Platform Engineer')
    expect(await all(otherToken)).toEqual([])
  })
})

describe('job_title — empty', () => {
  it('a company with no interviews gets an empty list', async () => {
    expect(await all()).toEqual([])
  })
})
