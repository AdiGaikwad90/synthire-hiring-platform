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

  const result = (await (ai as any).run(model, payload)) as {
    response?: string | Record<string, unknown>
    finish_reason?: string
    choices?: { message?: { content?: string | null }; finish_reason?: string }[]
  } | null

  // Llama models return `{ response }`; gpt-oss returns an OpenAI-style
  // chat-completions object with no `response` field. Some models also hand
  // back an already-parsed object. Normalise so callers always get text.
  const raw = result?.response
  const choice = result?.choices?.[0]
  const content = typeof raw === 'string' ? raw
    : raw ? JSON.stringify(raw)
    : choice?.message?.content ?? ''

  if (!content) throw new Error(`Workers AI model ${model} returned empty response`)
  return { content, finishReason: result?.finish_reason ?? choice?.finish_reason }
}
