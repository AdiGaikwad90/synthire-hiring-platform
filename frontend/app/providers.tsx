"use client"
import * as React from "react"
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { ReactQueryDevtools } from "@tanstack/react-query-devtools"
import { ToastProvider } from "@/components/ui/toast"
import { AuthProvider, useAuth } from "@/context/AuthContext"
import { initErrorReporting, reportError, setReportingUser } from "@/lib/report-browser"

// Before the first render, so an error during it is reported (SYN-095).
initErrorReporting()

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
  // A failed query or mutation is shown by its screen, so nothing else sees it.
  // Answers from the API are dropped by the reporter; the rest are bugs or "unreachable".
  queryCache: new QueryCache({ onError: reportError }),
  mutationCache: new MutationCache({ onError: reportError }),
})

/** Tells the reporter who is signed in: the ids only. */
function ReportingUser() {
  const { user } = useAuth()
  const id = user?.id
  const companyId = user?.company_id
  React.useEffect(() => {
    setReportingUser(id && companyId ? { id, company_id: companyId } : null)
  }, [id, companyId])
  return null
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ReportingUser />
        <ToastProvider>{children}</ToastProvider>
      </AuthProvider>
      {/* Top left: at the bottom right it covered the confirm button of a side dialog (SYN-164). Local app only. */}
      <ReactQueryDevtools initialIsOpen={false} buttonPosition="top-left" />
    </QueryClientProvider>
  )
}
