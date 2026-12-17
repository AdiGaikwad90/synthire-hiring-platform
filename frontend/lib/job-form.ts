/**
 * The checks of the two job forms (SYN-126). Create job took a title of 308
 * characters through three steps; the API refused it at the last one with
 * "Validation failed". Each check runs where its field is, and says what is
 * wrong in words.
 */

/** `createJobSchema.title` in `backend/src/types/api.ts`; `tests/job-form.test.ts` compares the two. */
export const JOB_TITLE_MAX = 200

/** Why the title cannot be saved; null when it can. The forms send it without the spaces around it. */
export function jobTitleProblem(title: string): string | null {
  const length = title.trim().length
  if (length === 0) return 'Job title is required'
  return length > JOB_TITLE_MAX ? `The job title has ${length} characters. The limit is ${JOB_TITLE_MAX}.` : null
}

/** What stops a step of Create job: field → message. Empty when the form can leave the step. */
export function jobStepErrors(step: number, form: { title: string; required_skills: readonly string[] }): Record<string, string> {
  const errors: Record<string, string> = {}
  const title = step === 1 ? jobTitleProblem(form.title) : null
  if (title) errors.title = title
  if (step === 2 && form.required_skills.length === 0) errors.required_skills = 'Add at least one required skill'
  return errors
}

export type SkillList = 'required_skills' | 'nice_to_have_skills'

const LIST_NAME: Record<SkillList, string> = { required_skills: 'required', nice_to_have_skills: 'nice-to-have' }
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * Why `draft` cannot be added to `list`: the skill is there, or in the other
 * list, in any case. null when it can be added, and for an empty draft, which
 * adds nothing. The same skill twice is shown twice on every screen (SYN-031),
 * and a skill cannot be required and nice-to-have at once.
 */
export function skillProblem(draft: string, list: SkillList, skills: Record<SkillList, readonly string[]>): string | null {
  if (!draft.trim()) return null
  const here = skills[list].find((s) => same(s, draft))
  if (here) return `"${here}" is already in this list.`
  const other: SkillList = list === 'required_skills' ? 'nice_to_have_skills' : 'required_skills'
  const there = skills[other].find((s) => same(s, draft))
  return there ? `"${there}" is already a ${LIST_NAME[other]} skill. Remove it there first.` : null
}

/** `list` without the skills that `other` has, in any case: an uploaded JD can name one skill in both lists. */
export function skillsNotIn(list: readonly string[], other: readonly string[]): string[] {
  return list.filter((s) => !other.some((o) => same(o, s)))
}
