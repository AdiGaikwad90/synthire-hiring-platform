import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { auditApi } from '@/lib/api'
import { useReloadOnForbidden } from '@/hooks/useReloadOnForbidden'

/**
 * One page of the company's audit log, newest first (SYN-172). The page on screen stays while the next one loads.
 * Never stale: every visit asks again, so a row written since the last look is shown.
 */
export function useAuditLog(page: number) {
  const query = useQuery({ queryKey: ['audit', page], queryFn: () => auditApi.list(page), placeholderData: keepPreviousData, staleTime: 0 })
  useReloadOnForbidden(query.error)
  return query
}
