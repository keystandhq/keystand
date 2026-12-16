// What was in the way on a page when a step failed: small counts and yes/no only, never page text or an address.
// `describeLayers` (extension/engine.js) reads it in the page; the Keystand extension and the Playwright runner both
// carry it in a failed run's errorInfo, and the helper turns it into one fixed sentence for the person.

export interface Layers {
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
}

const num = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? Math.min(v as number, 99) : 0);
const COVER = ["dialog", "banner", "overlay", "frame", "element"] as const;

/** The fixed shape, whatever came in (it crosses the extension / child-process boundary). */
export function cleanLayers(x: unknown): Layers | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const cov = COVER.find((c) => c === o.coveredBy);
  return {
    dialogs: num(o.dialogs),
    modal: o.modal === true,
    banners: num(o.banners),
    overlays: num(o.overlays),
    frames: num(o.frames),
    offFrames: num(o.offFrames),
    scrollLock: o.scrollLock === true,
    ...(cov ? { coveredBy: cov } : {}),
  };
}

/** One fixed sentence about the layers that could block a click, or null when none did. */
export function layersWords(l: Layers | null | undefined): string | null {
  if (!l) return null;
  const parts: string[] = [];
  if (l.coveredBy) {
    parts.push(`the control was covered by ${l.coveredBy === "element" ? "another element" : `a ${l.coveredBy}`}`);
  }
  if (l.dialogs) parts.push(l.dialogs > 1 ? `${l.dialogs} dialogs were open` : "a dialog was open");
  if (l.banners) parts.push("a cookie or consent banner was showing");
  if (l.overlays) parts.push("a full-screen overlay was showing");
  return parts.length ? parts.join("; ") : null;
}
