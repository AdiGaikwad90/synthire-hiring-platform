import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'

/**
 * SYN-024 — a button that does nothing. The app had them on almost every
 * screen ("Export", "Summarize", "Save template", "Column options", "Add
 * candidate", "Help & docs", a formatting toolbar over a plain text box), and
 * each one was found by a person clicking it. This reads every component and
 * fails on a `<button>`, `<Button>`, `<IconButton>` or `<a>` that has nothing
 * to do when it is used.
 *
 * It is a scan of the source, not a render: it cannot see a handler that is
 * passed in some unusual way, and it does not prove that a handler does
 * something useful. A control that is right as it is goes in EXCEPTIONS, with
 * the reason.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** `file: start of the tag` → why it may stay. An entry that matches nothing fails the suite, so the list shrinks. */
const EXCEPTIONS: Record<string, string> = {
  'components/(auth)/LoginForm.tsx: <a>': 'Terms / Privacy with no page to open — SYN-053',
  'components/(auth)/SignupForm.tsx: <a style={{ color: "var(--primary-3)" }}>': 'Terms / Privacy with no page to open — SYN-053',
  'components/(recruiter)/PipelineKanban.tsx: <button className="active" aria-current="page">': 'the view that is already open',
}

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return entry.name.endsWith('.tsx') ? [path] : []
  })
}

/** Every opening tag of a control: read to the `>` that closes it, skipping `{…}` and strings. */
function controls(source: string): { name: string; tag: string; start: number }[] {
  const found: { name: string; tag: string; start: number }[] = []
  for (const match of source.matchAll(/<(button|Button|IconButton|a)\b/g)) {
    let i = match.index + match[0].length
    let depth = 0
    let quote = ''
    for (; i < source.length; i++) {
      const ch = source[i]
      if (quote) { if (ch === quote) quote = ''; continue }
      if (ch === '"' || ch === "'" || ch === '`') quote = ch
      else if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '>' && depth === 0) break
    }
    found.push({ name: match[1], tag: source.slice(match.index, i + 1).replace(/\s+/g, ' '), start: match.index })
  }
  return found
}

/** Does the control do something when used? */
function isLive(control: { name: string; tag: string; start: number }, source: string): boolean {
  const { name, tag } = control
  if (/\bonClick=|\{\.\.\./.test(tag)) return true
  if (name === 'a') return /\bhref=/.test(tag) && !tag.includes('href="#"')
  if (/type="submit"/.test(tag)) return true
  if (/\sdisabled(?!=)/.test(tag)) return true // always disabled: it says so, it does not pretend
  // A button that is the content of a link: the link is what acts.
  const before = source.slice(0, control.start).trimEnd()
  const parent = before.slice(before.lastIndexOf('<'))
  return /^<a\b/.test(parent) && /\bhref=/.test(parent) && before.endsWith('>')
}

const dead = [...sourceFiles('components'), ...sourceFiles('app')].flatMap((file) => {
  const source = readFileSync(join(ROOT, file), 'utf8')
  return controls(source).filter((c) => !isLive(c, source)).map((c) => `${relative('.', file)}: ${c.tag}`)
})

describe('no control without something to do (SYN-024)', () => {
  it('finds the controls it is meant to read', () => {
    // A scan that reads nothing passes for the wrong reason.
    expect(sourceFiles('components').length).toBeGreaterThan(20)
  })

  it('every button and link acts, or is listed as an exception with its reason', () => {
    expect(dead.filter((entry) => !(entry in EXCEPTIONS))).toEqual([])
  })

  it('has no exception that no longer applies', () => {
    expect(Object.keys(EXCEPTIONS).filter((entry) => !dead.includes(entry))).toEqual([])
  })
})

describe('the scan itself', () => {
  const live = (jsx: string) => controls(jsx).every((c) => isLive(c, jsx))

  it('accepts a handler, a submit button, a link with a target, props passed through, and a button inside a link', () => {
    for (const jsx of [
      '<button onClick={() => go(a > b)}>Go</button>',
      '<Button type="submit">Save</Button>',
      '<a href="/login">Sign in</a>',
      '<Button {...props}>Any</Button>',
      '<a href={url} download>\n  <Button variant="ghost">Download</Button>\n</a>',
      '<Button disabled title="No meeting link provided">Join</Button>',
    ]) expect(live(jsx), jsx).toBe(true)
  })

  it('refuses a button with no handler, one that is only sometimes disabled, a link with no target, and a link to "#"', () => {
    for (const jsx of [
      '<Button variant="secondary">Export</Button>',
      '<button title="Bold"><b>B</b></button>',
      '<IconButton icon={<X size={13}/>} label="Column options" />',
      '<Button disabled={!ready}>Send</Button>',
      '<a>Terms</a>',
      '<a href="#">Docs</a>',
      '<div><Button>Not in a link</Button></div>',
    ]) expect(live(jsx), jsx).toBe(false)
  })
})
