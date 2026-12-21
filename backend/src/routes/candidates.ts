import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import type { Env } from '../types/bindings'
import {
  listCandidatesSchema,
  processingStatusSchema,
  updateCandidateSchema,
  apiResponse,
  paginatedResponse,
  zv,
  CANDIDATE_SOURCES,
} from '../types/api'
import { detectFileType, getExtension, getContentType } from '../services/parsing/detector'
import { uploadToR2, getFromR2, r2Key } from '../services/storage/r2'
import { buildQuestionMessages, questionFocus, validateQuestions, type QuestionFocus } from '../services/ai/prompts/generate-questions'
import { callWithFallback, buildLlmConfig } from '../services/ai/fallback'
import { neuronBudgetFor } from '../db/queries/ai-usage'
import {
  createCandidate,
  updateCandidateError,
  getCandidate,
  requireProcessed,
  listCandidates,
  listProcessingStatus,
  updateCandidateStatus,
  deleteCandidate,
  setCandidateResumeUrl,
  requeueRefusedUpload,
} from '../db/queries/candidates'
import { isGuardrailEnabled } from '../utils/env'
import { listSkillMatches } from '../db/queries/skill-matches'
import { isResumeRefusal } from '../services/ai/prompts/document-kind'
import { getJob } from '../db/queries/jobs'
import { auditCandidate } from '../db/queries/audit'
import { authMiddleware } from '../middleware/auth'
import { hasCompanyScope, permit, requireInterviewAccess } from '../middleware/authorize'
import type { Permission } from '../middleware/permissions'
import { hasAssignedInterview } from '../db/queries/interviews'
import type { ResumeQueueMessage } from '../queue/messages'
import { purgeCandidateArtifacts } from '../services/candidates/purge'
import { reportError } from '../services/observability/report'
import { sha256Hex } from '../utils/hash'
import { uploadedFileName } from '../utils/file-name'

const router = new Hono<{ Bindings: Env }>()

router.use('*', authMiddleware)

// Interviewers may read a candidate only from an interview assigned to them.
// Runs after the company-scoped fetch: another company's id stays a 404.
function requireCandidateAccess(c: Context<{ Bindings: Env }>, permission: Permission, candidateId: string) {
  const user = c.get('user')
  return requireInterviewAccess(user, permission, () =>
    hasAssignedInterview(c.env.DB, user.company_id, user.sub, { candidateId }))
}

// ── POST /upload — async candidate processing (returns candidateId immediately, client polls) ──

router.post('/upload', permit('candidates.write'), async (c) => {
  const payload = c.get('user')
  const companyId = payload.company_id

  const maxUploadBytes = parseInt(c.env.MAX_UPLOAD_BYTES ?? '10485760', 10)

  let formData: FormData
  try {
    formData = await c.req.formData()
  } catch {
    return c.json({ success: false, error: 'Invalid multipart form data' }, 400)
  }

  const jobId = formData.get('jobId') as string | null
  const file = formData.get('file') as File | null

  if (!jobId) {
    return c.json({ success: false, error: 'jobId is required' }, 400)
  }

  if (!file) {
    return c.json({ success: false, error: 'file is required' }, 400)
  }

  // Where the candidate came from (SYN-041): optional, one of a fixed list.
  const source = (formData.get('source') as string | null) || null
  if (source !== null && !(CANDIDATE_SOURCES as readonly string[]).includes(source)) {
    return c.json({ success: false, error: `source must be one of: ${CANDIDATE_SOURCES.join(', ')}` }, 400)
  }

  const buffer = await file.arrayBuffer()

  if (buffer.byteLength === 0) {
    return c.json({ success: false, error: 'The file is empty' }, 400)
  }
  if (buffer.byteLength > maxUploadBytes) {
    return c.json(
      { success: false, error: `File exceeds maximum size of ${maxUploadBytes} bytes` },
      400
    )
  }

  const fileType = detectFileType(buffer)
  if (!fileType) {
    return c.json({ success: false, error: 'Only PDF and DOCX files are supported' }, 400)
  }

  // Verify job belongs to company
  const job = await getJob(c.env.DB, jobId, companyId)
  if (!job) {
    return c.json({ success: false, error: 'Job not found' }, 404)
  }

  // A company's own number of uploads a day (SYN-046). The request limit is
  // per IP address and cannot tell companies apart; like it, this is off where
  // RATE_LIMIT_ENABLED is "false". Counted and inserted in one statement:
  // files dropped together cannot all slip past the limit.
  const configured = parseInt(c.env.UPLOADS_COMPANY_DAILY_LIMIT ?? '', 10)
  const maxToday = isGuardrailEnabled(c.env.RATE_LIMIT_ENABLED)
    ? (Number.isFinite(configured) && configured > 0 ? configured : 200)
    : undefined

  // Create candidate row with processing_status='queued'
  const candidate = await createCandidate(c.env.DB, {
    job_id: jobId,
    company_id: companyId,
    name: 'Processing...',
    processing_status: 'queued',
    source,
    file_name: uploadedFileName(file.name),
    // The same file is not added to the job twice: a copy throws 409 here, before anything is stored (SYN-117).
    file_hash: await sha256Hex(buffer),
  }, { maxToday })
  if (!candidate) {
    return c.json(
      { success: false, error: `Your company has uploaded ${maxToday} resumes today, which is the daily limit. Uploads start again at 00:00 UTC.` },
      429,
    )
  }

  // Who added the candidate (SYN-056). The upload goes on if this fails: it is reported.
  await auditCandidate(c.env.DB, 'candidate_added', { companyId, actorId: payload.sub, candidateId: candidate.id }).run().catch((err) =>
    reportError(c.env, c.executionCtx, err, { where: 'fetch', method: 'POST', path: '/api/candidates/upload', companyId, extra: { doing: 'recording an audit row', candidateId: candidate.id } }))

  const env = c.env
  const candidateId = candidate.id
  const ext = getExtension(fileType)
  const contentType = getContentType(fileType)
  const key = r2Key(companyId, jobId, candidateId, ext)

  // Upload to R2 before responding so the file is viewable immediately
  try {
    await uploadToR2(env, key, buffer, contentType)
    await setCandidateResumeUrl(env.DB, candidateId, key)
  } catch (err) {
    console.error('[upload] storing the file failed', { candidateId, err: err instanceof Error ? err.message : String(err) })
    await updateCandidateError(env.DB, candidateId, 'Could not store the uploaded file').catch((e) =>
      console.error('[upload] could not record the storage failure', { candidateId, err: e instanceof Error ? e.message : String(e) })
    )
    throw err
  }

  // Processing runs in the queue consumer (15-min wall clock), not waitUntil
  // (cancelled 30 s after this response). The upload dialog follows the file
  // with GET /processing; the candidate page polls GET /:id.
  const message: ResumeQueueMessage = { type: 'process-resume', candidateId, companyId, jobId, r2Key: key, fileType }
  try {
    await env.RESUME_QUEUE.send(message)
  } catch (err) {
    reportError(env, c.executionCtx, err, { where: 'fetch', method: 'POST', path: '/api/candidates/upload', companyId, extra: { doing: 'queueing a resume for processing', candidateId } })
    await updateCandidateError(env.DB, candidateId, 'Could not queue the resume for processing').catch((e) =>
      console.error('[upload] could not record the queue-send failure', { candidateId, err: e instanceof Error ? e.message : String(e) })
    )
    return c.json({ success: false, error: 'Could not queue the resume for processing — please try again' }, 503)
  }

  return c.json(apiResponse({ candidateId }), 202)
})

// ── GET / — list candidates ───────────────────────────────────────────────────

router.get('/', permit('candidates.read'), zv('query', listCandidatesSchema), async (c) => {
  const payload = c.get('user')
  const { job_id, status, min_score, search, page, limit } = c.req.valid('query')

  const { items, total, failed_uploads } = await listCandidates(c.env.DB, payload.company_id, {
    job_id,
    status,
    min_score,
    search,
    page,
    limit,
  })

  const page_ = paginatedResponse(items, total, page, limit)
  return c.json({ ...page_, data: { ...page_.data, failed_uploads } })
})

// ── GET /processing — the state of a batch of uploads (SYN-139) ───────────────
// One read for all the files an upload dialog follows. Registered before /:id,
// which would answer "processing" as a candidate id.

router.get('/processing', permit('candidates.write'), zv('query', processingStatusSchema), async (c) => {
  const { ids } = c.req.valid('query') as { ids: string[] }
  return c.json(apiResponse({ items: await listProcessingStatus(c.env.DB, c.get('user').company_id, ids) }))
})

// ── GET /:id — get candidate ──────────────────────────────────────────────────

router.get('/:id', async (c) => {
  const payload = c.get('user')
  const id = c.req.param('id')

  const candidate = await getCandidate(c.env.DB, id, payload.company_id)
  if (!candidate) {
    return c.json({ success: false, error: 'Candidate not found' }, 404)
  }
  await requireCandidateAccess(c, 'candidates.read', id)

  const skill_matches = await listSkillMatches(c.env.DB, id, payload.company_id)
  // The rule of `requeueRefusedUpload()`: the page of a failed upload offers "Add anyway" only where the POST takes it (SYN-128).
  // Not looked for here: a copy of the file on the job. The POST refuses that one with its reason (SYN-117).
  const can_add_anyway = candidate.processing_status === 'error' && Boolean(candidate.resume_url) && isResumeRefusal(candidate.processing_error)
  // The name the file had is the recruiter's own text, for a failed upload: only the company scope is given it,
  // not an interviewer who may open the candidate of their interview (SYN-116).
  const file_name = hasCompanyScope(payload, 'candidates.read') ? candidate.file_name : null
  return c.json(apiResponse({ ...candidate, file_name, skill_matches, can_add_anyway }))
})

// ── PATCH /:id — update candidate status ──────────────────────────────────────

router.patch('/:id', permit('candidates.move'), zValidator('json', updateCandidateSchema), async (c) => {
  const payload = c.get('user')
  const id = c.req.param('id')
  const { status } = c.req.valid('json')

  if (!status) {
    return c.json({ success: false, error: 'No fields to update' }, 400)
  }

  const current = await getCandidate(c.env.DB, id, payload.company_id)
  if (!current) {
    return c.json({ success: false, error: 'Candidate not found' }, 404)
  }
  requireProcessed(current)

  // The stage it is already in is not a move: writing it again would re-date
  // the candidate, and `updated_at` is read as "when it last moved" by the
  // activity feed and by time-to-hire (SYN-013).
  if (current.status === status) return c.json(apiResponse(current))

  const candidate = await updateCandidateStatus(c.env.DB, id, payload.company_id, status, payload.sub)
  if (!candidate) {
    return c.json({ success: false, error: 'Candidate not found' }, 404)
  }

  return c.json(apiResponse(candidate))
})

// ── GET /:id/resume — stream original file from R2 ────────────────────────────

router.get('/:id/resume', async (c) => {
  const payload = c.get('user')
  const id = c.req.param('id')

  const candidate = await getCandidate(c.env.DB, id, payload.company_id)
  if (!candidate) {
    return c.json({ success: false, error: 'Resume not found' }, 404)
  }
  // Before the resume check, so a refused caller can't learn whether one exists.
  await requireCandidateAccess(c, 'candidates.read', id)
  if (!candidate.resume_url) {
    return c.json({ success: false, error: 'Resume not found' }, 404)
  }

  const object = await getFromR2(c.env, candidate.resume_url)
  if (!object) {
    return c.json({ success: false, error: 'Resume file not found in storage' }, 404)
  }

  const ext = candidate.resume_url.endsWith('.docx') ? 'docx' : 'pdf'
  const contentType = ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const filename = `${candidate.name.replace(/[^a-zA-Z0-9_\-]/g, '_')}_Resume.${ext}`

  const origin = c.req.header('Origin') || ''
  const corsOrigin = /^https?:\/\/localhost(:\d+)?$/.test(origin)
    ? origin
    : (c.env.FRONTEND_ORIGIN || 'http://localhost:3000')

  return new Response(object.body, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `inline; filename="${filename}"`,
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

// ── POST /:id/questions — generate AI interview questions ─────────────────────

/** `regenerate: true` skips the cache and asks the model again (SYN-016). The body is optional. */
const questionsBodySchema = z.object({ regenerate: z.boolean().optional() })

/**
 * What the cache holds. `v` marks answers written by the gap-aware prompt; an
 * entry without it came from the old prompt and is not served.
 */
interface CachedQuestions { v: 2; questions: { q: string; why: string }[]; focus: QuestionFocus }

router.post('/:id/questions', async (c) => {
  const payload = c.get('user')
  const id = c.req.param('id')

  const candidate = await getCandidate(c.env.DB, id, payload.company_id)
  if (!candidate) {
    return c.json({ success: false, error: 'Candidate not found' }, 404)
  }
  // Before the cache and the model call: a refusal must cost no Neurons.
  await requireCandidateAccess(c, 'questions.generate', id)

  // Read by hand: every existing client posts with no body at all.
  const raw = await c.req.text()
  let json: unknown = {}
  if (raw.trim()) {
    try { json = JSON.parse(raw) } catch { throw new z.ZodError([{ code: 'custom', path: ['regenerate'], message: 'The request body is not valid JSON' }]) }
  }
  const { regenerate } = questionsBodySchema.parse(json)

  const cacheKey = `questions:${id}`
  if (!regenerate) {
    const cached = await c.env.KV_CACHE.get(cacheKey)
    if (cached) {
      try {
        const hit = JSON.parse(cached) as Partial<CachedQuestions>
        if (hit.v === 2 && Array.isArray(hit.questions)) {
          return c.json(apiResponse({ questions: hit.questions, focus: hit.focus }))
        }
      } catch { /* unreadable entry: generate again */ }
    }
  }

  const job = candidate.job_id ? await getJob(c.env.DB, candidate.job_id, payload.company_id) : null
  const skillMatches = await listSkillMatches(c.env.DB, id, payload.company_id)

  const messages = buildQuestionMessages({
    candidateName: candidate.name,
    jobTitle: job?.title ?? 'this role',
    requiredSkills: job?.required_skills ?? [],
    niceToHaveSkills: job?.nice_to_have_skills ?? [],
    skillMatches,
    technicalSkills: candidate.technical_skills ?? [],
    experience: candidate.professional_experience ?? [],
  })

  const result = await callWithFallback(
    c.env.AI,
    // The candidate's company pays — an interviewer belongs to the same one.
    neuronBudgetFor(c.env, candidate.company_id),
    messages,
    validateQuestions,
    'LLM_QUESTIONS',
    buildLlmConfig(c.env)
  ) as { questions: Array<string | { q: string; why: string }> }

  // Normalize to {q, why} format regardless of model output shape
  const questions = result.questions.map((item) =>
    typeof item === 'string' ? { q: item, why: '' } : { q: item.q, why: typeof item.why === 'string' ? item.why : '' })

  const entry: CachedQuestions = { v: 2, questions, focus: questionFocus(skillMatches) }
  await c.env.KV_CACHE.put(cacheKey, JSON.stringify(entry), { expirationTtl: 604800 }) // 7 days

  return c.json(apiResponse({ questions: entry.questions, focus: entry.focus }))
})

// ── POST /:id/add-anyway — process a file the document check refused ─────────

// The check (SYN-106) can be wrong about a real resume; the recruiter, who has
// seen the file, decides. Only a refused upload with its stored file qualifies.
router.post('/:id/add-anyway', permit('candidates.write'), async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')
  const candidate = await getCandidate(c.env.DB, id, user.company_id)
  if (!candidate) return c.json({ success: false, error: 'Candidate not found' }, 404)

  // One statement: of two presses at once, one queues and the other gets 409.
  if (!candidate.resume_url || !(await requeueRefusedUpload(c.env.DB, id, user.company_id))) {
    return c.json({ success: false, error: 'Only a file the document check refused can be added anyway' }, 409)
  }

  const message: ResumeQueueMessage = {
    type: 'process-resume', candidateId: id, companyId: user.company_id, jobId: candidate.job_id,
    r2Key: candidate.resume_url, fileType: candidate.resume_url.endsWith('.docx') ? 'docx' : 'pdf', skipDocumentCheck: true,
  }
  try {
    await c.env.RESUME_QUEUE.send(message)
  } catch (err) {
    reportError(c.env, c.executionCtx, err, { where: 'fetch', method: 'POST', path: '/api/candidates/:id/add-anyway', companyId: user.company_id, extra: { doing: 'queueing a refused resume', candidateId: id } })
    // The refusal goes back, so the file is listed with its button again.
    await updateCandidateError(c.env.DB, id, candidate.processing_error ?? '').catch((e) =>
      console.error('[add-anyway] could not put the refusal back', { candidateId: id, err: e instanceof Error ? e.message : String(e) })
    )
    return c.json({ success: false, error: 'Could not queue the resume for processing — please try again' }, 503)
  }
  return c.json(apiResponse({ candidateId: id }), 202)
})

// ── DELETE /:id — delete candidate + R2 ──────────────────────────────────────

router.delete('/:id', permit('candidates.write'), async (c) => {
  const payload = c.get('user')
  const id = c.req.param('id')

  const result = await deleteCandidate(c.env.DB, id, payload.company_id, payload.sub)
  if (!result) {
    return c.json({ success: false, error: 'Candidate not found' }, 404)
  }

  // The row is gone (source of truth); its file, embedding and caches are
  // purged by the queue with retries. If the queue is unreachable, purge now.
  const purge: ResumeQueueMessage = { type: 'purge-candidate', candidateId: id, companyId: payload.company_id, resumeUrl: result.resumeUrl }
  try {
    await c.env.RESUME_QUEUE.send(purge)
  } catch (err) {
    console.error('[delete] queue send failed, purging inline', { candidateId: id, err: err instanceof Error ? err.message : String(err) })
    // If this fails too, the deleted candidate's resume file stays in storage: someone must know.
    await purgeCandidateArtifacts(c.env, purge).catch((e) =>
      reportError(c.env, c.executionCtx, e, { where: 'fetch', method: 'DELETE', path: '/api/candidates/:id', companyId: payload.company_id, extra: { doing: 'purging a deleted candidate\'s files', candidateId: id } }))
  }

  return c.json(apiResponse({ deleted: true, id }))
})

export default router
