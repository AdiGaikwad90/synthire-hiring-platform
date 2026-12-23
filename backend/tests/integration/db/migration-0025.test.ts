import { describe, it, expect } from 'vitest'
import { env } from 'cloudflare:test'
import { seedCompany, seedUser } from '../../setup/factories'

/**
 * Migration 0025 adds users.status / removed_at and makes each company's oldest
 * recruiter its admin (C6). The test applies the migration's UPDATE again to rows
 * shaped like production's: the ALTERs already ran in beforeAll.
 */

async function runBackfill() {
  const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0025'))!
  for (const q of migration.queries.filter((q) => /^\s*UPDATE/i.test(q))) await env.DB.prepare(q).run()
}

async function roles(companyId: string) {
  const { results } = await env.DB.prepare('SELECT id, role FROM users WHERE company_id = ?').bind(companyId).all<{ id: string; role: string }>()
  return Object.fromEntries(results.map((r) => [r.id, r.role]))
}

describe('migration 0025 — the first admin of each company', () => {
  it('a company with one recruiter: that recruiter is the admin', async () => {
    const c = await seedCompany(env.DB)
    const r = await seedUser(env.DB, c, 'recruiter')
    await runBackfill()
    expect(await roles(c)).toEqual({ [r]: 'admin' })
  })

  it('a company with three recruiters: only the oldest (created_at) becomes admin; the two others stay recruiters', async () => {
    const c = await seedCompany(env.DB)
    const mid = await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-02-01 10:00:00' })
    const oldest = await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-01-01 10:00:00' })
    const newest = await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-03-01 10:00:00' })
    await runBackfill()
    expect(await roles(c)).toEqual({ [oldest]: 'admin', [mid]: 'recruiter', [newest]: 'recruiter' })
  })

  it('two recruiters made in the same second: the smaller id becomes admin, and only that one', async () => {
    const c = await seedCompany(env.DB)
    const a = await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-01-01 10:00:00' })
    const b = await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-01-01 10:00:00' })
    const [small, big] = [a, b].sort()
    await runBackfill()
    expect(await roles(c)).toEqual({ [small]: 'admin', [big]: 'recruiter' })
  })

  it('interviewers are never promoted, also when they are older than the recruiter', async () => {
    const c = await seedCompany(env.DB)
    const i = await seedUser(env.DB, c, 'interviewer', { createdAt: '2025-01-01 10:00:00' })
    const r = await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-01-01 10:00:00' })
    await runBackfill()
    expect(await roles(c)).toEqual({ [i]: 'interviewer', [r]: 'admin' })
  })

  it('a company that has an admin already is left as it is', async () => {
    const c = await seedCompany(env.DB)
    const a = await seedUser(env.DB, c, 'admin', { createdAt: '2026-05-01 10:00:00' })
    const r = await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-01-01 10:00:00' })
    await runBackfill()
    expect(await roles(c)).toEqual({ [a]: 'admin', [r]: 'recruiter' })
  })

  it('a company with interviewers only gets no admin', async () => {
    // Not possible in production today (sign-up makes a recruiter); the pre-deploy check of Task 9 looks for it.
    const c = await seedCompany(env.DB)
    const i = await seedUser(env.DB, c, 'interviewer')
    await runBackfill()
    expect(await roles(c)).toEqual({ [i]: 'interviewer' })
  })

  it('running the UPDATE a second time changes no row', async () => {
    const c = await seedCompany(env.DB)
    await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-01-01 10:00:00' })
    await seedUser(env.DB, c, 'recruiter', { createdAt: '2026-02-01 10:00:00' })
    await runBackfill()
    const first = await roles(c)
    await runBackfill()
    expect(await roles(c)).toEqual(first)
    expect(Object.values(first).sort()).toEqual(['admin', 'recruiter'])
  })

  it('companies do not affect each other: each of two companies gets exactly one admin', async () => {
    const c1 = await seedCompany(env.DB)
    const c2 = await seedCompany(env.DB)
    await seedUser(env.DB, c1, 'recruiter')
    await seedUser(env.DB, c1, 'recruiter')
    await seedUser(env.DB, c2, 'recruiter')
    await seedUser(env.DB, c2, 'recruiter')
    await runBackfill()
    for (const c of [c1, c2]) expect(Object.values(await roles(c)).filter((r) => r === 'admin')).toHaveLength(1)
  })

  it('every user is active after the migration, and a status that is not active or removed is refused by the database', async () => {
    const c = await seedCompany(env.DB)
    const u = await seedUser(env.DB, c, 'recruiter')
    const row = await env.DB.prepare('SELECT status, removed_at FROM users WHERE id = ?').bind(u).first()
    expect(row).toEqual({ status: 'active', removed_at: null })
    await expect(env.DB.prepare("UPDATE users SET status = 'banned' WHERE id = ?").bind(u).run()).rejects.toThrow()
    const gone = await seedUser(env.DB, c, 'recruiter', { status: 'removed' })
    expect(await env.DB.prepare('SELECT status FROM users WHERE id = ?').bind(gone).first('status')).toBe('removed')
  })
})
