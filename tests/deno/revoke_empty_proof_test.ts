// Proof (c) after a revoke press when ours was the only key (CLAUDE.md section 6 Revoke; docs/invariants.md "Prove"):
// the keys list's own data (listData, src/playwright/revoke.ts) counts as "our row gone" only when, BEFORE the press,
// the page's own answer at that address held a list whose one element was our key, and AFTER the press the same
// address answered 200 with that same list present and empty. An empty list we never saw holding our key proves
// nothing (security review 2026-12-21: an empty list, or records that aren't keys, prove nothing). And the drawn empty
// state's words: you.com's "Your keys will appear here" (2026-12-22). Made-up names only; no browser.
import { assertEquals } from "./_assert.ts";
import { isEmptyMessage, listData } from "../../src/playwright/revoke.ts";

type Fn = (r: unknown) => void;
function fakePage() {
  const fns: Fn[] = [];
  return {
    page: {
      on: (_ev: string, fn: Fn) => void fns.push(fn),
      off: (_ev: string, fn: Fn) => void fns.splice(fns.indexOf(fn), 1),
    },
    answer(url: string, body: unknown, o: { status?: number; method?: string; type?: string } = {}) {
      const r = {
        url: () => url,
        status: () => o.status ?? 200,
        json: () => body instanceof Error ? Promise.reject(body) : Promise.resolve(body),
        request: () => ({ method: () => o.method ?? "GET", resourceType: () => o.type ?? "fetch" }),
      };
      for (const f of [...fns]) f(r);
    },
  };
}

const NAME = "ks-test-q7z1";
const LIST = "https://app.demo.test/api/keys";
const OURS = { data: [{ id: "k_1", name: NAME, prefix: "demo_..." }] };

async function run(before: unknown[], after: unknown[], o: { status?: number; url?: string } = {}) {
  const f = fakePage();
  const d = listData(f.page, ["demo.test"], NAME);
  for (const b of before) f.answer(LIST, b);
  await d.before();
  d.again(); // the reload after the press
  for (const a of after) f.answer(o.url ?? LIST, a, { status: o.status });
  const out = await d.emptied();
  d.off();
  return out;
}

Deno.test("revoke proof: the list held only our key before the press and the same list is empty after it: gone", async () => {
  assertEquals(await run([OURS], [{ data: [] }]), true);
});

Deno.test("revoke proof: an empty list after the press proves nothing unless the list held our key before it", async () => {
  // never seen holding ours (the page drew an empty list all along, or a signed-out view)
  assertEquals(await run([{ data: [] }], [{ data: [] }]), false);
  // ours among other keys before: an empty list after one press is no proof (the others vanished too)
  const many = { data: [{ id: "k_1", name: NAME }, { id: "k_2", name: "my own key" }] };
  assertEquals(await run([many], [{ data: [] }]), false);
  // a list of records that are not ours before (no list with our name)
  assertEquals(await run([{ data: [{ id: "o_1", name: "Default org" }] }], [{ data: [] }]), false);
  // no answer before the press at all
  assertEquals(await run([], [{ data: [] }]), false);
});

Deno.test("revoke proof: after the press, only the same address and list, 200 and empty, counts", async () => {
  assertEquals(await run([OURS], [OURS]), false, "still holds our key");
  assertEquals(await run([OURS], []), false, "the reload never asked for the list");
  assertEquals(await run([OURS], [{ error: "try later" }]), false, "an error body: the list is not there");
  assertEquals(await run([OURS], [{ data: [] }], { status: 500 }), false, "a failed answer");
  assertEquals(await run([OURS], [{ data: [] }], { url: "https://app.demo.test/api/other" }), false, "another address");
  assertEquals(await run([OURS], [new Error("not json")]), false, "an answer that is not JSON");
  assertEquals(
    await run([OURS], [{ data: [{ id: "k_9", name: "someone else" }] }]),
    false,
    "a list that holds anything",
  );
});

Deno.test("revoke proof: an answer off the recipe's domains, or not the page's own GET, is never read", async () => {
  const f = fakePage();
  const d = listData(f.page, ["demo.test"], NAME);
  f.answer("https://evil.example/api/keys", OURS);
  f.answer(LIST, OURS, { method: "POST" });
  f.answer(LIST, OURS, { type: "document" });
  await d.before();
  d.again();
  f.answer(LIST, { data: [] });
  assertEquals(await d.emptied(), false);
  d.off();
});

Deno.test("revoke proof: the drawn empty list's own words, you.com's 'Your keys will appear here', as a whole line", () => {
  for (
    const t of [
      "Your keys will appear here",
      "Your API keys will appear here.",
      "  your tokens will show up here",
      "No API keys",
      "No results.",
    ]
  ) assertEquals(isEmptyMessage(t), true, t);
  for (
    const t of [
      "Your keys will appear here. Failed to load",
      "Your key will appear here", // one key: a create dialog's promise, not an empty list
      "Your keys will appear here after you sign in",
      "Your organization's settings will appear here",
    ]
  ) assertEquals(isEmptyMessage(t), false, t);
});
