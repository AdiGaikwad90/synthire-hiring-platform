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

  // The API counts UTF-16 code units (zod's .max() reads .length), and so does the form: a
  // title that the form passed and the API refused would be the fault of SYN-126 again. An
  // emoji is two units, so the message can say one more than a person counts. A limitation, pinned.
  it('counts as the API does: an emoji is two', () => {
    expect(jobTitleProblem(title(198) + '📄')).toBeNull()
    expect(jobTitleProblem(title(199) + '📄')).toBe('The job title has 201 characters. The limit is 200.')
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

  it('refuses a skill that is stored with spaces around it, or typed with a no-break space', () => {
    const stored = { required_skills: [' Go '], nice_to_have_skills: [] }
    expect(skillProblem('go', 'required_skills', stored)).toBe('" Go " is already in this list.')
    expect(skillProblem('Go' + String.fromCharCode(160), 'nice_to_have_skills', stored)).toBe('" Go " is already a required skill. Remove it there first.')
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

  it('Continue checks the step that is shown, says what is wrong, and stays on it', () => {
    const next = src.slice(src.indexOf('const goNext ='), src.indexOf('const goBack ='))
    expect(next).toMatch(/const e = validateStep\(step\);\s*setErrors\(e\);\s*if \(Object\.keys\(e\)\.length > 0\) return;/)
  })

  it('Create job checks steps 1 and 2 again, goes to the first one with a problem, and sends nothing', () => {
    const submit = src.slice(src.indexOf('const handleSubmit ='), src.indexOf('const handleJDParsed ='))
    expect(submit).toMatch(/const e1 = validateStep\(1\);\s*const e2 = validateStep\(2\);\s*if \(Object\.keys\(\{ \.\.\.e1, \.\.\.e2 \}\)\.length > 0\) \{\s*setErrors\(\{ \.\.\.e1, \.\.\.e2 \}\);\s*setStep\(Object\.keys\(e1\)\.length > 0 \? 1 : 2\);\s*return;\s*\}/)
    expect(submit.indexOf('return;'), 'the checks come before the request').toBeLessThan(submit.indexOf('createJob.mutateAsync('))
  })

  // jobTitleProblem() counts the title without the spaces around it, so that is what must be sent.
  it('the title is sent without the spaces around it', () => {
    expect(src).toContain('      title: form.title.trim(),\n')
  })

  it('only the title field changes the title, and only the department field the department', () => {
    expect(src).toContain('<Input label="Job title *" value={form.title} onChange={e => update("title", e.target.value)}')
    expect(src).toContain('<Input label="Department" value={form.department} onChange={e => update("department", e.target.value)} placeholder="Engineering"/>')
    expect(src.match(/update\("title"/g)).toHaveLength(1)
  })

  it('Reset and the sliders of step 3 also take the old messages away', () => {
    expect(src).toContain('onClick={() => { setForm(INITIAL_STATE); setErrors({}); setSubmitError(null); }}')
    const sliders = src.slice(src.indexOf('const updateImportance ='), src.indexOf('const subAverage ='))
    expect(sliders.match(/setSubmitError\(null\);/g), 'updateImportance and updateSub').toHaveLength(2)
  })

  it('a field that changes loses its error, and the refusal of the last Create job goes too', () => {
    const update = src.slice(src.indexOf('const updateForm ='), src.indexOf('const updateImportance ='))
    expect(update).toContain('setForm(s => ({ ...s, [key]: value }));')
    expect(update).toMatch(/setErrors\(e => \{ const \{ \[key\]: _gone, \.\.\.rest \} = e; return rest; \}\);/)
    expect(update).toContain('setSubmitError(null);')
  })

  it('a skill is added only when skillProblem() has nothing against it, trimmed, and the draft is emptied only then', () => {
    const add = src.slice(src.indexOf('const addSkill ='), src.indexOf('const removeSkill ='))
    expect(add).toMatch(/const problem = skillProblem\(draft, list, form\);\s*setRefused\(r => \(\{ \.\.\.r, \[list\]: !!problem \}\)\);\s*if \(problem \|\| !draft\.trim\(\)\) return;\s*update\(list, \[\.\.\.form\[list\], draft\.trim\(\)\]\);\s*setDraft\(""\);\s*\};/)
    expect(add.match(/setDraft\(""\)/g), 'the draft is emptied in one place: after the skill is added').toHaveLength(1)
    // The old check knew only the same spelling in the same list.
    expect(src).not.toContain('form[list].includes(t)')
  })

  // The reason was kept as text. It stayed after the user did what it said ("Remove it there
  // first"), and after an uploaded JD changed the lists. Now only "this field's last Add was
  // refused" is kept, and the reason is worked out from the form each time it is drawn.
  it('the reason of a refusal is worked out when the form is drawn, so it goes when it is no longer true', () => {
    expect(src).toContain('const [refused, setRefused] = React.useState<Partial<Record<SkillList, boolean>>>({});')
    expect(src).toContain('const refusal = (list: SkillList, draft: string) => (refused[list] ? skillProblem(draft, list, form) : null);')
    expect(src).toContain('error={refusal("required_skills", skillDraft) ?? errors.required_skills}')
    expect(src).toContain('error={refusal("nice_to_have_skills", niceDraft) ?? undefined}')
    expect(src.match(/skillProblem\(/g), 'skillProblem(): in the Add and in the reason, nowhere else').toHaveLength(2)
  })

  it('a refusal goes when the draft changes', () => {
    expect(src).toMatch(/setDraft=\{d => \{ setRefused\(r => \(\{ \.\.\.r, required_skills: false \}\)\); setSkillDraft\(d\); \}\}/)
    expect(src).toMatch(/setDraft=\{d => \{ setRefused\(r => \(\{ \.\.\.r, nice_to_have_skills: false \}\)\); setNiceDraft\(d\); \}\}/)
  })

  // Inside the field, a reason of two lines pushed the Add button 19 px under its input (measured at 1024 and 768).
  it('the reason shows under the row of the field and its Add button, as an alert, and the button has no offset for it', () => {
    const start = src.indexOf('function SkillEditor(')
    const editor = src.slice(start, src.indexOf('\nfunction ', start + 1))
    expect(editor).toMatch(/placeholder=\{placeholder\}\s+className=\{error \? "tsField-error" : ""\}\s+\/>/)
    expect(editor).toContain('<Button variant="secondary" onClick={onAdd} icon={<Icon.Plus size={14}/>}>Add</Button>')
    expect(editor).toMatch(/<\/Button>\s+<\/div>\s+(\{\/\*[^*]*\*\/\}\s+)?\{error && <div className="tsField-errorMsg" role="alert" style=\{\{ marginTop: 6 \}\}>\{error\}<\/div>\}/)
    expect(editor).not.toContain('marginBottom')
    expect(editor).not.toContain('error={error}')
  })

  it('a JD that names one skill in both lists keeps it as required', () => {
    expect(src).toContain('      required_skills: required,\n')
    expect(src).toContain('nice_to_have_skills: skillsNotIn(nice, required),')
  })

  it('a JD that fills the form takes the old messages away, and its title is not cut', () => {
    const fill = src.slice(src.indexOf('const handleJDParsed ='), src.indexOf('const stepLabels ='))
    expect(fill).toMatch(/if \(!parsed\) return;\s*(\/\/[^\n]*\s*)?setErrors\(\{\}\);\s*setSubmitError\(null\);\s*setForm\(/)
    expect(fill).toContain('      title: String(parsed.title ?? s.title),\n')
  })

  // An error that is not from the API (a dropped connection) has the browser's own text,
  // "Failed to fetch": the form keeps its own words for it, as before SYN-126.
  it('a refusal from the API shows the message of the field that was refused; another failure keeps the words of the form', () => {
    expect(src).toContain('setSubmitError(err instanceof ApiError ? apiErrorMessage(err, "Failed to create job") : "Failed to create job");')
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

  it('only the title field takes the error of the title away', () => {
    expect(src.match(/setTitleError\(null\)/g)).toHaveLength(1)
    expect(src).toContain('<Input label="Department" value={form.department} onChange={e => set("department", e.target.value)} placeholder="Engineering" />')
  })

  // The check counts the title without the spaces around it. The form sent it with them, so
  // 200 characters and a space passed the form and the API refused them.
  it('the title is sent without the spaces around it, as the check counts it', () => {
    expect(src).toContain('const data = jobUpdatePayload({ ...form, title: form.title.trim() });')
    expect(src).toContain('updateJob.mutate({ id: jobId, data }, {')
  })

  it('a skill is added to its own list only when skillProblem() has nothing against it, trimmed', () => {
    const add = src.slice(src.indexOf('const addSkill ='), src.indexOf('const removeSkill ='))
    expect(add).toMatch(/const problem = skillProblem\(val, type, form\);\s*setRefused\(problem \? type : null\);\s*if \(problem \|\| !val\.trim\(\)\) return;\s*set\(type, \[\.\.\.form\[type\], val\.trim\(\)\]\);/)
  })

  it('the reason of a refusal is worked out when the form is drawn, shows at its own field, and goes when either draft changes', () => {
    expect(src).toContain('const [refused, setRefused] = React.useState<SkillList | null>(null);')
    expect(src).toContain('const refusal = (type: SkillList, val: string) => (refused === type ? skillProblem(val, type, form) : null);')
    expect(src).toContain('{refusal("required_skills", skillInput) && <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 6 }}>{refusal("required_skills", skillInput)}</div>}')
    expect(src).toContain('{refusal("nice_to_have_skills", niceInput) && <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 6 }}>{refusal("nice_to_have_skills", niceInput)}</div>}')
    expect(src).toContain('onChange={e => { setRefused(null); setSkillInput(e.target.value); }}')
    expect(src).toContain('onChange={e => { setRefused(null); setNiceInput(e.target.value); }}')
  })

  it('a refusal from the API shows the message of the field that was refused; another failure keeps the words of the form', () => {
    expect(src).toContain('toast({ message: err instanceof ApiError ? apiErrorMessage(err, "Failed to update job.") : "Failed to update job.", variant: "error" });')
  })
})
