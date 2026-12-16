import { describe, it, expect, afterEach, vi } from 'vitest'
import type { Ai } from '@cloudflare/workers-types'
import { callWorkersAI, AI_CALL_TIMEOUT_MS } from '../../../../src/services/ai/workers-ai'
import { callWithFallback } from '../../../../src/services/ai/fallback'
import { generateEmbedding } from '../../../../src/services/embeddings/generator'
import { ModelsExhaustedError } from '../../../../src/types/api'
import type { NeuronBudget } from '../../../../src/services/budget/neurons'
import { STALE_PROCESSING_MINUTES } from '../../../../src/db/queries/candidates'

/**
 * SYN-108. A scoring call to Workers AI never returned: the resume stayed
 * "Processing" for 70 minutes, the fallback model was never tried, and the
 * local queue stalled behind it. Every model call now has a time limit, and
 * running out of time counts as that model failing.
 */

afterEach(() => { vi.useRealTimers() })

const never = () => new Promise<never>(() => {})
const req = { messages: [{ role: 'user' as const, content: 'hi' }] }

/** An AI binding whose models answer as `answers` says: a value, or `never` for a call that hangs. */
function ai(answers: Record<string, unknown>) {
  const calls: string[] = []
  return {
    calls,
    ai: { run: (model: string) => { calls.push(model); const a = answers[model]; return a === never ? never() : Promise.resolve(a) } } as unknown as Ai,
  }
}

function budget() {
  const added: number[] = []
  const b: NeuronBudget = {
    companyId: 'co',
    config: { enabled: true, dailyLimit: 1_000_000, companyDailyLimit: 1_000_000 },
    ledger: { read: async () => ({ company: 0, total: 0 }), add: async (_d, _c, n) => { added.push(n) } },
  }
  return { b, added }
}
const config = { models: ['slow', 'fast'], temperature: 0.1, maxTokens: 100 }

describe('callWorkersAI — time limit', () => {
  it('answers as before when the model replies in time (happy path)', async () => {
    vi.useFakeTimers()
    const { ai: binding } = ai({ m: { response: '{"a":1}' } })
    await expect(callWorkersAI(binding, 'm', req)).resolves.toEqual({ content: '{"a":1}', finishReason: undefined })
    expect(vi.getTimerCount(), 'the timer is cleared').toBe(0)
  })

  it('fails a call that does not answer within the limit, naming the model', async () => {
    vi.useFakeTimers()
    const { ai: binding } = ai({ m: never })
    const call = callWorkersAI(binding, 'm', req)
    const seen = expect(call).rejects.toThrow(`Workers AI model m did not answer within ${AI_CALL_TIMEOUT_MS / 1000} s`)
    await vi.advanceTimersByTimeAsync(AI_CALL_TIMEOUT_MS)
    await seen
  })

  it('does not fail a call one millisecond before the limit (boundary)', async () => {
    vi.useFakeTimers()
    let settled = false
    const { ai: binding } = ai({ m: never })
    callWorkersAI(binding, 'm', req).catch(() => undefined).finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(AI_CALL_TIMEOUT_MS - 1)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
  })

  it('leaves the limit well above a real call (parse 5–18 s, measured 2026-12-16)', () => {
    expect(AI_CALL_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000)
  })

  // The worst case of one queue delivery is 8 calls in a row that each run out
  // the limit: the check, the parse and the score on 2 models each, and 2
  // embeddings (the resume and the job). It must end inside the consumer's
  // 15-minute wall clock, or the runtime kills it before the handler can put the
  // row back. Each stage holds 4 of them (check + parse; 2 embeddings + score),
  // and must end inside the stale sweep, or the cron marks a running row failed.
  it("keeps the worst case inside the queue's 15 minutes and each stage inside the stale sweep (upper bound)", () => {
    expect(8 * AI_CALL_TIMEOUT_MS).toBeLessThan(15 * 60_000)
    expect(4 * AI_CALL_TIMEOUT_MS).toBeLessThan(STALE_PROCESSING_MINUTES * 60_000)
  })
})

describe('callWithFallback — a model that hangs', () => {
  it('moves on to the next model, and counts only the answer that came', async () => {
    vi.useFakeTimers()
    const { ai: binding, calls } = ai({ slow: never, fast: { response: '{"ok":true}' } })
    const { b, added } = budget()
    const result = callWithFallback(binding, b, req.messages, () => true, 'LLM_PARSE', config)
    await vi.advanceTimersByTimeAsync(AI_CALL_TIMEOUT_MS)
    await expect(result).resolves.toEqual({ ok: true })
    expect(calls).toEqual(['slow', 'fast'])
    expect(added).toHaveLength(1)
  })

  it('throws ModelsExhaustedError when every model hangs, so the queue retries', async () => {
    vi.useFakeTimers()
    const { ai: binding } = ai({ slow: never, fast: never })
    const { b, added } = budget()
    const result = callWithFallback(binding, b, req.messages, () => true, 'LLM_PARSE', config)
    const seen = expect(result).rejects.toBeInstanceOf(ModelsExhaustedError)
    await vi.advanceTimersByTimeAsync(2 * AI_CALL_TIMEOUT_MS)
    await seen
    expect(added).toEqual([])
  })
})

describe('generateEmbedding — time limit', () => {
  it('fails an embedding call that does not answer, instead of waiting for ever', async () => {
    vi.useFakeTimers()
    const { ai: binding } = ai({ '@cf/baai/bge-large-en-v1.5': never })
    const call = generateEmbedding(binding, 'Jane Doe, Go engineer at Acme')
    const seen = expect(call).rejects.toThrow(/did not answer within/)
    await vi.advanceTimersByTimeAsync(AI_CALL_TIMEOUT_MS)
    await seen
  })

  it('returns the vector as before when it answers (happy path)', async () => {
    const { ai: binding } = ai({ '@cf/baai/bge-large-en-v1.5': { data: [[0.1, 0.2]] } })
    await expect(generateEmbedding(binding, 'Jane Doe, Go engineer at Acme')).resolves.toEqual([0.1, 0.2])
  })
})
