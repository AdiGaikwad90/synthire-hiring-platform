import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * SYN-166. Who may do what is the permission map (`src/middleware/permissions.ts`),
 * asked through the guards of `src/middleware/authorize.ts`. A route or a service
 * that compares a role name, or calls one of the old role guards, makes a second
 * rule that the map, its tests and the role-scoping suite do not see.
 *
 * Limitation, pinned here rather than endorsed: the pattern catches a comparison
 * with `x.role` (either order), `switch (x.role)`, `.includes(x.role)` and the old
 * guard names. Not caught: a role destructured into a plain variable (`role === 'admin'`),
 * bracket access (`user['role'] === 'admin'`), and a call result written the other way round or in
 * `switch` / `.includes` (`'admin' === c.get('user').role`, `switch (c.get('user').role)`).
 * There is no pattern on role literals alone: `recipientRole === 'interviewer'` in the email templates is not a decision about a user's role.
 */

// .href: the Workers `URL` type is not the `node:url` one that fileURLToPath declares.
const root = fileURLToPath(new URL('../../../', import.meta.url).href)
const read = (file: string) => readFileSync(`${root}${file}`, 'utf8')

/** Every .ts file under each folder, at any depth, as a path from the backend root. */
const sourceFilesUnder = (...dirs: string[]) =>
  dirs.flatMap((dir) => {
    const files = readdirSync(`${root}${dir}`, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `${dir}/${f}`)
    // A moved folder must fail the test, not leave it passing on nothing.
    expect(files.length, `no source file found under ${dir}`).toBeGreaterThan(0)
    return files
  })

const ROLE_DECISION = /\??\.role\s*[!=]==?|[!=]==?\s*[\w.?]*\.role\b|switch\s*\(\s*[\w.?]*\.role\s*\)|\.includes\(\s*[\w.?]*\.role\s*\)|isStaff|requireRecruiter|recruiterOnly|requireAdmin/

describe('no role names in routes and services', () => {
  it('no route or service decides by a role name', () => {
    // The pattern itself still catches the shapes that were removed.
    for (const old of [
      "payload.role === 'interviewer'", "user.role !== 'admin'", 'router.use(\'*\', recruiterOnly)',
      "'admin' === user.role", "'x' !== payload.role", "user?.role === 'admin'", "user.role == 'admin'", "user.role != 'admin'", "'admin' == user.role", "'admin' === user?.role", 'switch (user?.role) {', "['admin'].includes(user?.role)", "c.get('user').role === 'admin'", 'switch (user.role) {', "['admin'].includes(actor.role)",
    ]) {
      expect(old, `the pattern must catch ${old}`).toMatch(ROLE_DECISION)
    }
    // Not a decision about a user's role.
    expect("data.recipientRole === 'interviewer'").not.toMatch(ROLE_DECISION)
    for (const file of sourceFilesUnder('src/routes', 'src/services')) {
      expect(read(file), file).not.toMatch(ROLE_DECISION)
    }
  })
})
