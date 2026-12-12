import { useQuery } from '@tanstack/react-query'
import { analyticsApi } from '@/lib/api'

export function useFunnel() {
  return useQuery({ queryKey: ['analytics', 'funnel'], queryFn: analyticsApi.funnel })
}

export function useTimeToHire() {
  return useQuery({ queryKey: ['analytics', 'time-to-hire'], queryFn: analyticsApi.timeToHire })
}

export function useAnalyticsSummary() {
  return useQuery({ queryKey: ['analytics', 'summary'], queryFn: analyticsApi.summary })
}

export function useActivity() {
  return useQuery({ queryKey: ['analytics', 'activity'], queryFn: analyticsApi.activity, refetchInterval: 30_000 })
}

export function useSources() {
  return useQuery({ queryKey: ['analytics', 'sources'], queryFn: analyticsApi.sources })
}

export function useRoundPassRates() {
  return useQuery({ queryKey: ['analytics', 'rounds'], queryFn: analyticsApi.rounds })
}

export function useEmailStats() {
  return useQuery({ queryKey: ['analytics', 'email-stats'], queryFn: analyticsApi.emailStats })
}

/**
 * Today's AI usage for the sidebar meter. Re-checked every 5 minutes, when the
 * window regains focus, and with every other ['analytics'] query — which the
 * upload dialog invalidates each time a resume finishes processing.
 */
export function useAiUsage(enabled = true) {
  return useQuery({ queryKey: ['analytics', 'ai-usage'], queryFn: analyticsApi.aiUsage, refetchInterval: 5 * 60_000, enabled })
}
