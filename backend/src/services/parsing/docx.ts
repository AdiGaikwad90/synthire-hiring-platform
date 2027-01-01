// Uses mammoth package (available via nodejs_compat)
import mammoth from 'mammoth'
import JSZip from 'jszip'

/**
 * The most a Word file may unpack to (SYN-161). A Word file is a ZIP, and the
 * upload limit is for the packed file: one of 400 kB can unpack to 400 MB, and
 * a Worker has 128 MB. The browser's preview has the same number
 * (`DOCX_MAX_UNPACKED` in `frontend/lib/docx-frame.ts`).
 */
export const DOCX_MAX_UNPACKED_BYTES = 20 * 1024 * 1024

export const DOCX_TOO_LARGE_MESSAGE =
  'This Word file unpacks to more than 20 MB, so it was not read. Save it with smaller pictures, or upload it as a PDF.'

/** A Word file that unpacks past the limit. Its message is the sentence the user reads. */
export class DocxTooLargeError extends Error {
  constructor() {
    super(DOCX_TOO_LARGE_MESSAGE)
    this.name = 'DocxTooLargeError'
  }
}

/** The part of JSZip's API that unpacks a file piece by piece; its types do not have it. */
interface PartStream {
  on(event: 'data', handler: (piece: Uint8Array) => void): PartStream
  on(event: 'error', handler: (err: Error) => void): PartStream
  on(event: 'end', handler: () => void): PartStream
  pause(): unknown
  resume(): unknown
}
interface ZipPart {
  internalStream(type: 'uint8array'): PartStream
}

/**
 * Throws `DocxTooLargeError` when the parts of the ZIP unpack to more than
 * `max` bytes together. Each part is unpacked piece by piece and only counted,
 * and the count stops at the limit — so a file made to fill the memory never
 * does. JSZip is the library `mammoth` itself unpacks with, so both read the
 * same parts. The sizes a ZIP states for its parts are not used: a file can lie.
 */
export async function assertDocxUnpacksWithin(buffer: ArrayBuffer, max: number = DOCX_MAX_UNPACKED_BYTES): Promise<void> {
  const zip = await JSZip.loadAsync(buffer)
  let total = 0
  for (const part of Object.values(zip.files)) {
    await new Promise<void>((resolve, reject) => {
      const pieces = (part as unknown as ZipPart).internalStream('uint8array')
      pieces
        .on('data', (piece) => {
          total += piece.length
          if (total <= max) return
          pieces.pause()
          reject(new DocxTooLargeError())
        })
        .on('error', reject)
        .on('end', () => resolve())
        .resume()
    })
  }
}

export async function extractDocxText(buffer: ArrayBuffer): Promise<string> {
  await assertDocxUnpacksWithin(buffer)
  const result = await mammoth.extractRawText({ arrayBuffer: buffer })
  return result.value.trim()
}
