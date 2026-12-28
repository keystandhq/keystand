// `revoke.method: "auto"` (decided 2026-12-19 by the maintainer; docs/revoke-simple.md "Method auto"). A second way to
// delete a key, side by side with the recipe's named controls (revoke.ts runRevoke), chosen by the recipe and never by a
// guess at run time. The recipe names no control. The engine:
//   1. reaches the list and finds OUR row with src/core/rowfind.ts alone (id, name, mask, the only new row, the only row);
//   2. hovers the row and reads every control in it the way a person does (words, aria-label, title, svg title, tooltip,
//      icon), and picks one: the one delete; else the one menu; else the one control with no name at all;
//   3. presses it ONCE, and looks only at what that press opened: the one delete item of a menu, then the one confirm of
//      the dialog (typing our name or the word the dialog quotes, ticking one "I understand" box, answering a native
//      "delete?" prompt OK). If what opened is not a delete: Escape, stop;
//   4. proves it exactly as runRevoke does (revoke_proof.ts: the delete request, else the reloaded list).
// Unchanged from runRevoke: one pinned row, only our row, never a bulk control, every control pressed once and never
// retried, the domain ceiling, no page text in an answer. Two candidates at any step stop with nothing more pressed.
// Every stop carries one code of a closed list (src/core/revoke_why.ts) and the names of the controls seen (words only).
import { ListTracer } from "./listtrace.ts";
import { urlOn } from "../core/pyurl.ts";
import { decide, type Known, randPart, stillOurs, words } from "../core/rowfind.ts";
import {
  classify,
  type Ctl,
  isUnderstandBox,
  pickConfirm,
  pickMenuItem,
  pickRowControl,
  saysDelete,
  typedWord,
} from "../core/revoke_auto_pick.ts";
import { AUTO_SENTENCE, NAMED_METHOD_FIELDS } from "../core/revoke_auto_pick.ts";
import type { RevokeWhy } from "../core/revoke_why.ts";
import { COLUMNS_RE, isEmptyMessage, keyCount, type PageRow, readRows } from "./revoke.ts";
import { declineBanners, type LayerPage } from "./layers.ts";
import { rowStable } from "./rows.ts";
import { navFlag } from "./nav_flags.ts";
import { type ChatClosePage, hideChatNotes } from "./chat_close.ts";

// The facts of a `row-not-pinned` stop (fixed words and counts): kept for reading in a debugger, written nowhere. The product
// writes no file beside itself (the navmodel dev switch that logged these was removed in 1.1.5).
function navDbg(_o: Record<string, unknown>): void {}
import type { PwPage } from "./run.ts";
import { watchRequests } from "./revoke_proof.ts";
import { cleanEmailConfirm } from "../core/recipe/email_confirm.ts";
import { openViaProblem } from "../core/recipe/open_via.ts";
import { pressOpenVia } from "./open_via.ts";
import { finishByEmail, type RevokeMail } from "./revoke_email.ts";
import { emailUi } from "./revoke.ts";
import {
  callEngine,
  evidence,
  type FoundReport,
  type PwDialog,
  type RevokeArgs,
  type RevokeOutcome,
  type RevokePage,
} from "./revoke_row.ts";
import {
  addBoxRows,
  type Layer,
  listControls,
  markBefore,
  openedLayer,
  pageLook,
  tooltipShown,
} from "./row_controls_page.ts";

export { NAMED_METHOD_FIELDS };
const SENTENCE = AUTO_SENTENCE;

type Any = any; // deno-lint-ignore-line no-explicit-any

/** Where an emailed code is typed: an open dialog (this method tags what its press opened in its own way, not as revoke.ts
 * does, so any open dialog counts; finishByEmail still wants exactly one visible text field and one button). */
const OPEN_DIALOGS = "[role=dialog],[role=alertdialog],dialog[open],mat-dialog-container";

export async function revokeAuto(
  page0: RevokePage,
  engine: string,
  a: RevokeArgs,
  /** the sign-in mail readers the person's settings allow, for a recipe with revoke.emailConfirm (revoke_email.ts) */
  o: { mail?: RevokeMail | null } = {},
): Promise<RevokeOutcome> {
  const page = page0 as unknown as PwPage & {
    keyboard: { press?(k: string): Promise<void> };
    on(ev: string, fn: (x: Any) => void): unknown;
    off?(ev: string, fn: (x: Any) => void): unknown;
  };
  const ev1 = <T, A>(fn: (arg: A) => T, arg: A): Promise<T> =>
    (page as unknown as { evaluate<T, A>(f: (a: A) => T, a: A): Promise<T> }).evaluate(fn, arg);
  const wait = (ms: number) => page.waitForTimeout(ms);
  const label = String(a.name || a.rowText || "");
  const opts = { label, words: Array.isArray(a.words) ? a.words.map(String) : null };
  let presses = 0;
  // when our first press was made: an emailed confirmation of the delete (revoke.emailConfirm) must be newer
  let pressedAt = 0;
  let seenNames: string[] = [];
  let foundR: FoundReport | undefined;
  const pressed = () =>
    presses ? ` (${presses} press${presses === 1 ? "" : "es"} made, none repeated)` : "; nothing was pressed";
  const stop = (kind: string, why: RevokeWhy, extra: Record<string, unknown> = {}): RevokeOutcome => ({
    error: `${kind === "revoke-refused" ? "Refused to revoke" : "Not deleted"}: ${
      SENTENCE[why] ?? SENTENCE.other
    }${pressed()}`,
    errorInfo: {
      kind,
      step: null,
      action: "revoke",
      why,
      method: "auto",
      ...(seenNames.length ? { controls: seenNames.slice(0, 12).map((n) => words(n).slice(0, 40)) } : {}),
      ...(foundR ? { found: foundR } : {}),
      ...extra,
    },
  });

  const named = NAMED_METHOD_FIELDS.filter((f) => {
    const v = (a as unknown as Record<string, unknown>)[f];
    return v !== undefined && v !== null && v !== false;
  });
  if (named.length) return stop("revoke-refused", "refused");
  // an emailed confirmation the runner could not act on is refused before anything is pressed
  if (a.emailConfirm != null && !cleanEmailConfirm(a.emailConfirm, a.domains)) return stop("revoke-refused", "refused");
  if (a.openVia != null && openViaProblem(a.openVia) !== null) return stop("revoke-refused", "refused");

  const known: Known = {
    siteKeyId: a.siteKeyId ?? null,
    name: label || null,
    display: a.display ?? a.expectDisplay ?? null,
    position: a.position ?? null,
  };
  // what means "our key" on a page: its name, the random part of the name, the site's id; the mask only when nothing else
  const strong = [label, label ? randPart(label) : null, a.siteKeyId].filter((s): s is string => !!s && s.length >= 4);
  const ours = strong.length ? strong : [known.display ?? ""].filter((s) => s.length >= 5);
  const onDomain = (u: string) => urlOn(u, a.domains);

  const tracer = new ListTracer(page, a.domains, { label: a.name ?? null, siteKeyId: a.siteKeyId ?? null });
  const watch = watchRequests(page, { siteId: a.siteKeyId ?? null, label: label || null }, onDomain);
  // A native prompt is answered OK once, and only when OUR press opened it and it asks about a delete (or says the
  // recipe's nativeConfirm words). Any other prompt is answered Cancel.
  let armed = false;
  let answer: "none" | "accepted" | "other" = "none";
  const extra = String(a.nativeConfirm ?? "").replace(/\s+/g, "").toLowerCase();
  const onDialog = (d: PwDialog) => {
    const msg = d.message();
    const many = /\b(all|every|selected)\b/i.test(msg);
    const asks = saysDelete(msg, opts) || (extra.length >= 4 && msg.replace(/\s+/g, "").toLowerCase().includes(extra));
    const ok = armed && answer === "none" && d.type() === "confirm" && asks && !many;
    if (armed) answer = ok ? "accepted" : answer === "accepted" ? answer : "other";
    (ok ? d.accept() : d.dismiss()).catch(() => {});
  };
  tracer.start();
  page.on("dialog", onDialog);

  const loc = (s: string) => page.locator(s);
  const escape = async () => {
    await page.keyboard?.press?.("Escape").catch(() => {});
    await wait(300);
  };
  /** how our row's box is built (tag|class), once it was found on a list of plain boxes */
  let boxLike: string | null = null;
  const collect = async (needCtl = false): Promise<PageRow[]> => {
    for (let t = 0;; t++) {
      try {
        const rows = await readRows(page);
        const boxes = await ev1(addBoxRows, {
          strings: [...ours, known.display ?? ""],
          start: rows.length,
          needCtl,
          like: boxLike,
          ...(navFlag("BOX_CELLS") ? { cells: true } : {}),
        });
        return [...rows, ...boxes.map((text, k) => ({ n: rows.length + k, text, display: null }))];
      } catch (e) {
        if (t >= 3 || !/context was destroyed|navigat/i.test(String((e as Error).message))) throw e;
        await wait(1500);
      }
    }
  };
  const controlsOf = (n: number) => ev1(listControls, { scope: `[data-ks-row="${n}"]`, attr: "data-ks-ctl" });
  // keepDisabled (KEEP_DISABLED, on since 1.1.5): a greyed control of the layer is listed too, marked disabled. Asked for
  // only by the confirm step below, and only when the enabled controls hold no confirm and the dialog has one field.
  const layerControls = (keepDisabled = false) =>
    ev1(listControls, {
      scope: "[data-ks-lay-root]",
      attr: "data-ks-lay",
      items: true,
      ...(keepDisabled && navFlag("KEEP_DISABLED") ? { keepDisabled: true } : {}),
    });
  const saysEmpty = (text: string) => text.split("\n").some((l) => isEmptyMessage(l)) || keyCount(text) === 0;
  const reach = async (url: string) => {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    if (!a.openVia) return;
    // one link, or up to 3 pressed in order (engine 16); refused above when not well formed or delete-like
    await pressOpenVia(page, a.openVia, { wait, onDomain, firstWait: 10, settle: 1500 });
  };
  /** One press of one tagged control. Never repeated: a press that throws is not tried again. */
  const press = async (sel: string): Promise<boolean> => {
    const target = loc(sel);
    if (await target.count().catch(() => 0) !== 1) return false;
    // CHAT_NOTES: Intercom's welcome note is hidden (style only) so it cannot lie over the control we press
    if (navFlag("CHAT_NOTES")) await hideChatNotes(page as unknown as ChatClosePage);
    armed = true;
    presses++;
    if (!pressedAt) pressedAt = Date.now();
    try {
      await target.click({ timeout: 10000 });
      return true;
    } catch {
      return false;
    }
  };
  /** What the last press opened, once it has held still for two looks (or a native prompt was answered). */
  const settle = async (): Promise<Layer> => {
    let prev = "";
    let lay = await ev1(openedLayer, { ours });
    for (let i = 0; i < 14; i++) {
      await wait(400);
      lay = await ev1(openedLayer, { ours });
      if (answer !== "none") break;
      const sig = `${lay.open}|${lay.gone}|${lay.text.length}|${lay.fields}`;
      if ((lay.open || lay.gone) && sig === prev) break;
      prev = sig;
    }
    return lay;
  };

  try {
    // ---------------------------------------------------------------- 1. the list
    await reach(a.url);
    await wait(1500);
    if (!onDomain(page.url())) return stop("revoke-refused", "off-domain");
    let rows: PageRow[] = [];
    const blank = (r: PageRow) => !r.text.trim() || /^[\s.…•\-]*$|^loading\W*$/i.test(r.text.trim());
    let d = decide([], known);
    for (let i = 0, last = ""; i < (tracer.verdict() === "ours" ? 99 : 27); i++) {
      rows = await collect();
      const sig = rows.map((r) => r.text).join("|");
      const still = !rows.some(blank) && rows.length > 0 && sig === last;
      d = still ? decide(await evidence(page, rows), known) : d;
      if (still && (d.action !== "none" || i >= 12)) break;
      last = sig;
      await wait(300);
    }
    if (rows.some(blank)) return stop("match-none", "list-not-loaded");
    if (await callEngine<boolean>(page0, engine, "looksLikeLogin", null).catch(() => false)) {
      return {
        error: "Got sent to a login page mid-flow",
        errorInfo: { kind: "needs-login", step: null, action: "revoke", why: "signed-out" },
      };
    }
    let ev = await evidence(page, rows);
    d = decide(ev, known);
    const gone = (by?: string): RevokeOutcome => ({
      revoked: false,
      alreadyGone: true,
      display: null,
      rowText: null,
      by: by ?? "finder",
      why: "row-not-found",
    });
    if (d.action === "none") {
      // the list's own answers decide first (docs/revoke-simple.md): without ours = gone; with ours = a row that is late
      let lv = await tracer.settled();
      if (lv === "absent") return gone("list-response");
      for (let w = 0; lv === "ours" && d.action === "none" && w < 25; w++) {
        await wait(1000);
        rows = await collect();
        ev = await evidence(page, rows);
        d = decide(ev, known);
        lv = await tracer.settled();
      }
      if (d.action === "none" && lv === "ours") return stop("match-none", "row-not-seen");
    }
    if (d.action === "none") {
      // no row looks like our key: already gone only if this IS the keys list, drawn (it says it is empty, or a row of it
      // shows a key and a delete or menu control), on two looks a beat apart
      const drawn = async () => {
        const look = await ev1(pageLook, { ours });
        if (look.loading || look.password || !look.text.trim()) return false;
        if (rows.some((r) => /\[KEY/.test(r.text))) return false;
        if (saysEmpty(look.text) || (look.shapeEmpty && !look.error)) return true;
        for (const r of ev.slice(0, 8)) {
          if (!/[•*·●]{3,}|\.{3}|…/.test(r.pieces[0] ?? "")) continue;
          const p = pickRowControl(await controlsOf(r.index) as Ctl[], opts);
          if ("pick" in p && p.tier !== "opener") return true;
        }
        return false;
      };
      if (await drawn() && (await wait(1500), rows = await collect(), ev = await evidence(page, rows), await drawn())) {
        if (decide(ev, known).action === "none") return gone();
      }
      return stop("match-none", "list-not-loaded");
    }
    if (d.action === "tie") {
      return stop("match-tie", "two-rows", {
        candidates: d.candidates.map((c) => words(rows.find((r) => r.n === c.index)?.text ?? "")),
      });
    }
    const chosen = d.pick;
    foundR = {
      tools: chosen.tools,
      by: chosen.by,
      score: chosen.score,
      clear: d.clear,
      confirmed: d.clear ? "none" : a.sure ? "flag" : "none",
    };
    if (!d.clear && !a.sure) {
      return {
        ...stop("confirm-match", "approval-needed"),
        error: "Not deleted: the best row is a low-probability match; are you sure",
      };
    }
    let row = rows.find((r) => r.n === chosen.index);
    if (!row) return stop("match-none", "list-not-loaded");

    // ---------------------------------------------------------------- 2. the control in our row
    /** Hover our row, list its controls, and ask each one that says nothing for its tooltip (a hover is not a press). */
    const readRow = async (n: number): Promise<Ctl[]> => {
      await loc(`[data-ks-row="${n}"]`).hover({ timeout: 2000 }).catch(() => {});
      await wait(300);
      let ctls = await controlsOf(n) as Ctl[];
      const mute = ctls.filter((c) => !c.disabled && classify(c, opts).kind === "none").slice(0, 4);
      const tips = new Map<number, string>();
      for (const c of mute) {
        await loc(`[data-ks-row="${n}"] [data-ks-ctl="${c.i}"]`).hover({ timeout: 1500 }).catch(() => {});
        await wait(700);
        const tip = await ev1(tooltipShown, undefined as never).catch(() => "");
        if (tip) tips.set(c.i, tip);
      }
      if (mute.length) {
        await loc(`[data-ks-row="${n}"]`).hover({ timeout: 2000 }).catch(() => {});
        await wait(200);
        const again = await controlsOf(n) as Ctl[];
        // the same controls in the same order, or the tooltips belong to nothing
        if (again.length === ctls.length) {
          ctls = again.map((c) => tips.has(c.i) && !c.tip ? { ...c, tip: tips.get(c.i)! } : c);
        } else ctls = again;
      }
      return ctls;
    };
    // REPIN (on since 1.1.5): the list was drawn again between our looks (OpenStatus: a late client re-render), so the last look
    // or the second read of our row's controls no longer matches. Nothing has been pressed yet: look again until the list holds
    // still, decide again with the same rules (the same tool picked the row, the same clear-ness) and pin again from the start:
    // first read, last look, second read. Once only, and never after a press; a second mismatch is the stop.
    let first: ReturnType<typeof pickRowControl>;
    let now: PageRow[] = [];
    let pk: ReturnType<typeof pickRowControl> | null = null;
    for (let attempt = 0;; attempt++) {
      first = pickRowControl(await readRow(row.n), opts);
      seenNames = first.names;
      if ("stop" in first) return stop("step-failed", first.stop);

      // a consent banner over the row is declined, never accepted, before anything is pressed
      await declineBanners(page as unknown as LayerPage);
      // the last look before the press: the same row, the same words, the same pick
      now = await collect();
      const nowEv = await evidence(page, now);
      const nd = decide(nowEv, known);
      const nowRow = nd.action === "pick" ? now.find((r) => r.n === nd.pick.index) : undefined;
      let broken = "";
      if (
        !nowRow || nowRow.n !== row.n || rowStable(nowRow.text) !== rowStable(row.text) ||
        (nd.action === "pick" && !nd.clear && !a.sure)
      ) {
        navDbg({
          at: "last-look",
          attempt,
          nd: nd.action,
          clear: nd.action === "pick" ? nd.clear : null,
          nowRow: !!nowRow,
          sameN: nowRow ? nowRow.n === row.n : null,
          sameText: nowRow ? rowStable(nowRow.text) === rowStable(row.text) : null,
          lenA: row.text.length,
          lenB: nowRow ? nowRow.text.length : -1,
          rowsA: rows.length,
          rowsB: now.length,
          tools: nd.action === "pick" ? nd.pick.tools : null,
        });
        broken = "last-look";
      } else {
        row = nowRow;
        pk = pickRowControl(await readRow(row.n), opts);
        seenNames = pk.names;
        if ("stop" in pk || "stop" in first || pk.tier !== first.tier || pk.pick !== first.pick) {
          navDbg({
            at: "second-pick",
            attempt,
            stop: "stop" in pk ? pk.stop : null,
            tierA: "tier" in first ? first.tier : null,
            tierB: "tier" in pk ? pk.tier : null,
            pickA: "pick" in first ? first.pick : null,
            pickB: "pick" in pk ? pk.pick : null,
          });
          broken = "second-pick";
        }
      }
      if (!broken) break;
      if (attempt >= 1 || presses !== 0 || !navFlag("REPIN")) return stop("step-failed", "row-not-pinned");
      let stillRows: PageRow[] = [];
      for (let i = 0, last = ""; i < 27; i++) {
        stillRows = await collect();
        const sig = stillRows.map((r) => r.text).join("|");
        if (!stillRows.some(blank) && stillRows.length > 0 && sig === last) break;
        last = sig;
        await wait(500);
      }
      const rd = decide(await evidence(page, stillRows), known);
      const again = rd.action === "pick" ? stillRows.find((r) => r.n === rd.pick.index) : undefined;
      if (!again || rd.action !== "pick" || rd.pick.by !== chosen.by || rd.clear !== d.clear) {
        navDbg({ at: "repin-refused", rd: rd.action });
        return stop("step-failed", "row-not-pinned");
      }
      navDbg({ at: "repin", after: broken });
      rows = stillRows;
      row = again;
    }
    if (!pk || "stop" in pk || "stop" in first) return stop("step-failed", "row-not-pinned");
    const pick = pk;

    const rowsBefore = rows.length;
    // what else is on OUR list (not a menu's items): to know the list again when it is loaded for the proof
    const inList = await ev1((n: number) => {
      const all = Array.from(document.querySelectorAll("[data-ks-row]"));
      const mine = all.find((r) => r.getAttribute("data-ks-row") === String(n));
      if (!mine) return [] as number[];
      const kind = (e: Element) => e.tagName === "LI" ? "li" : e.matches("tr, [role=row]") ? "row" : "box";
      const list = (e: Element) =>
        (kind(e) === "row" ? e.closest("table, [role=table], [role=grid], [role=treegrid]") : null) ?? e.parentElement;
      return all.filter((r) => r !== mine && kind(r) === kind(mine) && list(r) === list(mine))
        .map((r) => Number(r.getAttribute("data-ks-row")));
    }, row.n).catch(() => [] as number[]);
    boxLike = await ev1((n: number) => {
      const r = document.querySelector(`[data-ks-row="${n}"][data-ks-box-row]`);
      return r && (r.getAttribute("class") ?? "") ? `${r.tagName}|${r.getAttribute("class")}` : null;
    }, row.n).catch(() => null);
    const beside = now.filter((r) => inList.includes(r.n));
    const others = beside.filter((r) => !COLUMNS_RE.test(r.text.trim())).map((r) => rowStable(r.text));
    const headers = beside.filter((r) => COLUMNS_RE.test(r.text.trim())).map((r) => rowStable(r.text));
    const before = await ev1(pageLook, { ours });
    const emptyCanProve = !saysEmpty(before.text);
    const listUrl = a.openVia ? (page.url() || a.url) : a.url;

    // ---------------------------------------------------------------- 3. press once, then only what the press opened
    if (!await ev1(markBefore, row.n)) {
      navDbg({ at: "mark-before-press" });
      return stop("step-failed", "row-not-pinned");
    }
    if (!await press(`[data-ks-row="${row.n}"] [data-ks-ctl="${pick.pick}"]`)) return stop("step-failed", "other");
    let lay = await settle();
    if (!onDomain(page.url())) return stop("revoke-refused", "off-domain");
    if ((answer as string) === "other") return stop("step-failed", "native-prompt");
    /** our press was (or opened) a delete: only then is a plain yes / ok / confirm a confirm */
    let about = pick.tier === "delete" || (answer as string) === "accepted";
    let confirmed = (answer as string) === "accepted";
    const notADelete = async (why: RevokeWhy) => {
      await escape();
      return stop("step-failed", why);
    };

    if (!about) {
      if (!lay.open) return await notADelete(pick.tier === "menu" ? "menu-item-not-found" : "opener-not-found");
      const items = await layerControls() as Ctl[];
      seenNames = items.map((c) => classify(c, opts).name);
      const kinds = items.map((c) => classify(c, opts).kind);
      const dialogish = lay.dialog || lay.fields > 0 || lay.boxes.length > 0 || kinds.includes("cancel");
      if (dialogish) {
        // the control opened a dialog straight away: it has to be a delete's, or it is closed and the revoke stops
        if (!saysDelete(lay.text, opts) && !kinds.includes("delete")) {
          return await notADelete(pick.tier === "menu" ? "menu-item-not-found" : "opener-not-found");
        }
        about = true;
      } else {
        const item = pickMenuItem(items, opts);
        if ("stop" in item) {
          return await notADelete(
            item.stop === "menu-item-not-found" && pick.tier === "opener" ? "opener-not-found" : item.stop,
          );
        }
        if (!await ev1(markBefore, row.n)) {
          navDbg({ at: "mark-before-item" });
          return stop("step-failed", "row-not-pinned");
        }
        if (!await press(`[data-ks-lay="${item.pick}"]`)) return stop("step-failed", "other");
        about = true;
        lay = await settle();
        if (!onDomain(page.url())) return stop("revoke-refused", "off-domain");
        if ((answer as string) === "other") return stop("step-failed", "native-prompt");
        if ((answer as string) === "accepted") confirmed = true;
      }
    }

    // DELETE_OVER_REVOKE (on since 1.1.7; Kong Konnect, S5 loop 8): OUR row's one control opened a popover drawn as
    // role=dialog that is really a menu (no field, no box, no cancel) of Edit / Revoke / Delete. Read as a menu, not as a
    // confirm: its one plain Delete beside items that only say Revoke is pressed once (pickMenuItem; never with a bulk or
    // regenerate-like item in it), then what that opens is the confirm below. Each press still once.
    if (navFlag("DELETE_OVER_REVOKE") && lay.open && !confirmed && pick.tier !== "delete") {
      const items = await layerControls() as Ctl[];
      const kinds = items.map((c) => classify(c, opts).kind);
      const dialogish = lay.fields > 0 || lay.boxes.length > 0 || kinds.includes("cancel");
      navDbg({ at: "menu-or-confirm", dialog: lay.dialog, fields: lay.fields, boxes: lay.boxes.length, kinds });
      if (!dialogish && !lay.otherKey && kinds.filter((k) => k === "delete").length > 1) {
        seenNames = items.map((c) => classify(c, opts).name);
        const item = pickMenuItem(items, opts);
        if ("stop" in item) return await notADelete(item.stop);
        if (!await ev1(markBefore, row.n)) {
          navDbg({ at: "mark-before-item" });
          return stop("step-failed", "row-not-pinned");
        }
        if (!await press(`[data-ks-lay="${item.pick}"]`)) return stop("step-failed", "other");
        about = true;
        lay = await settle();
        if (!onDomain(page.url())) return stop("revoke-refused", "off-domain");
        if ((answer as string) === "other") return stop("step-failed", "native-prompt");
        if ((answer as string) === "accepted") confirmed = true;
      }
    }

    // the confirm, in what opened
    if (lay.open && !confirmed) {
      if (lay.otherKey) {
        await escape();
        return stop("revoke-refused", "another-keys-row");
      }
      let btns = await layerControls() as Ctl[];
      let cp = pickConfirm(btns, { ...opts, aboutDelete: about });
      // a type-to-confirm dialog draws its confirm greyed (often pointer-events:none) until the name is typed: with no
      // confirm among the enabled controls and exactly one field, look again with the greyed ones listed. A greyed pick is
      // never pressed as it is: the word is typed first, the controls read again, and a confirm still greyed stops.
      let keep = false;
      if (!("pick" in cp) && lay.fields === 1 && navFlag("KEEP_DISABLED")) {
        const all = await layerControls(true) as Ctl[];
        const cp2 = pickConfirm(all, { ...opts, aboutDelete: about });
        if ("pick" in cp2) [btns, cp, keep] = [all, cp2, true];
      }
      seenNames = btns.map((c) => classify(c, opts).name);
      const isConfirm = lay.dialog || lay.fields > 0 || btns.some((c) => classify(c, opts).kind === "cancel");
      if ("stop" in cp && (isConfirm || cp.stop === "two-confirms")) {
        await escape();
        return stop("step-failed", cp.stop);
      }
      if ("pick" in cp) {
        if (lay.fields > 1) return await notADelete("confirm-not-found");
        if (lay.fields === 1 && (cp.disabled || /\b(type|typing|enter)\b/i.test(lay.text))) {
          // typed only into the one field of the dialog our press opened: our key's name, or the word the dialog quotes
          const word = typedWord(lay, label, a.confirmValue ?? null);
          if (!word) return await notADelete("confirm-not-found");
          await loc("[data-ks-lay-field]").fill(word, { timeout: 8000 });
          await wait(300);
        }
        const open = lay.boxes.filter((b) => !b.checked);
        // BOX_UP (on since 1.1.5; Kan): the box's sentence sits in a sibling element, not in a
        // label, aria or its own parent ("I acknowledge that this API key will be permanently revoked"). The box's label is then
        // the text of its nearest ancestor (3 levels at most) that holds this one checkbox and no control, 200 characters at most.
        if (open.length === 1 && !open[0].label && navFlag("BOX_UP")) {
          open[0] = { ...open[0], label: await ev1(boxSentence, open[0].i) };
        }
        if (open.length === 1 && isUnderstandBox(open[0].label)) {
          const box = loc(`[data-ks-lay-box="${open[0].i}"]`);
          await box.click({ timeout: 3000 }).catch(() =>
            ev1(
              (i: number) => (document.querySelector(`[data-ks-lay-box="${i}"]`) as HTMLElement | null)?.click(),
              open[0].i,
            )
          );
          await wait(300);
        }
        btns = await layerControls(keep) as Ctl[];
        cp = pickConfirm(btns, { ...opts, aboutDelete: about });
        if ("stop" in cp || cp.disabled) {
          await escape();
          return stop("step-failed", "stop" in cp ? cp.stop : "confirm-not-found");
        }
        if (
          !await ev1(markBefore, row.n)
        ) { /* our row left the page while the dialog was open: the press below is the dialog's */ }
        if (!await press(`[data-ks-lay="${cp.pick}"]`)) return stop("step-failed", "other");
        confirmed = true;
        lay = await settle();
        if (!onDomain(page.url())) return stop("revoke-refused", "off-domain");
      }
    }

    // ---------------------------------------------------------------- 4. the proof (revoke_proof.ts; nothing is pressed)
    await wait(1200);
    if ((answer as string) === "other") return stop("step-failed", "native-prompt");
    const out = { display: row.display, rowText: null, by: chosen.by, found: foundR };
    const done = (proof: "request" | "list"): RevokeOutcome => ({ revoked: true, proof, ...out });
    // The site finishes the delete only after an emailed confirmation (revoke.emailConfirm, decided 2026-12-19): the one
    // matching mail is read and acted on once (revoke_email.ts), as for the named method; then the proof below. Not acted
    // on = pressed and not proven: the helper keeps the stores and `keystand check` settles it.
    if (a.emailConfirm != null) {
      const end = await finishByEmail(emailUi(page, OPEN_DIALOGS), a.emailConfirm, {
        domains: a.domains,
        pressedAt,
        mail: o.mail ?? null,
      });
      if (!end.done) {
        return {
          revoked: false,
          unverified: true,
          emailPending: true,
          proof: "unverified",
          why: "email-confirm-pending",
          ...out,
        };
      }
    }
    let seenText = "";
    // nothing proved it, and the page said an email has to be answered first: its own code (fixed words, never the text)
    const unclear = (): RevokeWhy =>
      /\b(check|sent|confirm\w*|verif\w*)\b[^.]{0,60}\b(e-?mail|inbox)\b|\b(e-?mail|inbox)\b[^.]{0,60}\b(confirm\w*|verif\w*|link)\b/i
          .test(seenText)
        ? "email-confirm-pending"
        : "proof-unclear";
    const present = async () => {
      seenText = (seenText + " " + (await ev1(pageLook, { ours }).catch(() => ({ text: "" }))).text).slice(-6000);
      rows = await collect(true);
      return stillOurs(await evidence(page, rows), known);
    };
    let there = await present();
    for (let w = 0; there && w < 9 && watch.verdict() === "none"; w++) {
      await wait(1500);
      there = await present();
    }
    // (a) the delete request itself, 2xx, naming our id or name; one that names another key stops here
    if (watch.verdict() === "wrong-key") {
      return {
        error: "Not confirmed: the delete request named a different key than ours; a person must look",
        errorInfo: { kind: "wrong-key", step: null, action: "revoke", why: "wrong-key", found: foundR },
      };
    }
    // with an emailed confirmation the press's own request only asked for the delete: it proves nothing
    if (watch.verdict() === "ok" && a.emailConfirm == null) return done("request");
    if (there) return stop("step-failed", confirmed || pick.tier === "delete" ? "still-there" : "confirm-not-found");

    // (c) the list, loaded again, drawn, without our row.
    let verifying = false;
    const lc = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
    const back = async (): Promise<boolean> => {
      const look = await ev1(pageLook, { ours });
      if (!look.text.trim() || look.loading || look.password) return false;
      const left = rows.map((r) => rowStable(r.text));
      if (others.some((x) => left.includes(x)) || headers.some((x) => left.includes(x))) return true;
      if (tracer.verdict() === "absent") return true;
      if (emptyCanProve && saysEmpty(look.text)) return true;
      if (look.shapeEmpty && !look.error) return true;
      // a keys page that drew, without our key's name anywhere: only for the recipe's own verify steps, which went to it
      return verifying && !look.error && !look.drawn && look.text.trim().length >= 40 &&
        /\b(keys?|tokens?|credentials?)\b/i.test(look.text);
    };
    let liveGone = false;
    if (await back()) {
      await wait(1200);
      liveGone = !await present() && await back();
    }
    const reloadProof = async (url: string, looks: number): Promise<"gone" | "there" | "unknown"> => {
      tracer.reset();
      await reach(url);
      let clean = 0, stale = 0;
      for (let i = 0; i < looks; i++) {
        await wait(1200);
        if (!onDomain(page.url())) return "unknown";
        if (await callEngine<boolean>(page0, engine, "looksLikeLogin", null).catch(() => false)) return "unknown";
        if (await present()) {
          clean = 0;
          if (++stale >= 10) return "there";
          if (stale % 5 === 0) await reach(url);
          continue;
        }
        clean = await back() ? clean + 1 : 0;
        if (clean >= 2) return "gone";
      }
      return "unknown";
    };
    // The recipe's own check (revoke.verify, from the steps Muse verified its delete by): run exactly as written, nothing
    // pressed. It IS route (c) for this recipe: every step must hold, and one of them must look for our key on a page
    // loaded after the press (expect-absent or expect-count-drops after a goto or reload). Words on the page (a toast)
    // prove nothing alone. Our row seen again = still there. Anything else = pressed, unverified.
    const steps = Array.isArray(a.verify) ? a.verify as Array<Record<string, unknown>> : null;
    if (steps && steps.length) {
      verifying = true;
      let loaded = false, decisive = false, verdict: "gone" | "there" | "unknown" = "gone";
      const drawn = async (ms: number): Promise<boolean> => {
        for (const until = Date.now() + ms;;) {
          if (!onDomain(page.url())) return false;
          if (await callEngine<boolean>(page0, engine, "looksLikeLogin", null).catch(() => false)) return false;
          const here = await present();
          if (here || await back()) return true;
          if (Date.now() > until) return false;
          await wait(1200);
        }
      };
      for (const st of steps.slice(0, 8)) {
        const what = String(st.action ?? "");
        // our key is looked for on a page loaded after the press: a step list that never loads one gets the list again
        if ((what === "expect-absent" || what === "expect-count-drops") && !loaded) {
          tracer.reset();
          await reach(listUrl);
          await wait(1200);
          loaded = true;
        }
        if (what === "goto" || what === "reload") {
          let url = what === "reload" ? page.url() : "";
          if (what === "goto") {
            try {
              url = new URL(String(st.path ?? ""), listUrl).href;
            } catch { /* not an address */ }
          }
          if (!url || !onDomain(url)) {
            verdict = "unknown";
            break;
          }
          tracer.reset();
          seenText = "";
          await reach(url);
          await wait(1200);
          loaded = true;
        } else if (what === "wait-list-drawn") {
          if (!await drawn(20_000)) verdict = "unknown";
        } else if (what === "expect-absent") {
          // absent only counts on a list that drew; seen twice, so a list still filling in is not read as empty
          if (!await drawn(12_000)) verdict = "unknown";
          else if (await present()) verdict = "there";
          else {
            await wait(1200);
            if (await present()) verdict = "there";
            else if (!await back()) verdict = "unknown";
            else if (loaded) decisive = true;
          }
        } else if (what === "expect-count-drops") {
          if (!await drawn(12_000) || await present() || rows.length >= rowsBefore) verdict = "unknown";
          else if (loaded) decisive = true;
        } else if (what === "expect-text") {
          const want = lc(String(st.text ?? "").replaceAll("{label}", a.name ?? ""));
          let ok = false;
          for (let i = 0; i < 5 && !ok; i++) {
            const txt = lc(seenText + " " + (await ev1(pageLook, { ours }).catch(() => ({ text: "" }))).text);
            ok = want.length > 1 && txt.includes(want);
            if (!ok) await wait(1000);
          }
          if (!ok) verdict = "unknown";
        } else verdict = "unknown";
        if (verdict !== "gone") break;
      }
      if (verdict === "there") return stop("step-failed", "still-there");
      if (verdict === "gone" && decisive) return done("list");
      return { revoked: false, unverified: true, proof: "unverified", why: unclear(), ...out };
    }
    const proved = await reloadProof(listUrl, 16);
    if (proved === "there") return stop("step-failed", "still-there");
    if (proved === "gone" || liveGone) return done("list");
    return { revoked: false, unverified: true, proof: "unverified", why: unclear(), ...out };
  } catch (e) {
    const m = String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 160);
    return { ...stop("step-failed", "other"), error: `Not deleted: ${m}${pressed()}` };
  } finally {
    tracer.stop();
    watch.off();
    page.off?.("dialog", onDialog);
  }
}

/** In page, self-contained (BOX_UP): the sentence beside a layer checkbox with no label of its own. */
export function boxSentence(i: number): string {
  let el = document.querySelector(`[data-ks-lay-box="${i}"]`) as HTMLElement | null;
  for (let up = 0; el && up < 3; up++) {
    el = el.parentElement;
    if (!el) break;
    if (el.querySelectorAll("input[type=checkbox], [role=checkbox]").length !== 1) return "";
    if (el.querySelector("button, a[href], select, textarea, input:not([type=checkbox])")) return "";
    const t = (el.innerText || "").replace(/\s+/g, " ").trim();
    if (t) return t.length <= 200 ? t : "";
  }
  return "";
}
