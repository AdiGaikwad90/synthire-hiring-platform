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
 * It is a scan of the source, not a render. It checks that a control has
 * something attached — a handler, a target, a submit — and that the handler is
 * not an empty function. It does not prove that a handler does something
 * useful: a button that only says "coming soon" passes (SYN-037, SYN-054), and
 * so does one that calls a function with an empty body (SYN-074). A control
 * that is right as it is goes in EXCEPTIONS, with the reason.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * `file: the tag` → how many of it may stay, and why. The count is exact: one
 * more dead link in the same file fails, and so does an entry that matches
 * fewer than it says — the list can only shrink.
 */
const EXCEPTIONS: Record<string, { count: number; why: string }> = {
  'components/(auth)/LoginForm.tsx: <a>': { count: 2, why: 'Terms and Privacy, with no page to open — SYN-053' },
  'components/(auth)/SignupForm.tsx: <a style={{ color: "var(--primary-3)" }}>': { count: 2, why: 'Terms and Privacy, with no page to open — SYN-053' },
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
  // A handler that is there and is not an empty function; or props handed on by a wrapper.
  if (/\bonClick=/.test(tag) && !/\bonClick=\{\s*\(\)\s*=>\s*\{\s*\}\s*\}/.test(tag)) return true
  if (/\{\.\.\.\w+\}/.test(tag)) return true
  if (name === 'a') return goesSomewhere(tag)
  if (/type="submit"/.test(tag)) return true
  if (/\sdisabled(?![=\w])/.test(tag)) return true // always disabled: it says so, it does not pretend
  if (/\baria-current=/.test(tag)) return true // the tab or view that is already open
  // A button that is the content of a link: the link is what acts.
  const before = source.slice(0, control.start).trimEnd()
  const parent = before.slice(before.lastIndexOf('<'))
  return /^<a\b/.test(parent) && before.endsWith('>') && goesSomewhere(parent)
}

/** A link with a target: an `href` that is not empty, "#" or a `javascript:` URL. */
function goesSomewhere(tag: string): boolean {
  return /\bhref=/.test(tag) && !/\bhref=\{?["'`](#|javascript:[^"'`]*)?["'`]/.test(tag)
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

  it('each exception matches exactly as many controls as it says', () => {
    const found = Object.fromEntries(Object.keys(EXCEPTIONS).map((entry) => [entry, dead.filter((d) => d === entry).length]))
    expect(found).toEqual(Object.fromEntries(Object.entries(EXCEPTIONS).map(([entry, { count }]) => [entry, count])))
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
      '<button className="active" aria-current="page">Board</button>',
      '<button style={{ ...base, color }} onClick={save}>Save</button>',
    ]) expect(live(jsx), jsx).toBe(true)
  })

  it('refuses a button with no handler or an empty one, one that is only sometimes disabled, and a link with no real target', () => {
    for (const jsx of [
      '<Button variant="secondary">Export</Button>',
      '<button title="Bold"><b>B</b></button>',
      '<IconButton icon={<X size={13}/>} label="Column options" />',
      '<Button disabled={!ready}>Send</Button>',
      '<a>Terms</a>',
      '<a href="#">Docs</a>',
      '<div><Button>Not in a link</Button></div>',
      '<button onClick={() => {}}>Later</button>',
      '<button style={{ ...base }}>Styled, no handler</button>',
      '<a href="">Empty</a>',
      "<a href={'#'}>Hash</a>",
      '<a href="javascript:void(0)">Script</a>',
      '<a href="#">\n  <Button>In a link to nowhere</Button>\n</a>',
    ]) expect(live(jsx), jsx).toBe(false)
  })
})
