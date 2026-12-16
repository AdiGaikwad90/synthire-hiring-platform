import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import {
  seedCompanyAndRecruiter, seedUser, makeJobData, insertCandidate, insertInterview, signTestToken, authHeader,
} from '../../setup/factories'

/**
 * SYN-072. The interview screens asked for one page of 20 (latest scheduled
 * time first) and treated it as every interview, so today's interviews and
 * overdue feedback dropped off as soon as 20 later ones existed. The screens
 * now read every page, which needs pages that never repeat or skip a row.
 */
let ids: { companyId: string; jobId: string; candidateId: string; interviewerId: string }
let token: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  const jobId = (await createJob(env.DB, makeJobData(s.companyId, s.recruiterId))).id
  const candidateId = await insertCandidate(env.DB, s.companyId, jobId, 'Dana Cho')
  ids = { companyId: s.companyId, jobId, candidateId, interviewerId: s.recruiterId }
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
})

type Page = { data: { items: { id: string; scheduled_at: string }[]; pagination: { total: number } } }
const list = async (query = '', t: string | null = token) => {
  const res = await SELF.fetch(`https://test.local/api/interviews${query}`, { headers: t ? authHeader(t) : {} })
  return { status: res.status, body: (await res.json()) as Page }
}
const seed = async (n: number, scheduled_at?: string) => {
  const out: string[] = []
  for (let i = 0; i < n; i++) out.push(await insertInterview(env.DB, ids, { scheduled_at }))
  return out
}

describe('GET /api/interviews — paging through the whole list (SYN-072)', () => {
  it('happy path: walking the pages returns every interview exactly once, with the full total', async () => {
    const all = await seed(25)
    const seen: string[] = []
    for (const p of [1, 2, 3]) {
      const { status, body } = await list(`?limit=10&page=${p}`)
      expect(status).toBe(200)
      expect(body.data.pagination.total).toBe(25)
      seen.push(...body.data.items.map((i) => i.id))
    }
    expect(seen).toHaveLength(25)
    expect(new Set(seen)).toEqual(new Set(all))
  })

  it('positive variants: later interviews come first', async () => {
    const [early] = await seed(1, '2030-01-01T10:00:00.000Z')
    const [late] = await seed(1, '2030-06-01T10:00:00.000Z')
    expect((await list()).body.data.items.map((i) => i.id)).toEqual([late, early])
  })

  it('boundaries: interviews at the same time come back in id order, whatever order they are stored in', async () => {
    // Without a last sort key the order of tied rows follows storage and may
    // differ between page requests. Moving the first row to the end of the
    // table makes storage order and id order disagree.
    const all = await seed(3)
    await env.DB.prepare('UPDATE interviews SET rowid = rowid + 100000 WHERE id = ?').bind(all[0]).run()
    expect((await list()).body.data.items.map((i) => i.id)).toEqual([...all].sort())
  })

  it('boundaries: the default page is 20 and 100 is the largest page', async () => {
    await seed(21)
    expect((await list()).body.data.items).toHaveLength(20)
    const largest = await list('?limit=100')
    expect(largest.status).toBe(200)
    expect(largest.body.data.items).toHaveLength(21)
  })

  it('empty: no interviews is an empty list, and a page past the end still reports the total', async () => {
    expect((await list()).body.data).toMatchObject({ items: [], pagination: { total: 0 } })
    await seed(2)
    const past = await list('?page=3')
    expect(past.body.data.items).toEqual([])
    expect(past.body.data.pagination.total).toBe(2)
  })

  it('invalid input: a page size over 100, page 0 and a page that is not a number are refused', async () => {
    for (const bad of ['limit=101', 'page=0', 'page=abc']) {
      const res = await SELF.fetch(`https://test.local/api/interviews?${bad}`, { headers: authHeader(token) })
      expect(res.status, bad).toBe(422)
      const body = (await res.json()) as { details: { fieldErrors: Record<string, string[]> } }
      expect(body.details.fieldErrors[bad.split('=')[0]]?.[0], bad).toBeTruthy()
    }
  })

  it('error contract: 401 without a token; an interviewer gets only their own, on every page; another company gets none', async () => {
    await seed(12)
    expect((await list('', null)).status).toBe(401)

    const interviewerId = await seedUser(env.DB, ids.companyId, 'interviewer')
    const own: string[] = []
    for (let i = 0; i < 12; i++) own.push(await insertInterview(env.DB, { ...ids, interviewerId }))
    const asInterviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: ids.companyId, role: 'interviewer' })
    const seen: string[] = []
    for (const p of [1, 2]) {
      const { body } = await list(`?limit=10&page=${p}`, asInterviewer)
      expect(body.data.pagination.total).toBe(12)
      seen.push(...body.data.items.map((i) => i.id))
    }
    expect(new Set(seen)).toEqual(new Set(own))

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await list('', otherToken)).body.data.items).toEqual([])
  })
})

/**
 * SYN-010. The dashboard's "Interviews today" was the count of every interview
 * the company ever had, because the list had no way to ask for a time range.
 * `from` (inclusive) and `to` (exclusive) are instants; the caller turns "today"
 * in the viewer's zone into two of them.
 */
describe('GET /api/interviews?from=&to= — time range (SYN-010)', () => {
  const at = (scheduled_at: string) => insertInterview(env.DB, ids, { scheduled_at })
  const idsOf = async (query: string, t = token) => (await list(query, t)).body.data.items.map((i) => i.id)

  it('happy path: returns the interviews inside the range, and the total counts only those', async () => {
    await at('2030-03-09T23:00:00.000Z')
    const inside = [await at('2030-03-10T09:00:00.000Z'), await at('2030-03-10T15:30:00.000Z')]
    await at('2030-03-11T00:30:00.000Z')

    const { status, body } = await list('?from=2030-03-10T00:00:00.000Z&to=2030-03-11T00:00:00.000Z')
    expect(status).toBe(200)
    expect(new Set(body.data.items.map((i) => i.id))).toEqual(new Set(inside))
    expect(body.data.pagination.total).toBe(2)
  })

  it('positive variants: a range in another zone\'s day, only `from`, only `to`, and every status', async () => {
    const early = await at('2030-03-09T20:00:00.000Z') // 01:30 on 10 March in Asia/Kolkata
    const late = await at('2030-03-10T19:00:00.000Z')  // 00:30 on 11 March in Asia/Kolkata
    await env.DB.prepare("UPDATE interviews SET status = 'completed' WHERE id = ?").bind(early).run()

    // 10 March, midnight to midnight, in Asia/Kolkata (UTC+5:30)
    expect(await idsOf('?from=2030-03-09T18:30:00.000Z&to=2030-03-10T18:30:00.000Z')).toEqual([early])
    expect(await idsOf('?from=2030-03-10T00:00:00.000Z')).toEqual([late])
    expect(await idsOf('?to=2030-03-10T00:00:00.000Z')).toEqual([early])
  })

  it('boundaries: `from` is inclusive, `to` is exclusive, and the stored time format does not matter', async () => {
    const atFrom = await at('2030-03-10T00:00:00.000Z')
    const noMillis = await at('2030-03-10T12:00:00Z') // same instant format the API also accepts
    const atTo = await at('2030-03-11T00:00:00.000Z')

    const got = await idsOf('?from=2030-03-10T00:00:00Z&to=2030-03-11T00:00:00Z')
    expect(new Set(got)).toEqual(new Set([atFrom, noMillis]))
    expect(got).not.toContain(atTo)
  })

  it('empty: a range with no interviews is an empty list with total 0', async () => {
    await at('2030-03-10T09:00:00.000Z')
    const { body } = await list('?from=2031-01-01T00:00:00.000Z&to=2031-01-02T00:00:00.000Z')
    expect(body.data).toMatchObject({ items: [], pagination: { total: 0 } })
  })

  it('invalid input: a value that is not an instant, or a range that ends before it starts, is refused', async () => {
    for (const [bad, field] of [
      ['from=today', 'from'], ['to=2030-03-10', 'to'], ['from=2030-03-10T00:00:00%2B05:30', 'from'],
      ["from=2030-03-10T00:00:00Z' OR '1'='1", 'from'],
      ['from=2030-03-11T00:00:00Z&to=2030-03-10T00:00:00Z', 'to'],
    ] as const) {
      const res = await SELF.fetch(`https://test.local/api/interviews?${bad}`, { headers: authHeader(token) })
      expect(res.status, bad).toBe(422)
      const body = (await res.json()) as { details: { fieldErrors: Record<string, string[]> } }
      expect(body.details.fieldErrors[field]?.[0], bad).toBeTruthy()
    }
  })

  it('error contract: an interviewer gets only their own interviews in the range; another company gets none', async () => {
    await at('2030-03-10T09:00:00.000Z')
    const interviewerId = await seedUser(env.DB, ids.companyId, 'interviewer')
    const own = await insertInterview(env.DB, { ...ids, interviewerId }, { scheduled_at: '2030-03-10T10:00:00.000Z' })
    const asInterviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: ids.companyId, role: 'interviewer' })
    const range = '?from=2030-03-10T00:00:00.000Z&to=2030-03-11T00:00:00.000Z'
    expect(await idsOf(range, asInterviewer)).toEqual([own])

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect(await idsOf(range, otherToken)).toEqual([])
  })
})

// SYN-110: a cancelled interview is off the calendar. Every screen counts what
// this list returns (the dashboard's "Interviews today", the sidebar), so the
// list leaves cancelled ones out unless they are asked for by name.
describe('GET /api/interviews — cancelled interviews (SYN-110)', () => {
  it('leaves them out of the list and its total', async () => {
    const [kept, cancelled] = await seed(2)
    await env.DB.prepare(`UPDATE interviews SET status = 'cancelled' WHERE id = ?`).bind(cancelled).run()
    const { body } = await list()
    expect(body.data.items.map((i) => i.id)).toEqual([kept])
    expect(body.data.pagination.total).toBe(1)
  })

  it('returns them when asked for with status=cancelled', async () => {
    const [, cancelled] = await seed(2)
    await env.DB.prepare(`UPDATE interviews SET status = 'cancelled' WHERE id = ?`).bind(cancelled).run()
    const { body } = await list('?status=cancelled')
    expect(body.data.items.map((i) => i.id)).toEqual([cancelled])
  })
})
