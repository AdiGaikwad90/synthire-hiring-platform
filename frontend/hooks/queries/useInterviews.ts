import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { interviewsApi, ApiInterviewFeedback, ApiError } from '@/lib/api'
import { fetchAllPages } from '@/lib/paging'
import { candidateKeys } from './useCandidates'

export const interviewKeys = {
  all: ['interviews'] as const,
  list: (params?: Record<string, string>) => ['interviews', 'list', params] as const,
  detail: (id: string) => ['interviews', id] as const,
}

export function useInterviews(params?: Record<string, string>) {
  return useQuery({ queryKey: interviewKeys.list(params), queryFn: () => interviewsApi.list(params) })
}

/**
 * Every interview the user may see, not one page of 20 — for a screen that
 * sorts them into today / upcoming / overdue / past (SYN-072). `useInterviews()`
 * stays for a total. 100 is the largest page `GET /api/interviews` accepts.
 * `enabled: false` sends nothing (a date range the API would refuse, SYN-055).
 */
export function useAllInterviews(params?: Record<string, string>, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: [...interviewKeys.list(params), 'all'] as const,
    queryFn: () => fetchAllPages((page) => interviewsApi.list({ ...params, page: String(page), limit: '100' })),
  })
}

export function useInterview(id: string) {
  return useQuery({ queryKey: interviewKeys.detail(id), queryFn: () => interviewsApi.get(id), enabled: !!id })
}

/**
 * Scheduling an interview and sending its feedback move the candidate's stage
 * on the server (SYN-034), so the pipeline, the candidate lists and pages, and
 * the dashboard's stage counts are read again too.
 */
function invalidateCandidateStage(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: candidateKeys.all })
  qc.invalidateQueries({ queryKey: ['analytics'] })
}

export function useScheduleInterview() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (data: unknown) => interviewsApi.create(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: interviewKeys.all })
      invalidateCandidateStage(qc)
    },
  })
}

/**
 * Cancel or move an interview (SYN-110). The lists, the counts and the
 * interview itself are read again; the candidate's stage does not change.
 */
export function useCancelInterview(interviewId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => interviewsApi.cancel(interviewId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: interviewKeys.all }); qc.invalidateQueries({ queryKey: ['analytics'] }) },
  })
}

export function useRescheduleInterview(interviewId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (data: { scheduled_at: string; timezone?: string; duration_minutes?: number }) => interviewsApi.reschedule(interviewId, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: interviewKeys.all }),
  })
}

/** Names another interviewer for a scheduled interview. The lists and the team's interview counts are read again. */
export function useAssignInterviewer(interviewId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (interviewerId: string) => interviewsApi.assign(interviewId, interviewerId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: interviewKeys.all }); qc.invalidateQueries({ queryKey: ['team'] }) },
  })
}

export function useInterviewFeedback(interviewId: string) {
  return useQuery({
    queryKey: ['interviews', interviewId, 'feedback'],
    queryFn: () => interviewsApi.getFeedback(interviewId),
    enabled: !!interviewId,
  })
}

export function useSubmitFeedback(interviewId: string) {
  const qc = useQueryClient()
  const refresh = () => {
    qc.invalidateQueries({ queryKey: interviewKeys.all })
    qc.invalidateQueries({ queryKey: interviewKeys.detail(interviewId) })
    qc.invalidateQueries({ queryKey: ['interviews', interviewId, 'feedback'] })
    invalidateCandidateStage(qc)
  }
  return useMutation({
    mutationFn: (data: unknown) => interviewsApi.submitFeedback(interviewId, data),
    onSuccess: refresh,
    // 409: this person's feedback is already saved (a second tab, an old page) —
    // re-read it so the page shows the feedback that was sent (SYN-090).
    onError: (err) => { if (err instanceof ApiError && err.status === 409) refresh() },
  })
}
