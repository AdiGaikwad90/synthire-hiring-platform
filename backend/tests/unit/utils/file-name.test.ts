import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { uploadedFileName, FILE_NAME_MAX } from '../../../src/utils/file-name'

/**
 * SYN-116 — the name an uploaded file had is stored, to tell failed uploads
 * apart. It comes from the request, so it is cleaned before it is stored: the
 * app never uses it as a path, but it shows it.
 *
 * Error contract: N/A — the function never throws; what cannot be a name is null.
 */

describe('uploadedFileName — happy path', () => {
  it('keeps an ordinary file name as it is', () => {
    expect(uploadedFileName('Asha_Rao_CV.pdf')).toBe('Asha_Rao_CV.pdf')
  })
})

describe('uploadedFileName — positive variants', () => {
  it('keeps spaces, dots, brackets and a name with no ending', () => {
    expect(uploadedFileName('Asha Rao - CV (final) v2.1.docx')).toBe('Asha Rao - CV (final) v2.1.docx')
    expect(uploadedFileName('resume')).toBe('resume')
  })

  it('keeps letters of other scripts and an emoji', () => {
    expect(uploadedFileName('履歴書_山田.pdf')).toBe('履歴書_山田.pdf')
    expect(uploadedFileName('Résumé José 📄.pdf')).toBe('Résumé José 📄.pdf')
  })

  it('makes a run of spaces, tabs and line breaks one space, and drops the ones at the ends', () => {
    expect(uploadedFileName('  my \t\n  cv.pdf \r\n')).toBe('my cv.pdf')
  })

  // A tab or a line break is white space, not a control character to drop:
  // without the space, two words of the name would run together.
  it('makes one tab or one line break between two words a space', () => {
    expect(uploadedFileName('my\tcv\nfinal\r\nv2.pdf')).toBe('my cv final v2.pdf')
  })
})

describe('uploadedFileName — boundaries', () => {
  it('has a limit of 200 characters', () => {
    expect(FILE_NAME_MAX).toBe(200)
  })

  it('keeps a name of exactly the limit and cuts a longer one to it', () => {
    const at = `${'a'.repeat(FILE_NAME_MAX - 4)}.pdf`
    expect(uploadedFileName(at)).toBe(at)
    expect(uploadedFileName(`x${at}`)).toBe(`x${at}`.slice(0, FILE_NAME_MAX))
    expect(uploadedFileName('b'.repeat(5000))).toHaveLength(FILE_NAME_MAX)
  })

  // The limit counts code points, not code units: a cut in the middle of a
  // surrogate pair would store half a character, which is not text.
  it('does not cut a character of two code units in two', () => {
    const name = uploadedFileName('📄'.repeat(FILE_NAME_MAX + 5))!
    expect([...name]).toHaveLength(FILE_NAME_MAX)
    expect(name).toBe('📄'.repeat(FILE_NAME_MAX))
  })
  // The white space goes after the cut: a name must not end with a space that the cut left.
  it('does not end with a space when the cut falls after one', () => {
    expect(uploadedFileName(`${'a'.repeat(FILE_NAME_MAX - 1)} b.pdf`)).toBe('a'.repeat(FILE_NAME_MAX - 1))
  })

  // A limitation, written down and not wanted: the cut counts code points, so an
  // emoji made of several (a flag is two) can lose its last part at the limit.
  it('can cut a flag in two at the limit', () => {
    const flag = String.fromCodePoint(0x1f1ee, 0x1f1f3)
    expect(uploadedFileName(`${'a'.repeat(FILE_NAME_MAX - 1)}${flag}`)).toBe(`${'a'.repeat(FILE_NAME_MAX - 1)}${String.fromCodePoint(0x1f1ee)}`)
  })
})

/**
 * What is stored is what is seen. Each range of the rule is tested at its two
 * ends, and with the character just outside it: a range that is one character
 * short lets a direction mark through, and one that is too wide eats a letter.
 * The characters are written as numbers: most of them cannot be seen in a file.
 */
describe('uploadedFileName — the characters that are not drawn', () => {
  const ch = (cp: number) => String.fromCodePoint(cp)
  const hex = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`

  it('drops the first and the last character of each range', () => {
    const gone = [
      0x0000, 0x0008, 0x000e, 0x001f, // the C0 controls on each side of the tab and the line breaks
      0x007f, 0x0080, 0x0085, 0x009b, 0x009f, // DEL and the C1 controls
      0x00ad, // soft hyphen
      0x034f, // combining grapheme joiner
      0x061c, // Arabic letter mark: it turns the direction of text
      0x115f, 0x1160, 0x3164, 0xffa0, // fillers: letters that draw nothing
      0x17b4, 0x17b5, // Khmer vowels that are not drawn
      0x180b, 0x180e, 0x180f, // Mongolian selectors and separator
      0x200b, 0x200c, 0x200d, 0x200e, 0x200f, // no width, the two joiners, the direction marks
      0x202a, 0x202c, 0x202e, // embeddings and overrides
      0x2060, 0x2064, 0x2066, 0x2069, 0x206a, 0x206f, // word joiner, unseen operators, isolates, old format marks
      0xfe00, 0xfe0f, // variation selectors
      0xfeff, // byte order mark
      0xfff0, 0xfff8, // kept by Unicode for marks of this kind
      0xfff9, 0xfffb, // interlinear annotation marks
      0x1bca0, 0x1bca3, // shorthand format marks
      0x1d173, 0x1d17a, // music format marks
      0xe0000, 0xe0001, 0xe0020, 0xe007f, 0xe0100, 0xe01ef, 0xe0fff, // tags and more variation selectors, to the two ends of their block
    ]
    for (const cp of gone) expect(uploadedFileName(`c${ch(cp)}v.pdf`), hex(cp)).toBe('cv.pdf')
  })

  // The character on each side of each range. Where that character is white
  // space (U+0020, U+00A0, U+200A, U+2029, U+202F, U+205F), the next test has it.
  it('keeps the character on each side of each range', () => {
    const kept = [
      0x0021, 0x007e, 0x00a1, // on the two sides of the controls, after the two spaces
      0x00ac, 0x00ae, 0x034e, 0x0350, 0x061b, 0x061d, 0x061e, 0x115e, 0x1161, 0x17b3, 0x17b6, 0x180a, 0x1810,
      0x2010, 0x2070, 0x3163, 0x3165, 0xfdff, 0xfe10, 0xfefe, 0xff00, 0xff9f, 0xffa1, 0xffef, 0xfffc, 0xfffd,
      0x1bc9f, 0x1bca4, 0x1d172, 0x1d17b, 0xdffff, 0xe1000,
      0x1f4c4, // an emoji, far from each range
    ]
    for (const cp of kept) expect(uploadedFileName(`c${ch(cp)}v.pdf`), hex(cp)).toBe(`c${ch(cp)}v.pdf`)
  })

  it('makes each kind of white space one space', () => {
    for (const cp of [0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x00a0, 0x1680, 0x2000, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000]) {
      expect(uploadedFileName(`c${ch(cp)}v.pdf`), hex(cp)).toBe('c v.pdf')
    }
  })

  // A name of nothing but such characters would be stored and drawn 0 px wide.
  it('is null for a name of nothing but characters that are not drawn', () => {
    for (const cp of [0x00ad, 0x061c, 0x3164, 0xffa0, 0xfe0f, 0x200d, 0xe0063]) expect(uploadedFileName(ch(cp)), hex(cp)).toBeNull()
    expect(uploadedFileName(` ${ch(0x3164)}${ch(0x200b)}\t${ch(0xe0063)} `)).toBeNull()
  })

  // A limitation, written down and not wanted: the two joiners and the emoji
  // selector are not drawn, so they go too. An emoji made with a joiner becomes
  // its parts, and a Persian or Indic name loses the mark that keeps two letters
  // apart or together. The name can still be read.
  it('takes the joiners out of an emoji and out of a word', () => {
    expect(uploadedFileName(`${ch(0x1f469)}${ch(0x200d)}${ch(0x1f4bb)}.pdf`)).toBe(`${ch(0x1f469)}${ch(0x1f4bb)}.pdf`)
    expect(uploadedFileName(`${ch(0x2764)}${ch(0xfe0f)}.pdf`)).toBe(`${ch(0x2764)}.pdf`)
    expect(uploadedFileName(`${ch(0x0645)}${ch(0x06cc)}${ch(0x200c)}${ch(0x062e)}.pdf`)).toBe(`${ch(0x0645)}${ch(0x06cc)}${ch(0x062e)}.pdf`)
  })
})

/**
 * A request can carry megabytes in the name of a file. The rule reads the first
 * 800 code points of the name (four times the limit) and no more, so the work
 * does not grow with the name.
 */
describe('uploadedFileName — a very long name', () => {
  const unseen = String.fromCodePoint(0x200b)

  it('gives the first 200 characters of a name of a million', () => {
    expect(uploadedFileName('a'.repeat(1_000_000))).toBe('a'.repeat(FILE_NAME_MAX))
  })

  // A limit, written down: what comes after the first 800 code points is not read.
  it('boundary: reads 800 code points, so text after 800 characters that are not drawn is not seen', () => {
    expect(uploadedFileName(`${unseen.repeat(799)}cv.pdf`)).toBe('c')
    expect(uploadedFileName(`${unseen.repeat(800)}cv.pdf`)).toBeNull()
  })

  it('counts them by code point: the last one read is whole', () => {
    const tag = String.fromCodePoint(0xe0063) // two code units, not drawn
    expect(uploadedFileName(`${tag.repeat(799)}📄x`)).toBe('📄')
  })

  it('reads them from the last part of a path, not from the start of the request\'s text', () => {
    expect(uploadedFileName(`${'d'.repeat(2000)}/cv.pdf`)).toBe('cv.pdf')
  })
})

/**
 * The name comes from the request. The upload route gives it to
 * uploadedFileName() and to nothing else: not to a log line, an error report,
 * the storage key or the candidate's name. Read from the source: a log line
 * has no other test.
 */
describe('uploadedFileName — where the upload route uses the name', () => {
  // .href: the Workers `URL` type is not the `node:url` one that fileURLToPath declares.
  const route = readFileSync(fileURLToPath(new URL('../../../src/routes/candidates.ts', import.meta.url).href), 'utf8')

  it('reads the name of the file in one place, and cleans it there', () => {
    expect(route.match(/file\.name/g)).toHaveLength(1)
    expect(route.match(/uploadedFileName\(/g)).toHaveLength(1)
    expect(route).toContain('file_name: uploadedFileName(file.name),')
  })

  it('reads the stored name in one place: the answer of GET /:id', () => {
    expect(route.match(/\.file_name/g)).toHaveLength(1)
    expect(route).toContain("const file_name = hasCompanyScope(payload, 'candidates.read') ? candidate.file_name : null")
  })
})

describe('uploadedFileName — hostile input', () => {
  it('keeps only the last part of a path, with either kind of slash', () => {
    expect(uploadedFileName('../../etc/passwd')).toBe('passwd')
    expect(uploadedFileName('C:\\fakepath\\cv.pdf')).toBe('cv.pdf')
    expect(uploadedFileName('/Users/someone/Private notes/cv.pdf')).toBe('cv.pdf')
  })

  it('drops control characters', () => {
    expect(uploadedFileName('cv\u0000.pdf')).toBe('cv.pdf')
    expect(uploadedFileName('cv\u001b[31m.pdf')).toBe('cv[31m.pdf')
    expect(uploadedFileName('cv\u007f\u0085.pdf')).toBe('cv.pdf')
  })

  // "cv\u202Efdp.exe" is drawn as "cvexe.pdf": the name must read as it is stored.
  it('drops the characters that change the direction of the text, and the ones that have no width', () => {
    expect(uploadedFileName('cv\u202Efdp.exe')).toBe('cvfdp.exe')
    expect(uploadedFileName('\u2066cv\u2069\u200f.pdf')).toBe('cv.pdf')
    expect(uploadedFileName('c\u200bv\ufeff.pdf')).toBe('cv.pdf')
  })

  // Stored as text. The screens draw it as text (React), never as markup.
  it('keeps markup as plain text', () => {
    expect(uploadedFileName('<img src=x onerror=alert(1)>.pdf')).toBe('<img src=x onerror=alert(1)>.pdf')
  })
})

describe('uploadedFileName — empty and invalid input', () => {
  it('is null when nothing is left', () => {
    for (const v of ['', '   ', '\u0000\u0001', '\u202e', 'folder/', 'C:\\dir\\']) {
      expect(uploadedFileName(v), JSON.stringify(v)).toBeNull()
    }
  })

  it('is null for something that is not text', () => {
    for (const v of [undefined, null, 42, {}, ['cv.pdf'], true]) {
      expect(uploadedFileName(v), String(v)).toBeNull()
    }
  })
})
