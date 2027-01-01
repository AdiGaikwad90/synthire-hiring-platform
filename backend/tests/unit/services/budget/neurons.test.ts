import { describe, it, expect } from 'vitest'
import {
  checkNeuronBudget,
  deductNeurons,
  getNeuronUsage,
  NEURONS_PER_RESUME,
  buildNeuronLimitConfig,
  NEURON_COSTS,
  MAX_REPORTED_NEURONS,
  NeuronBudgetError,
  type NeuronLedger,
  type NeuronLimitConfig,
} from '../../../../src/services/budget/neurons'
import { AppError } from '../../../../src/types/api'
import type { Env } from '../../../../src/types/bindings'

const TODAY = new Date().toISOString().slice(0, 10)
const ME = 'co_me'
const OTHER = 'co_other'

/** An in-memory ledger: what the D1 one does, without a database. */
function ledger(seed: Record<string, number> = {}, day = TODAY) {
  const rows = new Map<string, number>(Object.entries(seed).map(([company, n]) => [`${day}|${company}`, n]))
  const l: NeuronLedger = {
    read: async (d, companyId) => {
      let total = 0
      for (const [key, n] of rows) if (key.startsWith(`${d}|`)) total += n
      return { company: rows.get(`${d}|${companyId}`) ?? 0, total }
    },
    add: async (d, companyId, n) => void rows.set(`${d}|${companyId}`, (rows.get(`${d}|${companyId}`) ?? 0) + n),
  }
  return { ledger: l, rows }
}

const CONFIG: NeuronLimitConfig = { enabled: true, dailyLimit: 10000, companyDailyLimit: 5000 }
const budget = (seed: Record<string, number> = {}, config: Partial<NeuronLimitConfig> = {}, companyId = ME) =>
  ({ ...ledger(seed), companyId, config: { ...CONFIG, ...config } })

describe('buildNeuronLimitConfig', () => {
  it('defaults to enabled, a 10000 service limit and half of it for one company', () => {
    expect(buildNeuronLimitConfig({} as Env)).toEqual({ enabled: true, dailyLimit: 10000, companyDailyLimit: 5000 })
  })

  it('reads both limits from the environment', () => {
    expect(buildNeuronLimitConfig({ NEURONS_DAILY_LIMIT: '8000', NEURONS_COMPANY_DAILY_LIMIT: '1000' } as Env))
      .toMatchObject({ dailyLimit: 8000, companyDailyLimit: 1000 })
  })

  // A company can never be allowed more than the whole service has.
  it('boundaries: a company limit above the service limit is the service limit', () => {
    expect(buildNeuronLimitConfig({ NEURONS_DAILY_LIMIT: '1000', NEURONS_COMPANY_DAILY_LIMIT: '9000' } as Env).companyDailyLimit).toBe(1000)
    expect(buildNeuronLimitConfig({ NEURONS_DAILY_LIMIT: '1000', NEURONS_COMPANY_DAILY_LIMIT: '1000' } as Env).companyDailyLimit).toBe(1000)
  })

  it('invalid input: a company limit that is not a whole number falls back to half the service limit', () => {
    for (const bad of ['', 'abc', '-5', 'NaN', '12.5', '1e3']) {
      expect(buildNeuronLimitConfig({ NEURONS_DAILY_LIMIT: '3000', NEURONS_COMPANY_DAILY_LIMIT: bad } as Env).companyDailyLimit, `"${bad}"`).toBe(1500)
    }
  })

  it('invalid input: a service limit that is not a whole number is the default, never "unlimited"', () => {
    for (const bad of ['abc', '-1', '', '10k']) {
      expect(buildNeuronLimitConfig({ NEURONS_DAILY_LIMIT: bad } as Env), `"${bad}"`).toMatchObject({ dailyLimit: 10000, companyDailyLimit: 5000 })
    }
  })

  // "0" is how an operator stops all AI. It must not quietly become the default.
  it('boundaries: a limit of 0 is honoured — it stops every call', async () => {
    const frozen = buildNeuronLimitConfig({ NEURONS_DAILY_LIMIT: '0' } as Env)
    expect(frozen).toMatchObject({ dailyLimit: 0, companyDailyLimit: 0 })
    await expect(checkNeuronBudget(budget({}, frozen), 'EMBEDDING')).rejects.toBeInstanceOf(NeuronBudgetError)

    const oneCompanyFrozen = buildNeuronLimitConfig({ NEURONS_DAILY_LIMIT: '10000', NEURONS_COMPANY_DAILY_LIMIT: '0' } as Env)
    expect(oneCompanyFrozen.companyDailyLimit).toBe(0)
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

describe('checkNeuronBudget — one company\'s allowance (SYN-046)', () => {
  it('happy path: allows a call when the company and the service are both under their limits', async () => {
    await expect(checkNeuronBudget(budget({ [ME]: 0 }), 'LLM_PARSE')).resolves.toBeUndefined()
  })

  it('refuses a company that has used its own allowance, although the service has plenty left', async () => {
    const err = await checkNeuronBudget(budget({ [ME]: 4950 }), 'LLM_PARSE').catch((e) => e)
    expect(err).toBeInstanceOf(NeuronBudgetError)
    expect(err.statusCode).toBe(503)
    expect(err.scope).toBe('company')
    expect(err.message).toMatch(/your company/i)
    expect(err.message).toContain('4950/5000')
  })

  // The point of the issue: one company's bulk upload used to stop everyone.
  it('does not refuse a company because ANOTHER company used its allowance', async () => {
    await expect(checkNeuronBudget(budget({ [OTHER]: 5000 }), 'LLM_SCORE')).resolves.toBeUndefined()
  })

  it('boundaries: exactly reaching the company limit is allowed, one more is not', async () => {
    const under = 5000 - NEURON_COSTS.LLM_PARSE
    await expect(checkNeuronBudget(budget({ [ME]: under }), 'LLM_PARSE')).resolves.toBeUndefined()
    await expect(checkNeuronBudget(budget({ [ME]: under + 1 }), 'LLM_PARSE')).rejects.toMatchObject({ scope: 'company' })
  })

  it('empty: no usage row at all is zero, not NaN', async () => {
    await expect(checkNeuronBudget(budget({}, { companyDailyLimit: 200, dailyLimit: 200 }), 'LLM_SCORE')).resolves.toBeUndefined()
  })

  it('counts only today: yesterday\'s usage does not hold a company back', async () => {
    const b = { ...ledger({ [ME]: 5000 }, '2020-01-01'), companyId: ME, config: CONFIG }
    await expect(checkNeuronBudget(b, 'LLM_PARSE')).resolves.toBeUndefined()
  })
})

describe('checkNeuronBudget — the service-wide cap still holds', () => {
  it('refuses every company once all companies together have used the service limit', async () => {
    const err = await checkNeuronBudget(budget({ [OTHER]: 5000, co_third: 4950 }), 'LLM_PARSE').catch((e) => e)
    expect(err).toBeInstanceOf(NeuronBudgetError)
    expect(err.scope).toBe('service')
    expect(err.message).not.toMatch(/your company/i)
    // The total is every company's usage together: a company is not told it.
    expect(err.message).not.toMatch(/9950|10000/)
  })

  it('boundaries: exactly reaching the service limit is allowed, one more is not', async () => {
    const under = 10000 - NEURON_COSTS.LLM_PARSE
    await expect(checkNeuronBudget(budget({ [OTHER]: under }), 'LLM_PARSE')).resolves.toBeUndefined()
    await expect(checkNeuronBudget(budget({ [OTHER]: under + 1 }), 'LLM_PARSE')).rejects.toMatchObject({ scope: 'service' })
  })

  it('names the company limit when both are reached — that is the one this company can do nothing about waiting for others', async () => {
    await expect(checkNeuronBudget(budget({ [ME]: 5000, [OTHER]: 5000 }), 'LLM_PARSE')).rejects.toMatchObject({ scope: 'company' })
  })

  it('does NOT throw when the kill switch is off, even far past both limits', async () => {
    await expect(checkNeuronBudget(budget({ [ME]: 999999 }, { enabled: false }), 'LLM_PARSE')).resolves.toBeUndefined()
  })
})

describe('checkNeuronBudget — error contract', () => {
  it('throws NeuronBudgetError (still an AppError 503) carrying seconds until the reset', async () => {
    const err = await checkNeuronBudget(budget({ [ME]: 5000 }), 'LLM_SCORE').catch((e) => e)
    expect(err).toBeInstanceOf(NeuronBudgetError)
    expect(err).toBeInstanceOf(AppError)
    expect(err.statusCode).toBe(503)
    expect(err.resetInSeconds).toBeGreaterThan(0)
    expect(err.resetInSeconds).toBeLessThanOrEqual(86400)
  })
})

describe('deductNeurons', () => {
  it('adds the cost to this company\'s count for today, and to nobody else\'s', async () => {
    const b = budget({ [ME]: 500, [OTHER]: 70 })
    await deductNeurons(b, 'LLM_SCORE')
    expect(b.rows.get(`${TODAY}|${ME}`)).toBe(500 + NEURON_COSTS.LLM_SCORE)
    expect(b.rows.get(`${TODAY}|${OTHER}`)).toBe(70)
  })

  it('keeps counting while the kill switch is off, so usage stays observable', async () => {
    const b = budget({ [ME]: 500 }, { enabled: false })
    await deductNeurons(b, 'LLM_SCORE')
    expect(b.rows.get(`${TODAY}|${ME}`)).toBe(500 + NEURON_COSTS.LLM_SCORE)
  })

  // The call is paid for and its answer is good. A count that cannot be written
  // used to look like a failed model: the next model was called, and paid for.
  it('error contract: never throws when the count cannot be written', async () => {
    const failing: NeuronLedger = { read: async () => ({ company: 0, total: 0 }), add: async () => { throw new Error('D1 is down') } }
    await expect(deductNeurons({ ledger: failing, companyId: ME, config: CONFIG }, 'LLM_SCORE')).resolves.toBeUndefined()
  })
})

// SYN-114: the count is what Workers AI reports for the call, when it reports a
// number that can be one. A fixed estimate stands in only when it does not.
describe('deductNeurons — what Workers AI reports', () => {
  const counted = async (reported: unknown) => {
    const b = budget()
    await deductNeurons(b, 'LLM_PARSE', reported as number | undefined)
    return b.rows.get(`${TODAY}|${ME}`)
  }

  it('happy path: counts the reported number, not the estimate', async () => {
    expect(await counted(237)).toBe(237)
  })

  it('rounds a fraction up: the ledger holds whole numbers and must not count less than was spent', async () => {
    expect(await counted(236.4)).toBe(237)
    expect(await counted(0.2)).toBe(1)
  })

  it('boundaries: the largest number it takes is counted, one more is not', async () => {
    expect(await counted(MAX_REPORTED_NEURONS)).toBe(MAX_REPORTED_NEURONS)
    expect(await counted(MAX_REPORTED_NEURONS + 1)).toBe(NEURON_COSTS.LLM_PARSE)
  })

  it('empty: counts the estimate when nothing is reported', async () => {
    expect(await counted(undefined)).toBe(NEURON_COSTS.LLM_PARSE)
  })

  it.each([0, -5, NaN, Infinity, -Infinity, '237', null, {}])('invalid input: counts the estimate for %s', async (reported) => {
    expect(await counted(reported)).toBe(NEURON_COSTS.LLM_PARSE)
  })

  it('error contract: still never throws when the count cannot be written', async () => {
    const broken = { ...budget(), ledger: { read: async () => ({ company: 0, total: 0 }), add: async () => { throw new Error('D1 is down') } } }
    await expect(deductNeurons(broken, 'LLM_PARSE', 237)).resolves.toBeUndefined()
  })
})

/**
 * SYN-014. The sidebar showed "3,412 / 5,000 left" for every account. This is
 * the real figure behind it. Since SYN-046 it is the viewer's company's count
 * against the company's allowance.
 */
describe('getNeuronUsage — happy path', () => {
  it("reports the company's count against its allowance, and when the day resets", async () => {
    const usage = await getNeuronUsage(ledger({ [ME]: 3200, [OTHER]: 900 }).ledger, ME, CONFIG)
    expect(usage).toMatchObject({ used: 3200, limit: 5000, enforced: true, exhausted: false, limited_by: null })
    const reset = new Date(usage.resets_at)
    expect([reset.getUTCHours(), reset.getUTCMinutes(), reset.getUTCSeconds()]).toEqual([0, 0, 0])
    expect(reset.getTime()).toBeGreaterThan(Date.now())
    expect(reset.getTime() - Date.now()).toBeLessThanOrEqual(86400_000)
  })
})

describe('getNeuronUsage — positive variants', () => {
  it('says so when the limit is switched off — usage is still counted', async () => {
    const usage = await getNeuronUsage(ledger({ [ME]: 800 }).ledger, ME, { ...CONFIG, enabled: false })
    expect(usage).toMatchObject({ used: 800, enforced: false, exhausted: false, limited_by: null })
  })

  it('reads what deductNeurons wrote', async () => {
    const b = budget()
    await deductNeurons(b, 'LLM_PARSE')
    await deductNeurons(b, 'EMBEDDING')
    expect((await getNeuronUsage(b.ledger, ME, CONFIG)).used).toBe(NEURON_COSTS.LLM_PARSE + NEURON_COSTS.EMBEDDING)
  })

  it('does not show one company another company\'s usage', async () => {
    expect((await getNeuronUsage(ledger({ [OTHER]: 4000 }).ledger, ME, CONFIG)).used).toBe(0)
  })
})

describe('getNeuronUsage — boundaries', () => {
  it('reports usage above the allowance as it is — the caller decides how to show it', async () => {
    expect((await getNeuronUsage(ledger({ [ME]: 6200 }).ledger, ME, CONFIG)).used).toBe(6200)
  })

  it("ignores another day's count", async () => {
    expect((await getNeuronUsage(ledger({ [ME]: 4999 }, '2020-01-01').ledger, ME, CONFIG)).used).toBe(0)
  })
})

describe('getNeuronUsage — exhausted', () => {
  it('costs one resume what the pipeline spends on it', () => {
    expect(NEURONS_PER_RESUME).toBe(NEURON_COSTS.LLM_CLASSIFY + NEURON_COSTS.LLM_PARSE + 2 * NEURON_COSTS.EMBEDDING + NEURON_COSTS.LLM_SCORE)
  })

  it('is false while one more resume still fits, exactly up to the company allowance', async () => {
    const usage = await getNeuronUsage(ledger({ [ME]: 5000 - NEURONS_PER_RESUME }).ledger, ME, CONFIG)
    expect(usage).toMatchObject({ exhausted: false, limited_by: null })
  })

  it('is true, limited by the company, as soon as one more resume would not fit its allowance', async () => {
    const usage = await getNeuronUsage(ledger({ [ME]: 5000 - NEURONS_PER_RESUME + 1 }).ledger, ME, CONFIG)
    expect(usage).toMatchObject({ exhausted: true, limited_by: 'company' })
  })

  it('is true, limited by the service, when the company has room but all companies together do not', async () => {
    const usage = await getNeuronUsage(ledger({ [ME]: 100, [OTHER]: 5000, co_third: 4800 }).ledger, ME, CONFIG)
    expect(usage).toMatchObject({ used: 100, exhausted: true, limited_by: 'service' })
  })

  it('agrees with what the budget checks do to a resume, at the boundary', async () => {
    // Everything one resume spends, checked the way the pipeline checks it.
    const fits = async (start: number) => {
      const b = budget({ [ME]: start })
      try {
        for (const op of ['LLM_CLASSIFY', 'LLM_PARSE', 'EMBEDDING', 'EMBEDDING', 'LLM_SCORE'] as const) {
          await checkNeuronBudget(b, op)
          await deductNeurons(b, op)
        }
        return true
      } catch { return false }
    }
    for (const start of [5000 - NEURONS_PER_RESUME, 5000 - NEURONS_PER_RESUME + 1]) {
      const usage = await getNeuronUsage(ledger({ [ME]: start }).ledger, ME, CONFIG)
      expect(usage.exhausted, `at ${start}`).toBe(!(await fits(start)))
    }
  })

  it('is never true when the limit is switched off', async () => {
    const usage = await getNeuronUsage(ledger({ [ME]: 999999 }).ledger, ME, { ...CONFIG, enabled: false })
    expect(usage).toMatchObject({ exhausted: false, limited_by: null })
  })
})

describe('getNeuronUsage — empty and invalid input', () => {
  it('is 0 when nothing was spent today', async () => {
    expect((await getNeuronUsage(ledger().ledger, ME, CONFIG)).used).toBe(0)
  })

  it('is 0, not NaN, when the ledger answers something that is not a number', async () => {
    const broken: NeuronLedger = { read: async () => ({ company: Number.NaN, total: Number('x') }), add: async () => {} }
    const usage = await getNeuronUsage(broken, ME, CONFIG)
    expect(usage).toMatchObject({ used: 0, exhausted: false })
    await expect(checkNeuronBudget({ ledger: broken, companyId: ME, config: CONFIG }, 'LLM_PARSE')).resolves.toBeUndefined()
  })
})
