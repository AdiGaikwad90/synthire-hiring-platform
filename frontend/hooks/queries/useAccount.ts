import { useMutation } from '@tanstack/react-query'
import { authApi } from '@/lib/api'

/** Changes the signed-in user's name (SYN-091). */
export function useRename() {
  return useMutation({ mutationFn: (name: string) => authApi.rename(name) })
}

/** Emails a confirmation link to a new address (SYN-091). The address is unchanged until the link is opened. */
export function useRequestEmailChange() {
  return useMutation({
    mutationFn: ({ email, password }: { email: string; password: string }) => authApi.requestEmailChange(email, password),
  })
}

/** Uses the link from the new address (SYN-091). Public, like the reset link. */
export function useConfirmEmailChange() {
  return useMutation({ mutationFn: (token: string) => authApi.confirmEmailChange(token) })
}
