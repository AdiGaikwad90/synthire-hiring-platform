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
  // The notes become the starting text of the feedback form's notes field, where
  // they can still be edited — so the line says where they go, not that they are sent.
  it('before feedback: says the notes are not saved, and where they go', () => {
    const hint = notesHint(false)
    expect(hint).toBe('Not saved yet — your notes go into the feedback form when you complete feedback. Until then they are kept on this page only.')
    expect(hint).not.toMatch(/auto-?saved/i)
  })

  it('after feedback: says what the box now shows', () => {
    expect(notesHint(true)).toBe('Feedback has been submitted. The notes sent with it are shown here and cannot be changed.')
  })

  // Error contract: N/A — two pure functions that never throw.
})
