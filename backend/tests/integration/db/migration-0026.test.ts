import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { seedCompany } from '../../setup/factories'

/**
 * Migration 0026 rebuilds audit_log: no CHECK on action, plus target_type,
 * target_id and detail. Each test puts the OLD table (the DDL of 0019) back,
 * fills it with rows shaped like production's, then runs every query of 0026.
 * Every test ends with the new table in place (it runs the migration), so the
 * tests after it see the real schema.
 */

const migration = (prefix: string) => env.TEST_MIGRATIONS.find((m) => m.name.startsWith(prefix))!

async function putOldTableBack() {
  await env.DB.prepare('DROP TABLE audit_log').run()
  for (const q of migration('0019').queries.filter((q) => /^\s*(CREATE TABLE|CREATE INDEX)/i.test(q))) await env.DB.prepare(q).run()
}
async function runMigration() {
  for (const q of migration('0026').queries) await env.DB.prepare(q).run()
}
const oldRow = (id: string, companyId: string, action: string, actor: string | null, candidate: string, at: string, to: string | null = null) =>
  env.DB.prepare(
    'INSERT INTO audit_log (id, company_id, actor_id, action, candidate_id, job_id, from_stage, to_stage, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, companyId, actor, action, candidate, `job-of-${candidate}`, to ? 'new' : null, to, at).run()

let companyId: string
const COLS = 'id, company_id, actor_id, action, candidate_id, job_id, from_stage, to_stage, created_at'
const snapshot = async () => (await env.DB.prepare(`SELECT ${COLS} FROM audit_log WHERE company_id = ? ORDER BY id`).bind(companyId).all()).results

async function seedOld() {
  await oldRow('backfill-added-c1', companyId, 'candidate_added', null, 'c1', '2026-11-01T09:00:00.000Z')
  await oldRow('backfill-stage-c1', companyId, 'stage_changed', null, 'c1', '2026-11-02T10:00:00.000Z', 'shortlisted')
  await oldRow('a-stage', companyId, 'stage_changed', 'user-1', 'c2', '2026-11-03T10:00:00.000Z', 'rejected')
  await oldRow('a-sched', companyId, 'interview_scheduled', 'user-1', 'c2', '2026-11-04T10:00:00.000Z')
  await oldRow('a-feedback', companyId, 'feedback_submitted', 'user-2', 'c2', '2026-11-05T10:00:00.000Z')
  // A deleted candidate's row: no candidate row exists for 'c-gone' any more.
  await oldRow('a-deleted', companyId, 'candidate_deleted', 'user-1', 'c-gone', '2026-11-06T10:00:00.000Z')
}

beforeEach(async () => {
  companyId = await seedCompany(env.DB)
  await putOldTableBack()
  await seedOld()
})

describe('migration 0026 — the audit log is rebuilt', () => {
  it('keeps every row: the same ids, actors, actions, stages and times, in the same number', async () => {
    const before = await snapshot()
    expect(before).toHaveLength(6)
    await runMigration()
    expect(await snapshot()).toEqual(before)
  })

  it('gives each old row the target candidate', async () => {
    await runMigration()
    const { results } = await env.DB.prepare('SELECT candidate_id, target_type, target_id, detail FROM audit_log WHERE company_id = ?').bind(companyId)
      .all<{ candidate_id: string; target_type: string; target_id: string; detail: string | null }>()
    expect(results).toHaveLength(6)
    for (const r of results) expect(r, r.candidate_id).toMatchObject({ target_type: 'candidate', target_id: r.candidate_id, detail: null })
  })

  it('accepts an action the old CHECK refused', async () => {
    await expect(env.DB.prepare(
      "INSERT INTO audit_log (id, company_id, action, created_at) VALUES ('x-old', ?, 'role_changed', '2026-12-01T00:00:00.000Z')",
    ).bind(companyId).run()).rejects.toThrow(/CHECK/)
    await runMigration()
    await env.DB.prepare(
      "INSERT INTO audit_log (id, company_id, action, target_type, target_id, detail, created_at) VALUES ('x-new', ?, 'role_changed', 'user', 'u1', '{}', '2026-12-01T00:00:00.000Z')",
    ).bind(companyId).run()
    expect(await env.DB.prepare("SELECT action FROM audit_log WHERE id = 'x-new'").first('action')).toBe('role_changed')
  })

  it('has the index on (company_id, created_at)', async () => {
    await runMigration()
    const { results } = await env.DB.prepare("PRAGMA index_list('audit_log')").all<{ name: string }>()
    expect(results.map((r) => r.name)).toContain('idx_audit_log_company_time')
    const cols = (await env.DB.prepare("PRAGMA index_info('idx_audit_log_company_time')").all<{ name: string }>()).results.map((r) => r.name)
    expect(cols).toEqual(['company_id', 'created_at'])
  })

  it("a company's rows still go when the company is deleted", async () => {
    await runMigration()
    const other = await seedCompany(env.DB)
    await env.DB.prepare("INSERT INTO audit_log (id, company_id, action, created_at) VALUES ('other-row', ?, 'job_created', '2026-12-01T00:00:00.000Z')").bind(other).run()
    await env.DB.prepare('DELETE FROM companies WHERE id = ?').bind(companyId).run()
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ?').bind(companyId).first('n')).toBe(0)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ?').bind(other).first('n')).toBe(1)
  })
})
