/**
 * A Word file as a page for a frame (SYN-159). `docx-preview` draws the file as
 * HTML in the browser. The file is a stranger's, so what is drawn is shown in a
 * frame that can do nothing: it is there to be read. A link of the file cannot
 * be pressed in it; its address is listed beside the preview (SYN-162). Three
 * things keep it so:
 *
 * 1. The frame's `sandbox` (DOCX_FRAME_SANDBOX): the page in the frame runs no
 *    script and is not the app's origin, so it cannot read the session.
 * 2. The policy of the page in the frame (FRAME_CSP): no script, and nothing is
 *    loaded from an address — a picture at an address would tell its server who
 *    opened the resume.
 * 3. cleanDocxDom(): no element or attribute of the markup that runs or loads
 *    something, and no address on a link. The web and email addresses of the
 *    links are given back for the list.
 *
 * The three are not equal. The cleaning does not read CSS. A file can put an
 * address into a `style` attribute, into the `fill` or `stroke` of a drawing, or
 * into its style sheet: only the policy (2) stops that load. The policy of the
 * app's own pages does not: it allows a picture from any https address.
 *
 * A small file can also be made to stop the page. It unpacks to gigabytes, or to
 * millions of elements. It has one word of a megabyte. It has the library draw
 * one header again on thousands of pages, or one picture at thousands of places.
 * So a file is counted three times. Before the library reads it, its parts are
 * unpacked and counted (DOCX_MAX_UNPACKED, DOCX_MAX_TAGS). While the library
 * draws, each node, each string that it gives to the page (a text, an attribute,
 * a value of a style) and each place of a picture is counted against the same
 * two numbers. What the library drew is measured before it goes into the frame
 * (DOCX_MAX_WORD, the attributes, and the size of the page). A file above a
 * limit is not drawn.
 *
 * The counts are not a full defence (SYN-163). They do not see the text that a
 * style adds to the page: the number of a list item, or CSS that a hand-made
 * file brings (the library writes its style sheet from the values of the file as
 * they are). In WebKit such a file of 12 KB stopped the page for 58 seconds. And
 * they do not see what the library does before it draws: a file of 4 KB with
 * 10,000 lists of 10,000 levels crashed the tab of Chrome while the library read
 * it.
 *
 * So such a file does that one time only. The browser keeps a mark for a file
 * while it is drawn (drawDocx(), watchDocxFrame()), and takes the mark off only
 * when the drawing ended within DOCX_DRAW_LIMIT. A file that still has its mark
 * is not drawn again in that browser: its tab crashed, or was closed while the
 * page did not answer, or the drawing was too slow.
 */

/**
 * Nothing is allowed. Until SYN-162 the frame could open a new tab, so that a
 * link of the file worked. But a file says how large its link is: one link as
 * large as the page, and a press on any place of the preview opened an address
 * that a stranger chose.
 */
export const DOCX_FRAME_SANDBOX = ''

/** The most addresses of a file that the list beside the preview shows. A file can have thousands. */
export const DOCX_MAX_LINKS = 100

const FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"

/**
 * The most that the parts of a file may unpack to, in bytes: twice the largest
 * file that the API takes. A picture is in the file almost unpacked, and the
 * text of a resume unpacks to far less than the rest. It is also the most
 * characters that the library may give to the page from the file: its text,
 * its attributes and the values of its styles.
 */
export const DOCX_MAX_UNPACKED = 20 * 1024 * 1024

/**
 * The most "<" that the parts of a file may have. Each one starts a tag, and a
 * tag is an element for the page to draw: `<w:p/>` is 6 bytes and one paragraph.
 * A resume has some thousands; a picture of 10 MB has about 40,000 by chance.
 * It is also the most nodes that the library may make from the file: a header
 * is one set of tags in the file, and the library draws it again on each page.
 */
export const DOCX_MAX_TAGS = 300_000

/**
 * The longest piece of text with no space, tab or line end in it that a file may
 * have, in characters. The styles of the library let a word break, and WebKit
 * breaks a long word in a time that grows with the square of its length: one
 * word of 1 MB stopped the page for 9 seconds. A web address is far shorter.
 */
export const DOCX_MAX_WORD = 10_000

const TOO_LARGE = 'The Word file is too large to show.'

/**
 * The longest that a part of the drawing may take, in ms. There are two parts,
 * and each has this time: the library reads and draws the file, and then the
 * browser draws the frame for the first time. A usual resume stops the page for
 * about 0.1 s, and the worst file that the counts let through stopped WebKit for
 * 2.5 s. The hand-made files of SYN-163 took 11.8 s and 58 s. A file that is
 * made to stay below this can still stop the page for this long, each time.
 */
export const DOCX_DRAW_LIMIT = 5_000

/** The start of the name of a mark in the store of the browser. The rest is the SHA-256 of the file. */
const MARK = 'synthire_docx_stopped:'
const STOPPED = 'The Word file stopped the page when it was drawn before.'

/**
 * The most characters that the page of the frame may have, and that its
 * attributes may have before the page is written out. A picture is in the page
 * as base64 text. Chrome drew a page with 40 MB of pictures, and its tab crashed
 * with 80 MB.
 */
const MAX_PAGE = 2 * DOCX_MAX_UNPACKED

/** Around the pages, in px; and room for a scrollbar that takes width, so that it does not cut a page. */
const PAD = 12
const SCROLLBAR = 16
/** US Letter at 96 px an inch: the page of a file that gives no page size, as Word opens it. */
const LETTER = { width: 816, height: 1056, margin: 96 }

// The two fonts that Word files use most are not on a Mac, an iPad or Linux. Without
// these the browser falls back to Times. A font that the computer has is used; none is loaded.
const fontFaces = (family: string, names: string[]) => [['', 'normal', 'normal'], [' Bold', 'bold', 'normal'], [' Italic', 'normal', 'italic'], [' Bold Italic', 'bold', 'italic']]
  .map(([suffix, weight, style]) => `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:${names.map((n) => `local("${n}${suffix}")`).join(',')}}`)
  .join('')

const FRAME_CSS = [
  fontFaces('Calibri', ['Calibri', 'Carlito', 'Helvetica Neue', 'Arial']),
  fontFaces('Cambria', ['Cambria', 'Caladea', 'Georgia', 'Times New Roman']),
  'html{color-scheme:light}',
  'body{margin:0;overflow-x:hidden}',
  // After the library's own two rules for these, so these win.
  `.docx-wrapper{background:transparent;padding:${PAD}px ${PAD}px 0}`,
  // The size and the margins are for a page with none of its own: what the file gives is on the page itself, and wins.
  `.docx-wrapper>section.docx{box-shadow:0 1px 4px rgba(0,0,0,.3);margin-bottom:${PAD}px;width:${LETTER.width}px;min-height:${LETTER.height}px;padding:${LETTER.margin}px}`,
].join('')

/** The address of a link of the file, if it is a whole web address or an email address; else null. */
export function safeHref(href: string | null | undefined): string | null {
  let url: URL
  try {
    // The browser's own reading of the address: what it will follow is what is tested.
    url = new URL((href ?? '').trim())
  } catch {
    return null
  }
  return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null
}

// By the name without a prefix. `ping` is called when a link is followed.
const ADDRESS_ATTRS = ['href', 'src', 'srcset', 'action', 'formaction', 'background', 'poster', 'data', 'srcdoc', 'ping']
const PICTURE_ATTRS = ['src', 'href']

/**
 * What the list beside the preview shows for an address of a file: the host
 * that the browser will open (an email address for a `mailto:`), and the whole
 * address. The text of a link in a file can say anything, and a name before
 * "@" or letters of another script can make an address look like another; the
 * host as `URL` reads it is the real one (`xn--…` for another script). An email
 * address is shown as `URL` holds it, not decoded: letters of another script
 * and marks that turn the direction of text stay percent codes. '' when `href`
 * is no address.
 */
export function linkParts(href: string): { host: string; address: string } {
  try {
    const url = new URL(href)
    return { host: url.protocol === 'mailto:' ? url.pathname : url.host, address: href }
  } catch {
    return { host: '', address: href }
  }
}

/**
 * Takes out of what the library drew each thing that runs, loads or sends
 * something. Changes `root`. Gives the web and email addresses of the links of
 * the text, each one time, in the order of the file: at most DOCX_MAX_LINKS of
 * them, and `more`, the number of further ones. No link keeps its address.
 */
export function cleanDocxDom(root: ParentNode): { links: string[]; more: number } {
  const found = new Set<string>()
  // `animate` and `set` write an attribute of a drawing after this has run. A `template` holds markup that this does not see.
  root.querySelectorAll('script, style, iframe, frame, object, embed, link, meta, base, audio, video, template, animate, set, noscript, map, area').forEach((el) => el.remove())
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const anchor = el.localName === 'a'
    // A link of a drawing (SVG) is not a link of the text: it loses its address like any other element.
    const isLink = anchor && el.namespaceURI === 'http://www.w3.org/1999/xhtml'
    for (const name of el.getAttributeNames()) {
      const lower = name.toLowerCase()
      // Without its prefix: written out as HTML, "foo:href" of a drawing is "xlink:href", which a browser follows.
      const local = lower.slice(lower.lastIndexOf(':') + 1)
      if (lower.startsWith('on')) el.removeAttribute(name)
      else if (isLink && lower === 'href') continue
      // What made a link open a new tab has no use now, and `target` can name a frame of the app.
      else if (anchor && (lower === 'target' || lower === 'rel')) el.removeAttribute(name)
      // A picture that is in the page as data stays. Every other address goes.
      else if (ADDRESS_ATTRS.includes(local) && (anchor || !PICTURE_ATTRS.includes(local) || !/^data:image\//i.test(el.getAttribute(name) ?? ''))) el.removeAttribute(name)
    }
    if (!isLink) continue
    const href = safeHref(el.getAttribute('href'))
    el.removeAttribute('href')
    if (href) found.add(href)
  }
  const all = Array.from(found)
  return { links: all.slice(0, DOCX_MAX_LINKS), more: Math.max(0, all.length - DOCX_MAX_LINKS) }
}

/** The whole page for the frame's `srcDoc`. `css` is the text of the file's styles; `body` is clean markup. */
export function docxFrameDocument(css: string, body: string): string {
  // "<" has no use in a style sheet but as the start of "</style>": written as its CSS escape it stays text.
  const styles = (css + FRAME_CSS).replace(/</g, '\\3c ')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><style>${styles}</style></head><body>${body}</body></html>`
}

/** `595.3pt` or `816px` as px; 0 for anything else. */
function px(length: string): number {
  const m = /^([\d.]+)(pt|px)$/.exec(length.trim())
  return m ? Math.round(parseFloat(m[1]) * (m[2] === 'pt' ? 96 / 72 : 1)) : 0
}

/** The width in px of the widest page, from the `width` of each page's style. A file with no page size is a US Letter page. */
export function pagesWidth(widths: string[]): number {
  return Math.max(0, ...widths.map(px)) || LETTER.width
}

/** The two libraries. They are loaded when the first Word file is opened: no other page pays for them. */
const libraries = () => Promise.all([import('docx-preview'), import('jszip')])

/** A part of a ZIP as JSZip gives it. `internalStream` is in JSZip's guide and not in its types. */
type ZipPart = { internalStream(type: 'uint8array'): import('jszip').JSZipStreamHelper<Uint8Array> }

/**
 * Throws when `file` is not a ZIP, or when its parts unpack to more than
 * DOCX_MAX_UNPACKED bytes or DOCX_MAX_TAGS tags. A part is unpacked piece by
 * piece and only counted, so a file that was made to fill the memory is stopped
 * at the limit. Gives the size in bytes of the largest part.
 */
async function checkUnpacked(file: Blob, JSZip: typeof import('jszip')): Promise<number> {
  const zip = await JSZip.loadAsync(file)
  let total = 0
  let tags = 0
  let largest = 0
  for (const part of Object.values(zip.files)) {
    const before = total
    await new Promise<void>((resolve, reject) => {
      const pieces = (part as unknown as ZipPart).internalStream('uint8array')
      pieces
        .on('data', (piece) => {
          total += piece.length
          for (let i = 0; i < piece.length; i++) if (piece[i] === 60) tags += 1 // "<"
          if (total <= DOCX_MAX_UNPACKED && tags <= DOCX_MAX_TAGS) return
          pieces.pause()
          reject(new Error(TOO_LARGE))
        })
        .on('error', reject)
        .on('end', () => resolve())
        .resume()
    })
    largest = Math.max(largest, total - before)
  }
  return largest
}

/**
 * The length of the longest piece of `text` with no space, tab or line end in it.
 * A space at which a browser does not break a line (U+00A0) does not end a piece.
 * A loop and not a pattern: a pattern reads a text of long words again from each character.
 */
function longestWord(text: string): number {
  let longest = 0
  let piece = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    piece = c === 32 || c === 9 || c === 10 || c === 13 ? 0 : piece + 1
    if (piece > longest) longest = piece
  }
  return longest
}

/**
 * Draws a Word file. `html` is for the `srcDoc` of a frame with DOCX_FRAME_SANDBOX;
 * `width` is the width in px that shows a page whole. Throws when the file is not
 * a Word file, is damaged, is above a limit (DOCX_MAX_UNPACKED, DOCX_MAX_TAGS,
 * DOCX_MAX_WORD, in the file or in what the library draws from it) or has
 * nothing to show: the caller then shows what it showed before there was a
 * preview.
 */
export async function docxToFrame(file: Blob): Promise<{ html: string; width: number; links: string[]; more: number }> {
  const [{ renderAsync, defaultOptions }, { default: JSZip }] = await libraries()
  const largest = await checkUnpacked(file, JSZip)
  const body = document.createElement('div')
  const styles = document.createElement('div')
  // The library makes each node of the page with `h`, and each piece of text goes through it. So what it
  // draws is counted here, while it draws: a node, the characters that it gives, a place that shows a picture.
  let nodes = 0
  let chars = 0
  let pictures = 0
  // Each string that the library gives: a text, the text in an element (a style sheet is the child of its `style`),
  // an attribute, a value of a style. A node in `children` has no string of its own here: it was counted when it was made.
  const count = (value: unknown, deep: number): void => {
    if (typeof value === 'string') chars += value.length
    else if (deep && value && typeof value === 'object') for (const inner of Object.values(value)) count(inner, deep - 1)
  }
  const h: typeof defaultOptions.h = (node) => {
    nodes += 1
    count(node, 2)
    // `img` is a picture of the text, `image` one of a VML drawing. The library reads the picture from the file
    // again for each place, and `h` does not see which picture: each place counts as the largest part.
    const tag = (node as { tagName?: string }).tagName
    if (tag === 'img' || tag === 'image') pictures += 1
    if (nodes > DOCX_MAX_TAGS || chars > DOCX_MAX_UNPACKED || pictures * largest > 10 * DOCX_MAX_UNPACKED) throw new Error(TOO_LARGE)
    return defaultOptions.h(node)
  }
  await renderAsync(file, body, styles, {
    h,
    inWrapper: true,
    // A picture is in the page as data, so the frame's policy lets it through.
    useBase64URL: true,
    // The fonts of the computer are used. A font that is in the file is not.
    ignoreFonts: true,
    // An "alternative chunk" is HTML that the file brings with it. It is not drawn.
    renderAltChunks: false,
  })
  // The library calls `h` "experimental" (docx-preview is pinned at 0.4.1). A drawing that was not counted is not shown.
  if (!nodes) throw new Error('The Word preview could not count what the library drew.')
  const css = Array.from(styles.querySelectorAll('style')).map((s) => s.textContent).join('\n')
  const { links, more } = cleanDocxDom(body)
  // The text of all the elements as one: the styles of a file can put any two elements on one line.
  if (longestWord(body.textContent as string) > DOCX_MAX_WORD) throw new Error(TOO_LARGE)
  const pages = Array.from(body.querySelectorAll<HTMLElement>('section.docx'))
  if (!pages.some((page) => page.textContent?.trim() || page.querySelector('img, svg, table'))) throw new Error('The Word file has nothing to show.')
  // The hook does not see an attribute that the library sets after it made the element (a VML drawing), and a
  // picture is read later. Chrome and WebKit crashed with a file that put 2.5 GB of text into attributes that the
  // hook sees. The same amount in attributes that it does not see was not tried without this count.
  let attrs = 0
  for (const el of Array.from(body.querySelectorAll('*'))) {
    for (const name of el.getAttributeNames()) if ((attrs += (el.getAttribute(name) as string).length) > MAX_PAGE) throw new Error(TOO_LARGE)
  }
  const html = docxFrameDocument(css, body.innerHTML)
  if (html.length > MAX_PAGE) throw new Error(TOO_LARGE)
  return { html, width: pagesWidth(pages.map((page) => page.style.width)) + 2 * PAD + SCROLLBAR, links, more }
}

/** The store of the browser. null when it cannot be used (it is full): the file is then drawn with no mark. */
function store<T>(ask: (marks: Storage) => T): T | null {
  try {
    return ask(localStorage)
  } catch {
    return null
  }
}

/**
 * Marks the file `id` as one whose drawing has started. Call the result when the
 * drawing has ended: it takes the mark off and gives true when that was within
 * DOCX_DRAW_LIMIT. A drawing that never ends (the tab crashed, or was closed
 * while the page did not answer) or that ends late leaves the mark.
 */
function watchDocxDrawing(id: string): () => boolean {
  const start = performance.now()
  store((marks) => marks.setItem(MARK + id, '1'))
  return () => {
    const inTime = performance.now() - start <= DOCX_DRAW_LIMIT
    if (inTime) store((marks) => marks.removeItem(MARK + id))
    return inTime
  }
}

type Drawn = { html: string; width: number; links: string[]; more: number; id: string }

/** The drawings that run in this page, by the id of the file. */
const drawings = new Map<string, Promise<Drawn>>()

/**
 * Draws a Word file as docxToFrame() does, but not a file whose drawing did not
 * end in time before, in this browser (SYN-163). `id` is the SHA-256 of the bytes
 * of the file: the same file is known again under another candidate. Throws as
 * docxToFrame() does, and for a file that has its mark or that is drawn too
 * slowly now. The frame that shows `html` must be watched with watchDocxFrame().
 */
export async function drawDocx(file: Blob): Promise<Drawn> {
  // Before the time starts: the libraries come at the speed of the network.
  await libraries()
  const sum = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const id = Array.from(new Uint8Array(sum), (byte) => byte.toString(16).padStart(2, '0')).join('')
  // One drawing of a file at a time in a page. A second one would find the mark of the first and take the file
  // for one that stopped the page: React runs an effect two times in development, and a screen can come back.
  let drawing = drawings.get(id)
  if (!drawing) {
    drawing = drawMarked(file, id).finally(() => drawings.delete(id))
    drawings.set(id, drawing)
  }
  return drawing
}

async function drawMarked(file: Blob, id: string): Promise<Drawn> {
  if (store((marks) => marks.getItem(MARK + id))) throw new Error(STOPPED)
  const end = watchDocxDrawing(id)
  // A file that is refused has ended too. A refusal that came late leaves the mark.
  const drawn = await docxToFrame(file).catch((refused: unknown) => { end(); throw refused })
  if (!end()) throw new Error(STOPPED)
  return { ...drawn, id }
}

/**
 * Watches how the browser draws `frame`, which shows the file `id`, for the
 * first time. Call it when the frame comes into the page, before the browser
 * draws (a layout effect), and call the result when the frame leaves the page.
 * The file has its mark from now until the frame has loaded and the browser has
 * drawn the page two times: a frame callback runs before a drawing, so the
 * second one is after a whole drawing. `onStopped` is called when that took
 * longer than DOCX_DRAW_LIMIT, and the mark then stays: the screen takes the
 * frame away. A tab that is not shown is not watched, because a browser draws
 * nothing there and calls no frame callback: the watch starts when it is shown.
 */
export function watchDocxFrame(id: string, frame: HTMLIFrameElement, onStopped: () => void): () => void {
  // Of the watch that runs.
  let end: (() => boolean) | null = null
  let loaded = false
  // The frame was drawn in time, or it stopped the page: there is no more to watch.
  let over = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let paint = 0
  /** Ends the watch that runs. Not in time: the screen is told. */
  const close = (inTime: boolean) => {
    clearTimeout(timer)
    cancelAnimationFrame(paint)
    end = null
    if (inTime) return
    over = true
    onStopped()
  }
  const finish = () => { if (end) close(end()) }
  const afterTwoDrawings = () => {
    paint = requestAnimationFrame(() => { paint = requestAnimationFrame(() => { over = true; finish() }) })
  }
  const start = () => {
    if (over || end || document.visibilityState !== 'visible') return
    end = watchDocxDrawing(id)
    // A page that answers while its frame does not load (Chrome draws the frame in another process). This never
    // takes the mark off: a timer can run a moment early.
    timer = setTimeout(() => close(false), DOCX_DRAW_LIMIT)
    if (loaded) afterTwoDrawings()
  }
  const onLoad = () => { loaded = true; if (end) afterTwoDrawings() }
  // The one who looks at a page that does not answer goes to another tab, and the browser says so after the stop:
  // the time decides, also for a tab that is hidden or left.
  const onVisibility = () => (document.visibilityState === 'visible' ? start() : finish())
  frame.addEventListener('load', onLoad)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', finish)
  start()
  return () => {
    frame.removeEventListener('load', onLoad)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', finish)
    // The frame leaves the page: the mark stays when that is late, and nobody is told.
    end?.()
    close(true)
  }
}

/**
 * How the frame fits a box of `box.w` × `box.h` px. At a zoom of 100 a page is as
 * wide as the box, as a PDF is in its frame. The frame keeps `width` px and is
 * drawn at `scale`, so the lines of the file do not break again at another zoom.
 * null when there is nothing to draw yet.
 */
export function fitDocxFrame(box: { w: number; h: number }, width: number, zoom = 100): { scale: number; shownWidth: number; frameHeight: number } | null {
  const scale = (box.w / width) * (zoom / 100)
  if (!(scale > 0 && scale < Infinity && box.h > 0)) return null
  // Rounded down: a part of a pixel more than the box would add a sideways scrollbar.
  return { scale, shownWidth: Math.floor(width * scale), frameHeight: Math.ceil(box.h / scale) }
}
