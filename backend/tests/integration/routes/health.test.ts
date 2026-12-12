import { describe, it, expect, afterEach } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, setNeuronsUsedToday } from '../../setup/factories'

/**
 * SYN-057. `/health` reported only whether D1 and KV answered. An operator had
 * to open the analytics pages to see the day's AI usage, and nothing showed how
 * slow the database was. It now also reports the D1 round trip in ms and the
 * Neurons every company together has used today against the service-wide limit
 * — totals only, no company, and no KV write.
 *
 * Invalid input: N/A — GET /health takes no input.
 */
type Health = { ok: boolean; checks: { db: boolean; kv: boolean }; db_ms: number | null; neurons: { used: number; limit: number } | null }

async function health(over: Partial<Env> = {}) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request('https://test.local/health'), { ...env, ...over } as unknown as Env, ctx)
  await waitOnExecutionContext(ctx)
  const text = await res.text()
  return { status: res.status, body: JSON.parse(text) as Health, text }
}

const seeded: string[] = []
const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
afterEach(async () => {
  for (const id of seeded.splice(0)) {
    await setNeuronsUsedToday(env.DB, id, 0)
    await env.DB.prepare('DELETE FROM ai_usage WHERE day = ? AND company_id = ?').bind(yesterday, id).run()
  }
})
async function companyUsing(neurons: number) {
  const { companyId } = await seedCompanyAndRecruiter(env.DB)
  seeded.push(companyId)
  await setNeuronsUsedToday(env.DB, companyId, neurons)
  return companyId
}

describe('GET /health — happy path (SYN-057)', () => {
  it('reports D1 and KV, the D1 round trip and the service-wide Neuron limit, without a login', async () => {
    const res = await health()
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.checks).toEqual({ db: true, kv: true })
    expect(res.body.db_ms).toEqual(expect.any(Number))
    expect(res.body.db_ms).toBeGreaterThanOrEqual(0)
    expect(res.body.neurons!.limit).toBe(10000) // NEURONS_DAILY_LIMIT in wrangler.test.toml
  })

  it("counts every company's Neurons of today together", async () => {
    const before = (await health()).body.neurons!.used
    await companyUsing(300)
    await companyUsing(200)
    expect((await health()).body.neurons!.used).toBe(before + 500)
  })
})

describe('GET /health — no false uptime (SYN-101)', () => {
  // `uptime` was `Date.now()`: the current time, not how long anything had run.
  // A Worker has no process uptime to report, so the field is gone, not renamed.
  it('reports no uptime field', async () => {
    const res = await health()
    expect(res.status).toBe(200)
    expect(Object.keys(res.body)).not.toContain('uptime')
  })
})

describe('GET /health — boundaries and empty (SYN-057)', () => {
  it("does not count yesterday's Neurons", async () => {
    const before = (await health()).body.neurons!.used
    const companyId = await companyUsing(0)
    await env.DB.prepare('INSERT INTO ai_usage (day, company_id, neurons) VALUES (?, ?, ?)').bind(yesterday, companyId, 999).run()
    expect((await health()).body.neurons!.used).toBe(before)
  })

  it('reports the limit the config gives, 0 included', async () => {
    expect((await health({ NEURONS_DAILY_LIMIT: '0' })).body.neurons!.limit).toBe(0)
  })

  it('names no company: totals only', async () => {
    const companyId = await companyUsing(50)
    const res = await health()
    expect(Object.keys(res.body.neurons!).sort()).toEqual(['limit', 'used'])
    expect(res.text).not.toContain(companyId)
  })
})

describe('GET /health — error contract (SYN-057)', () => {
  it('stays healthy with no usage when only the usage read fails', async () => {
    const usageFails = new Proxy(env.DB, {
      get: (target, prop) => prop === 'prepare'
        ? (sql: string) => { if (sql.includes('ai_usage')) throw new Error('ai_usage unreadable'); return target.prepare(sql) }
        : Reflect.get(target, prop).bind?.(target) ?? Reflect.get(target, prop),
    }) as D1Database
    const res = await health({ DB: usageFails })
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.checks.db).toBe(true)
    expect(res.body.db_ms).toEqual(expect.any(Number))
    expect(res.body.neurons).toBeNull()
  })

  it('answers 503 with db false and no latency or usage when D1 fails', async () => {
    const broken = new Proxy(env.DB, {
      get: (target, prop) => (prop === 'prepare' || prop === 'batch' || prop === 'exec')
        ? () => { throw new Error('D1 is down') }
        : Reflect.get(target, prop).bind?.(target) ?? Reflect.get(target, prop),
    }) as D1Database
    const res = await health({ DB: broken })
    expect(res.status).toBe(503)
    expect(res.body.ok).toBe(false)
    expect(res.body.checks.db).toBe(false)
    expect(res.body.db_ms).toBeNull()
    expect(res.body.neurons).toBeNull()
  })
})
