import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import { emailApi } from '@/lib/api'

/** One page of the company's email log. The page on screen stays while the next one loads. */
export function useEmailLogs(params?: Record<string, string>) {
  return useQuery({ queryKey: ['email', 'logs', params], queryFn: () => emailApi.logs(params), placeholderData: keepPreviousData })
}

export function useEmailPreferences() {
  return useQuery({ queryKey: ['email', 'preferences'], queryFn: emailApi.preferences })
}

export function useUpdateEmailPreferences() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: emailApi.updatePreferences,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['email', 'preferences'] }),
  })
}
