// `keystand revoke` through Playwright (docs/browser-backend.md). The helper builds the same job arguments as for the
// extension (revokeJobArgs: row identity, expectDisplay, the key's name, the recipe's revoke, the domains) and takes the
// same answer back ({revoked, display, rowText}), so every gate and cleanup around it is shared.
//
// Which row is ours is decided by the simple finder (src/core/rowfind.ts, docs/revoke-simple.md): the ledger's id, our
// name anywhere in the row, the mask, the only new row, the only row; the first tool that points at one row wins. The
// page work after that is runRevoke's (revoke.ts): the press inside that row, menu, confirm (dialog, inline, Deepgram's
// overlay, typed, native, a confirm page, an expiry) and the proof on a fresh load. There is one implementation of it.
import { revokeAuto } from "./revoke_auto.ts";
import { ListTracer } from "./listtrace.ts";
import { urlOn } from "../core/pyurl.ts";
import { decide, type Known, type Pick, type RowEvidence, stillOurs, words } from "../core/rowfind.ts";
import {
  COLUMNS_RE,
  type Found,
  isEmptyMessage,
  type PageRow,
  type RevokeSpec,
  type RowPin,
  runRevoke,
} from "./revoke.ts";
import type { PwPage } from "./run.ts";
import type { RevokeMail } from "./revoke_email.ts";
import { type RevokeWhy, whyOfReason } from "../core/revoke_why.ts";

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
  /** the recipe's keysPage, when `url` is the ledger's own list address: tried once if that list does not load */
  fallbackUrl?: string | null;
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
  openVia?: string | string[] | null;
  listSelector?: string | null;
  goneStatus?: string | null;
  inlineConfirm?: boolean | null;
  overlayConfirm?: string | null;
  expire?: { option: string } | null;
  rowOpen?: RevokeSpec["rowOpen"];
  after?: RevokeSpec["after"];
  /** engine 16: rowOpen opens a panel for our key; the after clicks are looked for inside it (RevokeSpec.panel) */
  panel?: boolean | null;
  /** the recipe's revoke.emailConfirm: the delete is finished by an emailed link or code (revoke_email.ts) */
  emailConfirm?: unknown;
  /** the ledger row's site (an overlay confirm is one site's alone) */
  site?: string;
  /** a person (or --sure, or a setting) said yes to a low-probability row: the one "are you sure" (docs/revoke-simple.md) */
  sure?: boolean;
  /** navmodel-engine (dev only): the one-slot row words, set by the helper only after the stored key answered 2xx (rowfind Known.slot) */
  slot?: string | null;
  /** where the new row was in the list at the mint (the diff-at-creation record), when the ledger kept it */
  position?: { index: number; count: number } | null;
  /** the recipe's delete method. Absent: the recipe's named controls (runRevoke, below). "auto": the engine reads our row
   * and picks the control itself (revoke_auto.ts; decided 2026-12-19). The recipe chooses; nothing here guesses. */
  method?: string | null;
  /** method auto: the site's own delete words, when they are not English */
  words?: string[] | null;
  /** method auto: the recipe's own check that the key is gone (revoke.verify), run after the confirm: route (c) */
  verify?: Array<{ action?: string; path?: string; text?: string }> | null;
}

/** What the finder used for the row that was pressed (metadata only: tool names, a score). */
export interface FoundReport {
  tools: string[];
  by: string;
  score: number;
  clear: boolean;
  /** none | person | flag: who answered the one "are you sure" (none: a clear match needed no question) */
  confirmed: string;
}

export type RevokeOutcome =
  | {
    revoked: boolean;
    display: string | null;
    rowText: string | null;
    by?: string;
    /** the tools, score and confirmation behind the row that was pressed */
    found?: FoundReport;
    /** the list loaded and no row looks like our key (the empty list too): the key is already gone from the site */
    alreadyGone?: boolean;
    /** the row was deleted but the list never loaded again to prove it: `keystand check` settles it */
    unverified?: boolean;
    /** with unverified: the site's emailed confirmation of the delete was not acted on (email-confirm-pending) */
    emailPending?: boolean;
    /** which evidence decided (src/playwright/revoke_proof.ts): request | list | unverified (the helper adds check) */
    proof?: string;
    confirmLost?: boolean;
    /** an expiry was confirmed: revoked is false until the helper has seen the key answer 401 twice */
    expireSet?: boolean;
    /** why it is not (yet) revoked: one code of src/core/revoke_why.ts (logging only) */
    why?: RevokeWhy;
  }
  | {
    error: string;
    errorInfo: {
      kind: string;
      step: number | null;
      action: string;
      candidates?: string[];
      found?: FoundReport;
      /** why it stopped: one code of src/core/revoke_why.ts (logging only) */
      why?: RevokeWhy;
      /** method auto: which method ran, and the names of the controls it saw (words only) */
      method?: string;
      controls?: string[];
    };
  };

const fail = (kind: string, error: string, why?: RevokeWhy): RevokeOutcome => ({
  error,
  errorInfo: { kind, step: null, action: "revoke", ...(why ? { why } : {}) },
});

/** How many revokes each method ran in this process (tests: a recipe without `method` never loads the auto module). */
export const DISPATCHED = { named: 0, auto: 0 };

/** Runs one engine function (extension/engine.js) in the page. A string is an expression to Playwright, so the call is
 * built here; it goes through the debugger, not as eval in the page, so the page's CSP does not apply. */
export async function callEngine<T>(page: RevokePage, engine: string, fn: string, arg: unknown): Promise<T> {
  const expr = `(async (opts) => { ${engine}\n; return await ${fn}(opts); })(${JSON.stringify(arg ?? null)})`;
  // deno-lint-ignore no-explicit-any
  return await (page as any).evaluate(expr);
}

// deno-lint-ignore no-explicit-any
type Row = any;

/** Everything one row holds, each piece on its own: its text, every text node, and the labels, titles, data attributes,
 * values and link targets of the elements in it. Read in the page; nothing leaves the runner but tool names. */
export async function evidence(page: PwPage, rows: PageRow[]): Promise<RowEvidence[]> {
  const p = page as unknown as { evaluate<T, A>(f: (a: A) => T, a: A): Promise<T> };
  const got = await p.evaluate((ns: number[]) =>
    ns.map((n) => {
      const row = document.querySelector(`[data-ks-row="${n}"]`);
      if (!row) return { head: true, pieces: [] as string[] };
      // a column heading drawn as a row (thead, columnheader) is never a key's row
      const head = !!row.closest("thead") || !!row.querySelector("[role=columnheader], th[scope=col]") ||
        row.getAttribute("role") === "columnheader";
      const out = new Set<string>();
      const add = (s: string | null | undefined) => {
        const t = String(s ?? "").replace(/\s+/g, " ").trim();
        if (t && t.length <= 400) out.add(t);
      };
      add((row as HTMLElement).innerText);
      add(row.textContent);
      const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let t = w.nextNode(); t; t = w.nextNode()) add(t.textContent);
      for (const el of [row, ...Array.from(row.querySelectorAll("*"))]) {
        for (const at of Array.from(el.attributes)) {
          if (/^(aria-label|title|alt|value|href|id|name|data-.*)$/i.test(at.name)) {
            if (!/^data-(?:ks-|radix|state|slot|orientation)/.test(at.name)) add(at.value);
          }
        }
        // a tooltip kept in the element it describes
        if ((el as HTMLElement).dataset?.tooltip) add((el as HTMLElement).dataset.tooltip);
      }
      return { head, pieces: Array.from(out) };
    }), rows.map((r) => r.n)).catch(() => rows.map(() => ({ head: false, pieces: [] as string[] })));
  // only real data rows: not a heading row, not one that says nothing but column names
  return rows.map((r, i) => ({
    index: r.n,
    pieces: [r.text, ...(got[i]?.pieces ?? [])],
    display: r.display,
    head: !!got[i]?.head || COLUMNS_RE.test(r.text.trim()) || isEmptyMessage(r.text),
  }))
    .filter((r) => !r.head);
}

/** What the pin saw, for the answer: the decision on the last strict look. */
interface Seen {
  display: string | null;
  verdict: "pick" | "ask" | "tie" | "none" | null;
  pick: Pick | null;
  clear: boolean;
  candidates: string[];
  rows: number;
}

function ledgerPin(engine: string, a: RevokeArgs, seen: Seen, tracer?: ListTracer): RowPin {
  const known: Known = {
    siteKeyId: a.siteKeyId ?? null,
    name: a.name || a.rowText || null,
    display: a.display ?? a.expectDisplay ?? null,
    position: a.position ?? null,
    slot: typeof a.slot === "string" && a.slot ? a.slot : null,
  };
  const noRow = (present: boolean): Found => ({ row: null, how: ["finder", present ? "ambiguous" : "none"], present });
  return {
    rowText: null,
    simple: true,
    loggedOut: (page) =>
      callEngine<boolean>(page as unknown as RevokeEngine, engine, "looksLikeLogin", null).catch(() => false),
    verdict: () => (seen.verdict === "none" ? "none" : null),
    ...(tracer ? { listVerdict: () => tracer.verdict(), listSettled: () => tracer.settled() } : {}),
    async find(page: PwPage, rows: PageRow[], strict: boolean): Promise<Found> {
      const ev = await evidence(page, rows);
      const d = decide(ev, known);
      if (!strict) {
        // is our row still there? only an id, our name whole or cut, or our mask says so; a longer name beside it does not
        const present = stillOurs(ev, known);
        const row = d.action === "pick" && present && d.pick.tools.some((t) =>
            t !== "name" && t !== "new-row" && t !== "only-row"
          )
          ? rows.find((r) => r.n === d.pick.index)
          : undefined;
        return row ? { row, how: ["finder", "strong"], present } : noRow(present);
      }
      seen.rows = rows.length;
      if (d.action === "none") {
        seen.verdict = "none";
        return noRow(false);
      }
      if (d.action === "tie") {
        seen.verdict = "tie";
        seen.candidates = d.candidates.map((c) => words(rows.find((r) => r.n === c.index)?.text ?? ""));
        return noRow(true);
      }
      seen.pick = d.pick;
      seen.clear = d.clear;
      const row = rows.find((r) => r.n === d.pick.index);
      if (!row) {
        seen.verdict = "none";
        return noRow(false);
      }
      seen.display = row.display;
      if (!d.clear && !a.sure) {
        seen.verdict = "ask";
        return noRow(true);
      }
      seen.verdict = "pick";
      return { row, how: [d.pick.by, "strong"], present: true };
    },
  };
}

type RevokeEngine = RevokePage;

export async function revokeRow(
  page: RevokePage,
  engine: string,
  a: RevokeArgs,
  /** the sign-in mail readers the person's settings allow, for a recipe with revoke.emailConfirm */
  o: { mail?: RevokeMail | null } = {},
): Promise<RevokeOutcome> {
  if (!Array.isArray(a.domains) || !a.domains.length || !urlOn(a.url, a.domains)) {
    return fail("off-domain", "The keys page isn't on the recipe's domains");
  }
  if (!a.siteKeyId && !a.display && !a.rowText && !a.name) {
    return fail("revoke-refused", "Refused to revoke: nothing to find the row by");
  }
  // The recipe picks the method, before anything runs. No `method`: the recipe's named controls, below, as always.
  if (a.method != null) {
    if (a.method !== "auto") return fail("revoke-refused", "Refused to revoke: unknown revoke method", "refused");
    DISPATCHED.auto++;
    return await revokeAuto(page, engine, a, o);
  }
  DISPATCHED.named++;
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
    rowOpen: a.rowOpen,
    after: a.after,
    panel: a.panel,
    emailConfirm: a.emailConfirm,
  };
  const seen: Seen = { display: null, verdict: null, pick: null, clear: false, candidates: [], rows: 0 };
  // the keys list's own answers, read in memory while it loads (src/playwright/listtrace.ts); never kept
  const tracer = new ListTracer(page, a.domains, { label: a.name ?? null, siteKeyId: a.siteKeyId ?? null });
  tracer.start();
  const once = (url: string) => {
    tracer.reset();
    return runRevoke(
      page as unknown as PwPage,
      { site: a.site ?? "", domains: a.domains, keysPage: url, revoke },
      {
        label: a.name ?? a.rowText ?? "",
        slot: typeof a.slot === "string" && a.slot ? a.slot : null,
        key: "",
        pin: ledgerPin(engine, a, seen, tracer),
        proofIds: { siteId: a.siteKeyId ?? null, label: a.name ?? a.rowText ?? null },
        // the helper's revokeGate is the consent: a job is only built after it
        approve: () => Promise.resolve(true),
        expireByCaller: true,
        mail: o.mail ?? null,
      },
    );
  };
  let r: Awaited<ReturnType<typeof once>>;
  try {
    r = await once(a.url);
  } catch (e) {
    tracer.stop();
    throw e;
  }
  // the ledger's own list address (a project page) may no longer show the keys: the recipe's keysPage is tried once, before
  // anything was pressed. A first look that found nothing (empty or unloaded) is followed by that second look.
  const fb = a.fallbackUrl;
  if (
    fb && fb !== a.url && urlOn(fb, a.domains) &&
    ((r.status === "needs-human" && /did not load|masked/.test(String(r.reason))) || r.status === "already-gone")
  ) {
    const first = r;
    Object.assign(seen, { display: null, verdict: null, pick: null, clear: false, candidates: [], rows: 0 });
    r = await once(fb);
    if (first.status === "already-gone" && r.status === "needs-human") r = first;
  }
  tracer.stop();
  const found: FoundReport | undefined = seen.pick
    ? {
      tools: seen.pick.tools,
      by: seen.pick.by,
      score: seen.pick.score,
      clear: seen.clear,
      confirmed: seen.clear ? "none" : a.sure ? "flag" : "none",
    }
    : undefined;
  const out = {
    display: seen.display,
    rowText: null,
    by: r.matchedBy === "list-response" ? "list-response" : seen.pick?.by ?? "finder",
    ...(found ? { found } : {}),
  };
  // pressed, and the site's emailed confirmation was not acted on: not proven, and the helper keeps the stores
  if (r.status === "unverified" && r.emailPending) {
    return {
      revoked: false,
      unverified: true,
      emailPending: true,
      proof: "unverified",
      why: "email-confirm-pending",
      ...out,
    };
  }
  const proof = r.proof ? { proof: r.proof } : {};
  // why it stopped, as one fixed code (src/core/revoke_why.ts): logging only, nothing below reads it
  const why = whyOfReason(r.status, r.reason, seen.verdict);
  if (r.status === "revoked") return { revoked: true, ...proof, ...out };
  if (r.status === "wrong-key") return fail("wrong-key", `Not confirmed: ${r.reason}`, why);
  if (r.status === "already-gone") return { revoked: false, alreadyGone: true, ...out };
  if (r.status === "unverified") return { revoked: false, unverified: true, ...proof, ...out, why };
  if (r.status === "expire-set") return { revoked: false, expireSet: true, ...out };
  if (r.status === "needs-login") return fail("needs-login", "Got sent to a login page mid-flow", why);
  if (r.status === "refused") return fail("revoke-refused", `Refused to revoke: ${r.reason}`, why);
  if (r.status === "needs-human" && seen.verdict && seen.verdict !== "pick") {
    // nothing was pressed. A low-probability match asks once; a tie lists the candidates; no row at all means the list
    // did not load (a loaded one is "already gone", above)
    const kind = seen.verdict === "ask" ? "confirm-match" : seen.verdict === "tie" ? "match-tie" : "match-none";
    return {
      error: seen.verdict === "ask"
        ? "Not deleted: the best row is a low-probability match; are you sure"
        : seen.verdict === "tie"
        ? "Not deleted: several rows match equally well"
        : `Not deleted: ${r.reason ?? "no row looks like our key"}`,
      errorInfo: {
        kind,
        step: null,
        action: "revoke",
        ...(seen.verdict === "tie" ? { candidates: seen.candidates } : {}),
        ...(found ? { found } : {}),
        why,
      },
    };
  }
  // runRevoke's reasons are fixed words; anything else is a browser error, cut short
  return fail("step-failed", String(r.reason ?? "the revoke did not finish").replace(/\s+/g, " ").slice(0, 200), why);
}
