import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { authApi, teamApi } from '@/lib/api'
import { useReloadOnForbidden } from '@/hooks/useReloadOnForbidden'
import { interviewKeys } from './useInterviews'

const teamKey = ['team'] as const

/** Members of the company and its pending invitations. Recruiter and admin only. */
export function useTeam() {
  const query = useQuery({ queryKey: teamKey, queryFn: teamApi.get })
  useReloadOnForbidden(query.error)
  return query
}

/** Invites an address with a role. Inviting it again sends a new link. */
export function useInviteMember() {
  const qc = useQueryClient()
  const reload = useReloadOnForbidden()
  return useMutation({
    mutationFn: ({ email, role }: { email: string; role: string }) => teamApi.invite(email, role),
    onError: reload,
    onSettled: () => qc.invalidateQueries({ queryKey: teamKey }),
  })
}

/** Withdraws a pending invitation; its link stops working. */
export function useRevokeInvitation() {
  const qc = useQueryClient()
  const reload = useReloadOnForbidden()
  return useMutation({
    mutationFn: (id: string) => teamApi.revoke(id),
    onError: reload,
    onSettled: () => qc.invalidateQueries({ queryKey: teamKey }),
  })
}

/** Changes a member's role (admin only). */
export function useChangeRole() {
  const qc = useQueryClient()
  const reload = useReloadOnForbidden()
  return useMutation({
    mutationFn: ({ id, role }: { id: string; role: string }) => teamApi.changeRole(id, role),
    onError: reload,
    onSettled: () => qc.invalidateQueries({ queryKey: teamKey }),
  })
}

/** Removes a member (admin only). Their interviews lose the interviewer, so the interview lists are read again too. */
export function useRemoveMember() {
  const qc = useQueryClient()
  const reload = useReloadOnForbidden()
  return useMutation({
    mutationFn: (id: string) => teamApi.remove(id),
    onError: reload,
    onSettled: () => { qc.invalidateQueries({ queryKey: teamKey }); qc.invalidateQueries({ queryKey: interviewKeys.all }) },
  })
}

/** Brings a removed member back (admin only), with the role they had. */
export function useRestoreMember() {
  const qc = useQueryClient()
  const reload = useReloadOnForbidden()
  return useMutation({
    mutationFn: (id: string) => teamApi.restore(id),
    onError: reload,
    onSettled: () => qc.invalidateQueries({ queryKey: teamKey }),
  })
}

/** What an invitation link is for — shown before the invitee has an account. Never retried: 404 and 410 are answers. */
export function useInvitation(token: string) {
  return useQuery({ queryKey: ['invitation', token], queryFn: () => authApi.invitation(token), enabled: !!token, retry: false })
}
