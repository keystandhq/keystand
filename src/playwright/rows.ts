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
      !i.includes("[KEY-LIKE") && !/^reactKey=\d+(?:_|$)/.test(i) &&
      cur.filter((o) => (o.ids ?? []).includes(i)).length === 1
    );
  const same = (x: KeyRow, y: KeyRow) =>
    own(y).some((i) => (x.ids ?? []).includes(i)) ||
    (x.display === y.display && rowStable(x.text) === rowStable(y.text)) ||
    (y.textIds ?? []).some((t) => (x.textIds ?? []).includes(t));
  return cur.filter((y) => !prev.some((x) => same(x, y)));
}

/** The extension's in-page code, read from the checkout the runner runs in; null when it is not there (no row is pinned). */
export async function loadEngineSource(): Promise<string | null> {
  try {
    return await Deno.readTextFile(new URL("../../extension/engine.js", import.meta.url));
  } catch {
    return null;
  }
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

/** The "after" picture: the list once a row that was not before is on it and its size holds still. */
async function rowsAfter(
  page: RowsPage,
  engine: string,
  prev: KeyRow[],
  timeoutMs: number,
): Promise<KeyRow[] | null> {
  const t0 = Date.now();
  do {
    const r = await listRows(page, engine);
    if (r) {
      const fresh = newRowsOf(prev, r);
      if (fresh.length && (r.length > prev.length || fresh.length === 1)) {
        await page.waitForTimeout(600);
        const r2 = await listRows(page, engine);
        if (r2 && r2.length === r.length) return r2;
      }
    }
    await page.waitForTimeout(500);
  } while (Date.now() - t0 < timeoutMs);
  return null;
}

/**
 * After the key is in hand: where the run ended, or else on the recipe's keys page (a site that creates on a page of
 * its own ends elsewhere, where no "before" was seen), find the row that was not there before.
 * `before` is the picture taken on `mintPage` at the mint click. Nothing is clicked.
 */
export async function pinRows(
  page: RowsPage,
  engine: string,
  before: KeyRow[] | null,
  mintPage: string,
  keysPage: string | null,
  onDomain: (url: string) => boolean,
): Promise<RowPin | null> {
  if (!before) return null;
  const nowPage = listPageOf(page.url());
  const sameList = nowPage === mintPage || nowPage.startsWith(mintPage + "/") || mintPage.startsWith(nowPage + "/");
  let rows = sameList ? await rowsAfter(page, engine, before, 8000) : null;
  if (!rows && keysPage && onDomain(keysPage) && listPageOf(keysPage) === mintPage) {
    // back on the page the "before" was taken on, loaded afresh: a list behind the created-key dialog may not redraw
    // until that closes (Exa), and a site that ends elsewhere has no "before" there (the key is already in hand;
    // nothing is clicked)
    await page.goto(keysPage, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(800);
    if (onDomain(page.url())) rows = await rowsAfter(page, engine, before, 15000);
  }
  if (!rows) return null;
  const fresh = newRowsOf(before, rows);
  return {
    newRows: fresh,
    sawBefore: true,
    rowDisplays: rows.map((r) => r.display).filter((d): d is string => typeof d === "string" && d.length > 0),
    listUrl: page.url(),
  };
}
