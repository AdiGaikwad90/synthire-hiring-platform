import { describe, it, expect, vi, afterEach } from 'vitest'
import { parseSentryDsn, buildSentryEnvelope, reportError, shouldReport, resetSendBudget, MAX_SENDS_PER_MINUTE } from '../../../../src/services/observability/report'
import { ZodError } from 'zod'
import { HTTPException } from 'hono/http-exception'
import { AppError, ModelsExhaustedError } from '../../../../src/types/api'
import { NeuronBudgetError } from '../../../../src/services/budget/neurons'

/**
 * SYN-047. Nothing collected errors: an exception in a request, in the queue
 * consumer or in the cron showed only in `wrangler tail`, to whoever was
 * watching at that moment. `reportError()` writes one structured line (kept by
 * Workers Logs) and, when SENTRY_DSN is set, sends the same event to Sentry.
 */
const DSN = 'https://abc123publickey@o42.ingest.sentry.io/4507'

afterEach(() => vi.restoreAllMocks())

/** Runs reportError with fetch and console.error captured; resolves what was handed to waitUntil. */
async function run(err: unknown, context: Parameters<typeof reportError>[3], env: { SENTRY_DSN?: string; ENVIRONMENT?: string } = { SENTRY_DSN: DSN, ENVIRONMENT: 'production' }, fetchImpl?: () => Promise<Response>) {
  vi.restoreAllMocks() // a second run in one test starts with clean spies
  resetSendBudget()
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl ?? (async () => new Response('{"id":"x"}', { status: 200 })))
  const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const waiting: Promise<unknown>[] = []
  reportError(env as never, { waitUntil: (p: Promise<unknown>) => void waiting.push(p) }, err, context)
  await Promise.all(waiting)
  const logged = logSpy.mock.calls.map((c) => { try { return JSON.parse(String(c[0])) } catch { return c } })
  const sent = (fetchSpy.mock.calls as unknown as [string, RequestInit][]).map(([url, init]) => ({ url, init, lines: String(init.body).split('\n').filter(Boolean).map((l) => JSON.parse(l)) }))
  return { logged, sent, waiting }
}

// Boundaries / empty / error contract: N/A — a pure parser; every input that is not a DSN is the one "invalid" case, and it never throws.
describe('parseSentryDsn', () => {
  it('happy path: turns a DSN into the envelope endpoint and the public key', () => {
    expect(parseSentryDsn(DSN)).toEqual({ endpoint: 'https://o42.ingest.sentry.io/api/4507/envelope/', publicKey: 'abc123publickey' })
  })

  it('positive variants: a regional host, and a path before the project id', () => {
    expect(parseSentryDsn('https://k@o1.ingest.us.sentry.io/99')?.endpoint).toBe('https://o1.ingest.us.sentry.io/api/99/envelope/')
    expect(parseSentryDsn('https://k@sentry.example.com/prefix/7')?.endpoint).toBe('https://sentry.example.com/prefix/api/7/envelope/')
  })

  it('invalid input: anything that is not a usable DSN is null — reporting is then off, not broken', () => {
    for (const bad of [undefined, null, '', '   ', 'not a url', 'https://o42.ingest.sentry.io/4507', 'https://key@o42.ingest.sentry.io/', 'http://key@insecure.example.com/1', 'ftp://key@host/1', 42]) {
      expect(parseSentryDsn(bad as string), JSON.stringify(bad)).toBeNull()
    }
  })
})

// Empty / error contract: N/A — a predicate over one value; null and undefined are in the first case.
describe('shouldReport — what counts as an error someone must look at', () => {
  it('reports anything that is not a deliberate answer: a thrown Error, a string, null', () => {
    for (const err of [new Error('boom'), new TypeError('x is undefined'), 'a string', null, undefined, { odd: true }]) {
      expect(shouldReport(err), String(err)).toBe(true)
    }
  })

  it('does not report the answers the API gives on purpose: 4xx', () => {
    for (const status of [400, 401, 403, 404, 409, 410, 422, 429]) expect(shouldReport(new AppError('no', status)), String(status)).toBe(false)
  })

  it('boundaries: a 500 or 502 AppError is reported; a 503 is a guardrail doing its job and is not', () => {
    expect(shouldReport(new AppError('broken', 500))).toBe(true)
    expect(shouldReport(new AppError('upstream', 502))).toBe(true)
    expect(shouldReport(new AppError('quota', 503))).toBe(false)
    expect(shouldReport(new NeuronBudgetError('budget', 60, 'company'))).toBe(false)
  })

  // Hono throws these for a body that is not JSON; a schema throws a ZodError.
  // They are the caller's mistake. Reporting them would let anyone, without
  // logging in, fill the error tracker with one malformed request after another.
  it('hostile: a malformed request — HTTPException 4xx, a thrown ZodError — is never reported', () => {
    expect(shouldReport(new HTTPException(400, { message: 'Malformed JSON in request body' }))).toBe(false)
    expect(shouldReport(new HTTPException(413))).toBe(false)
    expect(shouldReport(new ZodError([]))).toBe(false)
    expect(shouldReport(new HTTPException(500))).toBe(true)
  })

  // A 503 like the guardrails', but a real failure: every model in the chain
  // gave nothing usable — what a removed model looks like (SYN-073).
  it('reports "no AI model gave a usable answer", although it answers 503', () => {
    const err = new ModelsExhaustedError()
    expect(err.statusCode).toBe(503)
    expect(err).toBeInstanceOf(AppError)
    expect(shouldReport(err)).toBe(true)
  })
})

/**
 * SYN-096. The stack went to Sentry as one text field, so Sentry grouped
 * events by type and message: one fault whose message carries an id opened an
 * issue per id. The event now carries stack frames, which Sentry groups by.
 */
// Error contract: N/A — stackFrames never throws; reportError's try/catch is covered in the reportError block.
describe('buildSentryEnvelope — stack frames (SYN-096)', () => {
  const frames = (err: unknown) => {
    const event = JSON.parse(buildSentryEnvelope(err, { where: 'fetch' }, { dsn: DSN }).split('\n')[2])
    return event.exception.values[0].stacktrace?.frames as { function: string; filename: string; lineno: number; colno: number; in_app: boolean }[] | undefined
  }
  const withStack = (stack: string) => Object.assign(new Error('x'), { stack })

  it('happy path: the frames of a V8 stack, oldest call first, as Sentry expects', () => {
    const got = frames(withStack([
      'Error: x',
      '    at loadJob (index.js:120:11)',
      '    at async handler (index.js:300:5)',
      '    at dispatch (index.js:40:9)',
    ].join('\n')))
    expect(got).toEqual([
      { function: 'dispatch', filename: 'index.js', lineno: 40, colno: 9, in_app: true },
      { function: 'handler', filename: 'index.js', lineno: 300, colno: 5, in_app: true },
      { function: 'loadJob', filename: 'index.js', lineno: 120, colno: 11, in_app: true },
    ])
  })

  it('positive variants: an anonymous frame, a constructor, a method and a dependency', () => {
    const got = frames(withStack([
      'Error: x',
      '    at file:///app/src/routes/jobs.ts:10:3',
      '    at new Parser (/app/node_modules/unpdf/index.js:5:1)',
      '    at Object.<anonymous> (src/index.ts:7:2)',
    ].join('\n')))!
    expect(got.map((f) => f.function)).toEqual(['Object.<anonymous>', 'new Parser', '?'])
    expect(got[2].filename).toBe('file:///app/src/routes/jobs.ts')
    expect(got.find((f) => f.function === 'new Parser')!.in_app).toBe(false)
  })

  it('two errors thrown at the same place with different messages get the same frames', () => {
    const fail = (id: string) => { try { throw new Error(`candidate ${id} not found`) } catch (e) { return e } }
    const [a, b] = ['cand_1', 'cand_2'].map((id) => frames(fail(id))!) // one call site for both
    expect(a.length).toBeGreaterThan(0)
    expect(b).toEqual(a)
  })

  it('invalid input: lines that are not frames are skipped (native code, the message, junk)', () => {
    const got = frames(withStack(['Error: at the start (not a frame:1:2', '    at Array.map (<anonymous>)', '    at native', 'garbage', '    at ok (a.js:1:1)'].join('\n')))
    expect(got).toEqual([{ function: 'ok', filename: 'a.js', lineno: 1, colno: 1, in_app: true }])
  })

  it('boundary: a stack longer than the 8000-character limit gives the same frames whatever the message length', () => {
    const at = (message: string) => withStack(`Error: ${message}\n    at loadCandidate (a.js:1:1)\n    at handler (a.js:2:25)`)
    // 7936: the 8000-character cut falls inside "2:25)", leaving "2:2" — a frame with the wrong column.
    const [a, b] = ['m'.repeat(7900), 'm'.repeat(7936)].map((m) => frames(Object.assign(at(m), { message: m })))
    expect(a!.map((f) => f.function)).toEqual(['handler', 'loadCandidate'])
    expect(b).toEqual(a)
  })

  it('hostile: a frame-like line inside the message is not read as a frame', () => {
    const message = 'outer failed\n    at fake (evil.js:9:9)'
    const err = Object.assign(withStack(`Error: ${message}\n    at real (a.js:1:1)`), { message })
    expect(frames(err)!.map((f) => f.function)).toEqual(['real'])
  })

  it('empty: no frames means no stacktrace — a thrown string, or an Error without a stack', () => {
    expect(frames('a string')).toBeUndefined()
    expect(frames(withStack(''))).toBeUndefined()
  })
})

describe('buildSentryEnvelope', () => {
  const build = (err: unknown, context: Parameters<typeof buildSentryEnvelope>[1] = { where: 'fetch' }) =>
    buildSentryEnvelope(err, context, { dsn: DSN, environment: 'production', now: new Date('2026-11-29T12:00:00.000Z'), eventId: 'a'.repeat(32) })
      .split('\n').filter(Boolean).map((l) => JSON.parse(l))

  it('happy path: three lines — the envelope header, the item header, the event', () => {
    const [header, item, event] = build(new TypeError('x is undefined'), { where: 'fetch', requestId: 'req-1', method: 'GET', path: '/api/jobs' })
    expect(header).toEqual({ event_id: 'a'.repeat(32), sent_at: '2026-11-29T12:00:00.000Z', dsn: DSN })
    expect(item).toEqual({ type: 'event' })
    expect(event).toMatchObject({
      event_id: 'a'.repeat(32),
      timestamp: 1795953600,
      platform: 'javascript',
      level: 'error',
      environment: 'production',
      tags: { where: 'fetch', request_id: 'req-1' },
      exception: { values: [{ type: 'TypeError', value: 'x is undefined' }] },
      request: { method: 'GET', url: '/api/jobs' },
    })
    expect(event.extra.stack).toContain('TypeError')
  })

  it('positive variants: queue and scheduled errors carry where they happened and what they were doing', () => {
    const [, , event] = build(new Error('send failed'), { where: 'queue', extra: { candidateId: 'cand_1', attempts: 3 } })
    expect(event.tags.where).toBe('queue')
    expect(event.extra).toMatchObject({ candidateId: 'cand_1', attempts: 3 })
    expect(event.request).toBeUndefined()
  })

  it('invalid input: something thrown that is not an Error still makes an event', () => {
    for (const thrown of ['a string', null, undefined, 42, { code: 7 }]) {
      const [, , event] = build(thrown)
      expect(event.exception.values[0].type, String(thrown)).toBe('NonError')
      expect(typeof event.exception.values[0].value).toBe('string')
    }
  })

  it('boundaries: a very long message or stack is cut, so one event cannot be megabytes', () => {
    const big = new Error('m'.repeat(50_000))
    big.stack = 's'.repeat(200_000)
    const [, , event] = build(big)
    expect(event.exception.values[0].value.length).toBeLessThanOrEqual(2000)
    expect(event.extra.stack.length).toBeLessThanOrEqual(8000)
  })

  it('hostile: a path that carries a one-time token is written without it', () => {
    const [, , event] = build(new Error('x'), { where: 'fetch', method: 'GET', path: '/api/auth/invitations/secret-token-value' })
    expect(JSON.stringify(event)).not.toContain('secret-token-value')
    expect(event.request.url).toBe('/api/auth/invitations/[token]')
  })
})

describe('reportError', () => {
  it('happy path: writes one structured line and posts one envelope to Sentry, inside waitUntil', async () => {
    const { logged, sent, waiting } = await run(new Error('boom'), { where: 'fetch', requestId: 'req-9', method: 'POST', path: '/api/jobs' })

    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ level: 'error', where: 'fetch', requestId: 'req-9', name: 'Error', message: 'boom', method: 'POST', path: '/api/jobs' })
    expect(logged[0].stack).toContain('boom')

    expect(waiting).toHaveLength(1)
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe('https://o42.ingest.sentry.io/api/4507/envelope/')
    expect(sent[0].init.method).toBe('POST')
    const headers = sent[0].init.headers as Record<string, string>
    expect(headers['Content-Type']).toBe('application/x-sentry-envelope')
    expect(headers['X-Sentry-Auth']).toMatch(/^Sentry sentry_version=7, sentry_key=abc123publickey, sentry_client=synthire-worker\//)
    expect(sent[0].lines[2].tags.request_id).toBe('req-9')
  })

  it('empty: with no SENTRY_DSN the line is still written and nothing is sent', async () => {
    for (const env of [{}, { SENTRY_DSN: '' }, { SENTRY_DSN: 'not a dsn' }]) {
      const { logged, sent } = await run(new Error('boom'), { where: 'scheduled' }, env)
      expect(logged, JSON.stringify(env)).toHaveLength(1)
      expect(sent, JSON.stringify(env)).toHaveLength(0)
    }
  })

  it('error contract: never throws — not when Sentry is down, answers 500, or the thrown thing is not an Error', async () => {
    await expect(run(new Error('boom'), { where: 'queue' }, undefined, async () => { throw new Error('network down') })).resolves.toBeDefined()
    await expect(run(new Error('boom'), { where: 'queue' }, undefined, async () => new Response('nope', { status: 500 }))).resolves.toBeDefined()
    await expect(run(undefined, { where: 'fetch' })).resolves.toBeDefined()
  })

  it('error contract: something that cannot even be printed — a circular object — is still reported', async () => {
    const circular: Record<string, unknown> = { name: 'loop' }
    circular.self = circular
    const { logged, sent } = await run(circular, { where: 'queue' })
    expect(logged).toHaveLength(1)
    expect(logged[0].name).toBe('NonError')
    expect(sent).toHaveLength(1)
  })

  it('error contract: when writing the log line itself fails, nothing is thrown at the caller', () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    vi.spyOn(console, 'error').mockImplementation(() => { throw new Error('logging is broken') })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => reportError({ SENTRY_DSN: DSN } as never, null, new Error('boom'), { where: 'fetch' })).not.toThrow()
    expect(warn).toHaveBeenCalledWith('[report] reporting failed', 'logging is broken')
  })

  // If every request fails, every request reports. The line is always written;
  // the sends to Sentry are capped, so an outage cannot use up its quota.
  it('boundaries: at most MAX_SENDS_PER_MINUTE events go to Sentry in a minute; every error still gets its line', async () => {
    vi.restoreAllMocks()
    resetSendBudget()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (let i = 0; i < MAX_SENDS_PER_MINUTE + 5; i++) reportError({ SENTRY_DSN: DSN } as never, null, new Error(`boom ${i}`), { where: 'fetch' })
    expect(fetchSpy).toHaveBeenCalledTimes(MAX_SENDS_PER_MINUTE)
    expect(logSpy).toHaveBeenCalledTimes(MAX_SENDS_PER_MINUTE + 5)
  })

  it('the send gives up after a few seconds rather than holding the Worker open', async () => {
    const { sent } = await run(new Error('boom'), { where: 'fetch' })
    expect(sent[0].init.signal).toBeInstanceOf(AbortSignal)
  })

  it('fixed fields win over anything a caller puts in extra', async () => {
    const { logged } = await run(new Error('boom'), { where: 'queue', requestId: 'req-1', extra: { level: 'info', where: 'elsewhere', message: 'nothing to see', requestId: 'forged' } as never })
    expect(logged[0]).toMatchObject({ level: 'error', where: 'queue', message: 'boom', requestId: 'req-1' })
  })

  it('works with no execution context: the send is started and not awaited', () => {
    resetSendBudget()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => reportError({ SENTRY_DSN: DSN } as never, null, new Error('boom'), { where: 'scheduled' })).not.toThrow()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('hostile: the line and the event never carry a one-time token from the path', async () => {
    const { logged, sent } = await run(new Error('boom'), { where: 'fetch', method: 'GET', path: '/api/auth/invitations/secret-token-value' })
    expect(JSON.stringify(logged)).not.toContain('secret-token-value')
    expect(String(sent[0].init.body)).not.toContain('secret-token-value')
  })
})
