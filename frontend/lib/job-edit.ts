/**
 * The body of `PATCH /api/jobs/:id` from the job edit form. Every field is
 * sent, so a value can be cleared (SYN-079): an empty education requirement is
 * `null` ("none stated"), an empty minimum is 0 ("no minimum"). The form once
 * left empty fields out, and the saved value stayed for ever.
 */
export function jobUpdatePayload<T extends { education_requirement?: unknown; min_years_experience?: unknown }>(form: T) {
  const years = form.min_years_experience
  return {
    ...form,
    education_requirement: form.education_requirement || null,
    min_years_experience: years === '' || years === null || years === undefined ? 0 : Number(years),
  }
}
