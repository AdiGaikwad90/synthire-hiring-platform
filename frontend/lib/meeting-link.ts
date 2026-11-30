/**
 * An interview's meeting link, for the button that opens it. The button used to
 * say "Open Zoom" for every link, and for none (SYN-030). The link was typed by
 * whoever scheduled the interview and is opened by a click, so only a web
 * address (http or https) is ever opened.
 */
export const MEETING_LINK_LABEL = 'Join meeting'
export const NO_MEETING_LINK_LABEL = 'No meeting link'

/** The address to open, or null when there is none or it is not a web address. */
export function meetingLink(stored: string | null | undefined): string | null {
  if (typeof stored !== 'string') return null
  const link = stored.trim()
  return /^https?:\/\/\S+$/i.test(link) ? link : null
}

/** Opens the meeting in a new tab that cannot reach back into this page. */
export function openMeeting(stored: string | null | undefined): void {
  const link = meetingLink(stored)
  if (link) window.open(link, '_blank', 'noopener,noreferrer')
}
