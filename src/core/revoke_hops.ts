// A revoke through several pages or a panel (`revoke.rowOpen` + `after`, engine 14; `revoke.panel`, engine 16), shared by
// the Playwright runner (src/playwright/revoke.ts revokeMultiPage) and the Keystand extension (extension/background.js,
// bundled into extension/replay.js by tools/build_extension.ts; docs/extension-parity.md).
//
// Pure parts: the field's reading (`multiPageOf`) and the "is this page about our key and no other" judgement
// (`aboutOurKey`). In-page parts (each SELF-CONTAINED, serialised into the page; they read and tag, none clicks):
// `markPanelBefore` and `findPanel` (the panel our rowOpen press opened), `pageWordsPage` (what the page and an open
// dialog say), `hopControlPage` (the extension's lookup of one hop's control; the Playwright runner uses its role
// locators for the same rule). Only the decisions live here: the presses stay with each runner, each once.
// deno-lint-ignore-file no-explicit-any

import { squash } from "./rows.ts";

/** A masked key display ("sk-...WxYz", "••••W12x", "•••• Key ending in W12x"). Same as the Playwright readRows mask. */
export const MASK_RE =
  /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}(?:\.{3}|…)?[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;

/** A row that says nothing but column headings. */
export const COLUMNS_RE =
  /^(?:(?:name|key|token|secret|api key|created(?: at| by| on)?|expires(?: at| on)?|expiration|last used(?: at)?|status|scopes?|permissions?|actions?|description|type|owner|id)(?:\s+|$))+$/i;

/** `name` (recipe format 3's `icon:<name>`): a control found by what it is called, for icon-only buttons. */
export type Hop = { text?: string; textRe?: string; selector?: string; name?: string };

/** One hop of a multi-page revoke as {text|textRe|selector|name}: a bare string is a label. Null when it is neither. */
export function hopOf(v: unknown): Hop | null {
  if (typeof v === "string" && v.trim()) return { text: v };
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const ks = Object.keys(v);
  const o = v as Record<string, unknown>;
  return ks.length === 1 && ["text", "textRe", "selector", "name"].includes(ks[0]) && typeof o[ks[0]] === "string" &&
      o[ks[0]]
    ? { [ks[0]]: o[ks[0]] } as Hop
    : null;
}

export function safeRe(src: string): RegExp | null {
  try {
    return new RegExp(src, "i");
  } catch {
    return null;
  }
}

/** The fields that never go with rowOpen + after (each names a one-page revoke's control or confirm). */
const ONE_PAGE = [
  "rowButtonSelector",
  "menuItem",
  "confirmButton",
  "confirmType",
  "mode",
  "inlineConfirm",
  "overlayConfirm",
  "expire",
  "goneStatus",
];

export interface MultiPage {
  /** the control in our row that opens the key's page or panel (null: not a multi-page revoke) */
  ro: Hop | null;
  /** the clicks on that page, in order; the last confirms */
  hops: Hop[];
  /** revoke.panel: the clicks are looked for inside the one panel our press opened */
  panel: boolean;
  /** why the recipe's fields are refused (nothing pressed), or null */
  problem: string | null;
}

/** How a recipe's revoke reads as a multi-page revoke. Same rules (and refusal sentences) in both runners. */
export function multiPageOf(rv: Record<string, unknown>): MultiPage {
  const names = [rv.rowButton ?? []].flat();
  const ro = rv.rowOpen ? hopOf(rv.rowOpen) : null;
  const after = Array.isArray(rv.after) ? rv.after : rv.after ? [rv.after] : [];
  const hops = after.map((a: any) => hopOf(a?.click));
  const out = (problem: string | null): MultiPage => ({
    ro,
    hops: hops.filter((h): h is Hop => !!h),
    panel: rv.panel === true,
    problem,
  });
  if (rv.rowOpen || rv.after) {
    const bad = !ro || !hops.length || hops.length > 4 || hops.some((h) => !h) || !Array.isArray(rv.after) ||
      [names[0], ...ONE_PAGE.map((k) => rv[k])].some(Boolean);
    if (bad) return out("the recipe's multi-page revoke is not well formed; nothing was pressed");
  }
  if (rv.panel != null && rv.panel !== false && (rv.panel !== true || !ro)) {
    return out("the recipe's revoke.panel goes only with rowOpen and after; nothing was pressed");
  }
  if (ro?.textRe && !safeRe(ro.textRe)) return out("revoke.rowOpen.textRe is not a pattern; nothing was pressed");
  if (hops.some((h) => h?.textRe && !safeRe(h.textRe))) {
    return out("a revoke.after textRe is not a pattern; nothing was pressed");
  }
  return out(null);
}

/** A row of the keys list as both runners read it (n: its data-ks-row mark). */
export interface HopRow {
  n: number;
  text: string;
  display?: string | null;
}

/** Our key's whole name in the text, spaces and letter case ignored: a site may store the name with a capital first letter
 * (GoldRush shows "Ks-3pzr-..." for "ks-3pzr-..."). Still the whole random-first name, never a piece of it. */
export function showsName(text: string, label: string): boolean {
  return squash(text).toLowerCase().includes(squash(label).toLowerCase());
}

/** Why the page (or a dialog over it) is not clearly about OUR key, or null. Ours: its name, its masked display, or a long id
 * its row showed, drawn on the page; and no other row's name or mask in the page (in the dialog, when one is open). */
export function aboutOurKey(
  w: { body: string; dialog: string },
  row: HopRow,
  rows: HopRow[],
  o: { label: string },
): string | null {
  const masks: string[] = w.body.match(MASK_RE) ?? [];
  const ids = row.text.split(/\s+/).filter((x) =>
    /^[\w.-]{16,}$/.test(x) && !/^\d{4}-\d{2}-\d{2}/.test(x) && !rows.some((r) => r.n !== row.n && r.text.includes(x))
  );
  const ours = (!!o.label && showsName(w.body, o.label)) || (!!row.display && masks.includes(row.display)) ||
    ids.some((x) => w.body.split(/\s+/).includes(x));
  if (!ours) return "the page does not show our key's name or id";
  const said = new Set((w.dialog.trim() ? w.dialog : w.body).split(/\s+/).filter((x) => x.length >= 6));
  const saidMasks: string[] = (w.dialog.trim() ? w.dialog : w.body).match(MASK_RE) ?? [];
  const mine = new Set(row.text.split(/\s+/).filter((x) => x.length >= 6));
  for (const r of rows) {
    if (r.n === row.n || COLUMNS_RE.test(r.text.trim())) continue;
    if (
      (r.display && r.display !== row.display && saidMasks.includes(r.display)) ||
      r.text.split(/\s+/).some((x) => x.length >= 6 && !mine.has(x) && said.has(x))
    ) return "the page shows another key's name or mask";
  }
  return null;
}

/** The dialogs a multi-page revoke looks in first. */
export const HOP_DIALOGS = "[role=dialog], [role=alertdialog], dialog[open]";
/** The panel our rowOpen press opened (tagged by findPanel). */
export const HOP_PANEL = "[data-ks-panel]";

/** In the page: what the page says, and what the shown dialogs over it say (in memory only). */
export function pageWordsPage(dlg: string): { body: string; dialog: string } {
  const shown = Array.from(document.querySelectorAll<HTMLElement>(dlg)).filter((d) => d.getClientRects().length > 0);
  return {
    body: document.body?.innerText ?? "",
    dialog: shown.map((d) => d.innerText || "").join("\n"),
  };
}

/** In the page (the extension's lookup; the Playwright runner uses getByRole for the same rule): tag with `tag` the one
 * shown control under `scope` that hop `h` names, and say how many there were. Buttons, links and menu items (and tabs,
 * with `tabs`: a panel's own tabs). `h.text` is the control's whole name (or, with `loose`, a part of it, case ignored: a
 * row control), `h.textRe` a pattern on its name, `h.selector` CSS inside the scope. Nothing is clicked. */
export function hopControlPage(
  a: {
    scope: string;
    h: { text?: string; textRe?: string; selector?: string };
    tag: string;
    tabs?: boolean;
    loose?: boolean;
  },
): { n: number; label: string } {
  document.querySelectorAll(`[${a.tag}]`).forEach((e) => e.removeAttribute(a.tag));
  const sq = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
  const shown = (e: Element) =>
    (e as HTMLElement).getClientRects().length > 0 && getComputedStyle(e as HTMLElement).visibility !== "hidden";
  const scopes = Array.from(document.querySelectorAll(a.scope));
  const ROLE = "button, a[href], [role=button], [role=link], [role=menuitem], input[type=submit], input[type=button]" +
    (a.tabs ? ", [role=tab]" : "");
  const nameOf = (e: Element) =>
    sq(
      e.getAttribute("aria-label") || (e as HTMLElement).innerText || (e as HTMLInputElement).value ||
        e.getAttribute("title") || "",
    );
  let cands: Element[] = [];
  for (const s of scopes) {
    let found: Element[] = [];
    try {
      found = Array.from(s.querySelectorAll(a.h.selector ? a.h.selector : ROLE));
    } catch {
      return { n: 0, label: "" };
    }
    for (const e of found) if (!cands.includes(e)) cands.push(e);
  }
  if (!a.h.selector) {
    let re: RegExp | null = null;
    if (a.h.textRe) {
      try {
        re = new RegExp(a.h.textRe, "i");
      } catch {
        return { n: 0, label: "" };
      }
    }
    const want = sq(a.h.text).toLowerCase();
    cands = cands.filter((e) => {
      const nm = nameOf(e);
      if (re) return re.test(nm);
      return a.loose ? nm.toLowerCase().includes(want) : nm === sq(a.h.text);
    });
  }
  // the innermost of nested hits is the control (a link around a button is one control)
  cands = cands.filter((e) => shown(e) && !(e as HTMLButtonElement).disabled);
  cands = cands.filter((e) => !cands.some((x) => x !== e && e.contains(x)));
  const vis = cands.slice(0, 8);
  if (vis.length === 1) vis[0].setAttribute(a.tag, "");
  return { n: vis.length, label: vis.length === 1 ? nameOf(vis[0]).slice(0, 80) : "" };
}

/** Before the rowOpen press: everything drawn now is marked (data-ks-pb), so a panel the press draws is known as new, and
 * our row (data-ks-row=n) keeps how many controls it showed (data-ks-pb-ctls): a panel drawn inside it adds controls, a
 * control merely drawn again in its place does not. */
export function markPanelBefore(n: number): boolean {
  const B = "data-ks-pb";
  const CTL = "button, a[href], [role=button], [role=tab], [role=menuitem], input[type=submit], input[type=button]";
  document.querySelectorAll(`[${B}]`).forEach((e) => e.removeAttribute(B));
  document.querySelectorAll(`[${B}-ctls]`).forEach((e) => e.removeAttribute(`${B}-ctls`));
  for (const e of Array.from(document.querySelectorAll("body *"))) {
    if ((e as HTMLElement).getClientRects().length > 0) e.setAttribute(B, "");
  }
  const mine = document.querySelector(`[data-ks-row="${n}"]`);
  if (!mine) return false;
  const ctls = Array.from(mine.querySelectorAll(CTL)).filter((c) => (c as HTMLElement).getClientRects().length > 0);
  mine.setAttribute(`${B}-ctls`, String(ctls.length));
  return true;
}

export interface PanelLook {
  /** how many panels qualify by the first rule that found any: exactly 1 is a panel, 0 none, 2+ a refusal */
  count: number;
  /** which rule found it: "row" (drawn inside our row), "next" (drawn straight after our row), "named" (names our key) */
  how: "row" | "next" | "named" | null;
  /** the panel's own words (for the runner's decisions in memory only; never written anywhere) */
  text: string;
}

/** The panel our rowOpen press opened for row `n`, tagged data-ks-panel when there is exactly one. `ours`: strings that
 * mean our key (its name, its mask). In order, the first rule that finds anything decides:
 *   1. row: our row's element is still drawn and now holds a control that was not drawn before the press, and more
 *      controls than it held then: the panel is inside our row, and the row itself is the scope.
 *   2. next: a new box, drawn by the press, that holds a control, sits straight after our row (or after the box that holds
 *      only our row), holds no key row, and is inside no other key's row.
 *   3. named: a box (new or redrawn) outside every key row, holding no key row, that names our key and holds a control;
 *      the largest such box that still holds no key row (a panel beside the list, its column).
 * A rule that finds two or more stops there: never a pick between two panels. Dialogs are the runner's own business
 * (it looks in an open dialog first); a toast, a tooltip, the page's nav, header and footer are never a panel. */
export function findPanel(a: { n: number; ours: string[] }): PanelLook {
  const B = "data-ks-pb";
  const P = "data-ks-panel";
  document.querySelectorAll(`[${P}]`).forEach((e) => e.removeAttribute(P));
  const sq = (s: unknown) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const ours = a.ours.map(sq).filter((s) => s.length >= 4);
  const vis = (e: Element) => (e as HTMLElement).getClientRects().length > 0;
  const CTL = "button, a[href], [role=button], [role=tab], [role=menuitem], input[type=submit], input[type=button]";
  const holdsCtl = (e: Element) => Array.from(e.querySelectorAll(CTL)).some(vis);
  const FURNITURE = "nav, header, footer, [role=navigation], [role=tooltip], [role=status], [role=alert], [aria-live]";
  const furniture = (e: Element) =>
    !!e.closest(FURNITURE) ||
    (() => {
      for (let x: Element | null = e; x; x = x.parentElement) {
        if (/toast|snackbar|tooltip|notification/i.test(x.getAttribute("class") ?? "")) return true;
      }
      return false;
    })();
  const mine = document.querySelector(`[data-ks-row="${a.n}"]`);
  // a dialog is the runner's own business, unless the key list itself is in it (a settings view drawn as a dialog)
  const DIALOG = "[role=dialog], [role=alertdialog], dialog";
  const inDialog = (e: Element) => {
    const d = e.closest(DIALOG);
    return !!d && !(mine && d.contains(mine));
  };
  const rows = Array.from(document.querySelectorAll("[data-ks-row]"));
  const others = rows.filter((r) => r !== mine && !(mine && (r.contains(mine) || mine.contains(r))));
  /** inside another key's row, or holding one (or ours): never a panel */
  const tangled = (e: Element) =>
    others.some((r) => r.contains(e) || e.contains(r)) || (!!mine && e !== mine && e.contains(mine));
  const names = (e: Element) => {
    const t = sq((e as HTMLElement).innerText);
    return ours.some((w) => t.includes(w));
  };
  const text = (e: Element) => ((e as HTMLElement).innerText || "").slice(0, 5000);
  const done = (found: Element[], how: PanelLook["how"]): PanelLook => {
    if (found.length === 1) found[0].setAttribute(P, "");
    return { count: found.length, how, text: found.length === 1 ? text(found[0]) : "" };
  };

  // 1. inside our row: a new control there, and more controls than before the press (not one control drawn again)
  if (mine && vis(mine) && mine.hasAttribute(`${B}-ctls`)) {
    const fresh = Array.from(mine.querySelectorAll("*")).filter((e) => vis(e) && !e.hasAttribute(B));
    const now = Array.from(mine.querySelectorAll(CTL)).filter(vis).length;
    if (fresh.some((e) => e.matches(CTL) || holdsCtl(e)) && now > Number(mine.getAttribute(`${B}-ctls`))) {
      return done([mine], "row");
    }
  }

  // the new boxes the press drew: each new element whose parent was drawn before
  const fresh = Array.from(document.querySelectorAll("body *")).filter((e) => vis(e) && !e.hasAttribute(B));
  const isFresh = new Set<Element>(fresh);
  const roots = fresh.filter((e) =>
    !(e.parentElement && isFresh.has(e.parentElement)) && !furniture(e) && !inDialog(e) && !tangled(e) &&
    !e.querySelector("[data-ks-row]") && holdsCtl(e)
  );

  // 2. straight after our row (or after the box that holds only our row)
  if (mine) {
    const prev = (e: Element): Element | null => {
      const p = e.parentElement;
      if (!p) return null;
      const kids = Array.from(p.children);
      const i = kids.indexOf(e);
      return i > 0 ? kids[i - 1] : null;
    };
    const next = roots.filter((r) => {
      let x: Element | null = r;
      for (let up = 0; x && up < 3; up++) {
        const before = prev(x);
        if (before && (before === mine || (before.contains(mine) && !others.some((o) => before.contains(o))))) {
          return true;
        }
        x = x.parentElement;
        if (!x || others.some((o) => x!.contains(o))) break;
      }
      return false;
    });
    if (next.length) return done(next, "next");
  }

  // 3. a box that names our key, outside every key row (new, or a panel beside the list drawn again for our key)
  const named = Array.from(document.querySelectorAll("body *")).filter((e) =>
    vis(e) && !furniture(e) && !inDialog(e) && !tangled(e) && !(mine && mine.contains(e)) &&
    !e.querySelector("[data-ks-row]") &&
    names(e)
  );
  // the innermost boxes that name it, each grown to the largest box that still holds no key row
  const leaves = named.filter((e) => !named.some((o) => o !== e && e.contains(o)));
  const boxes: Element[] = [];
  for (const leaf of leaves.slice(0, 12)) {
    let el: Element = leaf;
    for (let up = 0; up < 12; up++) {
      const p = el.parentElement;
      if (!p || p.tagName === "BODY" || p.tagName === "HTML") break;
      if (p.querySelector("[data-ks-row]") || tangled(p) || furniture(p) || inDialog(p)) break;
      el = p;
    }
    if (!holdsCtl(el)) continue;
    if (!boxes.some((b) => b === el || b.contains(el))) {
      for (let i = boxes.length - 1; i >= 0; i--) if (el.contains(boxes[i])) boxes.splice(i, 1);
      boxes.push(el);
    }
  }
  return done(boxes, boxes.length ? "named" : null);
}

/** The judgement of one look at the key's page (both runners): where the next click is looked for, and why the page is not
 * clearly about our key (null: it is). `panel` is findPanel's answer (with revoke.panel), `w` pageWordsPage's. */
export function judgeHopPage(
  w: { body: string; dialog: string },
  panel: PanelLook | null,
  row: HopRow,
  rows: HopRow[],
  label: string,
): { why: string | null; scope: string } {
  const o = { label };
  if (!panel) return { why: aboutOurKey(w, row, rows, o), scope: w.dialog.trim() ? HOP_DIALOGS : "body" };
  const words = panel.count === 1 ? (panel.how === "next" ? `${row.text}\n${panel.text}` : panel.text) : "";
  if (w.dialog.trim()) {
    // a confirm over the panel: our key is named in the panel or the dialog, and the dialog names no other key
    return { why: aboutOurKey({ body: `${words}\n${w.dialog}`, dialog: w.dialog }, row, rows, o), scope: HOP_DIALOGS };
  }
  if (panel.count > 1) return { why: `${panel.count} panels could be our key's, not one`, scope: HOP_PANEL };
  if (panel.count === 0) return { why: "no panel for our key opened", scope: HOP_PANEL };
  return { why: aboutOurKey({ body: words, dialog: "" }, row, rows, o), scope: HOP_PANEL };
}
