import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import worker from '../../../src/index'
import type { Env } from '../../../src/types/bindings'
import { logEmail } from '../../../src/db/queries/email'
import { testId } from '../../setup/factories'

/**
 * POST /api/email/resend-callback — Resend's delivery webhook, signed the Svix
 * way: HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${body}`.
 *
 * SYN-051: the signature was checked, but the timestamp was never compared
 * with the clock and the message id never remembered, so a captured request
 * could be sent again at any time — for example an old "bounced" event over a
 * newer "delivered". Now a timestamp more than 5 minutes away from the clock
 * is refused, and each svix-id is accepted once (D1 `webhook_events`).
 */
const SECRET_BYTES = new TextEncoder().encode('synthire-webhook-test-secret')
const SECRET = 'whsec_' + btoa(String.fromCharCode(...SECRET_BYTES))

async function sign(id: string, ts: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', SECRET_BYTES, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)))
  return 'v1,' + btoa(String.fromCharCode(...mac))
}

const nowSeconds = () => String(Math.floor(Date.now() / 1000))

async function deliver(opts: { id?: string; ts?: string; type?: string; messageId: string; badSignature?: boolean; over?: Partial<Env> }) {
  const id = opts.id ?? testId('msg')
  const ts = opts.ts ?? nowSeconds()
  const body = JSON.stringify({ type: opts.type ?? 'email.delivered', data: { email_id: opts.messageId, to: ['a@b.test'], created_at: new Date().toISOString() } })
  const signature = opts.badSignature ? 'v1,' + btoa('not the signature') : await sign(id, ts, body)
  const ctx = createExecutionContext()
  const res = await worker.fetch(
    new Request('https://test.local/api/email/resend-callback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': signature },
      body,
    }),
    { ...env, RESEND_WEBHOOK_SECRET: SECRET, ...opts.over } as unknown as Env,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  return res
}

let messageId: string
const statusOf = async () => (await env.DB.prepare('SELECT status FROM email_logs WHERE resend_message_id = ?').bind(messageId).first<{ status: string }>())!.status

beforeEach(async () => {
  messageId = testId('re')
  await logEmail(env.DB, { recipientEmail: 'a@b.test', emailType: 'interview_scheduled', subject: 's', resendMessageId: messageId, status: 'sent', errorMessage: null, provider: 'resend' })
})
afterEach(() => { vi.useRealTimers() })

describe('POST /api/email/resend-callback — happy path', () => {
  it('a signed, current event updates the log', async () => {
    const res = await deliver({ messageId })
    expect(res.status).toBe(200)
    expect(await statusOf()).toBe('delivered')
  })

  it('positive variant: a bounce is recorded as bounced', async () => {
    expect((await deliver({ messageId, type: 'email.bounced' })).status).toBe(200)
    expect(await statusOf()).toBe('bounced')
  })
})

describe('POST /api/email/resend-callback — the signature', () => {
  it('hostile: a wrong signature is refused with 401 and changes nothing', async () => {
    const res = await deliver({ messageId, badSignature: true })
    expect(res.status).toBe(401)
    expect(await statusOf()).toBe('sent')
  })
})

describe('POST /api/email/resend-callback — no secret configured', () => {
  // While Brevo is the provider no RESEND_WEBHOOK_SECRET is needed. A missing
  // secret used to throw at .startsWith, an empty one at importKey: a 500,
  // reported as an error, for anyone who called the public URL.
  it('error contract: answers 401 and changes nothing, for an empty or a missing secret', async () => {
    for (const secret of ['', undefined]) {
      const res = await deliver({ messageId, over: { RESEND_WEBHOOK_SECRET: secret } })
      expect(res.status, `secret ${JSON.stringify(secret)}`).toBe(401)
    }
    expect(await statusOf()).toBe('sent')
  })
})

describe('POST /api/email/resend-callback — the timestamp (SYN-051)', () => {
  it('boundary: 4 minutes old is accepted', async () => {
    const res = await deliver({ messageId, ts: String(Math.floor(Date.now() / 1000) - 240) })
    expect(res.status).toBe(200)
  })

  it('hostile: a correctly signed event 6 minutes old is refused and changes nothing', async () => {
    const res = await deliver({ messageId, ts: String(Math.floor(Date.now() / 1000) - 360) })
    expect(res.status).toBe(401)
    expect(((await res.json()) as { error: string }).error).toMatch(/timestamp/i)
    expect(await statusOf()).toBe('sent')
  })

  it('hostile: a timestamp 6 minutes in the future is refused', async () => {
    const res = await deliver({ messageId, ts: String(Math.floor(Date.now() / 1000) + 360) })
    expect(res.status).toBe(401)
    expect(await statusOf()).toBe('sent')
  })

  it('invalid input: a request without svix-id is refused with 400', async () => {
    expect((await deliver({ messageId, id: '' })).status).toBe(400)
    expect(await statusOf()).toBe('sent')
  })

  it('invalid input: a timestamp that is not a number is refused', async () => {
    for (const ts of ['', 'yesterday', '1.5e9', '-1']) {
      expect((await deliver({ messageId, ts })).status, `"${ts}" must be refused`).toBe(401)
    }
    expect(await statusOf()).toBe('sent')
  })
})

describe('POST /api/email/resend-callback — each message once (SYN-051)', () => {
  it('hostile: the same signed message sent again is acknowledged and changes nothing', async () => {
    const id = testId('msg')
    const ts = nowSeconds()
    expect((await deliver({ id, ts, messageId, type: 'email.bounced' })).status).toBe(200)
    await env.DB.prepare("UPDATE email_logs SET status = 'delivered' WHERE resend_message_id = ?").bind(messageId).run()
    const replay = await deliver({ id, ts, messageId, type: 'email.bounced' })
    expect(replay.status).toBe(200)
    expect(await statusOf()).toBe('delivered')
  })

  it('error contract: when the update fails, the id is released so the provider\'s retry is processed', async () => {
    const id = testId('msg')
    const ts = nowSeconds()
    const failing = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'prepare') return (sql: string) => {
          if (sql.startsWith('UPDATE email_logs')) throw new Error('D1 down')
          return target.prepare(sql)
        }
        const v = Reflect.get(target, prop)
        return typeof v === 'function' ? v.bind(target) : v
      },
    })
    expect((await deliver({ id, ts, messageId, over: { DB: failing as D1Database } })).status).toBe(500)
    const retry = await deliver({ id, ts, messageId })
    expect(retry.status).toBe(200)
    expect(await statusOf()).toBe('delivered')
  })

  it('empty: ids older than a day are cleared on the next event', async () => {
    await env.DB.prepare("INSERT INTO webhook_events (id, received_at) VALUES ('old-one', datetime('now', '-2 days'))").run()
    await deliver({ messageId })
    expect(await env.DB.prepare("SELECT id FROM webhook_events WHERE id = 'old-one'").first()).toBeNull()
  })
})
