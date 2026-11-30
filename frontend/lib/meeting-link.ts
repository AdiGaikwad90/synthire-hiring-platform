/**
 * An interview's meeting link, for the button that opens it. The button used to
 * say "Open Zoom" for every link, and for none (SYN-030). The link was typed by
 * whoever scheduled the interview and is opened by a click, so only a web
 * address (http or https) is ever opened.
 */
export const MEETING_LINK_LABEL = 'Join meeting'
export const NO_MEETING_LINK_LABEL = 'No meeting link'

/**
 * The address to open, or null when there is none or it is not a web address.
 * Read with the browser's own URL parser, as the API does when it stores the
 * link: a stricter check here once said "No meeting link" for a link the API
 * had accepted with a space in it.
 */
export function meetingLink(stored: string | null | undefined): string | null {
  if (typeof stored !== 'string') return null
  try {
    const url = new URL(stored.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

/** Opens the meeting in a new tab that cannot reach back into this page. */
export function openMeeting(stored: string | null | undefined): void {
  const link = meetingLink(stored)
  if (link) window.open(link, '_blank', 'noopener,noreferrer')
}
