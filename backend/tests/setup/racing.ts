import { env } from 'cloudflare:test'
import type { D1PreparedStatement } from '@cloudflare/workers-types'
import type { Env } from '../../src/types/bindings'

/**
 * The test database, with `before()` run once just ahead of the request's first
 * `batch`: a change that lands between what a route read and what it writes.
 * Pass the result as the env override of the request.
 */
export function racing(before: () => Promise<unknown>): Partial<Env> {
  let done = false
  return {
    DB: new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            if (!done) { done = true; await before() }
            return target.batch(statements)
          }
        }
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      },
    }),
  } as Partial<Env>
}
