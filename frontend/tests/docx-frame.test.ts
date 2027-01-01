// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import JSZip from 'jszip'
import { DOCX_DRAW_LIMIT, DOCX_FRAME_SANDBOX, DOCX_MAX_LINKS, linkParts, DOCX_MAX_TAGS, DOCX_MAX_UNPACKED, DOCX_MAX_WORD, cleanDocxDom, docxFrameDocument, docxToFrame, drawDocx, pagesWidth, safeHref, watchDocxFrame } from '@/lib/docx-frame'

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
  // SYN-162: the frame could open a new tab, so that a link of the file worked. A file can make one link as
  // large as its page, and then a press on any place of the preview opened an address that a stranger chose.
  it('allows nothing at all: a link of the file is not followed from the frame', () => {
    expect(DOCX_FRAME_SANDBOX).toBe('')
  })

  it('runs no script and is not the app\'s own origin: the two together would let a file read the session', () => {
    for (const flag of ['allow-scripts', 'allow-same-origin', 'allow-top-navigation', 'allow-forms', 'allow-modals', 'allow-downloads', 'allow-popups']) {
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

  it('has no `base`: nothing in the frame is followed, so nothing needs a target (SYN-162)', () => {
    expect(parsed(docxFrameDocument('', '')).querySelector('base')).toBeNull()
  })

  // Hostile: a style name of the file goes into the style sheet. It must not end the sheet and start markup.
  it('a "<" in the styles cannot end the style sheet', () => {
    const html = docxFrameDocument('.a { font-family: "x</style><script>window.__pwned = 1</script><style>" }', '<p>text</p>')
    expect(html).not.toMatch(/<\/style><script/i)
    expect(html).not.toMatch(/<script/i)
    expect(parsed(html).querySelector('script')).toBeNull()
  })

  it('the styles of the file come first, so a rule of the frame wins over the same rule of the file', () => {
    const html = docxFrameDocument('.docx-wrapper{background:gray;padding:30px}', '')
    expect(html.indexOf('.docx-wrapper{background:gray')).toBeGreaterThan(-1)
    expect(html.indexOf('.docx-wrapper{background:gray')).toBeLessThan(html.indexOf('.docx-wrapper{background:transparent'))
  })

  it('the page of the frame has no margin and no sideways scroll of its own', () => {
    expect(docxFrameDocument('', '')).toContain('body{margin:0;overflow-x:hidden}')
  })

  // Calibri and Cambria are not on a Mac, an iPad or Linux. A font of the computer stands in; no font is loaded.
  it('the two usual fonts of a Word file are drawn with a font that the computer has', () => {
    const html = docxFrameDocument('', '')
    expect(html).toContain('@font-face{font-family:"Calibri";font-weight:normal;font-style:normal;src:local("Calibri"),local("Carlito"),local("Helvetica Neue"),local("Arial")}')
    expect(html).toContain('@font-face{font-family:"Calibri";font-weight:bold;font-style:italic;src:local("Calibri Bold Italic"),local("Carlito Bold Italic"),local("Helvetica Neue Bold Italic"),local("Arial Bold Italic")}')
    expect(html).toContain('@font-face{font-family:"Cambria";font-weight:normal;font-style:normal;src:local("Cambria"),local("Caladea"),local("Georgia"),local("Times New Roman")}')
    expect(html, 'the frame itself asks for nothing at an address').not.toMatch(/url\(|@import/i)
  })
})

describe('cleanDocxDom — what the library drew, before it goes into the frame', () => {
  const clean = (html: string) => {
    const root = document.createElement('div')
    root.innerHTML = html
    cleanDocxDom(root)
    return root
  }
  /** The addresses that the cleaning gives for the list beside the preview. */
  const linksOf = (html: string) => {
    const root = document.createElement('div')
    root.innerHTML = html
    return cleanDocxDom(root)
  }

  it('keeps the text, the layout and a picture that is in the file', () => {
    const root = clean('<section class="docx" style="width: 612pt"><p style="color: red">Priya <b>Raman</b></p><img src="data:image/png;base64,iVBORw0KGgo="></section>')
    expect(root.querySelector('section')?.getAttribute('style')).toBe('width: 612pt')
    expect(root.querySelector('p')?.innerHTML).toBe('Priya <b>Raman</b>')
    expect(root.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
  })

  it('a picture of a drawing that is in the file stays too', () => {
    const root = clean('<svg><image xlink:href="data:image/png;base64,iVBORw0KGgo="></image><image href="data:image/jpeg;base64,/9j/4AAQ"></image></svg>')
    const [one, two] = Array.from(root.querySelectorAll('image'))
    expect(one.getAttribute('xlink:href')).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(two.getAttribute('href')).toBe('data:image/jpeg;base64,/9j/4AAQ')
  })

  // SYN-162: no link of the file can be pressed in the frame. Its address goes to the list beside the preview.
  it('a web link and an email link keep their text and lose their address, and the addresses are given back in order', () => {
    const html = '<a href="https://example.com/portfolio" target="_blank">portfolio</a><a href="mailto:priya@example.com">mail</a>'
    const root = clean(html)
    const links = Array.from(root.querySelectorAll('a'))
    expect(links.map((a) => a.textContent)).toEqual(['portfolio', 'mail'])
    for (const a of links) expect(a.getAttributeNames(), a.textContent ?? '').toEqual([])
    expect(linksOf(html)).toEqual({ links: ['https://example.com/portfolio', 'mailto:priya@example.com'], more: 0 })
  })

  it('gives an address one time, however often the file links to it', () => {
    expect(linksOf('<a href="https://example.com/a">one</a><a href="https://example.com/b">two</a><a href="https://EXAMPLE.com/a">three</a>'))
      .toEqual({ links: ['https://example.com/a', 'https://example.com/b'], more: 0 })
  })

  it('a file with no link gives an empty list', () => {
    expect(linksOf('<p>Priya Raman</p>')).toEqual({ links: [], more: 0 })
  })

  it('boundaries: lists at most DOCX_MAX_LINKS addresses and says how many more the file has', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `<a href="https://example.com/${i}">x</a>`).join('')
    expect(linksOf(many(DOCX_MAX_LINKS))).toMatchObject({ more: 0 })
    const over = linksOf(many(DOCX_MAX_LINKS + 3))
    expect(over.links).toHaveLength(DOCX_MAX_LINKS)
    expect(over.links.at(-1)).toBe(`https://example.com/${DOCX_MAX_LINKS - 1}`)
    expect(over.more).toBe(3)
  })

  // The hostile file of SYN-162: the whole page is one link.
  it('a link that is as large as the page cannot be pressed: it has no address in the frame', () => {
    const root = clean('<a href="https://evil.example/login" style="position:fixed;inset:0;display:block"><p>Priya Raman</p></a>')
    expect(root.querySelector('a')?.hasAttribute('href')).toBe(false)
    expect(root.querySelector('[href]')).toBeNull()
  })

  // Hostile cases, one for each way a file could get script or an outside address into the page.
  it('a link with any other scheme keeps its text and loses its address', () => {
    const root = clean('<a href="javascript:alert(1)">one</a><a href="data:text/html,<script>alert(1)</script>">two</a><a href="#top">three</a>')
    const links = Array.from(root.querySelectorAll('a'))
    expect(links.map((a) => a.textContent)).toEqual(['one', 'two', 'three'])
    for (const a of links) expect(a.hasAttribute('href'), a.textContent ?? '').toBe(false)
    expect(linksOf('<a href="javascript:alert(1)">one</a><a href="data:text/html,x">two</a><a href="#top">three</a>')).toEqual({ links: [], more: 0 })
  })

  // The library draws none of these. They are taken out all the same: an `area` is a link with another name, and
  // the text of a `noscript` is markup for a frame that runs no script.
  it('an image map and a noscript are taken out whole', () => {
    const root = clean('<p>kept</p><map name="m"><area href="https://evil.example/" shape="rect" coords="0,0,9,9"></map><noscript><a href="https://evil.example/">x</a></noscript>')
    expect(root.innerHTML).toBe('<p>kept</p>')
  })

  it('a link of a drawing is not in the list', () => {
    expect(linksOf('<svg><a href="https://example.com/portfolio"><text>x</text></a></svg>')).toEqual({ links: [], more: 0 })
  })

  it('removes an element that runs or loads something', () => {
    const root = clean('<p>kept</p><script>window.__pwned = 1</script><iframe srcdoc="<script>1</script>"></iframe><object data="x"></object><embed src="x"><link rel="stylesheet" href="https://evil.example/x.css"><meta http-equiv="refresh" content="0;url=https://evil.example"><base href="https://evil.example/"><style>@import url(https://evil.example/x.css);</style><audio autoplay></audio><video autoplay></video>')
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
    const root = clean('<img src="https://evil.example/pixel.png" srcset="https://evil.example/2x.png 2x"><img src="//evil.example/p.png"><img src="https://evil.example/q.png#data:image/png;base64,AAAA"><img src="data:text/html,<script>1</script>"><svg><image href="https://evil.example/a.png" xlink:href="https://evil.example/b.png"></image><a href="javascript:alert(1)"><text>x</text></a><use href="https://evil.example/s.svg#x"></use></svg>')
    expect(root.innerHTML).not.toContain('evil.example')
    expect(root.innerHTML).not.toContain('javascript:')
    expect(root.innerHTML).not.toContain('data:text/html')
  })

  it('a link of a drawing is not a link of the text: it loses its address, a web address too', () => {
    const root = clean('<svg><a href="https://example.com/portfolio"><text>x</text></a></svg>')
    expect(root.querySelector('a')?.getAttributeNames()).toEqual([])
  })

  // A picture may stay as data. A link may not go to data: the frame would then show a page that the file wrote.
  it('a link of a drawing loses a data address too, also one that says it is a picture', () => {
    const root = clean('<svg><a href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E" xlink:href="data:image/png;base64,iVBORw0KGgo="><text>x</text></a></svg>')
    expect(root.querySelector('a')?.getAttributeNames()).toEqual([])
  })

  // What was tested is what is written: the address as `URL` reads it. The text of a file can have a space of
  // a kind (U+00A0) that `trim()` takes off and that the address reader of a browser does not.
  it('an address in the list is as it was tested, with no space of any kind around it', () => {
    expect(linksOf('<a href="\u00a0 HTTPS://Example.com/portfolio \u2003">portfolio</a>').links).toEqual(['https://example.com/portfolio'])
  })

  // `ping` is an address that the browser calls when the link is followed: it would tell a server who followed it.
  it('a link loses a second address that the browser calls, and that address is not in the list', () => {
    const html = '<a href="https://example.com/portfolio" ping="https://evil.example/seen">portfolio</a>'
    expect(clean(html).querySelector('a')!.getAttributeNames()).toEqual([])
    expect(linksOf(html).links).toEqual(['https://example.com/portfolio'])
  })

  // The page is written out as HTML. There an attribute of the XLink namespace is "xlink:href", whatever its prefix was.
  it('an address attribute goes by its own name, whatever its prefix', () => {
    const root = document.createElement('div')
    const image = document.createElementNS('http://www.w3.org/2000/svg', 'image')
    image.setAttributeNS('http://www.w3.org/1999/xlink', 'foo:href', 'https://evil.example/a.png')
    image.setAttribute('bar:src', 'https://evil.example/b.png')
    root.appendChild(image)
    cleanDocxDom(root)
    expect(image.getAttributeNames()).toEqual([])
  })

  // An animation of a drawing writes an attribute after the cleaning: an address into a link. A template holds
  // markup that the cleaning does not see, and that a browser can put into the page.
  it('removes an animation of a drawing, and a template', () => {
    const root = clean('<p>kept</p><svg><a><set attributeName="href" to="https://evil.example/"></set><animate attributeName="xlink:href" values="https://evil.example/"></animate><text>x</text></a></svg><template shadowrootmode="open"><a href="javascript:alert(1)">y</a></template>')
    expect(root.querySelectorAll('set, animate, template')).toHaveLength(0)
    expect(root.innerHTML).not.toContain('evil.example')
    expect(root.innerHTML).not.toContain('javascript:')
    expect(root.querySelector('p')?.textContent).toBe('kept')
  })

  it('a table or a cell has no picture at an address behind it', () => {
    const root = clean('<table background="https://evil.example/t.png"><tbody><tr><td background="https://evil.example/c.png">x</td></tr></tbody></table>')
    expect(root.innerHTML).not.toContain('evil.example')
    expect(root.querySelector('td')?.textContent).toBe('x')
  })
})

// SYN-162: the list shows where an address goes before it is pressed. The text of a link in a file can say
// anything; the host is what the browser will really open.
describe('linkParts — what the list beside the preview shows for an address', () => {
  it('a web address: its host, and the whole address', () => {
    expect(linkParts('https://example.com/portfolio?x=1')).toEqual({ host: 'example.com', address: 'https://example.com/portfolio?x=1' })
  })

  it('an email address: the address itself', () => {
    expect(linkParts('mailto:priya@example.com')).toEqual({ host: 'priya@example.com', address: 'mailto:priya@example.com' })
  })

  // An email address is shown as the browser holds it, with its percent codes: decoded, letters of another
  // script and marks that turn the direction of text would make one address read as another.
  it('hostile: an email address in letters of another script, or with a mark that turns the text, is shown in codes', () => {
    expect(linkParts('mailto:a@\u0455ynthire.com').host).toBe('a@%D1%95ynthire.com')
    expect(linkParts('mailto:moc.erihtnys%E2%80%AE@evil.example').host).toBe('moc.erihtnys%E2%80%AE@evil.example')
  })

  it('invalid input: an email address with a bad percent code does not throw', () => {
    expect(linkParts('mailto:a%ZZ@example.com').host).toBe('a%ZZ@example.com')
  })

  it('hostile: a name before "@" does not pass for the host', () => {
    expect(linkParts('https://synthire.com@evil.example/login').host).toBe('evil.example')
  })

  it('hostile: a host in letters of another script is shown as the browser sends it', () => {
    expect(linkParts('https://s\u0443nthire.com/login').host).toMatch(/^xn--/)
  })

  it('a port is part of the host', () => {
    expect(linkParts('http://example.com:8080/x').host).toBe('example.com:8080')
  })

  it('invalid input: something that is no address has no host', () => {
    expect(linkParts('not an address')).toEqual({ host: '', address: 'not an address' })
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
})

/**
 * From what the library drew to the page of the frame. The library draws no text
 * in this suite (see above), so here another one stands in for it: it "draws" one
 * page of 595.3pt with `lib.page` on it, and counts how often it is called.
 */
describe('docxToFrame — from the file to the page of the frame', () => {
  // What a hostile file could make the library draw: a handler, a script and a script link.
  const TEXT = '<p onclick="steal()">Priya Raman<script>steal()</script><a href="javascript:steal()">site</a></p>'
  // `draws` is what the library makes with the hook `h` of its options: a text, or an element with a tag name and children.
  const lib = { calls: 0, file: null as unknown, options: undefined as Record<string, unknown> | undefined, page: TEXT, draws: ['Priya Raman'] as unknown[], made: 0 }
  let file: Blob
  beforeAll(async () => {
    file = await docx(p('Priya Raman'))
    vi.doMock('docx-preview', () => ({
      // The library's own `h`: it makes the node.
      defaultOptions: { h: () => { lib.made += 1; return document.createTextNode('') } },
      renderAsync: async (given: Blob, body: HTMLElement, styles: HTMLElement, options: { h: (node: unknown) => Node }) => {
        lib.calls += 1
        lib.file = given
        lib.options = options
        for (const node of lib.draws) options.h(node)
        styles.innerHTML = '<style>.docx p{margin:0}</style>'
        body.innerHTML = `<div class="docx-wrapper"><section class="docx" style="width: 595.3pt">${lib.page}</section></div>`
      },
    }))
  })
  beforeEach(() => { lib.calls = 0; lib.page = TEXT; lib.draws = ['Priya Raman']; lib.made = 0 })
  afterAll(() => { vi.doUnmock('docx-preview') })

  /** A ZIP as a program writes it: packed, so a part of nothing but zeros is a few kilobytes in the file. */
  const zipped = async (parts: Record<string, Uint8Array>): Promise<Blob> => {
    const zip = new JSZip()
    for (const [name, data] of Object.entries(parts)) zip.file(name, data)
    return new Blob([await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })])
  }

  const paragraphs = (n: number) => new TextEncoder().encode('<w:p/>'.repeat(n))

  it('what the library drew is cleaned before it is the page of the frame', async () => {
    const { html } = await docxToFrame(file)
    // Read as text first: a script that is still there must fail this line, not run in the suite's DOM.
    expect(html).not.toMatch(/<script|onclick|javascript:/i)
    expect(parsed(html).querySelector('section.docx')?.textContent).toBe('Priya Ramansite')
    // The styles of the file are in the page too.
    expect(html).toContain('.docx p{margin:0}')
  })

  it('the width is that of the widest page, 12 px at each side and 16 px for a scrollbar that takes width', async () => {
    // 595.3pt is 794 px. Without the room at the sides the frame cut the shadow of the page.
    expect((await docxToFrame(file)).width).toBe(794 + 2 * 12 + 16)
  })

  it('gives the library the file itself, and asks for pictures as data, for no font of the file and for no HTML that the file brings', async () => {
    await docxToFrame(file)
    expect(lib.file).toBe(file)
    expect(lib.options).toMatchObject({ inWrapper: true, useBase64URL: true, ignoreFonts: true, renderAltChunks: false })
  })

  it('a file whose pages have no text, picture, drawing or table is refused: an empty page says nothing', async () => {
    for (const page of ['', '<p></p>', '<p> \n\t </p><p>&nbsp;</p>']) {
      lib.page = page
      await expect(docxToFrame(file), JSON.stringify(page)).rejects.toThrow('nothing to show')
    }
  })

  it('a file with an empty page and a page with text is shown', async () => {
    // The first page ends here and a second one, with nothing on it, starts.
    lib.page = '<p>Priya Raman</p></section><section class="docx" style="width: 595.3pt">'
    const { html } = await docxToFrame(file)
    expect(parsed(html).querySelectorAll('section.docx')).toHaveLength(2)
  })

  it('a page with only a picture, a drawing or a table is shown: a resume can be one picture', async () => {
    for (const page of ['<img src="data:image/png;base64,iVBORw0KGgo=">', '<svg></svg>', '<table><tbody><tr><td></td></tr></tbody></table>']) {
      lib.page = page
      await expect(docxToFrame(file), page).resolves.toMatchObject({ width: 834 })
    }
  })

  /**
   * A file of a few kilobytes can unpack to gigabytes. The browser unpacks the
   * file in the page, so such a file would stop the page of its candidate for
   * every person who opens it. The parts are unpacked and counted, and nothing
   * of them is kept, before the library reads the file.
   */
  it('a small file that unpacks to more than the limit is refused, and the library does not read it', async () => {
    const bomb = await zipped({ 'word/document.xml': new Uint8Array(DOCX_MAX_UNPACKED + 1) })
    expect(bomb.size, 'the file itself is small').toBeLessThan(200_000)
    await expect(docxToFrame(bomb)).rejects.toThrow('too large')
    expect(lib.calls).toBe(0)
  }, 30_000)

  // JSZip writes the folder "word/" before a part in it. A part with no folder is the first part of its file.
  it('the first part of a file is counted like every other', async () => {
    await expect(docxToFrame(await zipped({ 'document.xml': new Uint8Array(DOCX_MAX_UNPACKED + 1) }))).rejects.toThrow('too large')
    await expect(docxToFrame(await zipped({ 'document.xml': paragraphs(DOCX_MAX_TAGS + 1) }))).rejects.toThrow('too large')
    expect(lib.calls).toBe(0)
  }, 30_000)

  it('the limit is for all the parts of the file together', async () => {
    const half = new Uint8Array(DOCX_MAX_UNPACKED / 2 + 1)
    await expect(docxToFrame(await zipped({ 'word/document.xml': half, 'word/styles.xml': half }))).rejects.toThrow('too large')
    expect(lib.calls).toBe(0)
  }, 30_000)

  it('a file that unpacks to the limit exactly is drawn', async () => {
    await expect(docxToFrame(await zipped({ 'word/document.xml': new Uint8Array(DOCX_MAX_UNPACKED) }))).resolves.toMatchObject({ width: 834 })
    expect(lib.calls).toBe(1)
  }, 30_000)

  /**
   * The bytes are not the whole of it. `<w:p/>` is 6 bytes and one paragraph for
   * the page to draw: 3.48 million of them are below the limit of bytes, in a file
   * of 31 KB, and WebKit did not answer for 11 seconds while it drew them. Each
   * "<" starts a tag, so the tags are counted too.
   */
  it('a small file with more tags than the limit is refused, and the library does not read it', async () => {
    const many = await zipped({ 'word/document.xml': paragraphs(DOCX_MAX_TAGS + 1) })
    expect(many.size, 'the file itself is small').toBeLessThan(200_000)
    await expect(docxToFrame(many)).rejects.toThrow('too large')
    expect(lib.calls).toBe(0)
  })

  it('the limit of tags is for all the parts of the file together', async () => {
    const half = paragraphs(DOCX_MAX_TAGS / 2 + 1)
    await expect(docxToFrame(await zipped({ 'word/document.xml': half, 'word/styles.xml': half }))).rejects.toThrow('too large')
    expect(lib.calls).toBe(0)
  })

  it('a ">" is not a tag: a text can have any number of them', async () => {
    const text = new TextEncoder().encode('<w:t>' + '>'.repeat(DOCX_MAX_TAGS + 1) + '</w:t>')
    await expect(docxToFrame(await zipped({ 'word/document.xml': text }))).resolves.toMatchObject({ width: 834 })
  })

  it('a file with as many tags as the limit is drawn', async () => {
    await expect(docxToFrame(await zipped({ 'word/document.xml': paragraphs(DOCX_MAX_TAGS) }))).resolves.toMatchObject({ width: 834 })
    expect(lib.calls).toBe(1)
  })

  /**
   * WebKit breaks a long word in a time that grows with the square of its length
   * (the styles of the library let a word break): one word of 1 MB stopped the
   * page for 9 seconds, one of 2 MB for 37. Chrome does not have this.
   */
  it('a file with a piece of text that is longer than the limit and has no space in it is refused', async () => {
    lib.page = `<p><span>${'A'.repeat(DOCX_MAX_WORD + 1)}</span></p>`
    await expect(docxToFrame(file)).rejects.toThrow('too large')
  })

  // The styles of a file can put any two elements on one line, so an element does not end the piece.
  it('the piece can be in many elements, and in more than one paragraph', async () => {
    for (const page of [
      `<p>${`<span>${'A'.repeat(100)}</span>`.repeat(DOCX_MAX_WORD / 100 + 1)}</p>`,
      `<p>${'A'.repeat(DOCX_MAX_WORD / 2 + 1)}</p><p>${'B'.repeat(DOCX_MAX_WORD / 2)}</p>`,
    ]) {
      lib.page = page
      await expect(docxToFrame(file), page.slice(0, 40)).rejects.toThrow('too large')
    }
  })

  it('a space that does not break a line does not end the piece', async () => {
    // U+00A0 and U+202F are spaces at which a browser does not break a line. Each half alone is below the limit.
    for (const space of ['\u00a0', '\u202f']) {
      lib.page = `<p>${'A'.repeat(DOCX_MAX_WORD / 2)}${space}${'B'.repeat(DOCX_MAX_WORD / 2)}</p>`
      await expect(docxToFrame(file), `U+${space.charCodeAt(0).toString(16)}`).rejects.toThrow('too large')
    }
  })

  it('pieces of the limit exactly, with a space, a tab or a line end between them, are drawn', async () => {
    const piece = 'A'.repeat(DOCX_MAX_WORD)
    lib.page = `<p>${piece} ${piece}\t${piece}\n${piece}\r${piece}</p>`
    await expect(docxToFrame(file)).resolves.toMatchObject({ width: 834 })
  })

  /**
   * A file can have the library draw far more than the file holds. A header is
   * drawn again on each page: a file of 3 KB (a header of 3,000 paragraphs, 3,000
   * page breaks) is below the limit of tags and asks for 9 million paragraphs,
   * and the tab of Chrome crashed. A picture is read from the file again for each
   * place that shows it. So what the library draws is counted while it draws:
   * it makes each node with the hook `h`, and gives it each piece of text.
   */
  it('the library makes its nodes with the hook of the app, and the hook gives each one to the library\'s own', async () => {
    lib.draws = ['Priya Raman', { tagName: 'p' }, { tagName: 'span', children: ['a text'] }]
    await docxToFrame(file)
    expect(lib.made).toBe(3)
  })

  // The library gives `children: null` for an element with nothing in it, and a property with no value.
  it('an element that the library gives with no children and with a property of no value is drawn', async () => {
    lib.draws = [{ tagName: 'p', className: undefined, lang: undefined, style: {}, children: null }]
    await expect(docxToFrame(file)).resolves.toMatchObject({ width: 834 })
    expect(lib.made).toBe(1)
  })

  it('a file that has the library draw more nodes than the limit of tags is refused', async () => {
    lib.draws = Array.from({ length: DOCX_MAX_TAGS + 1 }, () => ({ tagName: 'p' }))
    await expect(docxToFrame(file)).rejects.toThrow('too large')
    // The node above the limit is not made.
    expect(lib.made).toBe(DOCX_MAX_TAGS)
  })

  it('a file that has the library draw as many nodes as the limit of tags is drawn', async () => {
    lib.draws = Array.from({ length: DOCX_MAX_TAGS }, () => ({ tagName: 'p' }))
    await expect(docxToFrame(file)).resolves.toMatchObject({ width: 834 })
  })

  it('a file that has the library draw more characters than the limit of bytes is refused', async () => {
    const half = 'A'.repeat(DOCX_MAX_UNPACKED / 2)
    // A text of its own, and a text that is the child of an element: a style sheet is the child of its element.
    for (const draws of [[half, half + 'B'], [{ tagName: 'style', children: [half] }, { tagName: 'span', children: [{ tagName: 'b' }, half + 'B'] }]]) {
      lib.draws = draws
      await expect(docxToFrame(file)).rejects.toThrow('too large')
    }
  })

  it('a file that has the library draw as many characters as the limit of bytes is drawn', async () => {
    const half = 'A'.repeat(DOCX_MAX_UNPACKED / 2)
    // The name of an element is a string that the library gives too.
    lib.draws = [half, { tagName: 'style', children: [half.slice('style'.length)] }]
    await expect(docxToFrame(file)).resolves.toMatchObject({ width: 834 })
  })

  /**
   * Text is not only in a text. A header with one bookmark whose name has 5 million
   * characters, or with one font name of that length, on 501 pages crashed
   * Chrome and WebKit: the
   * name is an attribute of an element, the font a value of its style. So each
   * string that the library gives to the hook is counted.
   */
  it('a file that has the library put more characters than the limit of bytes into an attribute or a style is refused', async () => {
    const long = 'A'.repeat(DOCX_MAX_UNPACKED)
    // An attribute, a value of a style, and a style that is one text (a VML drawing).
    for (const element of [{ tagName: 'span', id: long }, { tagName: 'span', style: { fontFamily: long } }, { tagName: 'svg', style: long }]) {
      lib.draws = [element]
      await expect(docxToFrame(file), `${Object.keys(element)[1]} must count`).rejects.toThrow('too large')
    }
  })

  it('a file that has the library put as many characters as the limit of bytes into attributes and styles is drawn', async () => {
    const rest = 'A'.repeat(DOCX_MAX_UNPACKED / 2 - 'span'.length)
    // A node that is the child of an element was counted when the library made it.
    lib.draws = [{ tagName: 'span', id: rest, children: [document.createTextNode('counted before')] }, { tagName: 'span', style: { fontFamily: rest } }]
    await expect(docxToFrame(file)).resolves.toMatchObject({ width: 834 })
  })

  /**
   * The library reads a picture from the file again for each place that shows
   * it, and the hook does not see which picture. So each place counts as the
   * largest part of the file, and ten times the limit of bytes may be read.
   */
  it('a file that shows its pictures at more places than ten times the limit of bytes allows is refused', async () => {
    const MB = 1024 * 1024
    const withPicture = await zipped({ 'word/document.xml': new TextEncoder().encode('<w:p/>'), 'word/media/a.png': new Uint8Array(MB) })
    const places = (10 * DOCX_MAX_UNPACKED) / MB
    // A picture of the text is `img`; a picture of a VML drawing is `image`.
    lib.draws = [...Array.from({ length: places / 2 }, () => ({ tagName: 'img' })), ...Array.from({ length: places / 2 + 1 }, () => ({ tagName: 'image' }))]
    await expect(docxToFrame(withPicture)).rejects.toThrow('too large')
    lib.draws = Array.from({ length: places }, () => ({ tagName: 'img' }))
    await expect(docxToFrame(withPicture)).resolves.toMatchObject({ width: 834 })
  })

  it('the largest part is the measure of a picture, not all the parts together', async () => {
    const MB = 1024 * 1024
    // Two parts of 1 MB: 200 places are 200 MB by the largest part, and would be 400 MB by the two together.
    const two = await zipped({ 'word/media/a.png': new Uint8Array(MB), 'word/media/b.png': new Uint8Array(MB), 'word/document.xml': new TextEncoder().encode('<w:p/>') })
    lib.draws = Array.from({ length: (10 * DOCX_MAX_UNPACKED) / MB }, () => ({ tagName: 'img' }))
    await expect(docxToFrame(two)).resolves.toMatchObject({ width: 834 })
  })

  it('a file with small parts may show a picture at many places', async () => {
    lib.draws = Array.from({ length: 5000 }, () => ({ tagName: 'img' }))
    await expect(docxToFrame(file)).resolves.toMatchObject({ width: 834 })
  })

  // The hook is an option that the library calls "experimental". If a later version does not call it, nothing is counted.
  it('a drawing that the hook did not count is not shown', async () => {
    lib.draws = []
    await expect(docxToFrame(file)).rejects.toThrow('could not count')
  })

  /**
   * Chrome drew a page with 40 MB of pictures and crashed with 80 MB. A file
   * that the API takes has 10 MB at the most, and a picture is in the page as
   * base64 text, a third longer.
   */
  it('a page of more characters than twice the limit of bytes is refused', async () => {
    const picture = (chars: number) => `<img src="data:image/png;base64,${'A'.repeat(chars)}">`
    lib.page = picture(1000)
    const fixed = (await docxToFrame(file)).html.length - 1000
    lib.page = picture(2 * DOCX_MAX_UNPACKED - fixed)
    expect((await docxToFrame(file)).html).toHaveLength(2 * DOCX_MAX_UNPACKED)
    lib.page = picture(2 * DOCX_MAX_UNPACKED - fixed + 1)
    await expect(docxToFrame(file)).rejects.toThrow('too large')
  }, 60_000)

  /**
   * The hook does not see an attribute that the library sets after it made the
   * element (a VML drawing), and a picture is read later. Chrome and WebKit
   * crashed with a file that put 2.5 GB of text into attributes that the hook
   * sees; the same amount in attributes that it does not see was not tried
   * without this count. So the attributes are measured first, and a page above
   * the limit is not written out as text.
   */
  it('a page with more characters in its attributes than twice the limit of bytes is not written out as text', async () => {
    let proto = Object.getPrototypeOf(document.createElement('div'))
    while (!Object.getOwnPropertyDescriptor(proto, 'innerHTML')) proto = Object.getPrototypeOf(proto)
    const written = vi.spyOn(proto, 'innerHTML', 'get')
    try {
      await docxToFrame(file)
      expect(written, 'a page that is shown is written out once').toHaveBeenCalledTimes(1)
      const drawing = (chars: number) => `<svg><rect fill="${'A'.repeat(chars)}"></rect></svg>`
      // The other attributes of the page that the stand-in draws: the two class names and the width of the page.
      const others = 'docx-wrapper'.length + 'docx'.length + 'width: 595.3pt'.length
      // At the limit exactly the page is written out, and then refused by its whole size.
      written.mockClear()
      lib.page = drawing(2 * DOCX_MAX_UNPACKED - others)
      await expect(docxToFrame(file)).rejects.toThrow('too large')
      expect(written).toHaveBeenCalledTimes(1)
      written.mockClear()
      lib.page = drawing(2 * DOCX_MAX_UNPACKED - others + 1)
      await expect(docxToFrame(file)).rejects.toThrow('too large')
      expect(written).not.toHaveBeenCalled()
    } finally {
      written.mockRestore()
    }
  }, 60_000)

  // Each limit is a number that was measured in the two browsers (see lib/docx-frame.ts). A change of one is a change of this line.
  it('the three limits are 20 MB, 300,000 tags and 10,000 characters', () => {
    expect([DOCX_MAX_UNPACKED, DOCX_MAX_TAGS, DOCX_MAX_WORD]).toEqual([20 * 1024 * 1024, 300_000, 10_000])
  })

  it('a file with a damaged part is refused: the page does not wait for it for ever', async () => {
    const bytes = new Uint8Array(await (await zipped({ 'word/document.xml': new TextEncoder().encode('<w:p>Priya Raman</w:p>'.repeat(5000)) })).arrayBuffer())
    // The folder "word/" has a header of 35 bytes and no data; the part has a header of 47 bytes. Its packed data starts at 82.
    bytes.fill(0xff, 90, 130)
    await expect(docxToFrame(new Blob([bytes]))).rejects.toThrow()
    expect(lib.calls).toBe(0)
  })

  it('a file that is not a ZIP is refused before the library reads it', async () => {
    await expect(docxToFrame(new Blob(['%PDF-1.4 not a zip']))).rejects.toThrow()
    expect(lib.calls).toBe(0)
  })

  /**
   * SYN-163 — the counts do not see every file that stops the page or crashes its
   * tab. So the browser keeps a mark for a file while it is drawn, and takes the
   * mark off only when the drawing ended in time. A file that still has its mark
   * (the tab crashed, was closed while it did not answer, or the drawing was too
   * slow) is not drawn again in that browser.
   */
  describe('drawDocx — a file whose drawing did not end in time is not drawn again', () => {
    const marks = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    /** The clock of the drawing: 0 when it starts, `end` at every later reading. */
    const drawingTakes = (end: number) => {
      let readings = 0
      vi.spyOn(performance, 'now').mockImplementation(() => (readings++ ? end : 0))
    }
    beforeEach(() => localStorage.clear())
    afterEach(() => { vi.restoreAllMocks() })

    it('the limit is 5 seconds', () => {
      expect(DOCX_DRAW_LIMIT).toBe(5_000)
    })

    it('a file is drawn as docxToFrame draws it, and no mark of it stays', async () => {
      const drawn = await drawDocx(file)
      expect(drawn).toEqual({ ...(await docxToFrame(file)), id: expect.stringMatching(/^[0-9a-f]{64}$/) })
      expect(marks()).toEqual([])
    })

    it('the mark is in the store of the browser while the library draws', async () => {
      let during: (string | null)[] = []
      // The stand-in gives this to the hook while it draws: reading its tag name is "while the library draws".
      lib.draws = [{ get tagName() { during = marks(); return 'p' } }]
      const { id } = await drawDocx(file)
      expect(during).toEqual([`synthire_docx_stopped:${id}`])
      expect(marks()).toEqual([])
    })

    it('a file that is drawn too slowly is not shown, and its mark stays', async () => {
      drawingTakes(DOCX_DRAW_LIMIT + 1)
      await expect(drawDocx(file)).rejects.toThrow('stopped the page')
      expect(lib.calls).toBe(1)
      expect(marks()).toHaveLength(1)
    })

    it('exactly at the limit is in time', async () => {
      drawingTakes(DOCX_DRAW_LIMIT)
      await expect(drawDocx(file)).resolves.toBeTruthy()
      expect(marks()).toEqual([])
    })

    it('a file with a mark is not given to the library and keeps its mark; the same bytes in another file too', async () => {
      drawingTakes(DOCX_DRAW_LIMIT + 1)
      await expect(drawDocx(file)).rejects.toThrow('stopped the page')
      vi.restoreAllMocks()
      lib.calls = 0
      await expect(drawDocx(file)).rejects.toThrow('stopped the page')
      await expect(drawDocx(new Blob([await file.arrayBuffer()]))).rejects.toThrow('stopped the page')
      expect(lib.calls).toBe(0)
      expect(marks()).toHaveLength(1)
      // The mark is of one file: another one is drawn.
      await expect(drawDocx(await docx(p('Sam Okafor')))).resolves.toBeTruthy()
      expect(lib.calls).toBe(1)
    })

    // React runs an effect two times in development: the second drawing must not find the mark of the first.
    it('two drawings of one file at the same time are one drawing, and the file is not taken for one that stopped the page', async () => {
      const [first, second] = await Promise.all([drawDocx(file), drawDocx(new Blob([await file.arrayBuffer()]))])
      expect(second).toEqual(first)
      expect(lib.calls).toBe(1)
      expect(marks()).toEqual([])
      // It has ended: the next one is a drawing of its own.
      await drawDocx(file)
      expect(lib.calls).toBe(2)
    })

    it('a drawing that failed is not kept: the next one asks the store again', async () => {
      drawingTakes(DOCX_DRAW_LIMIT + 1)
      await expect(drawDocx(file)).rejects.toThrow('stopped the page')
      vi.restoreAllMocks()
      localStorage.clear()
      await expect(drawDocx(file)).resolves.toBeTruthy()
    })

    it('a file that is refused in time leaves no mark, and the screen gets the refusal', async () => {
      const refusal = await drawDocx(new Blob(['%PDF-1.4 not a zip'])).catch((e: Error) => e.message)
      expect(refusal).toMatch(/zip/i)
      expect(marks()).toEqual([])
    })

    // Hostile: a file can be made to be refused only after it stopped the page.
    it('a refusal that came late leaves the mark, under the SHA-256 of the bytes of the file', async () => {
      drawingTakes(DOCX_DRAW_LIMIT + 1)
      const refusal = await drawDocx(new Blob(['abc'])).catch((e: Error) => e.message)
      expect(refusal).toMatch(/zip/i)
      expect(marks()).toEqual(['synthire_docx_stopped:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'])
    })

    it('a browser whose store cannot be used still draws the file', async () => {
      const refuse = vi.fn(() => { throw new Error('QuotaExceededError') })
      vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
      try {
        await expect(drawDocx(file)).resolves.toBeTruthy()
        // It was asked for the mark, to set it and to take it off.
        expect(refuse).toHaveBeenCalledTimes(3)
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })
})

/**
 * SYN-163 — the library has drawn, and the browser has still to draw the frame.
 * A hand-made file stopped the page of WebKit for 58 seconds at this point.
 */
describe('watchDocxFrame — the first drawing of the frame by the browser', () => {
  const ID = 'a'.repeat(64)
  const mark = () => localStorage.getItem(`synthire_docx_stopped:${ID}`)
  let clock = 0
  let visible = true
  let frame: HTMLIFrameElement
  let stopped: ReturnType<typeof vi.fn<() => void>>
  /** The tab is shown or hidden, and the browser says so. */
  const show = (now: boolean) => { visible = now; document.dispatchEvent(new Event('visibilitychange')) }
  const load = () => frame.dispatchEvent(new Event('load'))
  /** The browser draws the page `n` times. */
  const frames = (n = 2) => { vi.advanceTimersByTime(16 * n) }

  beforeEach(() => {
    localStorage.clear()
    clock = 0
    visible = true
    // Timers and frames by hand; the clock of the watch is `clock`: a page that is stopped runs no timer while the clock goes on.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') })
    frame = document.createElement('iframe')
    stopped = vi.fn<() => void>()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (document as unknown as Record<string, unknown>).visibilityState
  })

  it('marks the file when the frame comes into the page, and takes the mark off when the browser drew twice after the frame loaded', () => {
    const stop = watchDocxFrame(ID, frame, stopped)
    expect(mark()).toBe('1')
    // Not loaded yet: drawings of the page alone end nothing.
    frames()
    expect(mark()).toBe('1')
    load()
    // One drawing is not enough: a frame callback runs before the browser draws.
    frames(1)
    expect(mark()).toBe('1')
    frames(1)
    expect(mark()).toBeNull()
    // Nothing more is watched: the tab can go and come back, and the time can pass.
    show(false)
    show(true)
    expect(mark()).toBeNull()
    vi.advanceTimersByTime(DOCX_DRAW_LIMIT)
    stop()
    expect(stopped).not.toHaveBeenCalled()
  })

  it('a page that stopped while the browser drew the frame: the screen is told, and the mark stays', () => {
    watchDocxFrame(ID, frame, stopped)
    load()
    clock = DOCX_DRAW_LIMIT + 1
    frames()
    expect(stopped).toHaveBeenCalledTimes(1)
    expect(mark()).toBe('1')
  })

  it('exactly at the limit the frame is in time', () => {
    watchDocxFrame(ID, frame, stopped)
    load()
    clock = DOCX_DRAW_LIMIT
    frames()
    expect(stopped).not.toHaveBeenCalled()
    expect(mark()).toBeNull()
  })

  it('a frame that has not loaded at the limit: the screen is told once, the mark stays, and nothing takes it off later', () => {
    watchDocxFrame(ID, frame, stopped)
    vi.advanceTimersByTime(DOCX_DRAW_LIMIT - 1)
    expect(stopped).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(stopped).toHaveBeenCalledTimes(1)
    // The clock of the watch still says "in time": the timer alone must never take the mark off.
    load()
    frames()
    show(false)
    show(true)
    frames()
    window.dispatchEvent(new Event('pagehide'))
    expect(mark()).toBe('1')
    expect(stopped).toHaveBeenCalledTimes(1)
  })

  it('a tab that is not shown is not watched: a browser draws nothing there, and the watch starts when the tab is shown', () => {
    visible = false
    watchDocxFrame(ID, frame, stopped)
    load()
    vi.advanceTimersByTime(2 * DOCX_DRAW_LIMIT)
    expect(mark()).toBeNull()
    show(true)
    expect(mark()).toBe('1')
    // The frame loaded while the tab was hidden: two drawings end the watch.
    frames()
    expect(mark()).toBeNull()
    expect(stopped).not.toHaveBeenCalled()
  })

  it('a tab that is hidden in time loses the mark, and the time starts again when the tab is shown', () => {
    watchDocxFrame(ID, frame, stopped)
    load()
    show(false)
    expect(mark()).toBeNull()
    // What the watch that ended had asked for does nothing.
    frames()
    vi.advanceTimersByTime(DOCX_DRAW_LIMIT)
    expect(stopped).not.toHaveBeenCalled()
    clock = 60_000
    show(true)
    expect(mark()).toBe('1')
    clock = 60_000 + DOCX_DRAW_LIMIT + 1
    frames()
    expect(stopped).toHaveBeenCalledTimes(1)
    expect(mark()).toBe('1')
  })

  // The one who looks at a page that does not answer goes to another tab. The browser says so only after the stop.
  it('a tab that is hidden after the page stopped: the screen is told, and the mark stays', () => {
    watchDocxFrame(ID, frame, stopped)
    clock = DOCX_DRAW_LIMIT + 1
    show(false)
    expect(stopped).toHaveBeenCalledTimes(1)
    expect(mark()).toBe('1')
  })

  it('a second "shown" while the watch runs does not start the time again', () => {
    watchDocxFrame(ID, frame, stopped)
    clock = DOCX_DRAW_LIMIT
    show(true)
    clock = DOCX_DRAW_LIMIT + 1
    load()
    frames()
    expect(stopped).toHaveBeenCalledTimes(1)
  })

  it('a page that is left in time loses the mark', () => {
    watchDocxFrame(ID, frame, stopped)
    window.dispatchEvent(new Event('pagehide'))
    expect(mark()).toBeNull()
    expect(stopped).not.toHaveBeenCalled()
  })

  it('a frame that leaves the page in time loses the mark, and is watched no more', () => {
    watchDocxFrame(ID, frame, stopped)()
    expect(mark()).toBeNull()
    load()
    show(false)
    show(true)
    window.dispatchEvent(new Event('pagehide'))
    vi.advanceTimersByTime(DOCX_DRAW_LIMIT)
    expect(mark()).toBeNull()
    expect(stopped).not.toHaveBeenCalled()
  })

  it('a frame that leaves the page late keeps the mark, and the screen that took it away is not told', () => {
    const stop = watchDocxFrame(ID, frame, stopped)
    clock = DOCX_DRAW_LIMIT + 1
    stop()
    expect(mark()).toBe('1')
    expect(stopped).not.toHaveBeenCalled()
  })
})
