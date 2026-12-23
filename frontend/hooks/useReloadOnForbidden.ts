import * as React from 'react'
import { useAuth } from '@/context/AuthContext'
import { isForbidden } from '@/lib/api'

/**
 * A 403 can mean the user's role changed while the page was open. Re-reads the user, so the tabs
 * and controls follow the stored role. Pass a query's `error` to do it when one arrives; the
 * function returned does the same for a mutation's `onError`.
 */
export function useReloadOnForbidden(error?: unknown): (e: unknown) => void {
  const { reloadUser } = useAuth()
  const reload = React.useCallback((e: unknown) => { if (isForbidden(e)) reloadUser() }, [reloadUser])
  React.useEffect(() => { reload(error) }, [error, reload])
  return reload
}
