import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { authApi, teamApi } from '@/lib/api'

const teamKey = ['team'] as const

/** Members of the company and its pending invitations. Recruiter and admin only. */
export function useTeam() {
  return useQuery({ queryKey: teamKey, queryFn: teamApi.get })
}

/** Invites an address as an interviewer. Inviting it again sends a new link. */
export function useInviteMember() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (email: string) => teamApi.invite(email),
    onSettled: () => qc.invalidateQueries({ queryKey: teamKey }),
  })
}

/** Withdraws a pending invitation; its link stops working. */
export function useRevokeInvitation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => teamApi.revoke(id),
    onSettled: () => qc.invalidateQueries({ queryKey: teamKey }),
  })
}

/** What an invitation link is for — shown before the invitee has an account. Never retried: 404 and 410 are answers. */
export function useInvitation(token: string) {
  return useQuery({ queryKey: ['invitation', token], queryFn: () => authApi.invitation(token), enabled: !!token, retry: false })
}
