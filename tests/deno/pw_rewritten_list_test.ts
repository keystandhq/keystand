// A keys list drawn as an overlay (Linear): keysPage opens it and the address is rewritten to the page underneath, which
// shows no keys in a new tab. The revoke opens the kept listUrl, so it must be keysPage there ("0 rows match").
import { type KeyRow, pinRows, type RowsPage } from "../../src/playwright/rows.ts";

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
