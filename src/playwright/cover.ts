// The covered-control resolver for the Playwright runner: when a press is blocked by something sitting on the control, find
// what it is, classify it, and clear it only by safe means. One bounded run: at most 3 rounds, each reversible, each logged
// as fixed words (never page text). It also owns the one banner brain: the words that decline or close a banner or modal
// (declineBanners in layers.ts uses the same ones).
//
//   banner  press its Reject / Decline / Necessary-only / Close by accessible name. Never Accept, Allow, Agree, OK.
//           Only an accept button: left alone, scroll the control into view, else report "only-accept" (a person decides).
//   modal   its own close control; never one holding a form field; never Subscribe.
//   menu    Escape, else press its opener again (a menu, listbox, popover, open dropdown portal).
//   widget  a chat launcher's own minimise / close control.
//   other   (sticky bar, toast, anything else) scroll the control to the centre of the view and look again.
//   past    a floating box that is not modal (no dialog, not over the whole view, no form field, no CAPTCHA, not a frame)
//           and still sits on part of the control after the scroll: nothing in it is pressed; the caller presses the
//           control once at a point of it that is in plain view (`at`), the same press a person would make beside the box.
//           A banner that only offers accept is never pressed past: that stays the person's ("only-accept").
// Never pressed, whatever the kind: a control named create, delete, revoke, remove, regenerate, rotate, subscribe, buy,
// upgrade, accept, agree or allow. The press that was blocked is made once by the caller; a mint is never pressed here.
import type { PwLocator } from "./run.ts";
import { CAPTCHA_SEL } from "../core/captcha.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

// declining wording only: never accept / allow / agree / ok / got it
export const DECLINE_RE =
  /^(reject( all)?( cookies)?|decline( all)?( cookies)?|deny( all)?|refuse( all)?|disagree|necessary( cookies)?( only)?|only (necessary|essential)( cookies)?|essential( cookies)?( only)?|(reject|decline)( all)? (non[- ]?essential|optional)( cookies)?|(reject|decline)( all)?,? except (strictly )?(necessary|essential)( cookies)?|no,? thanks|continue without accepting)$/i;
export const CLOSE_RE = /^(close( (dialog|modal|popup|pop-up|banner|window|notification|message))?|dismiss|×|✕|x)$/i;
/** a modal's way out that is not a close word */
const NOT_NOW_RE = /^(no,? thanks|not now|maybe later|skip|no thanks, i'?m good)$/i;
const MINIMISE_RE = /^(minimi[sz]e|close|collapse|hide|dismiss|close chat|minimi[sz]e chat|×|✕|x)$/i;
/** never pressed by the resolver, whatever else a name says */
export const FORBIDDEN_RE = /create|delete|revoke|remove|regenerate|rotate|subscribe|buy|upgrade|accept|agree|allow/i;
const ACCEPT_LIKE_RE = /accept|agree|allow|^ok$|^okay$|got it|i understand|continue|^yes\b/i;

export type CoverKind = "banner" | "modal" | "menu" | "widget" | "frame" | "other";
export type CoverCleared = "banner" | "modal" | "menu" | "widget" | "scrolled" | "passed";
export type CoverRefused =
  | "only-accept"
  | "has-form"
  | "no-control"
  | "frame"
  | "forbidden-name"
  | "still-covered";

export interface CoverResult {
  cleared: CoverCleared | null;
  refused: CoverRefused | null;
  /** fixed words, one per round */
  log: string[];
  /** cleared "passed": where to press the control (offset from its top-left corner), a point no box covers */
  at?: { x: number; y: number };
}

export interface Ctl {
  i: number;
  name: string;
}

/** Which control (index) may be pressed to clear this kind of cover, or why none. Pure words: no page access. */
export function pickControl(
  ctls: Ctl[],
  kind: "banner" | "modal" | "widget",
  o: { noThanks?: boolean; noClose?: boolean } = {},
): { i: number } | { refused: CoverRefused } {
  const ok = ctls.filter((c) => c.name && !FORBIDDEN_RE.test(c.name));
  const declines = (c: Ctl) => DECLINE_RE.test(c.name) && (o.noThanks || !/^no,? thanks$/i.test(c.name));
  const order: ((c: Ctl) => boolean)[] = kind === "banner"
    ? o.noClose ? [declines] : [declines, (c) => CLOSE_RE.test(c.name)]
    : kind === "widget"
    ? [(c) => MINIMISE_RE.test(c.name)]
    : [(c) => CLOSE_RE.test(c.name), (c) => NOT_NOW_RE.test(c.name)];
  for (const t of order) {
    const hit = ok.find(t);
    if (hit) return { i: hit.i };
  }
  if (kind === "banner" && ctls.some((c) => ACCEPT_LIKE_RE.test(c.name))) return { refused: "only-accept" };
  return { refused: ctls.some((c) => FORBIDDEN_RE.test(c.name)) ? "forbidden-name" : "no-control" };
}

/** In the page: the controls inside a box, each with its accessible name (aria-label, text, title, value, image alt, svg
 * title). Self-contained. */
export function controlsIn(box: Element, mark?: number): { name: string; shown: boolean }[] {
  const sel = "button, a, [role=button], input[type=button], input[type=submit], [role=menuitem]";
  const all: Element[] = [];
  const walk = (root: ParentNode) => {
    all.push(...Array.from(root.querySelectorAll(sel)));
    // a consent box drawn in an open shadow root (the host is the box, or sits inside it)
    for (const h of Array.from(root.querySelectorAll("*"))) if (h.shadowRoot) walk(h.shadowRoot);
  };
  walk(box);
  if (box.shadowRoot) walk(box.shadowRoot);
  if (mark !== undefined) {
    document.querySelectorAll("[data-ks-pick]").forEach((n) => n.removeAttribute("data-ks-pick"));
    all[mark]?.setAttribute("data-ks-pick", "1");
  }
  return all.map((b) => {
    const h = b as HTMLElement;
    const name = (h.getAttribute("aria-label") || h.innerText || h.getAttribute("title") ||
      (h as HTMLInputElement).value || h.querySelector("img")?.getAttribute("alt") ||
      h.querySelector("svg title")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const r = h.getBoundingClientRect();
    return { name, shown: r.width > 0 && r.height > 0 && getComputedStyle(h).visibility !== "hidden" };
  });
}

export interface CoverInfo {
  kind: CoverKind;
  /** the covering box holds a text field, textarea or select */
  field: boolean;
  /** found by an id / class / aria word for a banner (an exact marker), not only by its words */
  marked: boolean;
  opener: boolean;
  /** a dialog, an aria-modal box, or a box over (nearly) the whole view: the page under it is not for pressing */
  modal?: boolean;
  /** the box is, holds, or is named as a CAPTCHA (never pressed past: that would be going around it) */
  captcha?: boolean;
  /** the box's words are about cookies, consent, privacy or terms (only a banner whose controls were read and hold no
   * accept-like one is pressed past) */
  consent?: boolean;
}

/** May the control be pressed beside this cover (at a point of it in plain view)? Only a floating box that asks nothing:
 * never a modal or a box over the whole view, never one holding a form field (a card, a consent form), never a CAPTCHA or
 * a frame, and never a banner that only offers accept (consent banners are declined or closed, never accepted, and an
 * accept-only one is the person's). Pure. */
export function mayPressPast(info: CoverInfo, refused: CoverRefused | null): boolean {
  if (info.modal !== false || info.field || info.captcha !== false) return false;
  if (refused === "only-accept" || refused === "has-form" || refused === "frame") return false;
  // a box about consent that was not read as a banner: its controls were never checked for an accept, so it is left
  if (info.consent !== false && info.kind !== "banner") return false;
  return info.kind === "banner" || info.kind === "widget" || info.kind === "other";
}

/** In the page: a point of `e` (offset from its top-left) where `e` itself, not something laid over it, takes the press;
 * null when none of a 5x5 grid is clear. Nearest the centre first. Self-contained. */
export function clearPoint(e: Element): { x: number; y: number } | null {
  const b = e.getBoundingClientRect();
  if (b.width < 2 || b.height < 2) return null;
  const vw = innerWidth || document.documentElement.clientWidth,
    vh = innerHeight || document.documentElement.clientHeight;
  const pts: { x: number; y: number; d: number }[] = [];
  for (const fx of [0.5, 0.3, 0.7, 0.12, 0.88]) {
    for (const fy of [0.5, 0.3, 0.7, 0.15, 0.85]) {
      pts.push({ x: b.width * fx, y: b.height * fy, d: Math.abs(fx - 0.5) + Math.abs(fy - 0.5) });
    }
  }
  pts.sort((p, q) => p.d - q.d);
  for (const p of pts) {
    const cx = b.left + p.x, cy = b.top + p.y;
    if (cx < 0 || cy < 0 || cx >= vw || cy >= vh) continue;
    const t = document.elementFromPoint(cx, cy);
    if (t && (t === e || e.contains(t))) return { x: Math.round(p.x), y: Math.round(p.y) };
  }
  return null;
}

/** In the page: what sits on the centre of `e`, or null when nothing but the control itself (or its own label) does. Marks the
 * covering box `data-ks-cover` (and a menu's opener `data-ks-opener`) so locators can reach them. Self-contained. */
export function inspectCover(e: Element, captchaSel = ""): CoverInfo | null {
  for (const old of Array.from(document.querySelectorAll("[data-ks-cover],[data-ks-opener]"))) {
    old.removeAttribute("data-ks-cover");
    old.removeAttribute("data-ks-opener");
  }
  const b = e.getBoundingClientRect();
  if (!b.width || !b.height) return null;
  const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  if (!t || e.contains(t) || t.contains(e)) return null;
  // its own label (or the label of the control inside it) is not a cover
  const lab = t.closest("label") as HTMLLabelElement | null;
  if (lab && (lab.control === e || (e as HTMLInputElement).labels?.[0] === lab || lab.contains(e))) return null;
  const isBox = (x: Element) => {
    const cs = getComputedStyle(x);
    return ["fixed", "sticky", "absolute"].includes(cs.position) ||
      x.matches(
        '[role=dialog],[role=alertdialog],[aria-modal="true"],dialog[open],[popover],[role=menu],[role=listbox]',
      );
  };
  let box: Element = t;
  for (let x: Element | null = t; x && x !== document.body && x !== document.documentElement; x = x.parentElement) {
    if (x.contains(e)) break;
    if (isBox(x)) box = x;
  }
  if (box.contains(e)) return null;
  box.setAttribute("data-ks-cover", "1");
  const attrs = (x: Element) =>
    `${x.id || ""} ${typeof x.className === "string" ? x.className : ""} ${x.getAttribute("role") || ""} ${
      x.getAttribute("aria-label") || ""
    }`;
  const a = attrs(box) + " " + attrs(t);
  const text = ((box as HTMLElement).innerText || "").slice(0, 900);
  const pos = getComputedStyle(box).position;
  const field = !!box.querySelector(
    "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select",
  );
  const isModal = box.matches('[role=dialog],[role=alertdialog],[aria-modal="true"],dialog[open]') ||
    !!t.closest('[role=dialog],[role=alertdialog],[aria-modal="true"],dialog[open]');
  // modal in effect: a dialog, or a box laid over (nearly) the whole view
  const br = box.getBoundingClientRect();
  const vw = innerWidth || document.documentElement.clientWidth,
    vh = innerHeight || document.documentElement.clientHeight;
  const whole = br.width * br.height >= 0.85 * vw * vh;
  const modal = isModal || whole || !!box.closest('[aria-modal="true"]');
  let captcha = /captcha|turnstile|challenge/i.test(a);
  try {
    if (captchaSel) captcha ||= box.matches(captchaSel) || !!box.querySelector(captchaSel) || !!t.closest(captchaSel);
  } catch (_) {
    captcha = true; // can't tell: never pressed past
  }
  const info = (kind: CoverKind, marked = false, opener = false): CoverInfo => ({
    kind,
    field,
    marked,
    opener,
    modal,
    captcha,
    consent: /\b(cookies?|consent|privacy|terms|tracking|gdpr|personal data|agree)\b/i.test(text),
  });
  if (/cookie|consent|gdpr|privacy|cmp|onetrust|cookiebot|didomi|osano|usercentrics/i.test(a)) {
    return info("banner", true);
  }
  if (
    text.length < 800 && /\bcookies?\b|we use cookies|your privacy choices/i.test(text) &&
    (isModal || pos === "fixed" || pos === "sticky") && !field
  ) return info("banner");
  if (t.tagName === "IFRAME" || box.tagName === "IFRAME" || box.querySelector("iframe")) {
    return /chat|intercom|drift|crisp|hubspot|zendesk|tawk|launcher|messenger|widget/i.test(
        a + " " + (t.getAttribute("src") || ""),
      )
      ? info("widget")
      : info("frame");
  }
  if (/intercom|drift|crisp|hubspot|zendesk|tawk|launcher|chat-?widget|livechat/i.test(a)) return info("widget");
  const openers = Array.from(document.querySelectorAll('[aria-expanded="true"]')).filter((o) => !box.contains(o));
  const op = openers.find((o) => box.id && o.getAttribute("aria-controls") === box.id) ||
    openers.find((o) => o.getAttribute("aria-haspopup") && o !== e) ||
    openers.find((o) => o !== e && !o.contains(e));
  if (
    box.matches("[role=menu],[role=listbox],[popover]") || t.closest("[role=menu],[role=listbox],[popover]") ||
    /dropdown|popover|popper|menu|listbox|select-content|combobox/i.test(a)
  ) {
    if (op && op !== e) op.setAttribute("data-ks-opener", "1");
    return info("menu", false, !!(op && op !== e));
  }
  if (isModal) return info("modal");
  return info("other");
}

const WORD: Record<CoverKind, string> = {
  banner: "banner",
  modal: "modal",
  menu: "menu",
  widget: "chat widget",
  frame: "frame",
  other: "other box",
};

/** Press the one safe control inside a box (see pickControl): null when pressed, else why not. */
export async function pressIn(
  box: PwLocator,
  kind: "banner" | "modal" | "widget",
  noThanks: boolean,
  noClose = false,
): Promise<CoverRefused | null> {
  const names = (await (box as Any).evaluate(controlsIn).catch(() => [])) as { name: string; shown: boolean }[];
  const ctls = names.map((c, i) => ({ i, name: c.shown ? c.name : "" }));
  const pick = pickControl(ctls, kind, { noThanks, noClose });
  if ("refused" in pick) return pick.refused;
  await (box as Any).evaluate(controlsIn, pick.i).catch(() => {});
  const one = box.locator('[data-ks-pick="1"]');
  const ok = (await one.count().catch(() => 0)) === 1 &&
    await one.click({ timeout: 2000 }).then(() => true, () => false);
  await (box as Any).evaluate(() =>
    document.querySelectorAll("[data-ks-pick]").forEach((n) => n.removeAttribute("data-ks-pick"))
  )
    .catch(() => {});
  return ok ? null : "no-control";
}

/** Clear what covers `el`, if anything: at most 3 rounds, each logged as words. Never presses `el` and never a mint. */
export async function resolveCover(page: Any, el: PwLocator, o: { max?: number } = {}): Promise<CoverResult> {
  const out: CoverResult = { cleared: null, refused: null, log: [] };
  const inspect = () => (el as Any).evaluate(inspectCover, CAPTCHA_SEL).catch(() => null) as Promise<CoverInfo | null>;
  const done = (c: CoverCleared) => (out.cleared ??= c);
  const visible = (l: PwLocator) => l.isVisible().catch(() => false);
  const scroll = async () => {
    await (el as Any).evaluate((e: Element) => e.scrollIntoView({ block: "center", inline: "center" })).catch(() => {});
    await page.waitForTimeout?.(150).catch?.(() => {});
    return !(await inspect());
  };
  const BOX = '[data-ks-cover="1"]';
  const press = (box: PwLocator, kind: "banner" | "modal" | "widget", noThanks: boolean) =>
    pressIn(box, kind, noThanks);
  for (let round = 1; round <= (o.max ?? 3); round++) {
    const info = await inspect();
    if (!info) break;
    out.log.push(`round ${round}: ${WORD[info.kind]}`);
    const box = page.locator(BOX) as PwLocator;
    let refused: CoverRefused | null = null;
    let cleared: CoverCleared | null = null;
    if (info.kind === "banner") {
      refused = await press(box, "banner", info.marked);
      if (!refused) cleared = "banner";
    } else if (info.kind === "modal") {
      if (info.field) refused = "has-form";
      else {
        refused = await press(box, "modal", true);
        if (!refused) cleared = "modal";
      }
    } else if (info.kind === "widget") {
      refused = await press(box, "widget", false);
      if (!refused) cleared = "widget";
    } else if (info.kind === "menu") {
      await page.keyboard?.press("Escape").catch?.(() => {});
      await page.waitForTimeout?.(150).catch?.(() => {});
      if (!(await inspect())) cleared = "menu";
      else {
        // inspect marks again; press the opener (never one whose name is a forbidden word)
        const opener = page.locator('[data-ks-opener="1"]') as PwLocator;
        const nm = (await (opener as Any).evaluate(
          (x: Element) => ((x.getAttribute("aria-label") || (x as HTMLElement).innerText || "") as string).trim(),
        ).catch(() => "")) as string;
        if ((await opener.count().catch(() => 0)) !== 1 || !(await visible(opener))) refused = "no-control";
        else if (FORBIDDEN_RE.test(nm)) refused = "forbidden-name";
        else if (await opener.click({ timeout: 2000 }).then(() => true, () => false)) cleared = "menu";
        else refused = "no-control";
      }
    } else if (info.kind === "frame") refused = "frame";
    // a sticky bar, a toast or anything unnamed, and a banner or widget with no safe control: bring the control to the centre
    if (!cleared && (info.kind === "other" || refused === "only-accept" || refused === "no-control")) {
      if (await scroll()) {
        done("scrolled");
        out.log.push("scrolled into view");
        refused = null;
        break;
      }
    }
    // a floating box that is not modal and asks nothing, still on part of the control: press the control beside it
    if (!cleared && (info.kind === "other" || refused === "no-control" || refused === "forbidden-name")) {
      const now = await inspect(); // what covers it after the scroll (marks it again)
      const at = now && mayPressPast(now, refused) && mayPressPast(info, refused)
        ? await (el as Any).evaluate(clearPoint).catch(() => null) as { x: number; y: number } | null
        : null;
      if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) {
        done("passed");
        out.at = { x: at.x, y: at.y };
        out.log.push(`pressed beside the ${WORD[info.kind]}`);
        return finish(out);
      }
    }
    if (cleared) {
      done(cleared);
      out.log.push(`cleared ${WORD[info.kind]}`);
      await page.waitForTimeout?.(250).catch?.(() => {});
      continue;
    }
    out.refused = refused ?? "still-covered";
    out.log.push(`left ${WORD[info.kind]}: ${out.refused}`);
    break;
  }
  if (!out.refused && (await inspect())) out.refused = "still-covered";
  return finish(out);

  async function finish(r: CoverResult): Promise<CoverResult> {
    for (const old of ["data-ks-cover", "data-ks-opener"]) {
      await page.evaluate?.(
        (a: string) => document.querySelectorAll(`[${a}]`).forEach((n) => n.removeAttribute(a)),
        old,
      )
        .catch?.(() => {});
    }
    return r;
  }
}
