// The SQLite ledger (src/core/db.ts): migration from ledger.json, byte-identical export for the Python build,
// re-import of Python writes (SQLite-only rows survive), the shared flock, refusals (validation and CHECKs),
// 0600 files, and the match / scan / discover tables. All in temp HOMEs.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, FIX, oracle, ROOT, runEnv, tempHome } from "./_helpers.ts";
import { Ledger, parse, PATHLIKE, serialize } from "../../src/core/ledger.ts";
import { dumps } from "../../src/core/pyjson.ts";
import {
  exportable,
  exportJson,
  importJson,
  LedgerDb,
  ledgerFor,
  ledgerStatus,
  type MatchRecord,
  openLedger,
  pathlikeSql,
} from "../../src/core/db.ts";
import { DatabaseSync } from "node:sqlite";

allowTestRoots();
type Obj = Record<string, any>;

const mode = async (p: string) => (await Deno.stat(p)).mode! & 0o777;

/** A data home (<tmp>/.keyrack) holding `entries` as ledger.json (Python-style bytes), or nothing. */
async function home(entries?: Obj[] | string): Promise<string> {
  const h = `${await tempHome()}/.keyrack`;
  await Deno.mkdir(h, { mode: 0o700 });
  if (entries !== undefined) {
    await Deno.writeTextFile(
      `${h}/ledger.json`,
      typeof entries === "string" ? entries : dumps(entries, { indent: 2 }) + "\n",
    );
  }
  return h;
}

const synthetic = (): Obj[] => [
  {
    id: "s1s1s1s1s1s1",
    site: "groq",
    status: "active",
    label: 'café ☕ "quoted"',
    account: "a@example.com",
    hint: "gsk_…abcd",
    createdAt: "2026-12-05T00:00:00+00:00",
    v: 2,
    pointers: [{ store: "keychain", loc: "groq:s1s1s1s1s1s1", scope: {}, at: "2026-12-05T00:00:01+00:00" }],
    pending: [],
    n: 1.5,
    url: "https://console.groq.com/home/keys", // a URL path, not a file path
  },
];

const discovered = (id: string): Obj => ({
  id,
  site: "lumalabs",
  status: "active",
  v: 2,
  origin: "discovered",
  valueKnown: false,
  management: "tracked",
  siteRecord: { display: "luma-api-Fk7Qz2a**********", rowBy: "display" },
  pointers: [],
  pending: [],
});

const trackedNoPointers = (id: string): Obj => ({
  id,
  site: "openai",
  status: "active",
  v: 2,
  origin: "imported",
  valueKnown: true,
  management: "tracked",
  pointers: [],
});

Deno.test("exportable(): discovered/found without a value and tracked-without-pointers stay in SQLite", () => {
  assert(exportable({ id: "a", v: 2 }));
  assert(!exportable(discovered("d")));
  assert(!exportable({ id: "f", origin: "found", valueKnown: false }));
  assert(exportable({ id: "f", origin: "found", valueKnown: true }));
  assert(!exportable(trackedNoPointers("t")));
  assert(exportable({ ...trackedNoPointers("t"), pointers: [{ store: "keychain", loc: "x:t" }] }));
  assert(exportable({ id: "m", origin: "created", management: "managed", pointers: [] }));
});

Deno.test("first use: imports ledger.json, keeps it, writes .v2.bak once (0600); load() equals the JSON", async () => {
  const fixtureText = await Deno.readTextFile(`${FIX}/deno/ledger.json`);
  const fixture = JSON.parse(fixtureText);
  const all = [...fixture, ...synthetic()];
  const original = dumps(all, { indent: 2 }) + "\n";
  const h = await home(original);
  const lg = openLedger(h);
  try {
    assertEquals(await lg.load(), parse(original));
    assertEquals(Object.keys((await lg.load())[0]), Object.keys(parse(original)[0]), "key order kept");
    assertEquals(await Deno.readTextFile(`${h}/ledger.json`), original, "ledger.json left in place, untouched");
    assertEquals(await Deno.readTextFile(`${h}/ledger.json.v2.bak`), original);
    assertEquals(await mode(`${h}/ledger.json.v2.bak`), 0o600);
    assertEquals(await mode(`${h}/keystand.db`), 0o600);
    assertEquals(await lg.needsMigration(), false);
    // a later change to ledger.json doesn't touch the backup
    await Deno.writeTextFile(`${h}/ledger.json`, dumps(synthetic(), { indent: 2 }) + "\n");
    assertEquals((await lg.load()).map((e) => e.id), ["s1s1s1s1s1s1"]);
    assertEquals(await Deno.readTextFile(`${h}/ledger.json.v2.bak`), original);
  } finally {
    lg.close();
  }
  // a second LedgerDb (keystand.db exists now) doesn't rewrite the backup either
  await Deno.remove(`${h}/ledger.json.v2.bak`);
  const lg2 = openLedger(h);
  try {
    await lg2.load();
    await assertRejects(() => Deno.stat(`${h}/ledger.json.v2.bak`));
  } finally {
    lg2.close();
  }
  // no ledger.json at all: empty ledger, no backup, no ledger.json created by a read
  const empty = await home();
  const lg3 = openLedger(empty);
  try {
    assertEquals(await lg3.load(), []);
    await assertRejects(() => Deno.stat(`${empty}/ledger.json`));
    await assertRejects(() => Deno.stat(`${empty}/ledger.json.v2.bak`));
  } finally {
    lg3.close();
  }
});

Deno.test("export is byte-identical to Ledger.save; the Python oracle loads it back", async () => {
  const fixture = JSON.parse(await Deno.readTextFile(`${FIX}/deno/ledger.json`));
  const h = await home([...fixture, ...synthetic()]);
  const lg = openLedger(h);
  try {
    await lg.edit((es) => {
      es[0].note = 'tab\there "q" \\ é 日本 😀';
      es.push({ id: "n1n1n1n1n1n1", site: "x", status: "active", v: 2, pointers: [], pending: [] });
      es.push(discovered("d1d1d1d1d1d1"));
    });
    const all = await lg.load();
    assertEquals(all.length, fixture.length + 3);
    const exported = await Deno.readTextFile(`${h}/ledger.json`);
    const visible = all.filter(exportable);
    assertEquals(visible.length, fixture.length + 2);
    assertEquals(exported, serialize(visible));
    const other = await home();
    await new Ledger(`${other}/ledger.json`).save(visible);
    assertEquals(exported, await Deno.readTextFile(`${other}/ledger.json`), "same bytes as Ledger.save");
    assert(!exported.includes("d1d1d1d1d1d1"), "SQLite-only row not exported");
    assertEquals(await mode(`${h}/ledger.json`), 0o600);
    assertEquals(await mode(`${h}/keystand.db`), 0o600);
    const py = await oracle<Obj[]>("ledger", [parse(exported)]);
    assert(py[0].error === undefined, py[0].error);
    assertEquals(py[0].text, exported, "Python writes the same bytes for what it loaded");
    // explicit export/import/status
    assertEquals(await exportJson(h), { exported: fixture.length + 2, sqliteOnly: 1 });
    assertEquals(await Deno.readTextFile(`${h}/ledger.json`), exported);
    const st = await ledgerStatus(h);
    assertEquals([st.inSync, st.entries, st.exported, st.sqliteOnly], [
      true,
      fixture.length + 3,
      fixture.length + 2,
      1,
    ]);
    assertEquals(await importJson(h), { imported: fixture.length + 2, kept: 1 });
  } finally {
    lg.close();
  }
});

Deno.test("a Python write to ledger.json is picked up on the next load; SQLite-only rows survive", async () => {
  const h = await home(synthetic());
  const lg = openLedger(h);
  try {
    await lg.edit((es) => {
      es.push(discovered("d1d1d1d1d1d1"));
      es.push(trackedNoPointers("t1t1t1t1t1t1"));
      es.push({ id: "gone00000000", site: "x", status: "active", v: 2, pointers: [], pending: [] });
    });
    // simulated Python write: change one entry, delete one, add one (Python json.dumps bytes)
    const py = parse(await Deno.readTextFile(`${h}/ledger.json`));
    assertEquals(py.map((e) => e.id), ["s1s1s1s1s1s1", "gone00000000"]);
    py[0].status = "revoked";
    py.splice(1, 1);
    py.push({ id: "p2p2p2p2p2p2", site: "groq", status: "active", v: 2, pointers: [], pending: [] });
    await Deno.writeTextFile(`${h}/ledger.json`, dumps(py, { indent: 2 }) + "\n");
    const es = await lg.load();
    assertEquals(es.map((e) => e.id), ["s1s1s1s1s1s1", "p2p2p2p2p2p2", "d1d1d1d1d1d1", "t1t1t1t1t1t1"]);
    assertEquals(es[0].status, "revoked");
    assertEquals((await lg.status()).inSync, true);

    // the real Python Ledger.edit (same flock), then a TS edit on top
    const script = [
      "import sys; sys.path.insert(0, sys.argv[1])",
      "from kgstores.ledger import Ledger",
      "with Ledger(sys.argv[2]).edit() as es:",
      "    es[0]['label'] = 'from-python'",
    ].join("\n");
    const r = await runEnv("python3", ["-c", script, ROOT, `${h}/ledger.json`], { PATH: Deno.env.get("PATH")! }, h);
    assertEquals(r.code, 0, r.stderr);
    await lg.edit((es) => void (es[1].label = "from-ts"));
    const after = await lg.load();
    assertEquals(after.map((e) => [e.id, e.label ?? null]), [
      ["s1s1s1s1s1s1", "from-python"],
      ["p2p2p2p2p2p2", "from-ts"],
      ["d1d1d1d1d1d1", null],
      ["t1t1t1t1t1t1", null],
    ]);
    const check = [
      "import sys, json; sys.path.insert(0, sys.argv[1])",
      "from kgstores.ledger import Ledger",
      "print(json.dumps([e['id'] for e in Ledger(sys.argv[2]).load()]))",
    ].join("\n");
    const r2 = await runEnv("python3", ["-c", check, ROOT, `${h}/ledger.json`], { PATH: Deno.env.get("PATH")! }, h);
    assertEquals(JSON.parse(r2.stdout), ["s1s1s1s1s1s1", "p2p2p2p2p2p2"]);

    // a JSON entry with the id of a SQLite-only row wins over it
    const withD = parse(await Deno.readTextFile(`${h}/ledger.json`));
    withD.push({ id: "d1d1d1d1d1d1", site: "lumalabs", status: "active", v: 2, pointers: [], pending: [] });
    await Deno.writeTextFile(`${h}/ledger.json`, dumps(withD, { indent: 2 }) + "\n");
    const merged = await lg.load();
    assertEquals(merged.map((e) => e.id), ["s1s1s1s1s1s1", "p2p2p2p2p2p2", "d1d1d1d1d1d1", "t1t1t1t1t1t1"]);
    assertEquals(merged[2].origin ?? null, null);

    // a deleted ledger.json is not a change: nothing is lost, the next write exports again
    await Deno.remove(`${h}/ledger.json`);
    assertEquals((await lg.load()).length, 4);
    await lg.edit(() => {});
    assertEquals(parse(await Deno.readTextFile(`${h}/ledger.json`)).length, 3);
  } finally {
    lg.close();
  }
});

Deno.test("concurrent edits under the shared lock don't lose updates (one connection and two)", async () => {
  const h = await home([{ id: "c0c0c0c0c0c0", site: "x", status: "active", v: 2, pointers: [], pending: [] }]);
  const a = openLedger(h), b = openLedger(h);
  try {
    const bump = (lg: LedgerDb, n: number) =>
      lg.edit(async (es) => {
        const before = es[0].count ?? 0;
        await new Promise((r) => setTimeout(r, 5));
        es[0].count = before + n;
      });
    await Promise.all([bump(a, 1), bump(b, 2), bump(a, 3), bump(b, 4), bump(a, 5)]);
    assertEquals((await a.load())[0].count, 15);
    assertEquals(parse(await Deno.readTextFile(`${h}/ledger.json`))[0].count, 15);
    // and against a plain JSON Ledger.edit on the same file (the same flock the Python build takes)
    const json = new Ledger(`${h}/ledger.json`);
    await Promise.all([
      bump(a, 10),
      json.edit(async (es) => {
        const before = es[0].count;
        await new Promise((r) => setTimeout(r, 5));
        es[0].count = before + 100;
      }),
      bump(b, 1000),
    ]);
    assertEquals((await b.load())[0].count, 1125);
  } finally {
    a.close();
    b.close();
  }
});

Deno.test("refusals: a path anywhere in an entry, invalid perms, v1 writes, duplicate ids; nothing changes", async () => {
  const h = await home(synthetic());
  const lg = openLedger(h);
  try {
    await lg.load();
    const before = await Deno.readTextFile(`${h}/ledger.json`);
    await assertRejects(() => lg.edit((es) => void (es[0].note = "see /Users/someone/.env")), "file path");
    await assertRejects(() => lg.edit((es) => void (es[0].siteRecord = { rowText: "~/keys.txt" })), "file path");
    await assertRejects(
      () => lg.edit((es) => void es[0].pointers.push({ store: "env", loc: "/home/me/.env" })),
      "file path",
    );
    await assertRejects(() => lg.edit((es) => void (es[0].perms = ["BAD PERM"])));
    await assertRejects(() => lg.edit((es) => void es.push({ ...es[0] })), "duplicate");
    await assertRejects(() => lg.edit((es) => void es.push({ site: "x", v: 2 })), "needs an id");
    await assertRejects(() => lg.save([{ id: "a", v: 2, note: "C:\\Users\\x" }]), "file path");
    assertEquals(await Deno.readTextFile(`${h}/ledger.json`), before);
    assertEquals(await lg.load(), synthetic());

    // CHECK constraints fire even when validation is bypassed
    await assertRejects(
      () =>
        lg.rawForTests(
          "INSERT INTO entries(id, pos, exportable, entry) VALUES (?, ?, ?, ?)",
          "zz",
          99,
          1,
          dumps({ id: "zz", note: "/tmp/x" }),
        ),
      "CHECK",
    );
    await assertRejects(
      () => lg.rawForTests("UPDATE entries SET site = ? WHERE id = ?", "/private/var/x", "s1s1s1s1s1s1"),
      "CHECK",
    );
    await assertRejects(
      () =>
        lg.rawForTests(
          "INSERT INTO matches(entry, kind, pointer, grade, evidence, alternatives, computed_at, matcher, fp) " +
            "VALUES ('e', 'env', '{}', 'STRONG', '[]', '[]', 'now', 1, ?)",
          "0".repeat(64),
        ),
      "CHECK",
    );
  } finally {
    lg.close();
  }

  // a ledger.json with a path outside pointers (Python allows it) is refused on import, not silently copied
  const bad = await home([{ id: "b", v: 2, note: "'/Users/x/y'", pointers: [] }]);
  const lgb = openLedger(bad);
  try {
    await assertRejects(() => lgb.load(), "file path");
  } finally {
    lgb.close();
  }

  // v1: read as it is, never written
  const v1 = await home([{ id: "old1old1old1", site: "groq", status: "active" }]);
  const lg1 = openLedger(v1);
  try {
    assertEquals((await lg1.load())[0].id, "old1old1old1");
    assert(await lg1.needsMigration());
    await assertRejects(() => lg1.edit(() => {}), "old format; run the Python `keystand-py list` once");
    await assertRejects(() => exportJson(v1), "old format");
    assertEquals(parse(await Deno.readTextFile(`${v1}/ledger.json`)), [{
      id: "old1old1old1",
      site: "groq",
      status: "active",
    }]);
  } finally {
    lg1.close();
  }
});

Deno.test("the CHECK's GLOB patterns agree with PATHLIKE on dumps() text", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const samples = [
      "/Users/a",
      "x /Users/a",
      '"/home/a',
      "'/private/x",
      "=/tmp/x",
      "a/tmp/x",
      "https://x.com/home/keys",
      "~/x",
      "a~/x",
      "C:\\\\Users",
      " c:\\\\x",
      "C:\\Users",
      "/var/",
      "/varx/",
      "/USERS/a",
      "{}",
    ];
    for (const s of samples) {
      const got = db.prepare(`SELECT ${pathlikeSql("?1")} AS p`).get(s) as Obj;
      assertEquals(Number(got.p) === 1, PATHLIKE.test(s), s);
    }
  } finally {
    db.close();
  }
});

Deno.test("match records, scan history and discover runs round-trip and refuse paths and raw hashes", async () => {
  const h = await home();
  const lg = openLedger(h);
  try {
    const m: MatchRecord = {
      entry: "k_1",
      candidate: {
        kind: "env",
        pointer: { project: "p-1a2b3c4d", var: "LUMA_API_KEY" },
        keyType: "luma.api",
        fp: "hmac:abcDEF123",
      },
      grade: "STRONG",
      evidence: [{ type: "mask-fit", bits: 41.7, shape: "PREFIX_HEAD" }, { type: "label", result: "absent" }],
      alternatives: ["k_2"],
      computedAt: "2026-12-05T09:01:00Z",
      matcher: 1,
    };
    const s: MatchRecord = {
      entry: "k_1",
      candidate: { kind: "store", pointer: { store: "1password", name: "Luma / prod" } },
      grade: "AMBIGUOUS",
      evidence: [],
      alternatives: [],
      computedAt: "2026-12-05T09:01:00Z",
      matcher: 1,
    };
    await lg.putMatches([m, s]);
    await lg.putMatches([{ ...m, grade: "EXACT" }]); // same key: replaced
    const got = await lg.matches("k_1");
    assertEquals(got, [{ ...m, grade: "EXACT" }, s]);
    assertEquals(await lg.matches("nope"), []);

    await assertRejects(
      () => lg.putMatches([{ ...m, candidate: { kind: "env", pointer: { project: "/Users/x/proj", var: "V" } } }]),
      "not an id",
    );
    await assertRejects(
      () => lg.putMatches([{ ...s, candidate: { kind: "store", pointer: { store: "env", name: "x ~/.env" } } }]),
      "file path",
    );
    await assertRejects(
      () => lg.putMatches([{ ...m, candidate: { kind: "env", pointer: { path: "/x" } as any } }]),
      "never a path",
    );
    await assertRejects(
      () => lg.putMatches([{ ...m, candidate: { ...m.candidate, fp: "0".repeat(64) } }]),
      "h1: or hmac:",
    );
    await assertRejects(() => lg.putMatches([{ ...m, evidence: [{ file: "/tmp/a/.env" }] }]), "file path");
    await assertRejects(() => lg.putMatches([{ ...m, grade: "GOOD" as any }]), "invalid grade");
    assertEquals((await lg.matches()).length, 2, "refused writes changed nothing");
    assertEquals(await lg.clearMatches("k_1"), 2);

    await lg.recordScan({
      at: "2026-12-05T09:00:00Z",
      kind: "where",
      counts: { files: 12, findings: 3 },
      durationMs: 40,
    });
    await lg.recordScan({ at: "2026-12-05T10:00:00Z", kind: "scan", counts: {} });
    assertEquals(await lg.scans(), [
      { at: "2026-12-05T10:00:00Z", kind: "scan", counts: {}, durationMs: null },
      { at: "2026-12-05T09:00:00Z", kind: "where", counts: { files: 12, findings: 3 }, durationMs: 40 },
    ]);
    assertEquals((await lg.scans("where")).length, 1);
    await assertRejects(() => lg.recordScan({ at: "/tmp/x", kind: "where", counts: {} }), "file path");
    await assertRejects(() => lg.recordScan({ at: "now", kind: "../x", counts: {} }));
    await assertRejects(() => lg.recordScan({ at: "now", kind: "where", counts: { "/Users/a": 1 } as any }));

    await lg.recordDiscover({
      at: "2026-12-05T09:00:00Z",
      site: "lumalabs",
      account: "dev@example.com",
      complete: true,
      counts: { rows: 4, gone: 1 },
    });
    await lg.recordDiscover({
      at: "2026-12-05T09:05:00Z",
      site: "groq",
      account: null,
      complete: false,
      counts: { rows: 0 },
    });
    assertEquals(await lg.discoverRuns("lumalabs"), [
      {
        at: "2026-12-05T09:00:00Z",
        site: "lumalabs",
        account: "dev@example.com",
        complete: true,
        counts: { rows: 4, gone: 1 },
      },
    ]);
    assertEquals((await lg.discoverRuns()).map((r) => r.site), ["groq", "lumalabs"]);
    await assertRejects(
      () => lg.recordDiscover({ at: "now", site: "x", account: "~/acct", complete: true, counts: {} }),
      "file path",
    );
    await assertRejects(
      () => lg.rawForTests("INSERT INTO scans(at, kind, counts) VALUES ('now', 'where', ?)", '{"x": "/home/a"}'),
      "CHECK",
    );
    await assertRejects(
      () => lg.rawForTests("INSERT INTO discover_runs(at, site, complete, counts) VALUES ('now', '/Users/a', 1, '{}')"),
      "CHECK",
    );
    // these tables never reach ledger.json
    await assertRejects(() => Deno.stat(`${h}/ledger.json`));
    assertEquals(await mode(`${h}/keystand.db`), 0o600);
  } finally {
    lg.close();
  }
});

Deno.test("ledgerFor: LedgerDb by default, the JSON Ledger with KEYRACK_LEDGER=json; DELETE journal, no -wal", async () => {
  const h = await home(synthetic());
  const old = Deno.env.get("KEYRACK_LEDGER");
  try {
    Deno.env.delete("KEYRACK_LEDGER");
    const d = ledgerFor(h);
    assert(d instanceof LedgerDb);
    await d.edit(() => {});
    (d as LedgerDb).close();
    const names = [];
    for await (const e of Deno.readDir(h)) names.push(e.name);
    assert(!names.some((n) => n.endsWith("-wal") || n.endsWith("-shm") || n.endsWith("-journal")), names.join(","));
    Deno.env.set("KEYRACK_LEDGER", "json");
    const j = ledgerFor(h);
    assert(j instanceof Ledger && !(j instanceof LedgerDb));
    assertEquals((await j.load()).map((e) => e.id), ["s1s1s1s1s1s1"]);
  } finally {
    if (old === undefined) Deno.env.delete("KEYRACK_LEDGER");
    else Deno.env.set("KEYRACK_LEDGER", old);
  }
});
