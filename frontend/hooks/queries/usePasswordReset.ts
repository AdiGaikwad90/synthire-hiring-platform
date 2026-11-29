import { useQuery, useMutation } from '@tanstack/react-query'
import { authApi } from '@/lib/api'

/** Asks for a reset link by email (SYN-045). Succeeds for every address, with or without an account. */
export function useRequestPasswordReset() {
  return useMutation({ mutationFn: (email: string) => authApi.requestPasswordReset(email) })
}

/** Whether a reset link still works, and whose account it is for. Never retried: 404 and 410 are answers. */
export function useResetLink(token: string) {
  return useQuery({
    queryKey: ['password-reset', token],
    queryFn: () => authApi.checkPasswordReset(token),
    enabled: !!token,
    retry: false,
    // A link is checked once, when the page opens — not again on window focus while a password is being typed.
    staleTime: Infinity,
  })
}

/** Sets the new password with the link. The user signs in afterwards. */
export function useResetPassword() {
  return useMutation({
    mutationFn: ({ token, password }: { token: string; password: string }) => authApi.resetPassword(token, password),
  })
}
