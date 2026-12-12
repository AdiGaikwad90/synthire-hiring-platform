import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import { seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader } from '../../setup/factories'

/**
 * SYN-079 — a job saved with an education requirement kept one for ever. The
 * API took one of four values and had no way to say "none stated", and the
 * edit form left an empty field out of the request, so the old value stayed.
 * `null` now clears it; leaving the field out still leaves it as it is. (The
 * minimum years needs no new value: 0 is "no minimum", and the form now sends it.)
 */
let token: string
let companyId: string
let recruiterId: string
let jobId: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  ;({ companyId, recruiterId } = s)
  jobId = (await createJob(env.DB, makeJobData(companyId, recruiterId, { education_requirement: 'masters', min_years_experience: 5 }))).id
  token = await signTestToken(env.JWT_SECRET, { sub: recruiterId, company_id: companyId, role: 'recruiter' })
})

const patch = (body: unknown, t = token) =>
  SELF.fetch(`https://test.local/api/jobs/${jobId}`, { method: 'PATCH', headers: { ...authHeader(t), 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const stored = () =>
  env.DB.prepare('SELECT education_requirement, min_years_experience, title FROM jobs WHERE id = ?').bind(jobId)
    .first<{ education_requirement: string | null; min_years_experience: number | null; title: string }>()

describe('PATCH /api/jobs/:id — clearing the education requirement', () => {
  it('happy path: null clears the education requirement', async () => {
    expect((await patch({ education_requirement: null })).status).toBe(200)
    expect((await stored())?.education_requirement).toBeNull()
  })

  it('positive variant: 0 clears the minimum years, as the form sends it', async () => {
    expect((await patch({ min_years_experience: 0 })).status).toBe(200)
    expect((await stored())?.min_years_experience).toBe(0)
  })

  it('positive variant: GET shows the cleared requirement', async () => {
    await patch({ education_requirement: null })
    const res = await SELF.fetch(`https://test.local/api/jobs/${jobId}`, { headers: authHeader(token) })
    const { data } = (await res.json()) as { data: { education_requirement: unknown } }
    expect(data.education_requirement ?? null).toBeNull()
  })

  it('boundary: leaving the fields out leaves them as they are', async () => {
    expect((await patch({ title: 'Renamed' })).status).toBe(200)
    expect(await stored()).toEqual({ education_requirement: 'masters', min_years_experience: 5, title: 'Renamed' })
  })

  it('invalid: an unknown value is refused and nothing changes', async () => {
    for (const body of [{ education_requirement: 'diploma' }, { education_requirement: '' }, { min_years_experience: -1 }, { min_years_experience: null }]) {
      expect((await patch(body)).status, JSON.stringify(body)).toBe(422)
    }
    expect(await stored()).toMatchObject({ education_requirement: 'masters', min_years_experience: 5 })
  })

  it('error contract: another company cannot clear them', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const t = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await patch({ education_requirement: null }, t)).status).toBe(404)
    expect((await stored())?.education_requirement).toBe('masters')
  })
})
