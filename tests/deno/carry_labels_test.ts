// Naming keys and picking one, carried over from tests/test_labels.py when the Python build was removed: label
// rules, id references, uniqueness per site and account, get --label/--id (never a silent pick, --id never mints),
// `keystand label`, `list --label`, and .keystand.json label/id. Fake CLIs and temp homes only.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, tempHome, tsCli } from "./_helpers.ts";
import { both, flowOf, type World } from "./_flowkit.ts";
import * as L from "../../src/core/labels.ts";
import { checkProject, ConfigError } from "../../src/core/config.ts";
import { takenBy } from "../../src/helper/flow.ts";
import { Secret } from "../../src/helper/stores/base.ts";

allowTestRoots();

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEYS = ["Aa", "Bb", "Cc", "Dd"].map((s) => "ex_" + hexu() + s.repeat(12));

Deno.test("labels: the rules for a name (no key, no email, no spaces, max 128)", () => {
  for (const good of ["prod", "ci-runner", "dev.local", "A1_b", "x".repeat(128)]) assertEquals(L.check(good), good);
  for (
    const bad of [
      "",
      "-x",
      "has space",
      "x".repeat(129),
      "me@example.com",
      "sk-" + "a1b2c3d4".repeat(4),
      "ex_" + "Ab12".repeat(8),
      null,
      3,
      "a/b",
      "prod\n",
    ]
  ) {
    let threw = false;
    try {
      L.check(bad);
    } catch (e) {
      threw = e instanceof L.LabelError;
    }
    assert(threw, JSON.stringify(bad));
  }
});

Deno.test("labels: id references - exact, unique prefix of 4+ hex, never a guess", () => {
  const es = [{ id: "abc111111111" }, { id: "abc222222222" }, { id: "def333333333" }];
  assertEquals(L.resolveId(es, "def3")[0]!.id, "def333333333");
  assertEquals(L.resolveId(es, "abc111111111")[0]!.id, "abc111111111");
  assertEquals(L.resolveId(es, "abc1")[0]!.id, "abc111111111");
  const [e, prob] = L.resolveId(es, "abcd");
  assert(e === null && prob!.includes("no key"));
  assertEquals(L.resolveId(es, "abc")[0], null); // 3 characters: too short to be an id
  const amb = L.resolveId([...es, { id: "abc1aaaaaaaa" }], "abc1");
  assertEquals([amb[0], amb[2].length], [null, 2]);
  assertEquals(L.resolveId(es, "ABC1")[0], null);
});

Deno.test("labels: unique per site and account among live keys (unknown account = the same)", () => {
  const es = [
    { id: "a".repeat(12), site: "x", status: "active", label: "prod", account: "one" },
    { id: "b".repeat(12), site: "x", status: "revoked", label: "old", account: "one" },
  ];
  assert(takenBy(es, "x", "prod", "one"));
  assert(takenBy(es, "x", "prod", null));
  assert(!takenBy(es, "x", "prod", "two"));
  assert(!takenBy(es, "y", "prod", "one"));
  assert(!takenBy(es, "x", "old", "one"));
  assert(!takenBy(es, "x", "prod", "one", "a".repeat(12)));
});

Deno.test("labels: .keystand.json label and id are validated", () => {
  checkProject({ sites: { openai: { label: "ci-runner" }, groq: { id: "abcd1234" } } });
  for (const bad of [{ label: "two words" }, { label: 3 }, { id: "xyz" }, { id: "abcd", label: "x" }]) {
    let threw = false;
    try {
      checkProject({ sites: { openai: bad } });
    } catch (e) {
      threw = e instanceof ConfigError;
    }
    assert(threw, JSON.stringify(bad));
  }
});

// ---------------- get --label / --id over the flow ----------------
interface LW extends World {
  minted: string[];
  labels: (string | null)[];
}

function getter(w: LW) {
  return async (o: Record<string, any> = {}, site = "example") =>
    await (await flowOf(w)).get(site, {
      varName: site === "example" ? "EXAMPLE_API_KEY" : "OTHER_API_KEY",
      envFile: `${w.proj}/.env`,
      recipe: null,
      check: null,
      mint: (label: string | null) => {
        const key = KEYS[w.minted.length];
        w.minted.push(key);
        w.labels.push(label);
        return Promise.resolve({ key });
      },
      label: "keystand-proj",
      prefix: "ex_",
      ...o,
    });
}
const lw = (w: World) => Object.assign(w, { minted: [] as string[], labels: [] as (string | null)[] }) as LW;
const revoke = async (w: World, id: string) =>
  await w.ledger.edit((es) => {
    for (const e of es) if (e.id === id) e.status = "revoked";
  });

both(
  "labels flow: --label mints with that name (on the site too) and reuses it; no filter -> ambiguous",
  async (w0) => {
    const w = lw(w0), get = getter(w);
    const a = await get({ pickLabel: "prod" }), b = await get({ pickLabel: "dev" });
    assertEquals([a.action, b.action, w.labels], ["minted", "minted", ["prod", "dev"]]);
    let r = await get({ pickLabel: "prod" });
    assertEquals([r.action, r.key_id, r.label], ["reused", a.key_id, "prod"]);
    r = await get();
    assertEquals([r.status, r.action, r.exit], ["needs_human", "ambiguous", 2]);
    for (const c of r.candidates) {
      assertEquals(Object.keys(c).sort(), [
        "account",
        "createdAt",
        "hint",
        "key_id",
        "label",
        "perms",
        "scope",
        "site",
        "status",
      ]);
    }
    assert(r.human.action.includes("--id") || r.human.then.includes("--id"), JSON.stringify(r.human));
    const blob = JSON.stringify(r);
    for (const k of KEYS) assert(!blob.includes(k));
    assertEquals((await get({ reuseOnly: true })).action, "ambiguous");
    assertEquals(w.minted.length, 2);
  },
  { git: true },
);

both("labels flow: exactly one key matching the perms keeps the old behaviour", async (w0) => {
  const w = lw(w0), get = getter(w);
  await get({ perms: ["r2:read"] });
  await get({ perms: ["r2:write"] });
  assertEquals((await get({ perms: ["r2:write"] })).action, "reused");
  assertEquals((await get({ perms: ["r2:read"] })).action, "reused");
  assertEquals((await get()).action, "ambiguous");
  assertEquals(w.minted.length, 2);
}, { git: true });

both("labels flow: --id picks, refuses unknown / revoked / other-site / lacking perms, and never mints", async (w0) => {
  const w = lw(w0), get = getter(w);
  const a = await get({ pickLabel: "prod" }), b = await get({ pickLabel: "dev" });
  assertEquals((await get({ pickId: b.key_id.slice(0, 6) })).key_id, b.key_id);
  let r = await get({ pickId: "ffffffff" });
  assertEquals([r.status, r.action, r.exit], ["needs_human", "not_found", 2]);
  assert(r.human.action.includes("no key ffffffff"), r.human.action);
  r = await get({ pickId: a.key_id, perms: ["admin"] });
  assert(r.exit === 2 && r.human.action.includes("admin"), JSON.stringify(r));
  r = await get({ pickId: a.key_id }, "other");
  assert(r.exit === 2 && r.human.action.includes("is a example key"), r.human?.action);
  await revoke(w, a.key_id);
  r = await get({ pickId: a.key_id });
  assertEquals([r.exit, r.action], [2, "not_found"]);
  assert(r.human.action.includes("revoked"), r.human.action);
  assertEquals((await get({ pickId: a.key_id, mint: null })).exit, 2);
  assertEquals((await get({ pickId: a.key_id, isNew: true })).status, "error");
  assertEquals((await get({ pickId: a.key_id, pickLabel: "x" })).status, "error");
  assertEquals(w.minted.length, 2);
}, { git: true });

both(
  "labels flow: a label held by a revoked or another site's key just mints; a live key lacking perms is label_taken",
  async (w0) => {
    const w = lw(w0), get = getter(w);
    const a = await get({ pickLabel: "prod", perms: ["r2:read"] });
    let r = await get({ pickLabel: "prod", perms: ["r2:write"] });
    assertEquals([r.action, r.exit, r.candidates[0].key_id], ["label_taken", 2, a.key_id]);
    assert(r.human.action.includes("r2:write"), r.human.action);
    assertEquals((await get({ pickLabel: "prod", isNew: true })).action, "label_taken");
    await revoke(w, a.key_id);
    r = await get({ pickLabel: "prod" });
    assertEquals([r.action, r.label], ["minted", "prod"]);
    r = await get({ pickLabel: "prod" }, "other");
    assertEquals([r.action, r.label], ["minted", "prod"]);
    assertEquals(w.minted.length, 3);
  },
  { git: true },
);

both("labels flow: a new label that looks like a key or an email is an error; reuse-only asks to mint", async (w0) => {
  const w = lw(w0), get = getter(w);
  for (const bad of ["me@example.com", "ex_" + "Ab12".repeat(8)]) {
    assertEquals((await get({ pickLabel: bad })).status, "error", bad);
  }
  assertEquals(w.minted, []);
  assertEquals((await get({ pickLabel: "prod", reuseOnly: true })).action, "mint_needed");
}, { git: true });

both("labels flow: import keeps labels unique ('already used'); the same key again is fine", async (w0) => {
  const fl = await flowOf(w0);
  const o = { varName: "EXAMPLE_API_KEY", label: "prod" };
  assertEquals((await fl.importKey("example", new Secret(KEYS[0]), o)).status, "ok");
  const r = await fl.importKey("example", new Secret(KEYS[1]), o);
  assert(r.status === "error" && r.error.includes("already used"), JSON.stringify(r));
  assertEquals((await fl.importKey("example", new Secret(KEYS[0]), o)).status, "ok");
  assertEquals((await fl.importKey("example", new Secret(KEYS[1]), { ...o, label: "me@example.com" })).status, "error");
});

// ---------------- the CLI: keystand label, list --label ----------------
const SEED = [
  {
    id: "aaaaaaaaaaaa",
    site: "openrouter",
    status: "active",
    hint: "or_aaaa…aaaa",
    v: 2,
    label: "keyrack-app-2026-12-01",
    account: "one",
    pointers: [],
    pending: [],
    createdAt: "2026-12-01",
    siteRecord: { confidence: "strong", rowBy: "rowText", rowMatch: "keyrack-app-2026-12-01(xyz)" },
  },
  {
    id: "aaaabbbbbbbb",
    site: "openrouter",
    status: "active",
    hint: "or_bbbb…bbbb",
    v: 2,
    label: "prod",
    account: "one",
    pointers: [],
    pending: [],
    createdAt: "2026-12-02",
    perms: ["admin"],
    scope: {},
  },
  {
    id: "cccccccccccc",
    site: "openai",
    status: "active",
    hint: "sk-cccc…cccc",
    v: 2,
    label: "ci-runner",
    pointers: [],
    pending: [],
    createdAt: "2026-12-03",
  },
  {
    id: "dddddddddddd",
    site: "openrouter",
    status: "revoked",
    hint: "or_dddd…dddd",
    v: 2,
    label: "ci-old",
    account: "one",
    pointers: [],
    pending: [],
    createdAt: "2026-11-01",
  },
];

async function seeded() {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keystand`);
  await Deno.writeTextFile(`${h}/.keystand/ledger.json`, JSON.stringify(SEED));
  const cli = (...a: string[]) => tsCli(a, h, h, { env: { KEYSTAND_NEXT_PORT: "1" } });
  const ledger = async () => {
    const r = await cli("list", "--json");
    return Object.fromEntries(JSON.parse(r.stdout).keys.map((k: any) => [k.id, k]));
  };
  return { h, cli, ledger };
}

Deno.test("label CLI: rename keeps the site's name (siteLabel) and says it's the ledger only", async () => {
  const { cli, h } = await seeded();
  let r = await cli("label", "aaaaaaaa", "staging");
  assertEquals(r.code, 0, r.stderr);
  assert(r.stdout.includes("renamed keyrack-app-2026-12-01 -> staging") && r.stdout.includes("ledger only"), r.stdout);
  r = await cli("label", "aaaaaaaaaaaa", "stage2", "--json");
  const d = JSON.parse(r.stdout);
  assertEquals([r.code, d.schema, d.label, d.previous, d.siteLabel], [
    0,
    "keystand.label/1",
    "stage2",
    "staging",
    "keyrack-app-2026-12-01",
  ]);
  const e = JSON.parse(await Deno.readTextFile(`${h}/.keystand/ledger.json`)).find((x: any) => x.id === "aaaaaaaaaaaa");
  assertEquals([e.label, e.siteLabel], ["stage2", "keyrack-app-2026-12-01"]);
  assert(e.labelAt);
});

Deno.test("label CLI: uniqueness (live, same site), validation, ambiguous and unknown references", async () => {
  const { cli, h } = await seeded();
  let r = await cli("label", "aaaaaaaa", "prod");
  assertEquals(r.code, 2);
  assert(r.stderr.includes("already the name of live openrouter key aaaabbbbbbbb"), r.stderr);
  r = await cli("label", "aaaaaaaa", "ci-runner", "--json"); // another site's name: fine
  assertEquals([r.code, JSON.parse(r.stdout).status], [0, "ok"]);
  assertEquals((await cli("label", "aaaabbbb", "ci-old")).code, 0); // a revoked key's name: fine
  for (const bad of ["me@example.com", "or_" + "Ab12".repeat(8), "two words", ""]) {
    const code = (await cli("label", "cccc", bad)).code;
    assert(bad === "" ? code === 2 : code === 1, `${bad}: ${code}`); // an empty name is a usage error
  }
  r = await cli("label", "aaaa", "x1", "--json");
  const d = JSON.parse(r.stdout);
  assertEquals([r.code, d.status, d.candidates.length], [2, "ambiguous", 2]);
  assertEquals((await cli("label", "eeee", "x1")).code, 1);
  const e = JSON.parse(await Deno.readTextFile(`${h}/.keystand/ledger.json`)).find((x: any) => x.id === "cccccccccccc");
  assertEquals(e.label, "ci-runner");
});

Deno.test("list --label: the label right after the id; globs; the site's own name shown after a rename", async () => {
  const { cli } = await seeded();
  let r = await cli("list");
  const line = r.stdout.split("\n").find((l) => l.startsWith("cccccccccccc"))!;
  assertEquals(line.split(/\s+/)[1], "ci-runner", line);
  r = await cli("list", "--json", "--label", "ci-*");
  assertEquals(JSON.parse(r.stdout).keys.map((k: any) => k.id), ["cccccccccccc", "dddddddddddd"]);
  assert((await cli("list", "--label", "nomatch*")).stdout.includes("(no keys match)"));
  await cli("label", "aaaaaaaa", "staging");
  r = await cli("list", "--label", "stag*");
  assert(r.stdout.includes("staging (on site: keyrack-app-2026-12-01)"), r.stdout);
});

Deno.test("resolve: an exact pending id names a pending row, even when two rows share a label", () => {
  const rows = [
    { id: "pending-1a2b3c4d", label: "creator", status: "pending" },
    { id: "pending-5e6f7a8b", label: "creator", status: "pending" },
    { id: "cba10c09061f", label: "creator", status: "active" },
  ];
  assertEquals(L.resolve(rows, "pending-1a2b3c4d")[0]?.id, "pending-1a2b3c4d");
  assertEquals(L.resolve(rows, "pending-1a2b")[0], null); // only the whole id
  assertEquals(L.resolve(rows, "creator")[0]?.id, "cba10c09061f"); // a label still prefers the live key
});

Deno.test("labels: a site name resolves to its one live key, several give candidates, never a pick", () => {
  const es = [
    { id: "aaa111111111", label: "x", site: "deepgram", status: "active" },
    { id: "bbb222222222", label: "y", site: "groq", status: "active" },
    { id: "ccc333333333", label: "z", site: "groq", status: "active" },
    { id: "ddd444444444", label: "w", site: "deepgram", status: "revoked" },
  ];
  assertEquals(L.resolve(es, "deepgram")[0]!.id, "aaa111111111");
  const [hit, why, cands] = L.resolve(es, "groq");
  assertEquals(hit, null);
  assert(String(why).includes("2 live groq keys"), String(why));
  assertEquals(cands.length, 2);
  assertEquals(L.resolve(es, "nosuch")[0], null);
});

// The Windows run (2026-12-15): Deepgram and OpenRouter keys made the same day in folder "proj" were both labelled
// keystand-proj-2026-12-15. The default label names the site too.
Deno.test("default label: keystand-<site>-<folder>-<date>, distinct per site, a valid name", () => {
  const day = new Date("2026-12-15T06:00:00Z");
  const a = L.defaultLabel("deepgram", "/Users/x/proj", day);
  const b = L.defaultLabel("openrouter", "/Users/x/proj", day);
  assertEquals(a, "keystand-deepgram-proj-2026-12-15");
  assert(a !== b);
  assertEquals(L.defaultLabel("groq", "C:\\Users\\kstester\\My Project", day), "keystand-groq-my-project-2026-12-15");
  assertEquals(L.defaultLabel("groq", "/", day), "keystand-groq-project-2026-12-15");
  const long = L.defaultLabel("huggingface", "/w/" + "a-very-long-folder-name-for-an-app-xyz", day);
  assertEquals(long, "keystand-huggingface-a-very-long-folder-name-2026-12-15");
  for (const l of [a, b, long]) assert(L.shapeOk(l), l);
});
