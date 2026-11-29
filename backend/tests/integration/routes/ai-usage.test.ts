import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { seedCompanyAndRecruiter, seedUser, signTestToken, authHeader } from '../../setup/factories'

/**
 * SYN-014. The sidebar's "AI Credits" meter was a constant. GET
 * /api/analytics/ai-usage is the real figure: today's Neuron count against
 * the daily limit. The budget is one counter for every company (SYN-046), so
 * the answer is the same whoever asks.
 */
const todayKey = () => `neurons:daily:${new Date().toISOString().slice(0, 10)}`
type Usage = { data: { used: number; limit: number; enforced: boolean; resets_at: string } }

let token: string
let companyId: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
  await env.KV_CACHE.delete(todayKey())
})

const get = (t: string | null = token) =>
  SELF.fetch('https://test.local/api/analytics/ai-usage', { headers: t ? authHeader(t) : {} })

describe('GET /api/analytics/ai-usage', () => {
  it("happy path: returns today's usage, the configured limit and the reset time", async () => {
    await env.KV_CACHE.put(todayKey(), '3200')
    const res = await get()
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as Usage
    expect(data).toMatchObject({ used: 3200, limit: Number(env.NEURONS_DAILY_LIMIT), enforced: true })
    expect(Date.parse(data.resets_at)).toBeGreaterThan(Date.now())
  })

  it('positive variants: an admin gets it too', async () => {
    const adminId = await seedUser(env.DB, companyId, 'admin')
    const admin = await signTestToken(env.JWT_SECRET, { sub: adminId, company_id: companyId, role: 'admin' })
    expect((await get(admin)).status).toBe(200)
  })

  it('boundaries: usage above the limit is reported as it is', async () => {
    await env.KV_CACHE.put(todayKey(), String(Number(env.NEURONS_DAILY_LIMIT) + 50))
    const { data } = (await (await get()).json()) as Usage
    expect(data.used).toBe(data.limit + 50)
  })

  it('empty: nothing spent today is 0', async () => {
    const { data } = (await (await get()).json()) as Usage
    expect(data.used).toBe(0)
  })

  it('invalid input: a counter that is not a number is 0, not an error', async () => {
    await env.KV_CACHE.put(todayKey(), 'garbage')
    const res = await get()
    expect(res.status).toBe(200)
    expect(((await res.json()) as Usage).data.used).toBe(0)
  })

  it('error contract: 401 without a token, 403 for an interviewer', async () => {
    expect((await get(null)).status).toBe(401)
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await get(interviewer)).status).toBe(403)
  })
})
