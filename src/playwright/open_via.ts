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
    if (!await link.isVisible().catch(() => false)) continue;
    await link.click({ timeout: 8000 }).catch(() => {});
    pressed++;
    await o.wait(o.settle);
    if (!o.onDomain(page.url())) return { ok: false, why: "off-domain", pressed };
  }
  return { ok: true, pressed };
}
