import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import { seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, signTestToken, authHeader } from '../../setup/factories'

/**
 * SYN-017. `DELETE /api/jobs/:id` only set the job to "closed" and answered
 * `{ deleted: true }`, so a test job could never be removed. It now deletes —
 * but only a job with no candidates: the schema would cascade to every
 * candidate, and their files and embeddings would be left behind unnoticed.
 */
let token: string
let companyId: string
let recruiterId: string
let jobId: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  recruiterId = s.recruiterId
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Test job' }))).id
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
})

const del = (id = jobId, t: string | null = token) =>
  SELF.fetch(`https://test.local/api/jobs/${id}`, { method: 'DELETE', headers: t ? authHeader(t) : {} })
const jobRow = (id = jobId) => env.DB.prepare('SELECT id, status FROM jobs WHERE id = ?').bind(id).first<{ id: string; status: string }>()

describe('DELETE /api/jobs/:id (SYN-017)', () => {
  it('happy path: removes a job that has no candidates', async () => {
    const res = await del()
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: unknown }).data).toEqual({ deleted: true, id: jobId })
    expect(await jobRow()).toBeNull()
  })

  it('positive variants: a closed or paused job can be removed too, and other jobs stay', async () => {
    const keep = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Keep me' }))).id
    await env.DB.prepare("UPDATE jobs SET status = 'closed' WHERE id = ?").bind(jobId).run()
    expect((await del()).status).toBe(200)
    expect(await jobRow()).toBeNull()
    expect((await jobRow(keep))?.id).toBe(keep)
  })

  it('positive variants: the attached JD file is removed with the job', async () => {
    const key = `jd/${companyId}/${jobId}.pdf`
    await env.RESUME_BUCKET.put(key, new Uint8Array([1, 2, 3]))
    await env.DB.prepare('UPDATE jobs SET jd_url = ? WHERE id = ?').bind(key, jobId).run()
    expect((await del()).status).toBe(200)
    expect(await env.RESUME_BUCKET.get(key)).toBeNull()
  })

  it('boundaries: a job with one candidate is refused with the count, and nothing is deleted', async () => {
    const candidate = await insertCandidate(env.DB, companyId, jobId)
    const res = await del()
    expect(res.status).toBe(409)
    const body = (await res.json()) as { success: boolean; error: string }
    expect(body.success).toBe(false)
    expect(body.error).toBe('This job has 1 candidate. Remove it first, or close the job instead.')
    expect((await jobRow())?.status).toBe('active')
    expect(await env.DB.prepare('SELECT id FROM candidates WHERE id = ?').bind(candidate).first()).not.toBeNull()
  })

  /**
   * SYN-122. The refusal said "This job has 20 candidates" while the job's tab
   * said 17: the other 3 were failed uploads, which no list calls candidates
   * (SYN-008). Both still stop the delete; the message names them apart, so the
   * number of candidates is the number the job's tab shows.
   */
  const add = async (status: string, n = 1) => {
    for (let i = 0; i < n; i++) {
      const id = await insertCandidate(env.DB, companyId, jobId)
      await env.DB.prepare('UPDATE candidates SET processing_status = ? WHERE id = ?').bind(status, id).run()
    }
  }
  const refusal = async () => {
    const res = await del()
    expect(res.status).toBe(409)
    expect(await jobRow(), 'the job stays').not.toBeNull()
    return ((await res.json()) as { error: string }).error
  }

  it('boundaries: a failed upload is named apart from a candidate, and a resume still in processing is a candidate', async () => {
    await add('error')
    await add('queued')
    expect(await refusal()).toBe('This job has 1 candidate and 1 failed upload. Remove them first, or close the job instead.')
  })

  it.each([
    [0, 1, 'This job has 1 failed upload. Remove it first, or close the job instead.'],
    [0, 3, 'This job has 3 failed uploads. Remove them first, or close the job instead.'],
    [2, 0, 'This job has 2 candidates. Remove them first, or close the job instead.'],
    [17, 3, 'This job has 17 candidates and 3 failed uploads. Remove them first, or close the job instead.'],
    [1, 2, 'This job has 1 candidate and 2 failed uploads. Remove them first, or close the job instead.'],
  ])('boundaries: %i candidates and %i failed uploads → "%s"', async (candidates, failed, message) => {
    await add('complete', candidates)
    await add('error', failed)
    expect(await refusal()).toBe(message)
    const rows = await env.DB.prepare('SELECT COUNT(*) AS n FROM candidates WHERE job_id = ?').bind(jobId).first<{ n: number }>()
    expect(rows?.n, 'no row is deleted').toBe(candidates + failed)
  })

  it('boundaries: a job with only failed uploads is still refused: its files would be left behind', async () => {
    await add('error', 2)
    expect(await refusal()).toMatch(/2 failed uploads/)
  })

  it('empty: once its last candidate is gone the job can be removed', async () => {
    const candidate = await insertCandidate(env.DB, companyId, jobId)
    expect((await del()).status).toBe(409)
    await env.DB.prepare('DELETE FROM candidates WHERE id = ?').bind(candidate).run()
    expect((await del()).status).toBe(200)
  })

  it('invalid input: a job id that does not exist is a 404', async () => {
    expect((await del('no-such-job')).status).toBe(404)
  })

  it('error contract: 401 without a token, 403 for an interviewer, 404 for another company — and the job stays', async () => {
    expect((await del(jobId, null)).status).toBe(401)

    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await del(jobId, interviewer)).status).toBe(403)

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await del(jobId, otherToken)).status).toBe(404)

    expect((await jobRow())?.status).toBe('active')
  })
})
