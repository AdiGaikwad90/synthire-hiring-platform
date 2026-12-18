// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import JSZip from 'jszip'
import { DOCX_FRAME_SANDBOX, cleanDocxDom, docxFrameDocument, docxToFrame, pagesWidth, safeHref } from '@/lib/docx-frame'

/**
 * SYN-159 — a Word resume is shown as its own pages. The file is a stranger's:
 * anybody can put a link, a picture address or markup in it. What the library
 * draws goes into a frame that runs no script and loads nothing, and these
 * tests are for the parts that keep it so.
 */

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'

/** A Word file with the given paragraphs (WordprocessingML) and link targets (`rId1`, `rId2`, … in order). */
async function docx(paragraphs: string, links: string[] = []): Promise<Blob> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file('_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file('word/document.xml', `${XML}<w:document ${W}><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  zip.file('word/_rels/document.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${links.map((t, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(t)}" TargetMode="External"/>`).join('')}</Relationships>`)
  return new Blob([await zip.generateAsync({ type: 'arraybuffer' })])
}
const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`

/** The frame's document, parsed the way a browser parses it. */
const parsed = (html: string) => new DOMParser().parseFromString(html, 'text/html')

describe('safeHref — which link of a file may be followed', () => {
  it('a web address and an email address', () => {
    expect(safeHref('https://example.com/portfolio?a=1#top')).toBe('https://example.com/portfolio?a=1#top')
    expect(safeHref('http://example.com')).toBe('http://example.com/')
    expect(safeHref('mailto:priya@example.com')).toBe('mailto:priya@example.com')
  })

  it('a space at an end and the case of the scheme do not matter', () => {
    expect(safeHref('  HTTPS://Example.com/x  ')).toBe('https://example.com/x')
  })

  it('no address is no link', () => {
    for (const v of [null, undefined, '', '   ']) expect(safeHref(v), JSON.stringify(v)).toBeNull()
  })

  it('an address that is not whole is no link: a frame has no page to add it to', () => {
    for (const v of ['#skills', '/candidates', 'portfolio.html', '//example.com/x', 'example.com']) {
      expect(safeHref(v), `"${v}" must be refused`).toBeNull()
    }
  })

  // Hostile: each of these runs script, or opens a local or made-up document, when it is followed.
  it('refuses every scheme that is not http, https or mailto, however it is written', () => {
    for (const v of [
      'javascript:alert(document.domain)',
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '\u0001javascript:alert(1)',
      'javascript://example.com/%0aalert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.com/1',
      'ftp://example.com/x',
      'tel:+15551234567',
      'ms-word:ofe|u|https://example.com/x.docx',
      'about:blank',
    ]) {
      expect(safeHref(v), `"${v}" must be refused`).toBeNull()
    }
  })
})

describe('DOCX_FRAME_SANDBOX — what the frame may do', () => {
  it('opens a link in a new tab, and nothing more', () => {
    expect(DOCX_FRAME_SANDBOX.split(' ').sort()).toEqual(['allow-popups', 'allow-popups-to-escape-sandbox'])
  })

  it('runs no script and is not the app\'s own origin: the two together would let a file read the session', () => {
    for (const flag of ['allow-scripts', 'allow-same-origin', 'allow-top-navigation', 'allow-forms', 'allow-modals', 'allow-downloads']) {
      expect(DOCX_FRAME_SANDBOX.includes(flag), flag).toBe(false)
    }
  })
})

describe('docxFrameDocument — the page that goes into the frame', () => {
  it('has the pages and their styles', () => {
    const doc = parsed(docxFrameDocument('.docx p { color: #123456 }', '<section class="docx"><p>Priya Raman</p></section>'))
    expect(doc.querySelector('section.docx p')?.textContent).toBe('Priya Raman')
    expect(Array.from(doc.querySelectorAll('style')).some((s) => s.textContent?.includes('color: #123456'))).toBe(true)
  })

  it('loads nothing: its own policy allows inline styles and pictures that are in the page, and no address', () => {
    const html = docxFrameDocument('', '')
    const meta = parsed(html).querySelector('meta[http-equiv="Content-Security-Policy"]')
    expect(meta?.getAttribute('content')).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:")
    // The policy is for what comes after it, so it comes before every style and before the body.
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<style'))
  })

  it('every link opens a new tab, also one that the cleaning did not see', () => {
    expect(parsed(docxFrameDocument('', '')).querySelector('base')?.getAttribute('target')).toBe('_blank')
  })

  // Hostile: a style name of the file goes into the style sheet. It must not end the sheet and start markup.
  it('a "<" in the styles cannot end the style sheet', () => {
    const html = docxFrameDocument('.a { font-family: "x</style><script>window.__pwned = 1</script><style>" }', '<p>text</p>')
    expect(html).not.toMatch(/<\/style><script/i)
    expect(html).not.toMatch(/<script/i)
    expect(parsed(html).querySelector('script')).toBeNull()
  })
})

describe('cleanDocxDom — what the library drew, before it goes into the frame', () => {
  const clean = (html: string) => {
    const root = document.createElement('div')
    root.innerHTML = html
    cleanDocxDom(root)
    return root
  }

  it('keeps the text, the layout and a picture that is in the file', () => {
    const root = clean('<section class="docx" style="width: 612pt"><p style="color: red">Priya <b>Raman</b></p><img src="data:image/png;base64,iVBORw0KGgo="></section>')
    expect(root.querySelector('section')?.getAttribute('style')).toBe('width: 612pt')
    expect(root.querySelector('p')?.innerHTML).toBe('Priya <b>Raman</b>')
    expect(root.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
  })

  it('a web link and an email link stay, and open a new tab that cannot reach the app', () => {
    const root = clean('<a href="https://example.com/portfolio">portfolio</a><a href="mailto:priya@example.com">mail</a>')
    const [web, mail] = Array.from(root.querySelectorAll('a'))
    expect(web.getAttribute('href')).toBe('https://example.com/portfolio')
    expect(mail.getAttribute('href')).toBe('mailto:priya@example.com')
    for (const a of [web, mail]) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toBe('noopener noreferrer')
    }
  })

  // Hostile cases, one for each way a file could get script or an outside address into the page.
  it('a link with any other scheme keeps its text and loses its address', () => {
    const root = clean('<a href="javascript:alert(1)">one</a><a href="data:text/html,<script>alert(1)</script>">two</a><a href="#top">three</a>')
    const links = Array.from(root.querySelectorAll('a'))
    expect(links.map((a) => a.textContent)).toEqual(['one', 'two', 'three'])
    for (const a of links) expect(a.hasAttribute('href'), a.textContent ?? '').toBe(false)
  })

  it('removes an element that runs or loads something', () => {
    const root = clean('<p>kept</p><script>window.__pwned = 1</script><iframe srcdoc="<script>1</script>"></iframe><object data="x"></object><embed src="x"><link rel="stylesheet" href="https://evil.example/x.css"><meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/"><style>@import url(https://evil.example/x.css);</style>')
    expect(root.innerHTML).toBe('<p>kept</p>')
  })

  it('a form has no address to send to', () => {
    const root = clean('<form action="https://evil.example/take"><input name="a"><button formaction="https://evil.example/other">send</button></form>')
    expect(root.querySelector('form')?.hasAttribute('action')).toBe(false)
    expect(root.querySelector('button')?.hasAttribute('formaction')).toBe(false)
  })

  it('removes every handler attribute, whatever its case', () => {
    const root = clean('<p onclick="alert(1)" ONMOUSEOVER="alert(2)" onError="alert(3)">text</p>')
    expect(root.querySelector('p')?.getAttributeNames()).toEqual([])
  })

  // A picture at an outside address tells its server who opened the resume, and when.
  it('a picture or a drawing that points at an address loses the address', () => {
    const root = clean('<img src="https://evil.example/pixel.png" srcset="https://evil.example/2x.png 2x"><img src="//evil.example/p.png"><img src="data:text/html,<script>1</script>"><svg><image href="https://evil.example/a.png" xlink:href="https://evil.example/b.png"></image><a href="javascript:alert(1)"><text>x</text></a><use href="https://evil.example/s.svg#x"></use></svg>')
    expect(root.innerHTML).not.toContain('evil.example')
    expect(root.innerHTML).not.toContain('javascript:')
    expect(root.innerHTML).not.toContain('data:text/html')
  })

  it('a link of a drawing is not a link of the text: it loses its address, a web address too', () => {
    const root = clean('<svg><a href="https://example.com/portfolio"><text>x</text></a></svg>')
    expect(root.querySelector('a')?.getAttributeNames()).toEqual([])
  })
})

/**
 * The drawing of a real file is not tested here: this suite's DOM (happy-dom)
 * reads the XML of a Word file as HTML, so the library draws an empty page for
 * every file. A real file — one with script links and markup in its text too —
 * is checked in the running app, in Chrome and in WebKit (TESTING.md §10).
 */
/**
 * A Word file can come with no page size: one that a program wrote, not Word. Word
 * opens it as a US Letter page with margins of 1 inch. Without this the preview
 * refused such a file, and two resumes of the local test data were not shown.
 */
describe('pagesWidth — how wide the pages of a file are', () => {
  it('the width of the widest page, in px', () => {
    expect(pagesWidth(['595.3pt'])).toBe(794)
    expect(pagesWidth(['612pt', '841.9pt'])).toBe(1123)
    expect(pagesWidth(['816px'])).toBe(816)
  })

  it('a file that gives no page size, or one that is not a length, is a US Letter page', () => {
    for (const widths of [[], [''], ['', ''], ['50%'], ['auto'], ['0pt']]) {
      expect(pagesWidth(widths), JSON.stringify(widths)).toBe(816)
    }
  })

  it('the frame draws a page with no size of its own as US Letter with margins of 1 inch', () => {
    const css = parsed(docxFrameDocument('', '')).querySelector('style')?.textContent ?? ''
    // A size or a margin that the file gives is on the page itself, and wins over this rule.
    expect(css).toContain('.docx-wrapper>section.docx{box-shadow:0 1px 4px rgba(0,0,0,.3);margin-bottom:12px;width:816px;min-height:1056px;padding:96px}')
  })
})

describe('docxToFrame — a file that cannot be shown', () => {
  it('a file that is not a Word file is refused, so the page can show something else', async () => {
    await expect(docxToFrame(new Blob(['%PDF-1.4 not a zip']))).rejects.toThrow()
    // A ZIP that is not a Word file: the API stores every file that starts with "PK" as .docx.
    const zip = new JSZip()
    zip.file('xl/workbook.xml', '<workbook/>')
    await expect(docxToFrame(new Blob([await zip.generateAsync({ type: 'arraybuffer' })]))).rejects.toThrow()
  })

  it('a page with nothing on it is refused: an empty page says nothing', async () => {
    await expect(docxToFrame(await docx(p('Priya Raman')))).rejects.toThrow('nothing to show')
  })
})

/**
 * From what the library drew to the page of the frame. The library draws no text
 * in this suite (see above), so here another one stands in for it: it "draws" a
 * page of 595.3pt with a handler, a script and a script link in it.
 */
describe('docxToFrame — from what the library drew to the page of the frame', () => {
  const seen: { options?: Record<string, unknown> } = {}
  beforeAll(() => {
    vi.doMock('docx-preview', () => ({
      renderAsync: async (_file: Blob, body: HTMLElement, styles: HTMLElement, options: Record<string, unknown>) => {
        seen.options = options
        styles.innerHTML = '<style>.docx p{margin:0}</style>'
        body.innerHTML = '<div class="docx-wrapper"><section class="docx" style="width: 595.3pt"><p onclick="steal()">Priya Raman<script>steal()</script><a href="javascript:steal()">site</a></p></section></div>'
      },
    }))
  })
  afterAll(() => { vi.doUnmock('docx-preview') })

  it('what the library drew is cleaned before it is the page of the frame', async () => {
    const { html } = await docxToFrame(new Blob(['a file']))
    // Read as text first: a script that is still there must fail this line, not run in the suite's DOM.
    expect(html).not.toMatch(/<script|onclick|javascript:/i)
    expect(parsed(html).querySelector('section.docx')?.textContent).toBe('Priya Ramansite')
    // The styles of the file are in the page too.
    expect(html).toContain('.docx p{margin:0}')
  })

  it('the width is that of the widest page, 12 px at each side and 16 px for a scrollbar that takes width', async () => {
    // 595.3pt is 794 px. Without the room at the sides the frame cut the shadow of the page.
    expect((await docxToFrame(new Blob(['a file']))).width).toBe(794 + 2 * 12 + 16)
  })

  it('asks the library for pictures as data, for no font of the file and for no HTML that the file brings', async () => {
    await docxToFrame(new Blob(['a file']))
    expect(seen.options).toMatchObject({ inWrapper: true, useBase64URL: true, ignoreFonts: true, renderAltChunks: false })
  })
})
