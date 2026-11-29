import type { D1Database } from '@cloudflare/workers-types'
import type { Env } from '../../types/bindings'
import { buildNeuronLimitConfig, type NeuronBudget, type NeuronLedger } from '../../services/budget/neurons'

/**
 * The Neuron counts in D1: one row per company per UTC day (SYN-046). The
 * service-wide count is the day's sum, so there is no second counter to keep
 * in step.
 */
export function d1NeuronLedger(db: D1Database): NeuronLedger {
  return {
    async read(day, companyId) {
      const row = await db
        .prepare(
          `SELECT COALESCE(SUM(neurons), 0) AS total,
                  COALESCE(SUM(CASE WHEN company_id = ? THEN neurons END), 0) AS company
             FROM ai_usage WHERE day = ?`,
        )
        .bind(companyId, day)
        .first<{ total: number; company: number }>()
      return { company: row?.company ?? 0, total: row?.total ?? 0 }
    },
    async add(day, companyId, neurons) {
      // One statement: two calls at the same moment both count. The KV counter
      // read, added and wrote back, and lost one of them.
      await db
        .prepare(
          `INSERT INTO ai_usage (day, company_id, neurons) VALUES (?, ?, ?)
           ON CONFLICT (day, company_id) DO UPDATE SET neurons = neurons + excluded.neurons, updated_at = datetime('now')`,
        )
        .bind(day, companyId, neurons)
        .run()
    },
  }
}

/** The budget a model call for this company is held to. */
export const neuronBudgetFor = (env: Env, companyId: string): NeuronBudget => ({
  ledger: d1NeuronLedger(env.DB),
  companyId,
  config: buildNeuronLimitConfig(env),
})
