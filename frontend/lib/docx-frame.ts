/**
 * A Word file as a page for a frame (SYN-159). `docx-preview` draws the file as
 * HTML in the browser. The file is a stranger's, so what is drawn is shown in a
 * frame that can do nothing, and three things keep it so. Each is enough alone:
 *
 * 1. The frame's `sandbox` (DOCX_FRAME_SANDBOX): no script, not the app's origin.
 * 2. The policy of the page in the frame (FRAME_CSP): no script, and nothing is
 *    loaded from an address — a picture at an address would tell its server who
 *    opened the resume.
 * 3. cleanDocxDom(): no element or attribute that runs or loads something, and a
 *    link only to a web address or an email address.
 */

/** A link opens a new tab, and that tab is an ordinary one. Nothing else is allowed. */
export const DOCX_FRAME_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox'

const FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:"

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

const ADDRESS_ATTRS = ['href', 'xlink:href', 'src', 'srcset', 'action', 'formaction', 'background', 'poster', 'data', 'srcdoc']
const PICTURE_ATTRS = ['src', 'href', 'xlink:href']

/** Takes out of what the library drew each thing that runs, loads or sends something. Changes `root`. */
export function cleanDocxDom(root: ParentNode): void {
  root.querySelectorAll('script, style, iframe, frame, object, embed, link, meta, base, audio, video').forEach((el) => el.remove())
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const anchor = el.localName === 'a'
    // A link of a drawing (SVG) is not a link of the text: it loses its address like any other element.
    const isLink = anchor && el.namespaceURI === 'http://www.w3.org/1999/xhtml'
    for (const name of el.getAttributeNames()) {
      const lower = name.toLowerCase()
      if (lower.startsWith('on')) el.removeAttribute(name)
      else if (isLink && lower === 'href') continue
      // A picture that is in the page as data stays. Every other address goes.
      else if (ADDRESS_ATTRS.includes(lower) && (anchor || !PICTURE_ATTRS.includes(lower) || !/^data:image\//i.test(el.getAttribute(name) ?? ''))) el.removeAttribute(name)
    }
    if (!isLink) continue
    const href = safeHref(el.getAttribute('href'))
    if (!href) { el.removeAttribute('href'); continue }
    el.setAttribute('href', href)
    el.setAttribute('target', '_blank')
    el.setAttribute('rel', 'noopener noreferrer')
  }
}

/** The whole page for the frame's `srcDoc`. `css` is the text of the file's styles; `body` is clean markup. */
export function docxFrameDocument(css: string, body: string): string {
  // "<" has no use in a style sheet but as the start of "</style>": written as its CSS escape it stays text.
  const styles = (css + FRAME_CSS).replace(/</g, '\\3c ')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><base target="_blank"><style>${styles}</style></head><body>${body}</body></html>`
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

/**
 * Draws a Word file. `html` is for the `srcDoc` of a frame with DOCX_FRAME_SANDBOX;
 * `width` is the width in px that shows a page whole. Throws when the file is not
 * a Word file, is damaged or has nothing to show: the caller then shows what it
 * showed before there was a preview.
 */
export async function docxToFrame(file: Blob): Promise<{ html: string; width: number }> {
  // Loaded when the first Word file is opened: no other page pays for the library.
  const { renderAsync } = await import('docx-preview')
  const body = document.createElement('div')
  const styles = document.createElement('div')
  await renderAsync(file, body, styles, {
    inWrapper: true,
    // A picture is in the page as data, so the frame's policy lets it through.
    useBase64URL: true,
    // The fonts of the computer are used. A font that is in the file is not.
    ignoreFonts: true,
    // An "alternative chunk" is HTML that the file brings with it. It is not drawn.
    renderAltChunks: false,
  })
  const css = Array.from(styles.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n')
  cleanDocxDom(body)
  const pages = Array.from(body.querySelectorAll<HTMLElement>('section.docx'))
  if (!pages.some((page) => page.textContent?.trim() || page.querySelector('img, svg, table'))) throw new Error('The Word file has nothing to show.')
  return { html: docxFrameDocument(css, body.innerHTML), width: pagesWidth(pages.map((page) => page.style.width)) + 2 * PAD + SCROLLBAR }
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
