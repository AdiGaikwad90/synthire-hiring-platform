import { nanoid } from 'nanoid'
import { isValidTimeZone } from '../utils/dates'
import { z } from 'zod'
import type { ValidationTargets } from 'hono'
import { zValidator as _zValidator } from '@hono/zod-validator'

// ── Standard response envelope ────────────────────────────────────────────────

// Wrapper that returns our standard { success, error, details } shape on validation failure
// instead of @hono/zod-validator's default raw ZodError response.
export function zv<T extends keyof ValidationTargets>(
  target: T,
  schema: z.ZodTypeAny
) {
  return _zValidator(target, schema, (result, c) => {
    if (!result.success) {
      const flat = result.error.flatten()
      console.error('[validation] 422 on', c.req.path, JSON.stringify(flat))
      return c.json(
        { success: false, data: null, error: 'Validation failed', details: flat },
        422
      )
    }
  })
}

export function apiResponse<T>(data: T) {
  return {
    success: true as const,
    data,
    error: null,
    timestamp: new Date().toISOString(),
    request_id: nanoid(12),
  }
}

export function paginatedResponse<T>(
  items: T[],
  total: number,
  page: number,
  limit: number
) {
  return apiResponse({
    items,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
      has_more: page * limit < total,
    },
  })
}

// ── App error ─────────────────────────────────────────────────────────────────

export class AppError extends Error {
  constructor(
    public message: string,
    public statusCode: number = 400,
    public details?: unknown
  ) {
    super(message)
    this.name = 'AppError'
  }
}

/**
 * Every model in the chain answered, none usably — or none could be reached.
 * A 503 to the caller, like the guardrails', but a real failure someone must
 * look at: it is what a model that Workers AI removed looks like (SYN-073).
 * The error reporter treats it as such (SYN-047).
 */
export class ModelsExhaustedError extends AppError {
  constructor() {
    super('All AI models exhausted without a valid response', 503)
    this.name = 'ModelsExhaustedError'
  }
}

// ── Zod validation schemas ────────────────────────────────────────────────────

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
})

export const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(100),
  company_name: z.string().min(1).max(200),
})

// Scoring v2 — independent 0-100 importance per dimension, with sub-dimensions.
// No "sum to 100" constraint; backend normalizes via weighted averages.
const dimensionConfigSchema = z.object({
  importance: z.number().min(0).max(100),
  sub_dimensions: z.record(z.string(), z.number().min(0).max(100)),
})

const scoringDimensionsSchema = z.object({
  skills: dimensionConfigSchema,
  experience: dimensionConfigSchema,
  education: dimensionConfigSchema,
  achievements: dimensionConfigSchema,
})

const DEFAULT_DIMENSIONS = {
  skills:       { importance: 80, sub_dimensions: { technical: 90, soft: 60, domain: 70 } },
  experience:   { importance: 70, sub_dimensions: { years_relevant: 80, industry_match: 60, leadership: 50 } },
  education:    { importance: 50, sub_dimensions: { degree_level: 60, field_relevance: 70, certifications: 40 } },
  achievements: { importance: 60, sub_dimensions: { impact: 80, recognition: 50 } },
}

export const createJobSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().optional(),
  department: z.string().optional(),
  location: z.string().optional(),
  employment_type: z.enum(['full_time', 'part_time', 'contract']).default('full_time'),
  experience_level: z.enum(['junior', 'mid', 'senior', 'lead']).default('mid'),
  salary_range: z.string().optional(),
  required_skills: z.array(z.string()).default([]),
  nice_to_have_skills: z.array(z.string()).default([]),
  min_years_experience: z.number().min(0).transform(Math.round).default(0),
  education_requirement: z.enum(['none', 'bachelors', 'masters', 'phd']).optional(),
  scoring_dimensions: scoringDimensionsSchema.default(DEFAULT_DIMENSIONS),
  jd_parse_id: z.string().uuid().optional(),
})

export const updateJobSchema = createJobSchema.partial().extend({
  status: z.enum(['active', 'paused', 'closed']).optional(),
  // null clears it: "no education stated". Left out, it stays as it is (SYN-079).
  education_requirement: z.enum(['none', 'bachelors', 'masters', 'phd']).nullable().optional(),
})

export const listJobsSchema = z.object({
  status: z.enum(['active', 'paused', 'closed']).optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
})

/**
 * Every stage a candidate can be in. The one list for both setting a stage and
 * filtering by one — keep frontend/lib/stages.ts in step with it.
 */
export const CANDIDATE_STAGES = ['new', 'shortlisted', 'scheduled', 'inprogress', 'feedback', 'hired', 'rejected'] as const

/**
 * Where a candidate came from (SYN-041), chosen at upload. Migration 0020's
 * CHECK holds the same list — keep frontend/lib/sources.ts in step with it.
 */
export const CANDIDATE_SOURCES = ['direct', 'linkedin', 'referral', 'job_board', 'agency', 'other'] as const

export const updateCandidateSchema = z.object({
  status: z.enum(CANDIDATE_STAGES).optional(),
})

export const listCandidatesSchema = z.object({
  job_id: z.string().optional(),
  // A real stage or nothing. It used to be any string, so a filter for a stage
  // that does not exist ("applied") came back empty instead of failing (SYN-006).
  status: z.enum(CANDIDATE_STAGES).optional(),
  min_score: z.coerce.number().optional(),
  // Part of a name or an email address (SYN-022). Blank means no filter.
  search: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(200).default(20),
})

/** The most uploads one `GET /api/candidates/processing` answers for (SYN-139). */
export const PROCESSING_IDS_MAX = 100

/** `ids=a,b,c`: the candidates of the uploads a dialog is following. A repeated id counts once. */
export const processingStatusSchema = z.object({
  ids: z.string()
    .transform((s) => [...new Set(s.split(',').filter(Boolean))])
    .pipe(z.array(z.string().regex(/^[\w-]{1,64}$/)).min(1).max(PROCESSING_IDS_MAX)),
})

/** Same limit the schedule form shows (0/500). */
export const MEETING_NOTES_MAX = 500

/** Same limit the schedule form shows for the invitation message (0/2000). */
export const CANDIDATE_MESSAGE_MAX = 2000

/** The interview statuses the product writes and the UI understands. */
export const INTERVIEW_STATUSES = ['scheduled', 'completed'] as const

export const updateInterviewSchema = z.object({
  status: z.enum(INTERVIEW_STATUSES).optional(),
  meeting_notes: z.string().max(MEETING_NOTES_MAX).optional(),
  /** A new interviewer for a scheduled interview (SYN-166). Sent alone: the route does nothing else with it. */
  interviewer_id: z.string().min(1).max(64).optional(),
}).refine((b) => b.interviewer_id === undefined || (b.status === undefined && b.meeting_notes === undefined), {
  message: 'Send interviewer_id alone, without status or meeting_notes.',
  path: ['interviewer_id'],
})

export const createInterviewSchema = z.object({
  candidate_id: z.string(),
  job_id: z.string(),
  interviewer_id: z.string().optional(),
  interviewer_email: z.string().email().optional(),
  interview_type_id: z.string().optional(),
  // SYN-027: a past time is refused here, not only in the form.
  scheduled_at: z.string().datetime().refine((v) => Date.parse(v) > Date.now(), {
    message: 'scheduled_at must be in the future',
  }),
  // SYN-002: the zone the recruiter picked; emails render in it. Optional for
  // older clients — a missing zone renders in UTC.
  timezone: z.string().refine(isValidTimeZone, {
    message: 'timezone must be an IANA timezone name, e.g. America/Los_Angeles',
  }).optional(),
  duration_minutes: z.number().int().min(15).max(480).default(60),
  // https only: every email prints the link through safeHref(), which allows
  // nothing else, so an http:// link was a dead link in the emails (SYN-088).
  // A bare host ("zoom.us/j/1") gets https://; blank is no link.
  video_link: z.string().trim().transform(v => {
    if (!v) return undefined
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`
  }).pipe(z.string().url().refine(v => /^https:\/\//i.test(v), {
    message: 'The meeting link must start with https:// — emails open secure links only',
  }).optional()).optional(),
  meeting_notes: z.string().max(MEETING_NOTES_MAX).optional(),
  candidate_email_override: z.string().email().optional(),
  // SYN-009: the recruiter's wording for the candidate's invitation. Plain
  // text; blank counts as "use the standard message".
  candidate_message: z.string().max(CANDIDATE_MESSAGE_MAX, {
    message: `The message to the candidate must be ${CANDIDATE_MESSAGE_MAX} characters or fewer`,
  }).transform((v) => v.trim() || undefined).optional(),
})

// SYN-110: a new time for a scheduled interview. The zone and the length stay
// as they are unless sent; the time follows the same rules as a new interview.
export const rescheduleInterviewSchema = createInterviewSchema.pick({ scheduled_at: true, timezone: true }).extend({
  duration_minutes: z.number().int().min(15).max(480).optional(),
})

/**
 * The most characters each text of interview feedback takes (SYN-119): the
 * limit the feedback form shows (0/2000), counted as the form counts it, by
 * the text's `length`. Feedback stored before the limit stays as it is.
 */
export const FEEDBACK_TEXT_MAX = 2000

export const submitFeedbackSchema = z.object({
  technical_score: z.number().int().min(1).max(5),
  communication_score: z.number().int().min(1).max(5),
  problem_solving_score: z.number().int().min(1).max(5),
  culture_score: z.number().int().min(1).max(5),
  strengths: z.string().max(FEEDBACK_TEXT_MAX).optional(),
  weaknesses: z.string().max(FEEDBACK_TEXT_MAX).optional(),
  notes: z.string().max(FEEDBACK_TEXT_MAX).optional(),
  recommendation: z.enum(['strong_yes', 'yes', 'maybe', 'no', 'strong_no']),
})

export const createInterviewTypeSchema = z.object({
  name: z.string().min(1).max(100),
  duration_minutes: z.number().int().min(15).max(480).default(60),
  description: z.string().optional(),
  required: z.boolean().default(true),
  position: z.number().int().min(0).default(0),
})

export const updateEmailPreferencesSchema = z.object({
  resume_notifications: z.boolean().optional(),
  interview_notifications: z.boolean().optional(),
  feedback_notifications: z.boolean().optional(),
  reminder_notifications: z.boolean().optional(),
})
