import type { ResumeQueueMessage } from '../queue/messages'

export interface Env {
  // ── Cloudflare bindings (wrangler.toml — NOT runtime env vars) ─────────────
  // NOTE: D1, R2, KV, Vectorize, AI are injected as typed objects by the CF
  // runtime. You never read raw IDs at runtime — that's wrangler.toml's job.
  DB: D1Database
  RESUME_BUCKET: R2Bucket
  KV_CACHE: KVNamespace
  VECTORIZE: VectorizeIndex
  AI: Ai
  RESUME_QUEUE: Queue<ResumeQueueMessage>  // [[queues.producers]] — resume processing + candidate purge
  RATE_LIMITER?: RateLimit   // [[ratelimits]] binding — optional so tests/old configs still boot
  SIGNUP_RATE_LIMITER?: RateLimit // [[ratelimits]] binding: sign-ups per IP, 10 a minute (SYN-050); optional like RATE_LIMITER

  // ── Secrets (.dev.vars locally / wrangler secret put in production) ────────
  JWT_SECRET: string
  RESEND_API_KEY: string
  RESEND_WEBHOOK_SECRET: string
  BREVO_API_KEY: string
  AUTH_FORWARD_SECRET?: string // shared with the frontend's auth forwarder: its client-IP header counts only with this key (SYN-098); unset = ignored

  // ── Runtime vars (wrangler.toml [vars] — safe to commit, not secret) ───────

  // App
  ENVIRONMENT: string
  FRONTEND_ORIGIN: string            // CORS allowed origin + base URL for email links

  // Auth
  JWT_EXPIRY_SECONDS: string         // default: "900" (15 min)
  REFRESH_TOKEN_EXPIRY_SECONDS: string // default: "2592000" (30 days)

  // File upload
  MAX_UPLOAD_BYTES: string           // default: "10485760" (10 MB)
  ALLOWED_FILE_TYPES: string         // default: "pdf,docx" (comma-separated)

  // LLM — Workers AI native models (change in wrangler.toml without touching code)
  LLM_MODEL_PRIMARY: string          // default: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" (parsing, questions)
  LLM_MODEL_FALLBACK: string         // default: "@cf/openai/gpt-oss-120b"
  LLM_SCORE_MODEL_PRIMARY?: string   // default: "@cf/openai/gpt-oss-120b"   (candidate scoring)
  LLM_SCORE_MODEL_FALLBACK?: string  // default: "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
  LLM_TEMPERATURE: string            // default: "0.1"
  LLM_MAX_TOKENS: string             // default: "2000"
  NEURONS_DAILY_LIMIT: string        // default: "10000" — hard cap for all companies together, stops AI calls when reached
  NEURONS_COMPANY_DAILY_LIMIT?: string // default: half of NEURONS_DAILY_LIMIT — what one company may use in a day (SYN-046)
  UPLOADS_COMPANY_DAILY_LIMIT?: string // default: "200" — resumes one company may upload in a day; applies when RATE_LIMIT_ENABLED
  LLM_LIMITS_ENABLED: string         // default: "true" — "false" keeps counting Neurons but never blocks

  // Scoring composition
  SCORE_LLM_WEIGHT: string           // default: "0.70"  (LLM dimension scores %)
  SCORE_SEMANTIC_WEIGHT: string      // default: "0.30"  (cosine similarity %)
  SCORE_HIGH_THRESHOLD: string       // default: "80"    (strong match threshold)
  SCORE_MEDIUM_THRESHOLD: string     // default: "60"    (medium match threshold)

  // KV cache TTLs (seconds)
  CACHE_PARSE_TTL: string            // default: "2592000" (30 days)
  CACHE_EMBED_TTL: string            // default: "2592000" (30 days)
  CACHE_SCORE_TTL: string            // default: "604800"  (7 days)

  // Email
  EMAIL_PROVIDER: string             // "brevo" | "resend" — required; anything else stops the email queue
  EMAIL_FALLBACK_PROVIDER: string    // "" (none) | "brevo" | "resend" — tried when EMAIL_PROVIDER fails; must differ
  EMAIL_FROM_NAME: string            // sender name, both providers — default: "Synthire"
  BREVO_FROM_EMAIL: string           // Brevo sender address (a sender verified in Brevo)
  RESEND_FROM_EMAIL: string          // Resend sender address (needs a verified domain to reach anyone but the owner)
  EMAIL_QUEUE_BATCH_SIZE: string     // default: "10"
  EMAIL_MAX_RETRIES: string          // default: "3"
  EMAIL_RETRY_BACKOFF_SECONDS: string // default: "60"

  // Rate limiting — native [[ratelimits]] binding, NOT KV (see middleware/rate-limit.ts)
  RATE_LIMIT_ENABLED: string         // default: "true"
  RATE_LIMIT_REQUESTS: string        // mirrors [[ratelimits]] simple.limit (for Retry-After/docs)
  RATE_LIMIT_WINDOW_SECONDS: string  // mirrors [[ratelimits]] simple.period

  // Login brute-force limiter (security control — intentionally has no kill switch)
  LOGIN_MAX_ATTEMPTS: string           // default: "5"
  LOGIN_ATTEMPT_WINDOW_SECONDS: string // default: "60"

  // D1 + KV daily quota guardrails (~90% of Workers Free allowances)
  QUOTA_LIMITS_ENABLED: string       // default: "true"
  D1_MAX_ROWS_READ_DAILY: string     // default: "4500000"  (free tier: 5,000,000/day)
  D1_MAX_ROWS_WRITTEN_DAILY: string  // default: "90000"    (free tier:   100,000/day)
  KV_MAX_READS_DAILY: string         // default: "90000"    (free tier:   100,000/day)
  KV_MAX_WRITES_DAILY: string        // default: "900"      (free tier:     1,000/day)

  // R2 budget guardrails — prevents accidental overage on free tier
  // Class A (PutObject)  = paid: $4.50/million, 1M free/month
  // Class B (GetObject)  = paid: $0.36/million, 10M free/month
  // DeleteObject         = FREE — not tracked
  R2_LIMITS_ENABLED: string          // default: "true"
  R2_MAX_STORAGE_BYTES: string       // default: "10737418240" (10 GB free tier)
  R2_MAX_CLASS_A_OPS_MONTHLY: string // default: "900000"  (90% of 1M free tier)
  R2_MAX_CLASS_B_OPS_MONTHLY: string // default: "9000000" (90% of 10M free tier)

  // Monitoring (optional — leave empty to disable)
  SENTRY_DSN?: string
}
