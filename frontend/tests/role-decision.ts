/**
 * Shared by the tests that read the source for a comparison of a user's role.
 * Same pattern as backend/tests/unit/middleware/no-role-names.test.ts (without its guard names).
 */
export const ROLE_DECISION = /\??\.role\s*[!=]==?|[!=]==?\s*[\w.?]*\.role\b|switch\s*\(\s*[\w.?]*\.role\s*\)|\.includes\(\s*[\w.?]*\.role\s*\)/
