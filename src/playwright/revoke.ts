// A recipe's revoke through Playwright: find the one row that is OUR key, press its delete control, confirm, and prove the row
// is gone. The rules of the extension's revoke are kept:
//   * the row is pinned by what the page shows of our key (a masked display that fits the key, or the key's own name from the
//     recipe's revoke.rowText) and only a strong match acts; two candidate rows, or none, is "needs a human"
//   * every page is on the recipe's own https domains
//   * the click happens once, never retried; the revoke needs the caller's approval (revoke_approval)
//   * the key value is only used to compare with what the page shows; it is never printed
import { matchRows, squash } from "../core/rows.ts";
import { renderRowText } from "../core/recipe/lint_v1.ts";
import { urlOn } from "../core/pyurl.ts";
import { needsLogin, type PwLocator, type PwPage } from "./run.ts";
import type { PwPlan } from "./plan.ts";

export interface RevokeSpec {
  rowText?: string | null;
  rowButton?: string | null;
  rowButtonSelector?: string | null;
  menuItem?: string | string[] | null;
  confirmButton?: string | string[] | null; // several wordings: the first one the dialog shows
  confirmType?: string | null; // "{label}" or a word typed into the confirm dialog's one text field
  nativeConfirm?: string | null;
}

export interface RevokeTarget {
  site: string;
  domains: string[];
  keysPage: string;
  loginPatterns?: string[];
  revoke: RevokeSpec;
}

export type RevokeStatus = "revoked" | "needs-human" | "needs-login" | "refused" | "error";
export interface RevokeResult {
  status: RevokeStatus;
  reason?: string;
  matchedBy?: string;
  rows?: number;
}

export interface RevokeOpts {
  label: string;
  /** compared with the page's masked display, never printed */
  key: string;
  prefix?: string;
  /** the caller's yes (revoke_approval). Without it nothing is clicked. */
  approve?: (site: string, how: string) => Promise<boolean>;
  timeoutMs?: number;
}

const MASK_RE =
  /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;

interface NativeDialog {
  type(): string;
  message(): string;
  accept(): Promise<void>;
  dismiss(): Promise<void>;
}
type DialogPage = {
  on(ev: "dialog", fn: (d: NativeDialog) => void): unknown;
  off(ev: "dialog", fn: (d: NativeDialog) => void): unknown;
};

interface PageRow {
  n: number;
  text: string;
  display: string | null;
}

/** Tags each candidate key row in the page with data-ks-row and returns their text and masked display. */
async function collectRows(page: PwPage, rowButton?: string | null): Promise<PageRow[]> {
  // a keys page often reloads itself once as it settles (Daytona): look again, nothing has been pressed
  for (let t = 0;; t++) {
    try {
      return await readRows(page, rowButton);
    } catch (e) {
      if (t >= 3 || !/context was destroyed|navigat/i.test(String((e as Error).message))) throw e;
      await page.waitForTimeout(1500);
    }
  }
}

async function readRows(page: PwPage, rowButton?: string | null): Promise<PageRow[]> {
  const raw = await page.evaluate((button: string) => {
    document.querySelectorAll("[data-ks-row]").forEach((e) => e.removeAttribute("data-ks-row"));
    const vis = (el: Element) => (el as HTMLElement).offsetParent !== null;
    const cands = Array.from(document.body.querySelectorAll("tbody > tr, [role=row], li")).filter((el) =>
      vis(el) && !el.querySelector("th, [role=columnheader]") && ((el as HTMLElement).innerText || "").trim()
    );
    // a list built from plain divs has no row element: the row is the nearest box around each of the recipe's row buttons
    // that holds several cells
    if (button && !document.querySelector("tbody > tr, [role=row]")) {
      for (const b of Array.from(document.querySelectorAll("button, [role=button]"))) {
        const name = `${b.getAttribute("aria-label") ?? ""} ${(b as HTMLElement).innerText ?? ""}`.toLowerCase();
        if (!vis(b) || !name.includes(button)) continue;
        let el = b.parentElement;
        const cells = (e: Element) =>
          Array.from(e.children).filter((c) => ((c as HTMLElement).innerText || "").trim()).length;
        while (el && el !== document.body && cells(el) < 3) el = el.parentElement;
        if (el && el !== document.body && !cands.includes(el)) cands.push(el);
      }
    }
    const inner = cands.filter((el) => !cands.some((o) => o !== el && el.contains(o)));
    return inner.map((el, n) => {
      el.setAttribute("data-ks-row", String(n));
      return (el as HTMLElement).innerText.replace(/\s+/g, " ").trim().slice(0, 300);
    });
  }, (rowButton ?? "").toLowerCase());
  return raw.map((text, n) => ({
    n,
    text,
    display: (text.match(MASK_RE) ?? [])[0]?.replace(/\s*(?:key\s+)?ending\s+in\s*/i, "") ?? null,
  }));
}

const sel = (n: number) => `[data-ks-row="${n}"]`;
const byLabel = (name: string) => `button[aria-label*=${JSON.stringify(name)} i]`;

export async function runRevoke(page: PwPage, t: RevokeTarget, o: RevokeOpts): Promise<RevokeResult> {
  const rv = t.revoke;
  const plan = {
    domains: t.domains,
    startUrl: t.keysPage,
    keysPage: t.keysPage,
    loginPatterns: t.loginPatterns ?? [],
  } as PwPlan;
  const need = (what: string): RevokeResult => ({ status: "needs-human", reason: what });
  // A native confirm is answered OK once, and only when its text contains the recipe's nativeConfirm; anything else is Cancel.
  const expected = squash(rv.nativeConfirm ?? "").toLowerCase();
  let answer: "none" | "accepted" | "other" = "none";
  const onDialog = (d: NativeDialog) => {
    const ok = answer === "none" && d.type() === "confirm" && squash(d.message()).toLowerCase().includes(expected);
    answer = ok ? "accepted" : answer === "accepted" ? answer : "other";
    (ok ? d.accept() : d.dismiss()).catch(() => {});
  };
  const dp = page as unknown as DialogPage;
  let listening = false;
  try {
    if (!urlOn(t.keysPage, t.domains)) {
      return { status: "refused", reason: "the keys page is not on the recipe's own domains" };
    }
    if (rv.nativeConfirm != null && (expected.length < 4 || expected === "okay")) {
      return { status: "refused", reason: "the recipe's nativeConfirm text is too short to identify the prompt" };
    }
    if (!rv.rowButton && !rv.rowButtonSelector) return need("the recipe names no row button");
    await page.goto(t.keysPage, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    if (needsLogin(page.url(), plan)) return { status: "needs-login", reason: "signed out" };
    if (!urlOn(page.url(), t.domains)) {
      return { status: "refused", reason: "the keys page sent us off the recipe's domains" };
    }

    // the key list loads late on some sites: wait for it to hold the same rows twice in a row
    let rows: PageRow[] = [];
    for (let i = 0, last = ""; i < 14; i++) {
      rows = await collectRows(page, rv.rowButton);
      const sig = rows.map((r) => r.text).join("|");
      if (rows.length && sig === last) break;
      last = sig;
      await page.waitForTimeout(700);
    }
    if (!rows.length) return need("the key list did not load");

    const rowText = renderRowText(rv.rowText, o.label, o.key);
    const [hit, how] = matchRows(
      rows.map((r) => ({ display: r.display, text: r.text })),
      o.key,
      o.prefix ?? "",
      o.label,
      rowText,
    );
    if (!hit || (how[1] !== "strong" && how[1] !== "certain")) {
      return {
        status: "needs-human",
        reason: `cannot pin the key to one row (${how[0]}, ${how[1]})`,
        rows: rows.length,
      };
    }
    let row = rows.find((r) => r.text === hit.text && r.display === hit.display)!;
    const how2 = `${how[0]} (${how[1]})`;
    if (!(await (o.approve ?? (() => Promise.resolve(false)))(t.site, how2))) {
      return { status: "refused", reason: "revoke was not approved", matchedBy: how2 };
    }

    // 1. the row's own control. A list that draws itself again (a late reload, a ticking "1m ago") drops the tag the row
    // was found by: while the row shows no control, find and pin it again by the same rule. Nothing is pressed meanwhile.
    for (let t = 0; t < 4; t++) {
      const within = page.locator(sel(row.n));
      const probe = rv.rowButtonSelector
        ? within.locator(rv.rowButtonSelector)
        : within.getByRole("button", { name: rv.rowButton!, exact: false }).or(
          within.getByRole("link", { name: rv.rowButton!, exact: false }),
        ).or(within.locator(byLabel(rv.rowButton!)));
      if (await probe.count().catch(() => 0)) break;
      await page.waitForTimeout(1500);
      rows = await collectRows(page, rv.rowButton);
      const [again, why] = matchRows(
        rows.map((r) => ({ display: r.display, text: r.text })),
        o.key,
        o.prefix ?? "",
        o.label,
        rowText,
      );
      if (again && (why[1] === "strong" || why[1] === "certain")) {
        row = rows.find((r) => r.text === again.text && r.display === again.display)!;
      }
    }
    const inRow = page.locator(sel(row.n));
    let btn: PwLocator;
    if (rv.rowButtonSelector) {
      btn = inRow.locator(rv.rowButtonSelector);
      if ((await btn.count()) !== 1) {
        return need(`the row button selector matched ${await btn.count()} elements, not one`);
      }
      if (rv.rowButton) {
        const name = `${await btn.innerText().catch(() => "")} ${await btn.getAttribute("aria-label").catch(() => "")}`;
        if (!squash(name).toLowerCase().includes(squash(rv.rowButton).toLowerCase())) {
          return need("the element the selector found does not carry the recipe's row button label");
        }
      }
    } else {
      // by role first; a control the page has hidden from the accessibility tree is still found by its own aria-label
      const b = inRow.getByRole("button", { name: rv.rowButton!, exact: false }).or(
        inRow.getByRole("link", { name: rv.rowButton!, exact: false }),
      ).or(inRow.locator(byLabel(rv.rowButton!)));
      if ((await b.count()) !== 1) return need(`${await b.count()} controls named ${rv.rowButton} in the row, not one`);
      btn = b;
    }
    if (rv.nativeConfirm) {
      dp.on("dialog", onDialog);
      listening = true;
    }
    // dialogs already open belong to the page (a settings view can itself be one): the confirm is looked for only in
    // a dialog that opens after the click
    // something over the list (Daytona opens a dialog by itself): a trial click presses nothing; if it cannot land,
    // Escape once, and the real click follows
    const tb = btn as unknown as { click(o: { trial: boolean; timeout: number }): Promise<void> };
    const clear = await tb.click({ trial: true, timeout: 4000 }).then(() => true, () => false);
    if (!clear) {
      const kb = (page as unknown as { keyboard?: { press?(k: string): Promise<void> } }).keyboard;
      await kb?.press?.("Escape").catch(() => {});
      await page.waitForTimeout(800);
    }
    await markDialogs(page);
    await btn.click({ timeout: 5000 });
    await page.waitForTimeout(400);

    // 2. a menu item, if the control opens a menu
    if (rv.menuItem) {
      // several wordings are alternatives, in order (Axiom: "Delete token", then "Delete"), never one joined name
      const visible: PwLocator[] = [];
      for (const name of [rv.menuItem].flat()) {
        const mi = page.getByRole("menuitem", { name, exact: false }).or(
          page.getByRole("button", { name, exact: false }),
        ).or(page.getByText(name, { exact: true }));
        for (let i = 0, n = await mi.count(); i < Math.min(n, 6); i++) {
          if (await mi.nth(i).isVisible().catch(() => false)) visible.push(mi.nth(i));
        }
        if (visible.length) break;
      }
      if (!visible.length) {
        return {
          status: "error",
          reason: `the menu item ${rv.menuItem} did not appear (the row control was pressed once)`,
        };
      }
      await visible[0].click({ timeout: 5000 });
      await page.waitForTimeout(400);
    }

    // 3. the confirm dialog: type the name if asked, then press its button
    if (rv.confirmType) {
      const typed = rv.confirmType === "{label}" ? o.label : rv.confirmType;
      const field = page.locator(
        NEW_DIALOG.split(",").flatMap((d) => [`${d} input[type=text]`, `${d} input:not([type])`]).join(", "),
      );
      if ((await field.count()) !== 1) {
        return {
          status: "error",
          reason:
            "the confirm dialog has no single text field to type the name into (the row control was pressed once)",
        };
      }
      await field.fill(typed, { timeout: 5000 });
    }
    if (rv.confirmButton) {
      const scope = page.locator(NEW_DIALOG);
      const vis: PwLocator[] = [];
      for (const name of [rv.confirmButton].flat()) {
        const cb = scope.getByRole("button", { name, exact: false });
        const n = await cb.count();
        for (let i = 0; i < Math.min(n, 4); i++) {
          if (await cb.nth(i).isVisible().catch(() => false)) vis.push(cb.nth(i));
        }
        if (vis.length) break;
      }
      const target = vis.at(-1);
      if (!target || !(await target.isVisible().catch(() => false))) {
        return { status: "error", reason: `no ${rv.confirmButton} button (the row control was pressed once)` };
      }
      await target.click({ timeout: 5000 });
    }

    // 4. proof: the page no longer shows our row
    await page.waitForTimeout(1500);
    if ((answer as string) === "other") {
      return {
        status: "error",
        reason: "a native prompt that is not the recipe's was cancelled; nothing was confirmed",
      };
    }
    // some lists drop the row a few seconds after the confirm (Clerk): look for up to 15 s before calling it still there
    let after = await collectRows(page, rv.rowButton);
    const there = () =>
      matchRows(after.map((r) => ({ display: r.display, text: r.text })), o.key, o.prefix ?? "", o.label, rowText)[0];
    let still = there();
    for (let w = 0; still && w < 9; w++) {
      await page.waitForTimeout(1500);
      after = await collectRows(page, rv.rowButton);
      still = there();
    }
    return still
      ? { status: "error", reason: "the row is still on the page after the confirm", matchedBy: how2 }
      : { status: "revoked", matchedBy: how2, rows: after.length };
  } catch (e) {
    return { status: "error", reason: String((e as Error).message ?? e) };
  } finally {
    if (listening) dp.off("dialog", onDialog);
  }
}

const OLD = "data-ks-dialog-before";
const NEW_DIALOG = [`[role=dialog]:not([${OLD}])`, `[role=alertdialog]:not([${OLD}])`, `dialog[open]:not([${OLD}])`]
  .join(",");

async function markDialogs(page: unknown): Promise<void> {
  const p = page as { evaluate?: (f: (a: string) => void, a: string) => Promise<unknown> };
  await p.evaluate?.((attr: string) => {
    for (const d of document.querySelectorAll("[role=dialog], [role=alertdialog], dialog[open]")) {
      const r = d.getBoundingClientRect();
      if (r.width && r.height) d.setAttribute(attr, "");
    }
  }, OLD);
}
