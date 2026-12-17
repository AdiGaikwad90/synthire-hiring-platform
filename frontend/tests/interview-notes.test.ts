import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FEEDBACK_TEXT_MAX, feedbackTextProblem, notesAreUnsent, notesCount, notesHint } from '@/lib/interview-notes'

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

/**
 * SYN-119 — the feedback form showed "700/500" with no error and sent all 700
 * characters, and the API stored them. Notes carried over from the interview
 * page had no limit at all. There is one limit now, 2,000 characters for each
 * of the three texts, in the API and in the form. Over it the form says so and
 * "Submit feedback" is off; nothing is cut.
 */
describe('FEEDBACK_TEXT_MAX', () => {
  it('is the limit the API has', () => {
    const api = readFileSync(join(__dirname, '../../backend/src/types/api.ts'), 'utf8')
    expect(api).toContain(`export const FEEDBACK_TEXT_MAX = ${FEEDBACK_TEXT_MAX}\n`)
    expect(api.match(/z\.string\(\)\.max\(FEEDBACK_TEXT_MAX\)\.optional\(\)/g)).toHaveLength(3)
    expect(FEEDBACK_TEXT_MAX).toBe(2000)
  })
})

describe('feedbackTextProblem — happy path and boundaries', () => {
  it('has no problem with a text of the usual length', () => {
    expect(feedbackTextProblem('Strong on system design.')).toBeNull()
  })

  it('takes exactly the limit and refuses one character more', () => {
    expect(feedbackTextProblem('x'.repeat(FEEDBACK_TEXT_MAX))).toBeNull()
    expect(feedbackTextProblem('x'.repeat(FEEDBACK_TEXT_MAX + 1))).toBe('This text has 2,001 characters. The limit is 2,000.')
  })

  it('says how long the text is, however long', () => {
    expect(feedbackTextProblem('x'.repeat(12_345))).toBe('This text has 12,345 characters. The limit is 2,000.')
  })
})

describe('feedbackTextProblem — positive variants', () => {
  // The API counts the `length` of the text it is sent. The form must count
  // the same, or it lets through a text that the API refuses.
  it('counts as the API counts: an emoji is two, and spaces and line breaks count', () => {
    expect(feedbackTextProblem('😀'.repeat(FEEDBACK_TEXT_MAX / 2))).toBeNull()
    expect(feedbackTextProblem('😀'.repeat(FEEDBACK_TEXT_MAX / 2) + 'x')).toBe('This text has 2,001 characters. The limit is 2,000.')
    expect(feedbackTextProblem(' '.repeat(FEEDBACK_TEXT_MAX + 1))).not.toBeNull()
    expect(feedbackTextProblem('\n'.repeat(FEEDBACK_TEXT_MAX))).toBeNull()
  })

  // The text is counted as it is, not after a change of form: "é" written as
  // a letter and a mark is two, as it is for the API.
  it('counts a letter with a combining mark as two', () => {
    const marked = 'e\u0301'
    expect(feedbackTextProblem(marked.repeat(FEEDBACK_TEXT_MAX / 2))).toBeNull()
    expect(feedbackTextProblem(marked.repeat(FEEDBACK_TEXT_MAX / 2) + 'x')).toBe('This text has 2,001 characters. The limit is 2,000.')
  })

  // The other way round: "é" written as one letter is one, and is not taken apart to be counted.
  it('counts a letter written with its mark in one as one', () => {
    const whole = '\u00e9'
    expect(feedbackTextProblem(whole.repeat(FEEDBACK_TEXT_MAX))).toBeNull()
    expect(feedbackTextProblem(whole.repeat(FEEDBACK_TEXT_MAX) + 'x')).toBe('This text has 2,001 characters. The limit is 2,000.')
  })
})

describe('feedbackTextProblem — empty and invalid input', () => {
  it('has no problem with no text, or with something that is not text', () => {
    for (const text of ['', null, undefined, 42 as unknown as string]) {
      expect(feedbackTextProblem(text), JSON.stringify(text)).toBeNull()
    }
  })

  // Error contract: N/A — it never throws.
})

describe('notesCount — the count beside the notes on the interview page', () => {
  it('shows the count against the limit of the feedback field the notes go into', () => {
    expect(notesCount(0, false)).toEqual({ text: '0/2,000', over: false })
    expect(notesCount(1_250, false)).toEqual({ text: '1,250/2,000', over: false })
  })

  it('is over the limit from one character more', () => {
    expect(notesCount(FEEDBACK_TEXT_MAX, false)).toEqual({ text: '2,000/2,000', over: false })
    expect(notesCount(FEEDBACK_TEXT_MAX + 1, false)).toEqual({ text: '2,001/2,000', over: true })
  })

  // Feedback stored before the limit stays as stored. The box then shows what
  // was sent, read-only: there is nothing to shorten, so no limit beside it.
  it('after feedback shows only the length, also for older notes over the limit', () => {
    expect(notesCount(120, true)).toEqual({ text: '120 characters', over: false })
    expect(notesCount(3_000, true)).toEqual({ text: '3,000 characters', over: false })
    expect(notesCount(1, true).text).toBe('1 character')
    expect(notesCount(0, true)).toEqual({ text: '0 characters', over: false })
  })
})

/**
 * The form is `.tsx` with no DOM in this suite (Tier D), so these read the
 * source. The real form was checked in Chrome.
 */
describe('the feedback form — what its source must keep', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
  const page = read('components/(interviewer)/InterviewConduct.tsx')
  const form = page.slice(page.indexOf('function FeedbackForm('))
  const ui = read('components/ui/input.tsx')

  it('gives each of the three texts the limit and its problem, and no maxLength', () => {
    for (const [label, state] of [['Key strengths', 'strengths'], ['Skills or experience gaps', 'gaps'], ['Notes / quantified impact', 'impact']]) {
      const field = new RegExp(String.raw`<Textarea label="${label}" value=\{${state}\}[^\n]* limit=\{FEEDBACK_TEXT_MAX\} error=\{feedbackTextProblem\(${state}\)\}`)
      expect(form, label).toMatch(field)
    }
    // The browser cuts a paste at maxLength and says nothing.
    expect(form).not.toContain('maxLength')
  })

  it('keeps "Submit feedback" off while a text is over the limit, and says which', () => {
    // All three texts are looked at, under the names their fields have.
    for (const [label, state] of [['Key strengths', 'strengths'], ['Skills or experience gaps', 'gaps'], ['Notes / quantified impact', 'impact']]) {
      expect(form, label).toContain(`{ label: "${label}", value: ${state} },`)
    }
    expect(form).toContain('const tooLong = texts.filter((t) => feedbackTextProblem(t.value));')
    expect(form).toContain('disabled={!rec || unrated.length > 0 || tooLong.length > 0}')
    expect(form).toContain('tooLong.length > 0 && `shorten ${tooLong.map((t) => t.label).join(", ")}`')
    expect(form).toContain('{(unrated.length > 0 || !rec || tooLong.length > 0) && (')
  })

  it('sends the three texts as they are: nothing is cut', () => {
    expect(form).toContain('strengths: strengths || undefined,')
    expect(form).toContain('weaknesses: gaps || undefined,')
    expect(form).toContain('notes: impact || undefined,')
    expect(form).not.toMatch(/\.slice\(0|\.substring\(|\.substr\(/)
  })

  // Nothing between the notes box and the API may cut the text: not the box,
  // not the hand-over to the form, not a field's change handler.
  it('carries the notes into the form uncut, and takes every character that is typed', () => {
    expect(page).not.toContain('maxLength')
    // Nothing on the page shortens a text, with whatever number: the page has no such call at all.
    expect(page).not.toMatch(/\.(slice|substring|substr)\(/)
    expect(page).toContain('onChange={e => setNotes(e.target.value)}')
    expect(page.match(/\bnotes=\{/g)).toHaveLength(1)
    expect(page).toContain('          notes={notes}\n')
    expect(form).toContain('const [impact, setImpact] = useS_ic(initialNotes ?? "");')
    for (const [state, set] of [['strengths', 'setStrengths'], ['gaps', 'setGaps'], ['impact', 'setImpact']]) {
      expect(form, state).toContain(`value={${state}} onChange={e => ${set}(e.target.value)} limit={FEEDBACK_TEXT_MAX}`)
    }
  })

  // The same digits on every machine: the count does not follow the browser's language.
  it('writes the counts in one number format', () => {
    const lib = read('lib/interview-notes.ts')
    expect(lib.match(/toLocaleString\('en-US'\)/g)).toHaveLength(2)
    expect(lib).not.toMatch(/toLocaleString\(\)/)
  })

  it('shows the count of the notes on the interview page with notesCount()', () => {
    expect(page).toContain('const count = notesCount(shownNotes.length, feedbackSubmitted);')
    expect(page).toContain('{count.text}')
    expect(page).toContain('count.over ? "var(--danger)" : "var(--muted)"')
  })

  // `limit` shows the count and lets the text go over it. Only `maxLength`
  // reaches the element, so the other forms that use it are as they were.
  it('Textarea: `limit` only counts, `maxLength` still reaches the element, an error replaces the hint', () => {
    const textarea = ui.slice(ui.indexOf('export const Textarea'))
    expect(textarea).toContain('const max = maxLength ?? limit;')
    expect(textarea).toContain('maxLength={maxLength}')
    expect(textarea).not.toContain('maxLength={max}')
    expect(textarea).toContain('<span>{error || hint}</span>')
    expect(textarea).toContain('{v.length}/{max}')
    expect(textarea).toContain('className={`tsField ${error ? "tsField-error" : ""} ${className}`}')
    expect(textarea).toContain('aria-invalid={error ? true : undefined}')
    // The element gets the value and the caller's own change handler, and nothing after `rest` can set a limit on it.
    expect(textarea).toContain('const v = (value as string) || "";')
    expect(textarea).toContain('<textarea ref={ref} value={v} onChange={onChange} maxLength={maxLength} aria-invalid={error ? true : undefined} {...rest} />')
  })

  it('Textarea: the message is in the error style, shows with no hint and no count, and the count shows for a limit', () => {
    const textarea = ui.slice(ui.indexOf('export const Textarea'))
    expect(textarea).toContain('{(error || hint || max) && (\n')
    // The style of the line sets no colour of its own: the class gives the message its colour.
    expect(textarea).toContain('<span className={error ? "tsField-errorMsg" : "tsField-hint"} style={{ display: "flex", justifyContent: "space-between" }}>')
    expect(textarea).toContain('{max && (\n              <span>\n                {v.length}/{max}')
    expect(read('app/globals.css')).toMatch(/\.tsField-errorMsg \{[^}]*color: var\(--danger\);/)
  })

  // `.tsField textarea:focus` is as specific as the error rule and sets the
  // focus colour, so the error rule for a focused text area must come after it:
  // the field is typed in, and so has the focus, exactly while it is too long.
  it('a text area with an error is red, and stays red, border and ring, while it has the focus', () => {
    const css = read('app/globals.css')
    expect(css).toContain('.tsField-error .tsField-input, .tsField-error textarea { border-color: var(--danger); }')
    const rule = '.tsField-error textarea:focus { border-color: var(--danger); box-shadow: 0 0 0 3px rgba(244,63,94,0.18); }'
    const focus = css.indexOf('.tsField textarea:focus {')
    const error = css.indexOf(rule)
    expect(focus).toBeGreaterThan(-1)
    expect(error).toBeGreaterThan(focus)
    // One rule for a focused text area, one for a focused one with an error, and
    // none after that: a later rule would set the focus colour again.
    expect(css.match(/\.tsField textarea:focus \{/g)).toHaveLength(1)
    expect(css.match(/\.tsField-error textarea:focus \{/g)).toHaveLength(1)
    expect(css.lastIndexOf('textarea:focus')).toBe(error + '.tsField-error '.length)
  })

  // The test above knows one spelling of a rule that would undo the red. This
  // one fixes the whole list: a new rule for a text area, in any spelling, must
  // be added here, and that is the moment to check it against the error style.
  it('the style sheet has these five rules for a text area and no other, none with !important', () => {
    const rules = read('app/globals.css').match(/^[^{}/\n]*textarea[^{}\n]*\{[^}]*\}/gm) ?? []
    expect(rules.map((r) => r.slice(0, r.indexOf('{')).trim())).toEqual([
      'input, textarea, select',
      '.tsField textarea',
      '.tsField textarea:focus',
      '.tsField-error .tsField-input, .tsField-error textarea',
      '.tsField-error textarea:focus',
    ])
    for (const rule of rules) expect(rule).not.toContain('!important')
  })
})
