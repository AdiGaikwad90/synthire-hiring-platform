import { describe, it, expect, beforeEach } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, insertInterview, insertQueuedEmail, signTestToken, authHeader } from '../../setup/factories'
import { stubVectorize } from '../../setup/ai-stub'

let token: string
let companyId: string
let candidateId: string
let key: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  const jobId = (await createJob(env.DB, makeJobData(companyId, s.recruiterId))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId)
  key = `resumes/${companyId}/${jobId}/${candidateId}.pdf`
  await env.DB.prepare('UPDATE candidates SET resume_url = ? WHERE id = ?').bind(key, candidateId).run()
  await env.RESUME_BUCKET.put(key, new Uint8Array([1, 2, 3]))
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: companyId, role: 'recruiter' })
})

async function del(over: Partial<Env>) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local/api/candidates/${candidateId}`, { method: 'DELETE', headers: authHeader(token) }),
    { ...env, ...over } as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

describe('DELETE /api/candidates/:id', () => {
  it('deletes the row and enqueues a purge-candidate message with the stored file', async () => {
    const sent: unknown[] = []
    const res = await del({ RESUME_QUEUE: { send: async (m: unknown) => { sent.push(m) } } as never })
    expect(res.status).toBe(200)
    expect(await env.DB.prepare('SELECT id FROM candidates WHERE id = ?').bind(candidateId).first()).toBeNull()
    expect(sent).toEqual([{ type: 'purge-candidate', candidateId, companyId, resumeUrl: key }])
  })

  it('purges inline when the queue send fails', async () => {
    const v = stubVectorize()
    const res = await del({
      RESUME_QUEUE: { send: async () => { throw new Error('queue down') } } as never,
      VECTORIZE: v.index,
    })
    expect(res.status).toBe(200)
    expect(await env.RESUME_BUCKET.get(key)).toBeNull()
    expect(v.deleted).toEqual([[candidateId]])
  })

  it('404s another company\'s candidate and enqueues nothing', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    token = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId })
    const sent: unknown[] = []
    const res = await del({ RESUME_QUEUE: { send: async (m: unknown) => { sent.push(m) } } as never })
    expect(res.status).toBe(404)
    expect(sent).toEqual([])
  })
})

/**
 * SYN-017. Deleting a candidate removes its interviews (the schema cascades),
 * but the emails queued for those interviews stayed in the queue — a candidate
 * who had been deleted still got "your interview is tomorrow", and so did the
 * interviewer. Giving recruiters a Delete button makes that path real.
 */
describe('DELETE /api/candidates/:id — queued interview emails (SYN-017)', () => {
  const queue = { RESUME_QUEUE: { send: async () => {} } as never }
  const statusOf = async (id: string) =>
    (await env.DB.prepare('SELECT status FROM email_queue WHERE id = ?').bind(id).first<{ status: string }>())?.status ?? null
  const interviewFor = async (candidate: string) => {
    const row = await env.DB.prepare('SELECT job_id, company_id FROM candidates WHERE id = ?').bind(candidate).first<{ job_id: string; company_id: string }>()
    const recruiter = await env.DB.prepare('SELECT id FROM users WHERE company_id = ? LIMIT 1').bind(row!.company_id).first<{ id: string }>()
    return insertInterview(env.DB, { companyId: row!.company_id, jobId: row!.job_id, candidateId: candidate, interviewerId: recruiter!.id })
  }
  const queued = (interviewId: string, over: Parameters<typeof insertQueuedEmail>[1] = {}) =>
    insertQueuedEmail(env.DB, { email_type: 'interview_reminder', template_data: JSON.stringify({ interviewId }), scheduled_for: '2030-01-01T09:00:00.000Z', ...over })

  it('happy path: removes the emails still waiting for the deleted candidate\'s interviews', async () => {
    const interviewId = await interviewFor(candidateId)
    const reminder = await queued(interviewId)
    const invitation = await queued(interviewId, { email_type: 'interview_scheduled' })

    expect((await del(queue)).status).toBe(200)
    expect(await statusOf(reminder)).toBeNull()
    expect(await statusOf(invitation)).toBeNull()
    expect(await env.DB.prepare('SELECT id FROM interviews WHERE id = ?').bind(interviewId).first()).toBeNull()
  })

  it('positive variants: every interview of the candidate is covered', async () => {
    const [a, b] = [await interviewFor(candidateId), await interviewFor(candidateId)]
    const [ea, eb] = [await queued(a), await queued(b)]
    await del(queue)
    expect([await statusOf(ea), await statusOf(eb)]).toEqual([null, null])
  })

  it('boundaries: leaves other candidates\' emails, emails already sent, and emails with no interview alone', async () => {
    const mine = await interviewFor(candidateId)
    const otherCandidate = await insertCandidate(env.DB, companyId, (await env.DB.prepare('SELECT job_id FROM candidates WHERE id = ?').bind(candidateId).first<{ job_id: string }>())!.job_id)
    const theirs = await interviewFor(otherCandidate)
    const theirReminder = await queued(theirs)
    const alreadySent = await queued(mine, { status: 'sent' })
    const noInterview = await insertQueuedEmail(env.DB, { email_type: 'resume_uploaded', template_data: '{}' })

    await del(queue)
    expect(await statusOf(theirReminder)).toBe('pending')
    expect(await statusOf(alreadySent)).toBe('sent')
    expect(await statusOf(noInterview)).toBe('pending')
  })

  it('empty: a candidate with no interviews deletes as before', async () => {
    expect((await del(queue)).status).toBe(200)
    expect(await env.DB.prepare('SELECT id FROM candidates WHERE id = ?').bind(candidateId).first()).toBeNull()
  })

  it('invalid input: a queued email whose data is not JSON does not break the delete', async () => {
    await interviewFor(candidateId)
    const broken = await insertQueuedEmail(env.DB, { template_data: '{not json' })
    expect((await del(queue)).status).toBe(200)
    expect(await statusOf(broken)).toBe('pending')
  })

  it('error contract: another company\'s request deletes nothing and cancels nothing', async () => {
    const interviewId = await interviewFor(candidateId)
    const reminder = await queued(interviewId)
    const other = await seedCompanyAndRecruiter(env.DB)
    token = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId })
    expect((await del(queue)).status).toBe(404)
    expect(await statusOf(reminder)).toBe('pending')
  })
})
