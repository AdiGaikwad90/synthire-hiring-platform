import { candidateDisplay } from './candidate-display'

/** A "strong" score — where the score pill turns green (`components/ui/score.tsx`). */
export const STRONG_SCORE = 80

type Row = { name?: string | null; processing_status?: string | null; overall_score?: number | null }

/**
 * The dashboard's one insight: how many candidates scored STRONG_SCORE or more
 * and are still in the New stage, and who the highest are. `total` is the
 * API's count for that filter; `top` is its first rows, highest score first.
 * Null when there is nothing true to say — the card is then not shown (SYN-011).
 */
export function strongUnreviewedInsight(
  total: number | undefined,
  top: readonly Row[],
): { count: string; rest: string; detail: string } | null {
  if (total === undefined || !Number.isInteger(total) || total < 1) return null

  const named = top
    .map(candidateDisplay)
    .filter((c) => c.score !== null)
    .slice(0, 3)
    .map((c) => `${c.name} (${Math.round(c.score as number)}%)`)
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}` : named[0]

  return {
    count: `${total} candidate${total === 1 ? '' : 's'}`,
    rest: `scored ${STRONG_SCORE}% or more and ${total === 1 ? 'is' : 'are'} still waiting for review.`,
    detail: list ? `Highest: ${list}.` : '',
  }
}

/**
 * Average days from application to hire, or null when unknown. The API sends 0
 * both for "nobody hired yet" and for a same-day hire; the hired count tells
 * them apart (SYN-012).
 */
export function avgDaysToHire(
  summary: { total_hired: number; avg_time_to_hire_days: number } | null | undefined,
): number | null {
  if (!summary || summary.total_hired < 1 || !Number.isFinite(summary.avg_time_to_hire_days)) return null
  return Math.round(summary.avg_time_to_hire_days)
}

/**
 * The sidebar's AI budget meter: how much of the company's allowance for today
 * is used, and whether a resume uploaded now would wait. Null — no meter — while unknown or when the limit is switched
 * off; a bar against a limit that is not applied would mislead (SYN-014).
 */
export function aiBudgetMeter(
  usage: { used: number; limit: number; enforced: boolean; exhausted: boolean; limited_by?: string | null } | null | undefined,
): { percent: number; exhausted: boolean; limitedBy: 'company' | 'service' | null } | null {
  if (!usage || !usage.enforced) return null
  if (!Number.isFinite(usage.used) || !Number.isFinite(usage.limit) || usage.limit <= 0) return null
  const percent = Math.min(100, Math.max(0, Math.round((usage.used / usage.limit) * 100)))
  // Which limit stops a resume now: the company's own allowance, or the cap
  // every company shares — the bar is the company's, so the second needs saying (SYN-046).
  const limitedBy = usage.exhausted && (usage.limited_by === 'company' || usage.limited_by === 'service') ? usage.limited_by : null
  return { percent, exhausted: usage.exhausted, limitedBy }
}

/**
 * The "avg score" of interview feedback: the mean of the ratings given (1–5
 * stars), as a percentage. A category that is not rated — 0, null — is left
 * out; counting it as zero showed "20%" for a single 4/5 (SYN-023). Null when
 * nothing is rated: no figure, not 0%.
 */
export function ratingAveragePercent(ratings: readonly (number | null | undefined)[] | null | undefined): number | null {
  const given = (ratings ?? []).filter((r): r is number => typeof r === 'number' && r >= 1 && r <= 5)
  if (given.length === 0) return null
  return Math.round((given.reduce((sum, r) => sum + r, 0) / given.length) * 20)
}
