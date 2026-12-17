import { describe, it, expect } from 'vitest'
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

  // The limit counts characters, not code units: a cut in the middle of an
  // emoji would store half a character.
  it('does not cut an emoji in two', () => {
    const name = uploadedFileName('📄'.repeat(FILE_NAME_MAX + 5))!
    expect([...name]).toHaveLength(FILE_NAME_MAX)
    expect(name).toBe('📄'.repeat(FILE_NAME_MAX))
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
