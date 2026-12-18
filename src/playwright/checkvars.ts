// Non-secret per-key values a recipe's check needs (an Algolia application id, a Supabase project ref), read from the
// page text after the mint by the label words the recipe names (check.vars: {appId: {from: "page", near: "Application ID"}}).
// The text is the visible page, never the key; a value is a short run of letters, digits, dash and underscore.
import type { PwPlan } from "./plan.ts";

const SAFE = /^[A-Za-z0-9_-]{4,64}$/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The token that follows `near` (after spaces, colons or a line break): the first word, if it is a safe value and
 * (`match` anchored, else) has a digit in it. Null otherwise: never a guess. */
export function readNear(text: string, near: string, match?: string): string | null {
  let m: RegExpMatchArray | null;
  try {
    m = text.match(new RegExp(`${esc(near)}[\\s:=\\-]{0,12}([A-Za-z0-9][A-Za-z0-9_-]{3,63})(?![A-Za-z0-9_-])`, "i"));
  } catch {
    return null;
  }
  const v = m?.[1] ?? null;
  if (!v || !SAFE.test(v)) return null;
  if (match) {
    try {
      return new RegExp(`^(?:${match})$`).test(v) ? v : null;
    } catch {
      return null;
    }
  }
  return /\d/.test(v) ? v : null;
}

/** The value in the page's address: the first capture group of `match`, if it is a safe value. */
export function readFromUrl(url: string, match: string): string | null {
  try {
    const v = new RegExp(match).exec(url)?.[1] ?? null;
    return v && SAFE.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Every var the plan declares that the page text or address yields. */
export function readCheckVars(
  text: string,
  vars: NonNullable<PwPlan["checkVars"]>,
  url = "",
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [n, d] of Object.entries(vars)) {
    const v = d.from === "url" ? readFromUrl(url, d.match ?? "") : readNear(text, d.near ?? "", d.match);
    if (v) out[n] = v;
  }
  return Object.keys(out).length ? out : null;
}
