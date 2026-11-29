/**
 * The notes an interviewer types on the interview page are not saved anywhere.
 * When the interviewer completes feedback they become the starting text of the
 * feedback form's notes field — where they can still be edited — and what that
 * field holds is sent. The page used to say "Auto-saved 1 min ago" (SYN-080).
 * These two say what is true.
 */

/** True while there are notes on the page that a reload or a closed tab would lose. */
export function notesAreUnsent(notes: string | null | undefined, feedbackSubmitted: boolean): boolean {
  return !feedbackSubmitted && typeof notes === 'string' && notes.trim() !== ''
}

/** The line above the notes box. After feedback the box shows the notes that were sent, read-only. */
export function notesHint(feedbackSubmitted: boolean): string {
  return feedbackSubmitted
    ? 'Feedback has been submitted. The notes sent with it are shown here and cannot be changed.'
    : 'Not saved yet — your notes go into the feedback form when you complete feedback. Until then they are kept on this page only.'
}
