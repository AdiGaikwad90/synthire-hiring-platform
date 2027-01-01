# UI_CONVENTIONS.md — Synthire frontend conventions

The rules for building UI so a screen added in six months looks and behaves like
one added today. `FE_DESIGN_GUIDELINES.md` covers *visual* direction
(colour, spacing, tone); this file covers **which component to reach for, where
it lives, and what not to hand-roll**.

Read this before adding a screen or a component.

> **Keep this file current.** Adding a `components/ui/` primitive, adding
> anything reusable to `lib/` or `components/shared/`, or changing an existing
> component's API means updating this doc **in the same PR** — the catalogue in
> §2 and the layout in §3 are the parts that go stale first. Fixing a row in the
> known-drift table in §9 means **deleting that row**. See "Keeping these docs
> current" in the root `CLAUDE.md`.

---

## 1. The one rule

> **Look in `@/components/ui` first. If a primitive exists, use it. If it almost
> exists, extend it there — do not fork it into your screen.**

Every primitive is exported from the barrel, so there is exactly one import:

```tsx
import { Button, Select, Modal, useToast } from "@/components/ui"
```

Never deep-import (`@/components/ui/button`). The barrel is the public surface.

---

## 2. The primitive catalogue

Everything in `components/ui/`. This is the complete list — if you are
about to build something not on it, that is the moment to ask whether it belongs
here rather than in a screen file.

| Import | Use for | Never instead |
|---|---|---|
| `Button` | Any action with a label | a raw `<button>` |
| `IconButton` | Icon-only action (`icon` + required `label`) | `<button className="tsIconBtn">` |
| `Input`, `Textarea` | Text entry. `Textarea` with `maxLength` shows the count and stops typing at the limit. With `limit` it shows the same count and lets the text go over: use it, with `error` and the form's submit off, for a field that code can fill with a longer text — the browser does not apply `maxLength` to a value set by code, and cuts a paste without a word (SYN-119) | raw `<input>` / `<textarea>` |
| `Select` | **Every dropdown**. A `placeholder` that is showing is drawn in the muted colour (`data-empty` on the `<select>`): nothing is chosen yet, so it must not look like a value (SYN-164) | a native `<select>` |
| `Checkbox`, `Toggle` | Boolean input | raw `<input type=checkbox">` |
| `Slider` | Numeric range (scoring importance) | raw `<input type="range">` |
| `Card` | Any surface/panel | a bare `<div>` with a border |
| `Modal` (`role="dialog"`, named by its `title`, takes focus on open and gives it back on close) | Any overlay | a hand-rolled fixed-position div |
| `Tabs` | In-page section switching | hand-rolled button rows |
| `Badge` | Small status/label chip | a styled `<span>` |
| `StagePill` + `STAGE` | Candidate pipeline stage | your own stage colour map |
| `ScoreRing`, `ScoreBar` (optional `display` overrides the `%` readout), `ScorePill` (`score: number \| null` — null renders a dash, never 0) | Any score display | a hand-rolled percentage bar |
| `AIPill` | Marking AI-generated surfaces | a plain label |
| `Avatar` | Person representation | your own initials logic |
| `SearchInput` | Search fields | `Input` with a magnifier bolted on |
| `Tooltip` | Hover explanation | `title=""` |
| `useToast()` | All user feedback | `alert()`, inline banners |

### `IconButton` is the one people forget

`IconButton` requires a `label` and applies it as `aria-label`. A raw
`<button className="tsIconBtn">` renders identically and is **invisible to
screen readers**. If you are typing `tsIconBtn`, you want `IconButton`.

---

## 3. Where things live

```
(frontend/)
├── app/                      # routes only — thin. A page renders ONE component.
│   ├── (auth)/ (recruiter)/ (interviewer)/    # route groups = layout boundaries
│   └── globals.css           # ALL styling: 71 tokens, 431 .ts* classes
├── components/
│   ├── ui/                   # ← design system. Reusable, no business logic, no hooks/queries.
│   ├── shared/               # ← cross-role composites: Sidebar, Navigation,
│   │                         #    CommandPalette, Tweaks (theme and density: ApplyTweaks on every page,
│   │                         #    TweaksMenu in the account menu), Logo, NotificationToast,
│   │                         #    ListLoadError ("Could not load …" + Retry),
│   │                         #    ConfirmDialog (confirm an action that cannot be undone),
│   │                         #    DocxPreview (a Word file as its pages, in a frame that can do nothing; the addresses of its links are listed in a row under the pages, SYN-162),
│   │                         #    Account (/account: own name and sign-in address, every role)
│   ├── (auth)/ (recruiter)/ (interviewer)/    # screens, by role
├── hooks/queries/            # ← ALL data access. One file per domain.
├── hooks/useNow.ts           # useNow(): the browser's clock, null until mounted — for any date, greeting or "today" in a page
├── hooks/useMediaQuery.ts    # useMediaQuery(query): does the window match a CSS media query — false on the server and while React takes over the server's page
├── hooks/useReloadOnForbidden.ts  # useReloadOnForbidden(error?): a 403 re-reads the user (useAuth().reloadUser()), so an open page follows a role that changed; returns the same check for a mutation's onError
├── context/AuthContext.tsx   # session only
└── lib/
    ├── api.ts                # typed client — components never import this directly
    ├── auth.ts               # token storage, the route-gate cookie (role only), postLoginPath(), tokenIsStale(token, storedRole): the access token's role is not the stored one (tested)
    ├── permissions.ts        # can(user, permission), hasCompanyScope(user, permission): what the signed-in user may do, from the `permissions` the API sends with the user; PERMISSIONS, the API's names; INVITE_NEEDS, the permission needed to invite each role, the API's too (pure, tested)
    ├── audit.ts              # auditSentence(item): one line for a row of the audit log, a sentence for every action of the API and a fallback for one it does not know; AuditItem (pure, tested)
    ├── team.ts               # invitableRoles(viewer), invitationActions(viewer, invitation), memberActions(viewer, you, member): what the viewer may do on the team page, asked of the permission map (pure, tested)
    ├── roles.ts              # ROLES; roleLabel(): a role's name for the screen ("Admin"); roleName(): the same in a sentence ("an admin"); roleChangeNote(): what a new role allows, for the confirm step; roleBadgeVariant() (pure, tested)
    ├── types.ts              # domain types
    ├── screen.ts             # NARROW_SCREEN: the media query of a narrow screen (900 px and less) — the same width as the `@media (max-width: 900px)` block of globals.css
    ├── tweaks.ts             # parseTweaks(raw): the theme and the density in the text that localStorage holds — only an option that exists, else the default; TWEAKS_KEY, DEFAULT_TWEAKS
    ├── utils.ts              # cn(), initials(), the date formatters (formatDate … formatRelative), monthName(), humanize(), plural(), joinPresent(), uniqueTexts(), localDayRange(), localDaysRange(), localDayKey(), guardedBy() (the callbacks of a write behind a click guard: the guard is freed at once on a failure, 500 ms after a success), withinDoubleClick() (is a moment less than 500 ms from now, before or after: for a button that takes the place of the one just clicked)
    ├── scoring.ts            # skill-verdict + score-breakdown view models (pure, tested); parseAiAnalysis() reads the stored AI analysis; questionFocusLabel() names the gaps generated questions target
    ├── stages.ts             # the candidate stages, their names, filter options and badge tone, and the activity feed's wording (pure, tested)
    ├── sources.ts            # CANDIDATE_SOURCES (where a candidate came from, chosen at upload) and sourceLabel() — in step with the API's list (pure, tested)
    ├── candidate-display.ts  # a candidate row's state, display name and score — null until scored (pure, tested)
    ├── failed-upload.ts      # failedUploadPage(): what the page of a failed upload says — the reason, the advice, a name that was read, the name the file had, the file to show or download; failedUploadLabel(): what a failed upload is called in the list (pure, tested)
    ├── candidate-filters.ts  # the job's candidate filters: NO_FILTERS, passesFilters() (the four score sliders, min years, minimum degree — no data is not a pass; the overall score goes to the API as `min_score`), anyFilterSet() (an empty list is then "none match"), DEGREE_LEVELS (pure, tested)
    ├── invitation.ts         # the schedule form's default message to the candidate + its length limit (pure, tested)
    ├── job-labels.ts         # names and option lists of a job's and an interview's stored values; normalizers for a parsed JD (pure, tested)
    ├── rounds.ts             # roundPickerState(): what the round step of the schedule form and Settings → Interview rounds shows — ready, loading, error or empty; moveRound(): the position writes for a move (pure, tested)
    ├── interview-notes.ts    # what is true of an interviewer's notes: notesHint(), notesAreUnsent(); the limit of a feedback text: FEEDBACK_TEXT_MAX, feedbackTextProblem(), notesCount() (pure, tested)
    ├── interviewer.ts        # interviewerLabel(): who an interview is assigned to (pure, tested)
    ├── meeting-link.ts       # meetingLink(), openMeeting() and the button's labels (pure, tested)
    ├── job-tab.ts            # jobTab(), jobTabHref(): the job page's tab in the address (pure, tested)
    ├── job-edit.ts           # jobUpdatePayload(): the job edit form's PATCH body — empty fields clear, not kept (pure, tested)
    ├── job-form.ts           # the checks of the two job forms: jobTitleProblem() (required, at most JOB_TITLE_MAX — the API's limit), jobStepErrors() (what stops a step of Create job), skillProblem() (a skill is in one list, one time, in any case), skillsNotIn() (pure, tested)
    ├── jd-file.ts            # jdFile(): a job's attached JD file — type and file name; JD_WORD_NOTE for a Word file that cannot be drawn (pure, tested)
    ├── resume-file.ts        # resumeFile(): a candidate's resume file — type, a PDF or not, file name; downloadResume(); saveFile(): the one way code saves a file (the interview room has two download links of its own in its page); pdfFrameUrl(): the address of a PDF for a frame; WORD_PREVIEW_NOTE (a Word file that cannot be drawn)
    ├── docx-frame.ts         # a Word file as a page for a locked frame: drawDocx() (the one that a screen calls) and watchDocxFrame(), DOCX_FRAME_SANDBOX, cleanDocxDom(), safeHref(), linkParts() and DOCX_MAX_LINKS (the addresses of the links, for the list under the pages), fitDocxFrame(); the limits of a file that is drawn: DOCX_MAX_UNPACKED, DOCX_MAX_TAGS, DOCX_MAX_WORD — counted in the file, while the library draws and in what it drew (docxToFrame()); the counts are not a full defence, so a file whose drawing did not end within DOCX_DRAW_LIMIT is not drawn again in that browser, SYN-163 (tested; the drawing itself is checked in the browser)
    ├── education.ts          # educationDisplay(): one education entry — degree with its field, school, year (pure, tested)
    ├── insights.ts           # figures built from API data: the insight sentence (null = no card), avgDaysToHire(), aiBudgetMeter(), ratingAveragePercent(), stageBreakdown() (the stage chart's rows), sourceBreakdown() and roundPassRates() (the same bars for Analytics → Source effectiveness and Round pass rate, with a detail `note` under each bar; `FunnelChart` takes an `empty` text), latestTrendPoint() + monthLabel() (pure, tested)
    ├── email.ts              # emailTypeLabel(), emailStatus(), EMAIL_LOG_FILTERS: words for the email log (pure, tested)
    ├── paging.ts             # fetchAllPages(): loads a whole list from a paged endpoint — complete or an error (pure, tested)
    ├── search.ts             # searchTerm(), matchJobs(): what the command palette sends and how it filters jobs (pure, tested)
    ├── upload-status.ts      # the resume upload dialog's logic: uploadRow() (a row's state), batchOutcome(), the batch check (checkUploads(), nextUploadCheck(), restartChecks(), pendingUploadIds(), mergeProgress(), uploadPollInterval()) and the picked files (fileSizeLabel(), pickedFileProblem(), pickedFileKey(), withoutRepeats()) (pure, tested)
    ├── security-headers.ts   # CSP + framing/HSTS headers, applied by middleware.ts (pure, tested)
    ├── sentry.ts             # parseSentryDsn(), scrubUrl(), the server envelope — shared by both reporters (pure, tested)
    ├── report-browser.ts     # browser errors to Sentry: initErrorReporting(), reportError(), setReportingUser() (filters tested)
    ├── report-server.ts      # reportServerError(): the forwarder's and the middleware's errors to Sentry (tested)
    ├── timezones.ts          # wall time in a chosen zone ↔ instant, zone picker options, datetime-local values, missingPick(): what the schedule form still needs (pure, tested)
    └── icons.tsx             # the icon set
```

**Which folder?**

- Reusable, no business logic, could ship in any app → `components/ui/`
- Used by more than one role, knows about Synthire → `components/shared/`
- Belongs to one screen → the role folder, in the screen file
- Fetches data → it needs a hook from `hooks/queries/`, not `apiFetch`

**Who sees a control?** A screen shows a button, a menu item or a link with
`can(user, 'candidates.move')` or `hasCompanyScope(user, 'candidates.read')`
(`@/lib/permissions`, `user` from `useAuth()`), never with `user.role === …`:
`tests/permissions.test.ts` fails when a `.ts` or `.tsx` file under `components/`,
`app/` or `hooks/` compares `.role`, switches on it or passes it to `.includes()`
(it reads the text, so write no other form of the comparison either). The names are the API's (`backend/src/middleware/permissions.ts`),
and the same test fails when the two lists differ. A user with no `permissions`
(saved in the browser before the API sent them) holds nothing, so the control is
not shown. This is what the screen shows, not the rule: the API refuses the
request whatever the screen shows. A role's name on the screen is `roleLabel(role)`
("Admin") or, in a sentence, `roleName(role)` ("an admin"), both in `@/lib/roles`.
What the viewer may do with a team row or an invitation comes from `@/lib/team`
(`invitableRoles()`, `invitationActions()`, `memberActions()`), which asks the
same map.

---

## 4. Data access — non-negotiable

```tsx
// ✅ the only shape
const { data, isLoading, isError } = useCandidates(filters)
if (isLoading) return <Skeleton />
if (isError)   return <ErrorState />

// ❌ never
const data = await apiFetch("/api/candidates")
```

- **Never call `apiFetch` from a component.** Add a hook to `hooks/queries/`.
- **Never call `lib/api.ts` auth functions.** `useAuth()` is the only entry
  point for `login` / `logout` / `signup`.
- Every data-dependent component handles **loading, error, and empty** states.
  An empty state is an icon plus a message — never a crash, never a blank panel.
- Mutations that need instant feedback follow `useUpdateCandidateStage()`:
  optimistic update with rollback on error.

---

## 4b. Content Security Policy

The CSP and the other security headers live in `lib/security-headers.ts` and
are applied to every page by `middleware.ts` — in `next dev` **and** on Cloudflare
Pages. Never put them back in `next.config.mjs` `headers()`: `next dev` honours
it, but the Pages build silently drops it, which left production with no headers
at all (SYN-060). Three rules that have already cost debugging time:

- **`frame-ancestors 'self'`, never `'none'`** (and `X-Frame-Options: SAMEORIGIN`,
  not `DENY`). Safari applies the page's `frame-ancestors` to the `blob:`
  documents the viewers frame, so `'none'` blanked our own resume and JD previews
  there while Chrome showed them (SYN-058). `'self'` still stops other sites from
  framing the app. A test in `tests/security-headers.test.ts` pins this.

- **`frame-src` has no fallback you can rely on.** It falls back to
  `default-src 'self'`, and a `blob:` URL is not `'self'`. The resume viewer
  fetches a PDF with an auth header, wraps it in a blob URL and renders it in an
  `<iframe>` — without `frame-src 'self' blob:` the browser blocks the frame and
  the pane renders **blank with no error**.
  A Word file is not framed by an address: `DocxPreview` writes its pages into
  the `srcDoc` of a frame with `sandbox` (`lib/docx-frame.ts`, SYN-159). That
  frame gets this policy from the page and a stricter one of its own
  (`default-src 'none'`). The stricter one is the only thing that stops a
  picture that the CSS of a file asks for: `img-src` here allows any https
  address. The frame needs nothing added here, and its `sandbox` stays
  empty: no `allow-scripts`, no `allow-same-origin`, and since SYN-162 no
  `allow-popups`. **A link of a file is never pressed in the preview.** A file
  says how large its link is, and one link as large as the page made every press
  open a stranger's address. `cleanDocxDom()` takes the address off each link
  and gives the web and email addresses back; `DocxPreview` lists them in a row
  of 32 px under the pages ("3 links in this file"), each with the host that
  the browser will open (`linkParts()`) and the whole address, and a press there
  opens it with `rel="noopener noreferrer"`. At most `DOCX_MAX_LINKS` (100) are
  listed. A link in a PDF is the browser viewer's own and is not covered.
- **`connect-src` must name every API origin.** It listed a worker URL that was
  never deployed, so the moment the header applied in production every API call
  would have been blocked. It is now derived from `NEXT_PUBLIC_API_URL`. Browser
  error reports go to the app's own `/api/relay` (SYN-097), so no Sentry origin
  is listed.

If a resource silently fails to load, check the browser console for a CSP
violation before suspecting the code.

## 5. Styling

- **All CSS lives in `app/globals.css`.** No CSS modules, no styled-components.
- Use existing `ts*` classes. Search `globals.css` before inventing one.
- Inline `style={{}}` is acceptable for genuine one-offs (a single margin), not
  for anything reusable.
- Colours come from tokens (`var(--muted)`, `var(--primary-3)`,
  `var(--stage-hired)`). **Never hardcode a hex value** — it breaks theming.
- Theme and density switch via `data-theme` / `data-density` on `<html>`,
  persisted by `components/shared/Tweaks.tsx` (a stored value is checked by `parseTweaks()` in `lib/tweaks.ts`). The user changes them in the
  account menu of the top bar (SYN-151). Anything hardcoded ignores both.
- **Nothing floats over a page.** A fixed button in a corner lies on the page's
  own controls there — the old theme button covered a part of "Continue" on
  Create job. A setting goes in a menu or on a page.
- **Two elements in a `Button`'s label get the button's gap.**
  `<Button><span>Upload JD</span><AIPill>…</AIPill></Button>` needs no margin:
  a label with two or more elements is laid out with the gap of the button
  (SYN-150). A text with one icon after it is not changed.
- AI surfaces use `.ai-text`, `.ai-border`, `.ai-surface` so AI output is
  visually distinguishable from user data.
- **Phones:** only the public pages have a narrow-screen layout — the landing
  page and the account pages (`.tsLanding-*`, `.tsLogin-*`), in the one
  `@media (max-width: 760px)` block of `globals.css` (SYN-077, SYN-093).
  `body` does not scroll (`overflow: hidden`), so a full-page layout scrolls
  itself (`overflow-y: auto`). Scope a phone rule to its page: `.tsGrid-3` is
  shared, so the landing page narrows `.tsLanding-features .tsGrid-3` only.
  `tests/phone-layout.test.ts` keeps the block's main rules.
- **Tablets and small laptops:** the signed-in app must work from 768 px
  (SYN-150 to SYN-158). A header row wraps (`flex-wrap`) and never pushes a
  button off the screen — `.tsCD-header`, `.tsConduct-head`. The width blocks
  are in `globals.css` before the phone block, and blocks that set the same
  property of one element go from wide to narrow: 1420 / 1380 / 1320
  px make the landing page's example cards smaller; at 1150 px the dashboard
  and a job's candidate tab put their columns one above the other; at 1100 px
  the landing page's cards go under its text; at 900 px (`NARROW_SCREEN`) the
  sidebar starts collapsed, the top bar shows the avatar only, and the
  candidate page puts the resume above the analysis. A grid column that must be
  able to get narrower than its content is `minmax(0, 1fr)`, not `1fr`. A row
  whose parts do not all fit lets the least needed part go by the width of its
  list, not of the window (a container query): the list row of a job's
  candidates, `.tsCandRowFull`, draws its score bar only in a list of 700 px or
  more and leaves out the skills that do not fit. Write the narrow form as the
  first rule and the wide form in the query: a browser without container queries
  then gets the form that fits. Check a
  new screen at 1440, 1366, 1280, 1024 and 768 px: no text on another, nothing
  cut, no page that scrolls sideways. `tests/tablet-layout.test.ts` keeps the
  rules; it reads the source, so it does not show that a screen is right.

---

## 6. Formatting rules

**Use `formatDate()` from `@/lib/utils`.** Do not call `toLocaleDateString()`,
`toLocaleTimeString()` or `toLocaleString()` on a date in a component, and do
not build one with `Intl.DateTimeFormat` or by cutting `toISOString()`. A
month's name for a calendar header is `monthName(n)`. `tests/utils.test.ts`
reads every component and fails on a date turned into text in place.

Bare `toLocaleDateString()` renders differently depending on the viewer's
browser locale, so the same screen shows `9/6/2026` for one user and `06/09/2026`
for another. Any new date format goes into `lib/utils.ts` as a named export
(`formatDateTime`, `formatRelative`), not inline.

**A file's size is `fileSizeLabel(bytes)`** (`@/lib/upload-status`): "under 1 KB",
"22 KB", "5.3 MB". A size rounded in place showed "0 KB" for a small file (SYN-115).

**A count is `plural(n, "candidate")`; a row of values is `joinPresent([a, b])`**
(`@/lib/utils`). A fixed plural gives "1 candidates"; a separator written
between two values is left hanging when one of them is missing ("30 min ·").
A date range is `joinPresent([from, to], " – ")`.

**"Today" is the viewer's day.** To ask the API about today, send
`localDayRange()` (`@/lib/utils`) as `from` / `to` — the two local midnights as
instants. Never compare against `new Date().toISOString().split('T')[0]`: that
is the UTC date, which is yesterday or tomorrow for part of every day outside
UTC (SYN-010). Days the viewer picks in `<input type="date">` fields, both
included, go through `localDaysRange(fromDay, toDay)`: an empty or unreal day
is left out, and a first day after the last gives `null` — say so on the
screen and send nothing (SYN-055). The viewer's day in that same `YYYY-MM-DD`
form is `localDayKey()` — what a link passes to `/interviews?from=…&to=…`
(SYN-102).

Same rule for initials: `initials()` from `@/lib/utils`, or just use `Avatar`.

**A time the user picks in a zone goes through `@/lib/timezones`.** Never build
an instant with `new Date(y, m, d, h, mi)` — that reads the numbers in the
*browser's* zone, which is how "2 PM Pacific" from an IST browser was saved as
2 PM IST (SYN-002). Use `zonedTimeToUtc(wallTime, zone)`, and compare zones with
`sameZone()` (browsers report aliases: Chrome says `Asia/Calcutta` for
`Asia/Kolkata`). An `<input type="datetime-local">` has no zone: read and write it with
`toLocalInput(instant, zone)` and `fromLocalInput(value, zone)`, in the zone the
interview's emails use, never the browser's (the Reschedule dialog, SYN-110).
**A form that sends something opens with no time chosen:** the
schedule form reads its picks with `pickedInstant()`, which is null until a day
and an hour are both picked, and "Schedule" stays disabled until then. It used
to open on 2 PM with a day chosen, so one untouched click booked an interview
and emailed the candidate (SYN-109). **A button that is off says why, beside
itself:** `missingPick(day, hour)` gives the one text ("Pick an hour.", "Pick a
day.", "Pick a day and an hour.") that the form shows under the time boxes and
in the footer beside "Schedule" (`#schedule-blocker`, which the button names in
`aria-describedby`); for a time that has passed both show that text. The line in
the footer has a line height of 17 px, so two lines are as high as the buttons
(SYN-164).

**A preview of an email shows only what will be sent.** In the schedule form the
recruiter edits one thing, the message (`standardInvitationMessage()` and
`INVITATION_MESSAGE_MAX` from `@/lib/invitation`), and it is sent as
`candidate_message`. Role, time, duration and link are shown read-only because
the server adds them. The form used to build a whole email locally — with a
different subject and with the interviewer's notes in it — that was never sent,
and rebuilt it on every field change, wiping the recruiter's edits (SYN-009).
Do not re-create server-rendered text in a component; show its inputs. The
interviewer's preview follows the same rule: for an address that is not on the
team (`useTeam()`), it says an invitation is sent, because that is the email
that goes out (SYN-003).

**A list shows all of it, or says it could not.** A screen that lists, counts,
sorts or searches rows loads the whole list (`fetchAllPages()` in `@/lib/paging`,
through a hook such as `useAllCandidates()`), never the API's first page as if
it were everything (SYN-070). When the load fails, render
`<ListLoadError what="…" onRetry={refetch}/>` from `components/shared/` — not
the empty state, and not a count of 0. If an earlier complete list is still in
hand, keep it on screen under the error.

**A candidate's name and score go through `candidateDisplay()`** from
`@/lib/candidate-display`. Never print `c.name` or `c.overall_score ?? 0` from
a list: an upload's row exists before the resume is read, under a placeholder
name and with no score, and screens that printed it showed a candidate called
"Processing..." who scored 0% (SYN-008). It returns `state` (`processing` /
`failed` / `ready`), the `name` to show and a `score` that is `null` until there
is one. Failed uploads are not in candidate lists at all — they arrive as
`failed_uploads` on the same response and are rendered by `FailedUploads`,
which offers "Add anyway" on a file the document check refused (`can_add_anyway`, SYN-106).
The page of one failed upload is `FailedUploadView`, not the candidate page (SYN-128):
take what it says from `failedUploadPage()` in `@/lib/failed-upload`. Name a failed
upload in a list with `failedUploadLabel()` from the same file: the name its file had,
else the name that was read, else "Upload failed" (SYN-116). Do not print `f.name`.

**Show API validation messages with `apiErrorMessage(err, fallback)`** from
`@/lib/api` — it surfaces the first field-level 422 message (e.g. "scheduled_at
must be in the future") instead of a generic "Validation failed".

**Show a failed AI action with `aiFailure(err)`** from `@/lib/api` — it gives the
message to show and whether "Try again" can help (not for a daily limit). A
failure must never put a panel back in its empty state with no message
(SYN-059).

---

## 7. Component file conventions

- Every file in `components/` starts with `"use client"`.
- Pages under `app/` are server components and export `runtime = "edge"`
  (required by `next-on-pages`).
- **No thin re-export stubs.** A file whose entire body is
  `export { X } from "./Y"` adds an import hop and buys nothing. Import from
  where the component actually lives.
- `strict: false` in this project — do not fight existing `any` props, but type
  new code properly.
- Props interfaces are named `<Component>Props` and exported when a caller may
  need them.
- **A button that writes (creates, changes or emails) sends once (SYN-111).**
  `disabled={mutation.isPending}` is not enough. `isPending` reaches the
  component only after a re-render, so a second click inside that gap gets
  through. It is also false again as soon as the answer comes: after a fast
  answer, the second click of a double click finds the button working again.
  Keep a `React.useRef(false)` with the component's other hooks. In the
  handler, after the handler's own validation and right before the mutation,
  return when the ref is set, then set it. What releases the ref depends on
  the control:
  - The page moves away, or the component that holds the ref unmounts (Create
    job, Save changes, Schedule): clear the ref when the request fails
    (`ref.current = false` in `onError` or the `catch`), and leave it set
    after a success.
  - The control is still on screen after the answer, even for one render
    ("Send again" in its row, a row that goes when its list is loaded again, a
    dialog closed by the component that holds the ref — Save round, Cancel and
    Move interview — and Shortlist / Reject): give the mutation its callbacks
    through `guardedBy(ref, { onSuccess, onError })` from `lib/utils.ts`, and
    do not release the ref by hand. A failure clears the ref at once: a retry
    is not a double click. A success clears it 500 ms later: a fast answer
    comes before the second click of a double click, and a ref cleared at the
    answer lets that click send again. For those 500 ms every button that
    shares the ref does nothing.

  A second `mutate()` on one `useMutation` result drops the callbacks given to
  the call before it. So a mutation whose callbacks release a ref is called
  only behind that ref. A control outside that ref gets its own `useMutation`
  call (`reorderType` beside `updateType` in `Settings.tsx`).

  `tests/double-click.test.ts` lists the guarded buttons, so add a new one
  there.
- **A button that takes the place of the one just clicked ignores the rest of
  that click (SYN-138).** In the Create job form, Continue and Create job are
  one button slot. The second click of a double click on Continue landed on
  what the next step put there: at step 3 that was Create job, and the job was
  created without the review step. Keep the moment of the change in a ref
  (`steppedAt.current = Date.now()`, set where the form moves forward), and
  start each handler of that slot with
  `if (withinDoubleClick(steppedAt.current)) return` (`lib/utils.ts`, 500 ms).
  Do not set the moment on Back or on a failed check of the step in
  `goNext()`: neither puts a new button under the pointer. A key that is held
  down is a second way in: Enter on a focused button clicks it again on each
  repeat of the key, at any speed. The container of the step buttons stops
  that with `onKeyDown={e => { if (e.repeat) e.preventDefault(); }}`.

---

## 8. Adding a new screen — checklist

1. Route file in the right `app/(role)/` group; export `runtime = "edge"`; render one component.
2. Component in the matching `components/(role)/` folder; `"use client"`.
3. Data via a hook in `hooks/queries/` — add one if it does not exist.
4. Loading, error and empty states all handled.
5. Every control from `@/components/ui`. Zero raw `<button>`, `<select>`, `<input>`.
6. Colours from tokens; check it in both themes and both densities.
7. Dates via `formatDate()`.
8. Add the route to the table in `CLAUDE.md` (this folder).
9. `npm run lint` and `npm run typecheck` clean.
10. Walk it in the browser per `TESTING_RULES.md` before calling it done.

---

## 9. Known drift — fix when you touch these files

Recorded so it is a decision rather than an accident. **Fixing a row means
deleting it** — this table must shrink, or it becomes the next stale doc.

| Drift | Where | Fix |
|---|---|---|
| 6 raw `<button className="tsIconBtn">` (counted 2026-12-18), each with an `aria-label` — `tests/dialogs-and-controls.test.ts` fails on one without | `ui/modal.tsx`, `ScheduleModal`, `Candidates`, `Sidebar` | swap to `IconButton` (its `label` is required) |

Recently cleared: the resume viewer's zoom and download buttons are `IconButton` (SYN-100); the 7 icon buttons with **no** accessible name are now
`IconButton`; all 11 inline `toLocaleDateString()` calls now use the shared
formatters; `Avatar` uses `initials()`; and the dead files (`lib/data.ts`,
`InterviewsList`, `ScoreDisplay`, and the four re-export stubs) are deleted.
