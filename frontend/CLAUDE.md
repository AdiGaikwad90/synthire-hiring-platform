# CLAUDE.md — Synthire Frontend

Next.js 15 App Router UI (React 18) for the Synthire ATS. Fully wired to the Workers backend — no mock data in active use.

---

## Commands

```bash
npm run dev        # http://localhost:3000 — backend must be up on :8787
npm run typecheck  # tsc --noEmit — must exit 0
npm run lint       # eslint . (flat config) — clean, keep it that way
npm test           # vitest — LOGIC only (lib/, middleware). No component rendering.
npm run test:coverage
npm run deploy     # next-on-pages build + source maps to Sentry (then deleted) + wrangler pages deploy
```

One env var is needed, in `.env.local` (gitignored): `NEXT_PUBLIC_API_URL=http://localhost:8787`. Error reporting reads three more, all optional and set by the deploy jobs: `NEXT_PUBLIC_SENTRY_DSN` (none = off — leave it unset locally), `NEXT_PUBLIC_SENTRY_ENVIRONMENT`, `NEXT_PUBLIC_SENTRY_RELEASE` (see Error reporting below).

> Migrated off `next lint` (removed in Next 16). Both projects now run the
> ESLint 9 flat-config CLI. `eslint-config-next` still ships legacy
> `.eslintrc`-shaped configs, so `eslint.config.mjs` bridges it through
> `FlatCompat` — importing it directly gives a CJS/ESM resolution error.

---

## Conventions

**Read `UI_CONVENTIONS.md` before adding or changing UI.** It is the binding
reference for which primitive to reach for, where a component belongs
(`ui/` vs `shared/` vs a role folder), styling and token rules, and the
new-screen checklist. `FE_DESIGN_GUIDELINES.md` covers visual direction;
`UI_CONVENTIONS.md` covers structure.

If you add a `components/ui/` primitive, add anything reusable to `lib/`, or
change an existing component's API, **update `UI_CONVENTIONS.md` in the same
PR** — see "Keeping these docs current" in the root `CLAUDE.md`.

- **Never call `apiFetch` directly from a component** — always go through `hooks/queries/`.
- **Never hand-roll `Authorization: Bearer` with raw `fetch`.** Binary downloads go through `apiFetchBlob()`; everything else through the hooks. Four components used to attach the header themselves, which skipped refresh-on-401 — so the resume viewer and interview recordings broke silently the moment the 15-minute access token expired, showing an empty panel.
- **Never call `lib/api.ts` auth functions directly** — `useAuth()` is the only entry point for `login` / `logout` / `signup`.
- Every data-dependent component needs a loading and an error guard:
  ```tsx
  const { data, isPending, isError } = useJobs()
  if (isPending) return <Skeleton />
  if (isError)   return <ErrorState />
  ```
- **A list of chips is `uniqueTexts(list).map(...)`** (`@/lib/utils`) when its React key is the text: a resume that lists "SQL" twice gave two chips with one key — a console warning — and the same skill twice on screen (SYN-031). The app's icon is `public/icon.svg`, linked by the root layout's `metadata.icons` — never `app/icon.*`, which Next turns into a route that the Cloudflare Pages build refuses (it stopped a production deploy).
- Imports use the `@/` alias; UI primitives come from the `@/components/ui` barrel.
- Every file in `components/` is `'use client'`; pages under `app/` are server components and export `runtime = "edge"` (19 pages — required by next-on-pages). The one route handler, `app/api/auth/[...path]/route.ts`, is edge too.
- `strict: false` — don't fight `any` in existing components, but type new code properly.
- Styling: prefer existing `ts*` class names, inline `style={{}}` for one-offs, new classes go in `app/globals.css`.
- **No thin re-export stubs.** The five that existed are deleted — import components from the file that defines them.
- **Dates go through `formatDate` / `formatDateLong` / `formatTime` / `formatDateTime` / `formatRelative`** in `@/lib/utils` (`formatRelative` — "5 min ago" — is for feeds; a row of an activity feed gets its wording from `stageEvent()` in `@/lib/stages`, SYN-013). The helpers read a database timestamp without a zone (`2026-11-29 06:30:00`) as UTC; a bare `new Date()` on it is wrong by the viewer's offset. Never call `toLocaleDateString()`, `toLocaleTimeString()` or `toLocaleString()` on a date in a component — a bare call follows the viewer's browser language (interview lists showed "10/28/2026, 2:00:00 PM", SYN-026). A month's name for a calendar header is `monthName(n)`. `tests/utils.test.ts` reads every component and fails on a date turned into text in place.
- **A number on a screen is the API's, with the meaning its label states — or it is not shown.** No constant deltas, sparklines or "vs last week" without history behind them; `—` while a value is loading or failed. The dashboard once greeted every user as "Sarah" and labelled the count of all interviews "Interviews Today" (SYN-010). "Today" means the viewer's day: `localDayRange()` (`@/lib/utils`) gives the two instants to send as `from` / `to`, and `isLocalToday(value, now)` tests a time on hand — never the UTC date of `toISOString()`, which put an interview at 1 AM in India on the day before (SYN-065). **Text that depends on the clock — a date, a greeting, "today" — reads `useNow()` (`@/hooks/useNow`)**, which is null on the server and until the page is mounted: the dashboard's date was rendered on the server in UTC and again in the browser, and near midnight React threw a hydration error (#418, SYN-062). Render nothing (or a loading state) while it is null. `tests/utils.test.ts` checks the dashboard and the interviews page for it. A label names what its data is: "Top candidates" (all time, not "this week"), "Start timer" (a stopwatch, not "Start interview"), "<name> was added as a candidate" (not "submitted application"), "Job:" (not "Applied for:" — a recruiter uploads the resume), "N interviews today" (the company's, not "You have"). `tests/labels.test.ts` keeps the retired wording out (SYN-085).
- **A count is written with `plural(n, "candidate")` and a row of values with `joinPresent([a, b, c])`** (`@/lib/utils`). In new code, do not glue a fixed plural or a separator in a component (some older lines still build a correct one by hand): screens showed "1 applicants", "1 ITEMS", "30 min ·" and "· Seattle, WA" (SYN-029). `joinPresent` drops what is missing or blank and returns "" when nothing is left, so the line can be left out; a date range is `joinPresent([from, to], " – ")`. "Open positions" counts active jobs only.
- **Candidate stages come from `@/lib/stages`** (`STAGES`, `STAGE_LABELS`, `STAGE_FILTER_OPTIONS`, `stageLabel()`, `stageTone()`). Never hand-write a list of stages or capitalise a raw value: the Candidates filter once offered "Applied" and "Interviewing", which are not stages, and matched nothing (SYN-006). The list mirrors `CANDIDATE_STAGES` in `backend/src/types/api.ts`; the API answers 422 to anything else.
- **The names of a job's and an interview's stored values come from `@/lib/job-labels`** (`employmentTypeLabel()`, `experienceLevelLabel()`, `educationLabel()`, `jobStatusLabel()`, `interviewStatusLabel()`), and the job forms build their dropdowns from its lists (`EMPLOYMENT_TYPES`, `EXPERIENCE_LEVELS`, `EDUCATION_REQUIREMENTS`, `JOB_STATUSES`). The edit form's request body comes from `jobUpdatePayload()` (`@/lib/job-edit`): every field is sent, an empty education requirement as `null` and an empty minimum as 0, so a saved value can be cleared — the form once left empty fields out and the old value stayed (SYN-079). Never print `job.employment_type` or tidy a value in a component: screens showed "full_time · senior" and "bachelors", and the job edit form's own lists offered "Internship", "Entry" and "Principal", which the API refuses (SYN-025). The lists mirror `createJobSchema`, `updateJobSchema` (job status) and `INTERVIEW_STATUSES` in `backend/src/types/api.ts`; `tests/job-labels.test.ts` reads that file and fails when they differ. A value no map knows is made readable by `humanize()` (`@/lib/utils`) — the one such function; an upload row's state is named by `UPLOAD_STATUS_LABELS` (`@/lib/upload-status`). The kanban's columns are `STAGES` with `STAGE_LABELS`, like every other screen.
- **A candidate's name and score come from `candidateDisplay()`** (`@/lib/candidate-display`): `state` (`processing` / `failed` / `ready`), the name to show, and a score that is `null` until there is one. Never print `c.name` or `overall_score ?? 0` — an unprocessed upload is stored under the name "Processing..." with no score, and every list showed it as a 0% candidate (SYN-008). **Failed uploads are not candidates**: `GET /api/candidates` returns them apart as `failed_uploads` (max 50 plus a `total`), and `FailedUploads` shows them with the reason, "View file" and "Remove".
- **The schedule form's round step always says where it stands** (`roundPickerState()` in `@/lib/rounds`): the rounds, "loading", a failed load with "try again", or "no rounds are set up" with a link to Settings → Interview rounds (`/settings` opens on that section; the link opens a new tab so the form keeps what was typed). A failed load is never shown as "no rounds". A round is optional: a second click on the picked round takes it back, and without one the interview is scheduled for 60 minutes (SYN-028). In-text links use `.tsLink`, which has its own colour in the light theme.
- **The schedule form's email preview edits the message only** (`@/lib/invitation`), sent as `candidate_message`; the details under it are read-only because the server renders them. A preview must never show text that is not sent (SYN-009). **"Notes for interviewer" go to the interviewer only**: `meeting_notes` is on the interviewer's interview page (`InterviewConduct`, as text, line breaks kept) and in their email when one is sent — the assignment of a team member, or the invitation of someone new — never in a candidate's email; the API refuses an interviewer whose address is the candidate's (SYN-071).
- **No person and no clock time is written into a screen.** The pipeline board's cards once showed "Tomorrow 2:30 PM" and "John Smith" on every candidate of a column (SYN-078). `tests/no-invented-data.test.ts` reads the components, one line at a time, and fails on a literal name on an `<Avatar>` or a 12-hour clock time ("2:30 PM") in the page. It has no exceptions: the sample cards beside the sign-in and sign-up forms were the last two, and they are gone (SYN-040). The one illustration left is the landing page's hero — marked "Example" and hidden from assistive technology; its names are values in a list, a shape the test's patterns do not see. It cannot see other invented data — check a screen against the API.
- **"Interviewer: …" comes from the interview, never from who is looking.** `interviewerLabel(interview, viewerId)` (`@/lib/interviewer`) reads the API's `interviewer_name` (a team member), `interviewer_email` (someone invited, no account yet) or says "Not assigned"; the interview page once printed the signed-in user's name there, so a recruiter saw themselves as the interviewer (SYN-082).
- **A card or a list row that names a candidate names the job too (SYN-035).** The same person can be a candidate for two jobs. Interview rows (`InterviewerHome`, the dashboard's interviews of today) and candidate rows of a list that mixes jobs (kanban cards, the dashboard's top candidates, the search palette) read `job_title` from the row the API gives — never from a second request for the job list, which can fail or still be loading. `tests/which-job.test.ts` is a tripwire for these rows; a new kind of row needs its own line there. Sentences are not covered: the dashboard's "AI Insights" names candidates without their job.
- **An education entry is drawn by `educationDisplay(entry)`** (`@/lib/education`): the degree with its field of study ("B.S. · Computer Engineering"; the field is not repeated when the degree already says it in whole words), the school, the year. The candidate page's three education blocks and the interview room's go through it; three of the four used to leave the field out (SYN-036). Never read `.degree` in a component — `tests/education.test.ts` refuses that text in any component file.
- **A meeting link is opened through `@/lib/meeting-link`**: the button says "Join meeting" (`MEETING_LINK_LABEL`) for any provider and "No meeting link" when there is none — it once said "Open Zoom" for both (SYN-030). `meetingLink()` reads the stored link with the URL parser, as the API does when it stores it, and `openMeeting()` opens only an http(s) address, in a tab that cannot reach back into the app (`noopener`); never call `window.open` on a stored link directly.
- **A screen never says something was saved unless it was.** The interviewer's notes on the interview page are kept on the page only; when feedback is completed they become the starting text of the form's notes field, and what that field holds is sent. The header once said "Auto-saved 1 min ago" (SYN-080). The line above the notes comes from `notesHint()` and the reload warning from `notesAreUnsent()` (`@/lib/interview-notes`); after feedback the box shows the notes that were sent, read-only. `tests/no-invented-data.test.ts` fails on an "auto-saved" line in a component.
- **A card shows what its data carries, nothing else.** A list row has the title of its job (`job_title`, SYN-035) but no years of experience, skill verdicts or AI analysis, so a candidate card shows none of those: no ticks on skill chips, no "0 yr", and no job-seniority title made up for the person (SYN-015). The quick view loads the candidate (`useCandidate`) for strengths and concerns, read with `parseAiAnalysis()` (`@/lib/scoring`) — the one parser of the stored analysis; never `JSON.parse` it in a component.
- **Generated questions say what they are aimed at.** `useGenerateQuestions(id)` takes `{ regenerate: true }` when questions are already on screen — without it the API serves its 7-day cache, which is why "Regenerate" once returned the same answer. The API's `focus` (gaps found by the screening) is shown through `questionFocusLabel()` (`@/lib/scoring`); with no gaps there is no "tailored to gaps" claim (SYN-016). **A failed generation says so**: both panels show `aiFailure(error)` (`@/lib/api`) — what happened, in the user's terms, and a "Try again" only when trying again can help (not for a daily AI limit); questions already on screen stay (SYN-059).
- **A job's uploaded JD file is on the job page** (Overview → "Job description file"): `jdFile(job)` (`@/lib/jd-file`) says whether there is one, whether a browser can show it (a PDF; a Word file is download-only) and what to call it on disk. The file is fetched with `apiFetchBlob('/api/jobs/:id/jd')` on the first click. The card is keyed on `jd_url` and the job's `updated_at`, so a file that was replaced starts with nothing loaded (SYN-033).
- **A candidate's resume file goes through `@/lib/resume-file`** on the candidate page and in the interview room: `resumeFile(candidate, name)` says whether it is a PDF (shown in a frame) or a Word file (download only) and what to call it on disk, and `downloadResume()` saves it. A Word resume shows `WORD_PREVIEW_NOTE` and a "Download .docx" button on both screens — the interview room once showed only the parsed data, with no note and no way to get the file (SYN-061). `tests/resume-file.test.ts` checks both screens for the note and the button. The parsed resume (`ResumePreview`) shows only what was read from the resume: the AI's verdict once stood in it under "Summary", as if the candidate wrote it (SYN-063). The parser keeps no summary of the resume's own; the verdict is in the AI analysis tab only.
- **Deleting needs a confirmation that says what goes.** Use `ConfirmDialog` (`components/shared/`): it names what is deleted, shows the server's refusal in place (deleting a job answers 409 while it has candidates) and cannot be closed while the request runs. Candidates are deleted from the candidate page (`useDeleteCandidate`), jobs from the job page (`useDeleteJob`) (SYN-017).
- **Search is the API's, not a filter over what is on hand.** The command palette (`CommandPalette`) finds candidates with `useCandidateSearch(term)` — `GET /api/candidates?search=`, the whole company, 8 rows plus the total — and filters jobs from the whole job list with `matchJobs()` (`@/lib/search`). A candidate row shows its job and stage. It used to filter the first 5 candidates and 3 jobs it had loaded, so "Marcus" returned "No results." (SYN-022). A failed search says so; it never reads as "No results".
- **Upload screens state the server's rules, and show only the states the API reports.** `Dropzone` names the accepted types and the size limit (PDF and DOCX, recognised by their first bytes; `MAX_UPLOAD_BYTES`, 10 MB) — change the server and that text together. No invented ETA, percentage or timed list of steps (the JD dialog gives up after 90 s without an answer): the screens once promised plain text, OCR, "100/min" and "~1s remaining" (SYN-020).
- **The landing page (`Landing`) and the text beside the sign-in and sign-up forms (`AuthLayout`, `LoginForm`) say only what the product does.** They are read by people who have not seen the product, so each sentence must be true of what is built: no figures nobody measured, no customer, quotation, plan, price, trial, integration or compliance badge that does not exist, no real company's name, and no link or button that goes nowhere. It once had all of these (SYN-076). The sign-in and sign-up forms have no Terms or Privacy links and no "I agree" box (no such pages exist, SYN-053), and no Google or LinkedIn buttons (no OAuth, SYN-054); `tests/landing.test.ts` keeps these and the retired claims out — add them back only with the real page or sign-in method; it cannot tell whether a new sentence is true — check it against the product.
- **No control without something to do.** A `<button>`, `<Button>`, `<IconButton>` or `<a>` either acts or is not on the screen — do not ship a button for a feature that is not built. `tests/no-dead-controls.test.ts` reads every file under `components/` and `app/` and fails on a control with nothing attached. Attached means: an `onClick` that is not an empty function, props passed through (`{...props}`), `type="submit"`, an `href` that is not empty, `#` or `javascript:`, a bare `disabled`, `aria-current` (the view already open), or being the content of a link. A control that is right as it is goes in the test's `EXCEPTIONS` with a reason and an exact count. The test cannot tell whether a handler does something useful — a "coming soon" toast passes it — so that part is still on the author (SYN-024).
- **Icon-only buttons use `IconButton`**, which requires a `label` and applies it as `aria-label`.

---

## Auth

- **Primary**: JWT in `localStorage` under `synthire_token`, sent as `Authorization: Bearer`. It is the only credential the browser presents to the API.
- **Route gate**: the `synthire_session` cookie — the **role only**, never a token — written by `setToken()` / `markSession()` in `lib/auth.ts`, 30 days (as long as the refresh token), renewed on every refresh and whenever `/api/auth/me` confirms the session. `middleware.ts` reads it; anything but `recruiter` / `interviewer` / `admin` counts as signed out. It is a UX guard, not a security boundary.
- **Never name a frontend cookie `synthire_token` or `synthire_refresh`** — those are the API's. The gate used to be called `synthire_token`; on localhost (cookies ignore the port) the API's HttpOnly 15-minute cookie of that name shadowed it and users were bounced to `/login` after 15 minutes (SYN-007).
- **Login, signup, refresh, logout and accept-invite go to the app's own origin**: `lib/api.ts` sends those five paths to `/api/auth/*`, where `app/api/auth/[...path]/route.ts` forwards them to the API. The app and the API are different sites, so a cookie the API sets directly is third-party; Safari never stores it, and sessions died when the 15-minute access token did. The forwarder passes only those five calls and only the refresh cookie (rewritten to `SameSite=Lax`), and drops the API's access cookie. (Its one `GET`, `/api/auth/session`, is answered in the same file without calling the API — see below.) Everything else — including `/api/auth/me` — goes straight to the API with the Bearer header. Forwarded calls share one rate-limit bucket at the API (they all arrive from Cloudflare's address), so do not route more calls through it.
- `lib/api.ts` injects the Bearer header, and on a 401 attempts `POST /api/auth/refresh` **once** (coalesced across concurrent requests). The replay rebuilds its headers so it carries the **new** token. A 401 from login/signup/logout is that call's own answer (wrong password) and never triggers a refresh.
- **Only a refusal ends a session (SYN-048).** `renewSession()` in `lib/api.ts` is the one rule for `apiFetch`, `authedFetch` (so `apiFetchBlob`) and `apiUpload`: a 401 or 403 from the refresh — or a replay that is still 401 — removes the token and goes to `/login` (`expireSession()`); any other failure of the refresh — a dropped connection, a 5xx, a 429, any status that is not 401 or 403 — keeps the token, navigates nowhere and fails the request with `REFRESH_UNAVAILABLE`, which the caller can retry. For 10 seconds after such a failure, requests fail at once with the same error and the refresh is not asked again: a kept session must not hammer an endpoint that is down (all clients share its rate-limit bucket). `sessionEnded(error)` is the test for "signed out"; `AuthContext` uses it too, so a failed `/api/auth/me` on page load signs the user out only when the API refused (or answered 404: the account is gone); otherwise the stored user counts as signed in. Never clear the token in a `catch` that has not asked `sessionEnded()`.
- **`/invite/[token]` is where an invitation link lands (SYN-003).** The visitor has no account: `AcceptInvite` shows the company and the (fixed) address, takes a name and a password, and `useAuth().acceptInvite()` signs them in and sends them to `/interviewer`. The page is public, and it is in `AUTH_PAGES` (`lib/api.ts`) so the failed session probe on mount does not bounce the invitee to `/login` — that is exactly what happened before it was listed. Team members are invited and listed in Settings → Team members (`TeamSettings`); the schedule form says when the interviewer typed is not on the team and will be invited instead.
- **`/forgot-password` and `/reset-password/[token]` reset a forgotten password (SYN-045).** `ForgotPassword` asks for a link (`useRequestPasswordReset`) and shows the same "if that address has an account" screen for every address. `ResetPassword` checks the link first (`useResetLink` — the token goes to the API in a request body, never in a URL), takes the new password twice, and on success signs this browser out, whoever is signed in (`useAuth().logout('/login?reset=1')`), which lands on `/login?reset=1`, where the form says the password was changed. No session starts on the reset page. Both pages are in `AUTH_PAGES`, like `/invite/`, so the failed session probe does not bounce a signed-out visitor. These three calls go straight to the API — they set no cookie, so they do not use the forwarder.
- **`/` (the landing page) is public too**, matched exactly in `isLoginPage()` (`lib/api.ts`) beside `AUTH_PAGES`: without it the failed session probe sent every signed-out visitor from the landing page to `/login` (SYN-076).
- **The sign-in form says how long a session lasts** (`SESSION_NOTE` in `lib/auth.ts`, built from the same number as the session cookie): 30 days after the last visit, or until sign-out. It once offered "Remember me for 30 days", a box nothing read; the sign-up form once promised a 14-day trial (SYN-083). There is no choice of session length to offer.
- `/login` and `/signup` forward an already signed-in visitor (`useForwardSignedIn()` in `context/AuthContext.tsx`) to `postLoginPath(from)` — a path on this site, else `/dashboard`; `//host` style values are refused.
- `middleware.ts` redirects to `/login?from=<path>` when the gate cookie is absent; matcher excludes `_next/*`, `favicon.ico`, and `api`. It also sets the security headers (CSP, framing, HSTS, nosniff) from `lib/security-headers.ts` on every page response, redirects included — `next.config.mjs` `headers()` is ignored by the Cloudflare Pages build, so headers must not live there (`UI_CONVENTIONS.md` §4b).
- `AuthContext` verifies the session on mount via `GET /api/auth/me` — but with no access token on hand it first asks the app's own origin `GET /api/auth/session` ("could a session be resumed?"). That handler (in the forwarder's file) answers `{ session: boolean }` from whether the HttpOnly refresh cookie came with the request, without calling the API. A visitor with no session is then not sent to the API at all: the 401s of `/me` and `/refresh` used to be two errors in the console of every public page (SYN-031). A "yes", or a check that fails, goes on to `/me` as before, so a browser that lost its token but kept the refresh cookie (Safari, after 7 days) is still signed back in.

---

## Data fetching

React Query v5. Cache keys, stale times, and invalidation live inside the hooks in `hooks/queries/`:

| Hook file | Exports |
|---|---|
| `useJobs.ts` | `useJobs` (every job, all pages), `useJob`, `useCreateJob`, `useUpdateJob`, `useDeleteJob` |
| `useCandidates.ts` | `useCandidates` (one page), `useAllCandidates` (every page), `useCandidateSearch` (the command palette: name or email, searched by the API), `useCandidate`, `useUploadResume`, `useUploadProgress`, `useUpdateCandidateStage`, `useDeleteCandidate`, `useGenerateQuestions`, `useInterviewQuestions` |
| `useInterviews.ts` | `useInterviews` (one page), `useAllInterviews` (every page), `useInterview`, `useScheduleInterview`, `useSubmitFeedback`, `useInterviewFeedback`. The two mutations also re-read candidates and analytics: the API moves the candidate's stage when an interview is scheduled or its feedback is sent (SYN-034) |
| `useAnalytics.ts` | `useFunnel`, `useTimeToHire`, `useAnalyticsSummary`, `useActivity`, `useEmailStats`, `useAiUsage` (sidebar AI budget meter — the company's own allowance for the day, and which limit is reached, SYN-046; every 5 min, on window focus, and when a resume finishes in the upload dialog) |
| `useSettings.ts` | `useInterviewTypes` + create/update/delete |
| `useEmail.ts` | `useEmailLogs` (Settings → Email activity: every send attempt for the company, newest first, with the API's plain-words `reason` when it failed or was not sent), `useEmailPreferences`, `useUpdateEmailPreferences` |
| `usePasswordReset.ts` | `useRequestPasswordReset`, `useResetLink` (public: is this link still good, and for which account), `useResetPassword` |
| `useTeam.ts` | `useTeam`, `useInviteMember`, `useRevokeInvitation`, `useInvitation` (public: what an invitation link is for) |

**The interviews screen uses `useAllInterviews()`** for the same reason (SYN-072); `useInterviews()` is one page, for a total. **A screen that lists, counts, sorts or searches candidates uses `useAllCandidates()`**, which loads every page through `fetchAllPages()` (`lib/paging.ts`); `useCandidates()` returns one page of 20 and is only for a total or a "top few" (sidebar, dashboard, command palette). The lists used to show the first page as if it were everything, so a job's 21st candidate could not be reached (SYN-070). List rows are summaries (`ApiCandidateSummary`) — the resume detail comes from `useCandidate(id)`. `fetchAllPages()` returns the complete list or fails: one failed page fails the load, and a list that changes between two page requests (a row removed, added or re-ranked) is read again, up to three times. A candidate or job list that fails to load shows `ListLoadError` (with Retry), never the empty state or a count of 0 — that includes the pipeline board, the pipeline job filter and the upload job picker. Use `isPending`, not `isLoading`, for "no data yet": a paused (offline) first load is not loading and has no data.

`useActivity()` refetches every 30s. **`useCandidates()` and `useAllCandidates()` re-check every 10 s while any listed candidate is still being processed** and stops when all are finished or failed (`candidateListPollInterval()` in `lib/scoring.ts`) — so a list never needs a reload to show an upload's result, whoever uploaded it. A mutation that adds or changes candidates must also invalidate the job counts and `['analytics']`; `useUploadResume()` shows how. `useUpdateCandidateStage()` does an optimistic update with rollback on error — copy that pattern for any mutation needing instant feedback.

---

## Async backend operations

Both long-running backend calls return a job id at 202 and are polled from the client — neither uses SSE:

- **Resume upload** — `ResumeBatchModal` uploads through `useUploadResume()` (`POST /api/candidates/upload` → `{ candidateId }`) and follows each file with `useUploadProgress()`, which polls every 2 s for up to 2 min. The dialog owns no timers and no row state: each row is derived by `uploadRow()` in `lib/upload-status.ts` — `uploading` → `queued` → `parsing` → `scoring` → `done` / `error` (with the reason); after the window a still-running file shows "Still processing" (`background`) — processing runs on a queue and can take longer. Lists, job counts and dashboard numbers are refreshed when a file is accepted and again each time one settles (SYN-005). A resume is a candidate as soon as its upload is accepted: when no file is waiting any more, `batchOutcome()` (same module) gives the dialog its badge and sentence, and, when the batch left a candidate to look at (one processed, or one still being processed), the last button is "View candidates" — it opens the job's candidates and adds nothing. It used to read "Add N to pipeline", close with "N candidates added", and say "Complete · 0 strong matches" when every file had failed (SYN-032).
- **JD parsing** — `JDUploadModal` posts to `POST /api/jobs/parse-jd`, gets `{ parseId }`, then polls `GET /api/jobs/parse-jd/:parseId` until it stops returning `{ status: 'processing' }`.

---

## Route map

| URL | Component | Data |
|---|---|---|
| `/` | `Landing` | static |
| `/login` · `/signup` | `LoginForm` · `SignupForm` | `useAuth()` |
| `/dashboard` | `Dashboard` | `useAnalyticsSummary`, `useFunnel`, `useTimeToHire`, `useActivity`, `useInterviews({ from, to })` (today, from `localDayRange()`), `useCandidates` |
| `/jobs` | `Jobs` | `useJobs()` |
| `/jobs/new` | `JobForm` | `useCreateJob()` |
| `/jobs/[jobId]` | `JobDetail` (tabs: Overview / Candidates / Settings, kept in `?tab=` by `jobTab()` / `jobTabHref()` from `@/lib/job-tab` — a click replaces the address, an unknown name is the overview, SYN-089; the Candidates tab renders `Candidates`) | `useJob()`; `useAllCandidates({ job_id })` on the Candidates tab |
| `/jobs/[jobId]/edit` | `JobEditForm` | `useJob()` + `useUpdateJob()` |
| `/candidates` | `Candidates` | `useJobs()` + `useAllCandidates({ job_id })` per job |
| `/candidates/[candidateId]` | `CandidateDetail` | `useCandidate(id)` (incl. `skill_matches`, `score_attribution`), `useJob(job_id)` |
| `/pipeline` | `PipelineKanban` | `useAllCandidates()` + `useUpdateCandidateStage()`; `useJobs()` for the job filter only |
| `/interviews` | `InterviewerHome` (reused by the recruiter route) | `useAllInterviews()` |
| `/analytics` | `Analytics` | `useFunnel`, `useTimeToHire`, `useAnalyticsSummary` |
| `/settings` | `Settings` — three tabs, each with a page: Team members (`TeamSettings`), Email activity (`EmailActivity`), Interview rounds. A tab goes in the menu only with its page, and the top bar's menu offers Settings only to a recruiter or an admin — an interviewer is sent away from `/settings` (SYN-037) | `useInterviewTypes()`, `useTeam()`, `useEmailLogs()`, `useEmailStats()` |
| `/interviewer` | `InterviewerHome` | `useAllInterviews()` — role-filtered |
| `/interviews/[interviewId]` | `InterviewConduct` | `useInterview(id)`, `useCandidate`, `useGenerateQuestions` |
| `/invite/[token]` | `AcceptInvite` (public) | `useInvitation(token)`, `useAuth().acceptInvite` |
| `/forgot-password` | `ForgotPassword` (public) | `useRequestPasswordReset()` |
| `/reset-password/[token]` | `ResetPassword` (public) | `useResetLink(token)`, `useResetPassword()` |

**The stage chart is not a funnel (SYN-075).** `FunnelChart` (in `Dashboard.tsx`, used by the dashboard and Analytics) takes `stageBreakdown(funnelData)` from `@/lib/insights`: every stage in pipeline order with its count and its share of all candidates. The API's counts are where candidates are now — no "conversion" between rows can be worked out, so none is shown; do not add one without a record of stage history. `LineChart` draws its points in the order given (the API sends months oldest first), marks the last one as the newest, draws a single month as one point, and past six months names every second one. Both charts render nothing while their data is loading — "No candidates yet" is a statement. The figure beside the Analytics trend is `latestTrendPoint()`: the newest month, labelled, shown also at 0 days. The KPI "Hired" counts candidates in the Hired stage; the product has no offer record.

`app/(recruiter)/layout.tsx` wraps recruiter routes in Sidebar + Topbar; `app/(interviewer)/layout.tsx` bounces recruiters to `/dashboard` unless the path starts with `/interviews/`.

Provider order in `app/providers.tsx`: `QueryClientProvider` → `AuthProvider` → `ToastProvider` (with `ReportingUser` beside it, inside `AuthProvider`).

---

## Error reporting

Errors go to Sentry project `synthire-frontend` (organization `synthire`) — the backend has its own, `synthire-backend` (SYN-095).

- **Browser:** `@sentry/browser` (not `@sentry/nextjs`, which does not support next-on-pages), started once by `initErrorReporting()` (`lib/report-browser.ts`) at the top of `app/providers.tsx`. It catches errors and promise rejections nothing handled. The three error pages call `reportError(error)`, and so do the React Query caches for every failed query and mutation. `prepareEvent()` decides what goes: never an `ApiError` (a 4xx is an answer on purpose; a 5xx the backend reports itself); "could not reach the server" only while the browser is online, as one issue (`api-unreachable`); at most 20 events per page load. `ReportingUser` sets the user id and a `company_id` tag — never a name or an address.
- **Scrubbing:** `scrubUrl()` (`lib/sentry.ts`) turns the token of `/invite/…`, `/reset-password/…` and `/api/auth/invitations/…` into `:token` and drops query strings, in the page URL, the referrer and every breadcrumb. Console breadcrumbs are dropped (logs can hold candidate data); cookies, bodies and IP addresses are not collected. No tracing, no session replay. A new page whose URL carries a secret needs its path in `scrubUrl()`.
- **Server:** the browser SDK cannot run in workerd, so `reportServerError()` (`lib/report-server.ts`) sends one envelope with `fetch`, like the backend. Two callers: the auth forwarder when the API cannot be reached (it still answers 502), and `middleware.ts`, which reports an exception and throws it again. An error while a page renders on the server is not seen there — next-on-pages never calls Next's `onRequestError` — but the browser's error page reports it, with Next's generic message.
- **Source maps:** built (`productionBrowserSourceMaps`), then `npm run sourcemaps` (`scripts/sourcemaps.sh`) sends them to Sentry with `SENTRY_AUTH_TOKEN` and deletes them before `wrangler pages deploy`, so the site never serves them. Both deploy jobs and `npm run deploy` run it; without the token it warns and still deletes them.
- **CSP:** `connect-src` names the DSN's ingest origin (`lib/security-headers.ts`); nothing is added without a valid DSN.

---

## Design system

Tokens are CSS custom properties in `app/globals.css` (~80 KB, holds all component styles). Themes and density switch via `data-theme` / `data-density` on `<html>`, persisted to localStorage by `TweaksPanel`. AI-surface utilities: `.ai-text`, `.ai-border`, `.ai-surface`.

See `FE_DESIGN_GUIDELINES.md` for visual direction and `UI_CONVENTIONS.md` for structure before building new UI.

---

## Known gaps

| Feature | Status |
|---|---|
| Analytics **Sources** chart | `GET /api/analytics/sources` exists but returns all-zero stubs; no source tracking in the pipeline. The frontend doesn't render it. |
| Analytics **Round Performance** | No per-round aggregation endpoint |
