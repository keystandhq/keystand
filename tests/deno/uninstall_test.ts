// `keystand uninstall`: the dry run changes nothing, the revoke goes through the normal revoke seam and skips keys
// Keystand never revokes, the destructive parts refuse without a person at a terminal, a typed yes is required.
// Fakes only: a temp data folder, a temp ledger, no helper, no browser, no real ~/.keystand.
import { assert, assertEquals } from "./_assert.ts";
import { fakeTest } from "./_fakes.ts";
import { LedgerDb } from "../../src/core/db.ts";
import { cmdUninstall, io, OURS, planKeys } from "../../src/cli/uninstall.ts";

type Obj = Record<string, any>;
const E = (id: string, o: Obj = {}): Obj => ({
  id,
  site: "mockdash",
  account: "me@example.com",
  status: "active",
  label: `key-${id.slice(-2)}`,
  hint: "mk_abcd…77qq",
  createdAt: "2026-12-01T00:00:00+00:00",
  source: "extension",
  owner: "yours",
  valueKnown: true,
  sha256: "a".repeat(64),
  pointers: [{ store: "env", loc: "proj" }],
  pending: [],
  v: 2,
  siteRecord: { display: "mk_ab12••••77qq", confidence: "strong", rowBy: "siteKeyId", siteKeyId: "key_1" },
  ...o,
});

async function rig(f: { home: string }, entries: Obj[]) {
  const home = `${f.home}/.keystand`;
  await Deno.mkdir(`${home}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${home}/config.json`, "{}");
  await Deno.writeTextFile(`${home}/my-notes.txt`, "mine");
  const lg = new LedgerDb(home);
  await lg.save(entries);
  lg.close();
  const lines: string[] = [], errs: string[] = [];
  const ctx = {
    home,
    places: { userRecipes: `${home}/recipes`, devRecipes: null, feedDir: `${home}/feed`, bundled: null },
    repo: null,
    registry: null,
    out: (s = "") => lines.push(s),
    err: (s: string) => errs.push(s),
  };
  const calls = { revoked: [] as string[], asked: [] as string[], autostartOff: 0, pw: 0 };
  const run = async (flags: Obj, o: { human?: boolean; answers?: string[]; exits?: Record<string, number> } = {}) => {
    const saved = { ...io };
    io.isHuman = () => !!o.human;
    io.ask = (q) => (calls.asked.push(q), (o.answers ?? []).shift() ?? null);
    io.revoke = (_c, e) => {
      calls.revoked.push(e.id);
      const exit = o.exits?.[e.id] ?? 0;
      return Promise.resolve({ exit, said: exit ? "the row isn't pinned" : "" });
    };
    io.autostartState = () => Promise.resolve({ state: "on", mechanism: "LaunchAgent" });
    io.autostartOff = () => (calls.autostartOff++, Promise.resolve(true));
    io.forgetPlaywright = () => (calls.pw++, Promise.resolve(0));
    io.keysPage = () => Promise.resolve("https://mockdash.test/keys");
    io.legacyLinks = () => [];
    lines.length = 0;
    errs.length = 0;
    try {
      const code = await cmdUninstall(ctx as any, [], flags);
      const text = lines.join("\n");
      let json: Obj | null = null;
      if (flags["--json"]) json = JSON.parse(text);
      return { code, text, err: errs.join("\n"), json };
    } finally {
      Object.assign(io, saved);
    }
  };
  const exists = async (p: string) => await Deno.stat(`${home}/${p}`).then(() => true, () => false);
  return { home, run, calls, exists };
}

const MIX = () => [
  E("a00000000001"),
  E("a00000000002", { origin: "discovered", valueKnown: false }),
  E("a00000000003", { source: "import", owner: "yours" }),
  E("a00000000004", { status: "revoked" }),
];

Deno.test("planKeys: only live Keystand-made keys are revoked; found and imported ones are skipped, revoked ones omitted", () => {
  const p = planKeys(MIX());
  assertEquals(p.map((r) => [r.id, r.plan]), [["a00000000001", "revoke"], ["a00000000002", "skip"], [
    "a00000000003",
    "skip",
  ]]);
  assert(p[1].why!.includes("never revoked"));
});

Deno.test("OURS: Keystand's files match, a stranger's don't", () => {
  for (const n of ["ledger.json", "keystand.db", "keystand.db-wal", "config.json.bak-x", "recipes", "feed", "next"]) {
    assert(OURS.test(n), n);
  }
  for (const n of ["my-notes.txt", "feed-signing.private.json", "bin", ".env"]) assert(!OURS.test(n), n);
});

fakeTest("dry run lists the keys and changes nothing; an agent (--json) may run it", async (f) => {
  const r = await rig(f, MIX());
  const h = await r.run({}, { human: true });
  assertEquals(h.code, 0);
  assert(h.text.includes("a00000000001") && h.text.includes("never revoked") || h.text.includes("Never revoked"));
  assert(!h.text.includes("mk_abcd"), "no hint in the dry run");
  const j = await r.run({ "--json": true }, { human: false });
  assertEquals(j.code, 0);
  assertEquals(j.json!.uninstall.dry_run, true);
  assertEquals(j.json!.uninstall.keys.length, 3);
  assertEquals(j.json!.uninstall.data_dir.left_in_place, ["my-notes.txt"]);
  assertEquals(r.calls.revoked, []);
  assertEquals([r.calls.asked, r.calls.autostartOff, r.calls.pw], [[], 0, 0]);
  assert(await r.exists("config.json") && await r.exists("recipes") && await r.exists("keystand.db"));
});

fakeTest("--revoke-keys and --remove-data refuse without a person at a terminal, doing nothing", async (f) => {
  const r = await rig(f, MIX());
  for (
    const flags of [{ "--revoke-keys": true }, { "--remove-data": true }, { "--revoke-keys": true, "--json": true }]
  ) {
    const x = await r.run(flags, { human: false, answers: ["yes", "yes"] });
    assertEquals(x.code, 2);
  }
  assertEquals(r.calls.revoked, []);
  assertEquals([r.calls.asked, r.calls.autostartOff], [[], 0]);
  assert(await r.exists("config.json"));
});

fakeTest("--revoke-keys without a typed yes revokes nothing", async (f) => {
  const r = await rig(f, MIX());
  const x = await r.run({ "--revoke-keys": true }, { human: true, answers: ["y"] });
  assertEquals(x.code, 2);
  assertEquals(r.calls.revoked, []);
});

fakeTest(
  "--revoke-keys revokes only the Keystand-made key through the revoke seam; a refusal is 'revoke by hand'",
  async (f) => {
    const r = await rig(f, [E("a00000000001"), E("a00000000005"), ...MIX().slice(1)]);
    const x = await r.run({ "--revoke-keys": true }, {
      human: true,
      answers: ["yes"],
      exits: { a00000000005: 2 },
    });
    assertEquals(r.calls.revoked, ["a00000000001", "a00000000005"]); // each once, never the found/imported ones
    assertEquals(x.code, 2); // one left to revoke by hand
    assert(x.text.includes("revoke by hand") && x.text.includes("https://mockdash.test/keys"));
    assert(x.text.includes("brew uninstall keystand"));
    assert(await r.exists("config.json"), "no data removed without --remove-data");
    assertEquals(r.calls.autostartOff, 0);
  },
);

fakeTest("--revoke-keys: all revoked is exit 0", async (f) => {
  const r = await rig(f, [E("a00000000001")]);
  const x = await r.run({ "--revoke-keys": true }, { human: true, answers: ["yes"] });
  assertEquals(x.code, 0);
  assertEquals(r.calls.revoked, ["a00000000001"]);
});

fakeTest("--remove-data needs its own yes; declined leaves everything", async (f) => {
  const r = await rig(f, [E("a00000000001")]);
  const x = await r.run({ "--remove-data": true }, { human: true, answers: ["no"] });
  assertEquals(x.code, 2);
  assertEquals([r.calls.autostartOff, r.calls.pw], [0, 0]);
  assert(await r.exists("config.json") && await r.exists("keystand.db"));
});

fakeTest("--remove-data after yes removes Keystand's files and the login start, leaves what isn't ours", async (f) => {
  const r = await rig(f, [E("a00000000001")]);
  const x = await r.run({ "--remove-data": true }, { human: true, answers: ["yes"] });
  assertEquals(x.code, 0);
  assertEquals([r.calls.autostartOff, r.calls.pw, r.calls.revoked], [1, 1, []]);
  assert(x.text.includes("stay on the site"), "warns that the live key's record goes");
  assert(!(await r.exists("config.json")) && !(await r.exists("recipes")) && !(await r.exists("keystand.db")));
  assert(await r.exists("my-notes.txt"), "a stranger's file stays");
});

fakeTest("both flags: two yes answers, keys first, then data", async (f) => {
  const r = await rig(f, [E("a00000000001")]);
  const x = await r.run({ "--revoke-keys": true, "--remove-data": true }, { human: true, answers: ["yes", "yes"] });
  assertEquals(x.code, 0);
  assertEquals(r.calls.asked.length, 2);
  assertEquals(r.calls.revoked, ["a00000000001"]);
  assert(!(await r.exists("config.json")));
});
