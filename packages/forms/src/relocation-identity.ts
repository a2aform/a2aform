// Round 20: relocation-specific wording and display mapping belong to the built-in relocation
// allowance forms only, identified by form slug. Definitions created in the admin editor can reuse
// the legacy relocation rule types (allowedEvidence, matchingDocumentNumber, allPartiesSigned), so
// rule types must not decide whether a form is a relocation form.

/** Slugs of the built-in relocation allowance forms (including the other tenant's "relocation"). */
export const RELOCATION_FORM_SLUGS: readonly string[] = ["relocation", "relocation-webonly", "relocation-private"];

/** True only for the built-in relocation allowance forms, by slug. */
export function isRelocationFormSlug(slug: unknown): boolean {
  return typeof slug === "string" && RELOCATION_FORM_SLUGS.includes(slug);
}
