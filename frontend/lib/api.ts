import type { DegreeLevel } from './candidate-filters'
import type { StoredUser } from './auth'
import type { UploadProgressItem } from './upload-status'
import type { AuditItem } from './audit'

export interface PaginatedData<T> {
  items: T[]
  pagination: { total: number; page: number; limit: number; pages: number; has_more: boolean }
}

export interface DimensionConfig {
  importance: number
  sub_dimensions: Record<string, number>
}

export interface ScoringDimensions {
  skills: DimensionConfig
  experience: DimensionConfig
  education: DimensionConfig
  achievements: DimensionConfig
}

export interface ApiJob {
  id: string; company_id: string; recruiter_id: string; title: string
  description: string | null; department: string | null; location: string | null
  employment_type: string; experience_level: string; salary_range: string | null
  status: string; scoring_dimensions: ScoringDimensions; scoring_weights: Record<string, number> | null
  required_skills: string[]; nice_to_have_skills: string[]; min_years_experience: number
  education_requirement: string | null; jd_url: string | null; created_at: string; updated_at: string
  candidate_count?: number
  jd_attached?: boolean  // POST/PATCH response only, when jd_parse_id was sent
}

export type SkillVerdict = 'evidenced' | 'claimed' | 'transferable' | 'missing'
export interface ApiSkillMatch {
  skill: string; requirement: 'required' | 'nice_to_have'; verdict: SkillVerdict
  evidence: string | null; via: string | null
}
export type DimensionKey = 'skills' | 'experience' | 'education' | 'achievements'
/** Snapshot taken at score time — see backend services/scoring/attribution.ts. */
export interface ApiScoreAttribution {
  version: 1
  contributions: Record<DimensionKey | 'semantic', number>
  importances: Record<DimensionKey, number>
  llmWeight: number; semanticWeight: number
  subDimensions: Record<DimensionKey, Record<string, number>>
}

export interface ApiCandidate {
  /** The title of the candidate's job — on list rows only (SYN-035). */
  job_title?: string | null
  /** The name the uploaded file had — from `GET /api/candidates/:id` (null for an interviewer) and the answer of `PATCH`; list rows do not have it (SYN-116). */
  file_name?: string | null
  id: string; job_id: string; company_id: string; name: string; email: string | null
  phone: string | null; location: string | null; resume_url: string | null
  technical_skills: string[]; professional_experience: unknown[]; education_details: unknown[]
  certifications: string[]; achievements: string[]; overall_score: number | null
  semantic_score: number | null; skills_score: number | null; experience_score: number | null
  education_score: number | null; achievements_score: number | null; ai_analysis: string | null
  status: string; processing_status: string; created_at: string; updated_at: string
  /** Why processing failed, when processing_status is 'error'. */
  processing_error?: string | null
  /** A failed upload that "Add anyway" can send on. Only `GET /api/candidates/:id` sends it (SYN-128). */
  can_add_anyway?: boolean
  /** Detail endpoint only. [] = scored before skill matching shipped. */
  skill_matches?: ApiSkillMatch[]
  score_attribution?: ApiScoreAttribution | null
}

/**
 * A candidate as a list returns it: what a list, a card or the pipeline board
 * shows. The resume detail comes with `candidatesApi.get()` only — screens
 * load whole lists, so a list row has to stay light (SYN-070).
 */
export type ApiCandidateSummary = Omit<ApiCandidate,
  'professional_experience' | 'education_details' | 'certifications' | 'achievements' | 'ai_analysis' | 'skill_matches' | 'score_attribution'> & {
  /** Years worked, read from the resume's job dates; null when it gives none (SYN-112). */
  years_experience: number | null
  /** The highest degree the resume names; null when none can be read (SYN-112). */
  highest_degree: DegreeLevel | null
}

/** Interview questions, with the gaps they are aimed at (empty lists when the candidate has no skill check). */
export interface GeneratedQuestions {
  questions: { q: string; why: string }[]
  focus?: { missing: string[]; unverified: string[] }
}

/** A resume whose processing failed. Listed apart from candidates — it is not one (SYN-008). */
export interface ApiFailedUpload {
  id: string; job_id: string
  /** The name read from the resume; null when it failed before being read. */
  name: string | null
  /** The name the uploaded file had; null when none was stored (SYN-116). */
  file_name: string | null
  reason: string
  /** False when the file itself was never stored. */
  has_file: boolean
  /** The document check refused it as not a resume, and its file is stored (SYN-106). */
  can_add_anyway: boolean
  created_at: string
}

export interface CandidateList extends PaginatedData<ApiCandidateSummary> {
  /** `items` holds at most 50; `total` is the full count. */
  failed_uploads: { items: ApiFailedUpload[]; total: number }
}

export interface ApiInterview {
  id: string; candidate_id: string; job_id: string; company_id: string
  /** The team member it is assigned to; null while only an address is invited, or nobody. */
  interviewer_id: string | null
  /** The address invited to run it, when that person has no account yet. */
  interviewer_email?: string | null
  /** The assigned team member's name, from the API — never the viewer's (SYN-082). */
  interviewer_name?: string | null
  interview_type_id: string | null; scheduled_at: string
  duration_minutes: number; video_link: string | null; meeting_notes: string | null
  /** IANA zone it was scheduled in; null for interviews created before it was stored. */
  timezone: string | null
  status: string; created_at: string; candidate_name?: string | null
  /** The title of the job the interview is for, from the API (SYN-035). */
  job_title?: string | null
}

export interface ApiInterviewFeedback {
  id: string; interview_id: string; interviewer_id: string
  technical_score: number | null; communication_score: number | null
  problem_solving_score: number | null; culture_score: number | null
  strengths: string | null; weaknesses: string | null; notes: string | null
  recommendation: string; ai_summary: string | null; created_at: string
}

export interface ApiInterviewType {
  id: string; company_id: string; name: string; duration_minutes: number
  description: string | null; required: number; position: number; created_at: string
}

export interface AnalyticsSummary {
  total_candidates: number; total_interviews: number; total_hired: number
  avg_score: number; avg_time_to_hire_days: number; active_jobs: number
}

/** One action from the audit log (SYN-056). Null names: no actor recorded, a deleted candidate, a job not found. */
export interface ActivityItem {
  id: string
  action: 'candidate_added' | 'stage_changed' | 'interview_scheduled' | 'feedback_submitted' | 'candidate_deleted'
  actorName: string | null; candidateId: string | null; candidateName: string | null; jobTitle: string | null
  fromStage: string | null; toStage: string | null; createdAt: string
}

/** The company's AI usage today against its own daily allowance (SYN-046). */
export interface AiUsage {
  used: number; limit: number
  /** False when the limit is switched off. */
  enforced: boolean
  /** True when a resume uploaded now would not be fully processed today; it then waits for `resets_at`. */
  exhausted: boolean
  /** Which limit makes it so: the company's own allowance, or the cap every company shares. Null when not exhausted. */
  limited_by: 'company' | 'service' | null
  resets_at: string
}

export interface EmailStats {
  total: number; sent: number; delivered: number; bounced: number; failed: number
}

export interface ApiEmailLog {
  id: string; recipient_email: string; email_type: string; status: string
  subject: string | null; sent_at: string | null; created_at: string
  /** Why it failed or was not sent, in plain words (the API never sends the provider's own text); null when it was sent. */
  reason: string | null
}

export interface ApiEmailPreferences {
  resume_notifications: number; interview_notifications: number
  feedback_notifications: number; reminder_notifications: number
  unsubscribed_at: string | null
}

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787'

/**
 * The four calls that set or use the refresh cookie go to the app's OWN origin
 * (app/api/auth/[...path]/route.ts forwards them to the API). The app and the
 * API are different sites, so a cookie set by the API directly is a
 * third-party cookie — Safari never stores it, the session could not be
 * renewed, and users were signed out after 15 minutes (SYN-007). Everything
 * else authenticates with the Bearer header and goes straight to the API.
 */
const SAME_ORIGIN_AUTH = new Set(['/api/auth/login', '/api/auth/signup', '/api/auth/refresh', '/api/auth/logout', '/api/auth/accept-invite'])
const urlFor = (path: string): string => (SAME_ORIGIN_AUTH.has(path) ? path : `${API_URL}${path}`)

export class ApiError extends Error {
  constructor(public message: string, public status: number, public data?: unknown) {
    super(message)
  }
}

/**
 * The most specific message an API error carries: the first field-level
 * validation message from a 422 (e.g. "scheduled_at must be in the future"),
 * else the error's own message, else the fallback.
 */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback
  const details = err instanceof ApiError
    ? (err.data as { details?: { fieldErrors?: Record<string, unknown> } } | undefined)?.details
    : undefined
  const first = Object.values(details?.fieldErrors ?? {}).flat().find((m): m is string => typeof m === 'string' && m.length > 0)
  return first ?? (err.message || fallback)
}

/**
 * Why an AI action (generating questions) failed, in words a user can act on,
 * and whether trying again can help (SYN-059). A failure used to put the panel
 * back in its empty state with no message at all.
 */
export function aiFailure(err: unknown): { message: string; retry: boolean } {
  // Not an answer from the API: the request never got one.
  if (!(err instanceof ApiError)) {
    return { message: 'Could not reach the server. Check your connection, then try again.', retry: true }
  }
  // The session could not be renewed just now (SYN-048): nothing was asked of the AI, and trying again can work.
  if (err.message === REFRESH_UNAVAILABLE) return { message: REFRESH_UNAVAILABLE, retry: true }
  const said = err.message?.trim()
  if (err.status === 503) {
    // A daily AI limit: the server's sentence says which one and when it resets.
    if (said && /daily AI (allowance|limit)/i.test(said)) return { message: said, retry: false }
    // The D1/KV usage guard: its sentence is written for the operator, so say it plainly.
    if (said && /quota reached/i.test(said)) return { message: 'The service has reached its daily usage limit. It starts again at midnight UTC.', retry: false }
    return { message: 'The AI did not give a usable answer this time. This usually passes — try again.', retry: true }
  }
  if (err.status === 429) return { message: 'Too many requests just now. Wait a moment, then try again.', retry: true }
  if (err.status >= 500) return { message: 'Something went wrong on the server. Try again.', retry: true }
  // 4xx: the same request gets the same answer — show it, do not offer a retry.
  return { message: apiErrorMessage(err, 'This request could not be completed.'), retry: false }
}

// ── Refresh coalescing ────────────────────────────────────────────────────────

let _isRefreshing = false
let _refreshQueue: Array<{ resolve: () => void; reject: (e: unknown) => void }> = []

async function attemptRefresh(): Promise<void> {
  const res = await fetch(urlFor('/api/auth/refresh'), {
    method: 'POST',
    credentials: 'include',
  })
  if (!res.ok) throw new ApiError('Refresh failed', res.status)

  // Persist the new access token. Without this the refresh "succeeded" while
  // localStorage still held the EXPIRED token, so the replayed request sent a
  // dead credential and 401'd again. The body is the only place the API sends
  // the access token (SYN-068).
  try {
    const body = (await res.json()) as { data?: { token?: string } }
    const token = body?.data?.token
    if (token) {
      const { setToken } = await import('./auth')
      setToken(token)
    }
  } catch {
    // No usable body: the replay will 401 and end the session.
  }
}

/** What a request fails with when the session could not be renewed for a reason other than a refusal (SYN-048). */
export const REFRESH_UNAVAILABLE = 'Could not reach the server to keep you signed in. Check your connection, then try again.'

const REFRESH_RETRY_AFTER_MS = 10_000
/** The last refresh that failed without a refusal: when, and with which status (0 = no answer). */
let _refreshFailed: { at: number; status: number } | null = null

/** True when a failure means "signed out": the API refused. A 5xx, a limit or a dropped connection is not that. */
export function sessionEnded(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

/** True for a 403: the API refuses this user now, for example because their role changed since the page loaded. */
export function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403
}

/** Asks for a new access token now (the refresh the 401 path uses); throws if it fails. */
export const renewAccessToken = (): Promise<void> => doRefreshOnce()

/**
 * The session is over: forget the token and go to the sign-in page.
 *
 * It does not navigate from an account page (see isLoginPage): assigning
 * location.href to the current path is a full reload, and AuthContext probes
 * /api/auth/me on mount — so going to /login from /login was an endless reload
 * that looked like the app hanging, and burned through the rate limiter.
 */
function expireSession(removeToken: () => void): never {
  removeToken()
  if (typeof window !== 'undefined' && !isLoginPage()) window.location.href = '/login'
  throw new ApiError('Session expired', 401)
}

/**
 * Renews the session after a 401, for every kind of request.
 *
 * Only the API refusing the refresh (401, 403) ends the session. A dropped
 * connection or a 5xx from /api/auth/refresh used to end it too: the token
 * was removed and the user sent to sign in, in the middle of their work, for
 * a fault that had nothing to do with them (SYN-048). Now the token stays,
 * nothing navigates, and the request fails with an error that can be retried.
 *
 * A kept session must not hammer the refresh while it is down: every 401 from
 * a poller or a retry would ask again, and the refresh is rate limited per
 * address (by everyone together if AUTH_FORWARD_SECRET is missing, SYN-098). After such a failure, requests fail at once for
 * REFRESH_RETRY_AFTER_MS before the refresh is tried again.
 */
async function renewSession(removeToken: () => void): Promise<void> {
  if (_refreshFailed && Date.now() - _refreshFailed.at < REFRESH_RETRY_AFTER_MS) {
    throw new ApiError(REFRESH_UNAVAILABLE, _refreshFailed.status)
  }
  try {
    await doRefreshOnce()
    _refreshFailed = null
  } catch (error) {
    _refreshFailed = null
    if (sessionEnded(error)) expireSession(removeToken)
    _refreshFailed = { at: Date.now(), status: error instanceof ApiError ? error.status : 0 }
    throw new ApiError(REFRESH_UNAVAILABLE, _refreshFailed.status)
  }
}

/**
 * The ONE place that attaches auth and recovers from a 401.
 *
 * Every authenticated request must go through this. Four components previously
 * hand-rolled `Authorization: Bearer` with raw fetch, which meant no refresh —
 * so the resume viewer and the interview recordings broke silently the moment
 * the 15-minute access token expired, and stayed broken until a re-login.
 *
 * Headers are rebuilt AFTER the refresh so the replay uses the NEW token.
 */
export async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { getToken, removeToken } = await import('./auth')

  const build = (): RequestInit => {
    const token = getToken()
    const headers: Record<string, string> = { ...((init.headers as Record<string, string>) ?? {}) }
    if (token) headers['Authorization'] = `Bearer ${token}`
    return { ...init, headers, credentials: 'include' }
  }

  const first = await fetch(urlFor(path), build())
  if (first.status !== 401) return first

  await renewSession(removeToken)

  const retry = await fetch(urlFor(path), build())
  if (retry.status === 401) return expireSession(removeToken)
  return retry
}

/** Binary-safe authenticated GET — PDFs, recordings, any non-JSON body. */
export async function apiFetchBlob(path: string): Promise<Blob> {
  const res = await authedFetch(path)
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`, res.status)
  return res.blob()
}

async function waitForRefresh(): Promise<void> {
  return new Promise((resolve, reject) => {
    _refreshQueue.push({ resolve, reject })
  })
}

async function doRefreshOnce(): Promise<void> {
  if (_isRefreshing) {
    return waitForRefresh()
  }
  _isRefreshing = true
  try {
    await attemptRefresh()
    _refreshQueue.forEach(q => q.resolve())
  } catch (e) {
    _refreshQueue.forEach(q => q.reject(e))
    throw e
  } finally {
    _isRefreshing = false
    _refreshQueue = []
  }
}

/**
 * Routes where an expired session is the expected state, so bouncing to
 * /login is either a no-op reload or actively wrong. Kept as a prefix list
 * because /login carries a ?from= query string.
 */
// /invite/: the invitee has no account yet (SYN-003) — the form must stay.
const AUTH_PAGES = ['/login', '/signup', '/invite/', '/forgot-password', '/reset-password/', '/confirm-email/']

function isLoginPage(): boolean {
  if (typeof window === 'undefined') return false
  const { pathname } = window.location
  // "/" is the public landing page, matched exactly (every path starts with it).
  // Without it a signed-out visitor was sent to /login before reading it (SYN-076).
  return pathname === '/' || AUTH_PAGES.some((p) => pathname.startsWith(p))
}

// ── apiFetch ──────────────────────────────────────────────────────────────────

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const { getToken, removeToken } = await import('./auth')
  // Built per attempt: the replay after a refresh must carry the NEW token.
  const buildHeaders = (): Record<string, string> => {
    const token = getToken()
    return {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) ?? {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }
  }

  const res = await fetch(urlFor(path), {
    ...options,
    headers: buildHeaders(),
    credentials: 'include',
  })

  // A 401 from a sign-in call is its answer (wrong password), not an expired
  // session: refreshing would be pointless and showed "Session expired" on the
  // login form (SYN-064).
  if (res.status === 401 && !SAME_ORIGIN_AUTH.has(path)) {
    // Two distinct stages. Which one failed decides whether the session is
    // dead — the HTTP status alone does not, and inferring it from the status
    // produced two opposite bugs: a 403/422/500 on the replay logged the user
    // out, while a failed refresh left a dead session in place.

    // Stage 1 — refresh. A refusal ends the session; any other failure is retryable.
    await renewSession(removeToken)

    // Stage 2 — replay. The session is valid now, so anything other than
    // another 401 is an ordinary API error and must NOT clear the session.
    const retryRes = await fetch(urlFor(path), {
      ...options,
      headers: buildHeaders(),
      credentials: 'include',
    })
    if (retryRes.status === 401) return expireSession(removeToken)

    const retryJson = await retryRes
      .json()
      .catch(() => null) as { success: boolean; data: T; error: string | null } | null

    if (!retryRes.ok || !retryJson?.success) {
      throw new ApiError(retryJson?.error ?? `HTTP ${retryRes.status}`, retryRes.status, retryJson)
    }
    return retryJson.data
  }

  // An error page that is not JSON (a gateway's HTML) is still an answer with
  // a status — not a SyntaxError that callers would read as "no connection".
  const json = await res.json().catch(() => null) as { success: boolean; data: T; error: string | null } | null

  if (!res.ok || !json?.success) {
    throw new ApiError(json?.error ?? `HTTP ${res.status}`, res.status, json)
  }
  return json.data
}

// ── apiUpload ─────────────────────────────────────────────────────────────────

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const { getToken, removeToken } = await import('./auth')
  // Built per attempt: the replay after a refresh must carry the NEW token.
  const uploadHeaders = (): Record<string, string> => {
    const token = getToken()
    return token ? { Authorization: `Bearer ${token}` } : {}
  }

  const res = await fetch(urlFor(path), {
    method: 'POST',
    body: formData,
    headers: uploadHeaders(),
    credentials: 'include',
  })

  if (res.status === 401) {
    // The same two stages as apiFetch. This used to be one try/catch around both:
    // a 422 for the file on the replay, or a dropped connection, signed the user out.
    await renewSession(removeToken)

    const retryRes = await fetch(urlFor(path), {
      method: 'POST',
      body: formData,
      headers: uploadHeaders(),
      credentials: 'include',
    })
    if (retryRes.status === 401) return expireSession(removeToken)

    const retryJson = await retryRes.json().catch(() => null) as { success: boolean; data: T; error: string | null } | null
    if (!retryRes.ok || !retryJson?.success) throw new ApiError(retryJson?.error ?? `HTTP ${retryRes.status}`, retryRes.status)
    return retryJson.data
  }

  const json = await res.json() as { success: boolean; data: T; error: string | null }
  if (!res.ok || !json.success) throw new ApiError(json.error ?? `HTTP ${res.status}`, res.status)
  return json.data
}

// Group: Auth
export const authApi = {
  login: (email: string, password: string) =>
    apiFetch<{ user: StoredUser }>('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email, password })
    }),
  signup: (email: string, password: string, name: string, company_name: string) =>
    apiFetch<{ user: StoredUser; company: { id: string; name: string } }>('/api/auth/signup', {
      method: 'POST', body: JSON.stringify({ email, password, name, company_name })
    }),
  me: () => apiFetch<StoredUser>('/api/auth/me'),
  /**
   * Could a session be resumed? Asked of the app's own origin, which alone can
   * see the refresh cookie — so a visitor with no session is not sent to the
   * API for a 401 (SYN-031). Anything but a clear "no" counts as possible: a
   * check that fails must never sign a user out.
   */
  sessionPossible: async (): Promise<boolean> => {
    try {
      // A time limit: a check that hangs must not hold the page; the abort is caught below as "possible".
      const res = await fetch('/api/auth/session', { credentials: 'include', signal: AbortSignal.timeout(5000) })
      if (!res.ok) return true
      const body = (await res.json()) as { session?: unknown }
      return body.session !== false
    } catch {
      return true
    }
  },
  logout: () => apiFetch<{ message: string }>('/api/auth/logout', { method: 'POST' }),
  /** What an invitation link is for. Public: the token in the link is the credential. */
  invitation: (token: string) => apiFetch<InvitationInfo>(`/api/auth/invitations/${encodeURIComponent(token)}`),
  acceptInvite: (token: string, name: string, password: string) =>
    apiFetch<{ user: StoredUser; token?: string }>('/api/auth/accept-invite', {
      method: 'POST', body: JSON.stringify({ token, name, password })
    }),
  /** Asks for a reset link. The answer is the same for every address — it never says whether an account exists. */
  requestPasswordReset: (email: string) =>
    apiFetch<{ message: string }>('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),
  /** Whether a reset link can still be used, and for which account. The token goes in the body, never in a URL sent to the API. */
  checkPasswordReset: (token: string) =>
    apiFetch<{ email: string }>('/api/auth/reset-password/check', { method: 'POST', body: JSON.stringify({ token }) }),
  /** Sets the new password. Creates no session: the user signs in with it next. */
  resetPassword: (token: string, password: string) =>
    apiFetch<{ message: string }>('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ token, password }) }),
  /** Changes the signed-in user's name (SYN-091). */
  rename: (name: string) =>
    apiFetch<StoredUser>('/api/auth/me', { method: 'PATCH', body: JSON.stringify({ name }) }),
  /** Emails a link to the new address; the address changes only when it is opened. Needs the current password. */
  requestEmailChange: (email: string, password: string) =>
    apiFetch<{ message: string }>('/api/auth/email-change', { method: 'POST', body: JSON.stringify({ email, password }) }),
  /** Public: the token from the emailed link is the credential. It goes in the body, never in a URL sent to the API. */
  confirmEmailChange: (token: string) =>
    apiFetch<{ email: string }>('/api/auth/email-change/confirm', { method: 'POST', body: JSON.stringify({ token }) }),
}

// Group: Team (recruiter and admin)
export interface TeamMember {
  id: string; name: string; email: string; role: string; created_at: string
  /** A removed member is listed after the active ones. */
  status: 'active' | 'removed'
  removed_at: string | null
  scheduled_interviews: number
}
export interface TeamInvitation {
  id: string; email: string; role: string; created_at: string; expires_at: string
  /** Past its expiry: the link no longer works until the invitation is sent again. */
  expired: boolean
  invited_by_name: string | null
  invited_by_id: string | null
}
export interface InvitationInfo { email: string; role: string; company_name: string; invited_by: string | null; expires_at: string }

export const teamApi = {
  /** `you` is the caller's user id. */
  get: () => apiFetch<{ members: TeamMember[]; invitations: TeamInvitation[]; you: string }>('/api/team'),
  /** Inviting an address that is already invited sends a new link; the old one stops working. */
  invite: (email: string, role: string) => apiFetch<TeamInvitation>('/api/team/invitations', { method: 'POST', body: JSON.stringify({ email, role }) }),
  /** Admin only. */
  changeRole: (id: string, role: string) => apiFetch<Pick<TeamMember, 'id' | 'name' | 'email' | 'role' | 'status'>>(`/api/team/members/${id}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
  revoke: (id: string) => apiFetch<{ revoked: true; id: string }>(`/api/team/invitations/${id}`, { method: 'DELETE' }),
  /** Admin only. The member's scheduled interviews are left with no interviewer; strong invitations they sent are withdrawn. */
  remove: (id: string) => apiFetch<{ id: string; status: 'removed'; unassigned_interviews: number; withdrawn_invitations: number }>(`/api/team/members/${id}/remove`, { method: 'POST' }),
  /** Admin only. */
  restore: (id: string) => apiFetch<{ id: string; status: 'active'; role: string }>(`/api/team/members/${id}/restore`, { method: 'POST' }),
}

// Group: Jobs
export const jobsApi = {
  list: (params?: Record<string, string>) =>
    apiFetch<PaginatedData<ApiJob>>(`/api/jobs?${new URLSearchParams(params ?? {})}`),
  get: (id: string) => apiFetch<ApiJob>(`/api/jobs/${id}`),
  create: (data: unknown) => apiFetch<ApiJob>('/api/jobs', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: unknown) => apiFetch<ApiJob>(`/api/jobs/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  /** Refused with 409 while the job has candidates or failed uploads. To stop hiring and keep the history, set status to closed. */
  delete: (id: string) => apiFetch<{ deleted: true; id: string }>(`/api/jobs/${id}`, { method: 'DELETE' }),
}

// Group: Candidates
export const candidatesApi = {
  list: (params?: Record<string, string>) =>
    apiFetch<CandidateList>(`/api/candidates?${new URLSearchParams(params ?? {})}`),
  get: (id: string) => apiFetch<ApiCandidate>(`/api/candidates/${id}`),
  /** The processing state of a batch of uploads in one request (SYN-139); at most UPLOAD_PROGRESS_IDS_MAX ids. An id that is not a candidate is left out. */
  processing: (ids: string[]) => apiFetch<{ items: UploadProgressItem[] }>(`/api/candidates/processing?ids=${ids.join(',')}`),
  /** Answers 202 at once; processing runs on a queue — follow it with useUploadProgress(). */
  upload: (file: File, jobId: string, source?: string) => {
    const form = new FormData()
    form.append('file', file)
    form.append('jobId', jobId)
    if (source) form.append('source', source)
    return apiUpload<{ candidateId: string }>('/api/candidates/upload', form)
  },
  update: (id: string, data: { status?: string }) =>
    apiFetch<ApiCandidate>(`/api/candidates/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  delete: (id: string) => apiFetch<{ deleted: boolean }>(`/api/candidates/${id}`, { method: 'DELETE' }),
  /** Processes a file the document check refused, without the check (SYN-106). 409 for anything else. */
  addAnyway: (id: string) => apiFetch<{ candidateId: string }>(`/api/candidates/${id}/add-anyway`, { method: 'POST' }),
  /** Cached for 7 days per candidate; `regenerate` asks the model again and replaces the cached answer. */
  generateQuestions: (id: string, regenerate = false) =>
    apiFetch<GeneratedQuestions>(`/api/candidates/${id}/questions`, { method: 'POST', body: regenerate ? JSON.stringify({ regenerate: true }) : undefined }),
}

// Group: Interviews
export const interviewsApi = {
  list: (params?: Record<string, string>) =>
    apiFetch<PaginatedData<ApiInterview>>(`/api/interviews?${new URLSearchParams(params ?? {})}`),
  get: (id: string) => apiFetch<ApiInterview>(`/api/interviews/${id}`),
  create: (data: unknown) => apiFetch<ApiInterview>('/api/interviews', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: unknown) =>
    apiFetch<ApiInterview>(`/api/interviews/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  /** Names another interviewer for a scheduled interview; `interviewer_id` goes alone. */
  assign: (id: string, interviewerId: string) =>
    apiFetch<ApiInterview>(`/api/interviews/${id}`, { method: 'PATCH', body: JSON.stringify({ interviewer_id: interviewerId }) }),
  // SYN-110: recruiter only; both people are emailed.
  cancel: (id: string) => apiFetch<ApiInterview>(`/api/interviews/${id}/cancel`, { method: 'POST' }),
  reschedule: (id: string, data: { scheduled_at: string; timezone?: string; duration_minutes?: number }) =>
    apiFetch<ApiInterview>(`/api/interviews/${id}/reschedule`, { method: 'POST', body: JSON.stringify(data) }),
  submitFeedback: (id: string, data: unknown) =>
    apiFetch<unknown>(`/api/interviews/${id}/feedback`, { method: 'POST', body: JSON.stringify(data) }),
  getFeedback: (id: string) =>
    apiFetch<ApiInterviewFeedback | null>(`/api/interviews/${id}/feedback`),
}

// Group: Analytics
export const analyticsApi = {
  funnel: () => apiFetch<{ status: string; count: number }[]>('/api/analytics/funnel'),
  timeToHire: () => apiFetch<{ month: string; avg_days: number; count: number }[]>('/api/analytics/time-to-hire'),
  summary: () => apiFetch<AnalyticsSummary>('/api/analytics/summary'),
  activity: () => apiFetch<ActivityItem[]>('/api/analytics/activity'),
  emailStats: () => apiFetch<EmailStats>('/api/analytics/email-stats'),
  aiUsage: () => apiFetch<AiUsage>('/api/analytics/ai-usage'),
  /** Candidates per source, with hires and average score (SYN-041). `source` null: not recorded. */
  sources: () => apiFetch<{ source: string | null; candidates: number; hired: number; avg_score: number | null }[]>('/api/analytics/sources'),
  /** Feedback per interview round, and how much recommends hiring (SYN-041). `round` null: an interview with no round. */
  rounds: () => apiFetch<{ round_id: string | null; round: string | null; feedback: number; recommended: number }[]>('/api/analytics/rounds'),
}

// Group: Settings (interview types)
export const settingsApi = {
  listTypes: () => apiFetch<ApiInterviewType[]>('/api/interview-types'),
  createType: (data: unknown) => apiFetch<ApiInterviewType>('/api/interview-types', { method: 'POST', body: JSON.stringify(data) }),
  updateType: (id: string, data: unknown) => apiFetch<ApiInterviewType>(`/api/interview-types/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteType: (id: string) => apiFetch<{ deleted: boolean }>(`/api/interview-types/${id}`, { method: 'DELETE' }),
}

// Group: Audit log
export const auditApi = {
  /** One page of 50 rows, newest first (SYN-172). Admin only: the API reads the caller's stored role on each request. */
  list: (page: number) => apiFetch<PaginatedData<AuditItem>>(`/api/audit-log?page=${page}`),
}

// Group: Email
export const emailApi = {
  logs: (params?: Record<string, string>) =>
    apiFetch<PaginatedData<ApiEmailLog>>(`/api/email/logs?${new URLSearchParams(params ?? {})}`),
  preferences: () => apiFetch<ApiEmailPreferences>('/api/email/preferences'),
  updatePreferences: (data: Partial<ApiEmailPreferences>) =>
    apiFetch<ApiEmailPreferences>('/api/email/preferences', { method: 'PATCH', body: JSON.stringify(data) }),
}
