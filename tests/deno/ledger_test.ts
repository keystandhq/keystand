// The ledger: the same bytes on save as the Python build's Ledger.save (its frozen answers, tests/deno/_frozen.ts), old
// field names upgraded on load, paths and bad perms refused, 0600 + atomic + flock, and `list` helpers.
import { assert, assertEquals, assertRejects, assertThrows } from "./_assert.ts";
import { allowTestRoots, FIX, readJson } from "./_helpers.ts";
import { frozenAll } from "./_frozen.ts";
import { expiryNote, Ledger, listJson, listText, parse, serialize } from "../../src/core/ledger.ts";
import { fnmatchRe } from "../../src/core/labels.ts";

allowTestRoots();
type Obj = Record<string, any>;

Deno.test("serialize == Python Ledger.save byte for byte (non-ASCII, escapes, nesting); load agrees", async () => {
  const fixture: Obj[] = await readJson(`${FIX}/deno/ledger.json`);
  const cases: Obj[][] = [
    parse(JSON.stringify(fixture)), // with sink -> store upgraded, as a save after load would
    [],
    [{
      id: "x",
      v: 2,
      note: 'tab\there "q" \\ \u0001 \u007f é 日本 😀',
      n: [1, -2, 0],
      e: {},
      l: [],
      b: true,
      z: null,
    }],
    [{ id: "y", v: 2, pointers: [{ store: "env", loc: "/Users/someone/.env" }] }],
    [{ id: "z", v: 2, perms: ["BAD"] }],
    [{ id: "w", v: 2, scope: { bucket: "a@b" } }],
  ];
  const py = await frozenAll<Obj>("ledger_test", "ledger", cases);
  cases.forEach((c, i) => {
    if (py[i].error !== undefined) {
      assertThrows(() => serialize(c));
      return;
    }
    assertEquals(serialize(c), py[i].text, `case ${i}`);
    assertEquals(parse(serialize(c)), py[i].loaded, `case ${i} load`);
  });
});

Deno.test("load upgrades sink -> store in pointers and pending; v1 rows are read but not written", async () => {
  const d = await Deno.makeTempDir();
  await Deno.copyFile(`${FIX}/deno/ledger.json`, `${d}/ledger.json`);
  const lg = new Ledger(`${d}/ledger.json`);
  const es = await lg.load();
  assertEquals(es[1].pending[0].store, "op");
  assert(!("sink" in es[1].pending[0]));
  assertEquals(es[2].pointers[0].store, "keychain");
  assertEquals(await lg.needsMigration(), false);
  await Deno.writeTextFile(`${d}/v1.json`, JSON.stringify([{ id: "a", site: "x", status: "active" }]));
  const v1 = new Ledger(`${d}/v1.json`);
  assert(await v1.needsMigration());
  await assertRejects(() => v1.edit(() => {}), "old format");
  assertEquals(await new Ledger(`${d}/missing.json`).load(), []);
});

Deno.test("edit: locked, atomic, 0600 file in a 0700 folder; the bytes the Python build wrote back (frozen)", async () => {
  const d = await Deno.makeTempDir();
  const path = `${d}/.keyrack/ledger.json`;
  const lg = new Ledger(path);
  await lg.edit((es) => {
    es.push({ id: "abcdefabcdef", site: "groq", status: "active", v: 2, pointers: [], pending: [] });
  });
  await Promise.all([1, 2, 3].map((n) => lg.edit((es) => void (es[0].count = (es[0].count ?? 0) + n))));
  const es = await lg.load();
  assertEquals(es[0].count, 6);
  assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
  assertEquals((await Deno.stat(`${d}/.keyrack`)).mode! & 0o777, 0o700);
  const back = await frozenAll<Obj>("ledger_test", "ledger", [es]);
  assertEquals(back[0].text, await Deno.readTextFile(path));
});

Deno.test("expiry notes and list output helpers", async () => {
  const today = new Date(Date.UTC(2026, 11, 5));
  assertEquals(expiryNote({ validUntil: "2026-12-10" }, today), ["expires in 5d", true]);
  assertEquals(expiryNote({ validUntil: "2027-03-01T00:00:00Z" }, today), ["expires in 86d", false]);
  assertEquals(expiryNote({ validUntil: "2026-12-04" }, today), ["EXPIRED", true]);
  assertEquals(expiryNote({ validUntil: "garbage" }, today), ["", false]);
  assertEquals(expiryNote({}, today), ["", false]);
  const es = parse(await Deno.readTextFile(`${FIX}/deno/ledger.json`));
  const j = listJson(es, today);
  assertEquals(j.schema, "keyrack.list/1");
  assertEquals(j.keys[0].stores, ["keychain", "env"]);
  assertEquals(j.keys[2].expiringSoon, true);
  assertEquals(j.keys[3].perms, []);
  assertEquals(j.keys[1].perms, null);
  assert(!JSON.stringify(j).includes("sha256"), "list never shows sha256 or pointers' locations");
  const t = listText(es, false, today);
  assert(
    t[0].includes("ci-runner") && t[0].includes("[chrome: work@example.com]") &&
      t[0].includes("[check: valid 2026-12-05]"),
  );
  assert(t.some((l) => l.includes("expiring soon")));
});

Deno.test("label globs follow Python fnmatchcase", () => {
  const m = (p: string, s: string) => fnmatchRe(p).test(s);
  assert(m("*", ""));
  assert(m("ci-*", "ci-runner"));
  assert(!m("CI-*", "ci-runner"));
  assert(m("c?-r[a-z]nner", "ci-runner"));
  assert(m("[!x]i*", "ci"));
  assert(!m("a.b", "axb"));
  assert(m("[", "["));
  assert(m("a\nb*", "a\nbc"));
});
