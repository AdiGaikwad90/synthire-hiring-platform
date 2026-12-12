import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { createJob } from '../../../src/db/queries/jobs'
import { renderTemplate } from '../../../src/services/email/templates'
import type { Env } from '../../../src/types/bindings'
import type { EmailType, TemplateData } from '../../../src/types/email'
import { seedCompanyAndRecruiter, makeJobData, signTestToken, authHeader, insertCandidate, seedUser, testId } from '../../setup/factories'

/**
 * SYN-002 / SYN-027 — scheduling stores the zone the recruiter picked, emails
 * render in it, and the API refuses a time that has already passed.
 *
 * Before: the client sent the browser-local wall time as the instant and the
 * picked zone was dropped, so "2 PM Pacific" from an IST browser was saved as
 * 2 PM IST and every email showed UTC.
 */

let token: string
let companyId: string
let jobId: string
let candidateId: string
let candidateEmail: string
let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  const s = await seedCompanyAndRecruiter(env.DB)
  companyId = s.companyId
  jobId = (await createJob(env.DB, makeJobData(s.companyId, s.recruiterId, { title: 'Data Engineer' }))).id
  candidateId = await insertCandidate(env.DB, s.companyId, jobId, 'Dana Cho')
  // Unique per test: the email queue is not reset between tests in this file.
  candidateEmail = `${candidateId}@example.com`
  await env.DB.prepare('UPDATE candidates SET email = ? WHERE id = ?').bind(candidateEmail, candidateId).run()
  token = await signTestToken(env.JWT_SECRET, { sub: s.recruiterId, company_id: s.companyId, role: 'recruiter' })
  // The route drains the email queue in waitUntil — a test must never send real email.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})

afterEach(() => fetchSpy.mockRestore())

async function schedule(body: Record<string, unknown>) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request('https://test.local/api/interviews', {
      method: 'POST',
      headers: { ...authHeader(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: candidateId, job_id: jobId, ...body }),
    }),
    env as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

const interviewCount = async () =>
  (await env.DB.prepare('SELECT COUNT(*) AS n FROM interviews WHERE company_id = ?').bind(companyId).first<{ n: number }>())!.n
const queuedFor = (email: string) =>
  env.DB.prepare('SELECT email_type, template_data FROM email_queue WHERE recipient_email = ? ORDER BY created_at').bind(email)
    .all<{ email_type: EmailType; template_data: string }>().then((r) => r.results)

// 21:00 UTC = 2:00 PM Pacific Daylight Time on this date.
const FUTURE = '2030-06-12T21:00:00.000Z'

type FieldErrors = { details: { fieldErrors: Record<string, string[] | undefined> } }

describe('POST /api/interviews — happy path', () => {
  it('stores the picked zone with the exact instant', async () => {
    const res = await schedule({ scheduled_at: FUTURE, timezone: 'America/Los_Angeles' })
    expect(res.status).toBe(201)
    const row = await env.DB.prepare('SELECT scheduled_at, timezone FROM interviews WHERE company_id = ?').bind(companyId)
      .first<{ scheduled_at: string; timezone: string | null }>()
    expect(row).toEqual({ scheduled_at: FUTURE, timezone: 'America/Los_Angeles' })
  })

  // SYN-067: without the company the emails land in nobody's log.
  it('queues the interview emails for the company', async () => {
    await schedule({ scheduled_at: FUTURE, timezone: 'America/Los_Angeles' })
    const rows = (await env.DB.prepare('SELECT email_type, company_id FROM email_queue WHERE recipient_email = ? ORDER BY email_type').bind(candidateEmail)
      .all<{ email_type: string; company_id: string | null }>()).results
    expect(rows).toEqual([
      { email_type: 'interview_reminder', company_id: companyId },
      { email_type: 'interview_scheduled', company_id: companyId },
    ])
  })

  it('renders the candidate emails in the picked zone, not UTC', async () => {
    await schedule({ scheduled_at: FUTURE, timezone: 'America/Los_Angeles' })
    const emails = await queuedFor(candidateEmail)
    expect(emails.map((e) => e.email_type).sort()).toEqual(['interview_reminder', 'interview_scheduled'])
    for (const e of emails) {
      const data = JSON.parse(e.template_data) as TemplateData & { timeZone?: string }
      expect(data.timeZone, e.email_type).toBe('America/Los_Angeles')
      const { html } = renderTemplate(e.email_type, data)
      expect(html, e.email_type).toContain('Wednesday, June 12, 2030 at 2:00 PM PDT')
      expect(html, e.email_type).not.toContain('UTC')
    }
  })
})

describe('POST /api/interviews — positive variants', () => {
  it('accepts a request without a zone (older clients) and renders it in UTC, labelled', async () => {
    const res = await schedule({ scheduled_at: FUTURE })
    expect(res.status).toBe(201)
    const [scheduled] = (await queuedFor(candidateEmail)).filter((e) => e.email_type === 'interview_scheduled')
    expect(renderTemplate('interview_scheduled', JSON.parse(scheduled.template_data)).html)
      .toContain('Wednesday, June 12, 2030 at 9:00 PM UTC')
  })
})

describe('POST /api/interviews — invalid input (nothing written)', () => {
  it('422s an unknown zone with Zod detail and creates no interview or email', async () => {
    const res = await schedule({ scheduled_at: FUTURE, timezone: 'Mars/Olympus' })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { details: { fieldErrors: Record<string, string[]> } }
    expect(body.details.fieldErrors.timezone?.[0]).toMatch(/timezone/i)
    expect(await interviewCount()).toBe(0)
    expect(await queuedFor(candidateEmail)).toEqual([])
  })

  it('422s a hostile zone string', async () => {
    const res = await schedule({ scheduled_at: FUTURE, timezone: "UTC'); DROP TABLE interviews;--" })
    expect(res.status).toBe(422)
    expect(await interviewCount()).toBe(0)
  })
})

describe('POST /api/interviews — boundaries (SYN-027: no past times)', () => {
  afterEach(() => vi.useRealTimers())

  it('422s a time that has already passed and writes nothing', async () => {
    const res = await schedule({ scheduled_at: '2020-01-01T10:00:00.000Z', timezone: 'UTC' })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { details: { fieldErrors: Record<string, string[]> } }
    expect(body.details.fieldErrors.scheduled_at?.[0]).toMatch(/future/i)
    expect(await interviewCount()).toBe(0)
  })

  it('treats "now" as past and one minute from now as future', async () => {
    // Freeze at the real current second so the access token stays valid.
    const now = Math.floor(Date.now() / 1000) * 1000
    vi.useFakeTimers({ now, toFake: ['Date'] })
    expect((await schedule({ scheduled_at: new Date(now).toISOString(), timezone: 'UTC' })).status).toBe(422)
    expect((await schedule({ scheduled_at: new Date(now + 60_000).toISOString(), timezone: 'UTC' })).status).toBe(201)
  })
})

/**
 * SYN-009 — the recruiter's edited invitation is what the candidate receives.
 *
 * Before: the schedule form let the recruiter edit the whole email, but the
 * text never left the browser — the API had no field for it and the template
 * always rendered its own wording. Now the wording travels as
 * `candidate_message` inside the queued email's template data (so a retry
 * sends the same text), while the facts — role, time, duration, link — are
 * still rendered by the server and cannot be edited into something false.
 */
const scheduledEmail = async () => {
  const [row] = (await queuedFor(candidateEmail)).filter((e) => e.email_type === 'interview_scheduled')
  const data = JSON.parse(row.template_data) as TemplateData & { candidateMessage?: string }
  return { data, ...renderTemplate('interview_scheduled', data) }
}

describe('POST /api/interviews — invitation message (SYN-009), happy path', () => {
  it('sends the recruiter\'s message, line breaks kept, above the server-rendered details', async () => {
    const res = await schedule({
      scheduled_at: FUTURE, timezone: 'America/Los_Angeles',
      candidate_message: 'Hello Dana,\n\nBring your portfolio.\nSee you soon — Priya',
    })
    expect(res.status).toBe(201)
    const { data, html } = await scheduledEmail()
    expect(data.candidateMessage).toBe('Hello Dana,\n\nBring your portfolio.\nSee you soon — Priya')
    expect(html).toContain('Hello Dana,<br><br>Bring your portfolio.<br>See you soon — Priya')
    expect(html).not.toContain('We look forward to meeting you')
    expect(html.indexOf('Bring your portfolio')).toBeLessThan(html.indexOf('Wednesday, June 12, 2030 at 2:00 PM PDT'))
  })

  it('names the job in the subject, as the schedule form shows it', async () => {
    await schedule({ scheduled_at: FUTURE })
    expect((await scheduledEmail()).subject).toBe('Interview Confirmed — Data Engineer')
  })
})

describe('POST /api/interviews — invitation message, positive variants and empty', () => {
  it('sends the standard message when none is given (older clients, emails queued before the fix)', async () => {
    await schedule({ scheduled_at: FUTURE })
    const { data, html } = await scheduledEmail()
    expect(data.candidateMessage).toBeUndefined()
    // First name, as the schedule form's own default reads.
    expect(html).toContain('Hi Dana,<br><br>We look forward to meeting you!')
  })

  it('greets with "Hi there" when the resume gave no name', async () => {
    await schedule({ scheduled_at: FUTURE })
    const { data } = await scheduledEmail()
    for (const name of ['Unknown Candidate', 'not provided', 'Processing...', '  ']) {
      expect(renderTemplate('interview_scheduled', { ...data, candidateName: name }).html, `"${name}" is not a name`)
        .toContain('Hi there,<br><br>')
    }
  })

  it('treats a blank message as none', async () => {
    const res = await schedule({ scheduled_at: FUTURE, candidate_message: ' \n\t ' })
    expect(res.status).toBe(201)
    const { data, html } = await scheduledEmail()
    expect(data.candidateMessage).toBeUndefined()
    expect(html).toContain('We look forward to meeting you!')
  })

  it('keeps the 24-hour reminder standard — the message belongs to the invitation only', async () => {
    await schedule({ scheduled_at: FUTURE, candidate_message: 'Bring your portfolio.' })
    const [reminder] = (await queuedFor(candidateEmail)).filter((e) => e.email_type === 'interview_reminder')
    expect(reminder.template_data).not.toContain('portfolio')
  })
})

describe('POST /api/interviews — invitation message, boundaries and invalid input', () => {
  it('accepts exactly 2000 characters', async () => {
    const res = await schedule({ scheduled_at: FUTURE, candidate_message: 'a'.repeat(2000) })
    expect(res.status).toBe(201)
    expect((await scheduledEmail()).data.candidateMessage).toHaveLength(2000)
  })

  it('422s 2001 characters with Zod detail and creates no interview or email', async () => {
    const res = await schedule({ scheduled_at: FUTURE, candidate_message: 'a'.repeat(2001) })
    expect(res.status).toBe(422)
    const body = (await res.json()) as { details: { fieldErrors: Record<string, string[]> } }
    expect(body.details.fieldErrors.candidate_message?.[0]).toMatch(/2000 characters/)
    expect(await interviewCount()).toBe(0)
    expect(await queuedFor(candidateEmail)).toEqual([])
  })

  it('422s a message that is not text and writes nothing', async () => {
    const res = await schedule({ scheduled_at: FUTURE, candidate_message: { html: '<b>hi</b>' } })
    expect(res.status).toBe(422)
    expect(await interviewCount()).toBe(0)
  })
})

describe('POST /api/interviews — invitation message, hostile input', () => {
  it('sends markup as text — never as HTML the candidate\'s mail client would run or follow', async () => {
    await schedule({
      scheduled_at: FUTURE,
      candidate_message: '<script>alert(1)</script><a href="https://evil.example">Click</a><img src=x onerror=alert(2)>',
    })
    const { html } = await scheduledEmail()
    for (const raw of ['<script>', '<a href="https://evil.example"', '<img src=x']) {
      expect(html, `"${raw}" must be escaped`).not.toContain(raw)
    }
    expect(html).toContain('&lt;script&gt;alert(1)&lt;&#x2F;script&gt;')
  })

  it('never puts the notes for the interviewer in the candidate\'s emails', async () => {
    await schedule({ scheduled_at: FUTURE, meeting_notes: 'Probe the gap in 2021' })
    const emails = await queuedFor(candidateEmail)
    expect(emails).toHaveLength(2)
    for (const e of emails) {
      expect(renderTemplate(e.email_type, JSON.parse(e.template_data)).html, e.email_type).not.toContain('Probe the gap')
    }
  })
})

/**
 * SYN-071. The schedule form has a "Notes for interviewer" box. The text was
 * saved on the interview and shown to nobody: not in the interviewer's email,
 * not on the interview page. "Focus on system design" was said to no one.
 */
describe('POST /api/interviews — notes for the interviewer reach the interviewer (SYN-071)', () => {
  const NOTES = 'Focus on system design.\nAsk about the 2021 gap.'

  async function interviewer() {
    const id = await seedUser(env.DB, companyId, 'interviewer')
    return { id, email: `${id}@test.local` }
  }
  const interviewerMail = async (email: string, type: EmailType) => {
    const row = (await queuedFor(email)).find((e) => e.email_type === type)!
    const data = JSON.parse(row.template_data) as TemplateData
    return { data: data as unknown as Record<string, unknown>, html: renderTemplate(type, data).html }
  }

  it('happy path: the interviewer\'s email carries the notes, with their line breaks', async () => {
    const who = await interviewer()
    expect((await schedule({ scheduled_at: FUTURE, interviewer_id: who.id, meeting_notes: NOTES })).status).toBe(201)

    const mail = await interviewerMail(who.email, 'magic_link')
    expect(mail.data.recruiterNotes).toBe(NOTES)
    expect(mail.html).toContain('Focus on system design.<br>Ask about the 2021 gap.')
    // The interviewer is found before the response now; their reminder still goes out.
    expect((await queuedFor(who.email)).map((e) => e.email_type).sort()).toEqual(['interview_reminder', 'magic_link'])
  })

  it('positive variants: someone invited to run the interview gets the notes in the invitation', async () => {
    const invitee = `${testId('panel')}@example.com`
    expect((await schedule({ scheduled_at: FUTURE, interviewer_email: invitee, meeting_notes: NOTES })).status).toBe(201)

    const mail = await interviewerMail(invitee, 'team_invite')
    expect(mail.html).toContain('Focus on system design.<br>Ask about the 2021 gap.')
  })

  it('the interviewer reads them on the interview too: GET /api/interviews/:id returns them to the one assigned', async () => {
    const who = await interviewer()
    const created = (await (await schedule({ scheduled_at: FUTURE, interviewer_id: who.id, meeting_notes: NOTES })).json()) as { data: { id: string } }
    const asInterviewer = await signTestToken(env.JWT_SECRET, { sub: who.id, company_id: companyId, role: 'interviewer' })
    const ctx = createExecutionContext()
    const res = await worker.fetch(new Request(`https://test.local/api/interviews/${created.data.id}`, { headers: authHeader(asInterviewer) }), env as unknown as Env, ctx)
    await waitOnExecutionContext(ctx)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { data: { meeting_notes: string } }).data.meeting_notes).toBe(NOTES)
  })

  it('empty: no notes, or only spaces, means no notes block in the email', async () => {
    for (const meeting_notes of [undefined, '   \n  ']) {
      const who = await interviewer()
      await schedule({ scheduled_at: FUTURE, interviewer_id: who.id, ...(meeting_notes === undefined ? {} : { meeting_notes }) })
      const mail = await interviewerMail(who.email, 'magic_link')
      expect(mail.data.recruiterNotes, JSON.stringify(meeting_notes)).toBeUndefined()
      expect(mail.html, JSON.stringify(meeting_notes)).not.toMatch(/notes from the recruiter/i)
    }
  })

  it('hostile: markup in the notes is text in the email, not HTML', async () => {
    const who = await interviewer()
    await schedule({ scheduled_at: FUTURE, interviewer_id: who.id, meeting_notes: '<script>alert(1)</script> <a href="https://evil.example">x</a>' })
    const { html } = await interviewerMail(who.email, 'magic_link')
    for (const raw of ['<script>', '<a href="https://evil.example"']) expect(html, raw).not.toContain(raw)
    expect(html).toContain('&lt;script&gt;')
  })

  it('hostile: markup in the notes is text in the invitation too', async () => {
    const invitee = `${testId('panel')}@example.com`
    await schedule({ scheduled_at: FUTURE, interviewer_email: invitee, meeting_notes: '<script>alert(1)</script> <a href="https://evil.example">x</a>' })
    const { html } = await interviewerMail(invitee, 'team_invite')
    for (const raw of ['<script>', '<a href="https://evil.example"']) expect(html, raw).not.toContain(raw)
    expect(html).toContain('&lt;script&gt;')
  })

  it('boundaries: notes of 500 characters are kept whole; 501 is a 422 and nothing is written', async () => {
    const who = await interviewer()
    expect((await schedule({ scheduled_at: FUTURE, interviewer_id: who.id, meeting_notes: 'n'.repeat(500) })).status).toBe(201)
    expect((await interviewerMail(who.email, 'magic_link')).data.recruiterNotes).toBe('n'.repeat(500))

    const before = await interviewCount()
    const res = await schedule({ scheduled_at: FUTURE, interviewer_id: who.id, meeting_notes: 'n'.repeat(501) })
    expect(res.status).toBe(422)
    expect(((await res.json()) as FieldErrors).details.fieldErrors.meeting_notes).toBeDefined()
    expect(await interviewCount()).toBe(before)
  })

  it('stores what the interviewer is shown: trimmed, and nothing for notes that are only spaces', async () => {
    const stored = async (meeting_notes: string) => {
      const created = (await (await schedule({ scheduled_at: FUTURE, meeting_notes })).json()) as { data: { id: string } }
      return (await env.DB.prepare('SELECT meeting_notes FROM interviews WHERE id = ?').bind(created.data.id).first<{ meeting_notes: string | null }>())!.meeting_notes
    }
    expect(await stored('  Focus on design.\n')).toBe('Focus on design.')
    expect(await stored('   \n  ')).toBeNull()
  })

  it('the candidate still never gets them — not in the invitation, not in the reminder', async () => {
    const who = await interviewer()
    await schedule({ scheduled_at: FUTURE, interviewer_id: who.id, meeting_notes: NOTES })
    const emails = await queuedFor(candidateEmail)
    expect(emails).toHaveLength(2)
    for (const e of emails) {
      expect(e.template_data, e.email_type).not.toContain('system design')
      expect(renderTemplate(e.email_type, JSON.parse(e.template_data)).html, e.email_type).not.toContain('system design')
    }
  })
})

/**
 * SYN-071, the other half of "the candidate never sees it". The notes go to
 * whoever is named as the interviewer, so that person must not be the candidate:
 * the candidate's address typed into "Interviewer email" sent the candidate a
 * team invitation — now with the notes in it.
 */
describe('POST /api/interviews — the interviewer cannot be the candidate (SYN-071)', () => {
  const NOTES = 'Ask about the 2021 gap.'
  const queuedForCompany = async () =>
    (await env.DB.prepare('SELECT COUNT(*) AS n FROM email_queue WHERE company_id = ?').bind(companyId).first<{ n: number }>())!.n
  const invitations = async () =>
    (await env.DB.prepare('SELECT COUNT(*) AS n FROM invitations WHERE company_id = ?').bind(companyId).first<{ n: number }>())!.n

  async function expectRefused(body: Record<string, unknown>, field: string, message: RegExp) {
    const res = await schedule({ scheduled_at: FUTURE, meeting_notes: NOTES, ...body })
    expect(res.status).toBe(422)
    expect(((await res.json()) as FieldErrors).details.fieldErrors[field]?.[0]).toMatch(message)
    // Nothing written, nobody invited, nothing queued.
    expect(await interviewCount()).toBe(0)
    expect(await invitations()).toBe(0)
    expect(await queuedForCompany()).toBe(0)
  }

  it('hostile: the candidate\'s own address as the interviewer is refused, whatever its case', async () => {
    await expectRefused({ interviewer_email: candidateEmail.toUpperCase() }, 'interviewer_email', /cannot be the candidate/)
  })

  it('hostile: also the address the candidate is written to instead (candidate_email_override)', async () => {
    const other = `${testId('alt')}@example.com`
    await expectRefused({ interviewer_email: other, candidate_email_override: other }, 'interviewer_email', /cannot be the candidate/)
  })

  it('hostile: a team member is not the interviewer of their own candidacy', async () => {
    const id = await seedUser(env.DB, companyId, 'interviewer')
    await expectRefused({ interviewer_id: id, candidate_email_override: `${id}@test.local` }, 'interviewer_id', /cannot be the candidate/)
  })

  it('hostile: an interviewer_id from another company, or one that does not exist, is refused', async () => {
    const other = await seedCompanyAndRecruiter(env.DB)
    for (const interviewer_id of [other.recruiterId, 'no-such-user']) {
      await expectRefused({ interviewer_id }, 'interviewer_id', /not on your team/)
    }
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM email_queue WHERE company_id = ?').bind(other.companyId).first<{ n: number }>())!.n).toBe(0)
  })

  it('positive variant: a different team member interviews a candidate whose address is on the team', async () => {
    const colleague = await seedUser(env.DB, companyId, 'interviewer')
    const who = await seedUser(env.DB, companyId, 'interviewer')
    const res = await schedule({ scheduled_at: FUTURE, interviewer_id: who, candidate_email_override: `${colleague}@test.local`, meeting_notes: NOTES })
    expect(res.status).toBe(201)
  })
})

/**
 * SYN-066 — the reminder is queued for 24 hours before the interview. When that
 * moment had already passed, the queue sent it at once: an interview booked for
 * later today got its confirmation and a "reminder" back to back.
 */
describe('POST /api/interviews — reminder lead time (SYN-066)', () => {
  const inHours = (h: number) => new Date(Date.now() + h * 60 * 60 * 1000).toISOString()
  const types = async () => (await queuedFor(candidateEmail)).map((e) => e.email_type).sort()

  it('queues no reminder for an interview under 24 hours away', async () => {
    expect((await schedule({ scheduled_at: inHours(3), timezone: 'UTC' })).status).toBe(201)
    expect(await types()).toEqual(['interview_scheduled'])
  })

  it('queues no reminder to the interviewer either', async () => {
    const id = await seedUser(env.DB, companyId, 'interviewer')
    expect((await schedule({ scheduled_at: inHours(3), timezone: 'UTC', interviewer_id: id })).status).toBe(201)
    expect((await queuedFor(`${id}@test.local`)).map((e) => e.email_type)).toEqual(['magic_link'])
  })

  it('still queues the reminder for an interview just over 24 hours away', async () => {
    expect((await schedule({ scheduled_at: inHours(24.5), timezone: 'UTC' })).status).toBe(201)
    expect(await types()).toEqual(['interview_reminder', 'interview_scheduled'])
  })
})

/**
 * SYN-088 — the API stored a meeting link that starts with `http://`, but every
 * email prints links through `safeHref()`, which allows https only: the
 * candidate's invitation, the reminders and the interviewer's email showed a
 * link to `#` while the app opened the same link. One rule where it is written:
 * https only, and a bare host still gets `https://`.
 */
describe('POST /api/interviews — meeting link (SYN-088)', () => {
  const storedLink = async () =>
    (await env.DB.prepare('SELECT video_link FROM interviews WHERE company_id = ?').bind(companyId).first<{ video_link: string | null }>())?.video_link

  it('happy path: an https link is stored as typed', async () => {
    expect((await schedule({ scheduled_at: FUTURE, video_link: 'https://meet.google.com/abc-defg-hij' })).status).toBe(201)
    expect(await storedLink()).toBe('https://meet.google.com/abc-defg-hij')
  })

  it('positive variant: a bare host gets https://', async () => {
    expect((await schedule({ scheduled_at: FUTURE, video_link: 'zoom.us/j/123' })).status).toBe(201)
    expect(await storedLink()).toBe('https://zoom.us/j/123')
  })

  it('empty: a blank link stores none', async () => {
    expect((await schedule({ scheduled_at: FUTURE, video_link: '' })).status).toBe(201)
    expect(await storedLink()).toBeNull()
  })

  it('invalid: an http:// link is refused with a reason, and nothing is written', async () => {
    for (const link of ['http://zoom.us/j/123', 'HTTP://zoom.us/j/123', '  http://zoom.us/j/123']) {
      const res = await schedule({ scheduled_at: FUTURE, video_link: link })
      expect(res.status, link).toBe(422)
      const body = await res.json() as FieldErrors
      expect(body.details.fieldErrors.video_link?.[0], link).toMatch(/https/)
    }
    expect(await interviewCount()).toBe(0)
    expect(await queuedFor(candidateEmail)).toEqual([])
  })

  it('hostile: a script address is refused', async () => {
    for (const link of ['javascript:alert(1)', 'data:text/html,hi']) {
      expect((await schedule({ scheduled_at: FUTURE, video_link: link })).status, link).toBe(422)
    }
    expect(await interviewCount()).toBe(0)
  })
})
