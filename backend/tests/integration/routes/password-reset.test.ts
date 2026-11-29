import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import { renderTemplate } from '../../../src/services/email/templates'
import { processEmailQueue } from '../../../src/services/email/queue'
import { hashToken } from '../../../src/middleware/auth'
import type { Env } from '../../../src/types/bindings'
import type { EmailType, TemplateData } from '../../../src/types/email'
import { testId } from '../../setup/factories'

/**
 * SYN-045. "Forgot?" on the login page showed "Password reset coming soon" and
 * the API had no reset route: a user who forgot their password was locked out
 * for good.
 *
 * A user now asks for a link by email. The link works once, for an hour, and
 * only its hash is stored. Using it sets a new password and signs every
 * existing session out.
 */
let fetchSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  // A test must never send real email, whatever drains the queue.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})
afterEach(() => fetchSpy.mockRestore())

type Json = { success: boolean; data: any; error?: string; details?: { fieldErrors: Record<string, string[]> } }
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json()) as Json, cookies: res.headers.get('Set-Cookie') ?? '' }
}

const OLD = 'old password 123'
const NEW = 'new password 456'

/** A real account, made the way a user makes one — so it has a real password hash and a session. */
async function signUp(name = 'Robin Reset', email = `${testId('reset')}@example.com`.toLowerCase()) {
  const res = await call('POST', '/api/auth/signup', { email, password: OLD, name, company_name: 'Reset Co' })
  expect(res.status).toBe(201)
  const refresh = /synthire_refresh=([^;]+)/.exec(res.cookies)![1]
  return { email, userId: res.body.data.user.id as string, refresh }
}

const forgot = (email: unknown) => call('POST', '/api/auth/forgot-password', { email })
const check = (token: unknown) => call('POST', '/api/auth/reset-password/check', { token })
const reset = (token: unknown, password: unknown = NEW) => call('POST', '/api/auth/reset-password', { token, password })
const login = (email: string, password: string) => call('POST', '/api/auth/login', { email, password })
const refreshWith = (cookie: string) => call('POST', '/api/auth/refresh', undefined, { Cookie: `synthire_refresh=${cookie}` })

const resetRows = async (userId: string) =>
  (await env.DB.prepare('SELECT token_hash, expires_at, used_at FROM password_resets WHERE user_id = ?').bind(userId).all<{ token_hash: string; expires_at: string; used_at: string | null }>()).results

/** The reset emails queued for an address, oldest first, with the token taken from the link. */
async function mailsFor(email: string) {
  const rows = (await env.DB.prepare("SELECT email_type, status, template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'password_reset' ORDER BY rowid")
    .bind(email).all<{ email_type: EmailType; status: string; template_data: string }>()).results
  return rows.map((r) => {
    const data = JSON.parse(r.template_data) as { resetUrl: string; name: string }
    // The test origin is http://localhost, which email links refuse (https only), so render as production would.
    const asSent = { ...data, resetUrl: data.resetUrl.replace('http://localhost:3000', 'https://app.example.com') }
    return { status: r.status, data, asSent, token: data.resetUrl.split('/reset-password/')[1], rendered: renderTemplate(r.email_type, asSent as unknown as TemplateData) }
  })
}
/** Asks for a link and returns its token. */
async function linkFor(email: string) {
  expect((await forgot(email)).status).toBe(200)
  return (await mailsFor(email)).at(-1)!.token
}

// Error contract: by design there is none to observe — every well-formed request is answered 200.
describe('POST /api/auth/forgot-password — ask for a reset link (SYN-045)', () => {
  it('happy path: stores the hash of a one-hour token and queues one email with the link', async () => {
    const u = await signUp()
    const before = Date.now()
    const res = await forgot(u.email)
    expect(res.status).toBe(200)

    const mails = await mailsFor(u.email)
    expect(mails).toHaveLength(1)
    expect(mails[0].data.resetUrl).toMatch(/^http:\/\/localhost:3000\/reset-password\/[A-Za-z0-9_-]{40,}$/)
    expect(mails[0].rendered.html).toContain(`href="${mails[0].asSent.resetUrl}"`)
    expect(mails[0].rendered.subject).toMatch(/password/i)

    const rows = await resetRows(u.userId)
    expect(rows).toHaveLength(1)
    // Only the hash is stored: the token is in the emailed link alone.
    expect(rows[0].token_hash).toBe(await hashToken(mails[0].token))
    expect(JSON.stringify(rows)).not.toContain(mails[0].token)
    expect(rows[0].used_at).toBeNull()
    const life = Date.parse(rows[0].expires_at) - before
    expect(life).toBeGreaterThan(59 * 60 * 1000)
    expect(life).toBeLessThanOrEqual(61 * 60 * 1000)
  })

  it('positive variants: the address is matched whatever its case or the spaces around it', async () => {
    const u = await signUp()
    expect((await forgot(`  ${u.email.toUpperCase()} `)).status).toBe(200)
    expect(await resetRows(u.userId)).toHaveLength(1)
    expect(await mailsFor(u.email)).toHaveLength(1)
  })

  it('asking again replaces the link: the first one stops working and its unsent email is dropped', async () => {
    const u = await signUp()
    const first = await linkFor(u.email)
    const second = await linkFor(u.email)
    expect(second).not.toBe(first)

    expect(await resetRows(u.userId)).toHaveLength(1)
    const mails = await mailsFor(u.email)
    expect(mails.map((m) => m.token)).toEqual([second])
    expect((await check(first)).status).toBe(404)
    expect((await check(second)).status).toBe(200)
  })

  it('boundary: a fourth request within the hour is answered the same but sends nothing new', async () => {
    const u = await signUp()
    await forgot(u.email); await forgot(u.email)
    const third = await linkFor(u.email)

    const fourth = await forgot(u.email)
    expect(fourth.status).toBe(200)
    // Still the third link, and still one email: the form is not an email cannon.
    expect((await mailsFor(u.email)).map((m) => m.token)).toEqual([third])
    expect((await check(third)).status).toBe(200)
  })

  it('empty: an address with no account gets the same answer, and nothing is stored or queued', async () => {
    const u = await signUp()
    const known = await forgot(u.email)
    const stranger = `${testId('nobody')}@example.com`.toLowerCase()
    const unknown = await forgot(stranger)

    // Same status, same answer: the form must not say which addresses have accounts.
    // (`timestamp` and `request_id` differ on every response.)
    expect(unknown.status).toBe(known.status)
    expect(unknown.body.data).toEqual(known.body.data)
    expect(unknown.body.error).toEqual(known.body.error)
    expect(Object.keys(unknown.body).sort()).toEqual(Object.keys(known.body).sort())
    // Neither answer sets a cookie: a session would also tell them apart.
    expect(unknown.cookies).toBe('')
    expect(known.cookies).toBe('')
    expect(await mailsFor(stranger)).toEqual([])
  })

  it('stores nothing for an address with no account', async () => {
    const count = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM password_resets').first<{ n: number }>())!.n
    const before = await count()
    expect((await forgot(`${testId('nobody')}@example.com`)).status).toBe(200)
    expect(await count()).toBe(before)
  })

  it('counts the hourly limit for an address before it has an account, too', async () => {
    // Otherwise the limit would only exist for registered addresses — and tell them apart.
    const email = `${testId('later')}@example.com`.toLowerCase()
    await forgot(email); await forgot(email); await forgot(email)
    const u = await signUp('Late Joiner', email)
    expect((await forgot(email)).status).toBe(200)
    expect(await resetRows(u.userId)).toEqual([])
    expect(await mailsFor(email)).toEqual([])
  })

  it('concurrency: two requests at the same moment leave one link and one email, and that link works', async () => {
    const u = await signUp()
    await Promise.all([forgot(u.email), forgot(u.email)])
    expect(await resetRows(u.userId)).toHaveLength(1)
    const mails = await mailsFor(u.email)
    expect(mails).toHaveLength(1)
    expect((await check(mails[0].token)).status).toBe(200)
  })

  it('invalid input: something that is not an email address is refused with 422 and the field named', async () => {
    for (const bad of ['not-an-email', '', 42, null, `${'a'.repeat(250)}@example.com`, "x'; DROP TABLE users; --"]) {
      const res = await forgot(bad)
      expect(res.status, JSON.stringify(bad)).toBe(422)
      expect(res.body.details?.fieldErrors.email, JSON.stringify(bad)).toBeDefined()
    }
  })
})

// Positive variants, boundaries and empty: N/A — the route takes one value and answers one thing;
// every state a link can be in (fresh, unknown, expired, used, replaced) has its case here or above.
describe('POST /api/auth/reset-password/check — is this link still good? (SYN-045)', () => {
  it('happy path: a fresh link names the account it is for', async () => {
    const u = await signUp()
    const res = await check(await linkFor(u.email))
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ email: u.email })
  })

  it('error contract: an unknown token is 404, an expired or a used one is 410', async () => {
    expect((await check('nobody-issued-this-token')).status).toBe(404)

    const u = await signUp()
    const token = await linkFor(u.email)
    await env.DB.prepare('UPDATE password_resets SET expires_at = ? WHERE user_id = ?').bind(new Date(Date.now() - 1000).toISOString(), u.userId).run()
    const expired = await check(token)
    expect(expired.status).toBe(410)
    expect(expired.body.error).toMatch(/expired/i)

    const v = await signUp()
    const used = await linkFor(v.email)
    expect((await reset(used)).status).toBe(200)
    expect((await check(used)).status).toBe(410)
  })

  it('invalid input: no token, an empty one or an oversized one is 422', async () => {
    for (const bad of [undefined, '', 'x'.repeat(201), 7]) expect((await check(bad)).status, String(bad)).toBe(422)
  })
})

// Empty: N/A — a reset has no "nothing" case; a missing token or password is the invalid-input case.
describe('POST /api/auth/reset-password — set a new password with the link (SYN-045)', () => {
  it('happy path: the new password signs in, the old one does not, and the link is spent', async () => {
    const u = await signUp()
    const token = await linkFor(u.email)

    const res = await reset(token)
    expect(res.status).toBe(200)
    // No session is created here: the user signs in with the new password.
    expect(res.cookies).toBe('')
    expect(res.body.data.token).toBeUndefined()

    expect((await login(u.email, NEW)).status).toBe(200)
    expect((await login(u.email, OLD)).status).toBe(401)

    const again = await reset(token, 'a third password 789')
    expect(again.status).toBe(410)
    expect((await login(u.email, NEW)).status).toBe(200)
  })

  it('signs every existing session out: no refresh token from before the reset works, on any device', async () => {
    const u = await signUp()
    // A second device, signed in with the password.
    const second = /synthire_refresh=([^;]+)/.exec((await login(u.email, OLD)).cookies)![1]
    expect(second).not.toBe(u.refresh)

    expect((await reset(await linkFor(u.email))).status).toBe(200)
    expect((await refreshWith(u.refresh)).status).toBe(401)
    expect((await refreshWith(second)).status).toBe(401)
  })

  it('positive variants: nobody else is touched — another user keeps their password and their session', async () => {
    const u = await signUp()
    const other = await signUp('Other User')
    expect((await reset(await linkFor(u.email))).status).toBe(200)

    expect((await login(other.email, OLD)).status).toBe(200)
    expect((await refreshWith(other.refresh)).status).toBe(200)
  })

  it('boundaries: 8 characters is enough; 7 is refused and changes nothing', async () => {
    const u = await signUp()
    const token = await linkFor(u.email)

    const short = await reset(token, '1234567')
    expect(short.status).toBe(422)
    expect(short.body.details?.fieldErrors.password).toBeDefined()
    // No partial write: the old password still works and the link is still good.
    expect((await login(u.email, OLD)).status).toBe(200)
    expect((await check(token)).status).toBe(200)

    expect((await reset(token, '12345678')).status).toBe(200)
    expect((await login(u.email, '12345678')).status).toBe(200)
  })

  it('invalid input: a missing token or password is 422', async () => {
    expect((await call('POST', '/api/auth/reset-password', { password: NEW })).status).toBe(422)
    expect((await call('POST', '/api/auth/reset-password', { token: 'x' })).status).toBe(422)
    expect((await reset('x', 'p'.repeat(201))).status).toBe(422)
  })

  it('error contract: an unknown token is 404; an expired one is 410 and the password stays', async () => {
    expect((await reset('nobody-issued-this-token')).status).toBe(404)

    const u = await signUp()
    const token = await linkFor(u.email)
    await env.DB.prepare('UPDATE password_resets SET expires_at = ? WHERE user_id = ?').bind(new Date(Date.now() - 1000).toISOString(), u.userId).run()
    expect((await reset(token)).status).toBe(410)
    expect((await login(u.email, OLD)).status).toBe(200)
    expect((await refreshWith(u.refresh)).status).toBe(200)
  })

  it('hostile: a link replaced by a newer one cannot be used', async () => {
    const u = await signUp()
    const stale = await linkFor(u.email)
    await linkFor(u.email)
    expect((await reset(stale)).status).toBe(404)
    expect((await login(u.email, OLD)).status).toBe(200)
  })

  it('concurrency: two uses of one link at the same moment — exactly one wins', async () => {
    const u = await signUp()
    const token = await linkFor(u.email)

    const [a, b] = await Promise.all([reset(token, 'winner password A'), reset(token, 'winner password B')])
    expect([a.status, b.status].sort()).toEqual([200, 410])

    const winner = a.status === 200 ? 'winner password A' : 'winner password B'
    const loser = a.status === 200 ? 'winner password B' : 'winner password A'
    expect((await login(u.email, winner)).status).toBe(200)
    expect((await login(u.email, loser)).status).toBe(401)
  })
})

describe('the reset link in the email queue (SYN-045)', () => {
  const rowFor = async (email: string) =>
    (await env.DB.prepare("SELECT status, retry_count, template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'password_reset' ORDER BY rowid DESC LIMIT 1").bind(email).first<{ status: string; retry_count: number; template_data: string }>())!
  /** The queue sends 10 a run and other tests leave rows behind: run it until this address has had its turn. */
  async function runQueueFor(email: string) {
    for (let i = 0; i < 40; i++) {
      const row = await rowFor(email)
      if (row.status !== 'pending' || row.retry_count > 0) return row
      await processEmailQueue(env as unknown as Env)
    }
    return rowFor(email)
  }

  it('is removed once the email is closed — the link is a credential and must not sit in the database', async () => {
    const u = await signUp()
    const token = await linkFor(u.email)
    expect((await rowFor(u.email)).template_data).toContain(token)

    const after = await runQueueFor(u.email)
    // example.com is a reserved test domain: the row is closed without a send.
    expect(['sent', 'skipped']).toContain(after.status)
    expect(after.template_data).not.toContain(token)
    expect(after.template_data).not.toContain('/reset-password/')
    // And the link still works for the person who has it.
    expect((await check(token)).status).toBe(200)
  })
})

describe('the reset email (SYN-045)', () => {
  const render = (over: Record<string, unknown> = {}) =>
    renderTemplate('password_reset', { resetUrl: 'https://app.example.com/reset-password/tok', name: 'Robin', expiresInMinutes: 60, ...over } as unknown as TemplateData)

  it('happy path: carries the link, how long it works, and what to do if it was not asked for', () => {
    const { subject, html } = render()
    expect(subject).toMatch(/reset your .*password/i)
    expect(html).toContain('href="https://app.example.com/reset-password/tok"')
    expect(html).toMatch(/60 minutes/)
    expect(html).toMatch(/did not ask/i)
  })

  it('hostile: a name with markup is escaped, and a link that is not https is not made clickable', () => {
    const { html } = render({ name: '<img src=x onerror=alert(1)>', resetUrl: 'javascript:alert(1)' })
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('href="javascript:')
  })
})
