import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { toJob, createJob, getJob, listJobs } from '../../../src/db/queries/jobs'
import { DEFAULT_SCORING_DIMENSIONS } from '../../../src/services/scoring/dimensions'
import type { JobRow } from '../../../src/types/db'
import { seedCompanyAndRecruiter, insertRawJob, makeJobData } from '../../setup/factories'

/**
 * The repo's documented gotcha #1: every JSON column in D1 is TEXT, and
 * `JSON.parse` on it must never throw.
 *
 * These run against real local SQLite rather than a mocked D1 on purpose — the
 * bug class here is "the database handed back a string shaped differently than
 * the code assumed", which a mock cannot reproduce because the mock returns
 * whatever the test author already believed.
 */

let companyId: string
let recruiterId: string

beforeEach(async () => {
  ;({ companyId, recruiterId } = await seedCompanyAndRecruiter(env.DB))
})

describe('createJob / getJob round trip', () => {
  it('stores and returns skills as real arrays', async () => {
    const created = await createJob(env.DB, makeJobData(companyId, recruiterId, {
      title: 'Staff Engineer',
      required_skills: ['TypeScript', 'Cloudflare'],
      nice_to_have_skills: ['Rust'],
    }))

    expect(created.required_skills).toEqual(['TypeScript', 'Cloudflare'])

    const fetched = await getJob(env.DB, created.id, companyId)
    expect(fetched?.required_skills).toEqual(['TypeScript', 'Cloudflare'])
    expect(fetched?.nice_to_have_skills).toEqual(['Rust'])
  })

  it('never exposes the legacy scoring_weights string, only parsed dimensions', async () => {
    const created = await createJob(env.DB, makeJobData(companyId, recruiterId))
    expect('scoring_weights' in created).toBe(false)
    expect(created.scoring_dimensions.skills.importance).toBeTypeOf('number')
  })

  it('scopes reads by company — another tenant cannot read the row', async () => {
    const created = await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Secret Role' }))
    expect(await getJob(env.DB, created.id, 'some-other-company')).toBeNull()
  })
})

describe('toJob — malformed JSON in TEXT columns', () => {
  // Written directly with raw SQL so the row is genuinely malformed on disk,
  // the way a bad migration or a hand-edited row would leave it.
  const cases: [string, string][] = [
    ['not json at all', 'garbage'],
    ['truncated array', '["React"'],
    ['empty string', ''],
    ['null literal', 'null'],
    ['an object where an array is expected', '{"a":1}'],
    ['a bare number', '42'],
  ]

  for (const [label, bad] of cases) {
    it(`falls back to [] for required_skills when the column holds ${label}`, async () => {
      const id = await insertRawJob(env.DB, companyId, recruiterId, { required_skills: bad })
      const job = await getJob(env.DB, id, companyId)
      expect(job).not.toBeNull()
      expect(job?.required_skills).toEqual([])
    })
  }

  it('falls back to default scoring dimensions when scoring_weights is malformed', async () => {
    const id = await insertRawJob(env.DB, companyId, recruiterId, { scoring_weights: '{oops' })
    const job = await getJob(env.DB, id, companyId)
    expect(job?.scoring_dimensions).toEqual(DEFAULT_SCORING_DIMENSIONS)
  })

  it('upgrades a legacy v1 sum-to-100 scoring_weights row', async () => {
    const id = await insertRawJob(env.DB, companyId, recruiterId, {
      scoring_weights: '{"skills":40,"experience":30,"education":20,"achievements":10}',
    })
    const job = await getJob(env.DB, id, companyId)
    expect(job?.scoring_dimensions.skills.importance).toBe(40)
    expect(job?.scoring_dimensions.achievements.importance).toBe(10)
  })

  it('does not throw when EVERY json column is malformed at once', async () => {
    const id = await insertRawJob(env.DB, companyId, recruiterId, {
      required_skills: '{{{',
      nice_to_have_skills: 'undefined',
      scoring_weights: '<html>',
    })
    const job = await getJob(env.DB, id, companyId)
    expect(job?.required_skills).toEqual([])
    expect(job?.nice_to_have_skills).toEqual([])
    expect(job?.scoring_dimensions).toEqual(DEFAULT_SCORING_DIMENSIONS)
  })

  it('survives a malformed row inside a list query', async () => {
    await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Good' }))
    await insertRawJob(env.DB, companyId, recruiterId, { required_skills: 'broken' })

    const page = await listJobs(env.DB, companyId, { page: 1, limit: 20 })
    expect(page.items.length).toBe(2)
    for (const j of page.items) expect(Array.isArray(j.required_skills)).toBe(true)
  })
})

describe('toJob — called directly', () => {
  it('is a pure transform that tolerates any string in the JSON columns', () => {
    const row = {
      id: 'j1',
      company_id: 'c1',
      scoring_weights: 'nope',
      required_skills: 'nope',
      nice_to_have_skills: 'nope',
    } as unknown as JobRow
    expect(() => toJob(row)).not.toThrow()
    expect(toJob(row).required_skills).toEqual([])
  })
})

/**
 * SYN-070. The job list is now read page after page until it is complete —
 * the candidates page, the pipeline filter and the upload job picker are built
 * from it. Pages must therefore never repeat or skip a job.
 */
describe('listJobs — paging through the whole list (SYN-070)', () => {
  /** `n` jobs created at the same moment, as a bulk import or a fast test would. */
  async function seedTied(n: number) {
    const ids: string[] = []
    for (let i = 0; i < n; i++) ids.push((await createJob(env.DB, makeJobData(companyId, recruiterId, { title: `Job ${i}` }))).id)
    await env.DB.prepare("UPDATE jobs SET created_at = '2026-01-01 00:00:00' WHERE company_id = ?").bind(companyId).run()
    return ids
  }

  it('happy path: walking the pages returns every job exactly once, with the full total', async () => {
    const ids = await seedTied(7)
    const seen: string[] = []
    for (const page of [1, 2, 3]) {
      const res = await listJobs(env.DB, companyId, { page, limit: 3 })
      expect(res.total).toBe(7)
      seen.push(...res.items.map((j) => j.id))
    }
    expect(seen).toHaveLength(7)
    expect(new Set(seen)).toEqual(new Set(ids))
  })

  it('boundaries: jobs created at the same moment come back in id order, whatever order they are stored in', async () => {
    // Moving the first row to the end of the table makes storage order and id
    // order disagree; without a last sort key the list follows storage.
    const ids = await seedTied(3)
    await env.DB.prepare('UPDATE jobs SET rowid = rowid + 100000 WHERE id = ?').bind(ids[0]).run()

    const res = await listJobs(env.DB, companyId, { page: 1, limit: 20 })
    expect(res.items.map((j) => j.id)).toEqual([...ids].sort())
  })

  it('empty: a page past the end is empty and still reports the total', async () => {
    await seedTied(2)
    const res = await listJobs(env.DB, companyId, { page: 4, limit: 20 })
    expect(res.items).toEqual([])
    expect(res.total).toBe(2)
  })

  // Invalid input and error contract: N/A here — page and limit are validated
  // by listJobsSchema before this function is called.
})

describe('listJobs — search (SYN-022)', () => {
  const titles = async (search: string) =>
    (await listJobs(env.DB, companyId, { search, page: 1, limit: 100 })).items.map((j) => j.title).sort()

  beforeEach(async () => {
    await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Senior Data Engineer', department: 'Data Platform', location: 'Remote' }))
    await createJob(env.DB, makeJobData(companyId, recruiterId, { title: 'Backend Engineer', department: 'Core', location: 'Pune' }))
  })

  it('happy path: finds a job by part of its title, whatever the case', async () => {
    expect(await titles('data eng')).toEqual(['Senior Data Engineer'])
  })

  it('positive variants: matches the department and the location too', async () => {
    expect(await titles('core')).toEqual(['Backend Engineer'])
    expect(await titles('pune')).toEqual(['Backend Engineer'])
    expect(await titles('engineer')).toEqual(['Backend Engineer', 'Senior Data Engineer'])
  })

  it('boundary: a term longer than 50 bytes is searched, not an error', async () => {
    // D1 refuses a LIKE pattern over 50 bytes; this threw D1_ERROR before.
    const long = 'Principal ' + 'x'.repeat(60)
    await createJob(env.DB, makeJobData(companyId, recruiterId, { title: long }))
    expect(await titles(long)).toEqual([long])
  })

  it('invalid input: % and _ are text, not wildcards', async () => {
    expect(await titles('B_ckend')).toEqual([])
    expect(await titles('Senior%Engineer')).toEqual([])
  })

  it('empty: no match is an empty list; no term is every job', async () => {
    expect(await titles('zzz-nothing')).toEqual([])
    expect((await listJobs(env.DB, companyId, { page: 1, limit: 100 })).total).toBe(2)
  })

  it('error contract: another company\'s job is never found', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    expect((await listJobs(env.DB, other.companyId, { search: 'engineer', page: 1, limit: 100 })).items).toEqual([])
  })
})
