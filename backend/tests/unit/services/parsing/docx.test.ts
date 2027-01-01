import { describe, it, expect, vi, beforeEach } from 'vitest'
import JSZip from 'jszip'
import mammoth from 'mammoth'
import {
  DOCX_MAX_UNPACKED_BYTES,
  DOCX_TOO_LARGE_MESSAGE,
  DocxTooLargeError,
  assertDocxUnpacksWithin,
  extractDocxText,
} from '../../../../src/services/parsing/docx'

/**
 * SYN-161. A Word file is a ZIP, and the upload limit is for the packed file:
 * a file of a few kB can unpack to hundreds of MB, more than a Worker has.
 * `mammoth` unpacks a part whole, so the size is counted before it reads.
 */

/** A ZIP with one part for each size, each part that many zero bytes (which pack to almost nothing). */
async function zipOf(...sizes: number[]): Promise<ArrayBuffer> {
  const zip = new JSZip()
  sizes.forEach((size, i) => zip.file(`word/part${i}.xml`, new Uint8Array(size)))
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
}

// `mammoth` is a library we do not own, and its Node build does not take an
// `arrayBuffer` (the Worker bundles its browser build, which does). So it is
// stubbed: these tests are about what reaches it, not about what it reads.
vi.mock('mammoth', () => ({ default: { extractRawText: vi.fn(async () => ({ value: '  Jane Doe, backend engineer\n', messages: [] })) } }))

describe('assertDocxUnpacksWithin — happy path and variants', () => {
  it('accepts a file that unpacks to less than the limit', async () => {
    await expect(assertDocxUnpacksWithin(await zipOf(500), 1000)).resolves.toBeUndefined()
  })

  it('accepts a ZIP with no parts', async () => {
    await expect(assertDocxUnpacksWithin(await zipOf(), 1000)).resolves.toBeUndefined()
  })
})

describe('assertDocxUnpacksWithin — boundaries', () => {
  it('accepts a file that unpacks to exactly the limit', async () => {
    await expect(assertDocxUnpacksWithin(await zipOf(1000), 1000)).resolves.toBeUndefined()
  })

  it('refuses a file that unpacks to one byte more', async () => {
    await expect(assertDocxUnpacksWithin(await zipOf(1001), 1000)).rejects.toBeInstanceOf(DocxTooLargeError)
  })

  it('counts all the parts together: three parts under the limit, over it as a sum', async () => {
    await expect(assertDocxUnpacksWithin(await zipOf(400, 400, 400), 1000)).rejects.toBeInstanceOf(DocxTooLargeError)
  })
})

describe('assertDocxUnpacksWithin — hostile and invalid input', () => {
  it('refuses a small file that unpacks past the real limit, with the sentence the user reads', async () => {
    const bomb = await zipOf(DOCX_MAX_UNPACKED_BYTES + 1)
    // The point of the attack: the packed file is far under the upload limit of 10 MB.
    expect(bomb.byteLength).toBeLessThan(100 * 1024)
    const refusal = await assertDocxUnpacksWithin(bomb).catch((e: unknown) => e)
    expect(refusal).toBeInstanceOf(DocxTooLargeError)
    expect((refusal as Error).message).toBe(DOCX_TOO_LARGE_MESSAGE)
  })

  it('a file that is not a ZIP fails, and not as "too large"', async () => {
    const notZip = new TextEncoder().encode('PK\u0003\u0004 this is not a zip file at all').buffer as ArrayBuffer
    const failure = await assertDocxUnpacksWithin(notZip).catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(DocxTooLargeError)
  })
})

describe('extractDocxText', () => {
  beforeEach(() => vi.mocked(mammoth.extractRawText).mockClear())

  it('gives a file under the limit to the reader, and trims the text', async () => {
    const file = await zipOf(50_000)
    expect(await extractDocxText(file)).toBe('Jane Doe, backend engineer')
    expect(mammoth.extractRawText).toHaveBeenCalledWith({ arrayBuffer: file })
  })

  it('refuses a file that unpacks past the limit, and the reader never gets it', async () => {
    await expect(extractDocxText(await zipOf(DOCX_MAX_UNPACKED_BYTES + 1))).rejects.toBeInstanceOf(DocxTooLargeError)
    expect(mammoth.extractRawText).not.toHaveBeenCalled()
  })
})
