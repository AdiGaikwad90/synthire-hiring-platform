import { describe, it, expect } from 'vitest'
import { sha256Hex } from '../../../src/utils/hash'
import { hashToken } from '../../../src/middleware/auth'

/**
 * SYN-117 — the hash that says two uploaded files are the same file.
 *
 * Invalid input and the error contract are N/A: the type takes only bytes, and
 * what `crypto.subtle` does with anything else is not ours to test.
 */

const bytes = (s: string) => new TextEncoder().encode(s)

describe('sha256Hex — happy path', () => {
  it('gives the SHA-256 of the bytes as 64 lower-case hex digits', async () => {
    // The published test vector for "abc". It has the bytes 0x03 and 0x00: each keeps its leading zero.
    expect(await sha256Hex(bytes('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('sha256Hex — positive variants', () => {
  it('takes an ArrayBuffer, as the upload route has the file, and gives the same as for a view of it', async () => {
    const view = bytes('one resume')
    const buffer = new ArrayBuffer(view.byteLength)
    new Uint8Array(buffer).set(view)
    expect(await sha256Hex(buffer)).toBe(await sha256Hex(view))
  })

  it('hashes only the bytes of a view, not the whole buffer under it', async () => {
    const whole = bytes('xxabcxx')
    expect(await sha256Hex(whole.subarray(2, 5))).toBe(await sha256Hex(bytes('abc')))
  })
})

describe('sha256Hex — boundaries', () => {
  it('gives the same hash for the same bytes, and another for one bit of difference', async () => {
    const a = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])
    const b = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01])
    expect(await sha256Hex(a)).toBe(await sha256Hex(new Uint8Array(a)))
    expect(await sha256Hex(a)).not.toBe(await sha256Hex(b))
  })
})

// hashToken() is this function now. The refresh tokens, the reset links, the
// invitations and the links that confirm a new address are stored as its
// result: another result signs every user out and breaks every such link.
describe('hashToken — the hash of a token is the one that is stored', () => {
  it('is the SHA-256 of the text of the token, as hex', async () => {
    expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(await hashToken('ü')).toBe(await sha256Hex(new Uint8Array([0xc3, 0xbc])))
  })

  // 'abc' is the same text in lower case, trimmed, or cut to 32 characters. A
  // token is not: 64 characters, the two cases, '-' and '_'. The two results
  // are from `shasum -a 256`, not from this code.
  it('hashes the whole token as it is: the two cases, each character, and a space at an end', async () => {
    expect(await hashToken('Xq7_bR2-ZmK9pLw4TnY0vHcJ8sDfGa1eUi3oQx5yVb6NrW-tEk_MzlA2gC7hSj9P')).toBe('caf1dd4092d3ef8adc2c4d58a3fdb75e7ad2dae96f8e05379994ea72cd169708')
    expect(await hashToken(' aB ')).toBe('442930a1ed11ee0fdc46370e7bfc9a5791f2f36b53b5ebf0e9cb3411276f0f96')
  })
})

describe('sha256Hex — empty', () => {
  it('gives the hash of no bytes', async () => {
    expect(await sha256Hex(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })
})
