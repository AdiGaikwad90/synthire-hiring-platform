import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { seedCompanyAndRecruiter, seedUser, signTestToken, authHeader, setNeuronsUsedToday } from '../../setup/factories'

/**
 * SYN-014. The sidebar's "AI Credits" meter was a constant. GET
 * /api/analytics/ai-usage is the real figure. Since SYN-046 it is the asking
 * company's own count against its own allowance — the budget used to be one
 * counter for every company.
 */
type Usage = { data: { used: number; limit: number; enforced: boolean; exhausted: boolean; limited_by: 'company' | 'service' | null; resets_at: string } }

const COMPANY_LIMIT = Math.floor(Number(env.NEURONS_DAILY_LIMIT) / 2)

let token: string
let companyId: string
const seeded: string[] = []
/** Seeds a company's usage, and remembers to clear it: usage also counts towards the service-wide cap. */
async function used(company: string, neurons: number) {
  seeded.push(company)
  await setNeuronsUsedToday(env.DB, company, neurons)
}

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
})
afterEach(async () => {
  for (const company of seeded.splice(0)) await setNeuronsUsedToday(env.DB, company, 0)
})

const get = (t: string | null = token) =>
  SELF.fetch('https://test.local/api/analytics/ai-usage', { headers: t ? authHeader(t) : {} })
const usage = async (t: string | null = token) => ((await (await get(t)).json()) as Usage).data

describe('GET /api/analytics/ai-usage', () => {
  it("happy path: returns the company's usage today, its allowance and the reset time", async () => {
    await used(companyId, 3200)
    const res = await get()
    expect(res.status).toBe(200)
    const { data } = (await res.json()) as Usage
    expect(data).toMatchObject({ used: 3200, limit: COMPANY_LIMIT, enforced: true, exhausted: false, limited_by: null })
    expect(Date.parse(data.resets_at)).toBeGreaterThan(Date.now())
  })

  it('positive variants: an admin gets it too', async () => {
    const adminId = await seedUser(env.DB, companyId, 'admin')
    const admin = await signTestToken(env.JWT_SECRET, { sub: adminId, company_id: companyId, role: 'admin' })
    expect((await get(admin)).status).toBe(200)
  })

  it('shows a company its own usage only — another company\'s uploads are not in it (SYN-046)', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    await used(other.companyId, 4000)
    await used(companyId, 300)
    expect(await usage()).toMatchObject({ used: 300, exhausted: false })

    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect(await usage(otherToken)).toMatchObject({ used: 4000 })
  })

  it('boundaries: at its allowance a company is exhausted, limited by its own limit; above it the count is reported as it is', async () => {
    await used(companyId, COMPANY_LIMIT)
    expect(await usage()).toMatchObject({ used: COMPANY_LIMIT, exhausted: true, limited_by: 'company' })

    await used(companyId, COMPANY_LIMIT + 50)
    expect((await usage()).used).toBe(COMPANY_LIMIT + 50)
  })

  it('says when the service-wide cap, not the company, is what stops a resume', async () => {
    const a = await seedCompanyAndRecruiter(env.DB)
    const b = await seedCompanyAndRecruiter(env.DB)
    await used(a.companyId, COMPANY_LIMIT)
    await used(b.companyId, COMPANY_LIMIT)
    expect(await usage()).toMatchObject({ used: 0, exhausted: true, limited_by: 'service' })
  })

  it('empty: nothing spent today is 0', async () => {
    expect((await usage()).used).toBe(0)
  })

  it('error contract: 401 without a token, 403 for an interviewer', async () => {
    expect((await get(null)).status).toBe(401)
    const interviewerId = await seedUser(env.DB, companyId, 'interviewer')
    const interviewer = await signTestToken(env.JWT_SECRET, { sub: interviewerId, company_id: companyId, role: 'interviewer' })
    expect((await get(interviewer)).status).toBe(403)
  })
})
