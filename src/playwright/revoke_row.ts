// The extension's row-scoped revoke, run through Playwright (docs/browser-backend.md). The helper builds the same job
// arguments for both (revokeJobArgs: row identity, expectDisplay, the key's name, the recipe's buttons, the domains) and
// takes the same answer back ({revoked, display, rowText}), so every gate and cleanup after it is shared.
//
// The page work is the extension's own: listKeyRows({click}) finds exactly ONE row by the ledger's identity and presses
// its delete control, revokeStep presses the menu item and the confirm button inside what that click opened, and the
// row must then be gone from a fresh load. The rules are those of CLAUDE.md "Revoke": nothing is clicked off the
// recipe's domains; a refusal is final; nothing is ever retried after a click (the confirm is one attempt window, and a
// lost answer is settled by the gone-check, not by pressing again).
import { urlOn } from "../core/pyurl.ts";

/** Just what is used of a page. */
export interface RevokePage {
  url(): string;
  goto(url: string, o?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
  reload(o?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  mouse: { click(x: number, y: number): Promise<void> };
  on(ev: "dialog", fn: (d: PwDialog) => void): unknown;
}
export interface PwDialog {
  type(): string;
  message(): string;
  accept(): Promise<void>;
  dismiss(): Promise<void>;
}

export interface RevokeArgs {
  url: string;
  domains: string[];
  siteKeyId?: string;
  display?: string;
  rowText?: string;
  textId?: string;
  name?: string | null;
  expectDisplay?: string | null;
  expectRowText?: string | null;
  rowButton?: string | null;
  rowButtonSelector?: string | null;
  menuItem?: string | null;
  confirmButton?: string | string[] | null;
  confirm?: string | string[] | null;
  confirmValue?: string | null;
  nativeConfirm?: string | null;
  mode?: string | null;
}

export type RevokeOutcome =
  | { revoked: boolean; display: string | null; rowText: string | null; by?: string; confirmLost?: boolean }
  | { error: string; errorInfo: { kind: string; step: number | null; action: string } };

const fail = (kind: string, error: string): RevokeOutcome => ({
  error,
  errorInfo: { kind, step: null, action: "revoke" },
});
const squash = (x: unknown) => String(x ?? "").replace(/\s+/g, "");

/** Runs one engine function (extension/engine.js) in the page. A string is an expression to Playwright, so the call is
 * built here; it goes through the debugger, not as eval in the page, so the page's CSP does not apply. */
export async function callEngine<T>(page: RevokePage, engine: string, fn: string, arg: unknown): Promise<T> {
  const expr = `(async (opts) => { ${engine}\n; return await ${fn}(opts); })(${JSON.stringify(arg ?? null)})`;
  // deno-lint-ignore no-explicit-any
  return await (page as any).evaluate(expr);
}

// deno-lint-ignore no-explicit-any
type Row = any;

export async function revokeRow(page: RevokePage, engine: string, a: RevokeArgs): Promise<RevokeOutcome> {
  if (!Array.isArray(a.domains) || !a.domains.length || !urlOn(a.url, a.domains)) {
    return fail("off-domain", "The keys page isn't on the recipe's domains");
  }
  if (a.mode === "page") {
    return fail(
      "revoke-refused",
      "Refused to revoke: this site's revoke opens a confirm page, which isn't built for Playwright yet",
    );
  }
  const ident = a.siteKeyId
    ? { siteKeyId: a.siteKeyId }
    : a.display
    ? { display: a.display }
    : a.rowText
    ? { rowText: a.rowText }
    : a.textId && a.name
    ? { textId: a.textId }
    : null;
  if (!ident) return fail("revoke-refused", "Refused to revoke: no row identity");
  const onSite = () => urlOn(page.url(), a.domains);
  const confirmText = a.confirmButton ?? a.confirm ?? null;
  // a native confirm is accepted only when its text names the recipe's nativeConfirm; anything else is cancelled
  page.on("dialog", (d) => {
    const ok = d.type() === "confirm" && !!a.nativeConfirm &&
      d.message().toLowerCase().includes(a.nativeConfirm.toLowerCase());
    (ok ? d.accept() : d.dismiss()).catch(() => {});
  });

  await page.goto(a.url, { waitUntil: "domcontentloaded", timeout: 30000 });
  if (!onSite()) return fail("off-domain", "The revoke's tab left the recipe's domains; nothing was clicked");
  // wait for the list to draw (a slow app's first row can take ~8 s); waiting clicks nothing
  let ready = false;
  for (let i = 0, last = -1; i < 40 && !ready; i++) {
    await page.waitForTimeout(500);
    const rows = await callEngine<Row[] | null>(page, engine, "listKeyRows", { pageOnly: true }).catch(() => null);
    const n = Array.isArray(rows) ? rows.length : -1;
    ready = n > 0 && n === last;
    last = n;
  }
  if (!onSite()) return fail("off-domain", "The revoke's tab left the recipe's domains; nothing was clicked");
  if (await callEngine<boolean>(page, engine, "looksLikeLogin", null).catch(() => false)) {
    return fail("needs-login", "Got sent to a login page mid-flow");
  }
  if (!ready) return fail("step-failed", "Key list didn't load");

  // what the list shows before anything is pressed: the proof afterwards is judged against it
  const rowsBefore = await callEngine<Row[] | null>(page, engine, "listKeyRows", null).catch(() => null);
  const emptyBefore = await callEngine<string[] | null>(page, engine, "emptyListMessages", null).catch(() => null);

  const r = await callEngine<Row>(page, engine, "listKeyRows", {
    click: {
      ...ident,
      text: a.rowButton,
      selector: a.rowButtonSelector,
      autoConfirm: a.nativeConfirm,
      menu: !!a.menuItem,
      pageLink: false,
      expectDisplay: a.expectDisplay || null,
      expectRowText: a.expectRowText || null,
      name: a.name || null,
    },
  });
  if (!r || !r.clicked) return fail("revoke-refused", `Refused to revoke: ${(r && r.reason) || "page error"}`);
  await page.waitForTimeout(800);

  let confirmLost = false;
  const stages: Array<[string, unknown, string]> = [
    ["menu", a.menuItem, "menu item"],
    ["confirm", confirmText, "confirmation"],
  ];
  for (const [kind, text, what] of stages) {
    if (!text) continue;
    let ok = false;
    for (const t0 = Date.now(); Date.now() - t0 < 8000 && !ok;) {
      if (!onSite()) return fail("off-domain", "The revoke's tab left the recipe's domains; nothing more was clicked");
      const last = await callEngine<Row>(page, engine, "revokeStep", {
        kind,
        text,
        name: a.name || null,
        autoConfirm: a.nativeConfirm || null,
        typeValue: kind === "confirm" && a.confirmValue != null ? String(a.confirmValue) : null,
      }).catch((e) => ({ ok: false, why: `threw: ${String((e as Error)?.message ?? e).slice(0, 80)}` }));
      if (last?.needTrusted) {
        // the last escalation, as the extension's trusted click: a real pointer press at the spot the page function found
        await page.mouse.click(last.needTrusted.x, last.needTrusted.y);
        ok = true;
        break;
      }
      if (last?.ok) {
        ok = true;
        break;
      }
      if (last?.refuse) return fail("revoke-refused", `Refused to revoke: ${last.why}`);
      await page.waitForTimeout(500);
    }
    if (!ok) {
      const msg = `Couldn't find the "${[text].flat()[0]}" ${what}`;
      // the confirm press can land while the page tears down: the gone-check below is the only real proof
      if (kind !== "confirm") return fail("step-failed", msg);
      confirmLost = true;
    }
    await page.waitForTimeout(800);
  }

  // proof: the row with that identity is absent from a fresh load of the keys list
  const ours = (x: Row) =>
    ident.siteKeyId
      ? (x.ids ?? []).some((i: string) => i.endsWith("=" + ident.siteKeyId))
      : ident.display
      ? x.display === ident.display
      : ident.textId
      ? (x.textIds ?? []).includes(ident.textId) || squash(x.text).includes(ident.textId)
      : squash(x.text).includes(squash(ident.rowText));
  const gone = async (): Promise<boolean> => {
    if (!onSite() || await callEngine<boolean>(page, engine, "looksLikeLogin", null).catch(() => true)) return false;
    const rows = await callEngine<Row[] | null>(page, engine, "listKeyRows", null).catch(() => null);
    if (!Array.isArray(rows)) return false;
    const still = rows.filter(ours);
    if (still.length) return still.every((x: Row) => /revoked|inactive|disabled|deleted/i.test(x.text));
    // No row of ours. After a lost confirm, or on a list that had other rows, that alone proves nothing (the list may
    // not have drawn): one of the other rows must be back, or, for the only row, a new empty-list message.
    const others = Array.isArray(rowsBefore) ? rowsBefore.filter((x: Row) => !ours(x)) : [];
    if (!confirmLost && Array.isArray(rowsBefore) && !others.length) return true;
    if (others.length) {
      return rows.some((x: Row) =>
        others.some((o: Row) => (o.display ? x.display === o.display : !!o.text && x.text === o.text))
      );
    }
    const empty = await callEngine<string[] | null>(page, engine, "emptyListMessages", null).catch(() => null);
    return Array.isArray(emptyBefore) && Array.isArray(empty) && empty.some((m) => !emptyBefore.includes(m));
  };
  let proved = false;
  for (let i = 0; i < 10 && !proved; i++) {
    proved = await gone();
    if (!proved) await page.waitForTimeout(500);
  }
  if (!proved) {
    // a list cached client-side keeps showing a deleted row: one read-only reload, then look again
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(2500);
    proved = await gone();
  }
  if (!proved && confirmLost) {
    return fail(
      "step-failed",
      "The confirm answered nothing after the press, and the keys list doesn't prove the row is gone",
    );
  }
  return { revoked: proved, by: r.by, display: r.display ?? null, rowText: r.rowText ?? null, confirmLost };
}
