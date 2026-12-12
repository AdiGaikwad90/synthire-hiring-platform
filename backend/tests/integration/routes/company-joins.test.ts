import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import { hashToken } from '../../../src/middleware/auth'
import {
  seedCompanyAndRecruiter, makeJobData, insertCandidate, insertInterview, insertInvitation, signTestToken, authHeader, insertAuditEntry,
} from '../../setup/factories'

/**
 * SYN-092 — a join takes a value from a row of the same company only.
 *
 * Five queries joined a second table by id alone: the activity feed's job
 * title, an interview's candidate name, a job's candidate count, and a pending
 * invitation's inviter (in Settings, and on the public page an invitation link
 * opens). The API never writes a row that points into another
 * company, so nothing leaked; a hand-made or legacy row would have shown
 * another company's title or name, or counted its candidate. Each test builds
 * such a row with one UPDATE (the factories refuse to) and checks that
 * company A's answer carries nothing of company B — and that a normal row of
 * A still carries its value.
 *
 * Auth (401) is in auth-matrix.test.ts, the role rules in role-scoping.test.ts.
 * Invalid input: N/A — these are reads with no new input.
 */

let a: { companyId: string; recruiterId: string; token: string; jobId: string }
let b: { companyId: string; recruiterId: string; jobId: string; candidateId: string }

beforeEach(async () => {
  const sa = await seedCompanyAndRecruiter(env.DB)
  const sb = await seedCompanyAndRecruiter(env.DB)
  a = {
    ...sa,
    token: await signTestToken(env.JWT_SECRET, { sub: sa.recruiterId, company_id: sa.companyId, role: 'recruiter' }),
    jobId: (await createJob(env.DB, makeJobData(sa.companyId, sa.recruiterId, { title: 'A Engineer' }))).id,
  }
  const bJob = (await createJob(env.DB, makeJobData(sb.companyId, sb.recruiterId, { title: 'B Secret Role' }))).id
  b = { ...sb, jobId: bJob, candidateId: await insertCandidate(env.DB, sb.companyId, bJob, 'B Secret Person') }
  // The factory names every recruiter "Test Recruiter"; B's own name tells the two apart.
  await env.DB.prepare("UPDATE users SET name = 'B Secret Recruiter' WHERE id = ?").bind(sb.recruiterId).run()
})

const get = async <T>(path: string): Promise<T> => {
  const res = await SELF.fetch(`https://test.local${path}`, { headers: authHeader(a.token) })
  expect(res.status, path).toBe(200)
  return ((await res.json()) as { data: T }).data
}

describe('GET /api/analytics/activity — the job title', () => {
  it("a candidate whose job is another company's is listed without a title", async () => {
    const own = await insertCandidate(env.DB, a.companyId, a.jobId, 'A Person')
    const odd = await insertCandidate(env.DB, a.companyId, a.jobId, 'A Odd Person')
    await env.DB.prepare('UPDATE candidates SET job_id = ? WHERE id = ?').bind(b.jobId, odd).run()
    // The feed reads the audit log (SYN-056): one row per candidate, with its job.
    await insertAuditEntry(env.DB, { companyId: a.companyId, candidateId: own, jobId: a.jobId, action: 'candidate_added' })
    await insertAuditEntry(env.DB, { companyId: a.companyId, candidateId: odd, jobId: b.jobId, action: 'candidate_added' })

    const rows = await get<{ candidateId: string; jobTitle: string | null }[]>('/api/analytics/activity')

    expect(Object.fromEntries(rows.map((r) => [r.candidateId, r.jobTitle]))).toEqual({ [own]: 'A Engineer', [odd]: null })
  })
})

describe('GET /api/interviews and /:id — the candidate name', () => {
  it("an interview that points at another company's candidate has no name", async () => {
    const ownCandidate = await insertCandidate(env.DB, a.companyId, a.jobId, 'A Person')
    const own = await insertInterview(env.DB, { companyId: a.companyId, jobId: a.jobId, candidateId: ownCandidate, interviewerId: a.recruiterId })
    const odd = await insertInterview(env.DB, { companyId: a.companyId, jobId: a.jobId, candidateId: ownCandidate, interviewerId: a.recruiterId })
    await env.DB.prepare('UPDATE interviews SET candidate_id = ? WHERE id = ?').bind(b.candidateId, odd).run()

    const list = await get<{ items: { id: string; candidate_name: string | null }[] }>('/api/interviews?limit=100')
    const one = await get<{ candidate_name: string | null }>(`/api/interviews/${odd}`)

    expect(Object.fromEntries(list.items.map((r) => [r.id, r.candidate_name]))).toEqual({ [own]: 'A Person', [odd]: null })
    expect(one.candidate_name).toBeNull()
  })
})

describe('GET /api/jobs — candidate_count', () => {
  it("another company's candidate pointing at the job is not counted", async () => {
    await insertCandidate(env.DB, a.companyId, a.jobId, 'A Person')
    await env.DB.prepare('UPDATE candidates SET job_id = ? WHERE id = ?').bind(a.jobId, b.candidateId).run()

    const jobs = await get<{ items: { id: string; candidate_count: number }[] }>('/api/jobs?limit=100')

    expect(jobs.items.map((j) => [j.id, j.candidate_count])).toEqual([[a.jobId, 1]])
  })
})

describe('GET /api/team — the inviter of a pending invitation', () => {
  it("an invitation whose inviter is another company's user has no inviter name", async () => {
    const own = await insertInvitation(env.DB, a.companyId, a.recruiterId)
    const odd = await insertInvitation(env.DB, a.companyId, a.recruiterId)
    await env.DB.prepare('UPDATE invitations SET invited_by = ? WHERE id = ?').bind(b.recruiterId, odd).run()
    const aName = (await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(a.recruiterId).first<{ name: string }>())!.name

    const team = await get<{ invitations: { id: string; invited_by_name: string | null }[] }>('/api/team')

    expect(Object.fromEntries(team.invitations.map((i) => [i.id, i.invited_by_name]))).toEqual({ [own]: aName, [odd]: null })
  })
})

describe('GET /api/auth/invitations/:token — the inviter on the page an invitation link opens', () => {
  it("an invitation whose inviter is another company's user names no inviter", async () => {
    const own = await insertInvitation(env.DB, a.companyId, a.recruiterId)
    const odd = await insertInvitation(env.DB, a.companyId, b.recruiterId)
    for (const [id, token] of [[own, 'tok-own'], [odd, 'tok-odd']]) {
      await env.DB.prepare('UPDATE invitations SET token_hash = ? WHERE id = ?').bind(await hashToken(token), id).run()
    }
    const inviter = async (token: string) => {
      const res = await SELF.fetch(`https://test.local/api/auth/invitations/${token}`)
      expect(res.status, token).toBe(200)
      return ((await res.json()) as { data: { invited_by: string | null } }).data.invited_by
    }

    expect(await inviter('tok-own')).toBe('Test Recruiter')
    expect(await inviter('tok-odd')).toBeNull()
  })
})
