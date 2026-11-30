import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, sourceFiles } from './source-files'

/**
 * SYN-078 — every card in the pipeline board's Scheduled column said "Tomorrow
 * 2:30 PM" and every card in In Progress showed "John Smith": text written
 * into the component, read by a recruiter as that candidate's interview time
 * and interviewer. The same kind of thing was found before on the dashboard
 * (SYN-010, SYN-011) — each time by a person noticing it.
 *
 * This reads the components, one line at a time, for the two shapes those
 * took: a person's name written into an `<Avatar>`, and a 12-hour clock time
 * ("2:30 PM") written into the page. It cannot see other invented data — a
 * name held in a variable, a name with no avatar, "Tomorrow" with no time, a
 * date, a number, a sentence. A screen still has to be checked against the API.
 */
const PERSON = /<Avatar\b[^>]*\bname=(?:"[^"{]+"|'[^']+'|\{\s*["'`][^"'`]+["'`]\s*\})/
const CLOCK = /\b\d{1,2}:\d{2}\s?[AaPp]\.?[Mm]\b/
// A time inside an example for a text box is a hint, not data.
const isHintOrComment = (line: string) => /^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) || /\b(placeholder|hint)=/.test(line)

/**
 * Illustrations that are allowed to show made-up people, by file: how many lines, and why.
 * None now: the sample cards beside the sign-in and sign-up forms were the only two (SYN-040).
 */
const ILLUSTRATIONS: Record<string, { lines: number; why: string }> = {}

const hits = [...sourceFiles('components'), ...sourceFiles('app')].flatMap((file) =>
  readFileSync(join(ROOT, file), 'utf8').split('\n')
    .filter((line) => (PERSON.test(line) || CLOCK.test(line)) && !isHintOrComment(line))
    .map((line) => ({ file, line: line.trim() })))

// SYN-080: the interview page said "Auto-saved 1 min ago" although nothing was saved.
describe('no screen says something was auto-saved (SYN-080)', () => {
  const AUTO_SAVED = /auto-?\s?saved/i

  it('no component under components/ or app/ shows an "auto-saved" line', () => {
    const lines = [...sourceFiles('components'), ...sourceFiles('app')].flatMap((file) =>
      readFileSync(join(ROOT, file), 'utf8').split('\n')
        .filter((line) => AUTO_SAVED.test(line) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line))
        .map((line) => `${file}: ${line.trim()}`))
    expect(lines).toEqual([])
  })

  it('the pattern catches the line that was on the page, and leaves a comment alone', () => {
    expect(AUTO_SAVED.test('Auto-saved {minutes} min ago')).toBe(true)
    expect(AUTO_SAVED.test('<span>Autosaved</span>')).toBe(true)
    expect(AUTO_SAVED.test('{notesHint(feedbackSubmitted)}')).toBe(false)
  })
})

// SYN-040: the sign-in and sign-up pages showed three floating cards — "Priya Sharma · Senior
// Engineer · 92", "3 high-potential matches found", "Interview scheduled · Tomorrow at 2:30 PM" —
// a person, a count and a time that exist nowhere.
describe('the sign-in and sign-up pages show no sample card (SYN-040)', () => {
  for (const file of ['components/(auth)/LoginForm.tsx', 'components/(auth)/AuthLayout.tsx']) {
    it(`${file.split('/').pop()} has no made-up candidate, count or interview`, () => {
      const source = readFileSync(join(ROOT, file), 'utf8')
      for (const gone of ['Priya Sharma', 'high-potential', 'Interview scheduled', 'Tomorrow', 'tsLogin-illu']) {
        expect(source, `"${gone}" must not be in ${file}`).not.toContain(gone)
      }
    })
  }

  it('the styles of the sample cards went with them', () => {
    expect(readFileSync(join(ROOT, 'app/globals.css'), 'utf8')).not.toContain('tsLogin-illu')
  })
})

describe('no person or clock time is written into a screen (SYN-078)', () => {
  it('finds the files it is meant to read', () => {
    expect(sourceFiles('components').length).toBeGreaterThan(20)
  })

  it('outside the listed illustrations, no component names a person on an avatar or prints a clock time of its own', () => {
    expect(hits.filter((h) => !(h.file in ILLUSTRATIONS)).map((h) => `${h.file}: ${h.line}`)).toEqual([])
  })

  it('each illustration has exactly the lines it is listed with', () => {
    const found = Object.fromEntries(Object.keys(ILLUSTRATIONS).map((file) => [file, hits.filter((h) => h.file === file).length]))
    expect(found).toEqual(Object.fromEntries(Object.entries(ILLUSTRATIONS).map(([file, { lines }]) => [file, lines])))
  })

  it('the patterns catch the two shapes, and leave real data, a hint and a comment alone', () => {
    for (const line of [
      '<Avatar name="John Smith" size={14}/> John Smith',
      '<Icon.Clock size={10}/> Tomorrow 2:30 PM',
      '<div>Tomorrow at 2:30 PM</div>',
      '<Avatar size={22} color="#EC4899" name="Priya Sharma" />',
      "<Avatar name='Dana Cho' />",
      '<Avatar name={"Dana Cho"} />',
      '<span>Starts 9:05am</span>',
    ]) expect((PERSON.test(line) || CLOCK.test(line)) && !isHintOrComment(line), line).toBe(true)
    for (const line of [
      '<Avatar name={c.shown.name} size={28}/>',
      '<Avatar name={iv.candidate_name ?? iv.candidate_id} size={44}/>',
      '{formatTime(iv.scheduled_at)}',
      '<Input placeholder="e.g. 2:30 PM" />',
      '// shows "Tomorrow 2:30 PM" on every card',
    ]) expect((PERSON.test(line) || CLOCK.test(line)) && !isHintOrComment(line), line).toBe(false)
  })
})
