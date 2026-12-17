// Layers on a page, for the Playwright runner (docs/browser-backend.md "Layers"): the things that sit between a step and its
// control, and the rules for each. The Keystand extension has the same rules in extension/engine.js and background.js; this is
// the Playwright side, so the two browsers behave the same.
//
//   * popups and new tabs   a page opened by a click: on the recipe's own domains it is followed (the extension keeps links in
//                           the same tab); a sign-in provider's is left alone; any other is closed and counted. Never more
//                           than the recipe's domains are acted on.
//   * native dialogs        answered Cancel; OK only for a confirm whose text the recipe names; a beforeunload Leave only while
//                           Keystand itself navigates. Anything else stops the run (kind native-prompt, the prompt's kind only).
//   * open dialogs          a control is looked for inside an open dialog first, then on the page.
//   * consent banners       declined or closed, never accepted.
//   * promo modals          closed with their own close control, only when the step's control is nowhere else, and never one
//                           that holds a form field; nothing else inside them is clicked.
//   * frames                a control is also looked for in the page's frames that are on the recipe's domains.
//   * a covered control     reported as what covered it (a dialog, a banner, an overlay, a frame, another element).
// Nothing here reads page text into a result: the report is counts and fixed words (src/core/layers.ts).
import { cleanLayers, type Layers } from "../core/layers.ts";
import { urlOn } from "../core/pyurl.ts";
import { backgroundTabs } from "../core/backgroundtabs.ts";
import { callEngine, type RevokePage } from "./revoke_row.ts";
import type { PwLocator } from "./run.ts";

/** Something a control can be looked for in: a page, a frame or an open dialog. */
export interface Root {
  locator(sel: string): PwLocator;
  getByRole(role: string, o: { name: string; exact?: boolean }): PwLocator;
  getByText(t: string | RegExp, o?: { exact?: boolean }): PwLocator;
  frameLocator?(sel: string): Root;
}

// deno-lint-ignore no-explicit-any
type Any = any;

export interface LayerPage extends Root {
  url(): string;
  isClosed?(): boolean;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  on(ev: string, fn: (x: Any) => void): unknown;
  close?(o?: Any): Promise<void>;
  bringToFront?(): Promise<void>;
  frames?(): Any[];
}

export const DIALOG_SEL = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
const BANNER_SEL = [
  '[id*="cookie" i]',
  '[role="dialog"][aria-label*="cookie" i]', // Osano: nothing in its id or classes says what it is (Railway)
  '[class*="cookie" i]',
  '[id*="consent" i]',
  '[class*="consent" i]',
  '[id*="gdpr" i]',
  '[class*="gdpr" i]',
  '[aria-label*="cookie" i]',
  '[aria-label*="consent" i]',
  "#onetrust-banner-sdk",
  '[id*="cookiebot" i]',
  '[id*="didomi" i]',
  '[id*="osano" i]',
  "#transcend-shadow-root", // Transcend (Airtable): the banner is in this host's open shadow root
].join(", ");
// declining wording only: never accept / allow / agree / ok / got it
const DECLINE_RE =
  /^(reject( all)?( cookies)?|decline( all)?( cookies)?|deny( all)?|refuse( all)?|disagree|necessary( cookies)?( only)?|only (necessary|essential)( cookies)?|essential( cookies)?( only)?|(reject|decline)( all)? (non[- ]?essential|optional)( cookies)?|(reject|decline)( all)?,? except (strictly )?(necessary|essential)( cookies)?|no,? thanks|continue without accepting)$/i;
const CLOSE_RE = /^(close|dismiss|×|✕|x)$/i;
// a sign-in provider's own window is not ours to close
const PROVIDER_RE = /(^|\.)(accounts\.google\.com|github\.com|login\.microsoftonline\.com|appleid\.apple\.com)$/i;

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return "";
  }
};

export interface WatchOpts {
  /** the recipe's own start and keys pages (an auth.* host of theirs is not a sign-in page) */
  recipe?: { startUrl?: string | null; keysPage?: string | null };
  domains: string[];
  /** a native confirm whose text contains this is accepted (a recipe's nativeConfirm) */
  nativeConfirm?: string | null;
  /** work in background tabs; the `background_tabs` setting when not given */
  background?: boolean;
  /** extension/engine.js, for the report; null = no report */
  engine: string | null;
}

export interface LayerWatch {
  /** the page steps run on now (a followed popup replaces the first) */
  page(): LayerPage;
  /** where to look for a control, in order: open dialogs, the page, the page's frames on the recipe's domains */
  roots(): Promise<Root[]>;
  /** new pages a click opened since the last call: follow, leave or close */
  settle(): Promise<void>;
  /** decline a consent banner if one is showing */
  tidy(): Promise<void>;
  /** the control was not found for a while: close a promo modal or decline a banner; true if something was closed */
  clearOne(): Promise<boolean>;
  /** with background tabs on, before a press that isn't the create click: a link or form that would open a new tab on the recipe's domains opens in
   * this tab instead (a new tab takes the person's active tab, and often the front, even for a background run) */
  sameTab(el: PwLocator): Promise<void>;
  /** what covers this control, if anything */
  coveredBy(el: PwLocator): Promise<NonNullable<Layers["coveredBy"]> | null>;
  report(covered?: Layers["coveredBy"] | null): Promise<Layers | null>;
  /** what the address alone and the whole classifier say this page is: fixed words, for the shadow comparison */
  look(): Promise<{ url: string; page: string } | null>;
  /** the kind of native prompt that stopped the run (alert, confirm, prompt), or null */
  nativeStop(): string | null;
  /** run the create click of a `capturePrompt` recipe: the first prompt() from a page on the recipe's domains during it is
   * answered Cancel and its default text returned (the key a Copy button falls back to showing). Null: no such prompt. */
  withPromptCapture(f: () => Promise<void>): Promise<string | null>;
  /** run a navigation of Keystand's own: a beforeunload "Leave" is accepted only inside it */
  navigate<T>(f: () => Promise<T>): Promise<T>;
  counts(): { followed: number; closed: number; bannersDeclined: number; promosClosed: number };
  /** close the pages this run opened or followed (never the first page: its owner closes that, nor `keep`) */
  close(keep?: unknown): Promise<void>;
}

/** Decline or close the consent banners showing on a page (never accept one); how many went. */
export async function declineBanners(page: LayerPage): Promise<number> {
  const visible = (l: PwLocator) => l.isVisible().catch(() => false);
  // a consent box that is only known by its words: a dialog that talks about cookies (Novita: no cookie id or class). Only
  // its decline button is pressed there, never a close control
  const byWords = (page.locator(DIALOG_SEL) as Any).filter({ hasText: /\bcookies?\b/i }) as PwLocator;
  let worded = 0;
  for (let i = 0, k = Math.min(await byWords.count().catch(() => 0), 4); i < k && !worded; i++) {
    const box = byWords.nth(i);
    if (!(await visible(box))) continue;
    const btns = box.locator("button, [role=button]");
    for (let j = 0, nb = Math.min(await btns.count().catch(() => 0), 8); j < nb && !worded; j++) {
      const b = btns.nth(j);
      if (!(await visible(b))) continue;
      const t = (await b.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
      if (DECLINE_RE.test(t) && !/^no,? thanks$/i.test(t)) {
        await b.click({ timeout: 2000 }).then(() => worded++, () => {});
      }
    }
  }
  if (worded) return worded;
  const boxes = page.locator(BANNER_SEL);
  const total = Math.min(await boxes.count().catch(() => 0), 12);
  let done = 0;
  for (let i = 0; i < total && done < 2; i++) {
    const box = boxes.nth(i);
    if (!(await visible(box))) continue;
    const btns = box.locator("button, a, [role=button], input[type=button], input[type=submit]");
    const nb = Math.min(await btns.count().catch(() => 0), 12);
    let clicked = false;
    for (let j = 0; j < nb && !clicked; j++) {
      const b = btns.nth(j);
      if (!(await visible(b))) continue;
      const t = ((await b.innerText().catch(() => "")) || (await b.getAttribute("aria-label").catch(() => "")) || "")
        .replace(/\s+/g, " ").trim();
      if (DECLINE_RE.test(t)) {
        await b.click({ timeout: 2000 }).then(() => clicked = true, () => {});
      }
    }
    if (!clicked) {
      const x = box.locator('[aria-label~="close" i], [aria-label~="dismiss" i]').first();
      if (await visible(x)) await x.click({ timeout: 2000 }).then(() => clicked = true, () => {});
    }
    if (clicked) done++;
  }
  if (done) return done;
  // a floating box with no cookie id, class or dialog role, known only by its words (llm.kiwi: a fixed div over the keys
  // list's Revoke): a decline button whose own fixed or sticky box is short, talks about cookies and asks for nothing
  const loose = (page.locator("button, [role=button]") as Any).filter({ hasText: DECLINE_RE }) as PwLocator;
  for (let i = 0, k = Math.min(await loose.count().catch(() => 0), 6); i < k; i++) {
    const b = loose.nth(i);
    if (!(await visible(b))) continue;
    const t = (await b.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
    if (!DECLINE_RE.test(t) || /^no,? thanks$/i.test(t)) continue;
    const cookieBox = await (b as Any).evaluate((el: Element) => {
      for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
        const pos = getComputedStyle(e).position;
        if (pos !== "fixed" && pos !== "sticky") continue;
        const words = (e as HTMLElement).innerText;
        return words.length < 800 && /\bcookies?\b/i.test(words) &&
          !e.querySelector("input:not([type=hidden]):not([type=checkbox]), textarea, select");
      }
      return false;
    }).catch(() => false);
    if (cookieBox !== true) continue;
    if (await b.click({ timeout: 2000 }).then(() => true, () => false)) return 1;
  }
  return 0;
}

/** In the page: the address a press on `e` would open in a new tab (a link or a form aimed at _blank, its own target or
 * the page's <base>), else null. Self-contained. */
export function newTabDestination(e: Element): string | null {
  const base = e.ownerDocument.querySelector("base[target]")?.getAttribute("target") ?? "";
  const blank = (t: string | null) => (t ?? base).toLowerCase() === "_blank";
  const a = e.closest("a[href]") as HTMLAnchorElement | null;
  if (a) return blank(a.getAttribute("target")) ? String(a.href) : null;
  const b = e.closest("button, input") as HTMLButtonElement | null;
  const f = b?.form;
  if (!b || !f || !["submit", "image"].includes(b.type)) return null;
  if (!blank(b.getAttribute("formtarget") ?? f.getAttribute("target"))) return null;
  return b.hasAttribute("formaction") ? String(b.formAction) : String(f.action);
}

/** In the page: aim what newTabDestination found at this tab. Self-contained. */
export function keepInTab(e: Element): void {
  const a = e.closest("a[href]");
  if (a) return a.setAttribute("target", "_self");
  e.closest("button, input")?.setAttribute("formtarget", "_self");
}

export function watchLayers(first: LayerPage, o: WatchOpts): LayerWatch {
  let cur = first;
  const background = o.background ?? backgroundTabs();
  const mine: LayerPage[] = [];
  const pending: LayerPage[] = [];
  let stop: string | null = null;
  let navigating = false;
  let capture: { value: string | null } | null = null;
  const n = { followed: 0, closed: 0, bannersDeclined: 0, promosClosed: 0 };

  const onDialog = (d: Any) => {
    const t = String(d.type());
    const msg = String(d.message() ?? "");
    if (t === "beforeunload") {
      (navigating ? d.accept() : d.dismiss()).catch(() => {});
      return;
    }
    if (t === "confirm" && o.nativeConfirm && msg.toLowerCase().includes(o.nativeConfirm.toLowerCase())) {
      d.accept().catch(() => {});
      return;
    }
    if (t === "prompt" && capture && capture.value === null) {
      const at = String(d.page?.()?.url() ?? cur.url());
      if (at.startsWith("https://") && urlOn(at, o.domains)) {
        capture.value = String(d.defaultValue() ?? "");
        d.dismiss().catch(() => {});
        return;
      }
    }
    d.dismiss().catch(() => {});
    stop ??= t === "confirm" || t === "prompt" ? t : "alert";
  };
  const track = (p: LayerPage) => {
    p.on("dialog", onDialog);
    p.on("popup", (q: LayerPage) => pending.push(q));
  };
  track(first);

  const visible = (l: PwLocator) => l.isVisible().catch(() => false);

  async function dismissBanners(): Promise<number> {
    const done = await declineBanners(cur);
    n.bannersDeclined += done;
    return done;
  }

  async function closePromo(): Promise<boolean> {
    const dlgs = cur.locator(DIALOG_SEL);
    const total = Math.min(await dlgs.count().catch(() => 0), 5);
    for (let i = 0; i < total; i++) {
      const d = dlgs.nth(i);
      if (!(await visible(d))) continue;
      // a dialog that asks for something is the site's own step, not a promo
      if (
        (await d.locator("input:not([type=hidden]):not([type=checkbox]), textarea, select").count().catch(() => 0)) > 0
      ) {
        continue;
      }
      let x = d.locator('[aria-label~="close" i], [aria-label~="dismiss" i], button[title~="close" i]').first();
      if (!(await visible(x))) x = (d as Any).getByRole("button", { name: CLOSE_RE }).first();
      if (await visible(x)) {
        const ok = await x.click({ timeout: 2000 }).then(() => true, () => false);
        if (ok) {
          n.promosClosed++;
          return true;
        }
      }
    }
    return false;
  }

  return {
    page: () => cur,
    async roots() {
      const out: Root[] = [];
      const d = cur.locator(DIALOG_SEL);
      const total = Math.min(await d.count().catch(() => 0), 4);
      for (let i = 0; i < total; i++) if (await visible(d.nth(i))) out.push(d.nth(i));
      out.push(cur);
      for (const f of cur.frames?.() ?? []) {
        if (!f.parentFrame?.()) continue; // the main frame is the page
        const u = String(f.url());
        if (u === "" || u === "about:blank" || urlOn(u, o.domains)) out.push(f);
      }
      return out;
    },
    async settle() {
      while (pending.length) {
        const p = pending.shift()!;
        if (p.isClosed?.()) continue;
        for (let i = 0; i < 8 && (p.url() === "" || p.url() === "about:blank"); i++) await cur.waitForTimeout(250);
        const u = p.url();
        if (urlOn(u, o.domains)) {
          track(p);
          mine.push(p);
          cur = p;
          n.followed++;
          if (!background) await p.bringToFront?.().catch?.(() => {});
        } else if (!PROVIDER_RE.test(hostOf(u))) {
          await p.close?.().catch(() => {});
          n.closed++;
        }
      }
    },
    async tidy() {
      await dismissBanners();
    },
    async clearOne() {
      return (await dismissBanners()) > 0 || await closePromo();
    },
    async sameTab(el) {
      if (!background) return;
      const to = await (el as Any).evaluate?.(newTabDestination).catch(() => null);
      // any other address is left as it is: it must not take the run's own tab off the recipe's domains
      if (typeof to !== "string" || !to.startsWith("https://") || !urlOn(to, o.domains)) return;
      await (el as Any).evaluate(keepInTab).catch(() => {});
    },
    async coveredBy(el) {
      const r = await (el as Any).evaluate((e: Element) => {
        const b = e.getBoundingClientRect();
        if (!b.width || !b.height) return null;
        const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        if (!t || e.contains(t) || t.contains(e)) return null;
        if (t.tagName === "IFRAME") return "frame";
        if (t.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]')) return "dialog";
        for (let x: Element | null = t; x && x !== document.body; x = x.parentElement) {
          const a = `${x.id || ""} ${typeof x.className === "string" ? x.className : ""}`;
          if (/cookie|consent|gdpr|onetrust|cookiebot|didomi|osano/i.test(a)) return "banner";
        }
        const pos = getComputedStyle(t).position;
        return pos === "fixed" || pos === "absolute" ? "overlay" : "element";
      }).catch(() => null);
      return r === "frame" || r === "dialog" || r === "banner" || r === "overlay" || r === "element" ? r : null;
    },
    async report(covered) {
      if (!o.engine) return null;
      const raw = await callEngine<unknown>(cur as unknown as RevokePage, o.engine, "classifyPage", o.recipe ?? null)
        .catch(() => null);
      const l = cleanLayers(raw);
      if (l && covered) l.coveredBy = covered;
      return l;
    },
    async look() {
      if (!o.engine) return null;
      const r = await callEngine<Any>(cur as unknown as RevokePage, o.engine, "classifyPage", o.recipe ?? null)
        .catch(() => null);
      const word = (v: unknown) => (typeof v === "string" && /^[a-z-]{1,20}$/.test(v) ? v : null);
      const url = word(r?.url), page = word(r?.page);
      return url && page ? { url, page } : null;
    },
    nativeStop: () => stop,
    async withPromptCapture(f) {
      const c = { value: null as string | null };
      capture = c;
      try {
        await f();
        for (let i = 0; i < 12 && c.value === null; i++) await cur.waitForTimeout(250);
      } finally {
        capture = null;
      }
      return c.value;
    },
    async navigate(f) {
      navigating = true;
      try {
        return await f();
      } finally {
        navigating = false;
      }
    },
    counts: () => ({ ...n }),
    async close(keep) {
      for (const p of mine) if (p !== first && p !== keep) await p.close?.().catch(() => {});
    },
  };
}
