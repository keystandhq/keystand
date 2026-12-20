// The Keyrack -> Keystand rename (2026-12-06): every old name this build still reads. Temp HOMEs only; never the
// real ~/.keystand or ~/.keyrack.
import { assert, assertExact as assertEquals } from "./_assert.ts";
import { allowTestRoots, fakeTools, ROOT, tempHome, tsCli } from "./_helpers.ts";
import {
  dataHome,
  DIRS,
  projectFile,
  resetWarnedForTests,
  schema,
  schemaIs,
  setRenameForTests,
} from "../../src/core/compat.ts";
import { DB_FILE, LedgerDb, OLD_DB_FILE, renameOldDb } from "../../src/core/db.ts";
import { CREATOR_LABEL, CREATOR_LABELS } from "../../src/helper/apimint/cloudflare.ts";
import { hdr, HEADER_PREFIXES } from "../../src/helper/server.ts";
import { call } from "../../src/cli/next.ts";
import { ISSUES_REPO } from "../../src/cli/port.ts";
import { loadProject } from "../../src/core/config.ts";
import { normalize as normalizeSites, SCHEMA as SITES_SCHEMA } from "../../src/core/siteprofiles.ts";
import { RESULT_SCHEMA } from "../../src/core/result.ts";
import { SCHEMA as ROTATE_SCHEMA } from "../../src/helper/rotate.ts";
import { SCHEMA as WHERE_SCHEMA } from "../../src/helper/where.ts";
import * as FP from "../../src/helper/fingerprint.ts";
import { runCli } from "../../src/helper/stores/runner.ts";
import { FEED_URL } from "../../src/core/feed.ts";
import { CHECK_UA } from "../../src/helper/check.ts";
import { PHASE2_HELPER } from "../../src/permissions.ts";

allowTestRoots();

const isLink = async (p: string) => (await Deno.lstat(p)).isSymlink;

Deno.test("compat: a real ~/.keyrack is renamed to ~/.keystand once and left as a symlink; contents kept", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack/recipes`, { recursive: true });
  await Deno.writeTextFile(`${h}/.keyrack/ledger.json`, '{"v": 2}');
  await Deno.writeTextFile(`${h}/.keyrack/recipes/x.json`, "{}");
  const warns: string[] = [];
  assertEquals(await dataHome(h, (s) => warns.push(s)), `${h}/.keystand`);
  assertEquals(warns, []);
  assert(!(await isLink(`${h}/.keystand`)), "the real folder is now ~/.keystand");
  assert(await isLink(`${h}/.keyrack`), "~/.keyrack is a symlink");
  assertEquals(await Deno.readLink(`${h}/.keyrack`), ".keystand"); // relative: survives a moved home
  assertEquals(await Deno.readTextFile(`${h}/.keyrack/ledger.json`), '{"v": 2}'); // old paths still resolve
  assertEquals(await Deno.readTextFile(`${h}/.keystand/recipes/x.json`), "{}");
  // second run: nothing moves, no warning (the symlink isn't a second real folder)
  assertEquals(await dataHome(h, (s) => warns.push(s)), `${h}/.keystand`);
  assertEquals(warns, []);
});

Deno.test("compat: ~/.keystand and a real ~/.keyrack both exist -> ~/.keystand, one warning per process", async () => {
  resetWarnedForTests();
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keystand`);
  await Deno.mkdir(`${h}/.keyrack`);
  await Deno.writeTextFile(`${h}/.keyrack/ledger.json`, "{}");
  const warns: string[] = [];
  assertEquals(await dataHome(h, (s) => warns.push(s)), `${h}/.keystand`);
  assertEquals(await dataHome(h, (s) => warns.push(s)), `${h}/.keystand`);
  assertEquals(warns.length, 1);
  assert(warns[0].includes("both") && warns[0].includes(".keyrack"), warns[0]);
  assert(!(await isLink(`${h}/.keyrack`)), "the old folder is left alone");
  assertEquals(await Deno.readTextFile(`${h}/.keyrack/ledger.json`), "{}");
  resetWarnedForTests();
});

Deno.test("compat: ~/.keygal chain - .keygal -> .keyrack symlink still resolves after the move; .keygal alone is read", async () => {
  // the KeyGal rename left ~/.keygal -> .keyrack; after this one: .keygal -> .keyrack -> .keystand
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack`);
  await Deno.writeTextFile(`${h}/.keyrack/config.json`, "{}");
  await Deno.symlink(".keyrack", `${h}/.keygal`);
  assertEquals(await dataHome(h), `${h}/.keystand`);
  assertEquals(await Deno.readTextFile(`${h}/.keygal/config.json`), "{}");
  // only an old real ~/.keygal: read where it is (the Python build moves that one)
  const g = await tempHome();
  await Deno.mkdir(`${g}/.keygal`);
  assertEquals(await dataHome(g), `${g}/.keygal`);
  assert(!(await Deno.lstat(`${g}/.keygal`)).isSymlink);
  // a ~/.keyrack that is itself a symlink elsewhere (no ~/.keystand): used as is, never moved
  const s = await tempHome();
  await Deno.mkdir(`${s}/elsewhere`);
  await Deno.symlink(`${s}/elsewhere`, `${s}/.keyrack`);
  assertEquals(await dataHome(s), `${s}/.keyrack`);
  assert(await isLink(`${s}/.keyrack`));
  assertEquals(DIRS, [".keystand", ".keyrack", ".keygal"]);
});

Deno.test("compat: a binary with scoped write permission reads ~/.keyrack where it is and moves nothing", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack`);
  const script = `${h}/probe.ts`; // `deno eval` would run with every permission
  await Deno.writeTextFile(
    script,
    `import * as fs from "${ROOT}/src/core/fs.ts"; import { dataHome } from "${ROOT}/src/core/compat.ts";` +
      `fs.allow(${JSON.stringify(h)}); console.log(await dataHome(${JSON.stringify(h)}));`,
  );
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "--no-prompt", "--allow-read", `--allow-write=${h}/.keystand,${h}/.keyrack,${h}/.keygal`, script],
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(new TextDecoder().decode(out.stdout).trim(), `${h}/.keyrack`, new TextDecoder().decode(out.stderr));
  assert(!(await isLink(`${h}/.keyrack`)));
  assert(!(await Deno.stat(`${h}/.keystand`).then(() => true, () => false)));
  assert(PHASE2_HELPER.flags.includes("--allow-write=.keystand,.keyrack,.keygal"));
});

Deno.test("compat: project file .keystand.json, else .keyrack.json, else .keygal.json", async () => {
  const r = await tempHome();
  assertEquals(await projectFile(r), `${r}/.keystand.json`);
  await Deno.writeTextFile(`${r}/.keygal.json`, "{}");
  assertEquals(await projectFile(r), `${r}/.keygal.json`);
  await Deno.writeTextFile(`${r}/.keyrack.json`, "{}");
  assertEquals(await projectFile(r), `${r}/.keyrack.json`);
  await Deno.writeTextFile(`${r}/.keystand.json`, "{}");
  assertEquals(await projectFile(r), `${r}/.keystand.json`);
});

Deno.test("compat: schema names - keystand.* written, keyrack.* and keygal.* accepted, nothing else", () => {
  assertEquals(schema("result/1"), "keystand.result/1");
  for (const v of ["keystand.sites/1", "keyrack.sites/1", "keygal.sites/1"]) {
    assert(schemaIs(v, "keystand.sites/1"), v);
    assert(schemaIs(v, "keyrack.sites/1"), `${v} vs the old spelling`);
  }
  for (const v of ["keystand.sites/2", "other.sites/1", "keystandx.sites/1", "sites/1", 1, null]) {
    assert(!schemaIs(v, "keystand.sites/1"), String(v));
  }
});

Deno.test("compat: keyrack.db (with its journal) is renamed to keystand.db on first open; entries kept", async () => {
  const h = await tempHome();
  // a ledger written under the old name
  const old = new LedgerDb(h);
  await old.save([]);
  old.close();
  await Deno.rename(`${h}/${DB_FILE}`, `${h}/${OLD_DB_FILE}`);
  await Deno.writeTextFile(`${h}/${OLD_DB_FILE}-journal`, "");
  const db = new LedgerDb(h);
  assertEquals(await db.load(), []);
  db.close();
  assert(await Deno.stat(`${h}/keystand.db`).then(() => true), "keystand.db exists");
  assert(!(await Deno.stat(`${h}/keyrack.db`).then(() => true, () => false)), "keyrack.db is gone");
  assert(await Deno.stat(`${h}/keystand.db-journal`).then(() => true, () => false), "its journal moved with it");
  assertEquals((await Deno.stat(`${h}/keystand.db`)).mode! & 0o777, 0o600);
  // both present: nothing is renamed (keystand.db wins), keyrack.db is left alone
  await Deno.writeTextFile(`${h}/keyrack.db`, "x");
  assertEquals(await renameOldDb(`${h}/keyrack.db`, `${h}/keystand.db`), false);
  assertEquals(await Deno.readTextFile(`${h}/keyrack.db`), "x");
});

Deno.test("compat: Cloudflare creator label, header prefixes, feed URL, check user agent", () => {
  assertEquals(CREATOR_LABEL, "ks-cf-1"); // new creators: ks-cf-N (decided 2026-12-20)
  for (const old of ["keystand-creator", "keystand-token-creator", "keyrack-token-creator", "keygal-token-creator"]) {
    assert(CREATOR_LABELS.includes(old), old); // every older name is still a creator
  }
  assertEquals([...HEADER_PREFIXES], ["X-Keystand", "X-Keyrack", "X-KeyGal"]);
  assertEquals(FEED_URL, "https://recipes.keystand.dev/v1/recipes.json");
  assertEquals(CHECK_UA, "keystand/0.2");
});

Deno.test("compat: the SQLite ledger opens through the ~/.keyrack symlink (a helper started before the move)", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack`);
  const early = new LedgerDb(`${h}/.keyrack`); // the path a process had before another one moved the folder
  assertEquals(await dataHome(h), `${h}/.keystand`);
  await early.save([]);
  assertEquals(await early.load(), []);
  early.close();
  assert(await Deno.stat(`${h}/.keystand/keystand.db`).then(() => true), "the database is in the real folder");
});

Deno.test("compat: losing the move race to another process uses ~/.keystand, never a recreated ~/.keyrack", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack`);
  await Deno.writeTextFile(`${h}/.keyrack/ledger.json`, "{}");
  // the other process renames first (and hasn't left its symlink yet); our rename then fails
  setRenameForTests(async (from, to) => {
    await Deno.rename(from, to);
    throw new Error("ENOENT: the other process won");
  });
  try {
    assertEquals(await dataHome(h), `${h}/.keystand`);
  } finally {
    setRenameForTests(null);
  }
  assertEquals(await Deno.readTextFile(`${h}/.keystand/ledger.json`), "{}");
  assert(!(await Deno.lstat(`${h}/.keyrack`).then(() => true, () => false)), "no ~/.keyrack recreated");
  // a rename that fails with nothing moved: read the old folder where it is
  const g = await tempHome();
  await Deno.mkdir(`${g}/.keyrack`);
  setRenameForTests(() => Promise.reject(new Error("EBUSY")));
  try {
    assertEquals(await dataHome(g), `${g}/.keyrack`);
  } finally {
    setRenameForTests(null);
  }
});

// ---- carried over from tests/test_rename_compat.py before the Python build was removed ----

Deno.test("compat: no old folder -> ~/.keystand is the answer and nothing is created", async () => {
  const h = await tempHome();
  assertEquals(await dataHome(h), `${h}/.keystand`);
  assertEquals([...Deno.readDirSync(h)].length, 0);
});

Deno.test("compat: a CLI's first run moves ~/.keyrack, leaves a symlink, and reads (never rewrites) old fields", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack`);
  const cfg = JSON.stringify({ version: 1, install_salt: "ab".repeat(16), sinks: { op: { vault: "Work" } } });
  await Deno.writeTextFile(`${h}/.keyrack/config.json`, cfg);
  await fakeTools(h); // fake security / secret-tool first on PATH; no other store tool is reachable
  const r = await tsCli(["stores", "--json"], h, ROOT, { env: { PATH: `${h}/fakebin:/usr/bin:/bin` } });
  assertEquals(r.code, 0, r.stderr);
  assertEquals(JSON.parse(r.stdout).schema, "keystand.stores/1");
  assert(await isLink(`${h}/.keyrack`));
  assertEquals(await Deno.readTextFile(`${h}/.keystand/config.json`), cfg);
});

Deno.test("compat: up reads an old .keyrack.json (no 'no .keystand.json')", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/p`);
  await Deno.writeTextFile(`${h}/p/.keyrack.json`, JSON.stringify({ stores: ["env"], sites: {} }));
  const r = await tsCli(["up", "--dry-run"], h, `${h}/p`, { env: { KEYSTAND_NEXT_PORT: "1" } });
  assert(!(r.stdout + r.stderr).includes("no .keystand.json"), r.stdout + r.stderr);
  assert((r.stdout + r.stderr).includes("lists no sites"), r.stdout + r.stderr);
});

Deno.test("compat: project files - .keygal.json sinks read as stores (site level too); the newest file wins", async () => {
  const r = await tempHome();
  await Deno.writeTextFile(
    `${r}/.keygal.json`,
    JSON.stringify({ sinks: ["env"], sink_options: {}, sites: { example: { sinks: ["env"] } } }),
  );
  const d = await loadProject(r);
  assertEquals([d.stores, d.sites.example.stores], [["env"], ["env"]]);
  assert(!("sinks" in d) && !("sinks" in d.sites.example));
  await Deno.writeTextFile(`${r}/.keyrack.json`, JSON.stringify({ stores: ["keychain"] }));
  assertEquals((await loadProject(r)).stores, ["keychain"]);
  await Deno.writeTextFile(`${r}/.keystand.json`, JSON.stringify({ stores: ["env", "keychain"] }));
  assertEquals((await loadProject(r)).stores, ["env", "keychain"]);
});

Deno.test("compat: sites.json in the keyrack.sites/1 or keygal.sites/1 schema is read; written schemas are keystand", () => {
  for (const old of ["keygal", "keyrack"]) {
    const d = normalizeSites({
      schema: `${old}.sites/1`,
      profiles: { "a@example.com": {} },
      sites: { example: [{ profile: "a@example.com", state: "signed-in" }] },
    });
    assertEquals(d.schema, "keystand.sites/1");
    assert("example" in d.sites);
  }
  assertEquals(
    [RESULT_SCHEMA, ROTATE_SCHEMA, WHERE_SCHEMA, SITES_SCHEMA],
    ["keystand.result/1", "keystand.rotate/1", "keystand.where/2", "keystand.sites/1"],
  );
  assertEquals(ISSUES_REPO, "keystandhq/keystand");
});

Deno.test("compat: the helper reads X-Keystand*, then X-Keyrack*, then X-KeyGal* (profile and engine too)", () => {
  const req = (h: Record<string, string>) => new Request("http://127.0.0.1/next", { headers: h });
  for (const p of HEADER_PREFIXES) assertEquals(hdr(req({ [p]: "1" }), ""), "1");
  assertEquals(hdr(req({ "X-KeyGal-Profile": "c@example.com" }), "-Profile"), "c@example.com");
  assertEquals(
    hdr(req({ "X-Keyrack-Profile": "b@example.com", "X-KeyGal-Profile": "c@example.com" }), "-Profile"),
    "b@example.com",
  );
  assertEquals(
    hdr(req({ "X-Keystand-Engine": "9", "X-Keyrack-Engine": "8", "X-KeyGal-Engine": "7" }), "-Engine"),
    "9",
  );
  assertEquals(hdr(req({ "X-Other": "1" }), ""), null);
});

Deno.test("compat: the CLI sends both X-Keystand and X-Keyrack (a helper from before the rename still answers)", async () => {
  const seen: Record<string, string> = {};
  const ac = new AbortController();
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, signal: ac.signal, onListen: () => {} }, (r) => {
    for (const [k, v] of r.headers) if (k.startsWith("x-key")) seen[k] = v;
    return new Response("{}");
  });
  const saved = Deno.env.get("KEYSTAND_NEXT_PORT");
  Deno.env.set("KEYSTAND_NEXT_PORT", String(srv.addr.port));
  try {
    const [st] = await call(await tempHome(), "GET", "/health");
    assertEquals(st, 200);
  } finally {
    if (saved === undefined) Deno.env.delete("KEYSTAND_NEXT_PORT");
    else Deno.env.set("KEYSTAND_NEXT_PORT", saved);
    ac.abort();
    await srv.finished;
  }
  assertEquals(seen, { "x-keystand": "1", "x-keyrack": "1" });
});

for (const svc of ["keyrack-fingerprint", "keygal-fingerprint"]) {
  Deno.test(`compat: a secret-tool salt under the old service ${svc} is used`, async () => {
    const home = await tempHome();
    const t = await fakeTools(home);
    const salt = "9f".repeat(32);
    await Deno.writeTextFile(
      `${t.state}/secret-tool.json`,
      JSON.stringify({ items: [{ label: "x", attrs: { service: svc, account: "salt:install" }, secret: salt }] }),
    );
    const run = (argv: string[], o: any = {}) => runCli(argv, { ...o, binary: `${home}/fakebin/${argv[0]}` });
    const got = await new FP.SaltStore(`${home}/.keystand`, "secret-tool", run).get();
    assertEquals([...got].map((b) => b.toString(16).padStart(2, "0")).join(""), salt);
  });
}
