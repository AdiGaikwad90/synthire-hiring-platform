import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JOB_TITLE_MAX, jobStepErrors, jobTitleProblem, skillProblem, skillsNotIn } from '../lib/job-form'

/**
 * SYN-126. Create job took a 308-character title through steps 1 to 3; the
 * API refused it at step 4 with "Validation failed" and no field named, and
 * the line stayed after the title was fixed. "Go" and "go" were both accepted,
 * one skill could be required and nice-to-have at once, and "Add at least one
 * required skill" stayed after one was added.
 *
 * The checks are pure functions, tested for real. The two forms are `.tsx`
 * components (Tier D, no DOM in this suite), so their source is read. The
 * forms were checked in Chrome.
 */
const title = (n: number) => 'x'.repeat(n)

describe('jobTitleProblem — the limit the API has, said on the step that has the field', () => {
  it('happy path: a normal title has no problem', () => {
    expect(jobTitleProblem('Senior Backend Engineer')).toBeNull()
  })

  it('boundaries: 200 characters pass, 201 do not, and the message gives both numbers', () => {
    expect(jobTitleProblem(title(JOB_TITLE_MAX))).toBeNull()
    expect(jobTitleProblem(title(JOB_TITLE_MAX + 1))).toBe('The job title has 201 characters. The limit is 200.')
    expect(jobTitleProblem(title(308))).toBe('The job title has 308 characters. The limit is 200.')
  })

  // The form sends the title without the spaces around it, and the API counts what it gets.
  it('positive variants: spaces around the title do not count', () => {
    expect(jobTitleProblem(`  ${title(JOB_TITLE_MAX)}  `)).toBeNull()
    expect(jobTitleProblem(' a ')).toBeNull()
  })

  it('empty: no title, or only spaces, is "required"', () => {
    for (const t of ['', ' ', '\n\t ']) expect(jobTitleProblem(t), JSON.stringify(t)).toBe('Job title is required')
  })

  it('the limit is the one in the API', () => {
    const api = readFileSync(join(__dirname, '../../backend/src/types/api.ts'), 'utf8')
    const schema = api.slice(api.indexOf('export const createJobSchema'))
    expect(schema).toMatch(new RegExp(`title: z\\.string\\(\\)\\.min\\(1\\)\\.max\\(${JOB_TITLE_MAX}\\),`))
  })
})

describe('jobStepErrors — what stops a step of Create job', () => {
  const ok = { title: 'Data Engineer', required_skills: ['SQL'] }

  it('happy path: a step with nothing wrong has no errors', () => {
    for (const step of [1, 2, 3, 4]) expect(jobStepErrors(step, ok), `step ${step}`).toEqual({})
  })

  it('step 1 checks the title, and nothing of step 2', () => {
    expect(jobStepErrors(1, { title: '', required_skills: [] })).toEqual({ title: 'Job title is required' })
    expect(jobStepErrors(1, { title: title(201), required_skills: [] })).toEqual({ title: 'The job title has 201 characters. The limit is 200.' })
  })

  it('step 2 checks the required skills, and nothing of step 1', () => {
    expect(jobStepErrors(2, { title: '', required_skills: [] })).toEqual({ required_skills: 'Add at least one required skill' })
    expect(jobStepErrors(2, { title: '', required_skills: ['Go'] })).toEqual({})
  })

  it('steps 3 and 4, and a step that does not exist, check nothing', () => {
    for (const step of [3, 4, 0, 5, NaN]) expect(jobStepErrors(step, { title: '', required_skills: [] }), `step ${step}`).toEqual({})
  })
})

describe('skillProblem — a skill is in one list, one time', () => {
  const lists = { required_skills: ['Go', 'PostgreSQL'], nice_to_have_skills: ['Kafka'] }

  it('happy path: a new skill can go in either list', () => {
    expect(skillProblem('Rust', 'required_skills', lists)).toBeNull()
    expect(skillProblem('Rust', 'nice_to_have_skills', lists)).toBeNull()
  })

  it('refuses a skill that is in the same list, in any case and with spaces, and names the one that is there', () => {
    for (const draft of ['Go', 'go', 'GO', '  go  ']) {
      expect(skillProblem(draft, 'required_skills', lists), JSON.stringify(draft)).toBe('"Go" is already in this list.')
    }
    expect(skillProblem('kafka', 'nice_to_have_skills', lists)).toBe('"Kafka" is already in this list.')
  })

  it('refuses a skill that is in the other list, and says which', () => {
    expect(skillProblem('kafka', 'required_skills', lists)).toBe('"Kafka" is already a nice-to-have skill. Remove it there first.')
    expect(skillProblem('postgresql', 'nice_to_have_skills', lists)).toBe('"PostgreSQL" is already a required skill. Remove it there first.')
  })

  // Documented, not endorsed: only the same word counts. "Golang" is not "Go".
  it('boundaries: a skill that only starts with another, or holds it, is a new skill', () => {
    expect(skillProblem('Golang', 'required_skills', lists)).toBeNull()
    expect(skillProblem('G', 'required_skills', lists)).toBeNull()
  })

  it('empty: nothing typed is no problem — there is nothing to add', () => {
    for (const draft of ['', '   ']) expect(skillProblem(draft, 'required_skills', lists), JSON.stringify(draft)).toBeNull()
    // Also when a stored job has an empty skill in its list: the edit form must not say that "" is there.
    expect(skillProblem(' ', 'required_skills', { required_skills: [''], nice_to_have_skills: [' '] })).toBeNull()
  })

  it('empty lists refuse nothing', () => {
    expect(skillProblem('Go', 'required_skills', { required_skills: [], nice_to_have_skills: [] })).toBeNull()
  })
})

describe('skillsNotIn — an uploaded JD does not put one skill in both lists', () => {
  it('leaves out the skills that the other list has, in any case, and keeps the order', () => {
    expect(skillsNotIn(['Kafka', 'go', 'Docker', ' POSTGRESQL '], ['Go', 'PostgreSQL'])).toEqual(['Kafka', 'Docker'])
  })

  it('keeps everything when the other list is empty, and gives an empty list for one', () => {
    expect(skillsNotIn(['Kafka'], [])).toEqual(['Kafka'])
    expect(skillsNotIn([], ['Go'])).toEqual([])
  })
})

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('SYN-126 — Create job checks each field on its own step', () => {
  const src = read('components/(recruiter)/JobForm.tsx')

  it('the steps are checked by jobStepErrors(), on Continue and again on Create job', () => {
    expect(src).toContain('const validateStep = (s: number) => jobStepErrors(s, form);')
    expect(src).not.toContain('"Job title is required"')
  })

  it('a field that changes loses its error, and the refusal of the last Create job goes too', () => {
    const update = src.slice(src.indexOf('const updateForm ='), src.indexOf('const updateImportance ='))
    expect(update).toContain('setForm(s => ({ ...s, [key]: value }));')
    expect(update).toMatch(/setErrors\(e => \{ const \{ \[key\]: _gone, \.\.\.rest \} = e; return rest; \}\);/)
    expect(update).toContain('setSubmitError(null);')
  })

  it('a skill is added only when skillProblem() has nothing against it, and the reason shows at its field', () => {
    const add = src.slice(src.indexOf('const addSkill ='), src.indexOf('const removeSkill ='))
    expect(add).toMatch(/const problem = skillProblem\(draft, list, form\);\s*setRefused\(r => \(\{ \.\.\.r, \[list\]: problem \}\)\);\s*if \(problem \|\| !draft\.trim\(\)\) return;/)
    expect(src).toContain('error={refused.required_skills ?? errors.required_skills}')
    expect(src).toContain('error={refused.nice_to_have_skills ?? undefined}')
    // The old check knew only the same spelling in the same list.
    expect(src).not.toContain('form[list].includes(t)')
  })

  it('a refusal goes when the draft changes', () => {
    expect(src).toMatch(/setDraft=\{d => \{ setRefused\(r => \(\{ \.\.\.r, required_skills: null \}\)\); setSkillDraft\(d\); \}\}/)
    expect(src).toMatch(/setDraft=\{d => \{ setRefused\(r => \(\{ \.\.\.r, nice_to_have_skills: null \}\)\); setNiceDraft\(d\); \}\}/)
  })

  it('a JD that names one skill in both lists keeps it as required', () => {
    expect(src).toContain('nice_to_have_skills: skillsNotIn(nice, required),')
  })

  it('a refusal from the API shows the message of the field that was refused, not only "Validation failed"', () => {
    expect(src).toContain('setSubmitError(apiErrorMessage(err, "Failed to create job"));')
  })
})

describe('SYN-126 — the edit form has the same checks', () => {
  const src = read('components/(recruiter)/JobEditForm.tsx')

  it('Save checks the title first and sends nothing when it has a problem', () => {
    const save = src.slice(src.indexOf('const handleSave ='), src.indexOf('return ('))
    expect(save).toMatch(/const problem = jobTitleProblem\(form\.title\);\s*setTitleError\(problem\);\s*if \(problem\) \{ toast\(\{ message: problem, variant: "error" \}\); return; \}/)
    expect(save.indexOf('if (problem) {')).toBeGreaterThan(-1)
    expect(save.indexOf('if (problem) {')).toBeLessThan(save.indexOf('updateJob.mutate('))
    expect(src).toContain('error={titleError ?? undefined}')
  })

  it('the title loses its error when it changes', () => {
    expect(src).toContain('onChange={e => { setTitleError(null); set("title", e.target.value); }}')
  })

  it('a skill is added only when skillProblem() has nothing against it, and the reason is shown', () => {
    const add = src.slice(src.indexOf('const addSkill ='), src.indexOf('const removeSkill ='))
    expect(add).toMatch(/const problem = skillProblem\(val, type, form\);\s*setRefused\(\{ \[type\]: problem \}\);\s*if \(problem \|\| !val\.trim\(\)\) return;/)
    expect(src.match(/\{refused\.(required_skills|nice_to_have_skills) && /g)).toHaveLength(2)
  })

  it('a refusal from the API shows the message of the field that was refused, not only "Validation failed"', () => {
    expect(src).toContain('toast({ message: apiErrorMessage(err, "Failed to update job."), variant: "error" });')
  })
})
