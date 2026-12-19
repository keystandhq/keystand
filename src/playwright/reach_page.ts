// The reach loop's hands on a real Playwright page (reach.ts decides; this only looks and makes the one move it is given).
// A control is found again by what the snapshot recorded for it: the aria snapshot's ref, or the DOM walk's tag. A walked
// control is looked at once more before the press and must still say the same words. Every move is on the recipe's own
// domains; goto-keys goes to the recipe's keys page and nowhere else. Nothing is typed.
import { urlOn } from "../core/pyurl.ts";
import { nameOf } from "./name_of.ts";
import type { CoverResult } from "./cover.ts";
import { PressFailed, type ReachIO, type ReachMove, ReachRefused } from "./reach.ts";
import { type Snap, type SnapPage, takeSnapshot, words } from "./snapshot.ts";

interface Loc {
  count(): Promise<number>;
  click(o?: { timeout?: number; position?: { x: number; y: number } }): Promise<void>;
  check(o?: { timeout?: number }): Promise<void>;
  evaluate?<T>(fn: (el: unknown) => T): Promise<T>;
}
/** The parts of a Playwright page the loop's hands use. */
export interface ReachPage extends SnapPage {
  locator(sel: string): Loc;
  getByRef?(ref: string): Loc;
  goto(url: string, o?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  keyboard?: { press(key: string): Promise<void> };
}

export interface PageIOOpts {
  domains: string[];
  keysPage?: string;
  /** how a navigation is made (the runner's layer watcher wraps it); default: the page's own goto */
  navigate?: (go: () => Promise<unknown>) => Promise<unknown>;
  /** called after each move, once the page had a moment (the runner follows a new tab here) */
  settle?: () => Promise<void>;
  /** "dom": never ask for the aria snapshot */
  prefer?: "aria" | "dom";
  budgetMs?: number;
  /** the covered-control resolver (cover.ts, through the runner's layer watcher): asked once when a press could not be
   * made. It never presses the control itself and clears a cover only by its own safe means. */
  cover?: (el: unknown) => Promise<CoverResult | null>;
}

/** `page` is a function: a move may open the site in another tab of the run, and the runner then points at that one. */
export function pageIO(page: () => ReachPage, o: PageIOOpts): ReachIO {
  return {
    look: () => takeSnapshot(page(), { tag: true, prefer: o.prefer, budgetMs: o.budgetMs ?? 2500 }),
    async act(m: ReachMove, snap: Snap) {
      const p = page();
      if (!urlOn(p.url(), o.domains)) throw new PressFailed("off-domain");
      if (m.act === "goto-keys") {
        if (!o.keysPage || !urlOn(o.keysPage, o.domains)) throw new Error("no keys page on the recipe's domains");
        const go = () => p.goto(o.keysPage!, { waitUntil: "domcontentloaded" });
        await (o.navigate ? o.navigate(go) : go());
        return;
      }
      const n = m.node;
      if (!n?.ref) throw new PressFailed("no-handle");
      // a ref or a tag is letters and digits only: nothing from the page is put into a selector
      if (!/^[a-z0-9]{1,12}$/i.test(n.ref)) throw new PressFailed("no-handle");
      const el = snap.source === "aria"
        ? (p.getByRef ? p.getByRef(n.ref) : p.locator(`aria-ref=${n.ref}`))
        : p.locator(`[data-ks-snap="${n.ref}"]`);
      if (await el.count().catch(() => 0) !== 1) throw new PressFailed("gone");
      if (snap.source === "dom" && (n.role === "button" || n.role === "link" || n.role === "menuitem") && el.evaluate) {
        // look again before the press: the same control, saying the same words
        const said = words(await el.evaluate(nameOf as (el: unknown) => string));
        if (said !== n.name) throw new PressFailed("changed");
      }
      const press = (at?: { x: number; y: number }) =>
        m.act === "tick"
          ? el.check({ timeout: 5000 })
          : el.click(at ? { timeout: 5000, position: at } : { timeout: 5000 });
      try {
        await press();
      } catch {
        // the press was not made (Playwright presses nothing on a control it cannot reach). Before giving up, ask the
        // resolver what covers it: a cover it cleared means ONE more try, so the control is still pressed once at most;
        // a banner that only offers accept is a person's.
        const r = o.cover ? await o.cover(el).catch(() => null) : null;
        if (r?.refused === "only-accept") throw new ReachRefused("banner-accept-only");
        if (r?.cleared) {
          try {
            // a floating box still on part of it: pressed beside the box, at a point of the control in plain view
            return await press(r.cleared === "passed" && m.act !== "tick" ? r.at : undefined);
          } catch { /* the fallback below, then the fixed word */ }
        }
        // a dialog's own close control that cannot be pressed (something of the dialog's lies on it, or it never holds
        // still): Escape is the same request to the same dialog. The loop then looks again: no change ends it.
        if (m.act === "close" && p.keyboard) {
          await p.keyboard.press("Escape");
          return;
        }
        throw new PressFailed(r ? `cover-${r.refused ?? "left"}` : "not-pressable");
      }
    },
    async settle() {
      await page().waitForTimeout(700).catch(() => {});
      await o.settle?.();
    },
  };
}
