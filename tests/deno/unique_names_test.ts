// Key names are unique (2026-12-17): two keys made the same day in one folder got the same default name, and a revoke
// that finds the row by the key's name ("{label}") then saw two rows and refused both. Default names end in four
// random characters, a rotation takes a new suffix, and a --label a key on the site may already carry is refused
// before the mint.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots } from "./_helpers.ts";
import { both, flowOf } from "./_flowkit.ts";
import * as L from "../../src/core/labels.ts";

allowTestRoots();

const row = (label: string, o: Record<string, any> = {}) => ({
  id: "aaaa11111111",
  site: "example",
  status: "active",
  label,
  ...o,
});

Deno.test("default name: keystand-<project>-<4 random>, no site, no date, passes the label check", () => {
  for (let i = 0; i < 300; i++) {
    const n = L.defaultLabel("/Users/x/myapp");
    assert(/^keystand-myapp-[a-z0-9]{4}$/.test(n), n);
    assertEquals(L.check(n), n);
  }
  assert(/^keystand-my-proj-[a-z0-9]{4}$/.test(L.defaultLabel("C:\\Users\\kstester\\My Proj")));
  assert(/^keystand-[a-z0-9]{4}$/.test(L.defaultLabel("/")));
  assert(/^keystand-[a-z0-9]{4}$/.test(L.defaultLabel("")));
  assert(/^keystand-tour-[a-z0-9]{4}$/.test(L.defaultLabel("tour")));
  for (
    const dir of ["/w/a-very-long-folder-name-for-an-app-xyz", "/w/app2", "/w/2026-12-17", "/w/ÜBER app!!", "/w/x_1"]
  ) {
    for (let i = 0; i < 100; i++) {
      const n = L.defaultLabel(dir);
      assertEquals(L.check(n), n);
      assert(n.length <= 32 && /^[a-z0-9-]+$/.test(n) && !n.includes("--"), n);
      const s = L.snake(n);
      assertEquals(L.check(s), s);
      assert(s.endsWith("_" + n.slice(-4)), s);
    }
  }
});

Deno.test("default name: two keys made the same day in one folder differ", () => {
  const seen = new Set(Array.from({ length: 50 }, () => L.defaultLabel("/Users/x/myapp")));
  assert(seen.size >= 48, String(seen.size));
});

Deno.test("free name: a name a key on the site may carry is never handed out; an old-style name is untouched", () => {
  const es = [row("keystand-myapp-k7f2")];
  const q = ["keystand-myapp-k7f2", "keystand-myapp-k7f2", "keystand-myapp-x3p9"];
  assertEquals(L.freeLabel(es, "example", false, () => q.shift()!), "keystand-myapp-x3p9");
  const old = row("keystand-example-myapp-2026-12-17");
  assertEquals(L.resolve([old], "keystand-example-myapp-2026-12-17")[0], old);
  assertEquals(L.nameClash([old], "example", L.defaultLabel("/x/myapp"), true), null);
});

Deno.test("name clash: ledger label or the name on the site, any status that may still be on the site", () => {
  for (const status of ["active", "pending", "orphan", "invalid", "retiring", "elsewhere"]) {
    assert(L.nameClash([row("prod", { status })], "example", "prod", false), status);
  }
  for (const status of ["revoked", "gone"]) {
    assertEquals(L.nameClash([row("prod", { status })], "example", "prod", false), null);
  }
  assert(L.nameClash([row("web", { siteLabel: "prod" })], "example", "prod", false), "renamed in the ledger only");
  assert(L.nameClash([row("Prod")], "example", "prod", false), "case");
  assertEquals(L.nameClash([row("prod", { site: "other" })], "example", "prod", false), null);
  // a recipe that finds the row by the name alone matches row text by substring
  assert(L.nameClash([row("prod")], "example", "prod-2", true));
  assert(L.nameClash([row("prod-2")], "example", "prod", true));
  assertEquals(L.nameClash([row("prod")], "example", "prod-2", false), null);
  assert(L.nameAlone({ revoke: { rowText: "{label}" } }));
  assert(!L.nameAlone({ revoke: { rowText: "{label} ({last4})" } }));
  assert(!L.nameAlone(null));
});

Deno.test("suggestion: a free name near the one asked for", () => {
  assertEquals(L.suggestLabel([row("prod")], "example", "prod", null), "prod-2");
  assertEquals(L.suggestLabel([row("prod"), row("prod-2")], "example", "prod", null), "prod-3");
  const alone = { revoke: { rowText: "{label}" } };
  const s = L.suggestLabel([row("prod")], "example", "prod", alone);
  assertEquals(L.nameClash([row("prod")], "example", s, true), null);
  assertEquals(L.check(s), s);
});

Deno.test("rotate: the readable part stays, the suffix is new, and the name never grows", () => {
  let name = "keystand-myapp-k7f2";
  for (let i = 0; i < 40; i++) {
    const next = L.rotatedLabel([row(name)], row(name), "/w/elsewhere", { revoke: { rowText: "{label}" } });
    assert(/^keystand-myapp-[a-z0-9]{4}$/.test(next) && next !== name, next);
    name = next;
  }
  assert(/^keystand-[a-z0-9]{4}$/.test(L.rotatedLabel([], row("keystand-k7f2"), "/w/x", null)));
  assert(/^keystand_myapp_[a-z0-9]{4}$/.test(L.snake(L.rotatedLabel([], row("keystand_myapp_k7f2"), "/w/x", null))));
  // the name on the site is what counts (the previous rotation's), not the ledger label it kept
  const r2 = row("prod", { siteLabel: "keystand-shop-k7f2" });
  assert(/^keystand-shop-[a-z0-9]{4}$/.test(L.rotatedLabel([r2], r2, "/w/x", null)));
  // names from before this rule: the folder is the readable part
  const old = row("keystand-example-myapp-2026-12-17");
  assert(/^keystand-myapp-[a-z0-9]{4}$/.test(L.rotatedLabel([old], old, "/w/x", null)));
  const oldRot = row("keystand-example-rsw3k2a");
  assert(/^keystand-shop-[a-z0-9]{4}$/.test(L.rotatedLabel([oldRot], oldRot, "/w/shop", null)));
});

Deno.test("rotate: a name the human chose is kept where rows carry a key suffix, and never contained where they don't", () => {
  const masked = { revoke: { rowText: "{label} ({last4})" } };
  const a = L.rotatedLabel([row("prod")], row("prod"), "/w/shop", masked);
  assert(/^prod-[a-z0-9]{4}$/.test(a), a);
  const b = L.rotatedLabel([row(a)], row(a), "/w/shop", masked);
  assert(/^prod-[a-z0-9]{4}$/.test(b) && b !== a, b);
  // rowText "{label}" is a substring match: "prod-k7f2" beside "prod" would make the old key impossible to revoke
  const c = L.rotatedLabel([row("prod")], row("prod"), "/w/shop", { revoke: { rowText: "{label}" } });
  assert(/^keystand-shop-[a-z0-9]{4}$/.test(c), c);
});

both("get --label: a name a key on the site may carry is refused before the mint, with a free one", async (w) => {
  const minted: Array<string | null> = [];
  await w.ledger.edit((es: any[]) => {
    es.push({ ...row("web", { siteLabel: "prod" }), id: "aaaa11111111", pointers: [], pending: [], v: 2 });
    es.push({ ...row("ci", { status: "pending" }), id: "pending-1a2b3c4d", pointers: [], pending: [], v: 2 });
  });
  const fl = await flowOf(w);
  for (const [pick, isNew] of [["prod", true], ["prod", false], ["ci", true]] as const) {
    const r = await fl.get("example", {
      varName: "EXAMPLE_API_KEY",
      envFile: `${w.proj}/.env`,
      recipe: null,
      check: null,
      mint: (l: string | null) => {
        minted.push(l);
        return Promise.resolve(null);
      },
      pickLabel: pick,
      isNew,
    });
    assertEquals([r.status, r.action], ["needs_human", "label_taken"], JSON.stringify(r));
    assert(r.human.action.includes(`${pick}-2 is free`), r.human.action);
    assert(!r.human.action.includes("\n"));
    assertEquals(r.human.then, `keystand get example --label ${pick}-2`);
  }
  assertEquals(minted, []);
  assertEquals((await w.ledger.load()).length, 2);
});
