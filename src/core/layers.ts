// What was in the way on a page when a step failed: small counts and yes/no only, never page text or an address.
// `describeLayers` (extension/engine.js) reads it in the page; the Keystand extension and the Playwright runner both
// carry it in a failed run's errorInfo, and the helper turns it into one fixed sentence for the person.

/** Which page a failed step was on, read from what is on screen (describeLayers). Fixed words only; "unknown" is left out. */
export const PAGES = [
  "provider",
  "login",
  "terms",
  "onboarding",
  "missing-field",
  "verify-email",
  "two-factor",
  "paywall",
  "blocked",
  "bot-check",
  "keys",
] as const;
export type PageWord = typeof PAGES[number];

const PAGE_WORDS: Record<PageWord, string> = {
  "provider": "the sign-in was still on Google's, GitHub's or Microsoft's page",
  "login": "the site was showing a sign-in page",
  "terms": "the site was asking to accept its terms or privacy policy",
  "onboarding": "the site was showing a first-time setup screen",
  "missing-field": "the sign-up was asking for a detail it didn't get (such as a last name)",
  "verify-email": "the site was waiting for the email address to be verified",
  "two-factor": "the site was asking for a two-factor code",
  "paywall": "the site was asking for a payment method",
  "blocked": "the site says this account doesn't have access yet (a waitlist, a region or a suspension)",
  "bot-check": "the site was showing a bot check",
  "keys": "the keys page itself was showing",
};

export interface Layers {
  /** which page it was, when the screen says */
  page?: PageWord;
  /** open dialogs other than a consent banner */
  dialogs: number;
  /** one of them blocks the page behind it */
  modal: boolean;
  /** cookie / consent banners */
  banners: number;
  /** full-screen fixed overlays that are not dialogs */
  overlays: number;
  frames: number;
  /** frames from another origin (a payment form, a bot check) */
  offFrames: number;
  /** the page's scrolling is locked (a modal is usually open) */
  scrollLock: boolean;
  /** the control the step wanted was there but another layer sat on top of it */
  coveredBy?: "dialog" | "banner" | "overlay" | "frame" | "element";
  /** the resolver cleared that cover before the press (src/playwright/cover.ts) */
  coverCleared?: "banner" | "modal" | "menu" | "widget" | "scrolled" | "passed";
  /** the resolver left it, and why (fixed words) */
  coverRefused?: "only-accept" | "has-form" | "no-control" | "frame" | "forbidden-name" | "still-covered";
}

const num = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? Math.min(v as number, 99) : 0);
const CLEARED = ["banner", "modal", "menu", "widget", "scrolled", "passed"] as const;
const REFUSED = ["only-accept", "has-form", "no-control", "frame", "forbidden-name", "still-covered"] as const;
const COVER = ["dialog", "banner", "overlay", "frame", "element"] as const;

/** The fixed shape, whatever came in (it crosses the extension / child-process boundary). */
export function cleanLayers(x: unknown): Layers | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const cov = COVER.find((c) => c === o.coveredBy);
  const clr = CLEARED.find((c) => c === o.coverCleared);
  const ref = REFUSED.find((c) => c === o.coverRefused);
  const page = PAGES.find((p) => p === o.page);
  return {
    ...(page ? { page } : {}),
    dialogs: num(o.dialogs),
    modal: o.modal === true,
    banners: num(o.banners),
    overlays: num(o.overlays),
    frames: num(o.frames),
    offFrames: num(o.offFrames),
    scrollLock: o.scrollLock === true,
    ...(cov ? { coveredBy: cov } : {}),
    ...(clr ? { coverCleared: clr } : {}),
    ...(ref ? { coverRefused: ref } : {}),
  };
}

/** One fixed sentence about the layers that could block a click, or null when none did. */
export function layersWords(l: Layers | null | undefined): string | null {
  if (!l) return null;
  const parts: string[] = [];
  if (l.page) parts.push(PAGE_WORDS[l.page]);
  if (l.coveredBy) {
    parts.push(`the control was covered by ${l.coveredBy === "element" ? "another element" : `a ${l.coveredBy}`}`);
  }
  if (l.coverCleared) {
    parts.push(
      l.coverCleared === "scrolled"
        ? "the control was scrolled into view"
        : l.coverCleared === "passed"
        ? "the control was pressed beside a floating box on part of it"
        : `a ${l.coverCleared} on top of it was cleared`,
    );
  }
  if (l.coverRefused) {
    parts.push(
      l.coverRefused === "only-accept"
        ? "the banner on top of it only offers accept, so it was left for a person"
        : `the cover was left alone (${l.coverRefused.replace(/-/g, " ")})`,
    );
  }
  if (l.dialogs) parts.push(l.dialogs > 1 ? `${l.dialogs} dialogs were open` : "a dialog was open");
  if (l.banners) parts.push("a cookie or consent banner was showing");
  if (l.overlays) parts.push("a full-screen overlay was showing");
  return parts.length ? parts.join("; ") : null;
}
