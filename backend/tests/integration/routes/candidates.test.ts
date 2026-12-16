import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { createJob } from '../../../src/db/queries/jobs'
import { updateCandidateScores } from '../../../src/db/queries/candidates'
import { replaceSkillMatches } from '../../../src/db/queries/skill-matches'
import { seedCompanyAndRecruiter, makeJobData, insertCandidate, signTestToken, authHeader } from '../../setup/factories'

let companyId: string
let jobId: string
let candidateId: string
let token: string

const ATTRIBUTION = {
  version: 1,
  contributions: { skills: 20.5, experience: 15.25, education: 8, achievements: 9.75, semantic: 18 },
  importances: { skills: 80, experience: 70, education: 50, achievements: 60 },
  llmWeight: 0.7, semanticWeight: 0.3,
  subDimensions: { skills: { technical: 80 }, experience: {}, education: {}, achievements: {} },
}

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  jobId = (await createJob(env.DB, makeJobData(companyId, s.recruiterId, { required_skills: ['Go'] }))).id
  candidateId = await insertCandidate(env.DB, companyId, jobId)
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: companyId, role: 'recruiter' })
})

const get = (id: string, t = token) => SELF.fetch(`https://test.local/api/candidates/${id}`, { headers: authHeader(t) })

describe('GET /api/candidates/:id — skill matches and attribution', () => {
  it('returns skill_matches and the parsed score_attribution snapshot', async () => {
    await updateCandidateScores(env.DB, candidateId, {
      overall_score: 72, semantic_score: 60, skills_score: 80, experience_score: 70,
      education_score: 50, achievements_score: 60, ai_analysis: '{"summary":"x"}',
      score_attribution: JSON.stringify(ATTRIBUTION), skill_matches: [],
    }, 'workers-ai')
    await replaceSkillMatches(env.DB, { candidateId, jobId, companyId }, [
      { skill: 'Go', requirement: 'required', verdict: 'evidenced', evidence: 'Wrote Go services', via: null },
    ])

    const res = await get(candidateId)
    expect(res.status).toBe(200)
    const body = await res.json() as { data: { skill_matches: unknown[]; score_attribution: unknown } }
    expect(body.data.skill_matches).toEqual([
      { skill: 'Go', requirement: 'required', verdict: 'evidenced', evidence: 'Wrote Go services', via: null },
    ])
    expect(body.data.score_attribution).toEqual(ATTRIBUTION)
  })

  it('keeps the stored snapshot when the job\'s weights are edited after scoring', async () => {
    await updateCandidateScores(env.DB, candidateId, {
      overall_score: 72, semantic_score: 60, skills_score: 80, experience_score: 70,
      education_score: 50, achievements_score: 60, ai_analysis: '{}',
      score_attribution: JSON.stringify(ATTRIBUTION), skill_matches: [],
    }, 'workers-ai')
    await env.DB.prepare('UPDATE jobs SET scoring_weights = ? WHERE id = ?')
      .bind(JSON.stringify({ skills: { importance: 0, sub_dimensions: {} } }), jobId).run()

    const body = await (await get(candidateId)).json() as { data: { score_attribution: typeof ATTRIBUTION } }
    expect(body.data.score_attribution.importances.skills).toBe(80)
  })

  it('returns empty skill_matches and null attribution for a candidate scored before this shipped', async () => {
    const body = await (await get(candidateId)).json() as { data: { skill_matches: unknown[]; score_attribution: unknown } }
    expect(body.data.skill_matches).toEqual([])
    expect(body.data.score_attribution).toBeNull()
  })

  it('returns null attribution, not a 500, when the stored JSON is corrupt', async () => {
    await env.DB.prepare('UPDATE candidates SET score_attribution = ? WHERE id = ?').bind('{not json', candidateId).run()
    const res = await get(candidateId)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { score_attribution: unknown } }).data.score_attribution).toBeNull()
  })

  it('404s for another company and leaks no skill rows', async () => {
    await replaceSkillMatches(env.DB, { candidateId, jobId, companyId }, [
      { skill: 'Go', requirement: 'required', verdict: 'evidenced', evidence: null, via: null },
    ])
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId })
    expect((await get(candidateId, otherToken)).status).toBe(404)
  })
})

/**
 * SYN-006. The Candidates page offered "Applied" (`applied`) and
 * "Interviewing" (`interviewing`) as stage filters. Neither is a stage the
 * app stores, and the list endpoint accepted ANY string for `status`, so the
 * filter came back empty without a word — 0 cards while 14 candidates sat in
 * `new`. The endpoint now only accepts real stages.
 */
describe('GET /api/candidates?status= — stage filter', () => {
  const STAGES = ['new', 'shortlisted', 'scheduled', 'inprogress', 'feedback', 'hired', 'rejected'] as const
  type Item = { id: string; status: string }

  const list = (query: string, t: string | null = token) =>
    SELF.fetch(`https://test.local/api/candidates${query}`, { headers: t ? authHeader(t) : {} })
  const items = async (res: Response) => ((await res.json()) as { data: { items: Item[] } }).data.items
  const setStage = (id: string, status: string) =>
    env.DB.prepare('UPDATE candidates SET status = ? WHERE id = ?').bind(status, id).run()

  /** One candidate per stage, on top of the `new` one from beforeEach. */
  async function seedOnePerStage() {
    const byStage: Record<string, string> = {}
    for (const stage of STAGES) {
      byStage[stage] = await insertCandidate(env.DB, companyId, jobId, `In ${stage}`)
      await setStage(byStage[stage], stage)
    }
    return byStage
  }

  it('happy path: returns exactly the candidates in the requested stage', async () => {
    const byStage = await seedOnePerStage()
    const res = await list('?status=shortlisted')
    expect(res.status).toBe(200)
    expect((await items(res)).map((c) => c.id)).toEqual([byStage.shortlisted])
  })

  it('positive variants: every real stage is accepted and filters to itself', async () => {
    const byStage = await seedOnePerStage()
    for (const stage of STAGES) {
      const res = await list(`?status=${stage}`)
      expect(res.status, stage).toBe(200)
      const got = await items(res)
      expect(got.every((c) => c.status === stage), `${stage} must only return ${stage}`).toBe(true)
      expect(got.map((c) => c.id), stage).toContain(byStage[stage])
    }
  })

  it('positive variants: no status returns every stage', async () => {
    await seedOnePerStage()
    const got = await items(await list('?limit=50'))
    expect(new Set(got.map((c) => c.status))).toEqual(new Set(STAGES))
    expect(got).toHaveLength(STAGES.length + 1)
  })

  it('empty: a real stage nobody is in returns an empty list, not an error', async () => {
    const res = await list('?status=hired')
    expect(res.status).toBe(200)
    expect(await items(res)).toEqual([])
  })

  it('invalid input: a stage that does not exist is refused with field detail', async () => {
    // Includes the two the UI used to send, a wrong-case value and a hostile one.
    for (const bad of ['applied', 'interviewing', 'New', 'shortlisted ', "new' OR '1'='1", '']) {
      const res = await list(`?status=${encodeURIComponent(bad)}`)
      expect(res.status, `"${bad}" must be refused`).toBe(422)
      const body = (await res.json()) as { success: boolean; details: { fieldErrors: Record<string, string[]> } }
      expect(body.success).toBe(false)
      expect(body.details.fieldErrors.status?.[0], `"${bad}"`).toBeTruthy()
    }
  })

  it('error contract: 401 without a token, and another company sees none of these candidates', async () => {
    await seedOnePerStage()
    expect((await list('?status=new', null)).status).toBe(401)

    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    const res = await list('?status=new', otherToken)
    expect(res.status).toBe(200)
    expect(await items(res)).toEqual([])
  })
})

/**
 * SYN-070. Every candidate screen showed one page of 20 and never asked for
 * more, so a job's 21st candidate could not be reached. The screens now load
 * every page, which needs three things from this endpoint: pages that never
 * repeat or skip a row, a total that counts everything, and rows light enough
 * to load by the hundred.
 */
describe('GET /api/candidates — paging through the whole list (SYN-070)', () => {
  type Row = Record<string, unknown> & { id: string }
  type Page = { data: { items: Row[]; pagination: { total: number; page: number; limit: number } } }

  const page = async (query: string) => {
    const res = await SELF.fetch(`https://test.local/api/candidates${query}`, { headers: authHeader(token) })
    return { status: res.status, body: (await res.json()) as Page }
  }

  /** `n` more candidates on the job, all with the same score and the same creation time. */
  async function seedTied(n: number) {
    const ids = [candidateId]
    for (let i = 0; i < n; i++) ids.push(await insertCandidate(env.DB, companyId, jobId))
    await env.DB.prepare("UPDATE candidates SET overall_score = 70, created_at = '2026-01-01 00:00:00' WHERE job_id = ?").bind(jobId).run()
    return ids
  }

  it('happy path: walking the pages returns every candidate exactly once', async () => {
    const ids = await seedTied(24) // 25 in all
    const seen: string[] = []
    for (const p of [1, 2, 3]) {
      const { status, body } = await page(`?job_id=${jobId}&limit=10&page=${p}`)
      expect(status).toBe(200)
      expect(body.data.pagination.total).toBe(25)
      seen.push(...body.data.items.map((c) => c.id))
    }
    expect(seen).toHaveLength(25)
    expect(new Set(seen)).toEqual(new Set(ids))
  })

  it('boundaries: rows that tie on score and time come back in id order, whatever order they are stored in', async () => {
    // Without a last sort key the order of tied rows is whatever the storage
    // gives, and may differ from one page request to the next. Moving the first
    // row to the end of the table makes storage order and id order disagree.
    const ids = await seedTied(3)
    await env.DB.prepare('UPDATE candidates SET rowid = rowid + 100000 WHERE id = ?').bind(ids[0]).run()

    const { body } = await page(`?job_id=${jobId}`)
    expect(body.data.items.map((c) => c.id)).toEqual([...ids].sort())
  })

  it('boundaries: the default page is 20, 200 is the largest page, and the total counts everything', async () => {
    await seedTied(20) // 21 in all
    const byDefault = await page(`?job_id=${jobId}`)
    expect(byDefault.body.data.items).toHaveLength(20)
    expect(byDefault.body.data.pagination.total).toBe(21)

    const largest = await page(`?job_id=${jobId}&limit=200`)
    expect(largest.status).toBe(200)
    expect(largest.body.data.items).toHaveLength(21)
  })

  it('empty: a page past the end is empty and still reports the total', async () => {
    const { status, body } = await page(`?job_id=${jobId}&page=5`)
    expect(status).toBe(200)
    expect(body.data.items).toEqual([])
    expect(body.data.pagination.total).toBe(1)
  })

  it('invalid input: a page size over 200, page 0 and a page that is not a number are refused', async () => {
    for (const bad of ['limit=201', 'page=0', 'page=abc', 'limit=1.5']) {
      const res = await SELF.fetch(`https://test.local/api/candidates?${bad}`, { headers: authHeader(token) })
      expect(res.status, bad).toBe(422)
      const body = (await res.json()) as { success: boolean; details: { fieldErrors: Record<string, string[]> } }
      expect(body.details.fieldErrors[bad.split('=')[0]]?.[0], bad).toBeTruthy()
    }
  })

  it('positive variants: a list row carries what lists show and none of the resume detail', async () => {
    await env.DB.prepare(
      `UPDATE candidates SET email = 'dana@example.com', location = 'Pune', technical_skills = '["Go","SQL"]',
              parsed_resume = '{"name":"Dana"}', professional_experience = '[{"company":"X"}]',
              education_details = '[{"degree":"BSc"}]', certifications = '["AWS"]', achievements = '["Award"]',
              ai_analysis = '{"summary":"x"}', score_attribution = ?, overall_score = 72, skills_score = 80
        WHERE id = ?`,
    ).bind(JSON.stringify(ATTRIBUTION), candidateId).run()

    const row = (await page(`?job_id=${jobId}`)).body.data.items[0]
    expect(row).toMatchObject({
      id: candidateId, job_id: jobId, email: 'dana@example.com', location: 'Pune',
      technical_skills: ['Go', 'SQL'], overall_score: 72, skills_score: 80,
      status: 'new', processing_status: 'complete',
    })
    expect(row.created_at).toBeTruthy()
    for (const heavy of ['parsed_resume', 'professional_experience', 'education_details', 'certifications', 'achievements', 'ai_analysis', 'score_attribution']) {
      expect(row, `${heavy} belongs to the candidate page, not to a list row`).not.toHaveProperty(heavy)
    }

    // The candidate page still gets all of it.
    const detail = ((await (await get(candidateId)).json()) as { data: Record<string, unknown> }).data
    expect(detail.professional_experience).toEqual([{ company: 'X' }])
    expect(detail.score_attribution).toEqual(ATTRIBUTION)
  })

  it('positive variants: a list row carries the years worked and the highest degree, read from the resume (SYN-112)', async () => {
    await env.DB.prepare(
      `UPDATE candidates SET professional_experience = ?, education_details = ? WHERE id = ?`,
    ).bind(
      JSON.stringify([{ company: 'X', role: 'Dev', from: 'Jan 2015', to: 'Dec 2018' }, { company: 'Y', role: 'Lead', from: 'Mar 2019', to: 'Feb 2021' }]),
      JSON.stringify([{ school: 'U', degree: 'B.Sc.', field: 'CS', year: '2014' }, { school: 'V', degree: 'M.S.', field: 'CS', year: '2016' }]),
      candidateId,
    ).run()
    const row = (await page(`?job_id=${jobId}`)).body.data.items[0]
    expect(row).toMatchObject({ years_experience: 6, highest_degree: 'masters' })
  })

  it('empty: a list row of a resume with no dates and no degree says null, not 0', async () => {
    await env.DB.prepare(`UPDATE candidates SET professional_experience = '[]', education_details = '{not json' WHERE id = ?`).bind(candidateId).run()
    const row = (await page(`?job_id=${jobId}`)).body.data.items[0]
    expect(row).toMatchObject({ years_experience: null, highest_degree: null })
  })

  it('invalid input: a list row with unreadable stored skills lists no skills instead of failing', async () => {
    await env.DB.prepare("UPDATE candidates SET technical_skills = '{not json' WHERE id = ?").bind(candidateId).run()
    const { status, body } = await page(`?job_id=${jobId}`)
    expect(status).toBe(200)
    expect(body.data.items[0].technical_skills).toEqual([])
  })

  // Error contract (401, other company) is covered by the stage-filter block above and by role-scoping.test.ts.
})

/**
 * SYN-011. The dashboard's insight card asks for "strong candidates still in
 * New" as `?status=new&min_score=80&limit=3` and prints the total and the
 * first rows. These pin what it relies on; the filters existed before.
 */
describe('GET /api/candidates?status=&min_score= — strong candidates in a stage (SYN-011)', () => {
  type Body = { data: { items: { id: string; overall_score: number | null }[]; pagination: { total: number } } }
  const list = async (query: string, t = token) => {
    const res = await SELF.fetch(`https://test.local/api/candidates${query}`, { headers: authHeader(t) })
    return { status: res.status, body: (await res.json()) as Body }
  }
  const add = async (score: number | null, status = 'new') => {
    const id = await insertCandidate(env.DB, companyId, jobId)
    await env.DB.prepare('UPDATE candidates SET overall_score = ?, status = ? WHERE id = ?').bind(score, status, id).run()
    return id
  }

  it('happy path: returns the stage\'s candidates at or above the score, highest first, and counts all of them', async () => {
    const [a, b, c, d] = [await add(95), await add(91), await add(88), await add(84)]
    await add(60)
    const { status, body } = await list('?status=new&min_score=80&limit=3')
    expect(status).toBe(200)
    expect(body.data.items.map((x) => x.id)).toEqual([a, b, c])
    expect(body.data.pagination.total).toBe(4)
    expect(body.data.items.map((x) => x.id)).not.toContain(d)
  })

  it('positive variants: a strong candidate in another stage is not counted', async () => {
    const inNew = await add(90)
    await add(99, 'shortlisted')
    const { body } = await list('?status=new&min_score=80')
    expect(body.data.items.map((x) => x.id)).toEqual([inNew])
  })

  it('boundaries: the score itself is included, just below is not', async () => {
    const at = await add(80)
    await add(79.9)
    expect((await list('?status=new&min_score=80')).body.data.items.map((x) => x.id)).toEqual([at])
  })

  it('empty: unscored candidates never qualify, and no match is an empty list with total 0', async () => {
    await add(null) // plus the unscored one from beforeEach
    const { body } = await list('?status=new&min_score=80')
    expect(body.data).toMatchObject({ items: [], pagination: { total: 0 } })
  })

  it('invalid input: a score that is not a number is refused with field detail', async () => {
    const res = await SELF.fetch('https://test.local/api/candidates?status=new&min_score=high', { headers: authHeader(token) })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { details: { fieldErrors: Record<string, string[]> } }
    expect(body.details.fieldErrors.min_score?.[0]).toBeTruthy()
  })

  it('error contract: another company gets none of these candidates', async () => {
    await add(95)
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await list('?status=new&min_score=80', otherToken)).body.data).toMatchObject({ items: [], pagination: { total: 0 } })
  })
})

/**
 * SYN-013. The activity feed and the time-to-hire figure both read
 * `updated_at` as "when the candidate last moved". Saving the stage a
 * candidate is already in — dropping a pipeline card on its own column,
 * clicking Shortlist twice — used to bump it, so a move made a week ago read
 * "moved to Shortlisted · Just now".
 */
describe('PATCH /api/candidates/:id — the same stage is not a move (SYN-013)', () => {
  const patch = (status: string, t = token) =>
    SELF.fetch(`https://test.local/api/candidates/${candidateId}`, {
      method: 'PATCH', headers: { ...authHeader(t), 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
    })
  const stored = () =>
    env.DB.prepare('SELECT status, updated_at FROM candidates WHERE id = ?').bind(candidateId).first<{ status: string; updated_at: string }>()
  const setRow = (status: string, updated_at: string) =>
    env.DB.prepare('UPDATE candidates SET status = ?, updated_at = ? WHERE id = ?').bind(status, updated_at, candidateId).run()
  const LAST_WEEK = '2026-01-01T09:00:00.000Z'

  it('happy path: a real change of stage is saved and dated now', async () => {
    await setRow('new', LAST_WEEK)
    const res = await patch('shortlisted')
    expect(res.status).toBe(200)
    const row = await stored()
    expect(row?.status).toBe('shortlisted')
    expect(Date.parse(row!.updated_at)).toBeGreaterThan(Date.parse(LAST_WEEK))
  })

  it('boundaries: saving the stage the candidate is already in answers 200 with the candidate and changes nothing', async () => {
    await setRow('shortlisted', LAST_WEEK)
    const res = await patch('shortlisted')
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { id: string; status: string } }).data).toMatchObject({ id: candidateId, status: 'shortlisted' })
    expect(await stored()).toEqual({ status: 'shortlisted', updated_at: LAST_WEEK })
  })

  it('positive variants: the same holds in New, and the next real move is dated', async () => {
    await setRow('new', LAST_WEEK)
    await patch('new')
    expect((await stored())?.updated_at).toBe(LAST_WEEK)
    await patch('rejected')
    expect((await stored())?.updated_at).not.toBe(LAST_WEEK)
  })

  // Invalid stage (422), unprocessed row (409), other company (404) and interviewer (403):
  // covered by role-scoping.test.ts and failed-uploads.test.ts.
})

describe('GET /api/candidates?search= — find a candidate by name or email (SYN-022)', () => {
  type Item = { id: string; name: string; job_id: string }
  type Page = { items: Item[]; pagination: { total: number; has_more: boolean } }

  const search = (term: string, extra = '', t: string | null = token) =>
    SELF.fetch(`https://test.local/api/candidates?search=${encodeURIComponent(term)}${extra}`, { headers: t ? authHeader(t) : {} })
  const page = async (res: Response) => ((await res.json()) as { data: Page }).data
  const names = async (res: Response) => (await page(res)).items.map((c) => c.name).sort()
  const setEmail = (id: string, email: string) =>
    env.DB.prepare('UPDATE candidates SET email = ? WHERE id = ?').bind(email, id).run()

  let marcus: string
  let priya: string

  beforeEach(async () => {
    marcus = await insertCandidate(env.DB, companyId, jobId, 'Marcus Lee')
    priya = await insertCandidate(env.DB, companyId, jobId, 'Priya Raman')
    await setEmail(marcus, 'marcus.lee@example.com')
    await setEmail(priya, 'priya@example.org')
  })

  it('happy path: finds a candidate by part of the name, whatever the case, with the job on the row', async () => {
    const res = await search('marc')
    expect(res.status).toBe(200)
    const body = await page(res)
    expect(body.items.map((c) => c.id)).toEqual([marcus])
    expect(body.items[0].job_id).toBe(jobId)
    expect(body.pagination.total).toBe(1)
  })

  it('positive variants: matches the email, the middle of a name, and narrows with job_id', async () => {
    expect(await names(await search('example.org'))).toEqual(['Priya Raman'])
    expect(await names(await search('Raman'))).toEqual(['Priya Raman'])

    // A second job in the same company.
    const recruiter = await env.DB.prepare('SELECT id FROM users WHERE company_id = ? LIMIT 1').bind(companyId).first<{ id: string }>()
    const otherJob = (await createJob(env.DB, makeJobData(companyId, recruiter!.id))).id
    await insertCandidate(env.DB, companyId, otherJob, 'Marcus Aurelius')
    expect(await names(await search('marcus'))).toEqual(['Marcus Aurelius', 'Marcus Lee'])
    expect(await names(await search('marcus', `&job_id=${jobId}`))).toEqual(['Marcus Lee'])

    // With the stage and score filters: all of them must hold.
    await env.DB.prepare("UPDATE candidates SET status = 'rejected', overall_score = 40 WHERE id = ?").bind(marcus).run()
    expect(await names(await search('marcus', '&status=rejected'))).toEqual(['Marcus Lee'])
    expect(await names(await search('marcus', '&status=shortlisted'))).toEqual([])
    expect(await names(await search('marcus', '&min_score=50'))).toEqual([])
    expect(await names(await search('marcus', '&min_score=40'))).toEqual(['Marcus Lee'])
  })

  it('boundaries: a term of 100 characters is accepted, paging applies to the matches, spaces around the term are ignored', async () => {
    // D1 refuses a LIKE pattern over 50 bytes ("LIKE or GLOB pattern too
    // complex") — a 500 here is why the query uses instr(), not LIKE.
    const long = 'Marcus ' + 'x'.repeat(93)
    await insertCandidate(env.DB, companyId, jobId, long)
    const hit = await search(long)
    expect(hit.status).toBe(200)
    expect(await names(hit)).toEqual([long])
    await env.DB.prepare('DELETE FROM candidates WHERE name = ?').bind(long).run()

    await insertCandidate(env.DB, companyId, jobId, 'Marcus Two')
    const first = await page(await search('marcus', '&limit=1'))
    expect(first.items).toHaveLength(1)
    expect(first.pagination).toMatchObject({ total: 2, has_more: true })

    expect(await names(await search('  priya  '))).toEqual(['Priya Raman'])
  })

  it('invalid input: a term over 100 characters is refused with 422 and the field named', async () => {
    const res = await search('x'.repeat(101))
    expect(res.status).toBe(422)
    expect(JSON.stringify(await res.json())).toContain('search')
  })

  it('empty: no match is an empty list, and a blank term is no filter at all', async () => {
    const none = await page(await search('zzz-nobody'))
    expect(none.items).toEqual([])
    expect(none.pagination.total).toBe(0)

    // The candidate from the file's beforeEach plus the two seeded here.
    expect((await page(await search('   '))).pagination.total).toBe(3)
  })

  it('treats % and _ as text, not as wildcards', async () => {
    await insertCandidate(env.DB, companyId, jobId, '100% Remote_Dev')
    expect(await names(await search('%'))).toEqual(['100% Remote_Dev'])
    expect(await names(await search('e_D'))).toEqual(['100% Remote_Dev'])
    expect(await names(await search('100%'))).toEqual(['100% Remote_Dev'])
    // As wildcards these would match "Marcus Lee".
    expect(await names(await search('M_rcus'))).toEqual([])
    expect(await names(await search('M%Lee'))).toEqual([])
  })

  it('hostile: SQL in the term is only text', async () => {
    for (const term of ["' OR 1=1 --", "'; DROP TABLE candidates; --", '%\' OR \'1\'=\'1']) {
      const res = await search(term)
      expect(res.status, term).toBe(200)
      expect((await page(res)).items, term).toEqual([])
    }
    expect((await page(await search('marcus'))).pagination.total).toBe(1)
  })

  it('does not find an upload that is still being processed by its placeholder name', async () => {
    const pending = await insertCandidate(env.DB, companyId, jobId, 'Processing...')
    await env.DB.prepare("UPDATE candidates SET processing_status = 'parsing' WHERE id = ?").bind(pending).run()
    expect((await page(await search('Processing'))).items).toEqual([])
  })

  it('error contract: another company never sees the match, and no token is 401', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    const otherToken = await signTestToken(env.JWT_SECRET, { sub: other.recruiterId, company_id: other.companyId, role: 'recruiter' })
    expect((await page(await search('marcus', '', otherToken))).items).toEqual([])
    expect((await search('marcus', '', null)).status).toBe(401)
  })
})
