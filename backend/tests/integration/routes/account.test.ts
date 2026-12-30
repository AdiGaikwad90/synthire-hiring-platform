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
 * SYN-091. The name and the address given at sign-up could not be changed:
 * no screen offered it and the API had no route for it.
 *
 * A signed-in user now changes their name with `PATCH /api/auth/me`. A new
 * address takes effect only when a link sent to it is opened
 * (`POST /api/auth/email-change`, then `.../confirm`): one use, 60 minutes,
 * only its hash stored. The old address is then told of the change.
 */
let fetchSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  // A test must never send real email, whatever drains the queue.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ id: 'stub' }), { status: 200 }))
})
afterEach(() => fetchSpy.mockRestore())

type Json = { success: boolean; data: any; error?: string; details?: { fieldErrors: Record<string, string[]> } }
async function call(method: string, path: string, body?: unknown, token?: string) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request(`https://test.local${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env as unknown as Env, ctx,
  )
  await waitOnExecutionContext(ctx)
  return { status: res.status, body: (await res.json()) as Json }
}

const PASSWORD = 'account password 123'
const address = (tag: string) => `${testId(tag)}@example.com`.toLowerCase()

/** A real account, made the way a user makes one — a real password hash and an access token. */
async function signUp(name = 'Avery Account', email = address('acct')) {
  const res = await call('POST', '/api/auth/signup', { email, password: PASSWORD, name, company_name: 'Account Co' })
  expect(res.status).toBe(201)
  return { email, userId: res.body.data.user.id as string, token: res.body.data.token as string }
}

const rename = (token: string | undefined, body: unknown) => call('PATCH', '/api/auth/me', body, token)
const me = (token: string) => call('GET', '/api/auth/me', undefined, token)
const askChange = (token: string | undefined, email: unknown, password: unknown = PASSWORD) => call('POST', '/api/auth/email-change', { email, password }, token)
const confirm = (token: unknown) => call('POST', '/api/auth/email-change/confirm', { token })
const login = (email: string) => call('POST', '/api/auth/login', { email, password: PASSWORD })

const userRow = (id: string) => env.DB.prepare('SELECT name, email, role, company_id FROM users WHERE id = ?').bind(id).first<{ name: string; email: string; role: string; company_id: string }>()
const changeRows = async (userId: string) =>
  (await env.DB.prepare('SELECT new_email, token_hash, expires_at, used_at FROM email_changes WHERE user_id = ?').bind(userId).all<{ new_email: string; token_hash: string; expires_at: string; used_at: string | null }>()).results

/** The emails of one type queued for an address, oldest first; for a confirmation email, the token from its link. */
async function mailsFor(email: string, type: EmailType) {
  const rows = (await env.DB.prepare('SELECT template_data FROM email_queue WHERE recipient_email = ? AND email_type = ? ORDER BY rowid')
    .bind(email, type).all<{ template_data: string }>()).results
  return rows.map((r) => {
    const data = JSON.parse(r.template_data) as Record<string, string>
    return { data, token: data.confirmUrl?.split('/confirm-email/')[1] }
  })
}
/** Asks for a change to `to` and returns the token of the emailed link. */
async function linkFor(u: { token: string }, to: string) {
  expect((await askChange(u.token, to)).status).toBe(200)
  return (await mailsFor(to, 'email_change')).at(-1)!.token!
}

describe('PATCH /api/auth/me — change one\'s own name (SYN-091)', () => {
  it('happy path: the name is stored, returned, and read back by GET /me', async () => {
    const u = await signUp()
    const res = await rename(u.token, { name: 'Avery Renamed' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ id: u.userId, name: 'Avery Renamed', email: u.email })
    expect((await me(u.token)).body.data.name).toBe('Avery Renamed')
  })

  it('positive variant: spaces around the name are trimmed', async () => {
    const u = await signUp()
    expect((await rename(u.token, { name: '  Avery Trimmed  ' })).body.data.name).toBe('Avery Trimmed')
    expect((await userRow(u.userId))!.name).toBe('Avery Trimmed')
  })

  it('boundaries: 100 characters is accepted, 101 is refused', async () => {
    const u = await signUp()
    expect((await rename(u.token, { name: 'a'.repeat(100) })).status).toBe(200)
    const res = await rename(u.token, { name: 'b'.repeat(101) })
    expect(res.status).toBe(422)
    expect(res.body.details?.fieldErrors.name).toBeDefined()
    expect((await userRow(u.userId))!.name).toBe('a'.repeat(100))
  })

  it('invalid: an empty, blank, missing or non-text name is refused with 422 and nothing changes', async () => {
    const u = await signUp('Kept Name')
    for (const body of [{ name: '' }, { name: '    ' }, {}, { name: 42 }, { name: null }]) {
      const res = await rename(u.token, body)
      expect(res.status, JSON.stringify(body)).toBe(422)
    }
    expect((await userRow(u.userId))!.name).toBe('Kept Name')
  })

  it('hostile: an email, role or company in the body is ignored — only the name changes', async () => {
    const u = await signUp()
    const before = (await userRow(u.userId))!
    const res = await rename(u.token, { name: 'Only Name', email: 'evil@example.com', role: 'admin', company_id: 'other' })
    expect(res.status).toBe(200)
    expect(await userRow(u.userId)).toEqual({ ...before, name: 'Only Name' })
  })

  it('race: a role changed after the middleware read is in the answer, with its permissions and the new name', async () => {
    const u = await signUp()
    const raced = new Proxy(env.DB, {
      get(target, prop) {
        if (prop !== 'prepare') { const v = Reflect.get(target, prop); return typeof v === 'function' ? v.bind(target) : v }
        return (sql: string) => {
          const stmt = target.prepare(sql)
          if (!sql.startsWith('UPDATE users SET name')) return stmt
          return {
            bind: (...args: unknown[]) => {
              const bound = stmt.bind(...args)
              const change = () => target.prepare("UPDATE users SET role = 'recruiter' WHERE id = ?").bind(u.userId).run()
              return {
                run: async () => { await change(); return bound.run() },
                first: async <T>() => { await change(); return bound.first<T>() },
              }
            },
          }
        }
      },
    })
    const ctx = createExecutionContext()
    const res = await worker.fetch(
      new Request('https://test.local/api/auth/me', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Raced Name' }),
      }),
      { ...env, DB: raced } as unknown as Env, ctx,
    )
    await waitOnExecutionContext(ctx)
    const body = (await res.json()) as Json
    expect(res.status).toBe(200)
    expect(body.data.name).toBe('Raced Name')
    expect(body.data.role).toBe('recruiter')
    const fresh = (await me(u.token)).body.data
    expect(body.data.permissions).toEqual(fresh.permissions)
  })

  it('error contract: no token, or a forged one, is 401', async () => {
    expect((await rename(undefined, { name: 'Nobody' })).status).toBe(401)
    expect((await rename('not.a.jwt', { name: 'Nobody' })).status).toBe(401)
  })
})

describe('POST /api/auth/email-change — ask to change one\'s address (SYN-091)', () => {
  it('happy path: stores the hash of a one-hour token and emails the link to the NEW address; the address is unchanged', async () => {
    const u = await signUp()
    const to = address('new')
    const before = Date.now()
    const res = await askChange(u.token, to)
    expect(res.status).toBe(200)

    const mails = await mailsFor(to, 'email_change')
    expect(mails).toHaveLength(1)
    expect(mails[0].data.confirmUrl).toMatch(/^http:\/\/localhost:3000\/confirm-email\/[A-Za-z0-9_-]{40,}$/)
    expect(await mailsFor(u.email, 'email_change')).toHaveLength(0)

    const rows = await changeRows(u.userId)
    expect(rows).toHaveLength(1)
    expect(rows[0].new_email).toBe(to)
    // Only the hash is stored: the token is in the emailed link alone.
    expect(rows[0].token_hash).toBe(await hashToken(mails[0].token!))
    expect(JSON.stringify(rows)).not.toContain(mails[0].token)
    const life = Date.parse(rows[0].expires_at) - before
    expect(life).toBeGreaterThan(59 * 60 * 1000)
    expect(life).toBeLessThanOrEqual(61 * 60 * 1000)
    expect((await userRow(u.userId))!.email).toBe(u.email)
  })

  it('positive variant: the new address is stored in lower case, without spaces', async () => {
    const u = await signUp()
    const to = address('case')
    expect((await askChange(u.token, `  ${to.toUpperCase()} `)).status).toBe(200)
    expect((await changeRows(u.userId))[0].new_email).toBe(to)
  })

  it('asking again replaces the link: the first stops working and its unsent email is dropped', async () => {
    const u = await signUp()
    const first = await linkFor(u, address('first'))
    const secondTo = address('second')
    const second = await linkFor(u, secondTo)
    expect(await changeRows(u.userId)).toHaveLength(1)
    expect((await confirm(first)).status).toBe(404)
    expect((await confirm(second)).status).toBe(200)
    expect((await userRow(u.userId))!.email).toBe(secondTo)
  })

  it('boundary: a sixth request within the hour is refused with 429 and sends nothing', async () => {
    const u = await signUp()
    for (let i = 0; i < 5; i++) expect((await askChange(u.token, address(`burst${i}`))).status).toBe(200)
    const sixth = address('burst5')
    const res = await askChange(u.token, sixth)
    expect(res.status).toBe(429)
    expect(await mailsFor(sixth, 'email_change')).toHaveLength(0)
  })

  it('hostile: password guesses count against the limit — after 5 wrong tries the right one gets 429', async () => {
    const u = await signUp()
    for (let i = 0; i < 5; i++) expect((await askChange(u.token, address(`guess${i}`), `wrong ${i}`)).status).toBe(403)
    const to = address('guessed')
    expect((await askChange(u.token, to)).status).toBe(429)
    expect(await mailsFor(to, 'email_change')).toHaveLength(0)
  })

  it('a password reset cancels a pending address change: its link stops working', async () => {
    const u = await signUp()
    const link = await linkFor(u, address('beforereset'))
    expect((await call('POST', '/api/auth/forgot-password', { email: u.email })).status).toBe(200)
    const reset = (await mailsFor(u.email, 'password_reset')).at(-1)!.data.resetUrl.split('/reset-password/')[1]
    expect((await call('POST', '/api/auth/reset-password', { token: reset, password: 'a brand new password 456' })).status).toBe(200)
    expect((await confirm(link)).status).toBe(404)
    expect((await userRow(u.userId))!.email).toBe(u.email)
  })

  it('invalid: a wrong password is refused with 403, and nothing is stored or sent', async () => {
    const u = await signUp()
    const to = address('wrongpw')
    const res = await askChange(u.token, to, 'not the password')
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/password/i)
    expect(await changeRows(u.userId)).toHaveLength(0)
    expect(await mailsFor(to, 'email_change')).toHaveLength(0)
  })

  it('invalid: a malformed address or a missing password is 422', async () => {
    const u = await signUp()
    for (const [email, password] of [['not-an-address', PASSWORD], ['', PASSWORD], [address('nopw'), undefined]]) {
      const res = await call('POST', '/api/auth/email-change', { email, password }, u.token)
      expect(res.status, String(email)).toBe(422)
    }
    expect(await changeRows(u.userId)).toHaveLength(0)
  })

  it('invalid: the address one already has is refused with 422', async () => {
    const u = await signUp()
    const res = await askChange(u.token, u.email.toUpperCase())
    expect(res.status).toBe(422)
    expect(await changeRows(u.userId)).toHaveLength(0)
  })

  it('error contract: an address that belongs to another account is 409, and nothing is sent to it', async () => {
    const u = await signUp()
    const other = await signUp('Other Person')
    const res = await askChange(u.token, other.email)
    expect(res.status).toBe(409)
    expect(await mailsFor(other.email, 'email_change')).toHaveLength(0)
  })

  it('error contract: no token is 401', async () => {
    expect((await askChange(undefined, address('anon'))).status).toBe(401)
  })
})

describe('POST /api/auth/email-change/confirm — the link from the new address (SYN-091)', () => {
  it('happy path: the address changes, the link is used up, and the OLD address is told', async () => {
    const u = await signUp('Avery Old')
    const to = address('confirmed')
    const token = await linkFor(u, to)

    const res = await confirm(token)
    expect(res.status).toBe(200)
    expect(res.body.data.email).toBe(to)
    expect((await userRow(u.userId))!.email).toBe(to)
    expect((await changeRows(u.userId))[0].used_at).not.toBeNull()

    const notices = await mailsFor(u.email, 'email_changed')
    expect(notices).toHaveLength(1)
    expect(notices[0].data).toMatchObject({ name: 'Avery Old', newEmail: to })

    // Sign-in follows the address.
    expect((await login(to)).status).toBe(200)
    expect((await login(u.email)).status).toBe(401)
  })

  it('a link works once: the second use is 410', async () => {
    const u = await signUp()
    const token = await linkFor(u, address('once'))
    expect((await confirm(token)).status).toBe(200)
    expect((await confirm(token)).status).toBe(410)
  })

  it('boundary: an expired link is 410 and the address stays', async () => {
    const u = await signUp()
    const token = await linkFor(u, address('expired'))
    await env.DB.prepare('UPDATE email_changes SET expires_at = ? WHERE user_id = ?').bind(new Date(Date.now() - 1000).toISOString(), u.userId).run()
    expect((await confirm(token)).status).toBe(410)
    expect((await userRow(u.userId))!.email).toBe(u.email)
  })

  it('invalid: an unknown token is 404; a missing or non-text token is 422', async () => {
    expect((await confirm('x'.repeat(43))).status).toBe(404)
    for (const token of [undefined, '', 42]) expect((await confirm(token)).status, String(token)).toBe(422)
  })

  it('error contract: an address taken by someone else since the request is 409; nothing changes and the link still works later', async () => {
    const u = await signUp()
    const to = address('raced')
    const token = await linkFor(u, to)
    const thief = await signUp('Got There First', to)

    const res = await confirm(token)
    expect(res.status).toBe(409)
    expect((await userRow(u.userId))!.email).toBe(u.email)
    expect((await changeRows(u.userId))[0].used_at).toBeNull()
    expect(await mailsFor(u.email, 'email_changed')).toHaveLength(0)
    expect((await userRow(thief.userId))!.email).toBe(to)
  })

  it('concurrency: two uses of one link at the same moment — exactly one wins, one notice is sent', async () => {
    const u = await signUp()
    const to = address('both')
    const token = await linkFor(u, to)
    const [a, b] = await Promise.all([confirm(token), confirm(token)])
    expect([a.status, b.status].sort()).toEqual([200, 410])
    expect(await mailsFor(u.email, 'email_changed')).toHaveLength(1)
  })
})

describe('the confirmation link in the email queue (SYN-091)', () => {
  const rowFor = async (email: string) =>
    (await env.DB.prepare("SELECT status, retry_count, template_data FROM email_queue WHERE recipient_email = ? AND email_type = 'email_change' ORDER BY rowid DESC LIMIT 1").bind(email).first<{ status: string; retry_count: number; template_data: string }>())!

  it('is removed once the email is closed — the link is a credential and must not sit in the database', async () => {
    const u = await signUp()
    const to = address('queued')
    const token = await linkFor(u, to)
    expect((await rowFor(to)).template_data).toContain(token)

    // The queue sends 10 a run and other tests leave rows behind: run it until this address has had its turn.
    for (let i = 0; i < 40; i++) {
      const row = await rowFor(to)
      if (row.status !== 'pending' || row.retry_count > 0) break
      await processEmailQueue(env as unknown as Env)
    }
    const after = await rowFor(to)
    expect(['sent', 'skipped']).toContain(after.status)
    expect(after.template_data).not.toContain(token)
    expect(after.template_data).not.toContain('/confirm-email/')
    expect((await confirm(token)).status).toBe(200)
  })
})

describe('the two emails (SYN-091)', () => {
  const render = (type: EmailType, data: Record<string, unknown>) => renderTemplate(type, data as unknown as TemplateData)

  it('happy path: the confirmation carries the link and how long it works; the notice names the new address', () => {
    const link = render('email_change', { confirmUrl: 'https://app.example.com/confirm-email/tok', name: 'Robin', newEmail: 'robin@new.example.com', expiresInMinutes: 60 })
    expect(link.subject).toMatch(/confirm/i)
    expect(link.html).toContain('href="https://app.example.com/confirm-email/tok"')
    expect(link.html).toMatch(/60 minutes/)
    expect(link.html).toMatch(/did not ask/i)

    const notice = render('email_changed', { name: 'Robin', newEmail: 'robin@new.example.com' })
    expect(notice.subject).toMatch(/address/i)
    expect(notice.html).toContain('robin@new.example.com')
  })

  it('hostile: markup in a name or an address is escaped, and a link that is not https is not made clickable', () => {
    const link = render('email_change', { confirmUrl: 'javascript:alert(1)', name: '<img src=x onerror=alert(1)>', newEmail: '<b>x</b>@e.com', expiresInMinutes: 60 })
    expect(link.html).not.toContain('<img src=x')
    expect(link.html).not.toContain('href="javascript:')
    const notice = render('email_changed', { name: '<script>x</script>', newEmail: '<b>x</b>@e.com' })
    expect(notice.html).not.toContain('<script>')
    expect(notice.html).not.toContain('<b>x</b>')
  })
})
