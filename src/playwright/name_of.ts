// nameOf(): one function that names any control (button, link, icon-only element), the way a person reads it. Tiers, first
// one that says something wins: visible text, aria-label, <img alt>, <svg><title>, an inner aria-label or title, the href's
// host and path words, data-testid, and last the class words. It is a LAST-RESORT tier: a finder uses it only where the
// control it knows today has no name or matches nothing (Clerk's icon-only Google button, an icon-only row button).
// A match found by the old rules never changes. Words only: no query, no hash, no ids.
//
// `nameOf` is self-contained on purpose: Playwright serialises it into the page (see `tagNamed`). It reads only
// getAttribute, querySelector, innerText/textContent, so tests can use a plain fake element.
import type { PwPage } from "./run.ts";

// deno-lint-ignore no-explicit-any
export function nameOf(el: any, opt?: { noHref?: boolean }): string {
  const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
  const attr = (e: any, a: string) => {
    try {
      return clean(e && e.getAttribute ? e.getAttribute(a) : "");
    } catch {
      return "";
    }
  };
  const inner = (sel: string) => {
    try {
      return el.querySelector ? el.querySelector(sel) : null;
    } catch {
      return null;
    }
  };
  const words = (s: string) => clean(s.replace(/[^\p{L}\p{N}]+/gu, " ").replace(/([a-z])([A-Z])/g, "$1 $2"));
  let t = clean(el.innerText ?? el.textContent);
  if (t) return t;
  t = attr(el, "aria-label");
  if (t) return t;
  const img = inner("img[alt]");
  t = attr(img, "alt");
  if (t) return t;
  const svgTitle = inner("svg title");
  t = clean(svgTitle ? svgTitle.textContent : "");
  if (t) return t;
  t = attr(inner("[aria-label]"), "aria-label") || attr(inner("[title]"), "title") || attr(el, "title");
  if (t) return t;
  const href = opt && opt.noHref ? "" : attr(el, "href");
  if (href) {
    const m = href.match(/^(?:[a-z][a-z0-9+.-]*:)?(?:\/\/)?([^/?#]*)([^?#]*)/i);
    if (m) {
      const host = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(m[1]) ? m[1].replace(/^www\./i, "") : "";
      t = words(`${host} ${m[2]}`.replace(/\.(com|org|net|io|dev|app)\b/gi, " "));
      if (t) return t;
    }
  }
  t = attr(el, "data-testid") || attr(el, "data-test-id") || attr(el, "data-test");
  if (t) return words(t);
  t = attr(el, "class");
  return t ? words(t).slice(0, 80) : "";
}

/** Runs in the page: tags the ONE visible control under `scope` whose nameOf matches `re` (and passes `guard`), with
 * data-ks-named-ctl, and says how many matched. Nothing is clicked. Zero or several = no pick. */
export async function tagNamed(
  page: PwPage,
  o: { scope: string | null; re: RegExp; iconOnly?: boolean; ctl?: RegExp },
): Promise<number> {
  const body = (nameOfSrc: string) =>
    `(() => {
      const nameOf = ${nameOfSrc};
      const o = ${
      JSON.stringify({
        scope: o.scope,
        re: o.re.source,
        flags: o.re.flags,
        iconOnly: !!o.iconOnly,
        ctl: o.ctl?.source ?? null,
      })
    };
      document.querySelectorAll("[data-ks-named-ctl]").forEach((e) => e.removeAttribute("data-ks-named-ctl"));
      const root = o.scope ? document.querySelector(o.scope) : document.body;
      if (!root) return 0;
      const re = new RegExp(o.re, o.flags), ctl = o.ctl ? new RegExp(o.ctl, "i") : null;
      const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
      const hits = [...root.querySelectorAll("button, [role=button], a, [role=menuitem], [aria-haspopup]")].filter((e) => {
        if (!vis(e) || e.disabled) return false;
        const own = (e.innerText || "").replace(/\\s+/g, " ").trim();
        const n = nameOf(e);
        if (!re.test(n)) return false;
        if (o.iconOnly && own && !(ctl && ctl.test(own))) return false;
        return true;
      });
      // a control that holds another matching control is not the one: take the innermost
      const inner = hits.filter((e) => !hits.some((x) => x !== e && e.contains(x)));
      if (inner.length === 1) inner[0].setAttribute("data-ks-named-ctl", "1");
      return inner.length;
    })()`;
  try {
    const p = page as unknown as { evaluate(expr: string): Promise<number> };
    return Number(await p.evaluate(body(nameOf.toString()))) || 0;
  } catch {
    return 0;
  }
}
