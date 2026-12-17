import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, SELF } from 'cloudflare:test'
import { seedCompanyAndRecruiter, signTestToken, authHeader } from '../../setup/factories'
import { uploadToR2, getFromR2, deleteFromR2, buildR2LimitConfig } from '../../../src/services/storage/r2'
import { getR2Usage, recordUpload } from '../../../src/services/storage/r2-limits'
import { meterKV, newTally } from '../../../src/services/budget/meters'
import { AppError } from '../../../src/types/api'
import type { Env } from '../../../src/types/bindings'

/**
 * SYN-135. The R2 counters were kept in KV: three KV writes for each upload,
 * one for each file view, one for each delete. KV allows 1,000 writes a day,
 * and at 900 the quota guard answers 503 to every API request until 00:00 UTC.
 * So about 900 file views a day took the whole service down.
 *
 * The contract these tests pin: no file operation writes to KV, a view is not
 * counted at all, and the upload count and the stored bytes are rows in D1
 * `r2_usage` that change atomically.
 */

const MONTH = new Date().toISOString().slice(0, 7)
const UPLOADS_KEY = `r2:ops:class_a:${MONTH}`
const STORAGE_KEY = 'r2:storage:bytes'
const VIEWS_KEY = `r2:ops:class_b:${MONTH}`
const FILE = 'resumes/co_r2/job_r2/cand_r2.pdf'

const bytes = (n: number) => new Uint8Array(n).buffer
const withVars = (over: Partial<Env> = {}) => ({ ...env, ...over }) as unknown as Env

/** An env whose KV counts each `put`, with the meter the Worker itself uses. */
function metered(over: Partial<Env> = {}) {
  const tally = newTally()
  return { tally, env: { ...env, ...over, KV_CACHE: meterKV(env.KV_CACHE, tally) } as unknown as Env }
}

const kvKeys = async () => (await env.KV_CACHE.list()).keys.map((k) => k.name).sort()

async function counter(key: string): Promise<number | null> {
  const row = await env.DB.prepare('SELECT value FROM r2_usage WHERE key = ?').bind(key).first<{ value: number }>()
  return row ? row.value : null
}
const counters = async () => ({ uploads: await counter(UPLOADS_KEY), bytes: await counter(STORAGE_KEY) })
const setCounter = (key: string, value: number) =>
  env.DB.prepare('INSERT OR REPLACE INTO r2_usage (key, value) VALUES (?, ?)').bind(key, value).run()

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM r2_usage').run()
  for (const key of await kvKeys()) if (key.startsWith('r2:')) await env.KV_CACHE.delete(key)
  for (const o of (await env.RESUME_BUCKET.list({ prefix: 'resumes/co_r2/' })).objects) await env.RESUME_BUCKET.delete(o.key)
})

describe('getFromR2 — a file view is not counted', () => {
  it('returns the stored file and writes nothing to KV or to the counters', async () => {
    await env.RESUME_BUCKET.put(FILE, bytes(1234))
    const m = metered()
    const before = await kvKeys()

    const object = await getFromR2(m.env, FILE)

    expect((await object?.arrayBuffer())?.byteLength).toBe(1234)
    // Not a read either: a view does not touch KV.
    expect(m.tally).toMatchObject({ kvWrites: 0, kvReads: 0 })
    expect(await kvKeys()).toEqual(before)
    expect(await counters()).toEqual({ uploads: null, bytes: null })
  })

  it('returns null for a file that is not in the bucket, also without a write', async () => {
    const m = metered()
    expect(await getFromR2(m.env, 'resumes/co_r2/job_r2/missing.pdf')).toBeNull()
    expect(m.tally.kvWrites).toBe(0)
    expect(await kvKeys()).toEqual([])
  })

  // The view count had its own limit (9,000,000 a month). It is gone with the
  // count: 900 KV writes a day could never have reached it.
  it('is not stopped by a view count that KV still holds at the old limit', async () => {
    await env.RESUME_BUCKET.put(FILE, bytes(10))
    await env.KV_CACHE.put(VIEWS_KEY, '9000000')
    await expect(getFromR2(withVars(), FILE)).resolves.not.toBeNull()
  })

  it('does not need the limits to be on or off: a view is the same either way', async () => {
    await env.RESUME_BUCKET.put(FILE, bytes(10))
    for (const flag of ['true', 'false']) {
      const m = metered({ R2_LIMITS_ENABLED: flag })
      expect(await getFromR2(m.env, FILE), `R2_LIMITS_ENABLED=${flag}`).not.toBeNull()
      expect(m.tally.kvWrites, `R2_LIMITS_ENABLED=${flag}`).toBe(0)
    }
  })
})

describe('uploadToR2 — counts in D1, not in KV', () => {
  it('stores the file, adds one upload and its size in D1, and writes nothing to KV', async () => {
    const m = metered()

    expect(await uploadToR2(m.env, FILE, bytes(1234), 'application/pdf')).toBe(FILE)

    expect((await env.RESUME_BUCKET.head(FILE))?.size).toBe(1234)
    expect(await counters()).toEqual({ uploads: 1, bytes: 1234 })
    expect(m.tally.kvWrites).toBe(0)
    expect(await kvKeys()).toEqual([])
  })

  it('adds each later upload to the same two rows', async () => {
    await uploadToR2(withVars(), 'resumes/co_r2/job_r2/a.pdf', bytes(100), 'application/pdf')
    await uploadToR2(withVars(), 'resumes/co_r2/job_r2/b.pdf', bytes(250), 'application/pdf')
    expect(await counters()).toEqual({ uploads: 2, bytes: 350 })
  })

  it('counts an empty file as one upload of zero bytes', async () => {
    await uploadToR2(withVars(), FILE, bytes(0), 'application/pdf')
    expect(await counters()).toEqual({ uploads: 1, bytes: 0 })
  })

  // The KV version read a count, added to it, and wrote it back: two uploads
  // at the same moment both read the same number and one of them was lost.
  it('loses no upload when twenty arrive at the same moment', async () => {
    // The rows are there already, so every one of the twenty takes the plain UPDATE.
    await uploadToR2(withVars(), 'resumes/co_r2/job_r2/first.pdf', bytes(5), 'application/pdf')
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => uploadToR2(withVars(), `resumes/co_r2/job_r2/p${i}.pdf`, bytes(10 + i), 'application/pdf')),
    )
    expect(await counters()).toEqual({ uploads: 21, bytes: 5 + 20 * 10 + (19 * 20) / 2 })
  })
})

describe('uploadToR2 — the upload count is for one UTC month', () => {
  afterEach(() => vi.useRealTimers())

  it('starts a new count on the 1st, keeps the stored bytes, and lifts a limit the last month reached', async () => {
    const limit = { R2_MAX_CLASS_A_OPS_MONTHLY: '1' }
    vi.useFakeTimers({ now: new Date('2030-01-31T23:59:59Z'), toFake: ['Date'] })
    await uploadToR2(withVars(limit), 'resumes/co_r2/job_r2/jan.pdf', bytes(100), 'application/pdf')
    await expect(uploadToR2(withVars(limit), 'resumes/co_r2/job_r2/jan2.pdf', bytes(100), 'application/pdf'))
      .rejects.toMatchObject({ statusCode: 503 })

    vi.setSystemTime(new Date('2030-02-01T00:00:00Z'))
    await uploadToR2(withVars(limit), 'resumes/co_r2/job_r2/feb.pdf', bytes(50), 'application/pdf')

    expect(await counter('r2:ops:class_a:2030-01')).toBe(1)
    expect(await counter('r2:ops:class_a:2030-02')).toBe(1)
    expect(await counter(STORAGE_KEY)).toBe(150)
  })
})

describe('uploadToR2 — limits', () => {
  async function refusal(over: Partial<Env>, size: number) {
    const m = metered(over)
    const before = await counters()
    const err = await uploadToR2(m.env, FILE, bytes(size), 'application/pdf').catch((e: unknown) => e)
    // Nothing is stored and nothing is counted for an upload that was refused.
    expect(await env.RESUME_BUCKET.head(FILE)).toBeNull()
    expect(await counters()).toEqual(before)
    expect(m.tally.kvWrites).toBe(0)
    return err as AppError
  }

  it('answers 503 when the month has reached its upload limit', async () => {
    await setCounter(UPLOADS_KEY, 2)
    const err = await refusal({ R2_MAX_CLASS_A_OPS_MONTHLY: '2' }, 10)
    expect(err).toBeInstanceOf(AppError)
    expect(err.statusCode).toBe(503)
    expect(err.message).toMatch(/2 \/ 2 ops/)
  })

  it('allows the last upload below the monthly limit', async () => {
    await setCounter(UPLOADS_KEY, 1)
    await uploadToR2(withVars({ R2_MAX_CLASS_A_OPS_MONTHLY: '2' }), FILE, bytes(10), 'application/pdf')
    expect(await counter(UPLOADS_KEY)).toBe(2)
  })

  it('answers 507 when the file does not fit in the storage limit', async () => {
    await setCounter(STORAGE_KEY, 600)
    const err = await refusal({ R2_MAX_STORAGE_BYTES: '1000' }, 401)
    expect(err).toBeInstanceOf(AppError)
    expect(err.statusCode).toBe(507)
    expect(err.message).toMatch(/storage limit reached/)
  })

  it('allows a file that fills the storage limit exactly', async () => {
    await setCounter(STORAGE_KEY, 600)
    await uploadToR2(withVars({ R2_MAX_STORAGE_BYTES: '1000' }), FILE, bytes(400), 'application/pdf')
    expect(await counter(STORAGE_KEY)).toBe(1000)
  })

  // Fails closed: with the counts unreadable nobody knows whether the file fits.
  it('refuses the upload and stores nothing when the counts cannot be read', async () => {
    const down = { prepare: () => { throw new Error('D1 down') } } as unknown as Env['DB']
    await expect(uploadToR2(withVars({ DB: down }), FILE, bytes(10), 'application/pdf')).rejects.toThrow('D1 down')
    expect(await env.RESUME_BUCKET.head(FILE)).toBeNull()
  })

  // Pins a limitation: the count is made after the file is stored. When it
  // fails, the file stays, uncounted, and the caller is told — it is not hidden.
  it('does not hide a count that failed after the file was stored', async () => {
    const down = { prepare: () => { throw new Error('D1 down') } } as unknown as Env['DB']
    const off = { R2_LIMITS_ENABLED: 'false', DB: down }
    await expect(uploadToR2(withVars(off), FILE, bytes(10), 'application/pdf')).rejects.toThrow('D1 down')
    expect((await env.RESUME_BUCKET.head(FILE))?.size).toBe(10)
  })

  it('refuses nothing when the limits are off, and still counts', async () => {
    await setCounter(UPLOADS_KEY, 5)
    await setCounter(STORAGE_KEY, 5000)
    const off = { R2_LIMITS_ENABLED: 'false', R2_MAX_CLASS_A_OPS_MONTHLY: '2', R2_MAX_STORAGE_BYTES: '1000' }
    await uploadToR2(withVars(off), FILE, bytes(10), 'application/pdf')
    expect(await counters()).toEqual({ uploads: 6, bytes: 5010 })
  })
})

describe('deleteFromR2 — takes the file off the stored total', () => {
  it('removes the file and subtracts its size, with no KV write', async () => {
    await uploadToR2(withVars(), FILE, bytes(1234), 'application/pdf')
    await uploadToR2(withVars(), 'resumes/co_r2/job_r2/other.pdf', bytes(66), 'application/pdf')
    const m = metered()

    await deleteFromR2(m.env, FILE)

    expect(await env.RESUME_BUCKET.head(FILE)).toBeNull()
    // A delete is free in R2: the upload count stays.
    expect(await counters()).toEqual({ uploads: 2, bytes: 66 })
    expect(m.tally.kvWrites).toBe(0)
    expect(await kvKeys()).toEqual([])
  })

  // The size comes from the bucket. Before SYN-135 it came from a KV note made
  // at upload time; the note expired after a year, and a file without one was
  // never subtracted.
  it('subtracts a file that has no size note in KV', async () => {
    await setCounter(STORAGE_KEY, 5000)
    await env.RESUME_BUCKET.put(FILE, bytes(1234))
    await deleteFromR2(withVars(), FILE)
    expect(await counter(STORAGE_KEY)).toBe(3766)
  })

  // The count is the last step: a file the bucket did not delete is still
  // stored, so it stays in the total.
  it('subtracts nothing when the bucket could not delete the file', async () => {
    await uploadToR2(withVars(), FILE, bytes(1234), 'application/pdf')
    const bucket = {
      head: (key: string) => env.RESUME_BUCKET.head(key),
      delete: () => Promise.reject(new Error('R2 is down')),
    } as unknown as R2Bucket

    await expect(deleteFromR2(withVars({ RESUME_BUCKET: bucket }), FILE)).rejects.toThrow('R2 is down')

    expect(await env.RESUME_BUCKET.head(FILE)).not.toBeNull()
    expect(await counter(STORAGE_KEY)).toBe(1234)
  })

  it('changes nothing for a file that is not in the bucket', async () => {
    await setCounter(STORAGE_KEY, 5000)
    await expect(deleteFromR2(withVars(), 'resumes/co_r2/job_r2/missing.pdf')).resolves.toBeUndefined()
    expect(await counter(STORAGE_KEY)).toBe(5000)
  })

  it('starts the total at zero when a delete is the first change and KV holds nothing', async () => {
    await env.RESUME_BUCKET.put(FILE, bytes(1234))
    await deleteFromR2(withVars(), FILE)
    expect(await counter(STORAGE_KEY)).toBe(0)
  })

  it('never takes the total below zero', async () => {
    await setCounter(STORAGE_KEY, 100)
    await env.RESUME_BUCKET.put(FILE, bytes(1234))
    await deleteFromR2(withVars(), FILE)
    expect(await counter(STORAGE_KEY)).toBe(0)
  })
})

describe('the counts KV held before SYN-135 are carried over once', () => {
  it('the first upload continues from the KV totals', async () => {
    await env.KV_CACHE.put(STORAGE_KEY, '5000')
    await env.KV_CACHE.put(UPLOADS_KEY, '7')
    await uploadToR2(withVars(), FILE, bytes(100), 'application/pdf')
    expect(await counters()).toEqual({ uploads: 8, bytes: 5100 })
  })

  it('the first delete continues from the KV total', async () => {
    await env.KV_CACHE.put(STORAGE_KEY, '5000')
    await env.RESUME_BUCKET.put(FILE, bytes(1234))
    await deleteFromR2(withVars(), FILE)
    expect(await counter(STORAGE_KEY)).toBe(3766)
  })

  it('the limits see the KV total before D1 has a row', async () => {
    await env.KV_CACHE.put(STORAGE_KEY, '990')
    const err = await uploadToR2(withVars({ R2_MAX_STORAGE_BYTES: '1000' }), FILE, bytes(20), 'application/pdf').catch((e: unknown) => e)
    expect((err as AppError).statusCode).toBe(507)
    expect(await env.RESUME_BUCKET.head(FILE)).toBeNull()
  })

  it('reads KV no more once D1 has the rows', async () => {
    await env.KV_CACHE.put(STORAGE_KEY, '5000')
    await uploadToR2(withVars(), 'resumes/co_r2/job_r2/a.pdf', bytes(100), 'application/pdf')
    await env.KV_CACHE.put(STORAGE_KEY, '99999')
    const m = metered()
    await uploadToR2(m.env, 'resumes/co_r2/job_r2/b.pdf', bytes(100), 'application/pdf')
    await deleteFromR2(m.env, 'resumes/co_r2/job_r2/a.pdf')
    expect(await counter(STORAGE_KEY)).toBe(5100)
    expect(m.tally.kvReads).toBe(0)
  })

  // Nothing deletes the old KV totals, so they stay there for good. Once D1 has
  // a row — also a row that holds 0 — the limits and the usage answer use the row.
  it.each([0, 400])('the limits and the usage answer use a D1 row that holds %i, not the old KV total', async (held) => {
    await env.KV_CACHE.put(STORAGE_KEY, '999999')
    await env.KV_CACHE.put(UPLOADS_KEY, '999999')
    await setCounter(STORAGE_KEY, held)
    await setCounter(UPLOADS_KEY, held)
    const limits = { R2_MAX_STORAGE_BYTES: '1000', R2_MAX_CLASS_A_OPS_MONTHLY: '1000' }

    expect(await getR2Usage(env.DB, env.KV_CACHE, buildR2LimitConfig(withVars(limits))))
      .toMatchObject({ storage_bytes: held, class_a_ops_this_month: held })
    await uploadToR2(withVars(limits), FILE, bytes(10), 'application/pdf')
    expect(await counters()).toEqual({ uploads: held + 1, bytes: held + 10 })
  })

  it('carries the total over once when ten first uploads arrive together', async () => {
    await env.KV_CACHE.put(STORAGE_KEY, '5000')
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => uploadToR2(withVars(), `resumes/co_r2/job_r2/s${i}.pdf`, bytes(10), 'application/pdf')),
    )
    expect(await counters()).toEqual({ uploads: 10, bytes: 5100 })
  })

  // Two first changes that overlap: B finds no row and is held at its KV read
  // while A makes the rows and adds to them. B must then add to A's rows, not
  // put the KV value back over them.
  it('a first change does not undo another one that finished while it was reading KV', async () => {
    await env.KV_CACHE.put(STORAGE_KEY, '5000')
    let reachedKv!: () => void
    let release!: () => void
    const atKv = new Promise<void>((resolve) => { reachedKv = resolve })
    const held = new Promise<void>((resolve) => { release = resolve })
    const slowKv = { get: async (key: string) => { reachedKv(); await held; return env.KV_CACHE.get(key) } } as unknown as KVNamespace

    const b = recordUpload(env.DB, slowKv, 10)
    await atKv
    await recordUpload(env.DB, env.KV_CACHE, 100)
    release()
    await b

    expect(await counters()).toEqual({ uploads: 2, bytes: 5110 })
  })

  it('counts a KV value that is not a count as zero', async () => {
    for (const bad of ['abc', '-5', '', 'NaN']) {
      await env.DB.prepare('DELETE FROM r2_usage').run()
      await env.KV_CACHE.put(STORAGE_KEY, bad)
      await uploadToR2(withVars(), FILE, bytes(10), 'application/pdf')
      expect(await counter(STORAGE_KEY), `KV held "${bad}"`).toBe(10)
    }
  })

  it('carries over the smallest count, and the whole part of a value with decimals', async () => {
    for (const [held, carried] of [['1', 1], ['12.7', 12]] as const) {
      await env.DB.prepare('DELETE FROM r2_usage').run()
      await env.KV_CACHE.put(STORAGE_KEY, held)
      await uploadToR2(withVars(), FILE, bytes(10), 'application/pdf')
      expect(await counter(STORAGE_KEY), `KV held "${held}"`).toBe(carried + 10)
    }
  })
})

describe('the r2_usage table', () => {
  // One row for each counter: every read takes the row by its key.
  it('refuses a second row with the same key', async () => {
    await setCounter(STORAGE_KEY, 5)
    await expect(env.DB.prepare('INSERT INTO r2_usage (key, value) VALUES (?, 9)').bind(STORAGE_KEY).run()).rejects.toThrow(/UNIQUE|PRIMARY/i)
    expect(await counter(STORAGE_KEY)).toBe(5)
  })
})

describe('getR2Usage — what GET /api/analytics/r2-usage answers', () => {
  const usage = (over: Partial<Env> = {}) => getR2Usage(env.DB, env.KV_CACHE, buildR2LimitConfig(withVars(over)))

  it('reports the stored bytes and the uploads of the month against their limits', async () => {
    await setCounter(STORAGE_KEY, 250)
    await setCounter(UPLOADS_KEY, 4)
    // No view count, no view limit: views are not counted (SYN-135).
    expect(await usage({ R2_MAX_STORAGE_BYTES: '1000', R2_MAX_CLASS_A_OPS_MONTHLY: '10' })).toEqual({
      storage_bytes: 250,
      storage_gb: 0,
      storage_limit_bytes: 1000,
      storage_used_pct: 25,
      class_a_ops_this_month: 4,
      class_a_ops_limit: 10,
      class_a_used_pct: 40,
      limits_enabled: true,
    })
  })

  it('reports the stored bytes in gigabytes of 1024³ bytes, to three places', async () => {
    await setCounter(STORAGE_KEY, 1.5 * 1024 ** 3)
    expect((await usage()).storage_gb).toBe(1.5)
    await setCounter(STORAGE_KEY, 1024 ** 3 + 1024 ** 2)
    expect((await usage()).storage_gb).toBe(1.001)
  })

  it('reports zeros, not NaN, when nothing was ever stored', async () => {
    expect(await usage()).toMatchObject({ storage_bytes: 0, storage_used_pct: 0, class_a_ops_this_month: 0, class_a_used_pct: 0 })
  })

  it('reports the KV totals until D1 has its rows, and writes nothing to do so', async () => {
    await env.KV_CACHE.put(STORAGE_KEY, '5000')
    await env.KV_CACHE.put(UPLOADS_KEY, '7')
    expect(await usage()).toMatchObject({ storage_bytes: 5000, class_a_ops_this_month: 7 })
    expect(await counters()).toEqual({ uploads: null, bytes: null })
  })

  it('does not count the uploads of another month', async () => {
    await setCounter('r2:ops:class_a:2020-01', 400)
    expect((await usage()).class_a_ops_this_month).toBe(0)
  })

  it('says when the limits are off, and still reports what is stored and uploaded', async () => {
    await setCounter(STORAGE_KEY, 250)
    await setCounter(UPLOADS_KEY, 4)
    expect(await usage({ R2_LIMITS_ENABLED: 'false', R2_MAX_STORAGE_BYTES: '1000', R2_MAX_CLASS_A_OPS_MONTHLY: '10' }))
      .toMatchObject({ limits_enabled: false, storage_bytes: 250, storage_used_pct: 25, class_a_ops_this_month: 4, class_a_used_pct: 40 })
  })
})

describe('GET /api/analytics/r2-usage — the route', () => {
  it('answers a recruiter the two counts from D1, with no view fields and no note', async () => {
    await setCounter(STORAGE_KEY, 250)
    await setCounter(UPLOADS_KEY, 4)
    const { companyId, recruiterId } = await seedCompanyAndRecruiter(env.DB)
    const token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })

    const res = await SELF.fetch('https://test.local/api/analytics/r2-usage', { headers: authHeader(token) })

    expect(res.status).toBe(200)
    const body = await res.json() as { success: boolean; data: Record<string, unknown> }
    expect(body.success).toBe(true)
    // The limits are the ones of wrangler.test.toml; the keys are the whole answer.
    expect(Object.keys(body.data).sort()).toEqual([
      'class_a_ops_limit', 'class_a_ops_this_month', 'class_a_used_pct', 'limits_enabled',
      'storage_bytes', 'storage_gb', 'storage_limit_bytes', 'storage_used_pct',
    ])
    expect(body.data).toMatchObject({ storage_bytes: 250, class_a_ops_this_month: 4, limits_enabled: buildR2LimitConfig(withVars()).enabled })
  })

  it('answers 401 without a token', async () => {
    expect((await SELF.fetch('https://test.local/api/analytics/r2-usage')).status).toBe(401)
  })
})
