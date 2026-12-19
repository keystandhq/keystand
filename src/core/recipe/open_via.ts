// `revoke.openVia`: the link (or links) pressed after keysPage loads, to reach a key list that no address reaches alone.
// A plain string is one link, as it always was. A list of up to OPEN_VIA_MAX strings is pressed in order (engine 16,
// Playwright runner only; Rollbar and Qdrant draw their key list two clicks from the only address that loads).
// Opening the list is navigation only: no entry may carry delete, revoke, regenerate, rotate, reset or bulk wording.
// Pure: no page, no I/O.

import { DESTRUCTIVE_RE, revokesMany } from "../patterns.ts";

export const OPEN_VIA_MAX = 3;
export const OPEN_VIA_LEN = 60;

/** Words that replace or end a key without being in DESTRUCTIVE_RE ("Roll key", "Expire"). */
const REPLACE_RE = /\broll\b|\bexpir|\brenew/i;

/** The links to press, in order: [] for none, null when the field is not well formed. */
export function openViaSteps(v: unknown): string[] | null {
  if (v === undefined || v === null) return [];
  const ok = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= OPEN_VIA_LEN;
  if (typeof v === "string") return ok(v) ? [v] : null;
  if (Array.isArray(v) && v.length >= 1 && v.length <= OPEN_VIA_MAX && v.every(ok)) return [...v];
  return null;
}

/** One link's wording opens nothing but a page: never a delete-like, replacing or bulk control. */
export function openViaDangerous(w: string): boolean {
  return DESTRUCTIVE_RE.test(w) || revokesMany(w) || REPLACE_RE.test(w);
}

/** Lint's answer for the field: null when it is fine (or absent), else one sentence. */
export function openViaProblem(v: unknown): string | null {
  const steps = openViaSteps(v);
  if (steps === null) {
    return `revoke.openVia: the text of the link that opens the key list (max ${OPEN_VIA_LEN}), or a list of up to ` +
      `${OPEN_VIA_MAX} such links pressed in order, or leave it out`;
  }
  const bad = steps.find(openViaDangerous);
  if (bad !== undefined) return `revoke.openVia: '${bad}' is destructive wording; openVia only opens the key list`;
  return null;
}

/** The list form, any length: only engine 16 reads it (an older runner hands the array to getByText). */
export function openViaIsList(v: unknown): boolean {
  return Array.isArray(v);
}
