// A keys list drawn as an overlay (Linear): keysPage opens it and the address is rewritten to the page underneath, which
// shows no keys in a new tab. The revoke opens the kept listUrl, so it must be keysPage there ("0 rows match").
import { isKeysList, type KeyRow, pinRows, type RowsPage } from "../../src/playwright/rows.ts";

const KEYS = "https://app.example.test/settings/security";
const UNDER = "https://app.example.test/acme/agent";
const OTHER = "https://app.example.test/o1/keys";
const old: KeyRow = { text: "other Created Dec 1", ids: ["a1"] };
const ours: KeyRow = { text: "ks-test-ab12 Created Dec 17", ids: ["b2"] };

function site(at: string, lists: Record<string, KeyRow[]>, rewrite: Record<string, string>) {
  let url = at;
  let rows: KeyRow[] = [old, ours];
  const opened: string[] = [];
  const page: RowsPage = {
    url: () => url,
    goto: (u) => {
      opened.push(u);
      url = rewrite[u] ?? u;
      rows = lists[u] ?? [];
      return Promise.resolve();
    },
    evaluate: (() => Promise.resolve(rows)) as RowsPage["evaluate"],
    waitForTimeout: () => Promise.resolve(),
  };
  return { page, opened };
}
const pin = (page: RowsPage, at: string) =>
  pinRows(page, "", [old], at, KEYS, (u) => u.startsWith("https://app.example.test/"));
const same = (a: unknown, b: unknown) => {
  if (a !== b) throw new Error(`expected ${String(b)}, got ${String(a)}`);
};

Deno.test("pinRows: an address keysPage is rewritten to is not kept; keysPage is", async () => {
  const s = site(UNDER, { [KEYS]: [old, ours] }, { [KEYS]: UNDER });
  same((await pin(s.page, UNDER))?.listUrl, KEYS);
});

Deno.test("pinRows: a list keysPage does not lead to (a per-account path) is kept", async () => {
  const s = site(OTHER, { [OTHER]: [old, ours], [KEYS]: [old, ours] }, {});
  same((await pin(s.page, OTHER))?.listUrl, OTHER);
});

Deno.test("pinRows: keysPage is not kept when it doesn't show the new row either", async () => {
  const s = site(UNDER, { [KEYS]: [old] }, { [KEYS]: UNDER });
  same((await pin(s.page, UNDER))?.listUrl, UNDER);
});

Deno.test("pinRows: a list on keysPage itself is not opened again", async () => {
  const s = site(KEYS, {}, {});
  same((await pin(s.page, KEYS))?.listUrl, KEYS);
  same(s.opened.length, 0);
});

Deno.test("pinRows: the diffed row was the created-key panel; keysPage is kept when it shows our name in one row", async () => {
  let url = UNDER;
  const panel: KeyRow = { text: "Key name ks-test-ab12" };
  const page: RowsPage = {
    url: () => url,
    goto: () => {
      url = UNDER;
      return Promise.resolve();
    },
    // listKeyRows comes as a string; the revoke's row reader (namedRows) as a function
    evaluate: ((f: unknown) =>
      Promise.resolve(
        typeof f === "string" ? [old, panel] : ["ks-test-ab12 Created Dec 17"],
      )) as RowsPage["evaluate"],
    waitForTimeout: () => Promise.resolve(),
  };
  const ours = { label: "ks-test-ab12", button: "Open menu", selector: null };
  const p = await pinRows(page, "", [old], UNDER, KEYS, () => true, null, null, ours);
  same(p?.listUrl, KEYS);
});

// A create page of its own. "before" at the mint click is that form, which shows no key rows; the keys list was pictured
// before the form opened and is loaded again for "after".
const APP = "https://app.example.test";
function formSite(end: string, list: string, rows: KeyRow[]) {
  let url = end;
  const opened: string[] = [];
  const page: RowsPage = {
    url: () => url,
    goto: (u) => {
      opened.push(u);
      url = u;
      return Promise.resolve();
    },
    evaluate: (() => Promise.resolve(url === list ? rows : [])) as RowsPage["evaluate"],
    waitForTimeout: () => Promise.resolve(),
  };
  return { page, opened };
}
const on = (u: string) => u.startsWith(APP + "/");

Deno.test("pinRows: create page under the list, back on the list after it (Mistral): only the row the list didn't have", async () => {
  const list = `${APP}/api-keys`;
  const s = formSite(list, list, [old, ours]);
  const p = await pinRows(s.page, "", [], `${list}/new`, list, on, null, { url: list, rows: [old], named: null });
  same(p?.newRows.length, 1);
  same(p?.newRows[0].text, ours.text);
  same(s.opened[0], list);
});

Deno.test("pinRows: create page, then the key's own page (Axiom): the keys list is loaded again", async () => {
  const list = `${APP}/acme/settings/api-tokens`;
  const s = formSite(`${list}/t1`, list, [old, ours]);
  const p = await pinRows(s.page, "", null, `${list}/new`, `${APP}/settings/api-tokens`, on, null, {
    url: list,
    rows: [old],
    named: null,
  });
  same(p?.newRows.length, 1);
  same(p?.newRows[0].text, ours.text);
  same(p?.sawBefore, true);
});

Deno.test("pinRows: a create page and no picture of the list pins nothing", async () => {
  const s = formSite(`${APP}/elsewhere`, `${APP}/api-keys`, [old, ours]);
  same(await pinRows(s.page, "", null, `${APP}/api-keys/new`, `${APP}/api-keys`, on), null);
});

Deno.test("isKeysList: the keys path, also under an account's prefix; not a form or a key's page under it", () => {
  const k = `${APP}/settings/api-tokens`;
  same(isKeysList(k, k), true);
  same(isKeysList(`${APP}/acme/settings/api-tokens/`, k), true);
  same(isKeysList(`${k}/new`, k), false);
  same(isKeysList(`${k}/t1`, k), false);
  same(isKeysList("https://other.example.test/settings/api-tokens", k), false);
  same(isKeysList(`${APP}/acme`, APP), false);
});
