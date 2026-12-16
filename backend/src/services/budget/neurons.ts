import { AppError } from '../../types/api'
import type { Env } from '../../types/bindings'
import { isGuardrailEnabled } from '../../utils/env'

export type NeuronOperation = 'LLM_CLASSIFY' | 'LLM_PARSE' | 'LLM_SCORE' | 'LLM_QUESTIONS' | 'EMBEDDING'

/**
 * A daily Neuron limit is reached. A distinct type (still an AppError 503, so
 * HTTP behaviour is unchanged) lets the queue consumer wait for the reset
 * instead of treating it like "all models exhausted". `scope` says which
 * limit: this company's own allowance, or the cap for the whole service.
 */
export class NeuronBudgetError extends AppError {
  constructor(message: string, readonly resetInSeconds: number, readonly scope: 'company' | 'service' = 'service') {
    super(message, 503)
    this.name = 'NeuronBudgetError'
  }
}

export interface NeuronLimitConfig {
  enabled: boolean          // false → usage is still counted, but never blocked
  /** What every company together may spend in a UTC day. */
  dailyLimit: number
  /** What one company may spend in a UTC day — never more than `dailyLimit` (SYN-046). */
  companyDailyLimit: number
}

/**
 * Where the counts live: one number per company per UTC day. The real one is
 * D1 (`db/queries/ai-usage.ts`) — not KV, whose 1,000 writes a day the counter
 * itself used to spend, four per resume.
 */
export interface NeuronLedger {
  /** Neurons counted on a UTC day: this company's, and every company's together. */
  read(day: string, companyId: string): Promise<{ company: number; total: number }>
  /** Adds to this company's count for the day, atomically. */
  add(day: string, companyId: string, neurons: number): Promise<void>
}

/** Whose Neurons a model call spends, and the limits it is held to. */
export interface NeuronBudget {
  ledger: NeuronLedger
  companyId: string
  config: NeuronLimitConfig
}

/** A whole number of Neurons, 0 included — "0" is how an operator stops all AI. Anything else is null. */
const limit = (raw: string | undefined): number | null => {
  const text = (raw ?? '').trim()
  return /^\d+$/.test(text) ? parseInt(text, 10) : null
}

export function buildNeuronLimitConfig(env: Env): NeuronLimitConfig {
  const dailyLimit = limit(env.NEURONS_DAILY_LIMIT) ?? 10000
  // Unset: half the service, so no single company can use the whole day's budget.
  const companyDailyLimit = Math.min(limit(env.NEURONS_COMPANY_DAILY_LIMIT) ?? Math.floor(dailyLimit / 2), dailyLimit)
  return { enabled: isGuardrailEnabled(env.LLM_LIMITS_ENABLED), dailyLimit, companyDailyLimit }
}

export const NEURON_COSTS: Record<NeuronOperation, number> = {
  // SYN-106, what is this file: measured at about 1/5 of a parse on the same
  // resumes (Neurons reported by Workers AI, 70B, 2026-12-16).
  LLM_CLASSIFY: 20,
  LLM_PARSE: 100,
  LLM_SCORE: 150,
  LLM_QUESTIONS: 80,
  EMBEDDING: 3,
}

/** What processing one resume spends: the document check, a parse, the resume's and the job's embedding, a scoring. */
export const NEURONS_PER_RESUME =
  NEURON_COSTS.LLM_CLASSIFY + NEURON_COSTS.LLM_PARSE + 2 * NEURON_COSTS.EMBEDDING + NEURON_COSTS.LLM_SCORE

const utcDay = (): string => new Date().toISOString().slice(0, 10)

function nextMidnightUTC(): Date {
  const midnight = new Date()
  midnight.setUTCHours(24, 0, 0, 0)
  return midnight
}

const secondsUntilMidnightUTC = (): number => Math.ceil((nextMidnightUTC().getTime() - Date.now()) / 1000)

/** Today's counts; anything that is not a positive number counts as zero. */
async function countsToday(ledger: NeuronLedger, companyId: string): Promise<{ company: number; total: number }> {
  const { company, total } = await ledger.read(utcDay(), companyId)
  const clean = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0)
  return { company: clean(company), total: clean(total) }
}

/** Which limit `cost` more Neurons would break, the company's own first; null when it fits both. */
function limitHit(counts: { company: number; total: number }, cost: number, config: NeuronLimitConfig): 'company' | 'service' | null {
  if (counts.company + cost > config.companyDailyLimit) return 'company'
  if (counts.total + cost > config.dailyLimit) return 'service'
  return null
}

export async function checkNeuronBudget(budget: NeuronBudget, operation: NeuronOperation): Promise<void> {
  const { config } = budget
  // Kill switch: stop enforcing, but deductNeurons() keeps counting so the
  // usage snapshot stays accurate while the cap is off.
  if (!config.enabled) return

  const counts = await countsToday(budget.ledger, budget.companyId)
  const scope = limitHit(counts, NEURON_COSTS[operation], config)
  if (!scope) return

  const resetIn = secondsUntilMidnightUTC()
  const when = `Resets in ${Math.floor(resetIn / 3600)}h ${Math.floor((resetIn % 3600) / 60)}m at midnight UTC.`
  throw new NeuronBudgetError(
    scope === 'company'
      ? `Your company's daily AI allowance is used (${counts.company}/${config.companyDailyLimit} Neurons). ${when}`
      // No figures here: the total is every company's usage together.
      : `The service's daily AI limit is reached. ${when}`,
    resetIn,
    scope,
  )
}

/**
 * Counts a model call that succeeded. Never throws: the call is already paid
 * for and its answer is good — a count that cannot be written is logged, not
 * turned into a failure (which made the model chain call, and pay for, the
 * next model, and then fail anyway).
 */
export async function deductNeurons(budget: NeuronBudget, operation: NeuronOperation): Promise<void> {
  const cost = NEURON_COSTS[operation]
  try {
    await budget.ledger.add(utcDay(), budget.companyId, cost)
    console.info(`[neurons] ${operation} cost=${cost} company=${budget.companyId}`)
  } catch (err) {
    console.error(`[neurons] could not count ${operation} cost=${cost} company=${budget.companyId}:`, err instanceof Error ? err.message : String(err))
  }
}

export interface NeuronUsage {
  /** Neurons this company has used today (UTC day). */
  used: number
  /** This company's daily allowance. */
  limit: number
  /** False when the cap is switched off: usage is counted but never blocks. */
  enforced: boolean
  /** True when a resume uploaded now would not be fully processed today — it then waits for the reset. */
  exhausted: boolean
  /** Which limit makes it so: the company's own allowance, or the cap all companies share. Null when not exhausted. */
  limited_by: 'company' | 'service' | null
  /** The next midnight UTC, when the counts start again. */
  resets_at: string
}

/**
 * A company's usage today against its allowance — what a "how much AI is
 * left" meter shows (SYN-014, per company since SYN-046). Read-only.
 */
export async function getNeuronUsage(ledger: NeuronLedger, companyId: string, config: NeuronLimitConfig): Promise<NeuronUsage> {
  const counts = await countsToday(ledger, companyId)
  // Same test as checkNeuronBudget(), for everything one resume spends.
  const limited_by = config.enabled ? limitHit(counts, NEURONS_PER_RESUME, config) : null
  return {
    used: counts.company,
    limit: config.companyDailyLimit,
    enforced: config.enabled,
    exhausted: limited_by !== null,
    limited_by,
    resets_at: nextMidnightUTC().toISOString(),
  }
}
