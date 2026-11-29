/**
 * The notes an interviewer types on the interview page are not saved anywhere
 * until the feedback is submitted: they go in with it, as its notes. The page
 * used to say "Auto-saved 1 min ago" (SYN-080). These two say what is true.
 */

/** True while there are notes on the page that a reload or a closed tab would lose. */
export function notesAreUnsent(notes: string | null | undefined, feedbackSubmitted: boolean): boolean {
  return !feedbackSubmitted && typeof notes === 'string' && notes.trim() !== ''
}

/** The line under "Interview notes". */
export function notesHint(feedbackSubmitted: boolean): string {
  return feedbackSubmitted
    ? 'Feedback has been submitted. Notes can no longer be added.'
    : 'Not saved yet — your notes are sent with your feedback. Until then they are kept on this page only.'
}
