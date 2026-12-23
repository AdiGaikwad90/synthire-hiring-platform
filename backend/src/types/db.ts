// Row types matching D1 schema — all JSON fields are TEXT in SQLite

export interface CompanyRow {
  id: string
  name: string
  plan: string
  created_at: string
}

export interface UserRow {
  id: string
  company_id: string
  email: string
  password_hash: string
  name: string
  role: string
  status: string
  removed_at: string | null
  created_at: string
}

export interface JobRow {
  id: string
  company_id: string
  recruiter_id: string
  title: string
  description: string | null
  department: string | null
  location: string | null
  employment_type: string
  experience_level: string
  salary_range: string | null
  status: string
  scoring_weights: string  // JSON TEXT
  required_skills: string  // JSON TEXT
  nice_to_have_skills: string  // JSON TEXT
  min_years_experience: number
  education_requirement: string | null
  jd_url: string | null
  created_at: string
  updated_at: string
}

export interface CandidateRow {
  id: string
  job_id: string
  company_id: string
  name: string
  email: string | null
  phone: string | null
  location: string | null
  resume_url: string | null
  parsed_resume: string | null  // JSON TEXT
  technical_skills: string      // JSON TEXT
  professional_experience: string  // JSON TEXT
  education_details: string     // JSON TEXT
  certifications: string        // JSON TEXT
  achievements: string          // JSON TEXT
  overall_score: number | null
  semantic_score: number | null
  skills_score: number | null
  experience_score: number | null
  education_score: number | null
  achievements_score: number | null
  ai_analysis: string | null    // JSON TEXT
  score_attribution: string | null // JSON TEXT — ScoreAttribution, see services/scoring/attribution.ts
  status: string
  parsing_quality: number | null
  model_used: string | null
  processing_status: string
  processing_error: string | null
  created_at: string
  updated_at: string
  source: string | null  // one of CANDIDATE_SOURCES, or NULL (SYN-041)
  file_name: string | null  // the name the uploaded file had, or NULL (SYN-116)
  file_hash: string | null  // SHA-256 of the uploaded file as hex, or NULL (SYN-117); toCandidate() drops it
}

export interface InterviewTypeRow {
  id: string
  company_id: string
  name: string
  duration_minutes: number
  description: string | null
  required: number  // SQLite BOOLEAN (0/1)
  position: number
  created_at: string
}

export interface InterviewRow {
  id: string
  candidate_id: string
  job_id: string
  company_id: string
  /** The team member it is assigned to; null while only an address is invited (see `interviewer_email`), or nobody. */
  interviewer_id: string | null
  /** The address invited to run it, when that person has no account yet (0003). */
  interviewer_email: string | null
  interview_type_id: string | null
  scheduled_at: string
  duration_minutes: number
  video_link: string | null
  meeting_notes: string | null
  /** IANA zone it was scheduled in (0010); null for older interviews → emails use UTC. */
  timezone: string | null
  /** The address the candidate was invited at (0021); null for older interviews → the candidate's own. */
  candidate_email: string | null
  /** `scheduled`, `completed` (feedback sent) or `cancelled` (SYN-110). */
  status: string
  email_sent_at: string | null
  reminder_sent_at: string | null
  created_at: string
}

export interface InterviewFeedbackRow {
  id: string
  interview_id: string
  interviewer_id: string
  technical_score: number | null
  communication_score: number | null
  problem_solving_score: number | null
  culture_score: number | null
  strengths: string | null
  weaknesses: string | null
  notes: string | null
  recommendation: string
  ai_summary: string | null
  created_at: string
}

export interface EmailLogRow {
  id: string
  company_id: string | null
  recipient_email: string
  email_type: string
  resend_message_id: string | null
  subject: string | null
  sent_at: string | null
  delivered_at: string | null
  bounced_at: string | null
  complained_at: string | null
  status: string
  error_message: string | null
  created_at: string
  provider: string | null  // 'brevo' | 'resend'; null before migration 0011 or when nothing was sent
}

export interface EmailPreferencesRow {
  user_id: string
  resume_notifications: number      // BOOLEAN
  interview_notifications: number
  feedback_notifications: number
  reminder_notifications: number
  unsubscribe_token: string
  unsubscribed_at: string | null
  created_at: string
}

export interface EmailQueueRow {
  id: string
  recipient_email: string
  email_type: string
  template_data: string  // JSON TEXT
  scheduled_for: string
  sent_at: string | null
  failed_at: string | null
  retry_count: number
  max_retries: number
  last_error: string | null
  created_at: string
  claimed_at?: number | null
  status?: string
  limit_deferrals: number  // hour-long waits taken because every provider was at its limit
  company_id: string | null  // the company the email is sent for; null for none, and for rows from before SYN-067
}
