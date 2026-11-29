import { describe, it, expect } from 'vitest'
import { notesAreUnsent, notesHint } from '@/lib/interview-notes'

/**
 * SYN-080 — the interview page said "Auto-saved 1 min ago" a moment after the
 * interviewer typed a note. Nothing was saved: the notes live on the page and
 * reach the server only inside the feedback, when it is submitted. A reload
 * lost them, under a line that said they were safe.
 */
describe('notesAreUnsent — happy path', () => {
  it('notes that were typed and not yet sent with feedback are at risk', () => {
    expect(notesAreUnsent('Strong on system design.', false)).toBe(true)
  })
})

describe('notesAreUnsent — positive variants and boundaries', () => {
  it('one character is a note', () => {
    expect(notesAreUnsent('x', false)).toBe(true)
  })

  it('once feedback is submitted nothing typed is waiting to be sent', () => {
    expect(notesAreUnsent('Strong on system design.', true)).toBe(false)
  })
})

describe('notesAreUnsent — empty and invalid input', () => {
  it('no notes, or only spaces and line breaks, are nothing to lose', () => {
    for (const notes of ['', '   ', '\n\t ', null, undefined]) {
      expect(notesAreUnsent(notes, false), JSON.stringify(notes)).toBe(false)
    }
  })

  it('something that is not text is not a note', () => {
    expect(notesAreUnsent(42 as unknown as string, false)).toBe(false)
  })
})

describe('notesHint', () => {
  it('before feedback: says the notes are not saved, and how they are sent', () => {
    const hint = notesHint(false)
    expect(hint).toBe('Not saved yet — your notes are sent with your feedback. Until then they are kept on this page only.')
    expect(hint).not.toMatch(/auto-?saved/i)
  })

  it('after feedback: says that nothing typed now is kept', () => {
    expect(notesHint(true)).toBe('Feedback has been submitted. Notes can no longer be added.')
  })
})
