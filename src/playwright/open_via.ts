// Press the recipe's `revoke.openVia` links in order after keysPage loads (one link, or up to 3: engine 16). Navigation
// only: the words are refused by openViaProblem (delete-like, replacing or bulk wording) before anything is pressed, and
// every press is followed by a domain check. A link that does not draw is passed over (the page may already be past it),
// as the one-link form always did. Each link is pressed at most once.

import { openViaProblem, openViaSteps } from "../core/recipe/open_via.ts";

/** The little of a Playwright page this needs (tests pass a fake). */
export interface OpenViaPage {
  url(): string;
  getByText(text: string, o: { exact: boolean }): {
    first(): { isVisible(): Promise<boolean>; click(o?: { timeout?: number }): Promise<unknown> };
  };
  /** navmodel-engine (dev only, marker NAV_OPENVIA): the role fallback below; absent in the product's fakes = no fallback */
  getByRole?(role: string, o: { name: string }): OpenViaRoleLoc;
}
interface OpenViaRoleLoc {
  count(): Promise<number>;
  first(): {
    isVisible(): Promise<boolean>;
    click(o?: { timeout?: number }): Promise<unknown>;
    evaluate?<T>(fn: (el: Element) => T): Promise<T>;
  };
}

/** navmodel-engine (dev only, marker NAV_OPENVIA; Typebot: its "Settings & Members" button holds an icon whose <svg><title> adds a word, so
 * the exact text match never draws). The ONE button, link or tab whose name holds the words AND whose own text without its icons'
 * text is exactly the words; two or more candidates, or none: null (no guess). */
export async function openViaByRole(
  page: OpenViaPage,
  text: string,
): Promise<ReturnType<OpenViaRoleLoc["first"]> | null> {
  if (!page.getByRole) return null;
  const hits: Array<ReturnType<OpenViaRoleLoc["first"]>> = [];
  for (const role of ["button", "link", "tab"]) {
    const loc = page.getByRole(role, { name: text });
    const n = await loc.count().catch(() => 0);
    if (n > 1) return null;
    if (n === 1) hits.push(loc.first());
  }
  if (hits.length !== 1 || !await hits[0].isVisible().catch(() => false)) return null;
  if (!hits[0].evaluate) return null;
  const own = await hits[0].evaluate((el) => {
    const c = el.cloneNode(true) as Element;
    c.querySelectorAll("svg, img, [aria-hidden=true]").forEach((x) => x.remove());
    return (c.textContent ?? "").replace(/\s+/g, " ").trim();
  }).catch(() => "");
  return own === text.replace(/\s+/g, " ").trim() ? hits[0] : null;
}

export interface OpenViaOpts {
  wait: (ms: number) => Promise<void>;
  /** the page's address is on the recipe's domains */
  onDomain: (url: string) => boolean;
  /** seconds to wait for the first link to draw (a single-page app draws it late), and for each later one */
  firstWait: number;
  laterWait?: number;
  /** after the first link drew (or did not): e.g. close a promo, as the one-link form did */
  beforeFirst?: () => Promise<void>;
  /** ms to let a page settle after a press */
  settle: number;
  /** navmodel-engine (dev only): try openViaByRole when the exact text match does not draw */
  roleFallback?: boolean;
}

export type OpenViaResult =
  | { ok: true; pressed: number }
  | { ok: false; why: "refused" | "off-domain"; pressed: number };

export async function pressOpenVia(page: OpenViaPage, v: unknown, o: OpenViaOpts): Promise<OpenViaResult> {
  const steps = openViaSteps(v);
  if (steps === null || openViaProblem(v) !== null) return { ok: false, why: "refused", pressed: 0 };
  let pressed = 0;
  for (let i = 0; i < steps.length; i++) {
    const link = page.getByText(steps[i], { exact: true }).first();
    const secs = i === 0 ? o.firstWait : (o.laterWait ?? 10);
    for (let t = 0; t < secs && !await link.isVisible().catch(() => false); t++) await o.wait(1000);
    if (i === 0 && o.beforeFirst) await o.beforeFirst();
    let target: { click(o?: { timeout?: number }): Promise<unknown> } = link;
    if (!await link.isVisible().catch(() => false)) {
      const alt = o.roleFallback ? await openViaByRole(page, steps[i]) : null;
      if (!alt) continue;
      target = alt;
    }
    await target.click({ timeout: 8000 }).catch(() => {});
    pressed++;
    await o.wait(o.settle);
    if (!o.onDomain(page.url())) return { ok: false, why: "off-domain", pressed };
  }
  return { ok: true, pressed };
}
