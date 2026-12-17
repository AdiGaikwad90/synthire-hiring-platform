/** The most characters of a file's name that are stored. */
export const FILE_NAME_MAX = 200

// Control characters, the characters that change the direction of text, and
// the ones with no width. Tabs and line breaks are left for the next step.
const UNSEEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g

/**
 * The name an uploaded file had, as it is stored and shown (SYN-116): the last
 * part of a path, without characters that are not seen, with one space for a
 * run of white space, at most FILE_NAME_MAX characters. null when nothing is
 * left. The name comes from the request: it is a label, never a path.
 */
export function uploadedFileName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const last = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  const clean = last.replace(UNSEEN, '').replace(/\s+/g, ' ').trim()
  // By character, not by code unit: a cut must not leave half an emoji.
  return clean ? [...clean].slice(0, FILE_NAME_MAX).join('') : null
}
