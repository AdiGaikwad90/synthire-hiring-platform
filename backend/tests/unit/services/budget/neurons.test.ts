import { describe, it, expect } from 'vitest'
import type { KVNamespace } from '@cloudflare/workers-types'
import {
  checkNeuronBudget,
  deductNeurons,
  getNeuronUsage,
  NEURONS_PER_RESUME,
  buildNeuronLimitConfig,
  NEURON_COSTS,
  NeuronBudgetError,
} from '../../../../src/services/budget/neurons'
import { AppError } from '../../../../src/types/api'
import type { Env } from '../../../../src/types/bindings'

// Minimal KV stand-in — checkNeuronBudget only needs get/put.
function stubKV(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed))
  return {
    kv: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
    } as unknown as KVNamespace,
    store,
  }
}

const today = () => `neurons:daily:${new Date().toISOString().slice(0, 10)}`

describe('buildNeuronLimitConfig', () => {
  it('defaults to enabled with a 10000 limit when unset', () => {
    expect(buildNeuronLimitConfig({} as Env)).toEqual({ enabled: true, dailyLimit: 10000 })
  })

  // Fail-CLOSED: only an explicit "false" disables. A typo must never silently
  // uncap billing — see isGuardrailEnabled in src/utils/env.ts.
  it('disables only on an explicit "false", case-insensitive and trimmed', () => {
    const at = (v: string) => buildNeuronLimitConfig({ LLM_LIMITS_ENABLED: v } as Env).enabled
    expect(at('false')).toBe(false)
    expect(at('False')).toBe(false)
    expect(at('  false  ')).toBe(false)
  })

  it('stays enabled for every non-"false" value, including typos and empties', () => {
    const at = (v: string) => buildNeuronLimitConfig({ LLM_LIMITS_ENABLED: v } as Env).enabled
    for (const v of ['true', 'True', '', '0', 'no', 'off', 'flase', 'yes']) {
      expect(at(v), `"${v}" must not disable the cap`).toBe(true)
    }
  })
})

describe('checkNeuronBudget', () => {
  it('allows a call when under the limit', async () => {
    const { kv } = stubKV({ [today()]: '0' })
    await expect(
      checkNeuronBudget(kv, 'LLM_PARSE', { enabled: true, dailyLimit: 10000 })
    ).resolves.toBeUndefined()
  })

  it('throws 503 when the cap is enabled and would be exceeded', async () => {
    const { kv } = stubKV({ [today()]: '9999' })
    await expect(
      checkNeuronBudget(kv, 'LLM_PARSE', { enabled: true, dailyLimit: 10000 })
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('does NOT throw when the kill switch is off, even far past the cap', async () => {
    const { kv } = stubKV({ [today()]: '999999' })
    await expect(
      checkNeuronBudget(kv, 'LLM_PARSE', { enabled: false, dailyLimit: 10000 })
    ).resolves.toBeUndefined()
  })

  it('is a boundary, not an off-by-one: exactly hitting the limit is allowed', async () => {
    const under = 10000 - NEURON_COSTS.LLM_PARSE
    const { kv } = stubKV({ [today()]: String(under) })
    await expect(
      checkNeuronBudget(kv, 'LLM_PARSE', { enabled: true, dailyLimit: 10000 })
    ).resolves.toBeUndefined()

    const { kv: kv2 } = stubKV({ [today()]: String(under + 1) })
    await expect(
      checkNeuronBudget(kv2, 'LLM_PARSE', { enabled: true, dailyLimit: 10000 })
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('treats a missing/corrupt counter as zero rather than NaN', async () => {
    const { kv } = stubKV({}) // no key at all
    await expect(
      checkNeuronBudget(kv, 'LLM_SCORE', { enabled: true, dailyLimit: 200 })
    ).resolves.toBeUndefined()
  })
})

describe('deductNeurons', () => {
  it('keeps counting while the kill switch is off, so usage stays observable', async () => {
    const { kv, store } = stubKV({ [today()]: '500' })
    // Disabled config is never passed to deduct — it counts unconditionally.
    await deductNeurons(kv, 'LLM_SCORE')
    expect(store.get(today())).toBe(String(500 + NEURON_COSTS.LLM_SCORE))
  })
})

describe('checkNeuronBudget — budget exhausted error type', () => {
  it('throws NeuronBudgetError (still an AppError 503) carrying seconds until reset', async () => {
    const kv = { get: async () => '10000' } as unknown as KVNamespace
    const err = await checkNeuronBudget(kv, 'LLM_SCORE', { enabled: true, dailyLimit: 10000 }).catch((e) => e)
    expect(err).toBeInstanceOf(NeuronBudgetError)
    expect(err).toBeInstanceOf(AppError)
    expect(err.statusCode).toBe(503)
    expect(err.resetInSeconds).toBeGreaterThan(0)
    expect(err.resetInSeconds).toBeLessThanOrEqual(86400)
  })
})

/**
 * SYN-014. The sidebar showed "3,412 / 5,000 left" for every account. This is
 * the real figure behind it: today's Neuron count against the daily limit.
 */
describe('getNeuronUsage — happy path', () => {
  it("reports today's count against the limit, and when the day resets", async () => {
    const { kv } = stubKV({ [today()]: '3200' })
    const usage = await getNeuronUsage(kv, { enabled: true, dailyLimit: 10000 })
    expect(usage).toMatchObject({ used: 3200, limit: 10000, enforced: true })
    // Midnight UTC, in the future, at most a day away.
    expect(usage.resets_at).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/)
    const ms = Date.parse(usage.resets_at) - Date.now()
    expect(ms).toBeGreaterThan(0)
    expect(ms).toBeLessThanOrEqual(24 * 3600 * 1000)
  })
})

describe('getNeuronUsage — positive variants', () => {
  it('says so when the limit is switched off — usage is still counted', async () => {
    const { kv } = stubKV({ [today()]: '500' })
    expect(await getNeuronUsage(kv, { enabled: false, dailyLimit: 10000 })).toMatchObject({ used: 500, enforced: false })
  })

  it('reads what deductNeurons wrote', async () => {
    const { kv } = stubKV()
    await deductNeurons(kv, 'LLM_SCORE')
    await deductNeurons(kv, 'LLM_PARSE')
    expect((await getNeuronUsage(kv, { enabled: true, dailyLimit: 10000 })).used).toBe(NEURON_COSTS.LLM_SCORE + NEURON_COSTS.LLM_PARSE)
  })
})

describe('getNeuronUsage — boundaries', () => {
  it('reports usage above the limit as it is — the caller decides how to show it', async () => {
    const { kv } = stubKV({ [today()]: '10050' })
    expect((await getNeuronUsage(kv, { enabled: true, dailyLimit: 10000 })).used).toBe(10050)
  })

  it("ignores another day's counter", async () => {
    const { kv } = stubKV({ 'neurons:daily:2020-01-01': '9999' })
    expect((await getNeuronUsage(kv, { enabled: true, dailyLimit: 10000 })).used).toBe(0)
  })
})

describe('getNeuronUsage — exhausted', () => {
  // "Exhausted" answers the recruiter's question: would a resume uploaded now
  // be parsed AND scored today? One resume spends a parse, two embeddings and
  // a scoring; if the last of them would be refused, the resume waits.
  const LIMIT = 10000
  const config = { enabled: true, dailyLimit: LIMIT }
  const usageAt = async (used: number) => getNeuronUsage(stubKV({ [today()]: String(used) }).kv, config)

  it('costs one resume what the pipeline spends on it', () => {
    expect(NEURONS_PER_RESUME).toBe(NEURON_COSTS.LLM_PARSE + 2 * NEURON_COSTS.EMBEDDING + NEURON_COSTS.LLM_SCORE)
  })

  it('is false while one more resume still fits, exactly up to the limit', async () => {
    expect((await usageAt(0)).exhausted).toBe(false)
    expect((await usageAt(LIMIT - NEURONS_PER_RESUME)).exhausted).toBe(false)
  })

  it('is true as soon as one more resume would not be fully processed', async () => {
    expect((await usageAt(LIMIT - NEURONS_PER_RESUME + 1)).exhausted).toBe(true)
    expect((await usageAt(LIMIT)).exhausted).toBe(true)
    expect((await usageAt(LIMIT + 2000)).exhausted).toBe(true)
  })

  it('agrees with what the budget checks do to a resume, at the boundary', async () => {
    // Runs a resume's four operations the way the pipeline does: check, then deduct.
    const resumeGetsScored = async (used: number) => {
      const { kv } = stubKV({ [today()]: String(used) })
      try {
        for (const op of ['LLM_PARSE', 'EMBEDDING', 'EMBEDDING', 'LLM_SCORE'] as const) {
          await checkNeuronBudget(kv, op, config)
          await deductNeurons(kv, op)
        }
        return true
      } catch { return false }
    }
    for (const used of [LIMIT - NEURONS_PER_RESUME, LIMIT - NEURONS_PER_RESUME + 1]) {
      expect((await usageAt(used)).exhausted, String(used)).toBe(!(await resumeGetsScored(used)))
    }
  })

  it('is never true when the limit is switched off', async () => {
    const { kv } = stubKV({ [today()]: '99999' })
    expect((await getNeuronUsage(kv, { enabled: false, dailyLimit: LIMIT })).exhausted).toBe(false)
  })
})

describe('getNeuronUsage — empty and invalid input', () => {
  it('is 0 when nothing was spent today', async () => {
    expect((await getNeuronUsage(stubKV().kv, { enabled: true, dailyLimit: 10000 })).used).toBe(0)
  })

  it('is 0, not NaN, when the stored counter is not a number', async () => {
    for (const bad of ['', 'abc', 'NaN', '-5']) {
      const { kv } = stubKV({ [today()]: bad })
      expect((await getNeuronUsage(kv, { enabled: true, dailyLimit: 10000 })).used, `"${bad}"`).toBe(0)
    }
  })
})

// Error contract: N/A — a read that fails throws the KV error to the route, which answers 500 like any other.
