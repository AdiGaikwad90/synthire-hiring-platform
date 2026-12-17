import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { jobsApi } from '@/lib/api'
import { fetchAllPages } from '@/lib/paging'

export const jobKeys = {
  all: ['jobs'] as const,
  list: (params?: Record<string, string>) => ['jobs', 'list', params] as const,
  detail: (id: string) => ['jobs', id] as const,
}

/**
 * Every job, not the API's first page of 20: the candidates page, the pipeline
 * filter and the upload job picker are built from this list, so a missing job
 * hides its candidates too (SYN-070). 100 is the largest page `GET /api/jobs` accepts.
 */
export function useJobs(params?: Record<string, string>) {
  return useQuery({
    queryKey: jobKeys.list(params),
    queryFn: () => fetchAllPages((page) => jobsApi.list({ ...params, page: String(page), limit: '100' })),
  })
}

export function useJob(id: string) {
  return useQuery({ queryKey: jobKeys.detail(id), queryFn: () => jobsApi.get(id), enabled: !!id })
}

export function useCreateJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (data: unknown) => jobsApi.create(data),
    onSuccess: () => qc.invalidateQueries({ queryKey: jobKeys.all }),
  })
}

export function useUpdateJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: unknown }) => jobsApi.update(id, data),
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: jobKeys.all })
      qc.invalidateQueries({ queryKey: jobKeys.detail(id) })
    },
  })
}

/**
 * Deletes a job. The API refuses (409) while the job has candidates or failed uploads — the
 * caller shows that message. Job lists, counts and dashboard numbers follow.
 */
export function useDeleteJob() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => jobsApi.delete(id),
    // Dropped on success, not refetched: Back must not show a job that is gone.
    onSuccess: (_data, id) => qc.removeQueries({ queryKey: jobKeys.detail(id) }),
    // Also on failure: "already deleted" or "has candidates" must leave the lists showing what is there.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['jobs', 'list'] })
      qc.invalidateQueries({ queryKey: ['analytics'] })
    },
  })
}
