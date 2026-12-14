import { describe, it, expect } from 'vitest'
import { bucketKey } from '../../../src/middleware/rate-limit'

/**
 * SYN-105. A home or phone connection gets a whole /64 of IPv6 addresses, so a
 * limit keyed on the full address let a script change address on every try and
 * never reach it. bucketKey() keys IPv6 on its /64 (the first 4 of 8 groups),
 * IPv4 on the address. It is also the parser that decides whether a forwarded
 * value is an IP address at all (SYN-098): null means "not one".
 */
describe('bucketKey — happy path', () => {
  it('keys an IPv6 address on its /64', () => {
    expect(bucketKey('2001:db8:a:b:1:2:3:4')).toBe('2001:db8:a:b::/64')
  })

  it('keys an IPv4 address on the address itself', () => {
    expect(bucketKey('198.51.100.7')).toBe('198.51.100.7')
  })
})

describe('bucketKey — positive variants', () => {
  it('gives every address of one /64 the same key, whatever its spelling', () => {
    for (const ip of ['2001:db8:a:b::9', '2001:DB8:A:B::1', '2001:0db8:000a:000b:ffff:ffff:ffff:ffff', '2001:db8:a:b:0:0:0:0']) {
      expect(bucketKey(ip), ip).toBe('2001:db8:a:b::/64')
    }
  })

  it('expands :: wherever it stands', () => {
    expect(bucketKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(bucketKey('2001:db8:1:2:3::')).toBe('2001:db8:1:2::/64')
    expect(bucketKey('fe80::1:2:3:4')).toBe('fe80:0:0:0::/64')
  })

  it('gives two different /64s two keys', () => {
    expect(bucketKey('2001:db8:a:b::1')).not.toBe(bucketKey('2001:db8:a:c::1'))
  })

  it('keys an IPv4-mapped address on its IPv4 address — its /64 would hold every IPv4 user', () => {
    expect(bucketKey('::ffff:192.0.2.1')).toBe('192.0.2.1')
    expect(bucketKey('::FFFF:c000:0201')).toBe('192.0.2.1')
    expect(bucketKey('0:0:0:0:0:ffff:192.0.2.1')).toBe('192.0.2.1')
  })

  it('keys an address in ::/64 (loopback, IPv4-compatible) on the whole address — that /64 is no one\'s block', () => {
    expect(bucketKey('::1')).toBe('0:0:0:0:0:0:0:1')
    expect(bucketKey('::192.0.2.1')).toBe('0:0:0:0:0:0:c000:201')
    expect(bucketKey('::192.0.2.1')).not.toBe(bucketKey('::192.0.2.2'))
  })

  it('reads an IPv4 tail after six groups', () => {
    expect(bucketKey('2001:db8:a:b:0:0:192.0.2.1')).toBe('2001:db8:a:b::/64')
  })
})

describe('bucketKey — boundaries', () => {
  it('takes the shortest and the longest spellings', () => {
    expect(bucketKey('::')).toBe('0:0:0:0:0:0:0:0')
    expect(bucketKey('ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255')).toBe('ffff:ffff:ffff:ffff::/64')
    expect(bucketKey('0.0.0.0')).toBe('0.0.0.0')
    expect(bucketKey('255.255.255.255')).toBe('255.255.255.255')
  })

  it('takes exactly 8 groups without ::, and :: standing for one group', () => {
    expect(bucketKey('1:2:3:4:5:6:7:8')).toBe('1:2:3:4::/64')
    expect(bucketKey('1:2:3:4:5:6:7::')).toBe('1:2:3:4::/64')
  })
})

describe('bucketKey — invalid input', () => {
  it('refuses what is not one IP address', () => {
    for (const ip of [
      'not-an-ip', '1:2', '12345::', 'aaaa:', ':1', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7:8::', '1::2::3', ':::',
      '2001:db8::zz', 'fe80::1%eth0', '::ffff:999.1.1.1', '::ffff:1.2.3', '1.2.3.4:5::', '256.1.1.1', '01.2.3.4',
      '1.2.3', '1.2.3.4.5', '198.51.100.1, 10.0.0.1', '1.2.3.4/32', '2001:db8::/64', 'a'.repeat(1000), `${'1:'.repeat(30)}1`,
    ]) {
      expect(bucketKey(ip), `"${ip}" must be refused`).toBeNull()
    }
  })
})

describe('bucketKey — empty', () => {
  it('refuses an empty or blank value', () => {
    expect(bucketKey('')).toBeNull()
    expect(bucketKey(' ')).toBeNull()
  })
})

// Error contract: N/A — bucketKey never throws; null is its answer for anything that is not an IP address.
