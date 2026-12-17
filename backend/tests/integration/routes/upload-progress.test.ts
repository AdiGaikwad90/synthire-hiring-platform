import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { listProcessingStatus } from '../../../src/db/queries/candidates'
import { meterD1, newTally } from '../../../src/services/budget/meters'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, seedUser, signTestToken, authHeader } from '../../setup/factories'

/**
 * SYN-139 — one read for a whole batch of uploads.
 *
 * The upload dialog followed each file with its own `GET /api/candidates/:id`
 * every 2 seconds. That route returns the whole candidate and its skill
 * verdicts, and it reads the verdicts through the company's index: each check
 * cost more rows the larger the company was, times the number of files. This
 * route answers only what the dialog shows — the processing state, the reason
 * of a failure, the score — for a list of ids, in one request that reads the
 * rows it was asked for and nothing else.
 */

let companyId: string
let recruiterId: string
let jobId: string
let token: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  ;({ companyId, recruiterId } = s)
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Data Engineer' }))).id
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
})

type Item = { id: string; processing_status: string; processing_error: string | null; overall_score: number | null }
type Body = { success: boolean; data: { items: Item[] } | null; error: string | null; details?: { fieldErrors: Record<string, string[]> } }

const ask = (query: string, headers: Record<string, string> = authHeader(token)) =>
  SELF.fetch(`https://test.local/api/candidates/processing${query}`, { headers })
const items = async (ids: string[]) => {
  const res = await ask(`?ids=${ids.join(',')}`)
  expect(res.status).toBe(200)
  const body = await res.json() as Body
  return new Map(body.data!.items.map((c) => [c.id, c]))
}

/** An upload in the given state. */
async function upload(status: string, over: { error?: string; score?: number; company?: string; job?: string } = {}) {
  const id = await insertCandidate(env.DB, over.company ?? companyId, over.job ?? jobId, 'Processing...')
  await env.DB.prepare('UPDATE candidates SET processing_status = ?, processing_error = ?, overall_score = ? WHERE id = ?')
    .bind(status, over.error ?? null, over.score ?? null, id).run()
  return id
}

describe('GET /api/candidates/processing — happy path', () => {
  it('answers the state, the failure reason and the score of each file asked for', async () => {
    const queued = await upload('queued')
    const done = await upload('complete', { score: 82 })
    const failed = await upload('error', { error: 'No readable text found in the resume' })

    const got = await items([queued, done, failed])

    expect(got.size).toBe(3)
    expect(got.get(queued)).toEqual({ id: queued, processing_status: 'queued', processing_error: null, overall_score: null })
    expect(got.get(done)).toEqual({ id: done, processing_status: 'complete', processing_error: null, overall_score: 82 })
    expect(got.get(failed)).toEqual({ id: failed, processing_status: 'error', processing_error: 'No readable text found in the resume', overall_score: null })
  })
})

describe('GET /api/candidates/processing — positive variants', () => {
  it('answers one file', async () => {
    const id = await upload('parsing')
    expect([...(await items([id])).values()]).toEqual([{ id, processing_status: 'parsing', processing_error: null, overall_score: null }])
  })

  it('answers a file once when its id is given twice', async () => {
    const id = await upload('scoring')
    const res = await ask(`?ids=${id},${id}`)
    expect(((await res.json()) as Body).data!.items).toHaveLength(1)
  })

  // The dialog joins the ids with commas. A list with a gap is still a list.
  it('answers both files when the list has an empty place between them', async () => {
    const a = await upload('queued')
    const b = await upload('parsing')
    const res = await ask(`?ids=${a},,${b},`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as Body).data!.items.map((c) => c.id).sort()).toEqual([a, b].sort())
  })

  it('keeps a score of 0', async () => {
    const id = await upload('complete', { score: 0 })
    expect((await items([id])).get(id)!.overall_score).toBe(0)
  })
})

describe('GET /api/candidates/processing — boundaries', () => {
  it('leaves out an id that is not a candidate, and answers an empty list when none is', async () => {
    const id = await upload('queued')
    expect([...(await items([id, 'no_such_candidate'])).keys()]).toEqual([id])
    expect((await items(['no_such_candidate'])).size).toBe(0)
  })

  // The number is written out: the dialog asks about at most 100 files a check
  // (UPLOAD_PROGRESS_IDS_MAX in the frontend), so the route must take 100.
  it('takes 100 ids and refuses one more', async () => {
    const real = await upload('queued')
    const many = Array.from({ length: 99 }, (_, i) => `x${i}`)
    expect([...(await items([real, ...many])).keys()]).toEqual([real])

    const res = await ask(`?ids=${[real, ...many, 'one_more'].join(',')}`)
    expect(res.status).toBe(422)
    expect(((await res.json()) as Body).details!.fieldErrors.ids).toBeDefined()
  })

  // The limit counts files, not places in the list: a repeat is one file.
  it('takes 100 different ids when one of them is given twice', async () => {
    const real = await upload('queued')
    const many = Array.from({ length: 99 }, (_, i) => `x${i}`)
    const res = await ask(`?ids=${[real, ...many, real].join(',')}`)
    expect(res.status).toBe(200)
    expect(((await res.json()) as Body).data!.items.map((c) => c.id)).toEqual([real])
  })

  // A full batch: every file asked for is answered, in one request.
  it('answers all 100 files of a full batch', async () => {
    const ids: string[] = []
    for (let i = 0; i < 100; i++) ids.push(await upload(i % 2 ? 'queued' : 'parsing'))

    const got = await items(ids)
    expect(got.size).toBe(100)
    expect(ids.every((id) => got.has(id)), 'every file is answered').toBe(true)
  })
})

describe('GET /api/candidates/processing — invalid input', () => {
  it.each([
    ['no ids at all', ''],
    ['an empty list', '?ids='],
    ['only commas', '?ids=,,'],
    ['an id with a space', '?ids=a%20b'],
    ['an id with a quote', "?ids=a'%20OR%201=1"],
    ['an id of 65 characters', `?ids=${'a'.repeat(65)}`],
  ])('answers 422 with the field named for %s', async (_what, query) => {
    const res = await ask(query)
    expect(res.status, query).toBe(422)
    const body = await res.json() as Body
    expect(body).toMatchObject({ success: false, error: 'Validation failed' })
    expect(body.details!.fieldErrors.ids, query).toBeDefined()
  })
})

describe('GET /api/candidates/processing — who may ask', () => {
  it('answers 401 with no token and with a forged one', async () => {
    const id = await upload('queued')
    expect((await ask(`?ids=${id}`, {})).status).toBe(401)
    const forged = await signTestToken('not-the-secret', { sub: recruiterId, company_id: companyId, role: 'recruiter' })
    expect((await ask(`?ids=${id}`, authHeader(forged))).status).toBe(401)
  })

  it('answers 403 to an interviewer: only recruiters upload', async () => {
    const id = await upload('queued')
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const t = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await ask(`?ids=${id}`, authHeader(t))).status).toBe(403)
    // The role is checked first: a request that is also malformed says nothing about the rules for ids.
    for (const query of ['', '?ids=', "?ids=a'%20OR%201=1"]) {
      expect((await ask(query, authHeader(t))).status, query).toBe(403)
    }
  })

  it('answers an admin, who uploads like a recruiter', async () => {
    const id = await upload('queued')
    const adminId = await seedUser(env.DB, companyId, 'admin')
    const t = await signTestToken(env.JWT_SECRET, { sub: adminId, company_id: companyId, role: 'admin' })
    const res = await ask(`?ids=${id}`, authHeader(t))
    expect(res.status).toBe(200)
    expect(((await res.json()) as Body).data!.items.map((c) => c.id)).toEqual([id])
  })

  // In every state: a file in progress is what this route is asked about, so a
  // rule that held only for a finished candidate would leak the rest.
  it('leaves out a file of another company in every state, and does not say it exists', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    const mine = await upload('queued')

    for (const status of ['pending', 'queued', 'parsing', 'scoring', 'complete', 'error']) {
      const theirs = await upload(status, { score: 91, error: 'Not a resume', company: other.companyId, job: otherJob })
      expect([...(await items([theirs, mine])).keys()], status).toEqual([mine])
      expect((await items([theirs])).size, status).toBe(0)
    }
  })

  // Hostile: the company is the one in the token. Nothing in the request names another.
  it('takes the company from the token, whatever the request says', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherJob = (await createJob(env.DB, makeJobData(other.companyId, other.recruiterId))).id
    const theirs = await upload('queued', { company: other.companyId, job: otherJob })

    for (const name of ['company', 'company_id', 'companyId']) {
      const res = await ask(`?ids=${theirs}&${name}=${other.companyId}`)
      expect(res.status, name).toBe(200)
      expect(((await res.json()) as Body).data!.items, name).toEqual([])
    }
    const res = await ask(`?ids=${theirs}`, { ...authHeader(token), 'X-Company-Id': other.companyId })
    expect(((await res.json()) as Body).data!.items).toEqual([])
  })
})

describe('GET /api/candidates/processing — the request limit', () => {
  // A decision, pinned: the dialog asks every 2 seconds, so this route is exempt
  // from the per-address request limit, like GET /api/candidates/:id, the route
  // the dialog polled before (POLLING_EXEMPT in middleware/rate-limit.ts).
  it('is answered without asking the request limiter; the candidate list is not', async () => {
    const asked: string[] = []
    const refuse = { limit: async ({ key }: { key: string }) => { asked.push(key); return { success: false } } }
    const call = async (path: string) => {
      const ctx = createExecutionContext()
      const res = await worker.fetch(
        new Request(`https://test.local${path}`, { headers: { ...authHeader(token), 'CF-Connecting-IP': '203.0.113.9' } }),
        { ...env, RATE_LIMIT_ENABLED: 'true', RATE_LIMITER: refuse } as unknown as Env,
        ctx,
      )
      await waitOnExecutionContext(ctx)
      return res.status
    }
    const id = await upload('queued')

    expect(await call(`/api/candidates/processing?ids=${id}`)).toBe(200)
    expect(asked).toEqual([])
    expect(await call('/api/candidates')).toBe(429)
    expect(asked).toEqual(['203.0.113.9'])
  })
})

describe('listProcessingStatus — what a check costs', () => {
  // The point of SYN-139: the cost follows the files asked for, not the size of
  // the company. GET /api/candidates/:id read every skill verdict of the company.
  it('reads no more rows for two files in a company of forty candidates than in a company of two', async () => {
    const a = await upload('queued')
    const b = await upload('parsing')
    const cost = async () => {
      const tally = newTally()
      const rows = await listProcessingStatus(meterD1(env.DB, tally), companyId, [a, b])
      expect(rows).toHaveLength(2)
      return tally.d1RowsRead
    }
    const small = await cost()
    for (let i = 0; i < 38; i++) await insertCandidate(env.DB, companyId, jobId)

    expect(await cost()).toBe(small)
    expect(small).toBeLessThanOrEqual(4)
  })

  it('answers nothing, and reads no rows, for an empty list', async () => {
    const tally = newTally()
    expect(await listProcessingStatus(meterD1(env.DB, tally), companyId, [])).toEqual([])
    expect(tally.d1RowsRead).toBe(0)
  })
})
