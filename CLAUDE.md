# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

---

## What this project is

**Synthire** — an AI-powered ATS. Two subprojects side by side:

- `backend/` — Cloudflare Workers API (Hono, D1, R2, KV, Vectorize, Workers AI)
- `frontend/` — Next.js 15 App Router UI

Both are wired end to end. `frontend/lib/data.ts` is dead mock data kept for demo reference — nothing imports it.

**Deeper docs load automatically when you work in those directories** — read them instead of re-deriving:

- `backend/CLAUDE.md` — config tiers, bindings, every route, service internals
- `frontend/CLAUDE.md` — folder layout, hooks, component conventions
- `frontend/FE_DESIGN_GUIDELINES.md` — visual/design rules for UI work

---

## Commands

```bash
cd backend  && npm run dev        # wrangler dev on :8787
cd frontend && npm run dev        # next dev on :3000

cd backend  && npm run typecheck  # must be 0 errors in src/
cd frontend && npm run typecheck  # must be 0 errors in src/
cd backend  && npm test           # vitest (run once); npm run test:watch to watch
cd backend  && npm run lint       # eslint (flat config, typescript-eslint) — clean
cd frontend && npm run lint       # next lint — has pre-existing findings, not a gate

cd backend  && npm run deploy     # applies D1 migrations, then deploys production
cd backend  && npm run deploy:staging
cd frontend && npm run deploy     # next-on-pages build + source maps to Sentry (then deleted) + wrangler pages deploy
```

Before first run, copy `backend/.dev.vars.example` → `backend/.dev.vars` and fill it in, and set `NEXT_PUBLIC_API_URL=http://localhost:8787` in `frontend/.env.local`. Cloudflare resource IDs are already committed in `backend/wrangler.toml`, but the resources themselves — the resume queue + DLQ, the dev Vectorize index, its metadata indexes, and the R2 lifecycle rule — are provisioned separately by `scripts/provision.sh dev|staging|production`; `wrangler deploy` fails if a bound queue doesn't exist yet. **Run `scripts/provision.sh production` before merging to main** — a push to main auto-deploys, so provisioning after the merge is too late. `npm run dev` now needs `wrangler login` first: dev Vectorize is a remote binding with no local simulator.

Both tsconfigs set `skipLibCheck: true`, so `typecheck` reports only your own code — a non-zero exit is a real error in `src/`, not dependency noise. Don't turn it off: `unpdf`, `mammoth`, and `tinybench` ship `.d.ts` files that produce ~88 errors under this repo's `lib`/`types` settings.

**CI/CD** (`.github/workflows/ci.yml`). On every push to `main`/`feature/**` and PRs to `main`: backend lint + typecheck + tests (unit *and* integration) + coverage thresholds, frontend lint + typecheck + tests + the Cloudflare Pages build (`npm run build:cf`, the deploy's own build, against the production API URL with no secrets) — a change that build refuses fails the check before the merge, and on `main` it stops every deploy job, backend included (SYN-094). The job is still named "Frontend — typecheck": branch protection requires that name.

**A push to `main` deploys automatically** — backend to Cloudflare Workers (migrations first), then the frontend to Pages. The one exception: when nothing but documentation (any `*.md` file, `docs/**`, `task_tracker/**`) differs from what production runs, the push is checked like any other but is not deployed (SYN-042). "What production runs" is the git ref `refs/deploy/production`: the workflow's last job moves it when the whole production deploy has finished, and its first job, `changes`, compares the push with it (`.github/ci/paths-since-deploy.sh`, then the rule `.github/ci/needs-deploy.sh`; their test `.github/ci/needs-deploy.test.sh` runs first). It compares with that ref, never with the previous push: a run that was superseded, or whose tests or deploy failed, did not finish a deploy, so the next push — even a backlog-only one — still deploys that code. No ref, or anything that cannot be compared, deploys. **After a deploy made by hand** (`npm run deploy`, the Cloudflare dashboard, a rollback) the ref no longer says what production runs — delete it, and the next push deploys: `git push origin :refs/deploy/production`. Each frontend deploy job builds with the Sentry variables (`NEXT_PUBLIC_SENTRY_DSN` repository variable, the environment, the commit as release), then runs `npm run sourcemaps`: the source maps go to Sentry with the `SENTRY_AUTH_TOKEN` secret and are deleted before the upload to Pages; a failed send only warns (SYN-095, `frontend/CLAUDE.md` → Error reporting). Set repository variable `DEPLOY_STAGING=true` to rehearse against staging first; unset means staging is skipped. A green run is not proof everything shipped — check the deploy jobs say `success`, not `skipped` (for the production deploy jobs, `skipped` is right only when the `changes` job's log says `deploy: false` — it prints the commit production runs and every path that differs from it; read that list before you trust the skip).

---

## Testing

@TESTING.md

`TESTING.md` is the automated strategy CI enforces — read it before writing a test.
`TESTING_RULES.md` is the mandatory live-app Playwright pass for every change (`TESTING.md` §10).

## Keeping these docs current

**Docs are part of the change, not a follow-up.** A PR that makes any of the
changes below and does not update the matching doc is incomplete — stale docs
are worse than none, because they get trusted.

| You changed | Update |
|---|---|
| Added a `components/ui/` primitive | primitive catalogue in `frontend/UI_CONVENTIONS.md` |
| Added anything reusable to `frontend/lib/` or `components/shared/` | `frontend/UI_CONVENTIONS.md` (§3 where things live, §6 formatting) |
| Changed an existing component's props or behaviour | `frontend/UI_CONVENTIONS.md`, and `frontend/CLAUDE.md` if a screen's data source moved |
| Added a route or a `hooks/queries/` hook | route map / hooks table in `frontend/CLAUDE.md` |
| Added a backend service, route, or `src/` folder | `backend/CLAUDE.md` |
| Added an env var or binding | `src/types/bindings.ts`, all three `wrangler.toml` env blocks, and `backend/CLAUDE.md` |
| Added a D1 migration | table list + count in `backend/CLAUDE.md` |
| Changed a guardrail or its default | guardrails table in `backend/CLAUDE.md` |
| Changed testing setup, tiers, or thresholds | `TESTING.md` |
| **Fixed** something in a "known drift" table | **delete that row** — the table must shrink as it is worked off |
| Found a bug, or started/fixed a `docs/BACKLOG.md` item | `docs/BACKLOG.md` (row + section, status, PR) **and** the tracker page `task_tracker/index.html` (its data block) — same session, see "How this backlog works" there |

Two rules that keep this honest:

- **Verify before documenting.** Read the source, don't describe it from
  memory. Most stale lines in this repo came from trusting an older doc.
- **Delete rather than let a section rot.** A removed section is recoverable
  from git; a confidently wrong one costs an hour of someone's day.

---

## Gotchas

- **Never `JSON.parse` a D1 text column without a try/catch.** All JSON columns are stored as `TEXT`. Follow `backend/src/db/queries/jobs.ts::toJob()`.
- **Emails never send inline.** Everything goes into the `email_queue` D1 table; a cron (every minute) drains it via `processEmailQueue()`. Queue with `queueEmail()` in `src/db/queries/email.ts`. Atomic dequeue uses `UPDATE...RETURNING` — don't replace it with select-then-update.
- **Resume upload returns 202 immediately.** `POST /api/candidates/upload` creates the row, stores to R2, returns `{ candidateId }`, and sends a `process-resume` message to `RESUME_QUEUE`; the queue consumer (`backend/src/queue/`) does the parsing/scoring, not `waitUntil`. The upload dialog asks `GET /api/candidates/processing?ids=…` for the `processing_status` of its whole batch, one request a check (SYN-139). A file that the job already has is refused with 409 before anything is stored: the upload keeps a hash of each file (SYN-117). Don't make the upload synchronous.
- **Cloudflare bindings are not env vars.** `env.DB`, `env.RESUME_BUCKET`, `env.KV_CACHE`, `env.VECTORIZE`, `env.AI`, `env.RESUME_QUEUE` are injected objects declared in `wrangler.toml` — there is no `D1_DATABASE_ID` at runtime.
- **Frontend `strict: false`.** Don't fight type warnings in existing components; do type new code properly.
- **Never call `apiFetch` directly in components** — use the hooks in `frontend/hooks/queries/`.

---

## Auth

- Access token: JWT HS256 (`jose`), **15-minute** expiry. Refresh token: 30-day opaque token, stored hashed in `refresh_tokens`, rotated on use via `POST /api/auth/refresh`; a replaced token used again after a 30-second grace signs every session of the user out (SYN-049).
- **Primary auth is the `Authorization: Bearer` header** (token in `localStorage`). Two cookies support it, with deliberately different names: `synthire_session` (the role only, written by the frontend, lets `frontend/middleware.ts` gate routes) and `synthire_refresh` (HttpOnly, renews the session). The frontend and the API are different sites, so login, signup, refresh, logout and accepting an invitation go through the frontend's own `/api/auth/*` forwarder — that keeps the refresh cookie first-party, which Safari requires (`frontend/CLAUDE.md` → Auth). The same file answers one question itself, without calling the API: `GET /api/auth/session` — is a refresh cookie there — so a visitor with no session is not sent to the API for a 401.
- Roles: `recruiter` | `interviewer` | `admin`. An admin holds what a recruiter holds, reads the company's audit log (Settings → Audit log), invites with any role, changes a member's role, removes a member and brings one back (Settings → Team members). **Interviewers are scoped** — their own interviews, plus the candidate and job of an interview assigned to them; everything else is recruiter/admin only (`backend/CLAUDE.md` → Auth). The API decides from one permission map (`backend/src/middleware/permissions.ts`), never from a role name, and sends the user's permissions with the user; the screens ask them (`frontend/lib/permissions.ts`). Every new route must be added to `ACCESS` in `backend/tests/integration/routes/role-scoping.test.ts` with its permission — the suite fails until it is.
- Unauthenticated routes: `/api/auth/*`, `/api/email/resend-callback`, `/api/email/unsubscribe`, `/health`.
- **A forgotten password is reset by an emailed link** (`/forgot-password` → `/reset-password/<token>`): single use, 60 minutes, only its hash stored; using it signs every session out and the user signs in again (`backend/CLAUDE.md` → Auth → Password reset).
- **A user changes their own name and sign-in address** on `/account` (every role). A new address takes effect only when the link sent to it is opened (`/confirm-email/<token>`): single use, 60 minutes, only its hash stored; asking needs the current password, and the old address is told afterwards (`backend/CLAUDE.md` → Auth → Own account).
- **Signup always creates a new company, and its user is that company's `admin`.** Anyone else joins by invitation: an admin invites an address with any role, a recruiter invites interviewers only (Settings → Team members), and the emailed one-time link (`/invite/<token>`) creates a user with the invitation's role in that company. An admin changes a member's role there too, and the member is told by email (`backend/CLAUDE.md` → Auth → Team invitations, Changing a member's role).
- **An admin removes a member, and can bring them back** (Settings → Team members). A removal ends every session of the member, their reset and address-change links and the admin and recruiter invitations they sent, and leaves the scheduled interviews they ran "Not assigned"; a recruiter or an admin names a new interviewer on the interview. A removed user cannot sign in (the sign-in says why, with the right password only), renew a session or use a link; an access token already given still works — reads and writes — on every route that decides from the token until it expires (15 minutes in production); the team, audit-log and own-account routes refuse at once. A member who is brought back has the role and the password they had. Each is told by email (`backend/CLAUDE.md` → Auth → Removing a member, A removed user has no way in).

---

## AI pipeline

LLM calls go through Workers AI (not OpenRouter) with a two-model fallback chain set in `wrangler.toml`:

| Used for | Primary | Fallback |
|---|---|---|
| Document check, parsing, questions | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `@cf/openai/gpt-oss-120b` |
| Candidate scoring | `@cf/openai/gpt-oss-120b` | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` |

**Every uploaded file is checked before it is parsed (SYN-106).** One short call asks what the file is — one person's resume, several resumes, a job description, or something else. The resume upload stops anything but one resume, and the JD upload anything but a job description, before the parse and the scoring are paid for. A recruiter can send a refused resume on with "Add anyway" (`backend/CLAUDE.md` → Resume upload pipeline).

**The fallback must be equal or stronger than the primary.** The chain exists for
invalid-JSON and schema failures, and a weaker model is less likely to fix those.
Falling back to `llama-3.2-3b` did exactly that and produced "All AI models
exhausted". **Workers AI removes models** — `llama-3.1-8b-instruct-awq` was
removed 2026-05-30 and broke JD parsing with error 5028; `llama-3.1-8b-instruct-fp8`
was removed 2026-11-20 while it was the primary, and parsing ran on the fallback
alone until SYN-073. Verify names against `npx wrangler ai models list` before
changing them; `backend/tests/unit/config/llm-models.test.ts` refuses a known
removed name and a chain whose two models are the same.

Invalid JSON or schema failure → next model. Hard stop at a company's own daily allowance (`NEURONS_COMPANY_DAILY_LIMIT`, 5000/day prod) or at the service-wide `NEURONS_DAILY_LIMIT` (10000/day prod) → throws 503. See `backend/src/services/ai/fallback.ts`.

Resume text extraction: `unpdf` for PDF, `mammoth` for DOCX (file type validated by magic bytes, not extension).
Embeddings: `@cf/baai/bge-large-en-v1.5` → 1024-dim → Vectorize. Score = cosine similarity (30%) + LLM dimension scores (70%). Scoring is v2: each dimension's importance is set independently 0–100 and the backend normalizes by weighted average — there is **no** "must sum to 100" rule.

---

## Git

Commit prefix convention: `feat:` / `fix:` / `chore:`

### GitHub account — never switch globally

This repo belongs to the personal account **AdiGaikwad90**, but the machine's
default `gh` account is a work one. **Do not run `gh auth switch`** — it changes
the active account for every repository on the machine, and it silently reverts,
which has already caused a failed secret write and a 404 that looked like lost
branch protection.

Everything is scoped per-repo instead, and needs no switching:

| Concern | How it is pinned |
|---|---|
| Commit author | `git config --local user.name/user.email` → `AdiGaikwad90 <143449168+AdiGaikwad90@users.noreply.github.com>` |
| Push credentials | a **local** `credential.https://github.com.helper` that shells out to `gh auth token --user AdiGaikwad90` per request — no token is stored in the repo, and the keychain is not consulted |
| `gh` commands | prefix with a token override, below |

```bash
# Run any gh command against this repo without touching the global account:
GH_TOKEN=$(gh auth token --user AdiGaikwad90) gh <command>
```

The global `git` identity and the global `gh` active account must stay as they
are — they belong to work repositories. Verified: `git push` and `gh api`
both reach this repo while `gh auth status` still shows the work account
active.

> Pinning only `credential.username` is **not** enough — osxkeychain then looks
> for a credential filed under that user and fails with "Invalid username or
> token". The helper above is what actually supplies the token.
