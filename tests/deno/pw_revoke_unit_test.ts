// The Playwright revoke's decisions on plain data, no browser: which row may be deleted, and what proves a deleted key is
// gone (an empty keys list vs a failed load). Expiry proof: pw_revoke_wire_test; check verdicts: pw_tools_test;
// --profile/--account: pw_profiles_test. What only a browser proves is in the smoke set (tools/test_release.sh).
import { assert, assertEquals } from "./_assert.ts";
import { findRow, goneLook, type PageRow } from "../../src/playwright/revoke.ts";
import { expiredProof } from "../../src/core/expire.ts";

const rows = (...r: Array<[string, string | null]>): PageRow[] => r.map(([text, display], n) => ({ n, text, display }));
const KEY = "sk_abcd" + "efghijklmnop" + "wxyz";
const byName = (label: string, list: PageRow[], strict = true) => findRow(list, "", "", label, label, strict);
const press = (f: ReturnType<typeof findRow>) => !!f.row && (f.how[1] === "strong" || f.how[1] === "certain");

Deno.test("revoke row: our name whole, in one row, is the row", () => {
  const f = byName("ks-test", rows(["production never used", null], ["ks-test never used", null]));
  assert(press(f));
  assertEquals(f.row!.n, 1);
});

for (const other of ["ks-test-2", "ks-test_old", "ks-test2", "old-ks-test", "xks-test"]) {
  Deno.test(`revoke row: ks-test does not match ${other}`, () => {
    const f = byName("ks-test", rows([`${other} never used`, null]));
    assert(!press(f));
    assertEquals(f.row, null);
    assertEquals(f.how, ["row-text-longer-name", "none"]);
    assert(f.present); // and it is not proof that our key is gone
  });
}

Deno.test("revoke row: our row beside ks-test-2 is two matches, refused", () => {
  const f = byName("ks-test", rows(["ks-test never used", null], ["ks-test-2 never used", null]));
  assert(!press(f));
  assertEquals(f.how[1], "ambiguous");
});

Deno.test("revoke row: two rows with our name are refused", () => {
  const f = byName("ks-test", rows(["ks-test today", null], ["ks-test yesterday", null]));
  assert(!press(f));
  assertEquals(f.how, ["row-text-2-rows", "ambiguous"]);
});

Deno.test("revoke row: no row with our name, or no rows at all, is refused", () => {
  for (const list of [rows(["production", null], ["staging", null]), rows()]) {
    const f = byName("ks-test", list);
    assert(!press(f));
    assertEquals([f.row, f.present], [null, false]);
  }
});

Deno.test("revoke row: without strict (is it still there?) a longer name counts as present", () => {
  assert(byName("ks-test", rows(["ks-test-2", null]), false).present);
});

Deno.test("revoke row: a masked display that fits our key in exactly one row, 6+ characters shown, is the row", () => {
  const f = findRow(rows(["a", "sk_zzz...yyyy"], ["b", "sk_abcd...wxyz"]), KEY, "sk_", "", null, true);
  assert(press(f));
  assertEquals(f.row!.n, 1);
});

Deno.test("revoke row: a short mask alone is weak; with our name in that one row it is strong", () => {
  assert(!press(findRow(rows(["prod", "sk_...wxyz"]), KEY, "sk_", "ks-test", null, true)));
  assert(press(findRow(rows(["ks-test", "sk_...wxyz"], ["prod", "sk_...zzzz"]), KEY, "sk_", "ks-test", null, true)));
});

Deno.test("revoke row: a mask that fits two rows, or none, is refused", () => {
  assert(!press(findRow(rows(["a", "sk_abcd...wxyz"], ["b", "sk_abcd...wxyz"]), KEY, "sk_", "", null, true)));
  assert(!press(findRow(rows(["a", "sk_zzz...yyyy"]), KEY, "sk_", "", null, true)));
});

const look = (
  over: Partial<Parameters<typeof goneLook>[0]>,
  loading = false,
) =>
  goneLook({
    pinned: true,
    overlay: false,
    goneStatus: false,
    ended: false,
    others: [],
    headers: [],
    left: [],
    emptyCanProve: true,
    text: "",
    ...over,
  }, () => Promise.resolve(loading));
const proves = async (over: Parameters<typeof look>[0], loading = false) => {
  const { drawn, empty } = await look(over, loading);
  return drawn || empty;
};

for (
  const text of [
    "",
    "API keys",
    "Something went wrong",
    "Failed to load API keys",
    "Could not load keys. No keys could be fetched",
    "Loading…",
    "API keys\nName Created",
  ]
) {
  Deno.test(`gone: last key, a failed load is not proof (${JSON.stringify(text)})`, async () => {
    assertEquals(await proves({ text }), false);
    assertEquals(await proves({ text, headers: ["Name Created"], left: ["Name Created"] }), false);
  });
}

for (
  const text of [
    "No API keys",
    "No tokens yet",
    "API keys\n  No keys found.\nCreate key",
    "No Ingest API Keys",
    "No API keys configured.",
  ]
) {
  Deno.test(`gone: last key, a list that says it is empty is proof (${JSON.stringify(text)})`, async () => {
    assertEquals(await look({ text }), { drawn: false, empty: true });
  });
}

for (
  const text of [
    "No access to API keys configured",
    "You have no access to API keys configured.",
    "No permission to see API keys configured",
    "No API keys configured for this region could be loaded",
    "No API keys configured. Failed to load.",
  ]
) {
  Deno.test(`gone: last key, "configured" in another sentence is not proof (${JSON.stringify(text)})`, async () => {
    assertEquals(await look({ text, samePage: true }), { drawn: false, empty: false });
  });
}

Deno.test("gone: an empty message that was already there before the press proves nothing", async () => {
  assertEquals(await proves({ text: "No API keys", emptyCanProve: false }), false);
});

Deno.test("gone: with other keys, one of them must be back; an empty message is not enough", async () => {
  const others = ["production", "staging"];
  assertEquals(await proves({ others, text: "No API keys" }), false);
  assertEquals(await proves({ others, left: ["something else"] }), false);
  assertEquals(await proves({ others, left: ["staging"] }), true);
});

Deno.test("gone: an overlay confirm needs every other row still there", async () => {
  const others = ["production", "staging"];
  assertEquals(await proves({ overlay: true, others, left: ["staging"] }), false);
  assertEquals(await proves({ overlay: true, others, left: ["staging", "production"] }), true);
});

Deno.test("gone: a site that keeps the row proves the last key only by our row seen ended", async () => {
  assertEquals(await proves({ goneStatus: true, ended: false }), false);
  assertEquals(await proves({ goneStatus: true, ended: true }), true);
  assertEquals(await proves({ goneStatus: false, ended: true }), false);
});

Deno.test("gone: unpinned, headings alone say the list is back only once nothing is loading", async () => {
  const l = { pinned: false, headers: ["Name Created"], left: ["Name Created"] };
  assertEquals(await proves(l, true), false);
  assertEquals(await proves(l, false), true);
  assertEquals(await proves({ ...l, left: [] }, false), false);
});

const expiry = (answers: Array<number | null>) => {
  let i = 0;
  return expiredProof(() => Promise.resolve(answers[Math.min(i++, answers.length - 1)]), () => Promise.resolve());
};
for (
  const [what, answers, ok] of [
    ["two 401s in a row", [401, 401], true],
    ["200 then two 401s", [200, 401, 401], true],
    ["always 200", [200], false],
    ["always 403", [403], false],
    ["always 429", [429], false],
    ["always 500", [500], false],
    ["no answer", [null], false],
    ["401s never in a row", [401, 200, 401, 200, 401, 200, 401, 200, 401, 200, 401, 200, 401, 200], false],
  ] as const
) {
  Deno.test(`expiry proof: ${what}: ${ok ? "proven" : "not proven"}`, async () => {
    assertEquals(await expiry([...answers]), ok);
  });
}

Deno.test("goneLook: the last key took the header row with it: the keys list saying it is empty proves it, nothing else does", async () => {
  const look = {
    pinned: true,
    overlay: false,
    goneStatus: false,
    ended: false,
    others: ["Key label Secret Options"],
    headers: [],
    left: [],
    emptyCanProve: true,
    samePage: true,
    text: "API Keys\nNo API keys yet\nCreate",
  };
  const see = async (over: Partial<Parameters<typeof goneLook>[0]>) =>
    (await goneLook({ ...look, ...over }, () => Promise.resolve(false))).empty;
  const cases: Array<[string, Partial<Parameters<typeof goneLook>[0]>, boolean]> = [
    ["the list says it is empty", {}, true],
    ["an empty page elsewhere", { samePage: false }, false],
    ["no word of where we are", { samePage: undefined }, false],
    ["a blank list", { text: "API Keys" }, false],
    ["it said so before the press, or another row had the delete control", { emptyCanProve: false }, false],
    ["two other rows were there", { others: ["prod a", "staging b"] }, false],
    ["the other row is still there", { left: ["Key label Secret Options"] }, false],
    ["an overlay confirm", { overlay: true }, false],
  ];
  for (const [what, over, want] of cases) {
    const got = await see(over);
    if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`);
  }
});

Deno.test('goneLook: an empty list that goes on to invite a new key, or says "you have no key yet", proves the last key on the keys list only', async () => {
  const see = async (text: string, over: Partial<Parameters<typeof goneLook>[0]> = {}) =>
    (await goneLook({
      pinned: true,
      overlay: false,
      goneStatus: false,
      ended: false,
      others: [],
      headers: [],
      left: [],
      emptyCanProve: true,
      samePage: true,
      text: `API Keys\n${text}\nCoupon`,
      ...over,
    }, () => Promise.resolve(false))).empty;
  const tavily = 'No API keys found. Click "Create API key" above to create a new key.';
  for (
    const t of [
      tavily,
      "You have no API key yet. Generate one to start using the API.",
      "You don't have any API keys yet.",
    ]
  ) assertEquals(await see(t), true, t);
  for (
    const t of [
      "No API keys found. Failed to load.",
      "No API keys found. Create request failed, try again.",
      "No API keys found. Something went wrong.",
      "You have no API key selected for this request",
      "You have no access to API keys.",
      "Loading keys...",
    ]
  ) assertEquals(await see(t), false, t);
  assertEquals(await see(tavily, { samePage: false }), false, "another page");
  assertEquals(await see(tavily, { samePage: undefined }), false, "page unknown");
  assertEquals(await see(tavily, { emptyCanProve: false }), false, "it said so before the press");
  assertEquals(await see(tavily, { others: ["a", "b"], left: [] }), false, "other keys were on the list");
});

Deno.test("goneLook: a list with no empty sentence proves the last key by its own counter going from 1 to 0, and nothing less", async () => {
  const page = (n: string) =>
    `Keys\nAPI keys ${n}\nA key acts as the user it's linked to.\nCreate an API key\nCreate key`;
  const see = async (text: string, over: Partial<Parameters<typeof goneLook>[0]> = {}, loading = false) =>
    (await goneLook({
      pinned: true,
      overlay: false,
      goneStatus: false,
      ended: false,
      others: [],
      headers: [],
      left: [],
      emptyCanProve: true,
      samePage: true,
      countBefore: 1,
      text,
      ...over,
    }, () => Promise.resolve(loading))).empty;
  assertEquals(await see(page("0")), true);
  assertEquals(await see("API keys\n0\nCreate key"), true, "over two lines");
  assertEquals(await see(page("1")), false, "still counts our key");
  assertEquals(await see(page("10")), false);
  assertEquals(await see("API keys\nCreate key"), false, "no counter: a list that did not load");
  assertEquals(await see("API keys 0\nTokens 2"), false, "two counters that disagree");
  assertEquals(await see(page("0"), {}, true), false, "a skeleton counts 0 while it loads");
  assertEquals(await see(page("0"), { samePage: false }), false, "another page");
  assertEquals(await see(page("0"), { countBefore: null }), false, "it never counted our key");
  assertEquals(await see(page("0"), { countBefore: 0 }), false, "it said 0 with our row on it");
  assertEquals(await see(page("0"), { countBefore: 2 }), false, "there was another key");
  assertEquals(await see(page("0"), { others: ["prod", "ci"] }), false, "other rows were on the list");
  assertEquals(await see(page("0"), { overlay: true }), false);
});

Deno.test('goneLook: a data table\'s "No results." or "You haven\'t created any API keys" proves the last key only on the list, loaded, with nothing else in its text', async () => {
  const see = async (text: string, over: Partial<Parameters<typeof goneLook>[0]> = {}, loading = false) =>
    (await goneLook({
      pinned: true,
      overlay: false,
      goneStatus: false,
      ended: false,
      others: [],
      headers: [],
      left: [],
      emptyCanProve: true,
      samePage: true,
      text: `API Keys\nName Key Created\n${text}\nCreate Key`,
      ...over,
    }, () => Promise.resolve(loading))).empty;
  for (
    const t of ["No results.", "No results", "You haven't created any API keys yet.", "You haven’t created any keys."]
  ) {
    assertEquals(await see(t), true, t);
  }
  for (
    const t of ["No results. Failed to load", "Something went wrong", "Loading…", "No results for your search term x"]
  ) {
    assertEquals(await see(t), false, t);
  }
  assertEquals(await see("No results.", {}, true), false, "still loading");
  assertEquals(await see("No results.", { samePage: false }), false, "another page");
  assertEquals(await see("No results.", { samePage: undefined }), false, "page unknown");
  assertEquals(await see("No results.", { emptyCanProve: false }), false, "it said so before the press");
  assertEquals(await see("No results.", { others: ["a", "b"] }), false, "other keys were on the list");
  assertEquals(await see("No results.", { overlay: true, others: ["a"] }), false, "an overlay confirm");
});
