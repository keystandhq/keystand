// A control named by words, for recipe format 3's `icon:<name>` entries in delete.path (an icon-only button has no text).
// Uses the engine's one nameOf (name_of.ts): visible text, aria-label, <img alt>, svg <title>, inner aria-label/title, href
// words, data-testid, class words last; the first tier that says something is the control's name.
//
// markNamed(page, scopes, word, tag): within the elements `scopes` (a CSS selector list) it tags each visible, clickable
// control whose nameOf has `word` as a whole word (case and punctuation ignored) with data-ks-name-hit="<tag>" and returns
// how many. The caller presses it only when exactly one control carries the tag (never "the first"). Nothing is clicked.
import { nameOf } from "./name_of.ts";
import type { PwPage } from "./run.ts";

export const NAME_HIT = "data-ks-name-hit";

export async function markNamed(page: PwPage, scopes: string, word: string, tag: string): Promise<number> {
  const body = `(() => {
    const nameOf = ${nameOf.toString()};
    const o = ${JSON.stringify({ scopes, word, tag })};
    document.querySelectorAll('[${NAME_HIT}="' + o.tag + '"]').forEach((e) => e.removeAttribute("${NAME_HIT}"));
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const w = norm(o.word);
    if (!w) return 0;
    const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const CLICK = "button, a[href], [role=button], [role=link], [role=menuitem], summary, input[type=button], input[type=submit]";
    const cands = [];
    for (const s of document.querySelectorAll(o.scopes)) {
      for (const e of s.querySelectorAll(CLICK)) if (!cands.includes(e) && shown(e) && !e.disabled) cands.push(e);
    }
    let hits = cands.filter((e) => (" " + norm(nameOf(e)) + " ").includes(" " + w + " "));
    // a wrapper holding another hit is not a second control: the innermost one is the click target
    hits = hits.filter((e) => !hits.some((x) => x !== e && e.contains(x)));
    hits.forEach((e) => e.setAttribute("${NAME_HIT}", o.tag));
    return hits.length;
  })()`;
  try {
    return Number(await (page as unknown as { evaluate(expr: string): Promise<number> }).evaluate(body)) || 0;
  } catch {
    return 0;
  }
}
