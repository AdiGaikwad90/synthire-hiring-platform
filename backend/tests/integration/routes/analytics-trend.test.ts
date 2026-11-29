import { describe, it, expect, beforeEach } from 'vitest'
import { env, SELF } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import { seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate } from '../../setup/factories'

/**
 * SYN-075 — GET /api/analytics/time-to-hire is drawn as a line, point after
 * point, by the dashboard and by Analytics. It returned the months newest
 * first, so the trend ran right to left and the marker on the "latest" point
 * sat on the oldest month.
 *
 * Contract: the 12 newest months that have a hire, oldest first.
 * 401 and 403 for this route are in auth-matrix.test.ts and role-scoping.test.ts.
 * Invalid input: the route takes none; a stored date that cannot be read is covered below.
 */

type Point = { month: string; avg_days: number; count: number }

let token: string
let companyId: string
let jobId: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  jobId = (await createJob(env.DB, makeJobData(s.companyId, s.recruiterId))).id
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
})

/** A candidate created on `created` and last moved (to `status`) on `moved`. */
async function candidate(created: string, moved: string, status = 'hired', company = companyId, job = jobId) {
  const id = await insertCandidate(env.DB, company, job)
  await env.DB.prepare('UPDATE candidates SET status = ?, created_at = ?, updated_at = ? WHERE id = ?').bind(status, created, moved, id).run()
}

async function trend(t = token): Promise<Point[]> {
  const res = await SELF.fetch('https://test.local/api/analytics/time-to-hire', { headers: authHeader(t) })
  expect(res.status).toBe(200)
  return ((await res.json()) as { data: Point[] }).data
}

describe('GET /api/analytics/time-to-hire — happy path', () => {
  it('returns the months oldest first, each with its average days and its number of hires', async () => {
    // Inserted out of order on purpose: the order must come from the query.
    await candidate('2026-03-01T00:00:00.000Z', '2026-03-11T00:00:00.000Z') // 10 days
    await candidate('2026-01-01T00:00:00.000Z', '2026-01-05T00:00:00.000Z') // 4 days
    await candidate('2026-01-10T00:00:00.000Z', '2026-01-16T00:00:00.000Z') // 6 days
    await candidate('2026-02-01T00:00:00.000Z', '2026-02-21T00:00:00.000Z') // 20 days

    expect(await trend()).toEqual([
      { month: '2026-01', avg_days: 5, count: 2 },
      { month: '2026-02', avg_days: 20, count: 1 },
      { month: '2026-03', avg_days: 10, count: 1 },
    ])
  })
})

describe('GET /api/analytics/time-to-hire — positive variants', () => {
  it('a month belongs to the date of the hire, not of the application; months with no hire are left out', async () => {
    await candidate('2025-11-20T00:00:00.000Z', '2026-02-10T00:00:00.000Z')
    await candidate('2026-04-01T00:00:00.000Z', '2026-04-02T12:00:00.000Z')
    expect((await trend()).map((p) => p.month)).toEqual(['2026-02', '2026-04'])
  })

  it('reads dates stored in SQLite\'s own format too (rows written by a column default)', async () => {
    await candidate('2026-05-01 00:00:00', '2026-05-04 00:00:00')
    expect(await trend()).toEqual([{ month: '2026-05', avg_days: 3, count: 1 }])
  })
})

describe('GET /api/analytics/time-to-hire — boundaries', () => {
  it('with more than 12 months of hires, keeps the 12 newest — still oldest first', async () => {
    // 14 months: 2025-01 … 2026-02.
    for (let i = 0; i < 14; i++) {
      const month = `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`
      await candidate(`${month}-01T00:00:00.000Z`, `${month}-03T00:00:00.000Z`)
    }
    const months = (await trend()).map((p) => p.month)
    expect(months).toHaveLength(12)
    expect(months[0]).toBe('2025-03')
    expect(months[11]).toBe('2026-02')
    expect(months).toEqual([...months].sort())
  })

  it('one month of hires is one point; a hire on the day of the application is 0 days, not missing', async () => {
    await candidate('2026-06-02T09:00:00.000Z', '2026-06-02T09:00:00.000Z')
    expect(await trend()).toEqual([{ month: '2026-06', avg_days: 0, count: 1 }])
  })
})

describe('GET /api/analytics/time-to-hire — invalid data', () => {
  // The route takes no input; the one malformed thing it can meet is a stored date.
  it('leaves out a hire whose date cannot be read — never a point with no month', async () => {
    await candidate('2026-07-01T00:00:00.000Z', 'not a date')
    await candidate('2026-07-01T00:00:00.000Z', '2026-07-05T00:00:00.000Z')
    expect(await trend()).toEqual([{ month: '2026-07', avg_days: 4, count: 1 }])
  })
})

describe('GET /api/analytics/time-to-hire — empty', () => {
  it('no candidates, or nobody hired yet, is an empty list', async () => {
    expect(await trend()).toEqual([])
    await candidate('2026-01-01T00:00:00.000Z', '2026-01-09T00:00:00.000Z', 'shortlisted')
    await candidate('2026-01-01T00:00:00.000Z', '2026-01-09T00:00:00.000Z', 'rejected')
    expect(await trend()).toEqual([])
  })
})

describe('GET /api/analytics/time-to-hire — tenant isolation', () => {
  it('never counts another company\'s hires', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    await candidate('2026-01-01T00:00:00.000Z', '2026-01-31T00:00:00.000Z', 'hired', other.companyId, otherJob)
    await candidate('2026-02-01T00:00:00.000Z', '2026-02-03T00:00:00.000Z')

    expect(await trend()).toEqual([{ month: '2026-02', avg_days: 2, count: 1 }])
  })
})
