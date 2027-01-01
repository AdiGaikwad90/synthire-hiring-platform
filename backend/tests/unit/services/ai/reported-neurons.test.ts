import { describe, it, expect } from 'vitest'
import type { Ai } from '@cloudflare/workers-types'
import { callWorkersAI } from '../../../../src/services/ai/workers-ai'
import { callWithFallback } from '../../../../src/services/ai/fallback'
import { ModelsExhaustedError } from '../../../../src/types/api'
import { NEURON_COSTS, type NeuronBudget } from '../../../../src/services/budget/neurons'

/**
 * SYN-114. The ledger counted a fixed number for each call (a parse: 100),
 * while Workers AI reported 100–382 for a parse in `usage.neurons`. So the
 * daily limits let real use run past them. The ledger now counts what the
 * answer reports — also for an answer that could not be used, which is paid
 * for all the same.
 */

const req = { messages: [{ role: 'user' as const, content: 'hi' }] }
const fakeAi = (result: unknown) => ({ run: async () => result }) as unknown as Ai

describe('callWorkersAI — the Neurons the answer reports', () => {
  it('reads usage.neurons of a Llama-style answer', async () => {
    const r = await callWorkersAI(fakeAi({ response: '{"a":1}', usage: { total_tokens: 57, neurons: 236.4 } }), 'm', req)
    expect(r.neurons).toBe(236.4)
  })

  it('reads usage.neurons of a chat-completions answer', async () => {
    const r = await callWorkersAI(fakeAi({ choices: [{ message: { content: '{"a":1}' } }], usage: { neurons: 8.09 } }), 'm', req)
    expect(r.neurons).toBe(8.09)
  })

  it.each([
    ['no usage at all', { response: '{"a":1}' }],
    ['usage with no neurons (an embedding-style usage)', { response: '{"a":1}', usage: { total_tokens: 4 } }],
    ['neurons that is not a number', { response: '{"a":1}', usage: { neurons: '236' } }],
    ['usage that is not an object', { response: '{"a":1}', usage: 'none' }],
  ])('gives none for %s', async (_name, answer) => {
    expect((await callWorkersAI(fakeAi(answer), 'm', req)).neurons).toBeUndefined()
  })
})

/** An AI binding that answers each model with what `answers` holds; an Error is thrown. */
function ai(answers: Record<string, unknown>) {
  return { run: async (model: string) => { const a = answers[model]; if (a instanceof Error) throw a; return a } } as unknown as Ai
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
const config = { models: ['first', 'second'], temperature: 0.1, maxTokens: 100 }
const isOk = (parsed: unknown) => (parsed as { ok?: boolean }).ok === true
const good = (neurons?: number) => ({ response: '{"ok":true}', ...(neurons === undefined ? {} : { usage: { neurons } }) })

describe('callWithFallback — what is counted', () => {
  it('counts what the answer reports, rounded up, not the estimate', async () => {
    const { b, added } = budget()
    await callWithFallback(ai({ first: good(236.4) }), b, req.messages, isOk, 'LLM_PARSE', config)
    expect(added).toEqual([237])
  })

  it('counts the estimate when the answer reports nothing', async () => {
    const { b, added } = budget()
    await callWithFallback(ai({ first: good() }), b, req.messages, isOk, 'LLM_PARSE', config)
    expect(added).toEqual([NEURON_COSTS.LLM_PARSE])
  })

  it('counts an answer that is not JSON, and then the answer of the next model', async () => {
    const { b, added } = budget()
    const first = { response: 'Sure! Here is the resume', usage: { neurons: 120 } }
    await callWithFallback(ai({ first, second: good(90) }), b, req.messages, isOk, 'LLM_PARSE', config)
    expect(added).toEqual([120, 90])
  })

  it('counts an answer that fails the schema check', async () => {
    const { b, added } = budget()
    const first = { response: '{"ok":false}', usage: { neurons: 75.2 } }
    await callWithFallback(ai({ first, second: good(90) }), b, req.messages, isOk, 'LLM_PARSE', config)
    expect(added).toEqual([76, 90])
  })

  it('counts the estimate for an unusable answer that reports nothing', async () => {
    const { b, added } = budget()
    await callWithFallback(ai({ first: { response: 'not json' }, second: good(90) }), b, req.messages, isOk, 'LLM_CLASSIFY', config)
    expect(added).toEqual([NEURON_COSTS.LLM_CLASSIFY, 90])
  })

  it('does not count a call that gave no answer at all (an error)', async () => {
    const { b, added } = budget()
    await callWithFallback(ai({ first: new Error('5028: model not found'), second: good(90) }), b, req.messages, isOk, 'LLM_PARSE', config)
    expect(added).toEqual([90])
  })

  it('counts an empty reply that reports what it cost: a model can spend its whole budget on reasoning', async () => {
    const { b, added } = budget()
    await callWithFallback(ai({ first: { response: '', usage: { neurons: 41.5 } }, second: good(90) }), b, req.messages, isOk, 'LLM_CLASSIFY', config)
    expect(added).toEqual([42, 90])
  })

  it('does not count an empty reply that reports nothing', async () => {
    const { b, added } = budget()
    await callWithFallback(ai({ first: { response: '' }, second: good(90) }), b, req.messages, isOk, 'LLM_CLASSIFY', config)
    expect(added).toEqual([90])
  })

  it('error contract: when no model gives a usable answer it throws, and the paid answers are still counted', async () => {
    const { b, added } = budget()
    const bad = (neurons: number) => ({ response: 'no json here', usage: { neurons } })
    await expect(callWithFallback(ai({ first: bad(40), second: bad(60) }), b, req.messages, isOk, 'LLM_PARSE', config))
      .rejects.toBeInstanceOf(ModelsExhaustedError)
    expect(added).toEqual([40, 60])
  })
})
