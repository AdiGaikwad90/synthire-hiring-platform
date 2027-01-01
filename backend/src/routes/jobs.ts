import { Hono, type Context } from 'hono'
import { zv } from '../types/api'
import { z } from 'zod'
import type { Env } from '../types/bindings'
import {
  createJobSchema,
  updateJobSchema,
  listJobsSchema,
  apiResponse,
  paginatedResponse,
  AppError,
} from '../types/api'
import {
  listJobs,
  createJob,
  getJob,
  countJobCandidates,
  updateJob,
  deleteJob,
} from '../db/queries/jobs'
import { getJobSkillGaps } from '../db/queries/skill-matches'
import { authMiddleware } from '../middleware/auth'
import { hasCompanyScope, permit, requireInterviewAccess } from '../middleware/authorize'
import { hasAssignedInterview } from '../db/queries/interviews'
import { detectFileType, getExtension, getContentType } from '../services/parsing/detector'
import { coerceYears } from '../utils/numbers'
import { extractPdfText } from '../services/parsing/pdf'
import { DocxTooLargeError, extractDocxText } from '../services/parsing/docx'
import { uploadToR2, getFromR2, deleteFromR2 } from '../services/storage/r2'
import { callWithFallback, buildLlmConfig } from '../services/ai/fallback'
import { neuronBudgetFor } from '../db/queries/ai-usage'
import type { WorkersAIRequest } from '../services/ai/workers-ai'
import { buildDocumentKindMessages, validateDocumentKind, JD_REFUSALS, type DocumentKind } from '../services/ai/prompts/document-kind'
import {
  JD_PARSE_TTL_SECONDS,
  jdParseKvKey,
  pendingJdKey,
  readJdParse,
  resolveJdParse,
  attachJd,
  type JdParseRecord,
} from '../services/jd/attachment'
import { reportError, shouldReport } from '../services/observability/report'
import { normalizeScoringDimensions } from '../services/scoring/dimensions'
import { auditEvent, type When } from '../db/queries/audit'

// ── JD parse schema ───────────────────────────────────────────────────────────

const parsedJdSchema = z.object({
  title: z.string(),
  department: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  employment_type: z.string().nullable().optional(),
  experience_level: z.string().nullable().optional(),
  salary_range: z.string().nullable().optional(),
  // Models often return arrays as null or strings as numbers — coerce both
  required_skills: z.array(z.string()).nullable().optional().transform(v => v ?? []),
  nice_to_have_skills: z.array(z.string()).nullable().optional().transform(v => v ?? []),
  min_years_experience: z.union([z.number(), z.string(), z.null()]).optional()
    .transform(v => coerceYears(v)),
  education_requirement: z.string().nullable().optional(),
})

type ParsedJd = z.infer<typeof parsedJdSchema>

function buildJdParseMessages(jdText: string): WorkersAIRequest['messages'] {
  return [
    {
      role: 'system',
      content: 'You are a strict job description data extractor. Extract ONLY what is explicitly written. NEVER infer, guess, or fabricate any field. Return ONLY valid JSON with no markdown.',
    },
    {
      role: 'user',
      content: `Extract data from the job description below. Return a JSON object with EXACTLY these fields.

CRITICAL RULES — violation is not acceptable:
- salary_range: return null UNLESS a specific dollar amount, range, or compensation figure is written in the text. Do NOT guess based on title or seniority.
- min_years_experience: return null UNLESS the text explicitly says "X years" or "X+ years". Do NOT infer from job title.
- department, location, education_requirement: return null if not mentioned.
- required_skills: ONLY skills the JD explicitly lists as required or analyze and identify the skills which seems to be required. Short keywords only (1-4 words).
- nice_to_have_skills: ONLY skills explicitly marked as preferred/nice-to-have/bonus/good-to-have or similar. Short keywords only (1-4 words).

JSON structure:
{
  "title": "exact job title",
  "department": "department name or null",
  "location": "location/remote policy or null",
  "description": "1-2 sentence role summary",
  "employment_type": "full_time or part_time or contract or null",
  "experience_level": "junior or mid or senior or lead — infer only from explicit seniority language",
  "salary_range": "exact text from JD or null — NEVER fabricate",
  "required_skills": ["skill keyword", "..."],
  "nice_to_have_skills": ["skill keyword", "..."],
  "min_years_experience": explicit number from JD or null — NEVER infer,
  "education_requirement": "none or bachelors or masters or phd or null"
}

Job description:
${jdText}`,
    },
  ]
}

function validateParsedJd(data: unknown): data is ParsedJd {
  return parsedJdSchema.safeParse(data).success
}

/**
 * The names of the fields a PATCH really changes (SYN-172): sent, and not equal
 * to the stored value, in the order updateJobSchema lists them. The stored
 * scoring dimensions are read back normalized, so the sent ones are compared
 * normalized too. An empty value (null, "") equals a missing one. `jd_parse_id` is not a stored field: the caller leaves it out.
 */
function changedJobFields(stored: NonNullable<Awaited<ReturnType<typeof getJob>>>, sent: Record<string, unknown>): string[] {
  // null, undefined and "" are all "nothing": the edit form sends "" for a field the job does not have.
  const asStored = (field: string, value: unknown) =>
    value == null || value === '' ? undefined : JSON.stringify(field === 'scoring_dimensions' ? normalizeScoringDimensions(value) : value)
  return Object.keys(updateJobSchema.shape).filter((field) =>
    sent[field] !== undefined && asStored(field, sent[field]) !== asStored(field, (stored as Record<string, unknown>)[field]))
}

/** The caller's row about a job, for the batch of its change (SYN-172). */
const jobRow = (c: Context<{ Bindings: Env }>, jobId: string, action: 'job_created' | 'job_changed' | 'job_deleted', detail?: Record<string, string>, when?: When) =>
  auditEvent(c.env.DB, { companyId: c.get('user').company_id, actorId: c.get('user').sub, action, target: { type: 'job', id: jobId }, jobId, detail }, when)

const router = new Hono<{ Bindings: Env }>()

router.use('*', authMiddleware)

// Interviewers may read a job only from an interview assigned to them.
// Runs after the company-scoped fetch: another company's id stays a 404.
function requireJobAccess(c: Context<{ Bindings: Env }>, jobId: string) {
  const user = c.get('user')
  return requireInterviewAccess(user, 'jobs.read', () =>
    hasAssignedInterview(c.env.DB, user.company_id, user.sub, { jobId }))
}

// GET /api/jobs — list jobs for the authenticated user's company
router.get('/', permit('jobs.read'), zv('query', listJobsSchema), async (c) => {
  const { status, search, page, limit } = c.req.valid('query')
  const user = c.get('user')
  const { items, total } = await listJobs(c.env.DB, user.company_id, { status, search, page, limit })
  return c.json(paginatedResponse(items, total, page, limit))
})

// POST /api/jobs — create a new job
router.post('/', permit('jobs.write'), zv('json', createJobSchema), async (c) => {
  const { jd_parse_id, ...body } = c.req.valid('json')
  const user = c.get('user')
  // Validate before inserting, so a bad parse ID creates nothing.
  const jdParse = jd_parse_id ? await resolveJdParse(c.env.KV_CACHE, jd_parse_id, user.company_id) : null

  let job = await createJob(c.env.DB, {
    ...body,
    company_id: user.company_id,
    recruiter_id: user.sub,
  }, (id) => jobRow(c, id, 'job_created'))
  if (!jdParse) return c.json(apiResponse(job), 201)

  let jdUrl: string | null = null
  try {
    jdUrl = await attachJd(c.env, jdParse, user.company_id, job.id)
  } catch (err) {
    console.error('[jobs] attaching the JD failed', { jobId: job.id, error: err instanceof Error ? err.message : String(err) })
  }
  if (jdUrl) {
    job = (await updateJob(c.env.DB, job.id, user.company_id, { jd_url: jdUrl })) ?? job
    await c.env.KV_CACHE.delete(jdParseKvKey(jd_parse_id as string))
  } else {
    console.warn('[jobs] JD pending file expired before attach', { jobId: job.id })
  }
  return c.json(apiResponse({ ...job, jd_attached: jdUrl !== null }), 201)
})

// POST /api/jobs/parse-jd — start async JD parse; returns parseId immediately (202)
router.post('/parse-jd', permit('jobs.write'), async (c) => {
  const maxUploadBytes = parseInt(c.env.MAX_UPLOAD_BYTES ?? '10485760', 10)

  let formData: FormData
  try {
    formData = await c.req.formData()
  } catch {
    throw new AppError('Invalid multipart form data', 400)
  }

  const file = formData.get('file') as File | null
  if (!file) throw new AppError('file is required', 400)

  const buffer = await file.arrayBuffer()

  if (buffer.byteLength === 0) throw new AppError('The file is empty', 400)
  if (buffer.byteLength > maxUploadBytes) {
    throw new AppError(`File exceeds maximum size of ${maxUploadBytes} bytes`, 400)
  }

  const fileType = detectFileType(buffer)
  if (!fileType) throw new AppError('Only PDF and DOCX files are supported', 400)

  let jdText: string
  try {
    jdText = fileType === 'pdf' ? await extractPdfText(buffer) : await extractDocxText(buffer)
  } catch (err) {
    // A Word file that unpacks past the limit was not read at all: say that, not "corrupt" (SYN-161).
    if (err instanceof DocxTooLargeError) throw new AppError(err.message, 422)
    // A ZIP named .docx passes the magic-byte check; the extractor then throws (F-15).
    throw new AppError('The file could not be read — it may be corrupt or password-protected', 422)
  }

  if (!jdText.trim()) throw new AppError('Could not extract text from file', 422)

  // Generate a parse ID and store 'processing' status in KV immediately
  const parseId = crypto.randomUUID()
  const user = c.get('user')
  const kvKey = jdParseKvKey(parseId)
  const env = c.env
  const ext = getExtension(fileType) as 'pdf' | 'docx'
  const base = { companyId: user.company_id, pendingKey: pendingJdKey(user.company_id, parseId, ext), ext } satisfies Omit<JdParseRecord, 'status'>
  await c.env.KV_CACHE.put(kvKey, JSON.stringify({ ...base, status: 'processing' } satisfies JdParseRecord), { expirationTtl: JD_PARSE_TTL_SECONDS })

  // Run LLM in background — client gets parseId immediately and polls
  c.executionCtx.waitUntil(
    (async () => {
      try {
        const budget = neuronBudgetFor(env, user.company_id)
        const llmConfig = buildLlmConfig(env)

        // Is it a job description at all? A resume parsed as one becomes a job
        // whose required skills are the applicant's own (SYN-106).
        const { type } = await callWithFallback(
          env.AI, budget, buildDocumentKindMessages(jdText, 'job_description'), validateDocumentKind, 'LLM_CLASSIFY', llmConfig,
        ) as { type: DocumentKind }
        if (type !== 'job_description') {
          await env.KV_CACHE.put(kvKey, JSON.stringify({ ...base, status: 'error', error: JD_REFUSALS[type] } satisfies JdParseRecord), { expirationTtl: JD_PARSE_TTL_SECONDS })
          return
        }

        // Store original file in R2
        try {
          await uploadToR2(env, base.pendingKey, buffer, getContentType(fileType))
        } catch {
          // Non-fatal
        }

        const raw = await callWithFallback(
          env.AI,
          budget,
          buildJdParseMessages(jdText),
          validateParsedJd,
          'LLM_PARSE',
          llmConfig
        )
        // validateParsedJd only checks shape (data is ParsedJd); re-parse here
        // so the schema's transforms (e.g. coerceYears) actually apply — the
        // raw LLM output must never be stored as-is.
        // parsedJdSchema's own transforms already default these to [], so no
        // extra `?? []` is needed here.
        const result: ParsedJd = parsedJdSchema.parse(raw)

        await env.KV_CACHE.put(
          kvKey,
          JSON.stringify({ ...base, status: 'done', result: { ...result, parse_id: parseId } } satisfies JdParseRecord),
          { expirationTtl: JD_PARSE_TTL_SECONDS }
        )
      } catch (err) {
        // This runs after the response: nothing else will ever see the error.
        if (shouldReport(err)) reportError(env, c.executionCtx, err, { where: 'fetch', method: 'POST', path: '/api/jobs/parse-jd', userId: user.sub, companyId: user.company_id, extra: { doing: 'parsing a job description', parseId } })
        const message = err instanceof Error ? err.message : 'Parsing failed'
        await env.KV_CACHE.put(
          kvKey,
          JSON.stringify({ ...base, status: 'error', error: message } satisfies JdParseRecord),
          { expirationTtl: JD_PARSE_TTL_SECONDS }
        )
      }
    })()
  )

  return c.json(apiResponse({ parseId }), 202)
})

// GET /api/jobs/parse-jd/:parseId — poll for async JD parse result
router.get('/parse-jd/:parseId', permit('jobs.write'), async (c) => {
  const user = c.get('user')
  const record = await readJdParse(c.env.KV_CACHE, c.req.param('parseId'))
  // Unknown, malformed or another tenant's parse all look like "still processing".
  if (!record || record.companyId !== user.company_id) return c.json(apiResponse({ status: 'processing' }))
  const { status, result, error } = record
  return c.json(apiResponse({ status, ...(result ? { result } : {}), ...(error ? { error } : {}) }))
})

// GET /api/jobs/:id/jd — stream the original JD file from R2
router.get('/:id/jd', async (c) => {
  const user = c.get('user')
  const job = await getJob(c.env.DB, c.req.param('id'), user.company_id)
  if (!job) throw new AppError('Job not found', 404)
  await requireJobAccess(c, job.id)
  if (!job.jd_url) return c.json({ success: false, error: 'No JD file uploaded for this job' }, 404)

  const object = await getFromR2(c.env, job.jd_url)
  if (!object) return c.json({ success: false, error: 'JD file not found in storage' }, 404)

  const ext = job.jd_url.endsWith('.docx') ? 'docx' : 'pdf'
  const contentType = ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const origin = c.req.header('Origin') || ''
  const corsOrigin = /^https?:\/\/localhost(:\d+)?$/.test(origin)
    ? origin
    : (c.env.FRONTEND_ORIGIN || 'http://localhost:3000')

  return new Response(object.body, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `inline; filename="JobDescription.${ext}"`,
      // Served inline for the viewers; never sniffed or run as a page (SYN-052).
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
      // Never kept by the browser: a cached copy is served with no token —
      // after sign-out, and to a user the server would refuse (SYN-107).
      'Cache-Control': 'private, no-store',
      'Access-Control-Allow-Origin': corsOrigin,
      'Vary': 'Origin',
    },
  })
})

// GET /api/jobs/:id/skill-gaps — per-skill verdict counts across scored applicants
router.get('/:id/skill-gaps', permit('candidates.read'), async (c) => {
  const user = c.get('user')
  const jobId = c.req.param('id')
  if (!(await getJob(c.env.DB, jobId, user.company_id))) throw new AppError('Job not found', 404)
  return c.json(apiResponse(await getJobSkillGaps(c.env.DB, jobId, user.company_id)))
})

// GET /api/jobs/:id — get a single job
router.get('/:id', async (c) => {
  const user = c.get('user')
  const job = await getJob(c.env.DB, c.req.param('id'), user.company_id)
  if (!job) {
    throw new AppError('Job not found', 404)
  }
  await requireJobAccess(c, job.id)
  // The job page's count, as the list gives it (SYN-069). Only for the company scope, not an
  // interviewer: they may open the job of their interview, not learn about its other candidates.
  if (!hasCompanyScope(user, 'jobs.read')) return c.json(apiResponse(job))
  return c.json(apiResponse({ ...job, candidate_count: await countJobCandidates(c.env.DB, job.id, user.company_id) }))
})

// PATCH /api/jobs/:id — partial update
router.patch('/:id', permit('jobs.write'), zv('json', updateJobSchema), async (c) => {
  const { jd_parse_id, ...body } = c.req.valid('json')
  const user = c.get('user')
  const jdParse = jd_parse_id ? await resolveJdParse(c.env.KV_CACHE, jd_parse_id, user.company_id) : null
  const stored = await getJob(c.env.DB, c.req.param('id'), user.company_id)
  if (!stored) throw new AppError('Job not found', 404)
  // A job_changed row with the fields that really differ, none when nothing does (SYN-172).
  const fields = changedJobFields(stored, body)
  let job = await updateJob(c.env.DB, stored.id, user.company_id, body,
    fields.length > 0 ? (when) => jobRow(c, stored.id, 'job_changed', { fields: fields.join(',') }, when) : undefined)
  if (!job) throw new AppError('Job not found', 404)
  if (!jdParse) return c.json(apiResponse(job))

  const previous = job.jd_url
  let jdUrl: string | null = null
  try {
    jdUrl = await attachJd(c.env, jdParse, user.company_id, job.id)
  } catch (err) {
    console.error('[jobs] attaching the JD failed', { jobId: job.id, error: err instanceof Error ? err.message : String(err) })
  }
  if (jdUrl) {
    // The attach is a change of its own: its row, `jd`, in its batch.
    job = (await updateJob(c.env.DB, job.id, user.company_id, { jd_url: jdUrl }, (when) => jobRow(c, stored.id, 'job_changed', { fields: 'jd' }, when))) ?? job
    if (previous && previous !== jdUrl) await deleteFromR2(c.env, previous).catch(() => {})
    await c.env.KV_CACHE.delete(jdParseKvKey(jd_parse_id as string))
  }
  return c.json(apiResponse({ ...job, jd_attached: jdUrl !== null }))
})

// DELETE /api/jobs/:id — delete a job that has no candidates (to stop hiring, set its status)
router.delete('/:id', permit('jobs.write'), async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  const result = await deleteJob(c.env.DB, id, user.company_id, (when, title) => jobRow(c, id, 'job_deleted', { title }, when))
  if (!result.deleted) {
    if (result.reason === 'not_found') throw new AppError('Job not found', 404)
    // Candidates and failed uploads apart: the first number is the one the job's tab shows (SYN-122).
    const count = (n: number, one: string) => (n === 0 ? [] : [`${n} ${one}${n === 1 ? '' : 's'}`])
    const what = [...count(result.candidates, 'candidate'), ...count(result.failedUploads, 'failed upload')]
    // The row that stopped the delete is gone again (it came and went between the count and the delete): nothing to name.
    if (what.length === 0) throw new AppError('This job could not be deleted just now. Try again.', 409)
    const one = result.candidates + result.failedUploads === 1
    throw new AppError(`This job has ${what.join(' and ')}. Remove ${one ? 'it' : 'them'} first, or close the job instead.`, 409)
  }

  // The row is gone (source of truth). A JD file left behind is storage, not a
  // dangling reference — log it rather than fail a delete that already happened.
  if (result.jdUrl) {
    await deleteFromR2(c.env, result.jdUrl).catch((err) =>
      console.error('[job-delete] JD file not removed', { jobId: id, key: result.jdUrl, err: err instanceof Error ? err.message : String(err) }))
  }

  return c.json(apiResponse({ deleted: true, id }))
})

export default router
