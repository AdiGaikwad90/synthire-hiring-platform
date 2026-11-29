import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { replaceSkillMatches } from '../../../src/db/queries/skill-matches'
import type { Env } from '../../../src/types/bindings'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, signTestToken, authHeader, setNeuronsUsedToday } from '../../setup/factories'

/**
 * SYN-016. Interview questions were "tailored to gaps" in name only — the
 * prompt never saw the job's required skills or the screening's verdicts —
 * and "Regenerate" returned the same cached answer for 7 days.
 *
 * Real D1 and KV (the cache and the Neuron budget live there); the AI binding
 * is a stub that records every prompt (TESTING.md §1).
 */
let token: string
let companyId: string
let jobId: string
let candidateId: string
let prompts: string[]
let reply: unknown

const QUESTIONS = (tag: string) => ({ questions: [{ q: `${tag}: how would you run Spark?`, why: 'Spark is not in the resume' }] })

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  jobId = (await createJob(env.DB, makeJobData(companyId, s.recruiterId, {
    title: 'Senior Data Engineer', required_skills: ['Python', 'Spark', 'Airflow', 'Kafka'], nice_to_have_skills: ['dbt'],
  }))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId, 'Marcus Lee')
  await env.DB.prepare('UPDATE candidates SET technical_skills = ? WHERE id = ?').bind('["Pulumi","AWS","Apache Pulsar","Python"]', candidateId).run()
  await replaceSkillMatches(env.DB, { candidateId, jobId, companyId }, [
    { skill: 'Python', requirement: 'required', verdict: 'evidenced', evidence: 'Built tooling', via: null },
    { skill: 'Spark', requirement: 'required', verdict: 'missing', evidence: null, via: null },
    { skill: 'Airflow', requirement: 'required', verdict: 'missing', evidence: null, via: null },
    { skill: 'Kafka', requirement: 'required', verdict: 'transferable', evidence: null, via: 'Apache Pulsar' },
  ])
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: companyId, role: 'recruiter' })
  prompts = []
  reply = QUESTIONS('first')
  await setNeuronsUsedToday(env.DB, companyId, 0)
})

// A company left at its limit would count towards the service-wide cap of later tests.
afterEach(() => setNeuronsUsedToday(env.DB, companyId, 0))

type Body = { success: boolean; data: { questions: { q: string; why: string }[]; focus: { missing: string[]; unverified: string[] } }; details?: { fieldErrors: Record<string, string[]> } }

async function ask(body?: unknown, opts: { raw?: string; id?: string; token?: string } = {}) {
  const AI = { run: async (_model: string, input: { messages?: { content: string }[] }) => {
    prompts.push((input.messages ?? []).map((m) => m.content).join('\n'))
    return { response: JSON.stringify(reply) }
  } }
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local/api/candidates/${opts.id ?? candidateId}/questions`, {
      method: 'POST',
      headers: { ...authHeader(opts.token ?? token), 'Content-Type': 'application/json' },
      body: opts.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    }),
    { ...env, AI } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json()) as Body }
}

describe('POST /api/candidates/:id/questions — aimed at the gaps (SYN-016)', () => {
  it('happy path: the model is told what the job requires and what the screening found missing', async () => {
    const { status, body } = await ask()
    expect(status).toBe(200)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('Required skills: Python, Spark, Airflow, Kafka')
    expect(prompts[0]).toMatch(/Not found in the resume: Spark, Airflow/)
    expect(prompts[0]).toMatch(/Kafka \(related experience: Apache Pulsar\)/)
    expect(body.data.questions).toEqual(QUESTIONS('first').questions)
  })

  it('happy path: the answer names the gaps the questions are aimed at', async () => {
    expect((await ask()).body.data.focus).toEqual({ missing: ['Spark', 'Airflow'], unverified: ['Kafka'] })
  })

  it('positive variants: a candidate with no skill check still gets questions, with no gaps named', async () => {
    const other = await insertCandidate(env.DB, companyId, jobId, 'Legacy Candidate')
    const { status, body } = await ask(undefined, { id: other })
    expect(status).toBe(200)
    expect(body.data.focus).toEqual({ missing: [], unverified: [] })
    expect(prompts[0]).toMatch(/No skill check is available/)
    expect(prompts[0]).toContain('Required skills: Python, Spark, Airflow, Kafka')
  })

  it('positive variants: a model that answers with plain strings is normalised to {q, why}', async () => {
    reply = { questions: ['Tell me about Spark.'] }
    expect((await ask()).body.data.questions).toEqual([{ q: 'Tell me about Spark.', why: '' }])
  })
})

describe('POST /api/candidates/:id/questions — cache and Regenerate (SYN-016)', () => {
  it('happy path: a second request is served from the cache — no model call, same answer', async () => {
    const first = await ask()
    reply = QUESTIONS('second')
    const again = await ask()
    expect(prompts).toHaveLength(1)
    expect(again.body.data).toEqual(first.body.data)
  })

  it('happy path: { regenerate: true } asks the model again and replaces the cached answer', async () => {
    await ask()
    reply = QUESTIONS('second')
    const regenerated = await ask({ regenerate: true })
    expect(regenerated.status).toBe(200)
    expect(prompts).toHaveLength(2)
    expect(regenerated.body.data.questions[0].q).toMatch(/^second:/)

    // The new answer is what later requests get.
    const later = await ask()
    expect(prompts).toHaveLength(2)
    expect(later.body.data.questions[0].q).toMatch(/^second:/)
  })

  it('positive variants: { regenerate: false } and an empty body both use the cache', async () => {
    await ask()
    await ask({ regenerate: false })
    await ask({})
    expect(prompts).toHaveLength(1)
  })

  it('boundaries: an answer cached before this change (no gaps, old prompt) is not served', async () => {
    await env.KV_CACHE.put(`questions:${candidateId}`, JSON.stringify({ questions: [{ q: 'Why Go?', why: 'old' }] }))
    const { body } = await ask()
    expect(prompts).toHaveLength(1)
    expect(body.data.questions[0].q).toMatch(/^first:/)
    expect(body.data.focus.missing).toEqual(['Spark', 'Airflow'])
  })

  it('boundaries: a cache entry that is not JSON is ignored, not a 500', async () => {
    await env.KV_CACHE.put(`questions:${candidateId}`, '{cut off')
    const { status } = await ask()
    expect(status).toBe(200)
    expect(prompts).toHaveLength(1)
  })

  it('invalid input: a regenerate that is not true or false is refused before any model call', async () => {
    for (const bad of [{ regenerate: 'yes' }, { regenerate: 1 }, { regenerate: null }]) {
      const { status, body } = await ask(bad)
      expect(status, JSON.stringify(bad)).toBe(422)
      expect(body.details?.fieldErrors.regenerate?.[0], JSON.stringify(bad)).toBeTruthy()
    }
    const malformed = await ask(undefined, { raw: '{not json' })
    expect(malformed.status).toBe(422)
    expect(prompts).toHaveLength(0)
  })

  it('error contract: with the AI budget used up, Regenerate answers 503 and keeps the cached questions', async () => {
    await ask()
    await setNeuronsUsedToday(env.DB, companyId, Number(env.NEURONS_DAILY_LIMIT))
    const refused = await ask({ regenerate: true })
    expect(refused.status).toBe(503)
    expect(prompts).toHaveLength(1)

    const cached = await ask()
    expect(cached.status).toBe(200)
    expect(cached.body.data.questions[0].q).toMatch(/^first:/)
  })

  // SYN-059: what the screens must be able to tell the user. Both models answer
  // with something that is not the questions format.
  it('error contract: when no model gives a usable answer, the answer is 503, nothing is cached and the old questions stay', async () => {
    reply = { not: 'questions' } as never
    const first = await ask()
    expect(first.status).toBe(503)
    expect((first.body as unknown as { error: string }).error).toMatch(/exhausted/i)
    expect(prompts.length).toBeGreaterThanOrEqual(2) // primary, then fallback
    expect(await env.KV_CACHE.get(`questions:${candidateId}`)).toBeNull()

    // A good set, then a failed Regenerate: the good set is still served.
    reply = QUESTIONS('first')
    expect((await ask()).status).toBe(200)
    reply = { not: 'questions' } as never
    expect((await ask({ regenerate: true })).status).toBe(503)
    reply = QUESTIONS('second')
    const cached = await ask()
    expect(cached.status).toBe(200)
    expect(cached.body.data.questions[0].q).toMatch(/^first:/)
  })

  it('error contract: another company gets 404 and no model call', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await ask({ regenerate: true }, { token: otherToken })).status).toBe(404)
    expect(prompts).toHaveLength(0)
  })
})
