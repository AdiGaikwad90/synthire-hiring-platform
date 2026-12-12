import { STAGES, stageLabel } from './stages'
import { candidateDisplay } from './candidate-display'
import { sourceLabel } from './sources'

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
 * Average days from resume upload to hire, or null when unknown. The API sends 0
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

/** One row of the "Candidates by stage" chart. */
export interface StageRow {
  status: string
  label: string
  count: number
  /** Share of all candidates, ready to show: "30%", "0%", or "<1%" for a few among many. */
  share: string
  /** Bar length, 0–100, against the largest stage. */
  width: number
  /** A detail line under the bar (SYN-041); none for the stage chart. */
  note?: string
}

/** A count's share of a total, ready to show: "30%", "0%", or "<1%" for a few among many. */
const shareText = (count: number, total: number) => {
  const percent = Math.round((count / total) * 100)
  return count > 0 && percent === 0 ? '<1%' : `${percent}%`
}

/**
 * The stage chart's rows: every stage in pipeline order (an empty one included,
 * so the picture keeps its shape), then any stage this build does not know.
 * Empty when there is no candidate at all.
 *
 * The API sends one count per stage, largest first — where candidates are now.
 * Nothing records which stages a candidate went through, so a "conversion"
 * between rows cannot be worked out and is not shown (SYN-075).
 */
export function stageBreakdown(rows: readonly { status: string; count: number }[] | null | undefined): StageRow[] {
  const counts = new Map<string, number>()
  for (const r of rows ?? []) {
    if (typeof r?.status !== 'string' || !r.status || !Number.isInteger(r.count) || r.count < 1) continue
    counts.set(r.status, (counts.get(r.status) ?? 0) + r.count)
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0)
  if (total === 0) return []
  const max = Math.max(...counts.values())
  const known: readonly string[] = STAGES
  return [...STAGES, ...[...counts.keys()].filter((s) => !known.includes(s))].map((status) => {
    const count = counts.get(status) ?? 0
    return { status, label: stageLabel(status), count, share: shareText(count, total), width: (count / max) * 100 }
  })
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

/** "2026-11" → "Nov 2026". Anything that is not a YYYY-MM month is returned as it came. */
export function monthLabel(month: string): string {
  const m = typeof month === 'string' ? MONTH.exec(month) : null
  if (!m) return month ?? ''
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/**
 * The newest month of the time-to-hire trend, for the figure beside the chart.
 * Found by its month, not by its place in the list, and kept when it averages
 * 0 days — the figure used to be the oldest month's, unlabelled, and hidden at 0
 * (SYN-075). Null when there is no usable point.
 */
export function latestTrendPoint(points: readonly { month: string; avg_days: number }[] | null | undefined): { days: number; month: string } | null {
  let newest: { month: string; avg_days: number } | null = null
  for (const point of points ?? []) {
    if (typeof point?.month !== 'string' || !MONTH.test(point.month) || !Number.isFinite(point.avg_days)) continue
    if (!newest || point.month > newest.month) newest = point
  }
  return newest && { days: newest.avg_days, month: monthLabel(newest.month) }
}


/**
 * The Analytics "Source effectiveness" bars (SYN-041), from
 * `GET /api/analytics/sources`: one per source, its length against the
 * largest, its share of all candidates, and the hires and average score in
 * its note. A row that is not a positive count is left out.
 */
export function sourceBreakdown(
  rows: readonly { source: string | null; candidates: number; hired: number; avg_score: number | null }[] | null | undefined,
): StageRow[] {
  const ok = (rows ?? []).filter((r) => Number.isInteger(r?.candidates) && r.candidates > 0)
  const total = ok.reduce((sum, r) => sum + r.candidates, 0)
  const max = Math.max(0, ...ok.map((r) => r.candidates))
  return ok.map((r) => ({
    status: r.source ?? '',
    label: sourceLabel(r.source),
    note: [r.hired > 0 ? `${r.hired} hired` : null, typeof r.avg_score === 'number' ? `avg score ${Math.round(r.avg_score)}` : null]
      .filter(Boolean).join(' · ') || undefined,
    count: r.candidates,
    share: shareText(r.candidates, total),
    width: (r.candidates / max) * 100,
  }))
}

/**
 * The Analytics "Round pass rate" bars (SYN-041), from `GET /api/analytics/rounds`:
 * per round, the share of its feedback that recommends hiring — the bar and the
 * figure — with "n of m recommend hiring" in the note. A row that does not add up is left out.
 */
export function roundPassRates(
  rows: readonly { round_id: string | null; round: string | null; feedback: number; recommended: number }[] | null | undefined,
): StageRow[] {
  return (rows ?? [])
    .filter((r) => Number.isInteger(r?.feedback) && r.feedback > 0 && Number.isInteger(r.recommended) && r.recommended >= 0 && r.recommended <= r.feedback)
    .map((r) => ({
      status: r.round_id ?? '',
      label: r.round ?? 'No round set',
      note: `${r.recommended} of ${r.feedback} recommend hiring`,
      count: r.feedback,
      share: `${Math.round((r.recommended / r.feedback) * 100)}%`,
      width: (r.recommended / r.feedback) * 100,
    }))
}
