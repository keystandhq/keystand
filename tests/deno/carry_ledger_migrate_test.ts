// The v1 -> v2 ledger migration (was keystand-py migrate_ledger / kgstores/ledger.py migrate; tests/test_flow.py
// test_v1_ledger_migrates_and_adopts_keychain_item, tests/test_perms.py test_v1_migration_leaves_perms_unknown).
// Temp homes and the fake `security` only; never the real Keychain.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, fakeTools, tempHome } from "./_helpers.ts";
import { Ledger, migrateV1, V1_MESSAGE } from "../../src/core/ledger.ts";
import * as P from "../../src/core/perms.ts";
import { migrateLedger } from "../../src/helper/phase4.ts";

allowTestRoots();

const A = "a".repeat(12), B = "b".repeat(12);
const V1 = [
  {
    id: A,
    site: "virlo",
    status: "active",
    hint: "x",
    sha256: A + "0".repeat(52),
    createdAt: "2026-12-03T00:00:00+00:00",
    source: "extension",
  },
  {
    id: B,
    site: "virlo",
    status: "active",
    hint: "y",
    sha256: B + "0".repeat(52),
    createdAt: "2026-12-03T00:00:00+00:00",
    source: "extension",
  },
];

Deno.test("migrateV1: backs up first (0600), upgrades every row, adopts only the Keychain items that exist", async () => {
  const h = await tempHome();
  const path = `${h}/ledger.json`;
  await Deno.writeTextFile(path, JSON.stringify(V1));
  const asked: string[] = [];
  const n = await migrateV1(path, (site, id) => {
    asked.push(`${site}:${id}`);
    return Promise.resolve(id === A);
  });
  assertEquals(n, 2);
  assertEquals(asked, [`virlo:${A}`, `virlo:${B}`]);
  const got = JSON.parse(await Deno.readTextFile(path));
  assertEquals(got.map((e: any) => e.v), [2, 2]);
  assertEquals(got[0].pointers, [{
    store: "keychain",
    loc: `virlo:${A}`,
    scope: { service: "keygal" },
    at: "2026-12-03T00:00:00+00:00",
    adopted: true,
  }]);
  assertEquals(got[1].pointers, []);
  assertEquals(got[0].pending, []);
  assertEquals(JSON.parse(await Deno.readTextFile(`${path}.v1.bak`)), V1);
  assertEquals((await Deno.stat(`${path}.v1.bak`)).mode! & 0o777, 0o600);
  assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
  // idempotent; the backup is never overwritten
  await Deno.writeTextFile(`${path}.v1.bak`, "kept");
  assertEquals(await migrateV1(path, () => Promise.resolve(true)), 0);
  assertEquals(await Deno.readTextFile(`${path}.v1.bak`), "kept");
  assertEquals((await new Ledger(path).load())[0].pointers.length, 1);
});

Deno.test("migrateV1: perms stay unknown; revoked rows and a throwing Keychain get no pointer; v2 rows untouched", async () => {
  const h = await tempHome();
  const path = `${h}/ledger.json`;
  const v2 = { v: 2, id: "c".repeat(12), site: "x", status: "active", pointers: [], pending: [] };
  await Deno.writeTextFile(
    path,
    JSON.stringify([
      { id: "b".repeat(12), site: "example", status: "active" },
      { id: "d".repeat(12), site: "example", status: "revoked" },
      v2,
    ]),
  );
  let calls = 0;
  assertEquals(
    await migrateV1(path, () => {
      calls++;
      throw new Error("locked");
    }),
    2,
  );
  assertEquals(calls, 1); // the revoked row is never looked up
  const got = await new Ledger(path).load();
  assert(!P.known(got[0]));
  assertEquals(got[0].pointers, []);
  assertEquals(got[1].pointers, []);
  assertEquals(got[2], v2);
  // without a Keychain check at all, rows still upgrade
  await Deno.writeTextFile(path, JSON.stringify([{ id: A, site: "virlo", status: "active" }]));
  await Deno.remove(`${path}.v1.bak`);
  assertEquals(await migrateV1(path), 1);
  assertEquals((await new Ledger(path).load())[0].pointers, []);
});

Deno.test("migrateV1: no ledger or an unparsable one is left alone; a v1 write still refuses with the fix", async () => {
  const h = await tempHome();
  assertEquals(await migrateV1(`${h}/ledger.json`), 0);
  await Deno.writeTextFile(`${h}/ledger.json`, "{not json");
  assertEquals(await migrateV1(`${h}/ledger.json`), 0);
  assertEquals(await Deno.readTextFile(`${h}/ledger.json`), "{not json");
  await Deno.writeTextFile(`${h}/v1.json`, JSON.stringify([{ id: A, site: "x", status: "active" }]));
  await assertRejects(() => new Ledger(`${h}/v1.json`).edit(() => {}), V1_MESSAGE);
  assert(!V1_MESSAGE.includes("keystand-py") && V1_MESSAGE.includes("keystand sync"));
});

Deno.test("migrateLedger (flowFor): adopts the item the Keychain holds (fake security), once per process", async () => {
  const h = await tempHome();
  const fk = await fakeTools(h);
  await Deno.writeTextFile(`${h}/ledger.json`, JSON.stringify(V1));
  await Deno.writeTextFile(
    `${fk.state}/security.json`,
    JSON.stringify({ items: { [`keystand|virlo:${A}`]: { value: "k" } } }),
  );
  const saved = Deno.env.get("PATH");
  Deno.env.set("PATH", fk.path);
  try {
    await migrateLedger(h);
  } finally {
    if (saved === undefined) Deno.env.delete("PATH");
    else Deno.env.set("PATH", saved);
  }
  const got = await new Ledger(`${h}/ledger.json`).load();
  assertEquals(got.map((e) => e.v), [2, 2]);
  assertEquals(got[0].pointers.map((p: any) => p.loc), [`virlo:${A}`]);
  assertEquals(got[1].pointers, []);
  // a second call in this process does nothing (even with a v1 row written again)
  await Deno.writeTextFile(`${h}/ledger.json`, JSON.stringify(V1));
  await migrateLedger(h, () => Promise.resolve(true));
  assertEquals((await new Ledger(`${h}/ledger.json`).load())[0].v, undefined);
});
