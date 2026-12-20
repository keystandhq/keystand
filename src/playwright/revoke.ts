// A recipe's revoke through Playwright: find the one row that is OUR key, press its delete control, confirm, and prove the row
// is gone. The rules of the extension's revoke are kept:
//   * the row is pinned by what the page shows of our key (a masked display that fits the key, or the key's own name from the
//     recipe's revoke.rowText) and only a strong match acts; two candidate rows, or none, is "needs a human"
//   * every page is on the recipe's own https domains
//   * the click happens once, never retried; the revoke needs the caller's approval (revoke_approval)
//   * the key value is only used to compare with what the page shows; it is never printed
import { listPageOf } from "./rows.ts";
import { markNamed } from "./hopname.ts";
import { revokesMany } from "../core/patterns.ts";
import { declineBanners, type LayerPage } from "./layers.ts";
import { type How, matchRows, nameWhole, squash } from "../core/rows.ts";
import { expiredProof } from "../core/expire.ts";
import { renderRowText } from "../core/recipe/lint_v1.ts";
import { urlOn } from "../core/pyurl.ts";
import { rowStable } from "./rows.ts";
import { findKeyRow, nameDrawn } from "./row_finder.ts";
import { tagNamed } from "./name_of.ts";
import { captchaShown, needsLogin, type PwLocator, type PwPage } from "./run.ts";
import { cleanEmailConfirm } from "../core/recipe/email_confirm.ts";
import { type ChatClosePage, closeChatMessenger } from "./chat_close.ts";
import { openViaProblem } from "../core/recipe/open_via.ts";
import { findPanel, markPanelBefore } from "./panel_page.ts";
import { pressOpenVia } from "./open_via.ts";
import { type EmailConfirmUi, finishByEmail, type RevokeMail } from "./revoke_email.ts";
import type { PwPlan } from "./plan.ts";
import { type Proof, type ProofIds, watchRequests } from "./revoke_proof.ts";

export interface RevokeSpec {
  rowText?: string | null;
  rowButton?: string | string[] | null; // a one-item list is that name (the recipe format allows a list)
  rowButtonSelector?: string | null;
  menuItem?: string | string[] | null;
  confirmButton?: string | string[] | null; // several wordings: the first one the dialog shows
  confirmType?: string | null; // "{label}" / "{siteLabel}", or a word typed into the confirm dialog's one text field
  /** A site with no delete, only an expiry (WorkOS): the row control opens a dialog that names the key, `option` is picked
   * in its one dropdown, and the revoke counts only when the key itself stops working (opts.works). The row stays listed. */
  expire?: { option: string } | null;
  nativeConfirm?: string | null;
  /** text of the link that opens the key list when keysPage alone does not reach it (a per-account URL), or up to 3
   * such links pressed in order (engine 16) */
  openVia?: string | string[] | null;
  /** "page": the row's own link opens a page that asks, with one confirm button (MapTiler) */
  mode?: string | null;
  /** page mode: what the confirm page must say, a regular expression */
  confirmPageText?: string | null;
  /** CSS for the keys list itself, on a page that also names deleted keys elsewhere (WeatherAPI's activity log). The proof
   * reads only this element, which must be there after the reload */
  listSelector?: string | null;
  /** a site that keeps a revoked key's row (Luma, Runway): the word our own row shows once the key has ended. Our row,
   * pinned as for the revoke, must show it as a cell of its own and not say Active */
  goneStatus?: string | null;
  /** the confirm is drawn inside the key's own row instead of a dialog (Deepgram): confirmButton is looked for only in our
   * pinned row, among buttons that were not there before our press, and must be exactly one */
  inlineConfirm?: boolean | null;
  /** Deepgram only: its confirm is a fixed overlay with no dialog role that does not name the key. This is the sentence it
   * must show (see OVERLAY_CONFIRM) */
  overlayConfirm?: string | null;
  /** a revoke through several pages (searchapi): the control in OUR row that opens the key's own page or panel, then the
   * clicks made there in order (the last one confirms). Each is a label or one of text, textRe, selector. */
  rowOpen?: Hop | null;
  after?: { click: string | Hop }[] | null;
  /** engine 16: rowOpen opens a PANEL for our key (inside our row, straight after it, or beside the list: Instatus,
   * GoldRush), not a page of its own. The page is judged, and each `after` click looked for, inside that one panel (or in
   * a dialog our clicks opened); src/playwright/panel_page.ts finds it. Only with rowOpen + after. */
  panel?: boolean | null;
  /** the site finishes the delete only after an emailed confirmation ({from, kind: "link" | "code", subjectRe?, button?};
   * src/core/recipe/email_confirm.ts): after our one press the matching mail is read and acted on once (revoke_email.ts) */
  emailConfirm?: unknown;
}
/** `name` (recipe format 3's `icon:<name>`, src/playwright/hopname.ts): a control found by what it is called, for icon-only buttons. */
export type Hop = { text?: string; textRe?: string; selector?: string; name?: string };

export interface RevokeTarget {
  site: string;
  domains: string[];
  keysPage: string;
  loginPatterns?: string[];
  revoke: RevokeSpec;
}

/** "expire-set": only with opts.expireByCaller. The expiry dialog was confirmed; the caller, who has the key, still has to
 * prove it (core/expire.ts). Never a revoke by itself. */
/** "already-gone": the keys list loaded and no row looks like our key (an empty list too). "unverified": the delete was
 * pressed and confirmed, and the list never loaded again to prove it; `keystand check` settles it. */
export type RevokeStatus =
  | "revoked"
  | "expire-set"
  | "needs-human"
  | "needs-login"
  | "refused"
  | "error"
  | "already-gone"
  | "unverified"
  /** the confirm press made a DELETE that names another key (src/playwright/revoke_proof.ts): a person decides */
  | "wrong-key";
export interface RevokeResult {
  status: RevokeStatus;
  /** which evidence decided (revoke_proof.ts); "check" is the helper's, after this answer */
  proof?: Proof;
  reason?: string;
  matchedBy?: string;
  rows?: number;
  /** with "unverified": the delete was pressed and the site's emailed confirmation was not acted on (revoke_email.ts) */
  emailPending?: boolean;
}

export interface RevokeOpts {
  label: string;
  /** compared with the page's masked display, never printed */
  key: string;
  prefix?: string;
  /** the caller's yes (revoke_approval). Without it nothing is clicked. */
  approve?: (site: string, how: string) => Promise<boolean>;
  timeoutMs?: number;
  /** the raw HTTP status of the recipe's check with the key (null: no answer); needed by a revoke that is an expiry */
  works?: () => Promise<number | null>;
  /** the key is not here (the helper has it): press the expiry and hand the proof back as "expire-set" */
  expireByCaller?: boolean;
  /** the ledger's row identity (`keystand revoke`): it replaces matching by label and key. `label` is then the key's name on
   * the site ("" when the ledger has none) and `key` is "". */
  pin?: RowPin;
  /** the ledger's site id and the key's name: what a delete request must name to count as ours (revoke_proof.ts) */
  proofIds?: ProofIds;
  /** the sign-in mail readers, each only while its setting is on: for a recipe with `revoke.emailConfirm`. None = the
   * person's settings keep mail closed, and such a delete ends "pressed, not proven" (email-confirm-pending) */
  mail?: RevokeMail | null;
}

export interface Found {
  /** our one row, pinned, or null */
  row: PageRow | null;
  how: How;
  /** false only when nothing on the page is our row; true with row null = it is there and cannot be told apart */
  present: boolean;
}

export interface RowPin {
  /** the text the ledger finds the row by, when that is its identity */
  rowText: string | null;
  /** the row is chosen by the simple finder (src/core/rowfind.ts) */
  simple?: boolean;
  /** what the last strict look decided, when nothing was chosen: "none" = no row looks like our key */
  verdict?(): string | null;
  /** what the list responses said (src/playwright/listtrace.ts): ours = the site's list holds our key; absent = a list
   * without it; unseen = none was read. `settled` reads the answers already received first. */
  listVerdict?(): "ours" | "absent" | "unseen";
  listSettled?(): Promise<"ours" | "absent" | "unseen">;
  /** `strict`: before a press, every other fact the ledger has must agree too. Without it: is our row on this page? */
  find(page: PwPage, rows: PageRow[], strict: boolean): Promise<Found>;
  loggedOut(page: PwPage): Promise<boolean>;
}

const MASK_RE =
  /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}(?:\.{3}|…)?[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;

/** A row that says nothing but column headings. */
export const COLUMNS_RE =
  /^(?:(?:name|key|token|secret|api key|created(?: at| by| on)?|expires(?: at| on)?|expiration|last used(?: at)?|status|scopes?|permissions?|actions?|description|type|owner|id)(?:\s+|$))+$/i;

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

export interface PageRow {
  n: number;
  text: string;
  display: string | null;
}

/** Tags each candidate key row in the page with data-ks-row and returns their text and masked display. */
async function collectRows(
  page: PwPage,
  rowButton?: string | null,
  selector?: string | null,
  rowText?: string | null,
): Promise<PageRow[]> {
  // a keys page often reloads itself once as it settles (Daytona): look again, nothing has been pressed
  for (let t = 0;; t++) {
    try {
      return await readRows(page, rowButton, selector, rowText);
    } catch (e) {
      if (t >= 3 || !/context was destroyed|navigat/i.test(String((e as Error).message))) throw e;
      await page.waitForTimeout(1500);
    }
  }
}

/** The rows exactly as a revoke will see them (table rows, list items, or the boxes around the recipe's row button). */
export async function readRows(
  page: PwPage,
  rowButton?: string | null,
  selector?: string | null,
  rowText?: string | null,
): Promise<PageRow[]> {
  const raw = await page.evaluate(([button, selector, ours]: string[]) => {
    document.querySelectorAll("[data-ks-row]").forEach((e) => e.removeAttribute("data-ks-row"));
    const vis = (el: Element) => (el as HTMLElement).offsetParent !== null;
    // a header row is not a key's row; a row whose first cell is its own heading (<th>name</th><td>…) is one (Speechmatics)
    const header = (el: Element) => {
      if (el.querySelector("[role=columnheader], th[scope=col]")) return true;
      const th = el.querySelectorAll("th");
      return th.length > 0 && !(th.length === 1 && el.firstElementChild === th[0] && !!el.querySelector("td"));
    };
    const cands = Array.from(document.body.querySelectorAll("tbody > tr, [role=row], li")).filter((el) =>
      vis(el) && !header(el) && ((el as HTMLElement).innerText || "").trim() &&
      // a list of words inside a table row (a key's permissions, drawn as <li>s: Algolia) is that row's text, not a row
      !(el.tagName === "LI" && !el.querySelector("button, [role=button], a, [role=menuitem]") &&
        el.parentElement?.closest("tbody > tr, [role=row]"))
    );
    // A list built from plain divs has no row element (Convex). The row is the nearest box around one of the recipe's row
    // buttons that says anything besides the button. The button's own cell may say something too ("Created 2m ago
    // Delete") with the key's name one box further out: that wider box is the row only if it holds this one row button
    // AND our key's name is drawn on the same line as the button. Without the second rule a row of ours that has no
    // button would be joined with the next key's row, and that key's button pressed. A box that holds a second such
    // button is the list, never a row.
    // (a responsive page keeps its table in the DOM, hidden, and draws cards in a narrow window: only a shown row counts)
    if ((button || selector) && !Array.from(document.querySelectorAll("tbody > tr, [role=row]")).some(vis)) {
      let found: Element[] = [];
      if (selector) {
        try {
          found = Array.from(document.querySelectorAll(selector));
        } catch { /* a selector only Playwright reads */ }
      } else {
        found = Array.from(document.querySelectorAll("button, [role=button]")).filter((b) =>
          `${b.getAttribute("aria-label") ?? ""} ${(b as HTMLElement).innerText ?? ""}`.toLowerCase().includes(button)
        );
      }
      const shown = found.filter((b) => vis(b) && !b.closest("[role=dialog], [role=alertdialog], dialog"));
      // a row that is itself clickable (role=button on a div: Appwrite) says its button's word too: it is the row, not a
      // second row button
      const btns = shown.filter((b) =>
        b.tagName === "BUTTON" || b.getAttribute("role") !== "button" || !shown.some((o) => o !== b && b.contains(o))
      );
      const bare = (e: Element) => ((e as HTMLElement).innerText || "").replace(/\s+/g, "");
      const one = (e: Element) => btns.filter((x) => e.contains(x)).length === 1;
      const semantic = [...cands];
      for (const b of btns) {
        if (semantic.some((c) => c.contains(b))) continue;
        let el: Element | null = b.parentElement;
        while (el && el !== document.body && bare(el) === bare(b)) el = el.parentElement;
        if (!el || el === document.body || !one(el)) continue;
        if (ours && !bare(el).includes(ours)) {
          let wide: Element | null = el;
          while (wide && wide !== document.body && !bare(wide).includes(ours)) wide = wide.parentElement;
          if (wide && wide !== document.body && one(wide)) {
            const named = Array.from(wide.querySelectorAll("*")).filter((e) =>
              vis(e) && bare(e).includes(ours) && !Array.from(e.children).some((c) => bare(c).includes(ours))
            );
            const r = b.getBoundingClientRect();
            // or, on a card (name on top, buttons below), the button says whose it is: "Delete <our key's name>"
            // exactly: "Delete prod-key-2" contains "prod-key" and is another key's button
            const plain = (t: string) => t.replace(/["'“”‘’`\s]/g, "");
            const aria = plain(b.getAttribute("aria-label") ?? "").toLowerCase();
            const verbs = ["delete", "revoke", "remove"].flatMap((v) =>
              ["", "key", "apikey", "token", "apitoken", "accesstoken"].map((k) => v + k)
            );
            const says = verbs.some((v) => aria === v + plain(ours).toLowerCase());
            if (
              named.length === 1 &&
              (says ||
                named[0].getBoundingClientRect().top < r.bottom && named[0].getBoundingClientRect().bottom > r.top)
            ) el = wide;
          }
        }
        if (!cands.includes(el)) cands.push(el);
      }
    }
    const inner = cands.filter((el) => !cands.some((o) => o !== el && el.contains(o)));
    // innerText puts nothing between a name and an inline(-block) badge after it ("prod-key" + "Expires Soon" on Netlify
    // reads as one word, and then the name is not there whole). They are two words only when the page draws them apart:
    // same line, with a visible gap between the last letter of the one and the first letter of the other.
    const rowWords = (el: Element) => {
      let text = (el as HTMLElement).innerText;
      for (const badge of Array.from(el.querySelectorAll("*"))) {
        const prev = badge.previousSibling;
        if (!prev || prev.nodeType !== 3 || !vis(badge)) continue;
        if (!/^inline(-|$)/.test(getComputedStyle(badge).display)) continue;
        const before = prev.textContent ?? "";
        const said = (badge as HTMLElement).innerText;
        if (!/\S$/.test(before) || !/^\S/.test(said)) continue;
        const walk = document.createTreeWalker(badge, NodeFilter.SHOW_TEXT);
        let first = walk.nextNode();
        while (first && !first.textContent) first = walk.nextNode();
        if (!first) continue;
        const glyph = (n: Node, i: number) => {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          return r.getBoundingClientRect();
        };
        const a = glyph(prev, before.length - 1), b = glyph(first, 0);
        if (!(a.top < b.bottom && b.top < a.bottom && b.left - a.right >= 3)) continue;
        const word = before.match(/\S+$/)![0];
        const glued = text.split(word + said);
        if (glued.length === 2) text = glued.join(`${word} ${said}`);
      }
      return text;
    };
    return inner.map((el, n) => {
      el.setAttribute("data-ks-row", String(n));
      return rowWords(el).replace(/\s+/g, " ").trim().slice(0, 300);
    });
  }, [(rowButton ?? "").toLowerCase(), selector ?? "", squash(rowText ?? "")]);
  return raw.map((text, n) => ({
    n,
    text,
    display: (text.match(MASK_RE) ?? [])[0]?.replace(/\s*(?:key\s+)?ending\s+in\s*/i, "") ?? null,
  }));
}

const sel = (n: number) => `[data-ks-row="${n}"]`;
const byLabel = (name: string) => `button[aria-label*=${JSON.stringify(name)} i]`;

/** Which of the page's rows is our key, by its masked display or the recipe's row text. `strict`: before a press. */
export function findRow(
  rows: PageRow[],
  key: string,
  prefix: string,
  label: string,
  rowText: string | null,
  strict: boolean,
): Found {
  const [hit, how] = matchRows(rows.map((r) => ({ display: r.display, text: r.text })), key, prefix, label, rowText);
  // row text is a substring match: before a press, our label must be in that row whole, not as the start of another name
  if (
    strict && hit && rowText && label && how[0] === "label+key-suffix" &&
    squash(rowText).includes(squash(label)) &&
    !nameWhole(hit.text, label)
  ) return { row: null, how: ["row-text-longer-name", "none"], present: true };
  return {
    row: (hit && rows.find((r) => r.text === hit.text && r.display === hit.display)) || null,
    how,
    present: !!hit,
  };
}

/** One look at the reloaded keys list that no longer shows our row: does it prove the list itself came back (`drawn`), or
 * that it says it is empty (`empty`)? Neither is what a failed load looks like, and proves nothing. */
export async function goneLook(
  l: {
    pinned: boolean;
    overlay: boolean;
    goneStatus: boolean;
    ended: boolean;
    /** the other key rows, and the column headings, that were on the list before the press */
    others: string[];
    headers: string[];
    /** the rows on the list now */
    left: string[];
    emptyCanProve: boolean;
    /** the page is still the one our row was pressed on (origin and path): an empty page elsewhere is not the list */
    samePage?: boolean;
    /** what the list's own counter ("API keys 1") read with our row on it, before the press; null: it has none */
    countBefore?: number | null;
    text: string;
  },
  loading: () => Promise<boolean>,
): Promise<{ drawn: boolean; empty: boolean }> {
  const { others, headers, left } = l;
  // with no other row but the column headings, those are what says the list is back, once nothing is still loading.
  // An overlay confirm does not say which key it deletes: every other row that was here must still be here.
  const known = others.length ? others : headers;
  let drawn = l.overlay && others.length
    ? others.every((x) => left.includes(x))
    : !known.length || (left.some((x) => known.includes(x)) && (others.length > 0 || !await loading()));
  // deleting the last key takes the list's own furniture with it (Honeycomb): the list saying it has no keys is the list
  // for `keystand revoke`: no row matching ours is not proof unless the list drew. With other rows, one of them must
  // be back (an empty message is not enough). With none, zero rows is also what a failed list fetch looks like,
  // whatever headings or lack of a spinner: only our row seen ended (goneStatus) or a "no keys" message that was
  // not there before the press (emptyCanProve) proves it.
  if (l.pinned && !others.length) drawn = l.goneStatus && l.ended;
  // the one row beside ours may have been the column headings in words COLUMNS_RE doesn't know, and an empty list drops
  // them with the last key (Tavily): the keys list itself, at its own address, saying it is empty is the proof then.
  const onlyHeadings = !l.overlay && others.length === 1 && l.samePage === true &&
    !others.some((x) => left.includes(x));
  const empty = !drawn && l.emptyCanProve &&
    (!(l.overlay || l.pinned) || !others.length || onlyHeadings) &&
    (EMPTY_LIST_RE.test(l.text) || (l.samePage === true && EMPTY_LIST_MORE_RE.test(l.text)));
  // the data-table words ("No results." in a shadcn/TanStack table) are also what such a table shows while it fetches:
  // counted only on the keys list's own address, and only once nothing on the page is still loading
  const emptyTable = !drawn && !empty && l.emptyCanProve && l.samePage === true &&
    (!(l.overlay || l.pinned) || !others.length || onlyHeadings) &&
    EMPTY_TABLE_RE.test(l.text) && !await loading();
  // or the list counts itself and draws nothing when empty (Anthropic: "API keys 0" over a create button, no sentence):
  // the counter read 1 beside our row and reads 0 now, at the list's own address, with no other key's row before
  const counted = !drawn && !empty && !l.overlay && !l.goneStatus && !others.length && l.samePage === true &&
    l.countBefore === 1 && keyCount(l.text) === 0 && !await loading();
  return { drawn, empty: empty || counted || emptyTable };
}

/** The number a keys list's heading gives for itself ("API keys 3", also over two lines); null when there is none, or
 * several that disagree. */
export function keyCount(text: string): number | null {
  const found = new Set(
    [...text.matchAll(/^[ \t]*(?:api |access )?(?:keys|tokens)[ \t]*\n?[ \t]*(\d+)[ \t]*$/gim)].map((m) =>
      Number(m[1])
    ),
  );
  return found.size === 1 ? [...found][0] : null;
}

type DataResponse = {
  url(): string;
  status(): number;
  json(): Promise<unknown>;
  request(): { method(): string; resourceType(): string };
};

/** The keys list's own data, for the one case the page alone often cannot prove: ours was the only key, and the reloaded
 * list draws no row and no "no keys" line we know (Groq). `before()` notes where the page's own GETs gave a list whose
 * ONE element is our key, by its whole name. `emptied()` is true only when every such address has answered again since
 * the last `again()`, 200, with that same list present and empty. No answer, an error, an error body, a list that still
 * holds anything: false. It only reads what the page fetched; it sends nothing. */
function listData(page: unknown, domains: string[], name: string) {
  const p = page as {
    on?(ev: "response", fn: (r: DataResponse) => void): unknown;
    off?(ev: "response", fn: (r: DataResponse) => void): unknown;
  };
  let got: Array<{ url: string; body: Promise<unknown> }> = [];
  const on = (r: DataResponse) => {
    try {
      const q = r.request();
      if (q.method() !== "GET" || !["xhr", "fetch"].includes(q.resourceType())) return;
      if (r.status() !== 200 || !urlOn(r.url(), domains)) return;
      got.push({ url: r.url(), body: r.json().catch(() => undefined) });
    } catch { /* not a response that can be read */ }
  };
  const read = async (body: Promise<unknown>): Promise<unknown> => {
    let timer: number | undefined;
    return await Promise.race([body, new Promise<undefined>((ok) => timer = setTimeout(ok, 500))])
      .finally(() => clearTimeout(timer));
  };
  const holds = (v: unknown): boolean => v === name || (!!v && typeof v === "object" && Object.values(v).some(holds));
  let sources: Array<{ url: string; path: string[] }> = [];
  if (name && p.on) p.on("response", on);
  return {
    off: () => void p.off?.("response", on),
    again: () => void (got = []),
    async before(): Promise<void> {
      const found: typeof sources = [];
      let more = false;
      const walk = (v: unknown, url: string, path: string[]) => {
        if (!v || typeof v !== "object" || path.length > 8) return;
        if (Array.isArray(v) && v.some(holds)) {
          if (v.length === 1) found.push({ url, path });
          else more = true;
          return;
        }
        for (const [k, x] of Object.entries(v)) walk(x, url, [...path, k]);
      };
      const latest = new Map(got.map((g) => [g.url, g.body]));
      for (const [url, body] of latest) walk(await read(body), url, []);
      // our name in a list with other elements: ours may not be the only key, and this proves nothing
      sources = more ? [] : found;
    },
    async emptied(): Promise<boolean> {
      if (!sources.length) return false;
      for (const s of sources) {
        const last = got.filter((g) => g.url === s.url).at(-1);
        if (!last) return false;
        let v = await read(last.body);
        for (const k of s.path) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
        if (!Array.isArray(v) || v.length) return false;
      }
      return true;
    },
  };
}

/** An input whose effective type is text: no type, type=text, or a value the browser doesn't know and so treats as
 * text (Polar's `type="input"`). CSS sees only the attribute, so every other type a browser knows is excluded. */
const TEXT_INPUT = "input" + [
  "button",
  "checkbox",
  "color",
  "date",
  "datetime-local",
  "email",
  "file",
  "hidden",
  "image",
  "month",
  "number",
  "password",
  "radio",
  "range",
  "reset",
  "search",
  "submit",
  "tel",
  "time",
  "url",
  "week",
].map((t) => `:not([type=${t} i])`).join("");

/** One revoke. The confirm press's own network request is watched (memory only) and tags the answer with the evidence
 * that decided it (`proof`). */
export async function runRevoke(page: PwPage, t: RevokeTarget, o: RevokeOpts): Promise<RevokeResult> {
  const ids = o.proofIds;
  const watch = o.pin && ids && (ids.siteId || ids.label) ? watchRequests(page, ids, (u) => urlOn(u, t.domains)) : null;
  try {
    const r = await runRevokeInner(page, t, o, watch);
    if (r.status === "revoked" && !r.proof) r.proof = "list";
    if (r.status === "unverified") r.proof = "unverified";
    return r;
  } finally {
    watch?.off();
  }
}

async function runRevokeInner(
  page: PwPage,
  t: RevokeTarget,
  o: RevokeOpts,
  watch: ReturnType<typeof watchRequests> | null,
): Promise<RevokeResult> {
  const names = [t.revoke.rowButton ?? []].flat();
  if (names.length > 1) return { status: "needs-human", reason: "the recipe names several row buttons; one is needed" };
  // an emailed confirmation the runner could not act on is refused before anything is pressed
  if (t.revoke.emailConfirm != null && (!cleanEmailConfirm(t.revoke.emailConfirm, t.domains) || t.revoke.expire)) {
    return { status: "refused", reason: "the recipe's revoke.emailConfirm is not well formed; nothing was pressed" };
  }
  // a revoke through several pages: the control in our row that opens the key's own page, then the clicks made there
  const ro = t.revoke.rowOpen ? hopOf(t.revoke.rowOpen) : null;
  const hops = (t.revoke.after ?? []).map((a) => hopOf(a?.click));
  if (t.revoke.rowOpen || t.revoke.after) {
    const bad = !ro || !hops.length || hops.length > 4 || hops.some((h) => !h) ||
      [
        names[0],
        t.revoke.rowButtonSelector,
        t.revoke.menuItem,
        t.revoke.confirmButton,
        t.revoke.confirmType,
        t.revoke.mode,
        t.revoke.inlineConfirm,
        t.revoke.overlayConfirm,
        t.revoke.expire,
        t.revoke.goneStatus,
      ].some(
        Boolean,
      );
    if (bad) {
      return { status: "refused", reason: "the recipe's multi-page revoke is not well formed; nothing was pressed" };
    }
  }
  if (t.revoke.panel != null && t.revoke.panel !== false && (t.revoke.panel !== true || !ro)) {
    return {
      status: "refused",
      reason: "the recipe's revoke.panel goes only with rowOpen and after; nothing was pressed",
    };
  }
  const reOpen = ro?.textRe ? safeRe(ro.textRe) : null;
  if (ro?.textRe && !reOpen) {
    return { status: "refused", reason: "revoke.rowOpen.textRe is not a pattern; nothing was pressed" };
  }
  // the row control for a pattern is a button or a link whose name matches it
  const reCtl = (scope: PwLocator) =>
    scope.getByRole("button", { name: reOpen!, exact: false }).or(
      scope.getByRole("link", { name: reOpen!, exact: false }),
    );
  const nameOpen = ro?.name ?? null;
  const rv = {
    ...t.revoke,
    rowButton: ro ? ro.text ?? null : names[0] ?? null,
    rowButtonSelector: ro ? ro.selector ?? null : t.revoke.rowButtonSelector,
  };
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
  const pin = o.pin ?? null;
  // with a ledger pin: no confirm button was found after the press. The press may have been the delete itself, or the
  // confirm landed while the page tore down; only a stricter proof (below) can call that revoked.
  let confirmLost = false;
  // listening from before the first load, so the list's own request is seen while it still holds our key
  const data = pin && !rv.goneStatus && !rv.expire ? listData(page, t.domains, o.label) : null;
  try {
    if (!urlOn(t.keysPage, t.domains)) {
      return { status: "refused", reason: "the keys page is not on the recipe's own domains" };
    }
    if (rv.openVia != null && openViaProblem(rv.openVia) !== null) {
      return { status: "refused", reason: "the recipe's revoke.openVia is not well formed; nothing was pressed" };
    }
    if (rv.nativeConfirm != null && (expected.length < 4 || expected === "okay")) {
      return { status: "refused", reason: "the recipe's nativeConfirm text is too short to identify the prompt" };
    }
    if (!rv.rowButton && !rv.rowButtonSelector && !reOpen && !nameOpen) return need("the recipe names no row button");
    if ((rv.expire || rv.overlayConfirm || rv.inlineConfirm) && !o.label) {
      return need("this site's confirm is checked against the key's name, and there is none; nothing was pressed");
    }
    if (rv.expire && !o.expireByCaller) {
      // a 401 afterwards proves the expiry only if the key answered before
      if (!o.works) {
        return need("an expiry is proved by the key itself, which this run does not have; nothing was pressed");
      }
      const before = await o.works();
      if (before === null || before < 200 || before > 299) {
        return need("the key does not check as working now, so an expiry could not be proved; nothing was pressed");
      }
    }
    await page.goto(t.keysPage, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    if (needsLogin(page.url(), plan)) return { status: "needs-login", reason: "signed out" };
    if (!urlOn(page.url(), t.domains)) {
      return { status: "refused", reason: "the keys page sent us off the recipe's domains" };
    }

    if (rv.openVia) {
      // one link, or up to 3 pressed in order (engine 16); a single-page app draws the first seconds after the address
      // loads (Friendli). Navigation only: the words were refused above when delete-like.
      const ov = await pressOpenVia(page, rv.openVia, {
        wait: (ms) => page.waitForTimeout(ms),
        onDomain: (u) => urlOn(u, t.domains),
        firstWait: 12,
        beforeFirst: async () => {
          await page.waitForTimeout(1500);
          await closePromo(page);
        },
        settle: 2500,
      });
      if (!ov.ok && ov.why === "off-domain") {
        return { status: "refused", reason: "the key list link sent us off the recipe's domains" };
      }
    }
    // the key list loads late on some sites: wait for it to hold the same rows twice in a row. A menu's <li>s hold still
    // long before that, so when the row is found by its text, stable rows without it are waited on for up to 25 s
    const rowText = pin ? pin.rowText : renderRowText(rv.rowText, o.label, o.key);
    // A list this reader has no rows for (plain divs behind a stale row selector): the finder's row joins them as one
    // more candidate, and the ledger's identity decides about it as about any other. It is never a match by itself.
    let found = false;
    const collect = async () => {
      const read = await collectRows(page, rv.rowButton, rv.rowButtonSelector, pin ? pin.rowText ?? o.label : rowText);
      if (!pin || !o.label || !found) return read;
      return await withFoundRow(page, read, o.label);
    };
    const find = async (rows: PageRow[], strict: boolean): Promise<Found> => {
      if (pin) return await pin.find(page, rows, strict);
      return findRow(rows, o.key, o.prefix ?? "", o.label, rowText, strict);
    };
    const strong = (f: Found) => !!f.row && (f.how[1] === "strong" || f.how[1] === "certain");
    let rows: PageRow[] = [];
    // a row drawn before its words (a skeleton, "Loading...") is not a row yet: scoring it alone would call it the "only row"
    const blank = (r: PageRow) => !r.text.trim() || /^[\s.\u2026\u2022\-]*$|^loading\W*$/i.test(r.text.trim());
    let blanks = false;
    for (let i = 0, last = ""; i < (pin?.listVerdict?.() === "ours" ? 110 : 36); i++) {
      rows = await collect();
      blanks = !!pin?.simple && rows.some(blank);
      const sig = rows.map((r) => r.text).join("|");
      if (blanks) {
        // up to ~4 s for the words to come; looked at again every 300 ms
        if (i >= 13) break;
        last = sig;
        await page.waitForTimeout(300);
        continue;
      }
      const ours = pin
        ? rows.length > 0 && sig === last && (pin.simple || (await pin.find(page, rows, false)).present)
        : !rowText || rows.some((r) => squash(r.text).includes(squash(rowText)));
      if (rows.length && sig === last && (ours || i >= 35)) break;
      // the simple finder looks every 300 ms: about 18 s for the list to draw before it says it did not (algolia, 1.0.45: 8 s was too short on a loaded machine)
      // the site's own list answer holds our key: the row is coming, wait up to ~30 s for it (not "the list did not load")
      if (!rows.length && i >= (pin?.simple ? (pin.listVerdict?.() === "ours" ? 99 : 60) : 13)) break;
      last = sig;
      await page.waitForTimeout(pin?.simple ? 300 : 700);
    }
    if (blanks) return need("the keys list is still loading; nothing was pressed");
    if (pin && await pin.loggedOut(page)) return { status: "needs-login", reason: "signed out" };
    if (pin && o.label && !strong(await find(rows, false)) && (await findKeyRow(page, o.label)).ok) {
      found = true;
      rows = await collect();
    }
    if (pin?.simple && !rows.length) {
      // the list answers decide first (docs/revoke-simple.md): a list without our key is the key gone; one with it is a
      // row that has not drawn; none seen falls back to the words below
      const lv = await pin.listSettled?.();
      if (lv === "absent") {
        return { status: "already-gone", reason: "the site's list holds no key of ours", matchedBy: "list-response" };
      }
      if (lv === "ours") return need("the key is on the site's list but its row did not draw; nothing was pressed");
      // an empty list says so in words: our key is already gone. A list that drew nothing is not that.
      if (await listDrawnEmpty(page)) return { status: "already-gone", reason: "the keys list is empty" };
      return need("the key list did not load");
    }
    if (!rows.length) return need("the key list did not load");

    let first = await find(rows, true);
    if (pin?.simple && !strong(first) && pin.verdict?.() === "none" && (await pin.listSettled?.()) === "ours") {
      // the site's list holds our key and the page shows other rows: the row draws late. Nothing is pressed meanwhile.
      for (let w = 0; w < 25 && !strong(first); w++) {
        await page.waitForTimeout(1000);
        rows = await collect();
        if (rows.length) first = await find(rows, true);
      }
      if (!strong(first) && pin.verdict?.() === "none") {
        return need("the key is on the site's list but no row shows it; nothing was pressed");
      }
    }
    const how = first.how;
    if (pin?.simple && !strong(first) && pin.verdict?.() === "none" && (await pin.listSettled?.()) === "absent") {
      return {
        status: "already-gone",
        reason: "the site's list holds no key of ours",
        rows: rows.length,
        matchedBy: "list-response",
      };
    }
    if (pin?.simple && !strong(first) && pin.verdict?.() === "none") {
      // no row looks like our key: gone, if this is the keys list and it is drawn (a row with the recipe's control, or the
      // list says it is empty); twice, a beat apart
      // a row whose words a masker blanked ("[KEY...") proves nothing: never "gone" from text we could not read
      if (rows.some((r) => /\[KEY/.test(r.text))) return need("a row's words were masked; nothing was pressed");
      if (
        await listDrawn(page, rv, rows, true) &&
        (await page.waitForTimeout(1500), await listDrawn(page, rv, await collect(), true))
      ) {
        return {
          status: "already-gone",
          reason: "no row on the loaded keys list looks like our key",
          rows: rows.length,
        };
      }
      return need("the key list did not load, and no row looks like our key; nothing was pressed");
    }
    if (!strong(first)) {
      return {
        status: "needs-human",
        reason: `cannot pin the key to one row (${how[0]}, ${how[1]})`,
        rows: rows.length,
      };
    }
    let row = first.row!;
    const how2 = `${how[0]} (${how[1]})`;
    if (!(await (o.approve ?? (() => Promise.resolve(false)))(t.site, how2))) {
      return { status: "refused", reason: "revoke was not approved", matchedBy: how2 };
    }

    // 1. the row's own control. A list that draws itself again (a late reload, a ticking "1m ago") drops the tag the row
    // was found by: while the row shows no control, find and pin it again by the same rule. Nothing is pressed meanwhile.
    for (let t = 0; t < 4; t++) {
      const within = page.locator(sel(row.n));
      if (nameOpen) await markNamed(page, sel(row.n), nameOpen, `r${row.n}`);
      const probe = nameOpen
        ? page.locator(`[data-ks-name-hit="r${row.n}"]`)
        : reOpen
        ? reCtl(within)
        : rv.rowButtonSelector
        ? within.locator(rv.rowButtonSelector)
        : within.getByRole("button", { name: rv.rowButton!, exact: false }).or(
          within.getByRole("link", { name: rv.rowButton!, exact: false }),
        ).or(within.locator(byLabel(rv.rowButton!)));
      if (await probe.count().catch(() => 0)) break;
      await page.waitForTimeout(1500);
      rows = await collect();
      const again = await find(rows, true);
      if (strong(again)) row = again.row!;
    }
    const inRow = page.locator(sel(row.n));
    // a row control that is only drawn under the pointer (Replicate's trash icon)
    if (pin) {
      const h = inRow as unknown as { hover?(o: { timeout: number }): Promise<void> };
      await h.hover?.({ timeout: 2000 }).catch(() => {});
    }
    let btn: PwLocator;
    if (nameOpen) {
      // a control found by its name in OUR row: exactly one, else nothing is pressed
      const n = await markNamed(page, sel(row.n), nameOpen, `r${row.n}`);
      if (n !== 1) return need(`${n} controls named ${nameOpen} in the row, not one`);
      btn = page.locator(`[data-ks-name-hit="r${row.n}"]`);
    } else if (reOpen) {
      const b = reCtl(inRow);
      if ((await b.count()) !== 1) {
        const f = await controlByFinder(page, row.n, o.label, false) ??
          ((await b.count()) === 0 ? await controlByName(page, row.n, [reOpen!.source], false, true) : null);
        if (!f) return need(`${await b.count()} controls match the recipe's rowOpen in the row, not one`);
        btn = f;
      } else btn = b;
    } else if (rv.rowButtonSelector) {
      btn = inRow.locator(rv.rowButtonSelector);
      let byFinder: PwLocator | null = null;
      if ((await btn.count()) !== 1) {
        byFinder = await controlByFinder(page, row.n, o.label, !!rv.menuItem) ??
          ((await btn.count()) === 0 ? await controlByName(page, row.n, [rv.rowButton ?? ""], !!rv.menuItem) : null);
        if (!byFinder) return need(`the row button selector matched ${await btn.count()} elements, not one`);
        btn = byFinder;
      }
      if (rv.rowButton && !byFinder) {
        let name = `${await btn.innerText().catch(() => "")} ${
          await btn.getAttribute("aria-label").catch(() => "") ??
            ""
        }`;
        // an icon button with no text and no aria-label is named by its title, as the accessible name is (Railway)
        if (!squash(name)) name = await btn.getAttribute("title").catch(() => "") ?? "";
        if (!squash(name).toLowerCase().includes(squash(rv.rowButton).toLowerCase())) {
          return need("the element the selector found does not carry the recipe's row button label");
        }
      }
    } else {
      // by role first; a control the page has hidden from the accessibility tree is still found by its own aria-label
      const b = inRow.getByRole("button", { name: rv.rowButton!, exact: false }).or(
        inRow.getByRole("link", { name: rv.rowButton!, exact: false }),
      ).or(inRow.locator(byLabel(rv.rowButton!)));
      if ((await b.count()) !== 1) {
        const f = await controlByFinder(page, row.n, o.label, !!rv.menuItem) ??
          ((await b.count()) === 0 ? await controlByName(page, row.n, [rv.rowButton ?? ""], !!rv.menuItem) : null);
        if (!f) return need(`${await b.count()} controls named ${rv.rowButton} in the row, not one`);
        btn = f;
      } else btn = b;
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
      if (!await tb.click({ trial: true, timeout: 2000 }).then(() => true, () => false)) await closePromo(page);
    }
    // a consent banner can lie over the row's menu or the confirm (Airtable): declined, never accepted, before anything is pressed
    await declineBanners(page as unknown as LayerPage);
    // the last look before the press: a list that drew itself again while we waited (for the yes, for the overlay) may
    // have put another key into the element we tagged
    const now = await collect();
    const nowFound = await find(now, true);
    const nowRow = nowFound.row;
    if (!nowRow || (pin && !strong(nowFound)) || nowRow.n !== row.n || nowRow.display !== row.display) {
      return need("the key's row changed before the click; nothing was pressed");
    }
    // the address our row is on, which openVia may have led to (Friendli: it carries the team's id): the proof loads this
    const listUrl = rv.openVia ? (page.url() || t.keysPage) : t.keysPage;
    // what is on the list besides our row, to know the list again when it is loaded for the proof
    // (column headings drawn as a plain row are not one: an empty list often drops them, Upstash)
    // Only rows of the keys list itself count: a menu's <li>s are drawn whether or not the list loaded. None, with a
    // ledger pin, leaves the proof to the list saying it is empty or to its own data.
    const inList = await rowsOfSameList(page, row.n);
    let beside = now.filter((r) => r.n !== row.n && inList.includes(r.n));
    // without a pin no rows at all is itself taken as drawn (goneLook), so dropping every row here would loosen it
    if (!pin && !beside.length) beside = now.filter((r) => r.n !== row.n);
    const others = beside.filter((r) => !COLUMNS_RE.test(r.text.trim())).map((r) => rowStable(r.text));
    const headers = beside.filter((r) => COLUMNS_RE.test(r.text.trim())).map((r) => rowStable(r.text));
    // "the list says it is empty" can prove anything only if ours was the last key (no other row had the row control) and
    // the page did not already say so beside our row (another section's "No Configuration Keys")
    const beforeText = await bodyText(page);
    let emptyCanProve = !EMPTY_LIST_RE.test(beforeText) && !EMPTY_LIST_MORE_RE.test(beforeText);
    const countBefore = keyCount(beforeText);
    let alone = true;
    for (const r of now) {
      if (r.n === row.n || !alone) continue;
      const w = page.locator(sel(r.n));
      if (nameOpen) await markNamed(page, sel(r.n), nameOpen, `r${r.n}`);
      const c = nameOpen
        ? page.locator(`[data-ks-name-hit="r${r.n}"]`)
        : reOpen
        ? reCtl(w)
        : rv.rowButtonSelector
        ? w.locator(rv.rowButtonSelector)
        : w.getByRole("button", { name: rv.rowButton!, exact: false }).or(
          w.getByRole("link", { name: rv.rowButton!, exact: false }),
        ).or(w.locator(byLabel(rv.rowButton!)));
      if (await c.count()) emptyCanProve = alone = false;
    }
    if (alone) await data?.before();
    // an open Intercom messenger over the rows (Currents, a new account) is closed by its own launcher before our press
    await closeChatMessenger(page as unknown as ChatClosePage);
    const pressedOn = listPageOf(page.url());
    if (await pressRevokesMany(btn)) {
      return { status: "refused", reason: "the row control revokes more than one key; nothing was pressed" };
    }
    // the key table our row is in, when it has an id: after the delete the key's name is looked for there, not in the
    // whole page (WeatherAPI's activity log beside the table says "key deleted (<name>)")
    const listId = String(
      await page.evaluate((n: number) => {
        const t = document.querySelector(`[data-ks-row="${n}"]`)?.closest("table, [role=table], [role=grid]");
        return t?.id ?? "";
      }, row.n).catch(() => "") ?? "",
    );
    // mail for an emailed confirmation (revoke.emailConfirm) must be newer than this: our press comes right after
    const pressedAt = Date.now();
    if (rv.mode === "page") {
      const stop = await revokeOnPage(page, t, plan, btn, row, now, o);
      if (stop) return { ...stop, matchedBy: how2 };
    } else if (ro) {
      const stop = await revokeMultiPage(page, t, plan, btn, row, now, o, hops as Hop[]);
      if (stop) return { ...stop, matchedBy: how2 };
    } else {
      await markDialogs(page);
      if (rv.overlayConfirm) {
        if (!overlayAllowed(t.site, t.domains, rv)) {
          return { status: "refused", reason: "an overlay confirm is Deepgram's alone; nothing was pressed" };
        }
        await pinInline(page, row.n);
        if ((await overlayConfirmIn(page, o.label)).open) {
          return { status: "refused", reason: "the confirm was already open before our press; nothing was pressed" };
        }
      }
      if (rv.inlineConfirm) await pinInline(page, row.n);
      if (rv.menuItem) {
        // a menu that opens on hover (Kimi) is open from the trial click's hover: let it close, or its items are marked
        // as already drawn and never taken for what our press opened
        const mouse = (page as unknown as { mouse?: { move(x: number, y: number): Promise<void> } }).mouse;
        if (mouse) {
          await mouse.move(1, 1);
          await page.waitForTimeout(1200);
        }
        await markShown(page);
      }
      await btn.click({ timeout: 15000 });
      await page.waitForTimeout(400);
      if (!urlOn(page.url(), t.domains)) {
        return {
          status: "refused",
          reason: "the row control sent us off the recipe's domains; nothing more was pressed",
        };
      }

      // 2. a menu item, if the control opens a menu
      if (rv.menuItem) {
        // several wordings are alternatives, in order (Axiom: "Delete token", then "Delete"), never one joined name
        const visible: PwLocator[] = [];
        for (const name of [rv.menuItem].flat()) {
          const mi = page.getByRole("menuitem", { name, exact: false }).or(
            page.getByRole("button", { name, exact: false }),
          ).or(page.getByText(name, { exact: true }));
          for (let i = 0, n = await mi.count(); i < Math.min(n, 6); i++) {
            // only what our press opened: never a control of the same name that was already on the page
            if (
              await mi.nth(i).isVisible().catch(() => false) &&
              (await mi.nth(i).getAttribute(SHOWN).catch(() => "")) === null
            ) visible.push(mi.nth(i));
          }
          if (visible.length) break;
        }
        if (!visible.length) {
          return {
            status: "error",
            reason: `the menu item ${rv.menuItem} did not appear (the row control was pressed once)`,
          };
        }
        if (await pressRevokesMany(visible[0])) {
          return {
            status: "refused",
            reason: "the menu item revokes more than one key; it was not pressed (the row control was pressed once)",
          };
        }
        await visible[0].click({ timeout: 15000 });
        await page.waitForTimeout(400);
      }

      if (!urlOn(page.url(), t.domains)) {
        return { status: "refused", reason: "the revoke's tab left the recipe's domains; nothing was confirmed" };
      }
      // 3. the confirm dialog: it must not be about another key. Then type the name if asked, and press its button
      if (!rv.inlineConfirm && !rv.overlayConfirm && (rv.confirmType || rv.confirmButton || rv.expire)) {
        if (o.label) await adoptPlainModal(page, o.label);
        const wrong = await dialogNamesAnother(page, row.n);
        if (wrong) {
          return {
            status: "refused",
            reason: `the confirm dialog shows ${wrong}; nothing was confirmed (the row control was pressed once)`,
            matchedBy: how2,
          };
        }
      }
      if (rv.expire) {
        const dlg = page.locator(NEW_DIALOG.split(",").map((d) => `${d}:visible`).join(", "));
        const words = await dlg.count() === 1
          ? await (dlg as unknown as { innerText(): Promise<string> }).innerText()
          : "";
        if (!new RegExp(`(^|[^\\w-])${o.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w-]|$)`).test(words)) {
          return {
            status: "refused",
            reason: "the expiry dialog does not name our key; nothing was confirmed (the row control was pressed once)",
            matchedBy: how2,
          };
        }
        const box = dlg.locator("[role=combobox]");
        if (await box.count() !== 1) {
          return {
            status: "error",
            reason: "the expiry dialog has no single dropdown; nothing was confirmed",
            matchedBy: how2,
          };
        }
        await box.click({ timeout: 15000 });
        const opt = page.getByRole("option", { name: rv.expire.option, exact: true });
        await opt.click({ timeout: 15000 });
        await page.waitForTimeout(400);
      }
      if (rv.confirmType) {
        // {siteLabel} is the name the site shows for the key; here the row was found by our label, so it is the same words
        const typed = rv.confirmType === "{label}" || rv.confirmType === "{siteLabel}" ? o.label : rv.confirmType;
        const field = page.locator(
          // shown ones only: a site can keep its create dialog, fields and all, hidden in the page (Algolia)
          NEW_DIALOG.split(",").map((d) => `${d} ${TEXT_INPUT}:visible`).join(", "),
        );
        if ((await field.count()) !== 1) {
          return {
            status: "error",
            reason:
              "the confirm dialog has no single text field to type the name into (the row control was pressed once)",
          };
        }
        await field.fill(typed, { timeout: 15000 });
      }
      if (rv.overlayConfirm) {
        let found = await overlayConfirmIn(page, o.label);
        for (let w = 0; !found.open && w < 10; w++) {
          await page.waitForTimeout(500);
          found = await overlayConfirmIn(page, o.label);
        }
        if (!found.ok) {
          return {
            status: "refused",
            reason: `${found.why}; nothing was confirmed (the row control was pressed once)`,
          };
        }
        await page.locator("[data-ks-overlay]").click({ timeout: 15000 });
      } else if (rv.confirmButton && rv.inlineConfirm) {
        const names = [rv.confirmButton].flat();
        let found = await inlineConfirmIn(page, names, o.label, row.display);
        for (let w = 0; found.inRow === 0 && w < 10; w++) {
          await page.waitForTimeout(500);
          found = await inlineConfirmIn(page, names, o.label, row.display);
        }
        const pressed = "nothing was confirmed (the row control was pressed once)";
        if (!found.ours) {
          return { status: "refused", reason: `our key's row is no longer the row we pressed; ${pressed}` };
        }
        if (found.inRow > 1) {
          return {
            status: "refused",
            reason: `${found.inRow} confirm buttons appeared in our row, not one; ${pressed}`,
          };
        }
        if (found.inRow !== 1) {
          return {
            status: "error",
            reason: `no confirm button appeared in our key's row${
              found.outside ? ` (${found.outside} appeared outside it, not pressed)` : ""
            }; ${pressed}`,
          };
        }
        const b = page.locator("[data-ks-inline]");
        if ((await b.count()) !== 1 || await pressRevokesMany(b)) {
          return { status: "refused", reason: `the confirm button in our row could not be told apart; ${pressed}` };
        }
        await b.click({ timeout: 15000 });
      } else if (rv.confirmButton) {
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
        const found = !!target && await target.isVisible().catch(() => false);
        if (!found && (!pin || rv.expire)) {
          return { status: "error", reason: `no ${rv.confirmButton} button (the row control was pressed once)` };
        }
        if (!found) confirmLost = true;
        else if (await pressRevokesMany(target!)) {
          return {
            status: "refused",
            reason:
              "the confirm button revokes more than one key; nothing was confirmed (the row control was pressed once)",
          };
        } else await target!.click({ timeout: 15000 });
      }
    }

    // 4. proof: the page no longer shows our row
    await page.waitForTimeout(1500);
    if ((answer as string) === "other") {
      return {
        status: "error",
        reason: "a native prompt that is not the recipe's was cancelled; nothing was confirmed",
      };
    }
    // The site finishes the delete only after an emailed confirmation (revoke.emailConfirm, decided 2026-12-19): the one
    // matching mail is read and acted on once (revoke_email.ts); then the proof below, as for any delete. Not acted on =
    // pressed and not proven: the stores are kept and `keystand check` settles it.
    if (rv.emailConfirm != null) {
      const end = await finishByEmail(emailUi(page), rv.emailConfirm, {
        domains: t.domains,
        pressedAt,
        mail: o.mail ?? null,
      });
      if (!end.done) return { status: "unverified", reason: end.reason, emailPending: true, matchedBy: how2 };
    }
    // some lists drop the row a few seconds after the confirm (Clerk): look for up to 15 s before calling it still there
    if (rv.expire) {
      if (o.expireByCaller) return { status: "expire-set", matchedBy: how2 };
      if (await expiredProof(o.works!, (ms) => page.waitForTimeout(ms))) return { status: "revoked", matchedBy: how2 };
      return {
        status: "error",
        reason: "the expiry was set but the key has not stopped working, so it is not proven revoked",
        matchedBy: how2,
      };
    }
    let after = await collect();
    let ended = false;
    const there = async () => {
      ended = false;
      const f = await find(after, false);
      if (
        f.row && rv.goneStatus && f.how[1] === "strong" &&
        await rowSaysGone(page, f.row.n, rv.goneStatus)
      ) {
        ended = true;
        return false;
      }
      // a row only the finder could see is gone only when our name is no longer drawn either
      return f.present || (found && await nameDrawn(page, o.label));
    };
    let still = await there();
    for (let w = 0; still && w < 9; w++) {
      await page.waitForTimeout(1500);
      after = await collect();
      still = await there();
    }
    // A list that redraws only on a reload (Edgee, 1.0.46: its delete only refreshes the route, and the live list in our
    // tab kept the row; a fresh load showed the key gone): with the simple finder the reloaded list below is the proof
    // (c), and it still fails when our row is on it. Nothing is pressed again.
    if (still && !pin?.simple) {
      return { status: "error", reason: "the row is still on the page after the confirm", matchedBy: how2 };
    }

    if (pin?.simple) {
      // Evidence (a): the confirm press's own request. A 2xx naming our id or name is the server saying it deleted our key:
      // no reload to wait for (revoke_proof.ts). A DELETE that named another key stops here. The helper still checks the key.
      const said = watch?.verdict() ?? "none";
      if (said === "wrong-key") {
        return {
          status: "wrong-key",
          reason: "the delete request named a different key than ours; a person must look",
          matchedBy: how2,
        };
      }
      // with an emailed confirmation the press's own request only asked for the delete: it proves nothing
      if (said === "ok" && rv.emailConfirm == null) {
        return { status: "revoked", proof: "request", matchedBy: how2, rows: after.length };
      }
      // Verify: load the list again. Gone = our row is no longer on it and the list is drawn (other rows, the empty list,
      // "No API keys", a loaded table without our row). A list that never comes back is "could not verify", not a
      // failed delete: `keystand check` settles it.
      // First, the list as it stands now: the confirm is closed and the row is gone from the live list. Kept as a fallback
      // for a reload that cannot bring the list back; the reload is still the proof when it can.
      let liveGone = false;
      if (await listBack(page, rv, after, others, headers)) {
        await page.waitForTimeout(1200);
        after = await collect();
        // a site that keeps a revoked key's row (goneStatus): our row missing from a look is no proof, only our row seen
        // ended is (the same rule the reload loop below keeps); without it a half-drawn list answered "revoked"
        liveGone = !await there() && (!rv.goneStatus || ended) && await listBack(page, rv, after, others, headers);
      }
      data?.again();
      await reachList(page, rv, listUrl, t.domains);
      let clean = 0, stale = 0, back = false;
      for (let i = 0; i < 16; i++) {
        await page.waitForTimeout(1200);
        if (!urlOn(page.url(), t.domains) || needsLogin(page.url(), plan)) break;
        after = await collect();
        still = await there();
        if (still) {
          clean = 0;
          if (++stale >= 10) {
            return { status: "error", reason: "the row is still on the keys list after a reload", matchedBy: how2 };
          }
          if (stale % 5 === 0) await reachList(page, rv, listUrl, t.domains);
          continue;
        }
        if (rv.goneStatus && !ended) {
          clean = 0;
          continue;
        }
        // or the page's own data came back without it (the only key, a list whose empty state has no words we know)
        const drawn = await listBack(page, rv, after, others, headers) || (!!data && await data.emptied());
        back = back || drawn;
        clean = drawn ? clean + 1 : 0;
        if (clean >= 2) return { status: "revoked", matchedBy: how2, rows: after.length };
      }
      if (liveGone) return { status: "revoked", matchedBy: how2, rows: after.length };
      return {
        status: "unverified",
        reason: "the keys list did not load again, so the delete could not be verified",
        matchedBy: how2,
      };
    }

    // A row that left the page proves nothing yet: a spinner, a sign-in page and a list that dropped it before the
    // server answered all look the same. Load the keys list again: it must come back, on the recipe's domains, signed
    // in, without our row for several looks in a row.
    data?.again();
    await reachList(page, rv, listUrl, t.domains);
    // Some sites serve the list from a cache for a while after a delete (WeatherAPI): our row still there is loaded again
    // every few looks, for longer. Only the list is loaded again; nothing is pressed twice.
    let clean = 0, seen = false, stale = 0;
    for (let i = 0; i < (stale ? 40 : 20); i++) {
      await page.waitForTimeout(1200);
      if (!urlOn(page.url(), t.domains) || needsLogin(page.url(), plan)) {
        return {
          status: "error",
          reason: "the keys list could not be loaded again to prove the key is gone (signed out)",
        };
      }
      after = await collect();
      still = await there();
      const text = await bodyText(page);
      let listText = listId ? await listTextOf(page, listId) : null;
      if (rv.listSelector) {
        listText =
          await (page as unknown as { evaluate(f: (s: string) => string | null, s: string): Promise<string | null> })
            .evaluate((s: string) => {
              const all = document.querySelectorAll<HTMLElement>(s);
              return all.length === 1 ? all[0].innerText : null;
            }, rv.listSelector).catch(() => null);
        // the recipe's list is not on the page: that is no proof the key is gone
        if (listText === null) {
          clean = 0;
          continue;
        }
      }
      // our row saying it has ended still shows our name: that one showing is not the key
      const said = rowText ? squash(listText ?? text).split(squash(rowText)).length - 1 : 0;
      if (still || said > (ended ? 1 : 0)) {
        seen = true;
        clean = 0;
        if (++stale % 6 === 0) {
          data?.again();
          await reachList(page, rv, listUrl, t.domains);
        }
        continue;
      }
      seen = false;
      // a site that keeps a revoked key's row: success only when our row was seen saying it has ended. Our row missing
      // from this look (a list half drawn, another page of it) is no proof.
      if (rv.goneStatus && !ended) {
        clean = 0;
        continue;
      }
      const { drawn, empty } = await goneLook({
        pinned: !!pin,
        overlay: !!rv.overlayConfirm,
        goneStatus: !!rv.goneStatus,
        ended,
        others,
        headers,
        left: after.map((r) => rowStable(r.text)),
        emptyCanProve,
        samePage: listPageOf(page.url()) === pressedOn,
        countBefore,
        text: listText ?? text,
      }, () => stillLoading(page));
      // or the list's own data came back without it: the only key, on a list whose empty state we have no words for
      const served = !drawn && !empty && !!data && await data.emptied();
      clean = text.trim() && (drawn || empty || served) ? clean + 1 : 0;
      // with no other row to know the list by, it is given longer to draw our row if it is going to
      if (clean >= (others.length && !empty && !served ? 2 : 5)) {
        return { status: "revoked", matchedBy: how2, rows: after.length };
      }
    }
    if (confirmLost) {
      return {
        status: "error",
        reason: "The confirm answered nothing after the press, and the keys list doesn't prove the row is gone",
        matchedBy: how2,
      };
    }
    return {
      status: "error",
      reason: seen
        ? "the row is still on the keys list after a reload"
        : "the keys list did not load again after the confirm, so the key is not proven gone",
      matchedBy: how2,
    };
  } catch (e) {
    return { status: "error", reason: String((e as Error).message ?? e) };
  } finally {
    if (listening) dp.off("dialog", onDialog);
    data?.off();
  }
}

/** What an emailed confirmation asks of the page (revoke_email.ts): the code field and its button only in a dialog that
 * opened after our press, the link's button on the page it opened. */
export function emailUi(page: PwPage, dialogs: string = NEW_DIALOG): EmailConfirmUi {
  const dlg = page.locator(dialogs);
  return {
    url: () => page.url(),
    goto: async (u) => {
      await page.goto(u, { waitUntil: "domcontentloaded", timeout: 30000 });
    },
    wait: (ms) => page.waitForTimeout(ms),
    captcha: () => captchaShown(page),
    codeFields: () => page.locator(dialogs.split(",").map((d) => `${d} ${TEXT_INPUT}:visible`).join(", ")),
    dialogButtons: (name) => dlg.getByRole("button", { name, exact: false }),
    pageButtons: (name) => page.getByRole("button", { name, exact: false }),
  };
}

/** The numbers of the tagged rows that are in the same list as row `ours`: for an <li> the same <ul>/<ol>, for a table or
 * grid row the same table or grid, and between div boxes (each found around a row button) any box that is not an <li>. */
async function rowsOfSameList(page: PwPage, ours: number): Promise<number[]> {
  return await page.evaluate((n: number) => {
    const rows = Array.from(document.querySelectorAll("[data-ks-row]"));
    const mine = rows.find((r) => r.getAttribute("data-ks-row") === String(n));
    if (!mine) return [];
    const kind = (e: Element) => e.tagName === "LI" ? "li" : e.matches("tr, [role=row]") ? "row" : "box";
    const list = (e: Element) =>
      (kind(e) === "row" ? e.closest("table, [role=table], [role=grid], [role=treegrid]") : null) ?? e.parentElement;
    return rows.filter((r) => kind(r) === kind(mine) && (kind(r) === "box" || list(r) === list(mine)))
      .map((r) => Number(r.getAttribute("data-ks-row")));
  }, ours).catch(() => [] as number[]);
}

/** The text of the one shown element with this id, or null (gone, hidden, several): then the whole page is read. */
async function listTextOf(page: PwPage, id: string): Promise<string | null> {
  return await page.evaluate((id: string) => {
    const all = Array.from(document.querySelectorAll("[id]")).filter((e) => e.id === id);
    const el = all.length === 1 ? all[0] as HTMLElement : null;
    return el && el.offsetParent !== null && el.innerText.trim() ? el.innerText : null;
  }, id).catch(() => null) as string | null;
}

/** revoke.mode "page": nothing is pressed in the row. The address is the pinned row's own link, opened in this tab; the page
 * it opens must say what the recipe expects, show our key (its value, our name or our row's mask) and nothing of another
 * row's, and hold exactly one confirm button inside a form. That button is pressed once. null = it was pressed (the
 * gone-check decides what happened); a result = stopped with nothing pressed. */
async function revokeOnPage(
  page: PwPage,
  t: RevokeTarget,
  plan: PwPlan,
  link: PwLocator,
  row: PageRow,
  rows: PageRow[],
  o: RevokeOpts,
): Promise<RevokeResult | null> {
  const rv = t.revoke;
  const no = (reason: string): RevokeResult => ({ status: "refused", reason: `${reason}; nothing was pressed` });
  const words = [rv.confirmButton ?? []].flat();
  if (!words.length || !rv.confirmPageText) return no("a page revoke needs confirmButton and confirmPageText");
  const href = await link.getAttribute("href").catch(() => null);
  if (!href) return no("the row's control is not a link to a confirm page");
  let url: URL;
  try {
    url = new URL(href, page.url());
  } catch {
    return no("the row's link is not an address");
  }
  if (url.protocol !== "https:" || !urlOn(url.href, t.domains)) return no("the row's link is off the recipe's domains");
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  if (!urlOn(page.url(), t.domains) || needsLogin(page.url(), plan)) {
    return no("the confirm page did not open signed in");
  }
  const p = page as unknown as {
    evaluate<T, A>(f: (a: A) => T, a: A): Promise<T>;
  };
  const seen = await p.evaluate((words: string[]) => {
    document.querySelectorAll("[data-ks-confirm]").forEach((e) => e.removeAttribute("data-ks-confirm"));
    const want = words.map((w) => w.toLowerCase());
    const found = Array.from(document.querySelectorAll<HTMLElement>("button, input[type=submit], [role=button]"))
      .filter((e) =>
        e.getClientRects().length > 0 && !e.closest("a, nav, header, footer, [role=navigation]") &&
        !!e.closest("form") &&
        want.includes(
          ((e as HTMLInputElement).value || e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ")
            .trim()
            .toLowerCase(),
        )
      );
    if (found.length === 1) found[0].setAttribute("data-ks-confirm", "");
    return { text: document.body?.innerText ?? "", buttons: found.length };
  }, words);
  let asks = false;
  try {
    asks = new RegExp(rv.confirmPageText, "i").test(seen.text);
  } catch { /* a pattern that is not one matches nothing */ }
  if (!asks) return no("the confirm page does not say what the recipe expects");
  const masks: string[] = seen.text.match(MASK_RE) ?? [];
  // or a key-shaped id that our row shows, no other row does, and the row's own link carries. Any other long word (an
  // owner's email, a timestamp) says nothing about which key the page is about
  let address = url.href;
  try {
    address = decodeURIComponent(address);
  } catch { /* compared as it is */ }
  const parts = new Set(address.split(/[/?#&=]+/));
  const own = row.text.split(/\s+/).filter((w) =>
    /^[\w.-]{16,}$/.test(w) && !/^\d{4}-\d{2}-\d{2}/.test(w) && parts.has(w) &&
    !rows.some((r) => r.n !== row.n && r.text.includes(w))
  );
  const ours = own.some((w) => seen.text.split(/\s+/).includes(w)) ||
    (o.key.length >= 16 && seen.text.includes(o.key)) || (!!o.label && showsName(seen.text, o.label)) ||
    (!!row.display && masks.includes(row.display));
  if (!ours) return no("the confirm page does not show our key");
  // a word of another row that our row doesn't have and that is a name's length: the page is about that key too
  const words6 = (x: string) => x.split(/\s+/).filter((w) => w.length >= 6);
  const said = new Set(words6(seen.text));
  const mine = new Set(words6(row.text));
  for (const r of rows) {
    if (r.n === row.n) continue;
    if (
      (r.display && r.display !== row.display && seen.text.includes(r.display)) ||
      words6(r.text).some((w) => !mine.has(w) && said.has(w))
    ) return no("the confirm page shows another row's name or key");
  }
  if (seen.buttons !== 1) return no(`${seen.buttons} confirm buttons on the confirm page, not one`);
  const target = page.locator("[data-ks-confirm]");
  if (await pressRevokesMany(target)) return no("the confirm button revokes more than one key");
  // pressed once. An answer lost while the page tears down is not repeated: the keys list says whether it worked.
  await target.click({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  return null;
}

/** One hop of a multi-page revoke as {text|textRe|selector}: a bare string is a label. Null when it is neither. */
function hopOf(v: unknown): Hop | null {
  if (typeof v === "string" && v.trim()) return { text: v };
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const ks = Object.keys(v);
  const o = v as Record<string, unknown>;
  return ks.length === 1 && ["text", "textRe", "selector", "name"].includes(ks[0]) && typeof o[ks[0]] === "string" &&
      o[ks[0]]
    ? { [ks[0]]: o[ks[0]] } as Hop
    : null;
}
function safeRe(src: string): RegExp | null {
  try {
    return new RegExp(src, "i");
  } catch {
    return null;
  }
}

const DIALOGS = "[role=dialog], [role=alertdialog], dialog[open]";
/** The panel our rowOpen press opened (revoke.panel; tagged by findPanel in src/playwright/panel_page.ts). */
const PANEL = "[data-ks-panel]";

/** What our key's own page (or panel) says, and what a dialog over it says. */
async function pageWords(page: PwPage): Promise<{ body: string; dialog: string }> {
  const p = page as unknown as { evaluate<T, A>(f: (a: A) => T, a: A): Promise<T> };
  return await p.evaluate((dlg: string) => {
    const shown = Array.from(document.querySelectorAll<HTMLElement>(dlg)).filter((d) => d.getClientRects().length > 0);
    return {
      body: document.body?.innerText ?? "",
      dialog: shown.map((d) => d.innerText || "").join("\n"),
    };
  }, DIALOGS);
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
  row: PageRow,
  rows: PageRow[],
  o: Pick<RevokeOpts, "label">,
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

/** The one visible control a hop names, among buttons, links, menu items and tabs, inside `where` (the open dialog when
 * there is one; with revoke.panel, the panel our press opened; else the page). */
async function hopControl(page: PwPage, h: Hop, where: string): Promise<{ el: PwLocator | null; n: number }> {
  const scope = page.locator(where);
  let cand: PwLocator;
  if (h.name) {
    const n = await markNamed(page, where, h.name, "hop");
    if (n !== 1) return { el: null, n };
    return { el: page.locator('[data-ks-name-hit="hop"]'), n: 1 };
  }
  if (h.selector) cand = scope.locator(h.selector);
  else {
    const name: string | RegExp = h.textRe ? new RegExp(h.textRe, "i") : h.text!;
    const exact = !h.textRe;
    cand = scope.getByRole("button", { name, exact }).or(scope.getByRole("link", { name, exact })).or(
      scope.getByRole("menuitem", { name, exact }),
    );
    // a panel's own tabs (GoldRush's Details tab), only where the recipe said the clicks are inside a panel
    if (where === PANEL) cand = cand.or(scope.getByRole("tab", { name, exact }));
  }
  const vis: PwLocator[] = [];
  for (let i = 0, n = Math.min(await cand.count(), 8); i < n; i++) {
    if (await cand.nth(i).isVisible().catch(() => false)) vis.push(cand.nth(i));
  }
  return { el: vis.length === 1 ? vis[0] : null, n: vis.length };
}

/** A revoke through several pages. Our row was found and approved by the usual rules. Its `rowOpen` control is pressed once;
 * then, for each of the recipe's `after` clicks in order, the page (or the dialog over it) must still be about our key and no
 * other, and the click's one control must be there. Nothing is retried. The last click is the confirm; null means all were made
 * and the caller proves the key gone by reloading the keys list. */
async function revokeMultiPage(
  page: PwPage,
  t: RevokeTarget,
  plan: PwPlan,
  open: PwLocator,
  row: PageRow,
  rows: PageRow[],
  o: RevokeOpts,
  hops: Hop[],
): Promise<RevokeResult | null> {
  let pressed = 0;
  const said = () =>
    pressed ? ` (${pressed} click${pressed === 1 ? "" : "s"} made so far; none more)` : "; nothing was pressed";
  const refuse = (reason: string): RevokeResult => ({ status: "refused", reason: reason + said() });
  const off = () => !urlOn(page.url(), t.domains) || needsLogin(page.url(), plan);
  if (await pressRevokesMany(open)) return refuse("the row control revokes more than one key");
  const usePanel = t.revoke.panel === true;
  const ev = page as unknown as { evaluate<T, A>(f: (a: A) => T, a: A): Promise<T> };
  // revoke.panel: everything drawn before the press is marked, so the panel the press draws is known as ours
  if (usePanel && !(await ev.evaluate(markPanelBefore, row.n).catch(() => false))) {
    return refuse("our key's row left the page before the press");
  }
  await markDialogs(page);
  await open.click({ timeout: 15000 });
  pressed++;
  await page.waitForTimeout(1500);
  /** Is what is shown about our key and no other, and where the next click is looked for. Without revoke.panel: the
   * whole page (or the dialog over it). With it: a dialog our clicks opened, else the one panel our press opened. */
  const judge = async (): Promise<{ why: string | null; scope: string }> => {
    const w = await pageWords(page);
    if (!usePanel) return { why: aboutOurKey(w, row, rows, o), scope: w.dialog.trim() ? DIALOGS : "body" };
    const ours = [o.label, row.display ?? ""].filter(Boolean);
    const p = await ev.evaluate(findPanel, { n: row.n, ours }).catch(() => ({ count: 0, how: null, text: "" }));
    const words = p.count === 1 ? (p.how === "next" ? `${row.text}\n${p.text}` : p.text) : "";
    if (w.dialog.trim()) {
      // a confirm over the panel: our key is named in the panel or the dialog, and the dialog names no other key
      return { why: aboutOurKey({ body: `${words}\n${w.dialog}`, dialog: w.dialog }, row, rows, o), scope: DIALOGS };
    }
    if (p.count > 1) return { why: `${p.count} panels could be our key's, not one`, scope: PANEL };
    if (p.count === 0) return { why: "no panel for our key opened", scope: PANEL };
    return { why: aboutOurKey({ body: words, dialog: "" }, row, rows, o), scope: PANEL };
  };
  for (let i = 0; i < hops.length; i++) {
    if (off()) return refuse("the key's page left the recipe's domains or signed out");
    let seen = await judge();
    // a page that draws its words late: looked at again for a few seconds, nothing pressed meanwhile
    for (let w = 0; seen.why && w < 6; w++) {
      await page.waitForTimeout(700);
      seen = await judge();
    }
    if (seen.why) return refuse(seen.why);
    const { el, n } = await hopControl(page, hops[i], seen.scope);
    if (!el) {
      return {
        status: "error",
        reason: n
          ? `${n} controls match step ${i + 1} on the key's page, not one${said()}`
          : `no control for step ${i + 1} on the key's page${said()}`,
      };
    }
    if (await pressRevokesMany(el)) return refuse(`step ${i + 1} revokes more than one key`);
    await el.click({ timeout: 15000 });
    pressed++;
    await page.waitForTimeout(1200);
  }
  if (off()) return refuse("the revoke's page left the recipe's domains or signed out; nothing was confirmed");
  return null;
}

async function stillLoading(page: PwPage): Promise<boolean> {
  const p = page as unknown as { evaluate(f: () => boolean): Promise<boolean> };
  return await p.evaluate(() =>
    /\bloading\b/i.test(document.body?.innerText ?? "") ||
    Array.from(
      document.querySelectorAll<HTMLElement>(
        "[aria-busy=true], [role=progressbar], [class*=spinner i], [class*=skeleton i]:not(button):not(a[href]):not([role=button]), [class*=loading i]",
      ),
    ).some((e) => e.getClientRects().length > 0)
  ).catch(() => true);
}

async function bodyText(page: PwPage): Promise<string> {
  const p = page as unknown as { evaluate(f: () => string): Promise<string> };
  return await p.evaluate(() => document.body?.innerText ?? "").catch(() => "");
}

/** `read`, plus the row the finder sees for `label` when none of them is it. */
async function withFoundRow(page: PwPage, read: PageRow[], label: string): Promise<PageRow[]> {
  if (!(await findKeyRow(page, label)).ok) return read;
  const text = await (page as unknown as {
    evaluate(f: (n: number) => string | null, n: number): Promise<string | null>;
  }).evaluate((n: number) => {
    const row = document.querySelector<HTMLElement>("[data-ks-found-row]");
    if (!row) return null;
    const rows = Array.from(document.querySelectorAll("[data-ks-row]"));
    if (rows.some((r) => r === row || r.contains(row) || row.contains(r))) return null;
    row.setAttribute("data-ks-row", String(n));
    return row.innerText.replace(/\s+/g, " ").trim().slice(0, 300);
  }, read.length).catch(() => null);
  if (!text) return read;
  return [...read, {
    n: read.length,
    text,
    display: (text.match(MASK_RE) ?? [])[0]?.replace(/\s*(?:key\s+)?ending\s+in\s*/i, "") ?? null,
  }];
}

/** The finder's control, only when its row is the row already pinned as ours (data-ks-row=n). A control that only opens
 * something (a menu, an unnamed icon) is taken only when the recipe then names the menu item. */
async function controlByFinder(page: PwPage, n: number, label: string, menu: boolean): Promise<PwLocator | null> {
  const f = await findKeyRow(page, label);
  if (!f.ok || (f.kind !== "delete" && !menu)) return null;
  const same = await (page as unknown as { evaluate(f: (n: number) => boolean, n: number): Promise<boolean> })
    .evaluate((n: number) => {
      const mine = document.querySelector(`[data-ks-row="${n}"]`);
      const row = document.querySelector("[data-ks-found-row]");
      const ctl = document.querySelector("[data-ks-found-ctl]");
      if (!mine || !row || !ctl || !mine.contains(ctl)) return false;
      return mine === row || mine.contains(row) || row.contains(mine);
    }, n).catch(() => false);
  return same ? page.locator("[data-ks-found-ctl]") : null;
}

/** Last resort, only where the recipe's own row control matched nothing: the one control in OUR row whose name (nameOf: text,
 * aria-label, icon alt, svg title, href, test id, class) carries the recipe's words, or a delete (menu) word. Exactly one,
 * or none. The identity checks of the revoke still decide whether that row may be touched. */
async function controlByName(
  page: PwPage,
  n: number,
  words: string[],
  menu = false,
  raw = false,
): Promise<PwLocator | null> {
  const given = words.map((w) => raw ? w : squash(w)).filter(Boolean).map((w) =>
    raw ? w : w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  const kind = menu ? "more|actions?|options|menu" : "delete|revoke|remove|trash|bin";
  const re = new RegExp(`\\b(${[...given, kind].join("|")})\\b`, "i");
  return (await tagNamed(page, { scope: sel(n), re })) === 1 ? page.locator("[data-ks-named-ctl]") : null;
}

/** What a newly opened confirm dialog says that belongs to another row of the list: that row's name, or a masked key
 * that isn't our row's. null = nothing of another key's (most dialogs name no key at all). */
async function dialogNamesAnother(page: unknown, ours: number): Promise<string | null> {
  const p = page as { evaluate<T>(f: (a: [string, number]) => T, a: [string, number]): Promise<T> };
  return await p.evaluate(([sel, ours]: [string, number]) => {
    const dialogs = Array.from(document.querySelectorAll(sel)).filter((d) => d.getBoundingClientRect().width);
    const said = dialogs.map((d) => (d as HTMLElement).innerText || "").join("\n");
    if (!said.trim()) return null;
    const lines = (e: Element) =>
      ((e as HTMLElement).innerText || "").split(/[\n\t]+/).map((x) => x.trim()).filter(Boolean);
    const rows = Array.from(document.querySelectorAll("[data-ks-row]"));
    const mine = rows.find((r) => r.getAttribute("data-ks-row") === String(ours));
    if (!mine) return null;
    const mineText = (mine as HTMLElement).innerText;
    const has = (name: string) =>
      new RegExp(`(^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w-]|$)`).test(said);
    for (const r of rows) {
      if (r === mine) continue;
      // a menu entry is not a key row (AgentMail's sidebar "Apps", in a dialog that says "Apps using this key stop
      // working"): an <li> outside our row's list that is one link and nothing else
      const link = r.querySelectorAll("a[href]");
      if (
        r.tagName === "LI" && r.parentElement !== mine.parentElement && link.length === 1 &&
        !r.querySelector("button, [role=button], input") &&
        lines(r).join(" ") === lines(link[0]).join(" ")
      ) continue;
      const name = lines(r)[0] ?? "";
      if (name.length < 4 || mineText.includes(name)) continue;
      if (/^(api ?)?(keys?|tokens?|default|name|delete|revoke|remove|active|never|created)$/i.test(name)) continue;
      if (has(name)) return "another key's name";
    }
    // A masked key is ours when every visible end (first 4 / last 4 characters) is in our row, whatever the dots or
    // bullets between them look like. With no other key row on the page the only candidate is ours.
    const masks = said.match(/[\w-]*(?:[•*…·]{3,}|\.{3,})[\w-]+/g) ?? [];
    const others = rows.filter((r) => {
      if (r === mine) return false;
      const link = r.querySelectorAll("a[href]");
      return !(r.tagName === "LI" && r.parentElement !== mine.parentElement && link.length === 1 &&
        !r.querySelector("button, [role=button], input") && lines(r).join(" ") === lines(link[0]).join(" "));
    });
    if (!others.length) return null;
    const ends = (m: string) => {
      const [a, b] = m.split(/[•*…·.]{3,}/);
      return [(a ?? "").slice(0, 4), (b ?? "").slice(-4)].filter(Boolean);
    };
    if (masks.some((m) => !ends(m).every((f) => mineText.includes(f)))) {
      return "a masked key whose mask fragments differ";
    }
    return null;
  }, [NEW_DIALOG, ours] as [string, number]).catch(() => null);
}

const OLD = "data-ks-dialog-before";
const SHOWN = "data-ks-shown-before";

/** Before a row control that opens a menu is pressed: mark everything already drawn, so only what the press opens can be
 * taken for the menu item. */
async function markShown(page: unknown): Promise<void> {
  const p = page as { evaluate(f: (a: string) => void, a: string): Promise<unknown> };
  await p.evaluate((attr: string) => {
    for (const e of document.querySelectorAll("body *")) {
      e.removeAttribute(attr);
      const drawn = e.getClientRects().length > 0 &&
        (e as HTMLElement).checkVisibility?.({ opacityProperty: true, visibilityProperty: true } as never) !== false;
      if (drawn) e.setAttribute(attr, "");
    }
  }, SHOWN);
}
const NEW_DIALOG = [
  `[role=dialog]:not([${OLD}])`,
  `[role=alertdialog]:not([${OLD}])`,
  `dialog[open]:not([${OLD}])`,
  // Angular Material's dialog element, which can carry no role (Google AI Studio)
  `mat-dialog-container:not([${OLD}])`,
].join(",");

/** A confirm drawn as a plain modal box with no dialog role (OrcaRouter). It counts as the dialog that opened only if no
 * dialog with a role did, it was not shown before the press, it floats over the page, it names our key whole, and it is
 * the only such box. Otherwise nothing is marked and no confirm button is found. */
async function adoptPlainModal(page: unknown, label: string): Promise<void> {
  const p = page as { evaluate?: (f: (a: string[]) => void, a: string[]) => Promise<unknown> };
  await p.evaluate?.(([attr, fresh, label]: string[]) => {
    const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    if (Array.from(document.querySelectorAll(fresh)).some(shown)) return;
    const esc = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const whole = new RegExp(`(^|[^\\p{L}\\p{N}_-])${esc}($|[^\\p{L}\\p{N}_-])`, "u");
    const floats = (e: Element | null) => {
      for (; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).position === "fixed") return true;
      return false;
    };
    const boxes = Array.from(document.querySelectorAll("[class*=modal i]")).filter((e) =>
      shown(e) && !e.hasAttribute(attr) && floats(e) && !e.closest("[data-ks-row]") &&
      !e.querySelector("[data-ks-row]") && whole.test((e as HTMLElement).innerText || "")
    );
    const outer = boxes.filter((e) => !boxes.some((o) => o !== e && o.contains(e)));
    if (outer.length === 1) outer[0].setAttribute("role", "alertdialog");
  }, [OLD, NEW_DIALOG, label]).catch(() => {});
}

/** A promo or welcome modal over the page (Friendli: "add a payment method to get credit") is closed with its own
 * "Skip for now" / "Maybe later" / "Not now", when there is exactly one such button. Nothing else in it is pressed. */
async function closePromo(page: PwPage): Promise<void> {
  const p = page as unknown as {
    getByRole?: (r: string, o: { name: RegExp }) => {
      count(): Promise<number>;
      first(): { click(o: { timeout: number }): Promise<void> };
    };
  };
  const b = p.getByRole?.("button", { name: /^(skip for now|maybe later|not now)$/i });
  if (b && await b.count().catch(() => 0) === 1) {
    await b.first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(1200);
  }
}

/** A keys list that says it is empty, as a line of its own: "No Ingest API Keys", "No tokens yet". */
const EMPTY_LIST_RE =
  /^[ \t]*no (?!access to\b|permission)([\w-]+ ){0,3}(api |access )?(keys|tokens)( (yet|found|to display|created|configured|exist|added( yet)?|available|here( yet)?|for this (organi[sz]ation|workspace|project|team|account)))?[.!]?[ \t]*$/im;

/** The other ways a keys list says it is empty: "You have no API key yet." (Mistral), and either form followed by one
 * more sentence that invites making a key ('No API keys found. Click "Create API key" above to create a new key.',
 * Tavily). The sentence must start with that invitation and say nothing of an error: "No API keys found. Failed to load"
 * is a list that did not load. Counted only on the keys list's own address. */
const EMPTY_LIST_MORE_RE =
  /^[ \t]*(?:you have no|you don['’]t have any|no) (?!access to\b|permission)(?:[\w-]+ ){0,3}(?:api |access )?(?:keys?|tokens?)(?: (?:yet|found|to display|created|configured|exist|added(?: yet)?|available|here(?: yet)?|for this (?:organi[sz]ation|workspace|project|team|account)))?[.!]?(?:[ \t]+(?:click|create|generate|add)\b(?![^\n]*\b(?:error|fail\w*|unable|could ?n[o'’]t|try again|retry)\b)[^\n]*)?[ \t]*$/im;

/** An empty keys table in the words of a data table or of a first-time page: "No results." (ElevenLabs, Voyage), "You
 * haven't created any API keys." Only a whole line, nothing of an error beside it, on the list's own address, and not
 * while anything is loading (goneLook). */
const EMPTY_TABLE_RE =
  /^[ \t]*(?:no results?(?: found)?|nothing (?:here|to show|to display)(?: yet)?|(?:you (?:haven['’]t|have not) (?:created|added|generated|made) any|get started by (?:creating|adding|generating)(?: your (?:first|own))?(?: an?)?) (?:[\w-]+ ){0,2}(?:keys?|tokens?)(?: yet)?)[.!]?[ \t]*$/im;

/** Our row (data-ks-row=n) shows `status` as the whole text of one shown element, and nowhere says Active. A menu button
 * the row keeps after the key has ended (Runway's "Options for <name>") is not evidence either way. */
async function rowSaysGone(page: unknown, n: number, status: string): Promise<boolean> {
  const p = page as { evaluate(f: (a: string[]) => boolean, a: string[]): Promise<boolean> };
  return await p.evaluate(([n, status]: string[]) => {
    const row = document.querySelector(`[data-ks-row="${n}"]`);
    if (!row) return false;
    const shown = (e: Element) => e.getClientRects().length > 0;
    const want = status.trim().toLowerCase();
    const says = Array.from(row.querySelectorAll("*")).filter((e) =>
      shown(e) && (e.textContent ?? "").trim().toLowerCase() === want
      // the innermost element that says it: a badge often holds a dot beside the word (Runway)
    ).filter((e, _i, all) => !all.some((x) => x !== e && e.contains(x)));
    return says.length === 1 && !/\bactive\b/i.test((row as HTMLElement).innerText);
  }, [String(n), status]).catch(() => false);
}

/** Before the row button is pressed: keep hold of our row's element, and note every control already on the page. */
async function pinInline(page: unknown, n: number): Promise<void> {
  const p = page as { evaluate(f: (n: number) => void, n: number): Promise<unknown> };
  await p.evaluate((n: number) => {
    document.querySelectorAll("[data-ks-pin]").forEach((e) => e.removeAttribute("data-ks-pin"));
    document.querySelectorAll("button, [role=button], input[type=submit]").forEach((e) =>
      e.setAttribute("data-ks-before", "")
    );
    document.querySelector(`[data-ks-row="${n}"]`)?.setAttribute("data-ks-pin", "");
  }, n);
}

/** After the press: the shown, enabled buttons named exactly like the recipe's confirm that were not there before. `ours`
 * is false unless the pinned element is still in the page and still shows our key's name or masked display. The one
 * button in our row is tagged data-ks-inline; with any other count nothing is tagged. */
function inlineConfirmIn(
  page: unknown,
  names: string[],
  label: string,
  display: string | null,
): Promise<{ ours: boolean; inRow: number; outside: number }> {
  const p = page as {
    evaluate(
      f: (a: [string[], string, string]) => { ours: boolean; inRow: number; outside: number },
      a: [string[], string, string],
    ): Promise<{ ours: boolean; inRow: number; outside: number }>;
  };
  return p.evaluate(([names, label, display]: [string[], string, string]) => {
    document.querySelectorAll("[data-ks-inline]").forEach((e) => e.removeAttribute("data-ks-inline"));
    const sq = (s: string) => s.replace(/\s+/g, " ").trim();
    const row = document.querySelector<HTMLElement>("[data-ks-pin]");
    const text = row ? sq(row.innerText) : "";
    const ours = !!row && ((!!label && text.includes(label)) || (!!display && text.includes(sq(display))));
    const want = names.map((x) => sq(x).toLowerCase());
    const fresh = Array.from(document.querySelectorAll<HTMLButtonElement>("button, [role=button], input[type=submit]"))
      .filter((b) =>
        !b.hasAttribute("data-ks-before") && b.getClientRects().length > 0 && !b.disabled &&
        b.getAttribute("aria-disabled") !== "true" &&
        want.includes(sq(b.innerText || b.getAttribute("aria-label") || b.value || "").toLowerCase())
      );
    const mine = ours ? fresh.filter((b) => row!.contains(b)) : [];
    if (mine.length === 1) mine[0].setAttribute("data-ks-inline", "");
    return { ours, inRow: mine.length, outside: fresh.length - mine.length };
  }, [names, label, display ?? ""]);
}

/** The one confirm that may be pressed outside a dialog and outside the row (decided by the user 2026-12-17). */
const OVERLAY_CONFIRM = {
  site: "deepgram",
  domain: "deepgram.com",
  sentence: "Delete this API key? This will remove access for all apps and integrations that use this key.",
  button: "Delete key",
};

function overlayAllowed(site: string, domains: string[], rv: { [k: string]: unknown }): boolean {
  return site === OVERLAY_CONFIRM.site && rv.overlayConfirm === OVERLAY_CONFIRM.sentence &&
    rv.confirmButton === OVERLAY_CONFIRM.button && domains.length > 0 &&
    domains.every((d) => d === OVERLAY_CONFIRM.domain || d.endsWith(`.${OVERLAY_CONFIRM.domain}`));
}

/** Is Deepgram's confirm on the page, and may its button be pressed? `open`: the sentence is shown at all. `ok`: it is
 * in one fixed box with no dialog role and no row in it, our pinned row still shows our name, and there is exactly one
 * "Delete key" button on the page, inside that box, that was not there before our press (tagged data-ks-overlay). */
function overlayConfirmIn(page: unknown, label: string): Promise<{ open: boolean; ok: boolean; why: string }> {
  const p = page as {
    evaluate(
      f: (a: string[]) => { open: boolean; ok: boolean; why: string },
      a: string[],
    ): Promise<{ open: boolean; ok: boolean; why: string }>;
  };
  return p.evaluate(([sentence, button, label]: string[]) => {
    document.querySelectorAll("[data-ks-overlay]").forEach((e) => e.removeAttribute("data-ks-overlay"));
    const sq = (s: string) => s.replace(/\s+/g, " ").trim();
    const no = (why: string, open = true) => ({ open, ok: false, why });
    if (!sq(document.body.innerText).includes(sentence)) return no("the confirm's sentence is not on the page", false);
    const shown = (e: Element) => e.getClientRects().length > 0;
    const all = Array.from(document.querySelectorAll<HTMLButtonElement>("button, [role=button], input[type=submit]"))
      .filter((b) => shown(b) && sq(b.innerText || b.getAttribute("aria-label") || b.value || "") === button);
    if (all.length !== 1) return no(`${all.length} ${button} buttons are on the page, not one`);
    const b = all[0];
    if (b.hasAttribute("data-ks-before") || b.disabled) return no(`the ${button} button was there before our press`);
    let box: HTMLElement | null = b.parentElement;
    while (box && getComputedStyle(box).position !== "fixed") box = box.parentElement;
    if (!box || !sq(box.innerText).includes(sentence)) {
      return no(`the ${button} button is not in an overlay with that sentence`);
    }
    if (
      box.closest("[role=dialog], [role=alertdialog], [aria-modal=true], dialog") ||
      box.querySelector("[data-ks-pin], tr")
    ) {
      return no("the overlay is not the plain box the recipe describes");
    }
    const row = document.querySelector<HTMLElement>("[data-ks-pin]");
    if (!row || !sq(row.innerText).includes(label)) return no("our key's row is no longer the row we pressed");
    b.setAttribute("data-ks-overlay", "");
    return { open: true, ok: true, why: "" };
  }, [OVERLAY_CONFIRM.sentence, OVERLAY_CONFIRM.button, label]);
}

async function markDialogs(page: unknown): Promise<void> {
  const p = page as { evaluate?: (f: (a: string) => void, a: string) => Promise<unknown> };
  await p.evaluate?.((attr: string) => {
    for (
      const d of document.querySelectorAll(
        "[role=dialog], [role=alertdialog], dialog[open], mat-dialog-container, [class*=modal i]",
      )
    ) {
      const r = d.getBoundingClientRect();
      if (r.width && r.height) d.setAttribute(attr, "");
    }
  }, OLD);
}

async function pressRevokesMany(el: PwLocator): Promise<boolean> {
  const labels = [await el.innerText().catch(() => ""), await el.getAttribute("aria-label").catch(() => "")];
  return labels.some(revokesMany);
}

/** A row whose whole text is the list's empty message ("No keys added yet" in a colspan cell) is not a key's row. */
export const isEmptyMessage = (text: string): boolean =>
  text.trim().length <= 120 && (EMPTY_LIST_RE.test(text) || EMPTY_LIST_MORE_RE.test(text) || EMPTY_TABLE_RE.test(text));

const EMPTY_WORDS = (text: string) =>
  EMPTY_LIST_RE.test(text) || EMPTY_LIST_MORE_RE.test(text) || EMPTY_TABLE_RE.test(text) || keyCount(text) === 0;

/** One look at the page for a list drawn and empty, with no words: true when signed in (no password field), nothing is
 * loading, no error words, and the main content holds either a table with headings and no data row (a row of one cell,
 * a message, counts as none), or no table, list or row at all beside a visible Create/Add/New/Generate control.
 * Navigation, header, footer and side bars are not the content. In-page: self-contained. */
async function drawnEmptyLook(page: PwPage): Promise<boolean> {
  const p = page as unknown as { evaluate(f: () => boolean): Promise<boolean> };
  return await p.evaluate(() => {
    const shown = (e: Element) => (e as HTMLElement).getClientRects().length > 0;
    if (Array.from(document.querySelectorAll("input[type=password]")).some(shown)) return false;
    if (
      /\bloading\b/i.test(document.body?.innerText ?? "") ||
      Array.from(document.querySelectorAll(
        "[aria-busy=true], [role=progressbar], [class*=spinner i], [class*=skeleton i]:not(button):not(a[href]):not([role=button]), [class*=loading i]",
      )).some(shown)
    ) return false;
    const root = document.querySelector("main, [role=main]") ?? document.body;
    const out = (e: Element) => !!e.closest("nav, header, footer, aside, [role=navigation], [role=banner]");
    const inside = (sel: string) => Array.from(root.querySelectorAll(sel)).filter((e) => shown(e) && !out(e));
    const text = ((root as HTMLElement).innerText ?? "").toLowerCase();
    if (/\b(error|failed|something went wrong|try again|unable to|couldn['\u2019]t|could not)\b/.test(text)) {
      return false;
    }
    const tables = inside("table, [role=table], [role=grid]");
    if (tables.length) {
      return tables.every((t) => {
        const heads = t.querySelectorAll("th, [role=columnheader]").length;
        const data = Array.from(t.querySelectorAll("tr, [role=row]"))
          .filter((r) => !r.querySelector("th, [role=columnheader]") && !r.closest("thead"))
          .filter((r) => r.querySelectorAll("td, [role=cell], [role=gridcell]").length > 1);
        return heads >= 2 && data.length === 0;
      });
    }
    if (inside("[role=row], [role=listitem], li").length) return false;
    return inside("button, a[href], [role=button]").some((b) =>
      /^\+?\s*(create|add|new|generate)\b/i.test(((b as HTMLElement).innerText ?? "").trim())
    );
  }).catch(() => false);
}

/** The keys list drawn and empty: by its words, or by its shape on two looks a second apart. Before a press only. */
async function listDrawnEmpty(page: PwPage): Promise<boolean> {
  if (await listSaysEmpty(page)) return true;
  if (!await drawnEmptyLook(page)) return false;
  await page.waitForTimeout(1000);
  return await drawnEmptyLook(page);
}

/** Does the page say the keys list is empty ("No API keys", an empty data table, a counter at 0), with nothing loading? */
async function listSaysEmpty(page: PwPage): Promise<boolean> {
  const text = await bodyText(page);
  return !!text.trim() && EMPTY_WORDS(text) && !await stillLoading(page);
}

/** Is a keys list drawn: some row holds the recipe's row control, or the list says it is empty? */
async function listDrawn(page: PwPage, rv: RevokeSpec, rows: PageRow[], shape = false): Promise<boolean> {
  if (await stillLoading(page)) return false;
  const btn = [rv.rowButton ?? []].flat()[0] ?? null;
  for (const r of rows) {
    const w = page.locator(sel(r.n));
    const c = rv.rowButtonSelector
      ? w.locator(rv.rowButtonSelector)
      : btn
      ? w.getByRole("button", { name: btn, exact: false }).or(w.getByRole("link", { name: btn, exact: false }))
        .or(w.locator(byLabel(btn)))
      : null;
    if (c && await c.count().catch(() => 0)) return true;
  }
  return shape ? await listDrawnEmpty(page) : await listSaysEmpty(page);
}

/** The list came back after the delete: one of the other rows (or its headings) is there again, or a row with the recipe's
 * control, or it says it is empty. */
/** Load the keys list again for the proof after a delete: the address, then the same step the finder took to reach the list
 * (the recipe's `openVia` links: a plain load of a console's root draws no list). Presses nothing but those links. */
async function reachList(page: PwPage, rv: RevokeSpec, url: string, domains: string[]): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  if (!rv.openVia) return;
  await pressOpenVia(page, rv.openVia, {
    wait: (ms) => page.waitForTimeout(ms),
    onDomain: (u) => urlOn(u, domains),
    firstWait: 8,
    settle: 1500,
  });
}

async function listBack(
  page: PwPage,
  rv: RevokeSpec,
  rows: PageRow[],
  others: string[],
  headers: string[],
): Promise<boolean> {
  const text = await bodyText(page);
  if (!text.trim() || await stillLoading(page)) return false;
  const left = rows.map((r) => rowStable(r.text));
  if (others.some((x) => left.includes(x)) || headers.some((x) => left.includes(x))) return true;
  return await listDrawn(page, rv, rows);
}
