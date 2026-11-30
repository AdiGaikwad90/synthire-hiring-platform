import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import {
  seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, insertInterview, signTestToken, authHeader,
} from '../../setup/factories'

/**
 * SYN-082 — the interview page's header said "Interviewer: <name>" with the
 * name of whoever was looking, because an interview carried only the
 * interviewer's id. A recruiter opening an interview saw their own name on it.
 * The API now says who the interview is assigned to: `interviewer_name`.
 *
 * 401 is in auth-matrix.test.ts; role-scoping.test.ts holds the interviewer's
 * own-interviews rule for the list. The single interview now carries a
 * colleague's name, so the refusal of an interviewer it is not assigned to is
 * tested here. Invalid input: N/A — these are reads with no new input.
 */
type Interview = { id: string; interviewer_id: string | null; interviewer_email: string | null; interviewer_name: string | null }

let companyId: string
let recruiterId: string
let jobId: string
let candidateId: string
let token: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  jobId = (await createJob(env.DB, makeJobData(s.companyId, s.recruiterId))).id
  candidateId = await insertCandidate(env.DB, s.companyId, jobId, 'Dana Cho')
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
})

const nameOf = async (userId: string) =>
  (await env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(userId).first<{ name: string }>())!.name
const interviewFor = (interviewerId: string) => insertInterview(env.DB, { companyId, jobId, candidateId, interviewerId })
const one = async (id: string, t = token) => {
  const res = await SELF.fetch(`https://test.local/api/interviews/${id}`, { headers: authHeader(t) })
  return { status: res.status, interview: ((await res.json()) as { data: Interview }).data }
}
const all = async (t = token) => {
  const res = await SELF.fetch('https://test.local/api/interviews?limit=100', { headers: authHeader(t) })
  return ((await res.json()) as { data: { items: Interview[] } }).data.items
}

describe('interviewer_name — happy path', () => {
  it('GET /api/interviews/:id names the team member the interview is assigned to, not the caller', async () => {
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind('Priya Raman', interviewerId).run()
    const id = await interviewFor(interviewerId)

    // Asked by the recruiter: the name is still the interviewer's.
    const { status, interview } = await one(id)
    expect(status).toBe(200)
    expect(interview.interviewer_id).toBe(interviewerId)
    expect(interview.interviewer_name).toBe('Priya Raman')
    expect(interview.interviewer_name).not.toBe(await nameOf(recruiterId))
  })

  it('GET /api/interviews carries the same name on each row', async () => {
    const a = await seedUser(env.DB, companyId, 'interviewer')
    const b = await seedUser(env.DB, companyId, 'interviewer')
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind('Priya Raman', a).run()
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind('Marcus Lee', b).run()
    const first = await interviewFor(a)
    const second = await interviewFor(b)

    const rows = await all()
    expect(rows.find((r) => r.id === first)?.interviewer_name).toBe('Priya Raman')
    expect(rows.find((r) => r.id === second)?.interviewer_name).toBe('Marcus Lee')
  })
})

describe('interviewer_name — positive variants', () => {
  it('the assigned interviewer reads their own name on their interview', async () => {
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const id = await interviewFor(interviewerId)
    const asInterviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })

    expect((await one(id, asInterviewer)).interview.interviewer_name).toBe(await nameOf(interviewerId))
  })

  it('someone invited to run it, with no account yet, has an address and no name', async () => {
    const id = await interviewFor(recruiterId)
    await env.DB.prepare('UPDATE interviews SET interviewer_id = NULL, interviewer_email = ? WHERE id = ?').bind('panel@example.com', id).run()

    const { interview } = await one(id)
    expect(interview).toMatchObject({ interviewer_id: null, interviewer_email: 'panel@example.com', interviewer_name: null })
  })
})

describe('interviewer_name — empty', () => {
  it('an interview nobody is assigned to has no name and no address', async () => {
    const id = await interviewFor(recruiterId)
    await env.DB.prepare('UPDATE interviews SET interviewer_id = NULL, interviewer_email = NULL WHERE id = ?').bind(id).run()

    const { interview } = await one(id)
    expect(interview).toMatchObject({ interviewer_id: null, interviewer_email: null, interviewer_name: null })
    expect((await all()).find((r) => r.id === id)?.interviewer_name).toBeNull()
  })
})

describe('interviewer_name — tenant isolation (hostile)', () => {
  // An old row can point at a user of another company: the id was not checked
  // against the company before SYN-071. Their name must not cross over.
  it('never gives the name of a user of another company', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind('Someone Else Entirely', other.recruiterId).run()
    const id = await interviewFor(other.recruiterId)

    const { interview } = await one(id)
    expect(interview.interviewer_name).toBeNull()
    expect(JSON.stringify(await all())).not.toContain('Someone Else Entirely')
  })

  it('an interviewer of the same company who is not assigned gets 403 and no name', async () => {
    const assigned = await seedUser(env.DB, companyId, 'interviewer')
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind('Priya Raman', assigned).run()
    const id = await interviewFor(assigned)
    const colleague = await seedUser(env.DB, companyId, 'interviewer')
    const asColleague = await signTestToken(env.JWT_SECRET, { sub: colleague, company_id: companyId, role: 'interviewer' })

    const res = await SELF.fetch(`https://test.local/api/interviews/${id}`, { headers: authHeader(asColleague) })
    expect(res.status).toBe(403)
    expect(await res.text()).not.toContain('Priya Raman')
    // Their own list does not carry it either.
    expect(JSON.stringify(await all(asColleague))).not.toContain('Priya Raman')
  })

  it('PATCH answers with the same named interview (recruiter only)', async () => {
    const assigned = await seedUser(env.DB, companyId, 'interviewer')
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind('Priya Raman', assigned).run()
    const id = await interviewFor(assigned)

    const res = await SELF.fetch(`https://test.local/api/interviews/${id}`, {
      method: 'PATCH', headers: { ...authHeader(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ meeting_notes: 'Bring the case study.' }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: Interview }).data.interviewer_name).toBe('Priya Raman')
  })

  it('another company cannot read the interview at all', async () => {
    const id = await interviewFor(recruiterId)
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })

    expect((await one(id, otherToken)).status).toBe(404)
  })
})
