// Pinning the new key's row on the site's own keys page, through Playwright (docs/browser-backend.md).
//
// The Keystand extension takes a "before" picture of the keys list, makes the key, takes an "after" picture and
// keeps the row that was not there before (extension/background.js noteBefore / afterRows / newRowsOf). The helper
// records that row (siteRecord) so a later revoke finds exactly it. Here the same page function (listKeyRows, from
// extension/engine.js, loaded from the checkout and run in the page) gives the same rows, and the diff is the same
// code, so a key made through Playwright is revoked exactly as strictly as one made by the extension.
//
// What comes out is what the helper already takes from the extension: newRows, sawBefore, rowDisplays, listUrl.
// Masked displays and ids the site itself shows; never a key.
//
// listKeyRows knows table rows and masked keys only. A list of plain <li>s or divs that shows a name (Netlify) has
// neither, so it is read a second way: with the reader the revoke itself uses (revoke.ts readRows), and then only the
// rows that show our own key's name, whole.
import { nameWhole, SITE_ID_NOISE } from "../core/rows.ts";
import { readRows } from "./revoke.ts";
import type { PwPage } from "./run.ts";

export interface KeyRow {
  ids?: string[];
  display?: string;
  text?: string;
  textIds?: string[];
  [k: string]: unknown;
}

export interface RowPin {
  newRows: KeyRow[];
  sawBefore: boolean;
  rowDisplays: string[];
  listUrl: string | null;
}

/** Just what is used of a page. */
export interface RowsPage {
  url(): string;
  goto(url: string, o?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
}

// the same pattern as extension/background.js ROW_VOLATILE: "2 minutes ago" ticks between two looks, it is not a new row
const ROW_VOLATILE =
  /\b(?:just now|right now|(?:about |almost |over |less than )?(?:a few|an?|one|\d+)\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|mos|months?|y|yrs?|years?)\s+ago)\b/gi;
export const rowStable = (t: unknown): string => String(t ?? "").replace(ROW_VOLATILE, "~");

/** The page a key list was seen on: origin and path (and a "#/route"), no query, no trailing slash. */
export function listPageOf(url: string): string {
  try {
    const u = new URL(String(url));
    const hash = u.hash.startsWith("#/") ? u.hash.split("?")[0] : "";
    return u.origin + (u.pathname.replace(/\/+$/, "") || "/") + hash;
  } catch {
    return String(url ?? "");
  }
}

/** Rows of `cur` that are not in `prev` (extension/background.js newRowsOf). */
export function newRowsOf(prev: KeyRow[], cur: KeyRow[]): KeyRow[] {
  const own = (y: KeyRow) =>
    (y.ids ?? []).filter((i) =>
      !i.includes("[KEY-LIKE") && !/^reactKey=\d+(?:_|$)/.test(i) && !SITE_ID_NOISE.test(i) &&
      cur.filter((o) => (o.ids ?? []).includes(i)).length === 1
    );
  const same = (x: KeyRow, y: KeyRow) =>
    own(y).some((i) => (x.ids ?? []).includes(i)) ||
    (x.display === y.display && rowStable(x.text) === rowStable(y.text)) ||
    (y.textIds ?? []).some((t) => (x.textIds ?? []).includes(t));
  return cur.filter((y) => !prev.some((x) => same(x, y)));
}

/** How to read the rows that show our key's name, on a list listKeyRows does not know. */
export interface Named {
  label: string;
  button: string | null;
  selector: string | null;
}

const KEY_LIKE =
  /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;

/** The rows that show `n.label` as a whole name, read as the revoke reads them, key-like text masked. null: unreadable. */
export async function namedRows(page: RowsPage, n: Named, withControl = false): Promise<KeyRow[] | null> {
  if (!n.label) return null;
  try {
    const rows = await readRows(
      page as unknown as PwPage,
      (n.button ?? "").toLowerCase(),
      n.selector,
      n.label.replace(/\s+/g, ""),
    );
    // for a pin, only a row that holds the recipe's own row control: our name in an activity feed is not our key's row
    const held = withControl ? await heldRows(page, n) : null;
    return rows.filter((r) => nameWhole(r.text, n.label) && (!held || held.includes(r.n))).map((r) => ({
      ...(r.display ? { display: r.display } : {}),
      text: r.text.replace(KEY_LIKE, (k) => k === n.label ? k : "[KEY]").slice(0, 240),
      ids: [],
      textIds: [],
    }));
  } catch {
    return null;
  }
}

/** The extension's in-page code, read from the checkout the runner runs in; null when it is not there (no row is pinned). */
export async function loadEngineSource(): Promise<string | null> {
  try {
    return await Deno.readTextFile(new URL("../../extension/engine.js", import.meta.url));
  } catch {
    return null;
  }
}

/** What `keystand match` reads: the list once it holds still, or (a list listKeyRows does not know) the one set of rows
 * that show our key's name. null when neither settled. */
export async function settledList(
  page: RowsPage,
  look: () => Promise<KeyRow[] | null>,
  named: Named | null,
): Promise<KeyRow[] | null> {
  let last = -1, lastNamed = "";
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    const r = await look();
    const n = r ? r.length : -1;
    const steady = n > 0 && n === last;
    last = n;
    if (steady && (!named || r!.some((x) => String(x.text ?? "").includes(named.label)))) return r;
    if (named) {
      const mine = await namedRows(page, named);
      const sig = mine?.length ? JSON.stringify(mine) : "";
      if (sig && sig === lastNamed) return [...(r ?? []), ...mine!];
      lastNamed = sig;
    }
    // rows that never show our name are still the list (a masked key, another key's rows): taken after a while
    if (steady && i >= 12) return r;
  }
  return null;
}

/** One look at the page's own key list (never rows inside an open dialog); null when the page has none to read. */
export async function listRows(page: RowsPage, engine: string): Promise<KeyRow[] | null> {
  try {
    // a string is an expression to Playwright (never called for us): build the call. It runs through the debugger,
    // not as eval in the page, so the page's CSP does not apply.
    const expr = `(async (opts) => { ${engine}\n; return await listKeyRows(opts); })(${
      JSON.stringify({ pageOnly: true })
    })`;
    const r = await page.evaluate(expr as unknown as () => unknown);
    return Array.isArray(r) ? (r as KeyRow[]) : null;
  } catch {
    return null;
  }
}

/** The "before" picture at the mint: a list that is still drawing gets a moment (empty: up to 2.5 s for rows to
 * appear; not empty: until its count holds still). */
export async function rowsBeforeMint(page: RowsPage, engine: string): Promise<KeyRow[] | null> {
  let rows = await listRows(page, engine);
  if (!rows) return null;
  const t0 = Date.now();
  while (Date.now() - t0 < 2500) {
    await page.waitForTimeout(500);
    const r = await listRows(page, engine);
    if (!r) break;
    const steady = rows.length > 0 && r.length === rows.length;
    rows = r;
    if (steady) break;
  }
  return rows;
}

/** Does the page say, in its own words and outside any dialog, that its list of keys is empty? An empty-state sentence
 * about keys or tokens ("No API tokens yet", "You have no tokens"), or a table whose whole body is one spanning cell that
 * talks of making a key (Trigger.dev: "Create an API key for your backend"). A page that is loading or says it could not
 * load anything says nothing here. */
export async function emptyListShown(page: RowsPage): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const skip =
        '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], nav, aside, [role=navigation]';
      const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
      const words = (e: Element) => ((e as HTMLElement).innerText || "").replace(/\s+/g, " ").trim();
      const all = Array.from(document.body.querySelectorAll("*")).filter((e) => shown(e) && !e.closest(skip));
      const busy =
        '[aria-busy="true"], [role=progressbar]:not([aria-valuenow]), [class*=skeleton i]:not(button):not(a[href]):not([role=button]), [class*=spinner i], [class*=animate-pulse], [class*=animate-spin]';
      if (all.some((e) => e.matches(busy))) return false;
      const page = words(document.body);
      if (
        /\bloading\b|\b(could ?n[o'’]t|can ?not|can['’]t|failed to|unable to)\b|\bsomething went wrong\b|\btry again\b/i
          .test(page)
      ) {
        return false;
      }
      const says =
        /^(?:you (?:currently )?(?:have no|don['’]t have any|haven['’]t (?:created|added|generated) any)|there are no|no)\s+(?:[\w-]+\s+){0,3}?(?:keys?|tokens?)(?:\s+(?:yet|found|created|added|available|here))*\s*(?:[.!](?:\s|$)|$)/i;
      // A bare "No data" placeholder (AntD, Agnes) under a table whose own words name keys: the list is empty, but only
      // while no other key table on the page has a real row (a second, always-empty table must not hold an answer open)
      const bodies = all.filter((e) => e.tagName === "TBODY");
      const keyBody = (b: Element) => /\b(keys?|tokens?|secrets?)\b/i.test(words(b.closest(".ant-table, table") ?? b));
      const placeholder = (b: Element) => {
        const rows = Array.from(b.children).filter(shown);
        const cells = rows.length === 1 ? Array.from(rows[0].children).filter(shown) : [];
        return cells.length === 1 && /^no data\.?$/i.test(words(cells[0]));
      };
      const keyed = bodies.filter(keyBody);
      if (keyed.some(placeholder) && keyed.every((b) => placeholder(b) || !Array.from(b.children).some(shown))) {
        return true;
      }
      return all.some((e) => {
        const t = words(e);
        if (t.length > 240) return false;
        if (says.test(t)) return true;
        if (e.tagName !== "TBODY") return false;
        const rows = Array.from(e.children).filter(shown);
        const cells = rows.length === 1 ? Array.from(rows[0].children).filter(shown) : [];
        return cells.length === 1 &&
          (Number(cells[0].getAttribute("colspan")) > 1 || !!cells[0].getAttribute("aria-colspan")) &&
          /\b(keys?|tokens?)\b/i.test(t) && /\b(no|create|add|generate)\b/i.test(t);
      });
    }) === true;
  } catch {
    return false;
  }
}

/** What a "before" picture read of the keys list. rows: listKeyRows saw its rows. empty: the page said twice, a moment
 * apart, that the list is empty. named: a list listKeyRows does not know, whose rows the revoke's reader sees, each with
 * the recipe's row control (only a row with our key's name can be pinned on it). null: no read at all; the list may
 * still be loading, have failed to load, or not be on this page, and nothing is called new against it. */
export type ListSeen = "rows" | "empty" | "named" | null;

/** Does the page show at least one row that holds the recipe's own row control? */
async function controlRows(page: RowsPage, find: Omit<Named, "label">): Promise<boolean> {
  try {
    const rows = await readRows(page as unknown as PwPage, (find.button ?? "").toLowerCase(), find.selector, "");
    if (!rows.length) return false;
    return (await heldRows(page, find)).length > 0;
  } catch {
    return false;
  }
}

/** The numbers of the rows readRows just marked that hold the recipe's row control. */
async function heldRows(page: RowsPage, find: Omit<Named, "label">): Promise<number[]> {
  return await page.evaluate(([button, selector]: string[]) => {
    const has = (el: Element) => {
      if (selector) {
        try {
          if (el.querySelector(selector)) return true;
        } catch { /* a selector only Playwright reads */ }
      }
      return !!button &&
        Array.from(el.querySelectorAll("button, [role=button], a")).some((b) =>
          `${b.getAttribute("aria-label") ?? ""} ${(b as HTMLElement).innerText ?? ""}`.toLowerCase().includes(button)
        );
    };
    return Array.from(document.querySelectorAll("[data-ks-row]")).filter(has)
      .map((e) => Number(e.getAttribute("data-ks-row")));
  }, [(find.button ?? "").toLowerCase(), find.selector ?? ""]);
}

/** A picture of a keys list before the create click, and what it read (ListSeen). */
export async function listPicture(
  page: RowsPage,
  engine: string,
  find: Omit<Named, "label"> | null = null,
): Promise<{ rows: KeyRow[]; seen: ListSeen } | null> {
  let rows = await rowsBeforeMint(page, engine);
  if (!rows) return null;
  if (rows.length) return { rows, seen: "rows" };
  if (find && await controlRows(page, find)) return { rows, seen: "named" };
  if (!await emptyListShown(page)) return { rows, seen: null };
  await page.waitForTimeout(800);
  rows = await rowsBeforeMint(page, engine);
  if (!rows) return null;
  if (rows.length) return { rows, seen: "rows" };
  return { rows, seen: await emptyListShown(page) ? "empty" : null };
}

/** The "after" picture: the list once a row that was not before is on it and its size holds still. With `named`, a row
 * that shows our key's name ends the wait too (`byName`: the list is one listKeyRows does not know). */
async function rowsAfter(
  page: RowsPage,
  engine: string,
  prev: KeyRow[],
  seen: ListSeen,
  timeoutMs: number,
  named: Named | null,
): Promise<{ rows: KeyRow[]; byName: boolean } | "ambiguous" | null> {
  const t0 = Date.now();
  const mine = async () => {
    const n = named ? await namedRows(page, named, true) : null;
    if (n?.length !== 1 || await emptyListShown(page)) return null;
    await page.waitForTimeout(600);
    const n2 = await namedRows(page, named!, true);
    return n2?.length === 1 && n2[0].text === n[0].text ? { rows: n2, byName: true } : null;
  };
  do {
    const r = seen === "rows" || seen === "empty" ? await listRows(page, engine) : null;
    if (r && !prev.length) {
      // a list that was seen empty: exactly one row on it, still alone a moment later, and the list no longer says empty
      if (r.length > 1) return "ambiguous";
      if (r.length === 1 && !await emptyListShown(page)) {
        await page.waitForTimeout(1500);
        const r2 = await listRows(page, engine);
        if (r2 && r2.length > 1) return "ambiguous";
        if (r2?.length === 1 && !newRowsOf(r, r2).length) return { rows: r2, byName: false };
      }
    } else if (r) {
      const fresh = newRowsOf(prev, r);
      if (fresh.length && (r.length > prev.length || fresh.length === 1)) {
        await page.waitForTimeout(600);
        const r2 = await listRows(page, engine);
        if (r2 && r2.length === r.length) {
          // a new row that doesn't show our name may be some other table drawing late: ours by name goes first
          const named2 = named && !fresh.some((x) => String(x.text ?? "").includes(named.label)) ? await mine() : null;
          return named2 ?? { rows: r2, byName: false };
        }
      }
    }
    const found = await mine();
    if (found) return found;
    await page.waitForTimeout(500);
  } while (Date.now() - t0 < timeoutMs);
  return null;
}

/** Is `url` the recipe's keys list? Its own address, or that path under an account's prefix (Axiom: /settings/api-tokens
 * is drawn at /<org>/settings/api-tokens). */
export function isKeysList(url: string, keysPage: string): boolean {
  if (listPageOf(url) === listPageOf(keysPage)) return true;
  try {
    const u = new URL(url), k = new URL(keysPage);
    const want = k.pathname.replace(/\/+$/, "");
    return u.origin === k.origin && !k.hash && want.length > 1 && u.pathname.replace(/\/+$/, "").endsWith(want);
  } catch {
    return false;
  }
}

/** The recipe's keys list as it was before the create click, for a run that walks from the list to a create page of its
 * own (Netlify: /user/applications, then /user/applications/personal). */
export interface ListBefore {
  url: string;
  rows: KeyRow[];
  /** what the picture read (listPicture); default: rows, when it has any */
  seen?: ListSeen;
  named: Named | null;
}

/**
 * After the key is in hand: where the run ended, or else on the recipe's keys page (a site that creates on a page of
 * its own ends elsewhere, where no "before" was seen), find the row that was not there before.
 * `before` is the picture taken on `mintPage` at the mint click. Nothing is clicked. `named` is given only when no row
 * showed the new key's name at that click, so a row that shows it now is the new one. `list` is the keys list seen
 * earlier in the run on another page than the mint's: only its own picture says what is new there. `seen` says whether
 * `before` read (listPicture): without a read of the list nothing is pinned.
 */
export async function pinRows(
  page: RowsPage,
  engine: string,
  before: KeyRow[] | null,
  mintPage: string,
  keysPage: string | null,
  onDomain: (url: string) => boolean,
  named: Named | null = null,
  list: ListBefore | null = null,
  ours: Named | null = null,
  seen: ListSeen = before?.length ? "rows" : null,
): Promise<RowPin | null> {
  if (!before && !list) return null;
  // a create page of its own (Mistral /api-keys/new, Axiom /api-tokens/new) shows no key rows: its "before" says nothing
  // about the keys list, and against it every key the account already had looks new. The list's own picture decides.
  // An account's first key: the mint page's before is empty too. When that page is the list and said it was empty, it is
  // the before; a picture of some other page is not.
  const listSeen: ListSeen = !list ? null : list.seen !== undefined ? list.seen : list.rows.length ? "rows" : null;
  if (!seen && listSeen && listPageOf(list!.url) === mintPage) {
    before = list!.rows;
    named = list!.named;
    seen = listSeen;
  }
  const formPage = !!list && listPageOf(list.url) !== mintPage && !seen;
  // "no row showed our name at the click" says something only of a list that was read: a form, or a list still loading,
  // never shows it
  if (!seen) named = null;
  const nowPage = listPageOf(page.url());
  const sameList = nowPage === mintPage || nowPage.startsWith(mintPage + "/") || mintPage.startsWith(nowPage + "/");
  // against a list that was empty, "one row" says anything only on that very page
  const here = before?.length ? sameList : nowPage === mintPage;
  let got = here && before && !formPage ? await rowsAfter(page, engine, before, seen, 8000, named) : null;
  if (got === "ambiguous") return null;
  // back on the page the "before" was taken on, loaded afresh: a list behind the created-key dialog may not redraw
  // until that closes (Exa), and a site that ends elsewhere has no "before" there (the key is already in hand; nothing
  // is clicked). That page is the recipe's keysPage (opened as named, query and all) or, when the steps walked to the
  // list from somewhere else (Honeycomb's keysPage is its home page), the address the mint was on, without its query.
  let prev = before ?? [];
  if (!got && list && listPageOf(list.url) !== mintPage && onDomain(list.url)) {
    await page.goto(list.url, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(800);
    if (onDomain(page.url()) && listPageOf(page.url()) === listPageOf(list.url)) {
      got = await rowsAfter(page, engine, list.rows, listSeen, 15000, listSeen ? list.named : null);
      if (got === "ambiguous") return null;
      if (got) prev = list.rows;
    }
  }
  const again = keysPage && listPageOf(keysPage) === mintPage ? keysPage : mintPage;
  if (!got && before && !formPage && onDomain(again)) {
    await page.goto(again, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(800);
    if (onDomain(page.url()) && listPageOf(page.url()) === mintPage) {
      got = await rowsAfter(page, engine, before, seen, 15000, named);
    }
  }
  if (!got || got === "ambiguous") return null;
  const rows = got.rows;
  const fresh = got.byName ? rows : newRowsOf(prev, rows);
  return {
    newRows: fresh,
    sawBefore: true,
    rowDisplays: rows.map((r) => r.display).filter((d): d is string => typeof d === "string" && d.length > 0),
    listUrl: await reopenableList(page, engine, fresh, ours ?? (got.byName ? named : null), keysPage, onDomain),
  };
}

/**
 * The address a revoke can open to see the new row again: the one the row was found on, except on a site that draws its
 * keys list as an overlay and rewrites the address to the page underneath (Linear: keysPage opens Settings and the
 * address becomes /<workspace>/agent, which in a new tab has no rows). So a list found on another address than keysPage
 * has keysPage opened once: when that lands on this very address and shows our one new row (by our key's name when the
 * recipe says how rows are read: what was diffed may have been the created-key panel), keysPage is kept. Nothing is
 * clicked. (The address itself can't be tried here: such a site keeps the overlay open in the tab that had it.)
 */
async function reopenableList(
  page: RowsPage,
  engine: string,
  fresh: KeyRow[],
  named: Named | null,
  keysPage: string | null,
  onDomain: (url: string) => boolean,
): Promise<string> {
  const seen = page.url();
  if (fresh.length !== 1 || !keysPage || !onDomain(keysPage) || listPageOf(seen) === listPageOf(keysPage)) return seen;
  await page.goto(keysPage, { waitUntil: "domcontentloaded" }).catch(() => {});
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(500);
    if (listPageOf(page.url()) !== listPageOf(seen)) continue;
    const rows = named ? await namedRows(page, named) : await listRows(page, engine);
    if (named ? rows?.length === 1 : rows?.length && newRowsOf(rows, fresh).length === 0) return keysPage;
  }
  return seen;
}
