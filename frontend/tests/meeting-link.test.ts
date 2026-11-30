import { describe, it, expect, vi, afterEach } from 'vitest'
import { meetingLink, openMeeting, MEETING_LINK_LABEL, NO_MEETING_LINK_LABEL } from '@/lib/meeting-link'

/**
 * SYN-030 — the interview page's button said "Open Zoom" for every meeting
 * link, a Google Meet one included, and "Open Zoom" (disabled) when there was
 * no link at all. The label now says what the button does, whatever the
 * provider; and the link is opened only when it is a web address.
 */
describe('meetingLink — happy path', () => {
  it('a stored https link is the address to open', () => {
    expect(meetingLink('https://meet.google.com/abc-defg-hij')).toBe('https://meet.google.com/abc-defg-hij')
  })
})

describe('meetingLink — positive variants', () => {
  it('any provider, and an http link, are opened as they are', () => {
    expect(meetingLink('https://zoom.us/j/123456789?pwd=x')).toBe('https://zoom.us/j/123456789?pwd=x')
    expect(meetingLink('https://teams.microsoft.com/l/meetup-join/abc')).toBe('https://teams.microsoft.com/l/meetup-join/abc')
    expect(meetingLink('http://intranet.example/meet/7')).toBe('http://intranet.example/meet/7')
  })

  it('spaces around the link are ignored', () => {
    expect(meetingLink('  https://meet.google.com/abc  ')).toBe('https://meet.google.com/abc')
  })
})

/**
 * The API accepts a link with the browser's own URL parser, which takes a space
 * or a line break inside the path. A stricter check here said "No meeting link"
 * for an interview that had one — while the candidate's email linked to it.
 */
describe('meetingLink — boundaries', () => {
  it('a link the API stored with a space or a line break in it is still a link', () => {
    expect(meetingLink('https://zoom.us/j/123 456 789')).toBe('https://zoom.us/j/123%20456%20789')
    expect(meetingLink('https://meet.example/a\tb')).toBe('https://meet.example/ab')
  })

  it('an upper-case scheme and host are the same address', () => {
    expect(meetingLink('HTTPS://ZOOM.US/j/1')).toBe('https://zoom.us/j/1')
  })

  it('a scheme with nothing after it, or no scheme at all, is not an address', () => {
    for (const bad of ['https://', 'https://?', 'https://#', '//evil.example', 'zoom.us/j/1']) {
      expect(meetingLink(bad), bad).toBeNull()
    }
  })
})

describe('meetingLink — empty', () => {
  it('no link is no address', () => {
    for (const none of [null, undefined, '', '   ']) expect(meetingLink(none), JSON.stringify(none)).toBeNull()
  })
})

describe('meetingLink — invalid and hostile input', () => {
  it('something that is not a web address is not opened', () => {
    for (const bad of ['zoom', 'meet me at 5', 'ftp://files.example/x', 'mailto:a@example.com', 42 as unknown as string]) {
      expect(meetingLink(bad), String(bad)).toBeNull()
    }
  })

  // The link comes from whoever scheduled the interview and is opened by a click.
  it('a script or data address is never opened', () => {
    for (const hostile of ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)']) {
      expect(meetingLink(hostile), hostile).toBeNull()
    }
  })
})

describe('the labels', () => {
  it('name what the button does, not a provider', () => {
    expect(MEETING_LINK_LABEL).toBe('Join meeting')
    expect(NO_MEETING_LINK_LABEL).toBe('No meeting link')
    expect(`${MEETING_LINK_LABEL} ${NO_MEETING_LINK_LABEL}`).not.toMatch(/zoom/i)
  })
})

describe('openMeeting', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('opens a web address in a new tab that cannot reach back into the app', () => {
    const open = vi.fn()
    vi.stubGlobal('window', { open })
    openMeeting(' https://meet.google.com/abc ')
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('https://meet.google.com/abc', '_blank', 'noopener,noreferrer')
  })

  it('opens nothing for a missing link or a script address', () => {
    const open = vi.fn()
    vi.stubGlobal('window', { open })
    openMeeting(null)
    openMeeting('javascript:alert(1)')
    expect(open).not.toHaveBeenCalled()
  })
})

// Error contract: N/A — the functions never throw.
