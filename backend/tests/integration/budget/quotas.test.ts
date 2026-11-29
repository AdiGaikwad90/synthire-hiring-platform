import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { env } from 'cloudflare:test'
import {
  flushUsage,
  readUsage,
  assertQuotaAvailable,
  getQuotaSnapshot,
  buildQuotaConfig,
  utcDay,
  QUOTA_DEFAULTS,
} from '../../../src/services/budget/quotas'
import { meterD1, meterKV, newTally } from '../../../src/services/budget/meters'
import { checkNeuronBudget, deductNeurons, NEURON_COSTS } from '../../../src/services/budget/neurons'
import { d1NeuronLedger, neuronBudgetFor } from '../../../src/db/queries/ai-usage'
import { seedCompanyAndRecruiter } from '../../setup/factories'
import type { Env } from '../../../src/types/bindings'

/**
 * The unit tests cover these against stubs. These cover the half that only a
 * real backend can show: that the SQL upsert actually accumulates, that KV TTLs
 * and value round-tripping behave, and that the metering proxies observe real
 * D1 `meta.rows_read` / `rows_written` rather than a hand-written fixture.
 */

const testEnv = () => env as unknown as Env

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM quota_usage').run()
})

describe('flushUsage — real D1 upsert', () => {
  it('creates today\'s row on first flush', async () => {
    await flushUsage(env.DB, { d1RowsRead: 5, d1RowsWritten: 2, kvReads: 3, kvWrites: 1 })
    const u = await readUsage(env.DB)
    expect(u).toMatchObject({ day: utcDay(), d1_rows_read: 5, d1_rows_written: 2, kv_reads: 3, kv_writes: 1 })
  })

  it('ACCUMULATES across flushes rather than overwriting — the ON CONFLICT clause', async () => {
    await flushUsage(env.DB, { d1RowsRead: 5, d1RowsWritten: 2, kvReads: 3, kvWrites: 1 })
    await flushUsage(env.DB, { d1RowsRead: 10, d1RowsWritten: 1, kvReads: 0, kvWrites: 4 })
    const u = await readUsage(env.DB)
    expect(u).toMatchObject({ d1_rows_read: 15, d1_rows_written: 3, kv_reads: 3, kv_writes: 5 })
  })

  it('is a no-op when every delta is zero, so idle requests cost no write', async () => {
    await flushUsage(env.DB, { d1RowsRead: 0, d1RowsWritten: 0, kvReads: 0, kvWrites: 0 })
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM quota_usage').first<{ n: number }>()
    expect(row?.n).toBe(0)
  })

  it('survives 20 concurrent flushes without losing counts', async () => {
    await Promise.all(
      Array.from({ length: 20 }, () => flushUsage(env.DB, { d1RowsRead: 1, d1RowsWritten: 0, kvReads: 0, kvWrites: 0 })),
    )
    const u = await readUsage(env.DB)
    expect(u.d1_rows_read).toBe(20)
  })
})

describe('assertQuotaAvailable — against real stored usage', () => {
  it('passes when under budget', async () => {
    await flushUsage(env.DB, { d1RowsRead: 1, d1RowsWritten: 1, kvReads: 1, kvWrites: 1 })
    await expect(assertQuotaAvailable(env.DB, buildQuotaConfig(testEnv()))).resolves.toBeUndefined()
  })

  it('throws 503 once real stored KV writes reach the cap', async () => {
    await flushUsage(env.DB, {
      d1RowsRead: 0, d1RowsWritten: 0, kvReads: 0,
      kvWrites: QUOTA_DEFAULTS.kvMaxWritesDaily,
    })
    await expect(assertQuotaAvailable(env.DB, buildQuotaConfig(testEnv())))
      .rejects.toMatchObject({ statusCode: 503 })
  })

  it('reports usage and limits together in the snapshot', async () => {
    await flushUsage(env.DB, { d1RowsRead: 0, d1RowsWritten: 0, kvReads: 0, kvWrites: 450 })
    const snap = await getQuotaSnapshot(env.DB, buildQuotaConfig(testEnv()))
    expect(snap.kv_writes).toBe(450)
    expect(snap.kv_writes_limit).toBe(QUOTA_DEFAULTS.kvMaxWritesDaily)
    expect(snap.kv_writes_pct).toBeCloseTo(50, 0)
    expect(snap.limits_enabled).toBe(true)
  })
})

describe('meters — against real bindings', () => {
  it('observes real rows_written reported by D1', async () => {
    const tally = newTally()
    const db = meterD1(env.DB, tally)
    await db.prepare("INSERT INTO quota_usage (day, kv_writes) VALUES ('2099-01-01', 1)").run()
    expect(tally.d1RowsWritten).toBeGreaterThan(0)
  })

  it('observes real rows_read reported by D1', async () => {
    await flushUsage(env.DB, { d1RowsRead: 1, d1RowsWritten: 0, kvReads: 0, kvWrites: 0 })
    const tally = newTally()
    const db = meterD1(env.DB, tally)
    await db.prepare('SELECT * FROM quota_usage').all()
    expect(tally.d1RowsRead).toBeGreaterThan(0)
  })

  it('counts real KV gets and puts, and the value still round-trips', async () => {
    const tally = newTally()
    const kv = meterKV(env.KV_CACHE, tally)
    await kv.put('meter-test', 'hello')
    const got = await kv.get('meter-test')
    expect(got).toBe('hello')
    expect(tally).toMatchObject({ kvReads: 1, kvWrites: 1 })
  })
})

describe('neuron ledger — against real D1 (SYN-046)', () => {
  let me: string
  let other: string
  const day = () => utcDay()
  const ledger = () => d1NeuronLedger(env.DB)
  const budget = (companyId: string, over: Partial<Env> = {}) => neuronBudgetFor({ ...testEnv(), ...over } as Env, companyId)

  beforeEach(async () => {
    me = (await seedCompanyAndRecruiter(env.DB)).companyId
    other = (await seedCompanyAndRecruiter(env.DB)).companyId
  })
  // Usage counts towards the service-wide cap of every later test.
  afterEach(async () => {
    await env.DB.prepare('DELETE FROM ai_usage WHERE company_id IN (?, ?)').bind(me, other).run()
  })

  it('happy path: deducts and persists a company\'s running total', async () => {
    await deductNeurons(budget(me), 'LLM_PARSE')
    await deductNeurons(budget(me), 'EMBEDDING')
    expect((await ledger().read(day(), me)).company).toBe(NEURON_COSTS.LLM_PARSE + NEURON_COSTS.EMBEDDING)
  })

  it('positive variants: each company has its own count, and the total is their sum', async () => {
    const before = (await ledger().read(day(), me)).total
    await ledger().add(day(), me, 300)
    await ledger().add(day(), other, 700)
    expect(await ledger().read(day(), me)).toEqual({ company: 300, total: before + 1000 })
    expect(await ledger().read(day(), other)).toEqual({ company: 700, total: before + 1000 })
  })

  it('boundaries: another day is another count', async () => {
    await ledger().add('2020-01-01', me, 4999)
    expect((await ledger().read(day(), me)).company).toBe(0)
    expect((await ledger().read('2020-01-01', me)).company).toBe(4999)
    await env.DB.prepare("DELETE FROM ai_usage WHERE day = '2020-01-01'").run()
  })

  it('empty: a company with no row today has used 0', async () => {
    expect((await ledger().read(day(), me)).company).toBe(0)
  })

  // The KV counter read, added and wrote back: two calls at the same moment
  // lost one count. One upsert per call cannot.
  it('concurrency: twenty deductions at the same moment are all counted', async () => {
    await Promise.all(Array.from({ length: 20 }, () => ledger().add(day(), me, 7)))
    expect((await ledger().read(day(), me)).company).toBe(140)
  })

  it('error contract: blocks a company at its own allowance, and only that company', async () => {
    await ledger().add(day(), me, 5000)
    const limits = { NEURONS_DAILY_LIMIT: '100000', NEURONS_COMPANY_DAILY_LIMIT: '5000' }
    await expect(checkNeuronBudget(budget(me, limits), 'LLM_PARSE')).rejects.toMatchObject({ statusCode: 503, scope: 'company' })
    await expect(checkNeuronBudget(budget(other, limits), 'LLM_PARSE')).resolves.toBeUndefined()
  })

  it('error contract: blocks every company once the service-wide cap is reached', async () => {
    const total = (await ledger().read(day(), me)).total
    await ledger().add(day(), other, 600)
    // A cap just under what is now counted, whatever other tests have left behind.
    const limits = { NEURONS_DAILY_LIMIT: String(total + 600), NEURONS_COMPANY_DAILY_LIMIT: String(total + 600) }
    await expect(checkNeuronBudget(budget(me, limits), 'LLM_PARSE')).rejects.toMatchObject({ statusCode: 503, scope: 'service' })
  })

  it('keeps counting while the kill switch is off, so usage stays visible', async () => {
    await ledger().add(day(), me, 999999)
    const off = budget(me, { LLM_LIMITS_ENABLED: 'false' })
    await expect(checkNeuronBudget(off, 'LLM_PARSE')).resolves.toBeUndefined()
    await deductNeurons(off, 'LLM_PARSE')
    expect((await ledger().read(day(), me)).company).toBe(999999 + NEURON_COSTS.LLM_PARSE)
  })

  it('spends no KV write: the counter no longer eats the budget it is next to', async () => {
    const tally = newTally()
    const metered = { ...testEnv(), KV_CACHE: meterKV(env.KV_CACHE, tally) } as Env
    await checkNeuronBudget(neuronBudgetFor(metered, me), 'LLM_PARSE')
    await deductNeurons(neuronBudgetFor(metered, me), 'LLM_PARSE')
    expect(tally).toMatchObject({ kvReads: 0, kvWrites: 0 })
  })
})
