// A control named by words, for recipe format 3's `icon:<name>` entries in delete.path (an icon-only button has no text).
// The page-side function below is a stand-in for the engine's shared nameOf (engine-step1); swap its body for that
// one when it lands. It must stay self-contained: it is serialised into the page.
//
// markNamed(page, scopes, word, tag): within the elements `scopes` (a CSS selector list) it tags each visible,
// clickable control whose name has `word` as a whole word with data-ks-name-hit="<tag>" and returns how many. A name is,
// in order of trust: visible text, aria-label, title, an inner <img alt>, an svg <title>, an inner aria-label/title,
// data-testid; and only when none of those matches anywhere in scope, the link's path and the class words (last).
// The caller presses it only when exactly one control carries the tag (never "the first").
import type { PwPage } from "./run.ts";

export const NAME_HIT = "data-ks-name-hit";

export async function markNamed(page: PwPage, scopes: string, word: string, tag: string): Promise<number> {
  return await page.evaluate((a: [string, string, string]) => {
    const [scopeSel, w0, tag] = a;
    document.querySelectorAll(`[data-ks-name-hit="${tag}"]`).forEach((e) => e.removeAttribute("data-ks-name-hit"));
    const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const w = norm(w0);
    if (!w) return 0;
    const has = (s: string | null | undefined) => (" " + norm(s) + " ").includes(" " + w + " ");
    const shown = (e: Element) => {
      const h = e as HTMLElement;
      return h.getClientRects().length > 0 && getComputedStyle(h).visibility !== "hidden";
    };
    const strong = (e: Element): boolean => {
      const h = e as HTMLElement;
      const text = (h.innerText ?? "").trim();
      if (text.length <= 60 && has(text)) return true;
      if (has(h.getAttribute("aria-label")) || has(h.getAttribute("title")) || has(h.getAttribute("value"))) {
        return true;
      }
      if (has(h.getAttribute("data-testid"))) return true;
      for (const i of Array.from(h.querySelectorAll("img[alt]"))) if (has(i.getAttribute("alt"))) return true;
      for (const t of Array.from(h.querySelectorAll("svg title"))) if (has(t.textContent)) return true;
      for (const i of Array.from(h.querySelectorAll("[aria-label], [title], [data-testid]"))) {
        if (has(i.getAttribute("aria-label")) || has(i.getAttribute("title")) || has(i.getAttribute("data-testid"))) {
          return true;
        }
      }
      return false;
    };
    const weak = (e: Element): boolean => {
      const h = e as HTMLElement;
      const href = h.getAttribute("href") ?? "";
      if (href && has(href.replace(/^[a-z]+:\/\//i, "").split(/[?#]/)[0])) return true;
      if (has(String(h.getAttribute("class") ?? ""))) return true;
      for (const i of Array.from(h.querySelectorAll("[class]"))) if (has(String(i.getAttribute("class")))) return true;
      return false;
    };
    const CLICK =
      "button, a[href], [role=button], [role=link], [role=menuitem], summary, input[type=button], input[type=submit]";
    const cands: Element[] = [];
    for (const s of Array.from(document.querySelectorAll(scopeSel))) {
      for (const e of Array.from(s.querySelectorAll(CLICK))) if (!cands.includes(e) && shown(e)) cands.push(e);
    }
    let hits = cands.filter(strong);
    if (!hits.length) hits = cands.filter(weak);
    // a wrapper holding another hit is not a second control: the innermost one is the click target
    hits = hits.filter((e) => !hits.some((o) => o !== e && e.contains(o)));
    hits.forEach((e) => e.setAttribute("data-ks-name-hit", tag));
    return hits.length;
  }, [scopes, word, tag] as [string, string, string]);
}
