import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { auditSentence, type AuditItem } from '@/lib/audit'
import { ROOT, sourceFiles } from './source-files'

/**
 * SYN-172 — Settings → Audit log. Each row of `GET /api/audit-log` is one
 * sentence. The API joins the names at read time, so any of them can be null
 * (the person or the record is gone), `detail` can be null, and a later release
 * can write an action this one does not know: none of that may break the page.
 */

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** The names in the API's `AUDIT_ACTIONS` list, read from its source (the frontend does not import from the backend). */
function apiActions(): string[] {
  const body = /export const AUDIT_ACTIONS = \[([\s\S]*?)\] as const/.exec(read('../backend/src/db/queries/audit.ts'))?.[1] ?? ''
  return [...body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
}

const EMPTY: AuditItem = {
  id: 'a1', action: '', actorId: null, actorName: null, targetType: null, targetId: null, targetName: null,
  candidateId: null, candidateName: null, jobId: null, jobTitle: null, fromStage: null, toStage: null, detail: null,
  createdAt: '2026-12-01T10:00:00.000Z',
}

/** A row with every name there: the actor, a member, a candidate and its job. */
const full = (action: string, detail: Record<string, unknown> | null = null): AuditItem => ({
  ...EMPTY, action, actorId: 'u1', actorName: 'Sam Lee', targetName: 'Ana Ruiz', candidateName: 'Dana Cho', jobTitle: 'Platform Engineer', detail,
})

describe('auditSentence — happy path and variants', () => {
  it('auditSentence has a sentence for every action of the API', () => {
    const expected: Record<string, string> = {
      candidate_added: 'Sam Lee added Dana Cho to Platform Engineer',
      stage_changed: 'Sam Lee moved Dana Cho from New to Shortlisted in Platform Engineer',
      interview_scheduled: 'Sam Lee scheduled an interview with Dana Cho for Platform Engineer',
      feedback_submitted: 'Sam Lee sent feedback on Dana Cho for Platform Engineer',
      candidate_deleted: 'Sam Lee deleted a candidate from Platform Engineer',
      job_created: 'Sam Lee created the job Platform Engineer',
      job_changed: 'Sam Lee changed the job Platform Engineer: title, required skills, job description file',
      job_deleted: 'Sam Lee deleted the job Old Opening',
      interview_cancelled: 'Sam Lee cancelled the interview with Dana Cho for Platform Engineer',
      interview_moved: 'Sam Lee moved the interview with Dana Cho for Platform Engineer to a new time',
      interviewer_assigned: 'Sam Lee assigned an interviewer to the interview with Dana Cho for Platform Engineer',
      invitation_sent: 'Sam Lee invited a@b.co as Interviewer',
      invitation_accepted: 'Sam Lee accepted the invitation for a@b.co as Interviewer',
      invitation_withdrawn: 'Sam Lee withdrew the invitation for a@b.co',
      role_changed: 'Sam Lee changed Ana Ruiz from Interviewer to Recruiter',
      member_removed: 'Sam Lee removed Ana Ruiz from the team',
      member_restored: 'Sam Lee brought Ana Ruiz back to the team',
      password_changed: 'Sam Lee changed their password',
      signed_out_everywhere: 'Sam Lee signed out on every device',
    }
    const actions = apiActions()
    expect(actions, 'AUDIT_ACTIONS not found in the backend source').toHaveLength(19)
    // A new action in the API fails here until it has its sentence.
    expect(Object.keys(expected).sort()).toEqual([...actions].sort())

    const detail: Record<string, Record<string, unknown>> = {
      job_changed: { fields: 'title,required_skills,jd' },
      job_deleted: { title: 'Old Opening' },
      invitation_sent: { email: 'a@b.co', role: 'interviewer' },
      invitation_accepted: { email: 'a@b.co', role: 'interviewer' },
      invitation_withdrawn: { email: 'a@b.co' },
      role_changed: { from: 'interviewer', to: 'recruiter' },
    }
    for (const action of actions) {
      const item = { ...full(action, detail[action] ?? null), ...(action === 'stage_changed' ? { fromStage: 'new', toStage: 'shortlisted' } : {}) }
      expect(auditSentence(item), action).toBe(expected[action])
    }
  })

  it('the examples of the plan', () => {
    expect(auditSentence(full('role_changed', { from: 'interviewer', to: 'recruiter' }))).toBe('Sam Lee changed Ana Ruiz from Interviewer to Recruiter')
    expect(auditSentence(full('member_removed'))).toBe('Sam Lee removed Ana Ruiz from the team')
    expect(auditSentence({ ...EMPTY, action: 'invitation_sent', detail: { email: 'a@b.co', role: 'admin' } })).toBe('Someone invited a@b.co as Admin')
  })

  it('a candidate still being processed is not called by the placeholder name', () => {
    expect(auditSentence({ ...full('candidate_added'), candidateName: 'Processing...' })).toBe('Sam Lee added Unknown candidate to Platform Engineer')
  })
})

describe('auditSentence — empty, invalid and unknown', () => {
  it('an unknown action, a null actor, a null target and a null detail give a sentence and do not throw', () => {
    expect(auditSentence(full('something_new'))).toBe('Sam Lee did something else (something_new)')
    expect(auditSentence({ ...EMPTY, action: 'something_new' })).toBe('Someone did something else (something_new)')
    expect(auditSentence({ ...EMPTY, action: 'member_removed' })).toBe('Someone removed a member from the team')
    expect(auditSentence({ ...EMPTY, action: 'role_changed' })).toBe('Someone changed the role of a member')
    expect(auditSentence({ ...EMPTY, action: 'stage_changed' })).toBe('Someone moved a deleted candidate')
    expect(auditSentence({ ...EMPTY, action: 'candidate_added' })).toBe('Someone added a deleted candidate')
    expect(auditSentence({ ...EMPTY, action: 'job_created' })).toBe('Someone created a job since deleted')
    expect(auditSentence({ ...EMPTY, action: 'job_changed', detail: { fields: 'jd' } })).toBe('Someone changed a job since deleted: job description file')
    expect(auditSentence({ ...EMPTY, action: 'job_deleted' })).toBe('Someone deleted a job')
    expect(auditSentence({ ...EMPTY, action: 'invitation_sent' })).toBe('Someone invited someone')
    expect(auditSentence({ ...EMPTY, action: 'invitation_withdrawn' })).toBe('Someone withdrew an invitation')

    // Every action, with nothing known and with a detail of the wrong types: a sentence, never "undefined" or "null".
    const wrong = { email: 42, role: {}, from: [], to: null, fields: 7, title: false }
    for (const action of [...apiActions(), 'something_new', '']) {
      for (const item of [{ ...EMPTY, action }, { ...EMPTY, action, detail: wrong as Record<string, unknown> }]) {
        const sentence = auditSentence(item)
        expect(sentence, action).toMatch(/^Someone \S/)
        expect(sentence, action).not.toMatch(/undefined|null|\[object/)
      }
    }
  })

  it('a role the screen does not know is shown as it is', () => {
    expect(auditSentence(full('role_changed', { from: 'owner', to: 'admin' }))).toBe('Sam Lee changed Ana Ruiz from owner to Admin')
    expect(auditSentence(full('role_changed', { to: 'admin' }))).toBe('Sam Lee changed the role of Ana Ruiz to Admin')
  })
})

describe('Settings — the Audit log tab', () => {
  it('the Audit log tab is offered by permission, not by role', () => {
    const settings = read('components/(recruiter)/Settings.tsx')
    const held = /const (\w+) = can\(user, ["']audit\.read["']\);/.exec(settings)?.[1]
    expect(held, 'Settings asks can(user, "audit.read")').toBeTruthy()
    // The tab is in the list only with the permission, and the page renders only with it:
    // a user without it who has the section open (state kept from before) gets no list and no request.
    expect(settings).toMatch(new RegExp(`\\.\\.\\.\\(${held} \\? \\[\\{ id: "audit", label: "Audit log"`))
    expect(settings).toMatch(new RegExp(`section === "audit" && ${held} && <AuditLog`))
    // Nowhere else renders the list.
    const elsewhere = [...sourceFiles('components'), ...sourceFiles('app')]
      .filter((f) => !f.endsWith('Settings.tsx') && !f.endsWith('AuditLog.tsx') && read(f).includes('<AuditLog'))
    expect(elsewhere).toEqual([])
  })
})
