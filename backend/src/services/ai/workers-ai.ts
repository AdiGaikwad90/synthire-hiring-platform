import type { Ai } from '@cloudflare/workers-types'

/**
 * NOTE: do not add Workers AI JSON Mode (`response_format: json_schema`) here.
 * The docs list "Llama 3.1 8B variants" as supported, but it failed when tried:
 *   @cf/meta/llama-3.1-8b-instruct-fp8      -> error 5025 "doesn't support JSON Schema" (model since removed)
 *   @cf/meta/llama-3.3-70b-instruct-fp8-fast -> upstream internal error
 *   @cf/openai/gpt-oss-120b                  -> not tried
 * Valid JSON is achieved instead with an adequate token budget (see
 * MAX_TOKENS_BY_OPERATION) plus extractJson() and Zod validation.
 */
export interface WorkersAIRequest {
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
  temperature?: number
  max_tokens?: number
}

export interface WorkersAIResult {
  content: string
  /** 'length' means the model hit max_tokens and the JSON is truncated. */
  finishReason?: string
  /** What the call cost, as the answer itself reports it (`usage.neurons`, a fraction); absent when it reports none (SYN-114). */
  neurons?: number
}

/**
 * How long any Workers AI call may take (SYN-108). One scoring call once never
 * returned: the resume stayed "Processing" for 70 minutes and the fallback
 * model was never tried. Measured 2026-12-16: the document check 0.5–7 s and a
 * parse 5–18 s on llama-3.3-70b, a score 19.9 s on gpt-oss-120b. A call this
 * slow counts as that model failing. The ceiling: 8 such calls in a row (one
 * queue delivery at worst) must end inside the consumer's 15 minutes — 120 s
 * did not — and 4 (one stage) inside the 10-minute stale sweep.
 */
export const AI_CALL_TIMEOUT_MS = 100_000

/** `work`, or a rejection naming `what` once AI_CALL_TIMEOUT_MS has passed. The late answer is ignored. */
export function withTimeLimit<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${AI_CALL_TIMEOUT_MS / 1000} s`)), AI_CALL_TIMEOUT_MS)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

export async function callWorkersAI(
  ai: Ai,
  model: string,
  request: WorkersAIRequest,
): Promise<WorkersAIResult> {
  const payload: Record<string, unknown> = {
    messages: request.messages,
    temperature: request.temperature ?? 0.1,
    max_tokens: request.max_tokens ?? 2000,
  }

  const result = (await withTimeLimit((ai as any).run(model, payload), `Workers AI model ${model}`)) as {
    response?: string | Record<string, unknown>
    finish_reason?: string
    choices?: { message?: { content?: string | null }; finish_reason?: string }[]
    usage?: { neurons?: unknown } | null
  } | null

  // Llama models return `{ response }`; gpt-oss returns an OpenAI-style
  // chat-completions object with no `response` field. Some models also hand
  // back an already-parsed object. Normalise so callers always get text.
  const raw = result?.response
  const choice = result?.choices?.[0]
  const content = typeof raw === 'string' ? raw
    : raw ? JSON.stringify(raw)
    : choice?.message?.content ?? ''

  const reported = typeof result?.usage === 'object' ? result.usage?.neurons : undefined
  const neurons = typeof reported === 'number' ? reported : undefined
  // An empty reply was paid for too (a model can spend its whole budget on reasoning): the error says what it cost.
  if (!content) throw Object.assign(new Error(`Workers AI model ${model} returned empty response`), { neurons })
  return { content, finishReason: result?.finish_reason ?? choice?.finish_reason, neurons }
}
