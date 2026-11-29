import type { KVNamespace } from '@cloudflare/workers-types'
import { AppError } from '../../types/api'
import type { Env } from '../../types/bindings'
import { isGuardrailEnabled } from '../../utils/env'

export type NeuronOperation = 'LLM_PARSE' | 'LLM_SCORE' | 'LLM_QUESTIONS' | 'EMBEDDING'

/**
 * The daily Neuron budget is spent. A distinct type (still an AppError 503, so
 * HTTP behaviour is unchanged) lets the queue consumer wait for the reset
 * instead of treating it like "all models exhausted".
 */
export class NeuronBudgetError extends AppError {
  constructor(message: string, readonly resetInSeconds: number) {
    super(message, 503)
    this.name = 'NeuronBudgetError'
  }
}

export interface NeuronLimitConfig {
  enabled: boolean      // false → usage is still counted, but never blocked
  dailyLimit: number
}

export function buildNeuronLimitConfig(env: Env): NeuronLimitConfig {
  return {
    enabled: isGuardrailEnabled(env.LLM_LIMITS_ENABLED),
    dailyLimit: parseInt(env.NEURONS_DAILY_LIMIT ?? '10000', 10),
  }
}

export const NEURON_COSTS: Record<NeuronOperation, number> = {
  LLM_PARSE: 100,
  LLM_SCORE: 150,
  LLM_QUESTIONS: 80,
  EMBEDDING: 3,
}

/** What processing one resume spends: a parse, the resume's and the job's embedding, a scoring. */
export const NEURONS_PER_RESUME =
  NEURON_COSTS.LLM_PARSE + 2 * NEURON_COSTS.EMBEDDING + NEURON_COSTS.LLM_SCORE

function todayKey(): string {
  return `neurons:daily:${new Date().toISOString().slice(0, 10)}`
}

function secondsUntilMidnightUTC(): number {
  const now = new Date()
  const midnight = new Date(now)
  midnight.setUTCHours(24, 0, 0, 0)
  return Math.ceil((midnight.getTime() - now.getTime()) / 1000)
}

export async function checkNeuronBudget(
  kv: KVNamespace,
  operation: NeuronOperation,
  config: NeuronLimitConfig
): Promise<void> {
  // Kill switch: stop enforcing, but deductNeurons() keeps counting so the
  // usage snapshot stays accurate while the cap is off.
  if (!config.enabled) return

  const { dailyLimit } = config
  const key = todayKey()
  const current = parseInt((await kv.get(key)) ?? '0', 10)
  const cost = NEURON_COSTS[operation]

  if (current + cost > dailyLimit) {
    const resetIn = secondsUntilMidnightUTC()
    const hours = Math.floor(resetIn / 3600)
    const minutes = Math.floor((resetIn % 3600) / 60)
    throw new NeuronBudgetError(
      `Daily AI usage limit reached (${current}/${dailyLimit} Neurons used). Resets in ${hours}h ${minutes}m at midnight UTC.`,
      resetIn,
    )
  }
}

export async function deductNeurons(
  kv: KVNamespace,
  operation: NeuronOperation
): Promise<number> {
  const key = todayKey()
  const current = parseInt((await kv.get(key)) ?? '0', 10)
  const cost = NEURON_COSTS[operation]
  const newTotal = current + cost
  const ttl = secondsUntilMidnightUTC()
  await kv.put(key, String(newTotal), { expirationTtl: ttl })
  console.info(`[neurons] ${operation} cost=${cost} total=${newTotal}`)
  return newTotal
}

export interface NeuronUsage {
  /** Neurons counted today (UTC day). */
  used: number
  limit: number
  /** False when the cap is switched off: usage is counted but never blocks. */
  enforced: boolean
  /** True when a resume uploaded now would not be fully processed today — it then waits for the reset. */
  exhausted: boolean
  /** The next midnight UTC, when the counter starts again. */
  resets_at: string
}

/**
 * Today's usage against the daily limit — what a "how much AI is left" meter
 * shows (SYN-014). One counter for every company (SYN-046). Read-only: it
 * spends no KV write.
 */
export async function getNeuronUsage(kv: KVNamespace, config: NeuronLimitConfig): Promise<NeuronUsage> {
  const stored = parseInt((await kv.get(todayKey())) ?? '0', 10)
  const midnight = new Date()
  midnight.setUTCHours(24, 0, 0, 0)
  const used = Number.isFinite(stored) && stored > 0 ? stored : 0
  return {
    used,
    limit: config.dailyLimit,
    enforced: config.enabled,
    // Same test as checkNeuronBudget(), for everything one resume spends.
    exhausted: config.enabled && used + NEURONS_PER_RESUME > config.dailyLimit,
    resets_at: midnight.toISOString(),
  }
}
