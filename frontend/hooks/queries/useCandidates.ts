import * as React from 'react'
import { candidatePollInterval, candidateListPollInterval } from '@/lib/scoring'
import { checkUploads, nextUploadCheck, restartChecks, NO_UPLOAD_PROGRESS, type UploadProgress } from '@/lib/upload-status'
import { useQuery, useMutation, useQueryClient, keepPreviousData, type QueryClient } from '@tanstack/react-query'
import { candidatesApi } from '@/lib/api'
import { fetchAllPages } from '@/lib/paging'
import { jobKeys } from './useJobs'

export const candidateKeys = {
  all: ['candidates'] as const,
  lists: ['candidates', 'list'] as const,
  list: (params?: Record<string, string>) => ['candidates', 'list', params] as const,
  detail: (id: string) => ['candidates', id] as const,
}

/**
 * Everything a new or newly processed candidate changes: candidate lists (and
 * the sidebar count read from them), the per-job candidate counts, and the
 * dashboard numbers. Overlapping calls are merged by React Query.
 */
function invalidateCandidateViews(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: candidateKeys.lists })
  qc.invalidateQueries({ queryKey: jobKeys.all })
  qc.invalidateQueries({ queryKey: ['analytics'] })
}

export function useCandidates(params?: Record<string, string>) {
  return useQuery({
    queryKey: candidateKeys.list(params),
    queryFn: () => candidatesApi.list(params),
    // Stays live while anything listed is still being processed (SYN-005).
    refetchInterval: (query) => candidateListPollInterval(query.state.data?.items),
  })
}

/** The largest page `GET /api/candidates` accepts (`listCandidatesSchema`, backend). */
const CANDIDATES_PAGE_SIZE = '200'

/**
 * Every candidate that matches, not one page of them — for a screen that
 * lists, counts, sorts or searches candidates (SYN-070). `useCandidates()`
 * stays for a total or a "top few".
 */
export function useAllCandidates(params?: Record<string, string>) {
  return useQuery({
    queryKey: [...candidateKeys.list(params), 'all'] as const,
    queryFn: () => fetchAllPages((page) =>
      candidatesApi.list({ ...params, page: String(page), limit: CANDIDATES_PAGE_SIZE })),
    refetchInterval: (query) => candidateListPollInterval(query.state.data?.items),
  })
}

/** How many matches the command palette asks for; the response's total says how many there are. */
export const CANDIDATE_SEARCH_LIMIT = 8

/**
 * Candidates whose name or email contains the term, searched by the API across
 * the whole company (SYN-022). Idle for an empty term. The last answer stays on
 * screen while the next one loads, so the list does not blink between keys.
 */
export function useCandidateSearch(term: string) {
  const params = { search: term, limit: String(CANDIDATE_SEARCH_LIMIT) }
  return useQuery({
    queryKey: candidateKeys.list(params),
    queryFn: () => candidatesApi.list(params),
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
    // Offline, a query is paused by default: neither loading nor failed, so the
    // palette showed the last term's rows as this term's answer. Always try —
    // an offline search then fails, and says so.
    networkMode: 'always',
  })
}

/** Uploads one resume. The new candidate shows up in lists straight away, as "processing". */
export function useUploadResume() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ file, jobId, source }: { file: File; jobId: string; source?: string }) => candidatesApi.upload(file, jobId, source),
    onSuccess: () => invalidateCandidateViews(qc),
  })
}

/**
 * Follows a batch of uploads until every file is processed or has failed —
 * and refreshes lists and counts every time one settles. One request a check,
 * however many files (SYN-139): it asks only about the files still in
 * progress, less often once the batch stands still, and not at all after 30
 * more minutes in which nothing moved (SYN-115). A check that fails counts as
 * one in which nothing moved. Polling is React Query's, so it stops when the
 * caller unmounts.
 *
 * One query for the life of the caller: the ids change as uploads are
 * accepted, and the answers add up in its data. Returns the last answer per
 * candidate id and the count of checks in a row in which nothing moved. The
 * rules are checkUploads() and nextUploadCheck() in lib/upload-status.ts; this
 * only joins them to React Query.
 */
export function useUploadProgress(candidateIds: string[]): UploadProgress {
  const qc = useQueryClient()
  const id = React.useId()
  const queryKey = React.useMemo(() => ['upload-progress', id], [id])
  // Read by the next check, so an upload accepted meanwhile is asked about too.
  const ids = React.useRef(candidateIds)
  React.useEffect(() => { ids.current = candidateIds })
  // An upload accepted now is a move: a batch that slowed down or stopped is checked again.
  React.useEffect(() => { qc.setQueryData<UploadProgress>(queryKey, restartChecks) }, [candidateIds.length, qc, queryKey])

  const { data: progress = NO_UPLOAD_PROGRESS } = useQuery({
    queryKey,
    enabled: candidateIds.length > 0,
    queryFn: () => checkUploads(() => qc.getQueryData<UploadProgress>(queryKey) ?? NO_UPLOAD_PROGRESS, ids.current, candidatesApi.processing),
    refetchInterval: (query) => nextUploadCheck(ids.current, query.state.data),
  })

  const settled = Object.values(progress.byId).filter((c) => candidatePollInterval(c.processing_status) === false).length
  React.useEffect(() => {
    if (settled > 0) invalidateCandidateViews(qc)
  }, [settled, qc])

  return progress
}

/** Removes a candidate or a failed upload, with its stored file. Lists and counts follow. */
export function useDeleteCandidate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => candidatesApi.delete(id),
    // Also on failure: "already removed" must leave the screen showing what is really there.
    // The candidate's interviews go with it, so interview lists and counts follow too.
    onSettled: (_data, _err, id) => {
      // Dropped, not refetched: Back must not show a candidate that is gone.
      qc.removeQueries({ queryKey: candidateKeys.detail(id) })
      invalidateCandidateViews(qc)
      qc.invalidateQueries({ queryKey: ['interviews'] })
    },
  })
}

/** "Add anyway": sends a refused upload on to processing; it leaves the failed list and shows as processing. */
export function useAddAnyway() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => candidatesApi.addAnyway(id),
    onSettled: (_data, _err, id) => {
      qc.invalidateQueries({ queryKey: candidateKeys.detail(id) })
      invalidateCandidateViews(qc)
    },
  })
}

export function useCandidate(id: string) {
  return useQuery({
    queryKey: candidateKeys.detail(id),
    queryFn: () => candidatesApi.get(id),
    enabled: !!id,
    // Keeps the page live while parsing/scoring runs in the background.
    refetchInterval: (query) => candidatePollInterval(query.state.data?.processing_status),
  })
}

export function useUpdateCandidateStage() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => candidatesApi.update(id, { status }),
    onMutate: async ({ id, status }) => {
      // Optimistic update
      await qc.cancelQueries({ queryKey: candidateKeys.all })
      const prev = qc.getQueriesData({ queryKey: candidateKeys.all })
      qc.setQueriesData({ queryKey: candidateKeys.all }, (old: unknown) => {
        if (!old || typeof old !== 'object') return old
        const data = old as { items?: unknown[] }
        if (!data.items) return old
        return { ...data, items: data.items.map((c: unknown) => {
          const candidate = c as { id: string }
          return candidate.id === id ? { ...candidate, status } : candidate
        })}
      })
      return { prev }
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) ctx.prev.forEach(([key, val]) => qc.setQueryData(key, val))
    },
    onSettled: () => qc.invalidateQueries({ queryKey: candidateKeys.all }),
  })
}


export function useInterviewQuestions(candidateId: string) {
  return useQuery({
    queryKey: ['candidates', candidateId, 'questions'],
    queryFn: () => candidatesApi.generateQuestions(candidateId),
    enabled: false, // only fetch on demand
    staleTime: 7 * 24 * 60 * 60 * 1000, // 7 days — matches backend KV cache
    gcTime: 7 * 24 * 60 * 60 * 1000,
  })
}

export function useGenerateQuestions(candidateId: string) {
  return useMutation({
    // { regenerate: true } replaces the cached answer; without it the API serves its cache.
    mutationFn: (opts: { regenerate?: boolean } = {}) => candidatesApi.generateQuestions(candidateId, !!opts.regenerate),
  })
}
