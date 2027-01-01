import type { Ai } from '@cloudflare/workers-types'
import { AppError, ModelsExhaustedError } from '../../types/api'
import { callWorkersAI } from './workers-ai'
import type { WorkersAIRequest } from './workers-ai'
import type { Env } from '../../types/bindings'
import { checkNeuronBudget, deductNeurons } from '../budget/neurons'
import type { NeuronOperation, NeuronBudget } from '../budget/neurons'

export interface LlmConfig {
  models: string[]
  temperature: number
  maxTokens: number
}

/**
 * Output budgets per operation. A single global max_tokens does not work here:
 * a parsed resume with several roles and degrees is far larger than a parsed
 * job description, and a budget sized for the small case truncates the large
 * one mid-object — which surfaces as "returned invalid JSON", not as an
 * obvious truncation.
 */
export const MAX_TOKENS_BY_OPERATION: Record<NeuronOperation, number> = {
  // The answer is one word, but gpt-oss-120b (the fallback) reasons first and
  // that counts against this budget too (SYN-106).
  LLM_CLASSIFY: 1000,
  LLM_PARSE: 4000,
  LLM_SCORE: 4000, // dimension scores + up to 25 per-skill verdicts with evidence
  LLM_QUESTIONS: 1500,
  EMBEDDING: 0,
}

/**
 * The defaults must equal wrangler.toml (tests/unit/config/llm-models.test.ts
 * checks it). Workers AI removes models — the 8B -awq variant on 2026-05-30,
 * the 8B -fp8 on 2026-11-20 (SYN-073); verify with `npx wrangler ai models list`.
 */
export function buildLlmConfig(env: Env): LlmConfig {
  return {
    models: [
      env.LLM_MODEL_PRIMARY  ?? '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      env.LLM_MODEL_FALLBACK ?? '@cf/openai/gpt-oss-120b',
    ],
    temperature: parseFloat(env.LLM_TEMPERATURE ?? '0.1'),
    maxTokens: parseInt(env.LLM_MAX_TOKENS ?? '2000', 10),
  }
}

/**
 * Candidate scoring gets its own order of the same two models. Per-skill
 * verdicts are judgement: the 8B model that used to parse (removed by Workers
 * AI, SYN-073) never produced "transferable". Chosen by a live benchmark on two
 * resumes x 3 runs: gpt-oss-120b 18/18 verdicts, identical every run, ~105
 * Neurons a resume; llama-3.3-70b 16/18 at ~97 — so it is the fallback.
 */
export function buildScoringLlmConfig(env: Env): LlmConfig {
  return {
    ...buildLlmConfig(env),
    models: [
      env.LLM_SCORE_MODEL_PRIMARY  ?? '@cf/openai/gpt-oss-120b',
      env.LLM_SCORE_MODEL_FALLBACK ?? '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    ],
  }
}

// Strip markdown code fences and find the first {...} or [...] JSON object in the response.
// Many smaller models wrap their JSON in ```json ... ``` or add prose before/after.
export function extractJson(raw: string): string {
  // Remove ```json ... ``` or ``` ... ``` fences
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenceMatch) return fenceMatch[1].trim()

  // Find first { or [ and last matching } or ]
  const start = raw.search(/[{[]/)
  if (start === -1) return raw
  const isArray = raw[start] === '['
  const close = isArray ? raw.lastIndexOf(']') : raw.lastIndexOf('}')
  if (close === -1 || close <= start) return raw
  return raw.slice(start, close + 1)
}

export async function callWithFallback(
  ai: Ai,
  /** Whose Neurons this call spends (SYN-046). */
  budget: NeuronBudget,
  messages: WorkersAIRequest['messages'],
  validateFn: (parsed: unknown) => boolean,
  operation: NeuronOperation,
  config: LlmConfig
): Promise<unknown> {
  // Hard stop — check budget before attempting any model
  await checkNeuronBudget(budget, operation)

  const errors: string[] = []

  for (const model of config.models) {
    console.info(`[llm] trying model=${model}`)
    const started = Date.now()
    try {
      const maxTokens = MAX_TOKENS_BY_OPERATION[operation] || config.maxTokens
      const { content, finishReason, neurons } = await callWorkersAI(ai, model, {
        messages,
        temperature: config.temperature,
        max_tokens: maxTokens,
      })

      let parsed: unknown
      try {
        parsed = JSON.parse(extractJson(content))
      } catch {
        // Log WHY, not just THAT. finish_reason 'length' means the budget was
        // too small and the JSON is truncated — a different fix from a model
        // that simply wrapped its answer in prose.
        const truncated = finishReason === 'length'
        const detail = truncated
          ? `output hit the ${maxTokens}-token budget and was truncated`
          : 'output was not parseable JSON'
        errors.push(`${model}: ${detail}`)
        // An answer that cannot be used was paid for all the same (SYN-114).
        await deductNeurons(budget, operation, neurons)
        console.warn(
          `[llm] model=${model} op=${operation} ms=${Date.now() - started} ${detail}; head=${JSON.stringify(content.slice(0, 160))}` +
            ` tail=${JSON.stringify(content.slice(-80))}`,
        )
        continue
      }

      if (validateFn(parsed)) {
        await deductNeurons(budget, operation, neurons)
        console.info(`[llm] success model=${model} op=${operation} ms=${Date.now() - started}`)
        return parsed
      }

      errors.push(`${model}: response failed schema validation`)
      await deductNeurons(budget, operation, neurons)
      console.warn(`[llm] model=${model} op=${operation} ms=${Date.now() - started} failed schema validation, trying next`)
    } catch (err) {
      // Re-throw budget errors immediately — do not try next model
      if (err instanceof AppError && err.statusCode === 503) throw err

      // An empty reply carries what it cost (callWorkersAI). No other failure gave an answer, so none is counted.
      const paid = (err as { neurons?: unknown } | null)?.neurons
      if (typeof paid === 'number') await deductNeurons(budget, operation, paid)
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[llm] model=${model} op=${operation} ms=${Date.now() - started} error:`, message)
      errors.push(`${model}: ${message}`)
    }
  }

  console.error('[llm] All models exhausted:', errors.join(' | '))
  throw new ModelsExhaustedError()
}
