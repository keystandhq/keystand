// deno-lint-ignore-file no-explicit-any
// Non-secret per-key values a recipe's check needs (an Algolia application id, a Supabase project ref), read from the
// page text after the mint by the label words the recipe names (check.vars: {appId: {from: "page", near: "Application ID"}}).
// The text is the visible page, never the key; a value is a short run of letters, digits, dash and underscore.
// Shared (engine 20): the Playwright runner (src/playwright/checkvars.ts re-exports it) and the Keystand extension
// (bundled into extension/replay.js as KR6.readCheckVars / KR6.checkVarsFromRecipe) read the same values the same way.

/** One declared var, as a run carries it (checkVarsFromRecipe). */
export type CheckVarDecl = { from: "page" | "url"; near?: string; match?: string };

const SAFE = /^[A-Za-z0-9_-]{4,64}$/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The token that follows `near` (after spaces, colons or a line break): the first word, if it is a safe value and
 * (`match` anchored, else) has a digit in it. Null otherwise: never a guess. */
export function readNear(text: string, near: string, match?: string): string | null {
  let all: RegExpMatchArray[];
  try {
    // every occurrence of the label, not just the first: a table header ("Public Key | Secret Key") can come before the
    // dialog that shows the value
    all = [
      ...text.matchAll(
        new RegExp(`${esc(near)}[\\s:=\\-]{0,12}([A-Za-z0-9][A-Za-z0-9_-]{3,63})(?![A-Za-z0-9_-])`, "gi"),
      ),
    ];
  } catch {
    return null;
  }
  for (const m of all) {
    const v = m[1] ?? null;
    if (!v || !SAFE.test(v)) continue;
    if (match) {
      try {
        if (new RegExp(`^(?:${match})$`).test(v)) return v;
      } catch {
        return null;
      }
    } else if (/\d/.test(v)) return v;
  }
  return null;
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
  vars: Record<string, CheckVarDecl>,
  url = "",
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [n, d] of Object.entries(vars)) {
    const v = d.from === "url" ? readFromUrl(url, d.match ?? "") : readNear(text, d.near ?? "", d.match);
    if (v) out[n] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** A recipe's `check.vars` as a run reads them: a page var needs its label words, a url var its regex; anything else is
 * dropped (lint names it). Null when none is left. */
export function checkVarsFromRecipe(v: unknown): Record<string, CheckVarDecl> | null {
  if (!v || typeof v !== "object") return null;
  const out: Record<string, CheckVarDecl> = {};
  for (const [n, d] of Object.entries(v as Record<string, any>)) {
    const match = typeof d?.match === "string" && d.match ? d.match : undefined;
    if (d?.from === "page" && typeof d.near === "string" && d.near) {
      out[n] = { from: "page", near: d.near, ...(match ? { match } : {}) };
    } else if (d?.from === "url" && match) out[n] = { from: "url", match };
  }
  return Object.keys(out).length ? out : null;
}
