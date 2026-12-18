// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('@/lib/api', () => ({ apiFetchBlob: vi.fn() }))

import { apiFetchBlob } from '@/lib/api'
import { downloadResume, saveFile } from '@/lib/resume-file'

/**
 * downloadResume() saves the original file with a link that it presses itself.
 * Two things can stop the save in a browser: a link that is not in the page
 * when it is pressed, and an address of the file that is dropped before the
 * browser has read the file. The owner reported a Word resume that did not
 * download; the report is not reproduced, and these are its two known causes.
 */
describe('downloadResume — saving the original file', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('presses a link that is in the page, with the name of the file, and takes the link out again', async () => {
    vi.mocked(apiFetchBlob).mockResolvedValue(new Blob(['x']))
    URL.createObjectURL = vi.fn(() => 'blob:one')
    URL.revokeObjectURL = vi.fn()
    let pressed: unknown
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      pressed = { href: this.getAttribute('href'), download: this.getAttribute('download'), inPage: this.isConnected }
    })

    await downloadResume('c1', 'Asha_Rao_Resume.docx')

    expect(apiFetchBlob).toHaveBeenCalledWith('/api/candidates/c1/resume')
    expect(pressed).toEqual({ href: 'blob:one', download: 'Asha_Rao_Resume.docx', inPage: true })
    expect(document.querySelector('a'), 'no link is left in the page').toBeNull()
  })

  it('keeps the address of the file for a minute, then drops it', async () => {
    vi.useFakeTimers()
    vi.mocked(apiFetchBlob).mockResolvedValue(new Blob(['x']))
    URL.createObjectURL = vi.fn(() => 'blob:two')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    await downloadResume('c1', 'a.pdf')

    vi.advanceTimersByTime(59_999)
    expect(URL.revokeObjectURL, 'the browser can still read the file').not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:two')
  })

  it('a file that the API does not give is an error for the caller, and no link is pressed', async () => {
    vi.mocked(apiFetchBlob).mockRejectedValue(new Error('Resume not found'))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    await expect(downloadResume('c1', 'a.pdf')).rejects.toThrow('Resume not found')
    expect(click).not.toHaveBeenCalled()
  })
})

/**
 * The download of a job description file on the job page pressed a link that
 * was not in the page: the cause that downloadResume() no longer has. There is
 * one function with which code saves a file now. resume-file.test.ts checks that
 * no screen makes a link in code.
 */
describe('saveFile — the one way that code saves a file', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('presses a link that is in the page, with the address and the name, and takes the link out again', () => {
    let pressed: unknown
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      pressed = { href: this.getAttribute('href'), download: this.getAttribute('download'), inPage: this.isConnected }
    })

    saveFile('blob:jd', 'Marketing_Analytics_Manager.docx')

    expect(pressed).toEqual({ href: 'blob:jd', download: 'Marketing_Analytics_Manager.docx', inPage: true })
    expect(document.querySelector('a'), 'no link is left in the page').toBeNull()
  })
})
