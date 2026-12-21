# Roles, access and onboarding

**Status:** approved by the owner on 2026-12-21 ("go ahead with this plan"), with C7 as proposed. Nothing is built.
**Plans:** `docs/superpowers/plans/2026-12-21-roles-access-roadmap.md` (one plan for each step of the build order)
**Date:** 2026-12-21
**Backlog:** SYN-129 (password change), SYN-165 decision (a), SYN-166, SYN-167,
SYN-168, SYN-170, SYN-171, SYN-172, SYN-173

## Why

Synthire is to be sold to companies with more than one person in hiring. The
access model of today does not carry that. Read from the code on 2026-12-21:

1. **A company has one recruiter for good.** Sign-up always makes a new company
   with one `recruiter`. An invitation always makes an `interviewer`
   (`backend/src/services/team/invite.ts`). No route changes a role.
2. **Nobody can be removed.** There is no remove route and no status on `users`.
3. **`admin` is a name only.** `requireAdmin()` has no caller, no code makes an
   admin, and every guard treats an admin as a recruiter.
4. **Access has two sizes.** Everything of the company (recruiter, admin), or
   one's own interviews (interviewer). A manager who hires for one job fits
   neither.
5. **An interviewer's access never ends**, and an interviewer gets the whole
   candidate record: contact details, scores, AI analysis (SYN-167).
6. **Anyone can make a company.** `POST /api/auth/signup` is public and does not
   prove the address (SYN-129, SYN-173).
7. **Nobody is above the companies.** The service limits (10,000 Neurons a day,
   D1, KV, R2) and each company's use of them are seen only in the Cloudflare
   dashboard, Sentry and SQL. A limit is one value for all companies
   (`wrangler.toml`). Two API routes give the service totals to every company's
   recruiter (SYN-168).
8. **The rule of who may do what is kept twice**, in the API guards and in each
   screen's own test of the role, and the two already differ: the candidate page
   offers Reject, Shortlist and Schedule only when the role is `recruiter`.

What is good and stays: the guards deny by default, the company filter is on
every route, `role-scoping.test.ts` fails when a route is not classified, and
the session design (15-minute token, rotating 30-day renewal, reuse detection).

## Intent

Make access secured and managed: every account starts from an invitation given
by someone who may give that role, each role reaches only what its work needs,
a person who leaves loses access, and the people who run the service can see
and steer it without ever reading a company's hiring data.

### Goals

- Four fixed company roles: `admin`, `recruiter`, `hiring_manager`,
  `interviewer`.
- One place that says what each role may do. The API guards, the screens and
  the tests read it.
- Three sizes of scope: the company, a job, an interview.
- A company exists only after an operator makes it. Its first admin is invited
  by the operator; that admin invites the team.
- A recruiter can invite only an address of the company's email domains.
- A member can be removed, and a role can be changed, by an admin.
- An operator level ("super admin") with its own accounts, sign-in and routes:
  it sees every company's usage against the limits, sets limits for one
  company, and suspends a company.
- A signed-in user can change the password and sign out everywhere.

### Non-goals

- Roles that a customer edits. Single sign-on, SCIM. A second factor for
  company users. One person in several companies. Billing.
- Job-sized scope for recruiters: a recruiter sees every job of the company.
- A form to ask for an account. Analytics for a hiring manager.
- Per-company storage accounting (R2 stays a service total).

### Anti-goals

- **An operator reads a candidate, a resume, feedback, a job's content or the
  text of an email.** Not now and not as "support access". This would make the
  design a failure even if everything else works.
- A change to a company user's row that can make an operator.
- A screen that decides access by its own test of the role name.
- A custom-role editor or a policy engine built "for later".

## Decisions

Decided by the owner on 2026-12-21:

| # | Decision |
|---|---|
| D1 | There are a hiring manager role and a super admin level. |
| D2 | A super admin never opens a company's own data. No support access is planned. |
| D3 | The public sign-up is fully closed. The super admin invites the first admin of a company; that admin invites the team. |
| D4 | Company email domains: a recruiter invites only an address of those domains. Only an admin invites an address outside them, after a warning, and the team list marks that person as external. |

Calls made in the design, shown to the owner and not changed. The owner should
check these when reading:

| # | Call | Reason |
|---|---|---|
| C1 | A recruiter sees every job. Only the hiring manager and the interviewer are scoped. | Scoping recruiters means changing every list for every user; nobody asked. |
| C2 | A hiring manager reads their jobs' candidates, resumes, scores and feedback, moves a stage and writes feedback. No upload, delete, scheduling, team or settings. | The smallest set that lets a manager decide. |
| C3 | An interviewer's access to the candidate and the job ends 14 days after the planned time of the interview. A cancelled interview gives none. | Access should end with the work. |
| C4 | An interviewer does not get the scores, the AI analysis or the skill verdicts until their own feedback is sent, and never the contact details. | An interviewer should judge alone. |
| C5 | The first admin's link works 72 hours. An invitation inside a company keeps its 7 days. | The first link opens a whole company. |
| C6 | For each company that exists, the oldest recruiter becomes its admin. | The same proposal as SYN-165 (a) and SYN-166 (a). |
| C7 | **Accepted with the document on 2026-12-21; the owner named no other answer.** An operator can give a company an admin at any time, in two ways: make an active member of the company an admin, or invite a new address as admin (72-hour link, C5). The new address must be inside the company's email domains. There is no "the company has no admin" condition: a company always has an active admin row (§5), and the usual case is that the person behind it has left. Every active admin of the company is emailed, and both audit logs record it. An operator never removes a member and never lowers a role. | Without it a company whose only admin has left is locked out for good. It is the one way an operator changes who is in a company, so it is narrow (admin only, inside the domains) and loud. The operator still reads no hiring data (D2). Asked by the review. |
| C8 | Operators sign in with a password and a code from an authenticator app, built in the API. | Cloudflare Access would need a domain of our own; the app is on `pages.dev`. |
| C9 | A removed member, a suspended company or a changed role takes effect at sign-in and at the next renewal: at most 15 minutes for a token already given. | It is the rule the code has today for a role change, and it adds no database read to each request. The alternative, one read of the user's status on each request, makes it immediate. |
| C10 | An operator sees the accounts of a company's members (name, address, role, status), and no hiring data. | Onboarding, a lost admin and "end the sessions of a user" need the accounts. |
| C11 | A new password has at least 12 characters (8 today). | A longer password is the cheapest gain. |
| C12 | The console is a route group of the app that exists (`/platform`), and the operator's token is kept in memory only. | No second deployment. A reload means a new sign-in. A console on its own origin is a later hardening. |
| C13 | Removing a member takes them off the scheduled interviews they run (the interview shows "Not assigned") and skips the emails to them that are not sent yet. A recruiter or an admin can then assign another team member. | "A person who leaves loses access" must also hold for the reminder that carries the candidate's name and the meeting link. Asked by the review of this document. |
| C14 | The interview scope belongs to every role: whoever is assigned to an interview reaches that interview, its candidate and its job, by the interviewer's rules (C3, C4), beside what their role gives. | It is what the code does today (`requireOwnInterview`), and a recruiter or a hiring manager is often the interviewer. Asked by the review. |
| C15 | Operators are made by the script only, with the password typed in the terminal. The console lets an operator change their own password (current password and a code) and remove another operator. A forgotten password or a lost authenticator is reset by the script. | The most privileged credential gets no emailed link and no public page. Asked by the review. |

## Approaches

Three were weighed.

1. **Role names in each route.** Add the new roles to today's checks and make
   the super admin one more value of `users.role`. Smallest. One wrong check
   then opens every company, and the screens keep their own copy of the rules.
2. **Fixed roles, one permission map, two levels (chosen).** Described below.
   The rules live in one place, the operator level is a separate door, and both
   run in the Worker and the app that exist.
3. **Roles that each customer edits.** Permission tables for each company, an
   editor, a console as a service of its own. Most flexible, several times the
   work, and no customer has asked.

The owner was told that the second would be used and did not object.

## Design

### 1. Two levels

```
PLATFORM   operator  ──  /api/platform/*  ──  usage, limits, company status, accounts
              │ (no route to hiring data)
COMPANY    admin, recruiter, hiring manager, interviewer  ──  /api/*  ──  one company's data
```

The two levels share no identity, no token and no route. A company token is
refused on `/api/platform/*` and an operator token on every other route.

### 2. Company roles and the permission map

`ROLES` becomes `admin`, `recruiter`, `hiring_manager`, `interviewer`.

One module in the API holds the map from a permission to the roles that have
it and the scope each role has it in. A guard asks for a permission
(`can(user, 'candidates.move')`), never for a role name. `GET /api/auth/me`
also returns the caller's permissions, and a screen shows a control by asking
the same list. `authorize.ts` keeps the scope checks; the role-name helpers
(`requireRecruiter`, `recruiterOnly`, `isStaff`) are replaced.

Scopes: **company** (every row of the company), **job** (the jobs the user is
a member of), **interview** (the interviews assigned to the user, inside the
time of C3). A caller's access is the union of what the role gives and the
interview scope of the interviews assigned to them (C14): a hiring manager who
runs an interview of a job they are not a member of reaches that interview as
an interviewer does. The map therefore holds, for a permission and a role, a
scope; the interview scope is checked for every role.

| Permission | Admin | Recruiter | Hiring manager | Interviewer |
|---|---|---|---|---|
| Invite an admin, a recruiter or a hiring manager | company | no | no | no |
| Invite an interviewer | company, any address | company, company domains only | no | no |
| Change a member's role, remove a member, bring one back | company | no | no | no |
| Company profile, feedback form (SYN-165), audit log | company | no | no | no |
| Read the team list | company | company | no | no |
| Interview rounds, email activity, the company's AI usage | company | company | no | no |
| Create, edit, close, delete a job; set its members | company | company | no | no |
| Read a job and its JD file | company | company | job | interview |
| Upload resumes, delete a candidate, "Add anyway" | company | company | no | no |
| Read a candidate and the resume | company | company | job | interview |
| Read scores, AI analysis, skill verdicts | company | company | job | interview, after own feedback |
| Read a candidate's contact details | company | company | job | no |
| Move a candidate's stage | company | company | job | no |
| Schedule, move, cancel an interview | company | company | no | no |
| Read an interview | company | company | job | own |
| Write feedback | company | company | job | own |
| Read the feedback of others | company | company | job | no |
| Generate interview questions | company | company | job | interview |
| Analytics | company | company | no | no |
| Own name, address, password, email preferences | self | self | self | self |

A known tension with C4: the generated questions name the gaps the screening
found (`focus`). They stay, because they tell the interviewer what to verify;
the numbers and the AI's verdict text are what is hidden.

### 3. Scope in the queries

- **Job scope.** New table `job_members (job_id, user_id, company_id, added_by,
  created_at)`, primary key `(job_id, user_id)`. Only a `hiring_manager` is a
  member. Each list a hiring manager can call (jobs, candidates, interviews)
  takes the restriction "the job is one of mine" in its SQL; each read by id
  checks membership after the company-scoped fetch, so another company's id
  stays 404 and "exists, not yours" is 403, as today.
- **Interview scope.** `hasAssignedInterview()` also needs
  `status != 'cancelled'` and a planned time not older than 14 days
  (`INTERVIEWER_ACCESS_DAYS`). After that time an interviewer still lists their
  own past interviews and can still send their feedback; the candidate, the
  resume, the JD and the questions answer 403.
- **Fields.** One function shapes a candidate for the caller: an interviewer's
  answer has no `email`, `phone` or `location`, and no scores, `ai_analysis`,
  `score_attribution` or `skill_matches` until a feedback row of that user
  exists for an interview of that candidate.
- **Feedback read (SYN-169).** `GET /api/interviews/:id/feedback` answers a
  list: every feedback with its sender for company and job scope, the caller's
  own only for an interviewer.

### 4. Onboarding and invitations

Every account starts from an invitation. The mechanism is the one of SYN-003
(`invitations`, a 64-character token, only its SHA-256 stored, single use, the
link cut from the queued email once sent).

**A new company (operator).**

1. `POST /api/platform/companies` with the name, the plan, the email domains,
   optional limits and the first admin's address. One batch makes the company
   with status `pending`, an invitation with the role `admin` and no inviting
   user (the operator's id is kept on it), life 72 hours, and the email. 409
   when the address has an account.
2. The existing public pages show and accept it. The inviter is shown as the
   Synthire team. Accepting makes the user, and in the same batch, conditional
   on the same claim, sets the company to `active`.
3. Until then the company has no user and no data. An operator can send a new
   link (the old one dies) or delete a company that is still `pending`.

**The team (admin).** `POST /api/team/invitations { email, role }`. An admin
gives any of the four roles, to any address; for an address outside the
domains the form warns first. Seven days, as today.

**Interviewers (recruiter).** The same route; from a recruiter the role is
always `interviewer` and the address must be inside the company's domains,
else 403 "… is outside your company's email domains. Ask an admin to invite
this person." The schedule form's invitation of a new address
(`ensureInvited()`) follows the same rule and answers 422 on
`interviewer_email` before anything is written.

**Email domains (D4).** `companies.email_domains`, a JSON list of lower-case
domains, set and changed by an operator only; an admin sees it. A domain has a
dot, no `@`, and is not a public mail service (a short fixed list). An address
is inside when the text after its last `@`, lower-cased, equals a domain
exactly; a subdomain is listed by itself. A company with no domain (one that
uses a public mail service, and every company that exists at the migration):
only an admin invites. The team list marks a member as external when the
company has a domain and the member's address is outside all of them; the mark
is worked out when the list is read. A member who later changes their own
sign-in address to an outside one keeps the account and gets the mark.

**What stays checked** on every invitation: the company and the role come from
the inviter's token and the invitation, never from the request; an address on
the team is 409, an address with an account in another company is 409, the
candidate's own address is 422 in the schedule form; 25 pending invitations at
most; the link proves the mailbox.

**Sign-up closes (D3).** `POST /api/auth/signup`, its rate-limit binding, the
`/signup` page and every link to it are removed, in the same release as the
operator's "new company". The landing page says how to ask for an account.

### 5. Leaving

- `users.status`: `active` or `removed`. An admin removes a member: the status
  changes and every refresh token of the member is revoked (`DISARM_ALL`) in
  one batch. Sign-in and renewal refuse a removed user. The row stays, so
  feedback and the activity feed keep the name. An admin can bring a member
  back; inviting the address of a removed member answers 409 and says so.
- The confirm step says how many scheduled interviews the member still runs.
  In the batch of the removal those interviews lose their interviewer
  (`interviewer_id` NULL, shown as "Not assigned") and the unsent emails to the
  member for them are set to `skipped` (C13). The candidate is told nothing: the
  time does not change.
- `PATCH /api/interviews/:id` also takes `interviewer_id` (a member of the
  company, not removed, not the candidate) for a scheduled interview. The new
  interviewer gets the assignment email and, when it is still ahead, the
  24-hour reminder; unsent emails to the one before are skipped.
- The last active admin cannot be removed or given another role (409). Nobody
  removes or demotes themselves.
- A role change is written to `users.role` and applies at the next renewal (C9).
- The member is told by email when their role changes, when they are removed
  and when they are brought back (the owner, 2026-12-22). The email names the
  company, the change and who made it, and no hiring data.
- `companies.status = 'suspended'`: sign-in and renewal are refused for every
  member, with a message that says the company is suspended. Work already in
  the queues finishes.

### 6. Passwords and sessions

- `POST /api/auth/password { current_password, new_password }` for every role:
  wrong current password 403, counted like the address change (5 an hour). It
  revokes every other refresh token of the user and queues an email to the
  account's address. The `/account` page gets the form.
- `POST /api/auth/sign-out-everywhere`: revokes every refresh token of the
  caller. A button on `/account`.
- New passwords (reset, change, accepting an invitation): 12 to 200 characters.
- Unchanged: forgotten password, address change, the sign-in limit, the token
  and renewal lifetimes, reuse detection.

### 7. The operator level

**Accounts.** Table `platform_admins`: id, email (unique), name, password
hash, the authenticator secret (encrypted with a Worker secret), when the
factor was confirmed, the last time step used, status, created, last sign-in.
Never a row of `users`. Operators are made by a script only
(`scripts/create-operator.sh`: it asks for the password in the terminal and
inserts the row with its hash); the same script resets a password or a factor
(C15). An operator changes their own password in the console, with the current
password and a code.

**Sign-in.** `POST /api/platform/auth/login { email, password, code }`. The
code is a TOTP (RFC 6238, 6 digits, 30 seconds, one step of drift), and a step
that was used is not accepted again. An operator without a confirmed factor
gets the enrolment step first and no session before a code is confirmed. Five
tries in 15 minutes for an address, then 429. Success gives one token: HS256
with its own secret (`PLATFORM_JWT_SECRET`) and its own audience, 8 hours, no
renewal. The console keeps it in memory.

**Guard.** `platformAuth` on the whole router: the token's signature and
audience, then the operator's row read on each call and still active.

**What it reads.** Companies with status, plan, domains, limits, the counts of
members, jobs and candidates, the last activity, and the Neurons of today
against the company's limit. The service totals: Neurons, D1 and KV of the day,
R2 bytes and uploads (the two routes of SYN-168 move here). Emails waiting and
failed, per company and for none, as counts with the provider's reason.
Resumes that failed, as counts. A company's members (C10). The operator audit
log.

**What it changes.** A new company and its first admin. A company's plan,
domains and two limits (`neuron_daily_limit`, `uploads_daily_limit`; empty is
the default from the env). Suspend and bring back. An admin for a company: a
member made admin, or a new address inside its domains (C7). End every session of one user. Remove another operator
(never oneself, never the last one).

**What it never answers.** A job's content, a candidate, a resume, an
interview, feedback, a recipient address or the text of an email. A test reads
every operator answer for these.

**Limits for one company.** The Neuron check and the upload check read the
company's own limit when it is set, else the env value; the company limit is
still capped by the service limit.

**Console.** Pages under `/platform` in the frontend app: sign-in and
enrolment, companies, one company, usage, email and queue health, operators (the list, remove, own password),
audit log. No link from the company app. It follows `UI_CONVENTIONS.md`.

### 8. Audit

- `audit_log` is rebuilt once: no CHECK on `action` (the code keeps the list),
  and what a row is about (`target_type`, `target_id`) beside the candidate
  columns. New rows: invitation sent, accepted, withdrawn; role changed; member
  removed, brought back; job created, changed, deleted, members set; interview
  cancelled, moved; password changed. Each goes in the batch of its change.
  An admin reads the log page by page. Resume views are not logged in this
  work (each view would be a write; decide later).
- `platform_audit_log`: operator, action, company, target, a short JSON of
  what changed, time. Every operator change writes one row in the same batch.

### 9. Data changes

| Table | Change |
|---|---|
| `users` | `role` may be `hiring_manager`; `status` (`active`, `removed`), `removed_at` |
| `companies` | `status` (`pending`, `active`, `suspended`), `email_domains`, `neuron_daily_limit`, `uploads_daily_limit` |
| `invitations` | any company role; `invited_by_operator` |
| `job_members` | new |
| `platform_admins`, `platform_audit_log` | new |
| `audit_log` | rebuilt (section 8) |

What exists at the migration: every company is `active` with no domain; the
oldest recruiter of each company becomes `admin` (C6); every user is `active`.

## Build order

One plan and its pull requests for each step. A step is live before the next
starts.

1. **Admin, team and account security.** The permission map and
   `/api/auth/me`; the migration of C6; invite with a role; change a role;
   remove and bring back, with the interviews of C13 and the assignment of
   another interviewer; the last-admin rule; password change and sign out
   everywhere; the audit rebuild and the team rows. (SYN-166, SYN-165 (a),
   SYN-129, SYN-172.) The domain rule is not on yet: no company has a domain.
2. **Interviewer limits and the feedback list.** (SYN-167, SYN-169.)
3. **Operator level, first part.** Operators, the factor, the console's
   sign-in, companies, a new company with its first admin, email domains and
   the rule of D4, an admin for a company (C7). Then sign-up closes.
   (SYN-170 part, SYN-173.)
4. **Hiring manager.** (SYN-171.)
5. **Operator level, second part.** Usage, limits for one company, suspend,
   end sessions, email and queue health; the two usage routes move.
   (SYN-170 rest, SYN-168.)

## Testing

`TESTING.md` holds. For this work in particular:

- The permission map and `authorize.ts` are Tier A: every permission against
  every role, and an unknown role, with a per-file threshold.
- `role-scoping.test.ts`: `ACCESS` names the permission of each route. A valid
  request to every route is sent as each role that must be refused, and
  asserts the status and an unchanged snapshot. Every operator route is sent a
  company token and every company route an operator token: 401 both ways.
- Tenant cases for each new route: another company's id is 404.
- Hostile cases: a role or a company in an invitation request; look-alike
  domains (`acme.com.evil.com`, `evilacme.com`, `a@acme.com@evil.com`, upper
  case); a used, replaced or expired link; a second accept; a used TOTP step;
  a token of the other level; the last admin removing themself; an operator's
  admin invitation to an address outside the company's domains, and an
  operator making a member of another company or a removed member an admin.
- Each migration is tested on rows shaped like production's: a company with
  one recruiter, one with interviewers only is not possible today and is
  refused by the test if it appears.
- A Playwright pass in the running app for each step, per `TESTING_RULES.md`.

## Risks

- **A scope missed in a list.** The hiring manager touches every list query; a
  missed one shows another job's candidates. The role test must send a hiring
  manager to every list and compare with the jobs they are a member of.
- **The wrong person becomes admin** at the migration. An operator makes the
  right member an admin (C7) and that admin changes the other's role.
- **Sign-up closed before onboarding works** leaves no way in for a new
  customer. They ship together, and the operator flow is used in production
  once before the sign-up routes are removed.
- **One operator who loses the authenticator.** The script that made the first
  operator resets the factor; say so in `backend/CLAUDE.md`.
- **15 minutes** in which a removed member's token still works (C9).
- **The console shares the app's origin** (C12). The token is in memory only
  and the CSP stays as it is.

## Left to the builder

File and function names; how the migrations are split; the TOTP code (Web
Crypto, no new dependency expected) and the encryption of the secret; the
wording of the new emails; the fixed list of public mail services; the layout
of the console and of the team page inside `UI_CONVENTIONS.md`; paging of the
new lists; which screens a hiring manager's navigation shows.

## Open for the owner

- C7 was put to the owner as open, with two other answers: (a) a second
  operator must approve it; (b) no such action at all. The owner approved the
  document as written. It is built in step 3, so it can still be changed
  before that plan is written.
- The address the landing page gives to ask for an account (step 3).

## Out of scope

Single sign-on and SCIM; roles a customer edits; a second factor for company
users; one person in several companies; support access (D2: none); billing and
what a plan includes; a form to ask for an account; job scope for recruiters;
analytics for a hiring manager; logging of resume views; a console on its own
origin; Cloudflare Access.
