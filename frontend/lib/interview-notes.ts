import { plural } from './utils'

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

/**
 * The most characters each text of the feedback form takes (SYN-119):
 * `FEEDBACK_TEXT_MAX` in `backend/src/types/api.ts`; `tests/interview-notes.test.ts`
 * compares the two. The form showed "700/500" and sent all 700.
 */
export const FEEDBACK_TEXT_MAX = 2000

const LIMIT = FEEDBACK_TEXT_MAX.toLocaleString('en-US')

/**
 * Why a text of the feedback form cannot be sent; null when it can. Counted as
 * the API counts it: the `length` of the text as it is sent, spaces included.
 */
export function feedbackTextProblem(text: string | null | undefined): string | null {
  const length = typeof text === 'string' ? text.length : 0
  return length > FEEDBACK_TEXT_MAX ? `This text has ${plural(length, 'character')}. The limit is ${LIMIT}.` : null
}

/**
 * The count beside the notes on the interview page. Before feedback the notes
 * go into a field of the form, so the count is against that field's limit.
 * After feedback the box shows what was sent, read-only — older feedback can
 * be longer than the limit and stays as stored — so there is only the length.
 */
export function notesCount(length: number, feedbackSubmitted: boolean): { text: string; over: boolean } {
  if (feedbackSubmitted) return { text: plural(length, 'character'), over: false }
  return { text: `${length.toLocaleString('en-US')}/${LIMIT}`, over: length > FEEDBACK_TEXT_MAX }
}
