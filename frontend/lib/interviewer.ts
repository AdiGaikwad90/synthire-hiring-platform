/**
 * Who an interview is assigned to, for the line "Interviewer: …". It comes from
 * the interview — `interviewer_name` for a team member, `interviewer_email`
 * for someone invited who has no account yet — never from who is looking: the
 * interview page used to print the viewer's own name there (SYN-082).
 */
export function interviewerLabel(
  interview: { interviewer_id?: unknown; interviewer_name?: unknown; interviewer_email?: unknown } | null | undefined,
  viewerId: string | null | undefined,
): string {
  if (!interview) return '—'
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const id = text(interview.interviewer_id)
  const name = text(interview.interviewer_name)
  const isViewer = id !== '' && id === viewerId

  if (name) return isViewer ? `${name} (you)` : name
  // An id with no name: an old row whose interviewer the API will not name (another company's user).
  if (id) return isViewer ? 'You' : 'Name not available'
  const email = text(interview.interviewer_email)
  return email ? `${email} (invited)` : 'Not assigned'
}
