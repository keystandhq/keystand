// Permissions and scope per key, carried over from tests/test_perms.py when the Python build was removed:
// validation, encode/decode, matching (no implicit hierarchy), unknown perms never satisfy a request, the ledger
// refuses invalid perms, and get reuse-vs-mint by perms (flow over the fake CLIs). Never verified with the site.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, tempHome, tsCli } from "./_helpers.ts";
import { both, flowOf, sha256, type World, writeCfg } from "./_flowkit.ts";
import * as P from "../../src/core/perms.ts";
import { Ledger } from "../../src/core/ledger.ts";
import { MintFailed, whyNone } from "../../src/helper/flow.ts";
import { KeyCtx, Query, Secret } from "../../src/helper/stores/base.ts";
import { make } from "../../src/helper/stores/registry.ts";

allowTestRoots();

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY_A = "ex_" + hexu() + "Aa".repeat(12);
const KEY_B = "ex_" + hexu() + "Bb".repeat(12);
const KEY_C = "ex_" + hexu() + "Cc".repeat(12);

function throwsPerms(fn: () => unknown, what: unknown) {
  try {
    fn();
  } catch (e) {
    assert(e instanceof P.PermsError, `${JSON.stringify(what)}: ${e}`);
    return;
  }
  throw new Error(`accepted ${JSON.stringify(what)}`);
}

Deno.test("perms: a Cloudflare group name with a digit (cf:l4-ddos-...) is not mistaken for a key; a long list is fine", () => {
  assertEquals(P.checkPerm("cf:l4-ddos-managed-ruleset-read"), "cf:l4-ddos-managed-ruleset-read");
  throwsPerms(() => P.checkPerm(["sk-proj-", "abc123", "def456", "ghi789", "jkl012"].join("")), "invalid permission");
  assertEquals(P.checkPerms(Array.from({ length: 300 }, (_, i) => `p${i}`)).length, 300);
});

Deno.test("perms: the permission allowlist (lowercase segments, no key, no email, at most 32, sorted unique)", () => {
  for (const good of ["r2:read", "zone:dns:edit", "workers:deploy", "admin", "*", "r2:*", "storage.objects_get-1"]) {
    assertEquals(P.checkPerm(good), good);
  }
  for (
    const bad of [
      "R2:read",
      "r2 read",
      "r2:",
      ":read",
      "r2::read",
      "-r2",
      "",
      "a".repeat(65),
      "me@example.com",
      "sk-" + "a1b2c3d4".repeat(4),
      "x".repeat(10) + "\n",
      3,
      null,
      "r2:read;rm",
    ]
  ) throwsPerms(() => P.checkPerm(bad), bad);
  throwsPerms(() => P.checkPerms(Array.from({ length: P.MAX_PERMS + 1 }, (_, i) => `p${i}`)), "too many");
  assertEquals(P.checkPerms(["b", "a", "b"]), ["a", "b"]);
});

Deno.test("perms: the scope allowlist (names and short ids only, never a key, token or email)", () => {
  assertEquals(P.checkScope({ zone: "example.com", bucket: "media" }), { bucket: "media", zone: "example.com" });
  for (
    const bad of [
      { Bucket: "media" },
      { bucket: "Media" },
      { bucket: "a b" },
      { b: "x@example.com" },
      { account: "0123456789abcdef0123456789abcdef" },
      { k: 1 },
      { "": "x" },
      Object.fromEntries(Array.from({ length: P.MAX_SCOPE + 1 }, (_, i) => [`k${i}`, "v"])),
      ["bucket=media"],
    ]
  ) throwsPerms(() => P.checkScope(bad), bad);
});

Deno.test("perms: CLI values, encode/decode (plain and base32 tag-safe), junk decodes to null", () => {
  assertEquals(P.parsePerms(["r2:write,r2:read", "admin"]), ["admin", "r2:read", "r2:write"]);
  assertEquals(P.parseScope(["bucket=media", "account=main,zone=example.com"]), {
    account: "main",
    bucket: "media",
    zone: "example.com",
  });
  throwsPerms(() => P.parseScope(["bucket"]), "bucket");
  const perms = ["r2:*", "zone:dns:edit"], scope = { bucket: "media" };
  for (const enc of [P.encode(perms, scope), P.encodeB32(perms, scope)]) assertEquals(P.decode(enc), [perms, scope]);
  assert(/^[a-z0-9_-]+$/.test(P.encodeB32(perms, scope)));
  assertEquals(P.decode(P.encode([], {})), [[], {}]);
  for (const junk of [null, "", "no-separator", "R2:READ;", "b32-!!!", "a;bucket", "x".repeat(2000)]) {
    assertEquals(P.decode(junk), null, String(junk));
  }
});

Deno.test("perms: matching - subsets, wildcard segments only, no implicit hierarchy, scope", () => {
  const e = (perms?: string[], scope?: Record<string, string>) => ({
    ...(perms !== undefined ? { perms } : {}),
    ...(scope !== undefined ? { scope } : {}),
  });
  const x = e(["r2:read", "r2:write", "workers:deploy"]);
  assert(P.matches(x, ["r2:read"]) && P.matches(x, ["r2:read", "workers:deploy"]) && P.matches(x));
  assert(!P.matches(x, ["r2:read", "zone:dns:edit"]));
  assertEquals(P.missing(x, ["r2:read", "zone:dns:edit"]), ["zone:dns:edit"]);
  const w = e(["r2:*"]);
  assert(P.matches(w, ["r2:read"]) && P.matches(w, ["r2:write"]));
  assert(!P.matches(w, ["r2:bucket:read"]) && !P.matches(w, ["kv:read"]));
  assert(P.matches(e(["zone:*:edit"]), ["zone:dns:edit"]));
  assert(!P.matches(e(["r2:read"]), ["r2:*"]));
  assert(!P.matches(e(["*"]), ["r2:read"]) && !P.matches(e(["admin"]), ["r2:read"]) && !P.matches(e(["*"]), ["admin"]));
  assert(P.matches(e(["*"]), ["*"]) && P.matches(e(["admin"]), ["admin"]) && !P.matches(e(["r2:read"]), ["admin"]));
  const s = e(["r2:read"], { bucket: "media", account: "main" });
  assert(P.matches(s, [], { bucket: "media" }) && P.matches(s, ["r2:read"], { bucket: "media", account: "main" }));
  assert(!P.matches(s, [], { bucket: "logs" }) && !P.matches(s, [], { zone: "example.com" }));
  assertEquals(P.missing(s, ["r2:write"], { bucket: "logs" }), ["r2:write", "bucket=logs"]);
  assert(P.matches(e([], { bucket: "*" }), [], { bucket: "anything" }));
});

Deno.test("perms: unknown never matches a request; describe; whyNone names the gap", () => {
  assert(!P.known({}) && P.matches({}, [], {}) && !P.matches({}, ["r2:read"]));
  assertEquals(P.describe({}), "perms ?");
  assertEquals(P.describe({ perms: [], scope: {} }), "(none)");
  assertEquals(P.describe({ perms: ["r2:read"], scope: { bucket: "media" } }), "r2:read bucket=media");
  assertEquals(
    whyNone("cloudflare", [{ perms: ["r2:read"] }, {}], ["r2:write"], { bucket: "media" }),
    "2 cloudflare keys exist but none has r2:write on bucket=media " +
      "(1 with no perms recorded: `keystand perms <id> --set ...`)",
  );
  assertEquals(whyNone("cloudflare", [], ["r2:write"]), "");
});

Deno.test("perms: old entries read as unknown and save unchanged; the ledger refuses invalid perms or scope", async () => {
  const h = await tempHome();
  const l = new Ledger(`${h}/ledger.json`);
  await Deno.writeTextFile(
    `${h}/ledger.json`,
    JSON.stringify([{ id: "a".repeat(12), site: "example", status: "active", v: 2, pointers: [], pending: [] }]),
  );
  const e = (await l.load())[0];
  assert(!P.known(e));
  assertEquals(P.of(e), [[], {}]);
  assert(!(await l.needsMigration()));
  await l.edit((es) => {
    es[0].label = "x";
  });
  assert(!("perms" in (await l.load())[0]));
  const base = { v: 2, id: "c".repeat(12), site: "example", pointers: [], pending: [] };
  for (
    const bad of [{ perms: ["R2"] }, { scope: { bucket: "me@example.com" } }, { perms: "r2:read" }, {
      permsSource: "agent",
    }]
  ) {
    let threw = false;
    try {
      await l.save([{ ...base, ...bad }]);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
  await l.save([{
    ...base,
    perms: ["r2:read"],
    scope: { bucket: "media" },
    permsSource: "user",
    permsAt: "2026-12-04T00:00:00+00:00",
  }]);
});

// ---------------- get: reuse vs mint by perms ----------------
interface PW extends World {
  minted: string[];
}

function getter(w: PW) {
  return async (key: string, o: Record<string, any> = {}, home?: string) => {
    const fl = home ? await flowOf({ ...w, home }) : await flowOf(w);
    return await fl.get("example", {
      varName: "EXAMPLE_API_KEY",
      envFile: `${w.proj}/.env`,
      recipe: null,
      check: null,
      mint: (_label: string | null) => {
        w.minted.push(key);
        return Promise.resolve({ key });
      },
      label: "keystand-proj",
      prefix: "ex_",
      ...o,
    });
  };
}
const ledgerOf = (w: World) => w.ledger.load();

both("perms flow: no perms asked -> unchanged behaviour (nothing recorded, reuse)", async (w0) => {
  const w = Object.assign(w0, { minted: [] as string[] });
  const get = getter(w);
  const r = await get(KEY_A);
  assertEquals([r.action, r.perms ?? null], ["minted", null]);
  assert(!("perms" in (await ledgerOf(w))[0]));
  assertEquals((await get(KEY_B)).action, "reused");
  assertEquals(w.minted, [KEY_A]);
}, { git: true });

both(
  "perms flow: mint records the requested perms; a subset reuses; a missing perm or scope mints and says why",
  async (w0) => {
    const w = Object.assign(w0, { minted: [] as string[] });
    const get = getter(w);
    let r = await get(KEY_A, { perms: ["r2:read"], scope: { bucket: "media" } });
    assertEquals([r.action, r.perms, r.scope], ["minted", ["r2:read"], { bucket: "media" }]);
    const e = (await ledgerOf(w))[0];
    assertEquals([e.perms, e.scope, e.permsSource], [["r2:read"], { bucket: "media" }, "user"]);
    assert(e.permsAt);
    r = await get(KEY_B, { perms: ["r2:read"] });
    assertEquals([r.action, r.key_id], ["reused", e.id]);
    assertEquals((await get(KEY_B, { scope: { bucket: "media" } })).action, "reused");
    r = await get(KEY_B, { perms: ["r2:write"], scope: { bucket: "media" } });
    assertEquals(r.action, "minted");
    assert(r.notes[0].includes("1 example key exists but none has r2:write on bucket=media"), r.notes[0]);
    r = await get(KEY_C, { perms: ["r2:read"], scope: { bucket: "logs" } });
    assertEquals(r.action, "minted");
    assert(r.notes[0].includes("2 example keys exist but none has r2:read on bucket=logs"), r.notes[0]);
    const ids: Record<string, string> = {};
    for (const x of await ledgerOf(w)) ids[x.scope.bucket + ":" + x.perms.join(",")] = x.id;
    assertEquals((await get(KEY_C, { perms: ["r2:write"] })).key_id, ids["media:r2:write"]);
    assertEquals((await get(KEY_C, { scope: { bucket: "logs" } })).key_id, ids["logs:r2:read"]);
    assertEquals(w.minted.length, 3);
  },
  { git: true },
);

both(
  "perms flow: unknown perms never satisfy a request; reuse-only / no browser are needs_human with the reason",
  async (w0) => {
    const w = Object.assign(w0, { minted: [] as string[] });
    const get = getter(w);
    await get(KEY_A);
    let r = await get(KEY_B, { perms: ["r2:read"] });
    assertEquals(r.action, "minted");
    assert(r.notes[0].includes("no perms recorded"), r.notes[0]);
    r = await get(KEY_C, { perms: ["r2:write"], reuseOnly: true });
    assertEquals([r.status, r.action], ["needs_human", "mint_needed"]);
    assert(r.human.action.includes("none has r2:write"), r.human.action);
    r = await get(KEY_C, { perms: ["r2:write"], mint: null });
    assertEquals(r.status, "needs_human");
    assert(r.human.action.includes("none has r2:write"), r.human.action);
    assertEquals(w.minted, [KEY_A, KEY_B]);
  },
  { git: true },
);

both(
  "perms flow: a mint failure carries the reason as a hint; an invalid request is an error, not a mint",
  async (w0) => {
    const w = Object.assign(w0, { minted: [] as string[] });
    const get = getter(w);
    await get(KEY_A, { perms: ["r2:read"] });
    let caughtErr: unknown = null;
    try {
      await get(KEY_B, {
        perms: ["r2:write"],
        mint: () => Promise.reject(new MintFailed(504, { error: "The extension didn't answer." }, false)),
      });
    } catch (e) {
      caughtErr = e;
    }
    assert(caughtErr instanceof MintFailed, String(caughtErr));
    assert(
      String((caughtErr as any).body.hints[0]).includes("none has r2:write"),
      JSON.stringify((caughtErr as any).body),
    );
    const r = await get(KEY_B, { perms: ["R2:READ"] });
    assertEquals(r.status, "error");
    assertEquals(w.minted, [KEY_A]);
  },
  { git: true },
);

both("perms flow: recipe perms are recorded; a recipe that can't make the asked perms refuses to mint", async (w0) => {
  const w = Object.assign(w0, { minted: [] as string[] });
  const get = getter(w);
  const recipe = { site: "example", perms: ["r2:read", "r2:write"] };
  let r = await get(KEY_A, { recipe });
  const e = (await ledgerOf(w))[0];
  assertEquals([e.perms, e.scope, e.permsSource], [["r2:read", "r2:write"], {}, "recipe"]);
  assertEquals(r.perms, ["r2:read", "r2:write"]);
  r = await get(KEY_B, { recipe, perms: ["admin"] });
  assertEquals(r.status, "needs_human");
  assert(r.human.action.includes("can't make one with admin"), r.human.action);
  assert(!r.human.action.includes("keystand-py"), r.human.action);
  assertEquals(w.minted, [KEY_A]);
  r = await get(KEY_B, { recipe, perms: ["r2:write"], scope: { bucket: "media" }, isNew: true });
  assertEquals(r.action, "minted");
  assertEquals((await ledgerOf(w)).at(-1)!.permsSource, "user"); // the user named the scope
}, { git: true });

both("perms flow: import records perms (source import) and refuses a key-like or email perm", async (w0) => {
  const w = Object.assign(w0, { minted: [] as string[] });
  const fl = await flowOf(w);
  let r = await fl.importKey("example", new Secret(KEY_A), {
    varName: "EXAMPLE_API_KEY",
    perms: ["admin"],
    scope: { account: "main" },
  });
  assertEquals(r.status, "ok");
  const e = (await ledgerOf(w))[0];
  assertEquals([e.perms, e.scope, e.permsSource], [["admin"], { account: "main" }, "import"]);
  assertEquals((await getter(w)(KEY_B, { perms: ["admin"], scope: { account: "main" } })).action, "reused");
  r = await fl.importKey("example", new Secret(KEY_B), { varName: "EXAMPLE_API_KEY", perms: ["x@example.com"] });
  assertEquals(r.status, "error");
}, { git: true });

// a key stored with perms on one machine is adopted with them on another (fresh ledger, reuse_from the vault)
for (
  const [store, opts] of [
    ["op", { vault: "Keystand" }],
    ["bw", {}],
    ["gcp-sm", { project: "proj" }],
    ["aws-sm", { region: "us-east-1" }],
  ] as [string, Record<string, string>][]
) {
  both(
    `perms flow: adopted from ${store} with the stored perms; a request they can't meet isn't adopted`,
    async (w0) => {
      const w = Object.assign(w0, { minted: [] as string[] });
      const get = getter(w);
      const cfg = { default: ["env", store], stores: { [store]: opts } };
      await writeCfg(w.home, cfg);
      await get(KEY_A, { perms: ["r2:*", "zone:dns:edit"], scope: { bucket: "media" } });
      await get(KEY_B, { isNew: true }); // unknown perms; also stored there
      const home2 = `${w.home}/machine2`;
      await Deno.mkdir(home2);
      await writeCfg(home2, { ...cfg, reuse_from: [store] });
      await Deno.remove(`${w.f.state}/security.json`).catch(() => {}); // the Keychain is per machine
      const w2 = { ...w, home: home2, ledger: new Ledger(`${home2}/ledger.json`) };
      const get2 = getter(Object.assign(w2, { minted: w.minted }));
      let r = await get2(KEY_C, { perms: ["r2:read"], scope: { bucket: "media" } });
      assertEquals([r.action, r.key_id], ["adopted", (await sha256(KEY_A)).slice(0, 12)], JSON.stringify(r));
      const e = (await w2.ledger.load())[0];
      assertEquals([e.perms, e.scope, e.permsSource], [["r2:*", "zone:dns:edit"], { bucket: "media" }, "import"]);
      assertEquals(e.source, `adopted:${store}`);
      r = await get2(KEY_C, { perms: ["kv:write"], mint: null });
      assertEquals(r.status, "needs_human");
    },
    { git: true },
  );
}

both("perms flow: a store without metadata (pass) gives no perms back (adopted as unknown)", async (w0) => {
  await Deno.mkdir(`${w0.home}/pass`);
  await Deno.writeTextFile(`${w0.home}/pass/.gpg-id`, "fake\n");
  const s = make("pass", {}, { env: { PASSWORD_STORE_DIR: `${w0.home}/pass` }, home: w0.home });
  const sha = await sha256(KEY_A);
  await s.store(
    new KeyCtx({
      key_id: sha.slice(0, 12),
      site: "example",
      var: "EXAMPLE_API_KEY",
      sha256: sha,
      meta: P.encode(["r2:read"], {}),
    }),
    new Secret(KEY_A),
  );
  const found = await s.find(new Query("example"));
  assertEquals(await s.meta(found[0]), null);
});

// ---------------- the CLI: keystand perms, list --perm/--scope (tests/test_perms.py CliTest) ----------------
const CLI_SEED = [
  {
    id: "aaaaaaaaaaaa",
    site: "cloudflare",
    status: "active",
    hint: "cf_aaaa…aaaa",
    v: 2,
    pointers: [{ store: "keychain", loc: "cloudflare:aaaaaaaaaaaa", scope: {}, at: "" }],
    pending: [],
    perms: ["r2:read"],
    scope: { bucket: "media" },
    permsSource: "user",
    permsAt: "2026-12-04T00:00:00+00:00",
    createdAt: "2026-12-01",
  },
  {
    id: "bbbbbbbbbbbb",
    site: "cloudflare",
    status: "active",
    hint: "cf_bbbb…bbbb",
    v: 2,
    pointers: [],
    pending: [],
    perms: ["admin"],
    scope: {},
    permsSource: "import",
    createdAt: "2026-12-02",
  },
  {
    id: "cccccccccccc",
    site: "openai",
    status: "active",
    hint: "sk-cccc…cccc",
    v: 2,
    pointers: [],
    pending: [],
    createdAt: "2026-12-03",
  },
];

async function cliHome() {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keystand`);
  await Deno.writeTextFile(`${h}/.keystand/ledger.json`, JSON.stringify(CLI_SEED));
  const cli = (...a: string[]) => tsCli(a, h, h, { env: { KEYSTAND_NEXT_PORT: "1" } });
  const rows = async () => JSON.parse((await cli("list", "--json")).stdout).keys;
  return { cli, rows };
}

Deno.test("perms CLI: ambiguity names both keys; show says 'not checked with the site'; edits; bad values refused", async () => {
  const { cli, rows } = await cliHome();
  let r = await cli("perms", "cloudflare");
  assertEquals(r.code, 2);
  assert(r.stderr.includes("aaaaaaaaaaaa") && r.stderr.includes("bbbbbbbbbbbb"), r.stderr);
  r = await cli("perms", "cloudflare", "--json");
  assertEquals(JSON.parse(r.stdout).status, "ambiguous");
  r = await cli("perms", "openai");
  assert(r.code === 0 && r.stdout.includes("perms: unknown"), r.stdout);
  r = await cli("perms", "aaaa");
  for (const w of ["perms: r2:read", "scope: bucket=media", "not checked with the site"]) {
    assert(r.stdout.includes(w), `${w}: ${r.stdout}`);
  }
  r = await cli(
    "perms",
    "aaaa",
    "--add",
    "r2:write,workers:deploy",
    "--rm",
    "r2:read",
    "--scope",
    "account=main",
    "--unscope",
    "bucket",
    "--json",
  );
  const d = JSON.parse(r.stdout);
  assertEquals([r.code, d.perms, d.scope, d.permsSource], [
    0,
    ["r2:write", "workers:deploy"],
    { account: "main" },
    "user",
  ]);
  assertEquals(JSON.parse((await cli("perms", "openai", "--set", "zone:dns:edit", "--json")).stdout).perms, [
    "zone:dns:edit",
  ]);
  assertEquals((await cli("perms", "cccc", "--add", "Bad Perm")).code, 1);
  assertEquals((await cli("perms", "cccc", "--scope", "k=me@example.com")).code, 1);
  assertEquals((await cli("perms", "nosuch")).code, 1);
  assertEquals((await rows()).find((k: any) => k.id === "cccccccccccc").perms, ["zone:dns:edit"]);
});

Deno.test("list: perms shown, filtered by --perm/--scope; unknown is 'perms: not recorded'; a bad filter is an error", async () => {
  const { cli } = await cliHome();
  let r = await cli("list");
  for (const w of ["[perms: r2:read bucket=media]", "[perms: admin]", "[perms: not recorded]"]) {
    assert(r.stdout.includes(w), `${w}: ${r.stdout}`);
  }
  r = await cli("list", "--json", "--perm", "r2:read", "--scope", "bucket=media");
  const keys = JSON.parse(r.stdout).keys;
  assertEquals(keys.map((k: any) => k.id), ["aaaaaaaaaaaa"]);
  assertEquals([keys[0].perms, keys[0].scope, keys[0].permsSource], [["r2:read"], { bucket: "media" }, "user"]);
  assertEquals(JSON.parse((await cli("list", "--json")).stdout).keys[2].perms, null);
  assert((await cli("list", "--perm", "kv:write")).stdout.includes("(no keys match)"));
  assertEquals((await cli("list", "--perm", "BAD")).code, 1);
});
