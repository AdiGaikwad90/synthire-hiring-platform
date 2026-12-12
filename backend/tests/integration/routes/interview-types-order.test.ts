import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { seedCompanyAndRecruiter, signTestToken, authHeader } from '../../setup/factories'

/**
 * SYN-074 — Settings → Interview rounds moves a round by writing `position`
 * through `PATCH /api/interview-types/:id`, then reads the list again. Rounds
 * created at once can share a position, so the list breaks ties by creation
 * time, then id: the order on screen, which the move is computed from, must be
 * the same on every read.
 */
let token: string

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
})

const api = (path: string, init: RequestInit = {}) =>
  SELF.fetch(`https://test.local${path}`, { ...init, headers: { ...authHeader(token), 'Content-Type': 'application/json' } })
const create = async (name: string, position: number) =>
  ((await (await api('/api/interview-types', { method: 'POST', body: JSON.stringify({ name, position }) })).json()) as { data: { id: string } }).data.id
const names = async () =>
  ((await (await api('/api/interview-types')).json()) as { data: { name: string }[] }).data.map((r) => r.name)

describe('GET /api/interview-types — order', () => {
  it('happy path: by position', async () => {
    await create('Second', 1)
    await create('First', 0)
    expect(await names()).toEqual(['First', 'Second'])
  })

  it('boundary: rounds that share a position come in the order they were created', async () => {
    // Inserted newest first, so the table's own row order is the wrong one.
    const b = await create('Newer', 0)
    const a = await create('Older', 0)
    await env.DB.prepare(`UPDATE interview_types SET created_at = '2026-01-01 00:00:00' WHERE id = ?`).bind(a).run()
    await env.DB.prepare(`UPDATE interview_types SET created_at = '2026-01-02 00:00:00' WHERE id = ?`).bind(b).run()
    expect(await names()).toEqual(['Older', 'Newer'])
  })

  it('positive variant: a move written with PATCH position is the new order', async () => {
    const a = await create('A', 0)
    const b = await create('B', 1)
    for (const [id, position] of [[b, 0], [a, 1]] as const) {
      expect((await api(`/api/interview-types/${id}`, { method: 'PATCH', body: JSON.stringify({ position }) })).status).toBe(200)
    }
    expect(await names()).toEqual(['B', 'A'])
  })
})
