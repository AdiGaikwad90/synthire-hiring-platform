import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildLlmConfig, buildScoringLlmConfig } from '../../../src/services/ai/fallback'
import type { Env } from '../../../src/types/bindings'

/**
 * SYN-073. Workers AI removed `llama-3.1-8b-instruct-fp8` on 2026-11-20 while
 * it was still the primary model for parsing and questions. Every call failed
 * on it first (error 5028) and succeeded only on the fallback — so there was
 * no second model left behind the one doing the work.
 *
 * A unit test cannot ask the live catalogue what exists. It can stop the two
 * mistakes that made this dangerous: a name already known to be gone, and a
 * chain whose two models are the same one.
 */
const REMOVED = ['llama-3.1-8b-instruct-awq', 'llama-3.1-8b-instruct-fp8', 'llama-3.2-3b']

// .href: the Workers `URL` type is not the `node:url` one that fileURLToPath declares.
const root = fileURLToPath(new URL('../../../', import.meta.url).href)
const read = (file: string) => readFileSync(`${root}${file}`, 'utf8')
/** Every value a var is given in a config file — one per environment block. */
const valuesOf = (file: string, name: string) =>
  [...read(file).matchAll(new RegExp(`^${name}\\s*=\\s*"([^"]+)"`, 'gm'))].map((m) => m[1])

const VARS = ['LLM_MODEL_PRIMARY', 'LLM_MODEL_FALLBACK', 'LLM_SCORE_MODEL_PRIMARY', 'LLM_SCORE_MODEL_FALLBACK']

describe('LLM model configuration — every environment (SYN-073)', () => {
  it('sets each model in all three environments of wrangler.toml, and in the test config', () => {
    for (const name of VARS) {
      expect(valuesOf('wrangler.toml', name), name).toHaveLength(3)
      expect(valuesOf('wrangler.test.toml', name), name).toHaveLength(1)
    }
  })

  it('names no model that Workers AI has removed', () => {
    for (const file of ['wrangler.toml', 'wrangler.test.toml']) {
      for (const name of VARS) {
        for (const model of valuesOf(file, name)) {
          for (const gone of REMOVED) expect(model, `${file} ${name}`).not.toContain(gone)
        }
      }
    }
  })

  it('gives every chain two different models — a fallback equal to the primary is no fallback', () => {
    for (const file of ['wrangler.toml', 'wrangler.test.toml']) {
      const col = (name: string) => valuesOf(file, name)
      col('LLM_MODEL_PRIMARY').forEach((primary, i) => expect(col('LLM_MODEL_FALLBACK')[i], `${file} block ${i}`).not.toBe(primary))
      col('LLM_SCORE_MODEL_PRIMARY').forEach((primary, i) => expect(col('LLM_SCORE_MODEL_FALLBACK')[i], `${file} block ${i}`).not.toBe(primary))
    }
  })

  it('uses the same models in dev, staging and production', () => {
    for (const name of VARS) expect(new Set(valuesOf('wrangler.toml', name)).size, name).toBe(1)
  })
})

describe('LLM model defaults in code (SYN-073)', () => {
  it('match wrangler.toml, so an unset var cannot bring a removed model back', () => {
    const parse = buildLlmConfig({} as Env).models
    const score = buildScoringLlmConfig({} as Env).models
    expect(parse).toEqual([valuesOf('wrangler.toml', 'LLM_MODEL_PRIMARY')[0], valuesOf('wrangler.toml', 'LLM_MODEL_FALLBACK')[0]])
    expect(score).toEqual([valuesOf('wrangler.toml', 'LLM_SCORE_MODEL_PRIMARY')[0], valuesOf('wrangler.toml', 'LLM_SCORE_MODEL_FALLBACK')[0]])
  })
})

describe('queue retries (SYN-047)', () => {
  it('the code knows how many retries the queue config allows — it reports the last attempt', async () => {
    const { QUEUE_MAX_RETRIES } = await import('../../../src/queue/failures')
    const configured = [...read('wrangler.toml').matchAll(/^max_retries\s*=\s*(\d+)/gm)].map((m) => Number(m[1]))
    expect(configured).toHaveLength(3)
    for (const n of configured) expect(n).toBe(QUEUE_MAX_RETRIES)
  })
})
