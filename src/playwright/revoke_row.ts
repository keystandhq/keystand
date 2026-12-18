// `keystand revoke` through Playwright (docs/browser-backend.md). The helper builds the same job arguments as for the
// extension (revokeJobArgs: row identity, expectDisplay, the key's name, the recipe's revoke, the domains) and takes the
// same answer back ({revoked, display, rowText}), so every gate and cleanup around it is shared.
//
// Which row is ours is decided by the ledger's identity, with the extension's own rules (engine.js listKeyRows, asked
// with click.dry: every check before the click, and no click) or, for a row found by its text, by that text in exactly
// one row. The page work after that is runRevoke's (revoke.ts): the press, menu, confirm (dialog, inline, Deepgram's
// overlay, typed, native, a confirm page, an expiry) and the proof on a fresh load. There is one implementation of it.
import { urlOn } from "../core/pyurl.ts";
import { nameWhole, squash } from "../core/rows.ts";
import { type Found, type PageRow, type RevokeSpec, type RowPin, runRevoke } from "./revoke.ts";
import type { PwPage } from "./run.ts";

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
  confirmPageText?: string | null;
  openVia?: string | null;
  listSelector?: string | null;
  goneStatus?: string | null;
  inlineConfirm?: boolean | null;
  overlayConfirm?: string | null;
  expire?: { option: string } | null;
  /** the ledger row's site (an overlay confirm is one site's alone) */
  site?: string;
  /** the similarity rule's facts about the key (src/core/similarity.ts, helper revokeJobArgs); `confirmFp`: a person at a
   * terminal said yes to the row with this fingerprint, and to no other */
  similar?: {
    expectDisplay?: string | null;
    expectRowText?: string | null;
    labelGenerated?: boolean;
    rehearsalFound?: boolean;
    mintedAt?: number | null;
    position?: { index: number; count: number } | null;
    confirmFp?: string | null;
  } | null;
}

/** What the similarity rule decided, as the page reports it (metadata only: a score, signal names, the row's own words). */
export interface SimilarReport {
  action: string;
  top:
    | { score: number; signals: string[]; fp: string; words: string; display: string | null; date: string | null }
    | null;
  second: { score: number; signals: string[] } | null;
}

export type RevokeOutcome =
  | {
    revoked: boolean;
    display: string | null;
    rowText: string | null;
    by?: string;
    /** the similarity rule's score and signals for the row that was pressed */
    similar?: SimilarReport;
    confirmLost?: boolean;
    /** an expiry was confirmed: revoked is false until the helper has seen the key answer 401 twice */
    expireSet?: boolean;
  }
  | { error: string; errorInfo: { kind: string; step: number | null; action: string; similar?: SimilarReport } };

const fail = (kind: string, error: string): RevokeOutcome => ({
  error,
  errorInfo: { kind, step: null, action: "revoke" },
});

/** Runs one engine function (extension/engine.js) in the page. A string is an expression to Playwright, so the call is
 * built here; it goes through the debugger, not as eval in the page, so the page's CSP does not apply. */
export async function callEngine<T>(page: RevokePage, engine: string, fn: string, arg: unknown): Promise<T> {
  const expr = `(async (opts) => { ${engine}\n; return await ${fn}(opts); })(${JSON.stringify(arg ?? null)})`;
  // deno-lint-ignore no-explicit-any
  return await (page as any).evaluate(expr);
}

// deno-lint-ignore no-explicit-any
type Row = any;

type Ident = { siteKeyId: string } | { display: string } | { rowText: string } | { textId: string };

/** Is our name whole as the row DRAWS it? innerText says nothing of that: two flex children that touch read as two
 * words. So every place the name is in the row's text nodes is looked at: a letter, digit, dash or `_` drawn against it
 * on the same line, or an invisible format character next to it, makes it part of a longer name. No place at all, or a
 * row that can't be read, is not whole. */
async function drawnWhole(page: PwPage, n: number, name: string): Promise<boolean> {
  const p = page as unknown as { evaluate(f: (a: [number, string]) => boolean, a: [number, string]): Promise<boolean> };
  return await p.evaluate(([n, name]: [number, string]) => {
    const row = document.querySelector(`[data-ks-row="${n}"]`);
    if (!row) return false;
    let text = "";
    const at: Array<[Node, number]> = [];
    const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const v = t.textContent ?? "";
      for (let i = 0; i < v.length; i++) at.push([t, i]);
      text += v;
    }
    const box = (i: number) => {
      const r = document.createRange();
      r.setStart(at[i][0], at[i][1]);
      r.setEnd(at[i][0], at[i][1] + 1);
      return Array.from(r.getClientRects()).find((x) => x.width > 0 && x.height > 0) ?? null;
    };
    const joins = (i: number, step: -1 | 1, edge: DOMRect): boolean => {
      for (let j = i; j >= 0 && j < text.length; j += step) {
        const c = text[j];
        if (/\p{Cf}/u.test(c)) return true;
        const b = box(j);
        if (!b) continue; // collapsed or hidden: not drawn, look further
        if (/\s/.test(c)) return false;
        if (!(b.top < edge.bottom && edge.top < b.bottom)) return false; // another line
        if ((step > 0 ? b.left - edge.right : edge.left - b.right) >= 3) {
          // drawn apart: a badge is another word, but a tail such as "-2" is the rest of a name
          return step > 0 ? /[\p{Pd}_.]/u.test(c) : /[\p{Pd}_.]/u.test(c);
        }
        return /[\p{L}\p{N}\p{M}\p{Pd}_]/u.test(c);
      }
      return false;
    };
    let seen = false;
    for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
      const first = box(i), last = box(i + name.length - 1);
      if (!first || !last) continue; // a copy of the name that is not drawn
      if (joins(i - 1, -1, first) || joins(i + name.length, 1, last)) return false;
      seen = true;
    }
    return seen;
  }, [n, name] as [number, string]).catch(() => false) === true;
}

/** The ledger's identity as runRevoke's row finder. `seen` keeps what the pinned row showed at the last strict look: the
 * helper compares it with the ledger's display afterwards. */
/** The ledger kept one half of a `<head>****...<tail>` mask, from before that was read as one display (engine.js oldForm). */
function halfOf(shown: string | null, kept: string): boolean {
  const m = /^([A-Za-z0-9_-]*[•*·●]{3,})(?:\.{3}|…)([A-Za-z0-9_-]+)$/.exec(shown ?? "");
  return !!m && (kept === m[1] || kept === "..." + m[2] || kept === "…" + m[2]);
}

function ledgerPin(
  engine: string,
  a: RevokeArgs,
  ident: Ident,
  seen: { display: string | null; why: string | null; similar?: SimilarReport | null; ask?: boolean },
): RowPin {
  const none = (why: string, present: boolean, strict: boolean): Found => {
    if (strict) seen.why = why;
    return { row: null, how: [why, present ? "ambiguous" : "none"], present };
  };
  const ok = (row: PageRow, display: string | null, strict: boolean): Found => {
    if (strict) {
      seen.display = display;
      seen.why = null;
    }
    return { row, how: [Object.keys(ident)[0], "strong"], present: true };
  };
  return {
    // with the similarity rule no substring of a name stands for our row (a lookalike still shows it after ours is gone)
    rowText: !a.similar && "rowText" in ident ? ident.rowText : null,
    similar: !!a.similar,
    loggedOut: (page) =>
      callEngine<boolean>(page as unknown as RevokePage, engine, "looksLikeLogin", null).catch(() => false),
    async find(page: PwPage, rows: PageRow[], strict: boolean): Promise<Found> {
      if (a.similar) {
        // the similarity rule (docs/invariants.md "Revoke"): every row is scored; nothing here vetoes by name. Before a
        // press the page scores them all again; the row must be the one first chosen, or nothing is pressed.
        if (!strict) {
          // before a row is chosen: is there a list to score. After: is the row that was chosen (its fingerprint) still the
          // best match on the page; another row, even a lookalike, is not our row still being there
          const chosen = seen.similar?.top?.fp;
          if (!chosen || !rows.length) return { row: null, how: ["similarity", "none"], present: rows.length > 0 };
          const l = await callEngine<Row>(page as unknown as RevokePage, engine, "listKeyRows", {
            click: {
              ...ident,
              dry: true,
              name: a.name || null,
              similar: { ...a.similar, confirmFp: chosen, goneWord: a.goneStatus ?? null },
            },
          }).catch(() => null);
          if (l?.pinned !== true) return { row: null, how: ["similarity", "none"], present: false };
          // our row is still there (a site that keeps a revoked key's row says so in it: the caller reads that row)
          const at = await (page as unknown as { evaluate<T>(f: () => T): Promise<T> }).evaluate(() => {
            const p = document.querySelector("[data-ks-pinned]");
            if (!p) return [];
            return Array.from(document.querySelectorAll("[data-ks-row]"))
              .filter((e) => e === p || e.contains(p) || p.contains(e))
              .map((e) => Number(e.getAttribute("data-ks-row")));
          }).catch(() => [] as number[]);
          const row = at.length === 1 ? rows.find((x) => x.n === at[0]) : undefined;
          return { row: row ?? null, how: ["similarity", "strong"], present: true };
        }
        const r = await callEngine<Row>(page as unknown as RevokePage, engine, "listKeyRows", {
          click: {
            ...ident,
            dry: true,
            name: a.name || null,
            similar: { ...a.similar, goneWord: a.goneStatus ?? null },
          },
        }).catch(() => null);
        if (!r) return none("the page could not be read", true, strict);
        const rep = (r.similar ?? null) as SimilarReport | null;
        if (r.pinned !== true) {
          if (rep) seen.similar = rep;
          if (r.ask === true && rep?.top) seen.ask = true;
          return none(String(r.reason || "page error"), true, strict);
        }
        if (seen.similar?.top && rep?.top && seen.similar.top.fp !== rep.top.fp) {
          return none("the list changed since the row was chosen", true, strict);
        }
        const at = await (page as unknown as { evaluate<T>(f: () => T): Promise<T> }).evaluate(() => {
          const p = document.querySelector("[data-ks-pinned]");
          if (!p) return [];
          return Array.from(document.querySelectorAll("[data-ks-row]"))
            .filter((e) => e === p || e.contains(p) || p.contains(e))
            .map((e) => Number(e.getAttribute("data-ks-row")));
        }).catch(() => [] as number[]);
        const row = at.length === 1 ? rows.find((x) => x.n === at[0]) : undefined;
        if (!row) return none("the chosen row could not be told apart on the page", true, strict);
        seen.display = r.display ?? null;
        seen.why = null;
        if (rep) seen.similar = seen.similar?.top ? seen.similar : rep;
        return { row, how: ["similarity", "strong"], present: true };
      }
      if ("rowText" in ident) {
        const hits = rows.filter((r) => squash(r.text).includes(squash(ident.rowText)));
        if (hits.length !== 1) return none(`${hits.length} rows match`, hits.length > 0, strict);
        const row = hits[0];
        if (strict) {
          if (a.expectDisplay && row.display !== a.expectDisplay && !halfOf(row.display, a.expectDisplay)) {
            return none("the matched row shows a different masked key", true, strict);
          }
          // Row text is a substring match: once ours is gone, "name" is found in "name-2". Our name must be there whole,
          // as text and as drawn. No exception for a badge glued to it: that looks the same as a longer name.
          if (
            a.name && squash(ident.rowText).includes(squash(a.name)) &&
            (!nameWhole(row.text, a.name) || !await drawnWhole(page, row.n, a.name))
          ) {
            return none("the matched row shows a longer name than our key's", true, strict);
          }
          if (a.name && !nameWhole(row.text, a.name) && rows.some((r) => r !== row && nameWhole(r.text, a.name!))) {
            return none("another row shows our key's name", true, strict);
          }
        }
        return ok(row, row.display, strict);
      }
      const r = await callEngine<Row>(page as unknown as RevokePage, engine, "listKeyRows", {
        click: {
          ...ident,
          dry: true,
          name: a.name || null,
          ...(strict ? { expectDisplay: a.expectDisplay || null, expectRowText: a.expectRowText || null } : {}),
        },
      }).catch(() => null);
      if (!r) return none("the page could not be read", true, strict);
      if (r.pinned !== true) {
        const why = String(r.reason || "page error");
        // a display the page shows in a row the engine did not list is still our key on the page
        const shown = "display" in ident &&
          rows.some((x) => x.display === ident.display || halfOf(x.display, ident.display));
        return none(why, shown || !/^0 rows match$/.test(why), strict);
      }
      // the engine's row and ours are the same key's row when one holds the other; anything but exactly one is refused
      const at = await (page as unknown as { evaluate<T>(f: () => T): Promise<T> }).evaluate(() => {
        const p = document.querySelector("[data-ks-pinned]");
        if (!p) return [];
        return Array.from(document.querySelectorAll("[data-ks-row]"))
          .filter((e) => e === p || e.contains(p) || p.contains(e))
          .map((e) => Number(e.getAttribute("data-ks-row")));
      }).catch(() => [] as number[]);
      const row = at.length === 1 ? rows.find((x) => x.n === at[0]) : undefined;
      if (!row) return none("the pinned row could not be told apart on the page", true, strict);
      // an id shown only as text pins nothing without our name in the row: whole, by the same rule
      if (strict && "textId" in ident && a.name && !await drawnWhole(page, row.n, a.name)) {
        return none("the matched row shows a longer name than our key's", true, strict);
      }
      return ok(row, r.display ?? null, strict);
    },
  };
}

export async function revokeRow(page: RevokePage, engine: string, a: RevokeArgs): Promise<RevokeOutcome> {
  if (!Array.isArray(a.domains) || !a.domains.length || !urlOn(a.url, a.domains)) {
    return fail("off-domain", "The keys page isn't on the recipe's domains");
  }
  const ident: Ident | null = a.siteKeyId
    ? { siteKeyId: a.siteKeyId }
    : a.display
    ? { display: a.display }
    : a.rowText
    ? { rowText: a.rowText }
    : a.textId && a.name
    ? { textId: a.textId }
    : null;
  if (!ident) return fail("revoke-refused", "Refused to revoke: no row identity");
  if (a.mode != null && a.mode !== "page") return fail("revoke-refused", "Refused to revoke: unknown revoke mode");
  const revoke: RevokeSpec = {
    rowButton: a.rowButton,
    rowButtonSelector: a.rowButtonSelector,
    menuItem: a.menuItem,
    confirmButton: a.confirmButton ?? a.confirm ?? null,
    // the helper filled the template in; what arrives is the word to type
    confirmType: a.confirmValue != null ? String(a.confirmValue) : null,
    nativeConfirm: a.nativeConfirm,
    mode: a.mode,
    confirmPageText: a.confirmPageText,
    openVia: a.openVia,
    listSelector: a.listSelector,
    goneStatus: a.goneStatus,
    inlineConfirm: a.inlineConfirm,
    overlayConfirm: a.overlayConfirm,
    expire: a.expire,
  };
  // any other native prompt is cancelled by runRevoke, or by Playwright itself while no handler is set
  const seen = {
    display: null as string | null,
    why: null as string | null,
    similar: null as SimilarReport | null,
    ask: false,
  };
  const r = await runRevoke(
    page as unknown as PwPage,
    { site: a.site ?? "", domains: a.domains, keysPage: a.url, revoke },
    {
      label: a.name ?? "",
      key: "",
      pin: ledgerPin(engine, a, ident, seen),
      // the helper's revokeGate is the consent: a job is only built after it
      approve: () => Promise.resolve(true),
      expireByCaller: true,
    },
  );
  const out = {
    display: seen.display,
    rowText: "rowText" in ident ? ident.rowText : null,
    by: a.similar ? "similarity" : Object.keys(ident)[0],
    ...(a.similar && seen.similar ? { similar: seen.similar } : {}),
  };
  if (r.status === "revoked") return { revoked: true, ...out };
  if (r.status === "expire-set") return { revoked: false, expireSet: true, ...out };
  if (r.status === "needs-login") return fail("needs-login", "Got sent to a login page mid-flow");
  if (r.status === "refused") return fail("revoke-refused", `Refused to revoke: ${r.reason}`);
  if (a.similar && seen.similar && seen.why && r.status === "needs-human") {
    // not sure which row is ours (a person at a terminal is asked), two rows about equally likely, or none like it:
    // nothing was pressed. The report holds a score, signal names and the row's own words: never a key.
    const kind = seen.ask
      ? "confirm-match"
      : seen.similar.action === "tie"
      ? "match-tie"
      : seen.similar.action === "none"
      ? "match-none"
      : "revoke-refused";
    return {
      error: `Not deleted: ${seen.why ?? "the row is not certain"}`,
      errorInfo: { kind, step: null, action: "revoke", similar: seen.similar },
    };
  }
  if (r.status === "needs-human" && seen.why) return fail("revoke-refused", `Refused to revoke: ${seen.why}`);
  // runRevoke's reasons are fixed words; anything else is a browser error, cut short
  return fail("step-failed", String(r.reason ?? "the revoke did not finish").replace(/\s+/g, " ").slice(0, 200));
}
