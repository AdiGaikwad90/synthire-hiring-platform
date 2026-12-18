/** The most characters of a file's name that are stored. */
export const FILE_NAME_MAX = 200

// A request can carry megabytes in the name of a file, and a name is short: the
// rule cleans and cuts this many code points of it and no more. The search for
// the last slash still reads the whole name: about 5 ms for 10 million characters.
const READ_MAX = 4 * FILE_NAME_MAX

// What is not drawn: control characters, and the characters that Unicode says
// to ignore when text is drawn (the ones that change the direction of text, the
// ones with no width, the joiners, fillers, tags, variation selectors), with the
// three interlinear annotation marks. Tabs and line breaks are left for the
// next step, which makes them a space.
const UNSEEN = /(?![\t\n\v\f\r])[\p{Cc}\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/gu

/**
 * The name an uploaded file had, as it is stored and shown (SYN-116): the last
 * part of a path, without characters that are not drawn, with one space for a
 * run of white space, at most FILE_NAME_MAX characters (code points). null when
 * nothing is left. The name comes from the request: it is a label, never a path.
 * Only the first READ_MAX code points of that last part are cleaned and cut.
 */
export function uploadedFileName(name: unknown): string | null {
  if (typeof name !== 'string') return null
  const last = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
  let head = ''
  let read = 0
  // By code point: what is read does not end with half a surrogate pair.
  for (const ch of last) {
    if (read++ === READ_MAX) break
    head += ch
  }
  const clean = head.replace(UNSEEN, '').replace(/\s+/g, ' ').trim()
  // By code point, not by code unit: a cut must not leave half a surrogate pair.
  // The cut can fall after a space, so the end is trimmed again.
  return clean ? [...clean].slice(0, FILE_NAME_MAX).join('').trimEnd() : null
}
