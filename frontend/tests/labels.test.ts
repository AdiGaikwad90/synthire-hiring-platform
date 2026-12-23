import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-085 — labels that said more than the data behind them. Each was true of
 * nothing the code does:
 *
 *   "Top candidates this week"   the highest scores of all time; no week filter
 *   the bar on a job card        candidate count × 10% — full at ten candidates
 *   "<name> submitted application"  a recruiter uploaded the resume
 *   "Round-specific scoring"     the same four ratings for every round
 *   "Previous feedback"          this interview's feedback, not earlier rounds'
 *   "— helps with calibration"   nothing uses the notes for calibration
 *   "Applied for: <job>"         the job a recruiter uploaded the resume to
 *   the "Pipeline" bar (job table)  the candidate count again, on a scale that moved with the filter
 *   "Start interview"            starts a stopwatch on the page, nothing else
 *   "You have 3 interviews today"  the company's interviews, said to a recruiter
 *
 * The screens are components (Tier D), so this reads their source: the retired
 * wording must not come back. It cannot tell whether a new label is true.
 */
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const RETIRED: [file: string, phrase: string | RegExp, why: string][] = [
  ['components/(recruiter)/Dashboard.tsx', /Top candidates this week/, 'the list is all time'],
  ['components/(recruiter)/Dashboard.tsx', /You have\b/, 'the interviews are the company\'s, not the viewer\'s'],
  ['components/(recruiter)/Jobs.tsx', /candidate_count \?\? 0\) \* 10/, 'a bar scaled to "ten candidates is full"'],
  ['components/(recruiter)/CandidateDetail.tsx', 'submitted application', 'the candidate submitted nothing'],
  ['components/(recruiter)/CandidateDetail.tsx', 'Applied for', 'a recruiter uploaded the resume to this job'],
  ['components/(recruiter)/Jobs.tsx', /<div>Pipeline<\/div>/, 'the bar repeated the count and said nothing about a pipeline'],
  ['components/(interviewer)/InterviewConduct.tsx', /Round-specific/, 'the ratings are the same for every round'],
  ['components/(interviewer)/InterviewConduct.tsx', 'Previous feedback', 'it is this interview\'s feedback'],
  ['components/(interviewer)/InterviewConduct.tsx', 'helps with calibration', 'nothing uses the notes for calibration'],
  ['components/(interviewer)/InterviewConduct.tsx', 'Start interview', 'it starts a stopwatch only'],
  // SYN-029: a recruiter adds candidates; nobody applies.
  ['components/(recruiter)/Candidates.tsx', /[Rr]ecently applied/, 'the list is ordered by when a candidate was added'],
  ['components/(interviewer)/InterviewerHome.tsx', 'feedbacks', '"feedback" has no plural'],
  // SYN-032: a resume is a candidate as soon as it is uploaded; the last button added nothing.
  ['components/(recruiter)/ResumeBatchModal.tsx', /to pipeline/, 'the candidates were added when the files were uploaded'],
  ['components/(recruiter)/ResumeBatchModal.tsx', /added to \$\{/, 'a closing message that said the candidates were added only now'],
  // SYN-030
  ['components/(interviewer)/InterviewConduct.tsx', 'Open Zoom', 'the link can be for any provider, or missing'],
  ['components/(interviewer)/InterviewerHome.tsx', 'Join interview', 'both meeting buttons say "Join meeting"'],
  // SYN-037: four Settings tabs opened a page that only said it was coming.
  ['components/(recruiter)/Settings.tsx', /coming soon/i, 'a tab with nothing behind it is not on the screen'],
  // SYN-087: a recruiter uploads resumes; a job is never published; importances are weights, not shares.
  ['components/(recruiter)/Jobs.tsx', 'accepting applications', 'the status does not stop uploads, and nobody applies'],
  ['components/(recruiter)/Dashboard.tsx', 'from application to hire', 'time to hire runs from the upload'],
  ['components/(recruiter)/Jobs.tsx', /\bPosted\b/, 'the date is when the job was created; it is posted nowhere'],
  ['components/(recruiter)/Candidates.tsx', /\bPosted\b/, 'the date is when the job was created; it is posted nowhere'],
  ['components/(recruiter)/Jobs.tsx', /\{dim\.importance\}%</, 'an importance is a 0–100 weight, not a share'],
  ['components/(recruiter)/JobForm.tsx', /\}%<|>%<|0-100%|avgPriority\}%|subAvg\}%/, 'an importance is a 0–100 weight, not a share'],
  ['components/(recruiter)/JobForm.tsx', 'publish', 'a job is never published anywhere'],
  ['components/(auth)/AuthLayout.tsx', 'candidate matching', 'the product scores a candidate against one job; it does not search for matches'],
  ['components/(auth)/LoginForm.tsx', 'candidate matching', 'the product scores a candidate against one job; it does not search for matches'],
]

describe('every Settings tab has a page (SYN-037)', () => {
  // Profile, Email templates, Integrations and Billing were in the menu and opened
  // "This section is coming soon." A tab is in the menu only when something renders for it.
  it('each tab in the menu is rendered by the component', () => {
    const source = read('components/(recruiter)/Settings.tsx')
    const menu = source.slice(source.indexOf('const sections = ['), source.indexOf('];', source.indexOf('const sections = [')))
    // Every `id:` of the menu, however it is quoted or spaced — and as many ids as menu entries.
    const ids = [...menu.matchAll(/id:\s*["']([^"']+)["']/g)].map((m) => m[1])
    expect(ids.length).toBeGreaterThan(0)
    expect(ids.length, 'every menu entry must have an id this test can read').toBe(menu.split('label:').length - 1)
    const pages = source.slice(source.indexOf('return ('))
    for (const id of ids) {
      expect(pages, `the "${id}" tab must render something`).toMatch(new RegExp(`section === ["']${id}["']`))
    }
  })

  // An interviewer is sent away from /settings (middleware): the item was a link to nowhere for them.
  it('the top bar offers Settings only to a role that can open it', () => {
    const source = read('components/shared/Navigation.tsx')
    expect(source).toContain('const canOpenSettings = can(user, "team.read") || can(user, "settings.rounds")')
    expect(source).toMatch(/\{canOpenSettings && \(\s*<>\s*<button onClick=\{\(\) => \{ setMenuOpen\(false\); router\.push\('\/settings'\); \}\}/)
  })

  it('there is no page for a tab that is not there', () => {
    expect(read('components/(recruiter)/Settings.tsx')).not.toMatch(/ComingSoon/)
  })
})

describe('labels say what the data is (SYN-085)', () => {
  for (const [file, phrase, why] of RETIRED) {
    it(`${file.split('/').pop()} no longer says ${phrase} — ${why}`, () => {
      const source = read(file)
      const found = typeof phrase === 'string' ? source.includes(phrase) : phrase.test(source)
      expect(found).toBe(false)
    })
  }

  it('the labels that replaced them are on the screens', () => {
    expect(read('components/(recruiter)/Dashboard.tsx')).toContain('Highest scores, all time')
    const candidate = read('components/(recruiter)/CandidateDetail.tsx')
    expect(candidate).toContain('was added as a candidate')
    expect(candidate).toContain('Job: <span')
    const interview = read('components/(interviewer)/InterviewConduct.tsx')
    expect(interview).toContain('Start timer')
    expect(interview).toContain('Submitted feedback')
    expect(read('components/(recruiter)/ResumeBatchModal.tsx')).toContain('View candidates')
  })
})

describe('the invitation page does not sell the recruiter product to an interviewer (SYN-087)', () => {
  // The product lines beside the account forms ("a pipeline in one place") are
  // not what an invited interviewer can do; the page has its own subtitle.
  it('turns the product lines off', () => {
    expect(read('app/(auth)/invite/[token]/page.tsx')).toMatch(/points=\{false\}/)
  })
})
