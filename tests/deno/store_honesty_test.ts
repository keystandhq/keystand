// Store honesty (docs/stores.md "Never overwrite someone else's value", "Store not ready", `read_with`):
// - name_taken: a Doppler / Infisical / .env name that holds a value Keystand didn't make stops get before the mint
//   (exit 2, nothing minted, nothing written); a ledger copy at that very name (hash, or Infisical marker + id) passes;
//   each adapter's store() refuses a foreign value again.
// - read_with: how the app reads each delivered store; `none` for stores it can't reach; never a value-printing command.
// - store_not_ready: a structured preflight needs_human (store, reason code, then, nothing_created, safe_to_rerun).
// Fake CLIs and REST servers only; never a real vault.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { caught, FakeRest, infisicalHandler } from "./_fakes.ts";
import { both, flowOf, sha256, type World, writeCfg } from "./_flowkit.ts";
import { Config } from "../../src/core/config.ts";
import { Ledger } from "../../src/core/ledger.ts";
import { Flow } from "../../src/helper/flow.ts";
import { KeyCtx, Secret, STATUS_REASONS, statusReason, StoreError, StoreStatus } from "../../src/helper/stores/base.ts";
import { make, STORES } from "../../src/helper/stores/registry.ts";
import { CANNOT, readWith } from "../../src/helper/readwith.ts";
import * as ob from "../../src/helper/onboard.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY = "ex_" + hexu() + "Ab" + "z".repeat(30);
const THEIRS = "teammate_" + hexu(); // a value Keystand never made
const OLD = "ex_" + hexu() + "Old" + "y".repeat(30); // an earlier Keystand key

interface FW extends World {
  env: string;
  minted: number;
}
const fw = (w: World): FW => Object.assign(w, { env: `${w.proj}/.env`, minted: 0 });

async function get(w: FW, o: Record<string, any> = {}, fl?: Flow) {
  return await (fl ?? (await flowOf(w))).get("example", {
    varName: "EXAMPLE_API_KEY",
    envFile: w.env,
    recipe: null,
    check: null,
    mint: () => {
      w.minted++;
      return Promise.resolve({ key: KEY, account: "user@example.com" });
    },
    label: "l1",
    prefix: "ex_",
    ...o,
  });
}

async function seedDoppler(w: World, value: string) {
  await Deno.writeTextFile(`${w.f.state}/doppler.json`, JSON.stringify({ "p/dev/EXAMPLE_API_KEY": value }));
}

/** A ledger key whose copy is (or was) at Doppler p/dev EXAMPLE_API_KEY. */
async function seedOwner(w: World, value: string, store = "doppler") {
  const sha = await sha256(value);
  const ptr = store === "doppler"
    ? {
      store,
      loc: "doppler:p/dev/EXAMPLE_API_KEY",
      scope: { project: "p", config: "dev" },
      at: "2026-12-01T00:00:00+00:00",
    }
    : {
      store,
      loc: "infisical:proj-1/dev/EXAMPLE_API_KEY",
      scope: { project_id: "proj-1", environment: "dev", path: "/" },
      at: "2026-12-01T00:00:00+00:00",
    };
  await w.ledger.edit((es) => {
    es.push({
      id: sha.slice(0, 12),
      site: "example",
      status: "active",
      sha256: sha,
      v: 2,
      pointers: [ptr],
      pending: [],
    });
  });
  return sha;
}

const DOPPLER_TO = "doppler:project=p,config=dev";

// ---------------------------------------------------------------- name_taken: Doppler
both("name_taken: a Doppler name holding a value Keystand didn't make stops get before the mint", async (w0) => {
  const w = fw(w0);
  await seedDoppler(w, THEIRS);
  const r = await get(w, { to: DOPPLER_TO });
  assertEquals([r.status, r.exit, r.action, r.store, r.reason], [
    "needs_human",
    2,
    "name_taken",
    "doppler",
    "name_taken",
  ]);
  assertEquals([r.nothing_created, r.safe_to_rerun, r.where], [true, true, "Doppler p/dev EXAMPLE_API_KEY"]);
  for (const s of ["Doppler p/dev EXAMPLE_API_KEY", "left it alone", "--var", "keystand import example"]) {
    assert(r.human.action.includes(s), r.human.action);
  }
  assertEquals(w.minted, 0);
  assertEquals((await w.ledger.load()).length, 0, "no pending row");
  const calls = (await w.f.calls("doppler")).map((c) => c.argv.join(" "));
  assert(!calls.some((c) => c.startsWith("secrets set")), "nothing written");
  assert(!calls.some((c) => c.startsWith("secrets get EXAMPLE_API_KEY")), "names only: the value is never read");
  assertEquals((await w.f.store("doppler"))["p/dev/EXAMPLE_API_KEY"], THEIRS);
  assert(!JSON.stringify(r).includes(THEIRS));
});

both("name_taken: a ledger copy at that very name (same hash) may be replaced, as rotate does", async (w0) => {
  const w = fw(w0);
  await seedDoppler(w, OLD);
  await seedOwner(w, OLD);
  const r = await get(w, { to: DOPPLER_TO, isNew: true });
  assertEquals([r.status, r.action], ["ok", "minted"], JSON.stringify(r));
  assertEquals((await w.f.store("doppler"))["p/dev/EXAMPLE_API_KEY"], KEY);
});

both("name_taken: a ledger pointer whose hash no longer matches blocks", async (w0) => {
  const w = fw(w0);
  await seedDoppler(w, THEIRS); // someone replaced our old key there
  await seedOwner(w, OLD);
  const r = await get(w, { to: DOPPLER_TO, isNew: true });
  assertEquals([r.status, r.action], ["needs_human", "name_taken"]);
  assertEquals(w.minted, 0);
  assertEquals((await w.f.store("doppler"))["p/dev/EXAMPLE_API_KEY"], THEIRS);
});

both("name_taken: Doppler's store() refuses a foreign value on its own (second line of defence)", async (w0) => {
  await seedDoppler(w0, THEIRS);
  const s = make("doppler", { project: "p", config: "dev" }, { env: {}, home: w0.home });
  const sha = await sha256(KEY);
  const e = await caught(() =>
    s.store(
      new KeyCtx({ key_id: sha.slice(0, 12), site: "example", var: "EXAMPLE_API_KEY", sha256: sha }),
      new Secret(KEY),
    )
  );
  assert(e instanceof StoreError && e.kind === "refused" && e.message.includes("left alone"), String(e));
  assertEquals((await w0.f.store("doppler"))["p/dev/EXAMPLE_API_KEY"], THEIRS);
});

// ---------------------------------------------------------------- name_taken: Infisical
async function infisicalFlow(w: World, rest: FakeRest): Promise<Flow> {
  await writeCfg(w.home, {
    stores: { infisical: { domain: rest.url, project_id: "proj-1", environment: "dev" } },
  });
  const cfg = await Config.load(w.home);
  cfg.recovery = () => w.recovery;
  return new Flow(w.home, { ledger: w.ledger, cfg, env: { INFISICAL_TOKEN: "tok" } });
}

const foreignSecret = (value: string, meta: any[] = []) => ({
  projectId: "proj-1",
  environment: "dev",
  secretPath: "/",
  secretValue: value,
  secretMetadata: meta,
});

both("name_taken: an Infisical secret Keystand didn't make: no mint, no POST or PATCH", async (w0) => {
  const w = fw(w0);
  const rest = new FakeRest(infisicalHandler);
  try {
    rest.store.set("EXAMPLE_API_KEY", foreignSecret(THEIRS));
    const r = await get(w, { to: "infisical" }, await infisicalFlow(w, rest));
    assertEquals([r.status, r.action, r.store], ["needs_human", "name_taken", "infisical"], JSON.stringify(r));
    assertEquals(w.minted, 0);
    assert(!rest.requests.some((q) => q.method === "POST" || q.method === "PATCH"));
    assert(!rest.requests.some((q) => q.path.includes("viewSecretValue=true")), "metadata only, no value read");
    assertEquals(rest.store.get("EXAMPLE_API_KEY").secretValue, THEIRS);
  } finally {
    await rest.close();
  }
});

both("name_taken: an Infisical secret with our marker and a ledger key's id is replaced", async (w0) => {
  const w = fw(w0);
  const rest = new FakeRest(infisicalHandler);
  try {
    const sha = await seedOwner(w, OLD, "infisical");
    rest.store.set(
      "EXAMPLE_API_KEY",
      foreignSecret(OLD, [{ key: "managed_by", value: "keystand" }, { key: "keystand_id", value: sha.slice(0, 12) }]),
    );
    const r = await get(w, { to: "infisical", isNew: true }, await infisicalFlow(w, rest));
    assertEquals([r.status, r.action], ["ok", "minted"], JSON.stringify(r));
    assertEquals(rest.store.get("EXAMPLE_API_KEY").secretValue, KEY);
  } finally {
    await rest.close();
  }
});

both("name_taken: Infisical's POST->PATCH fallback never patches a secret that isn't ours", async (w0) => {
  const rest = new FakeRest(infisicalHandler);
  try {
    rest.store.set(
      "EXAMPLE_API_KEY",
      foreignSecret(THEIRS, [{ key: "managed_by", value: "keystand" }, {
        key: "keystand_id",
        value: "0123456789ab", // a Keystand key, but not one this ledger has
      }]),
    );
    const s = make("infisical", { project_id: "proj-1", environment: "dev", domain: rest.url }, {
      env: { INFISICAL_TOKEN: "tok" },
      home: w0.home,
    });
    const sha = await sha256(KEY);
    const e = await caught(() =>
      s.store(
        new KeyCtx({ key_id: sha.slice(0, 12), site: "example", var: "EXAMPLE_API_KEY", sha256: sha }),
        new Secret(KEY),
      )
    );
    assert(e instanceof StoreError && e.kind === "refused", String(e));
    assert(!rest.requests.some((q) => q.method === "PATCH"));
    assertEquals(rest.store.get("EXAMPLE_API_KEY").secretValue, THEIRS);
  } finally {
    await rest.close();
  }
});

// ---------------------------------------------------------------- name_taken: .env
both("name_taken: a .env line with someone else's value is left alone and nothing is minted", async (w0) => {
  const w = fw(w0);
  const before = `OTHER=1\nEXAMPLE_API_KEY=${THEIRS}\n`;
  await Deno.writeTextFile(w.env, before);
  const r = await get(w, { to: "env" });
  assertEquals([r.status, r.action, r.store, r.where], ["needs_human", "name_taken", "env", ".env EXAMPLE_API_KEY"]);
  assertEquals(w.minted, 0);
  assertEquals(await Deno.readTextFile(w.env), before);
  assert(!JSON.stringify(r).includes(THEIRS));
}, { git: true });

both("name_taken: a placeholder .env line (from .env.example) is replaced", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(w.env, "EXAMPLE_API_KEY=your-api-key-here\n");
  const r = await get(w, { to: "env" });
  assertEquals([r.status, r.action], ["ok", "minted"], JSON.stringify(r));
  assertEquals(await Deno.readTextFile(w.env), `EXAMPLE_API_KEY=${KEY}\n`);
}, { git: true });

// ---------------------------------------------------------------- read_with
both("read_with: .env says env_file, Doppler gives its runner command with the scope", async (w0) => {
  const w = fw(w0);
  await Deno.writeTextFile(`${w.proj}/package.json`, JSON.stringify({ scripts: { dev: "next dev" } }));
  const r = await get(w, { to: `env,${DOPPLER_TO}` });
  assertEquals(r.status, "ok", JSON.stringify(r));
  const by = Object.fromEntries(r.read_with.map((x: any) => [x.store, x]));
  assertEquals([by.env.kind, by.env.app_reads, by.env.file], ["env_file", true, ".env"]);
  assertEquals(by.doppler.kind, "runner");
  assertEquals(by.doppler.command, "doppler run --project p --config dev -- npm run dev");
  // the Keychain copy is Keystand's safety net: under backup, not read_with (an agent reads read_with for the app)
  assertEquals(by.keychain, undefined);
  assertEquals(r.backup.map((x: any) => x.store), ["keychain"]);
  assert(r.backup[0].note.includes("safety net"), r.backup[0].note);
  assertEquals(r.exit, 0);
}, { git: true });

both("read_with: a store the app can't read says so (kind none), and the exit code stays 0", async (w0) => {
  const w = fw(w0);
  const r = await get(w, { to: "aws-sm:region=us-east-1" });
  assertEquals([r.status, r.exit], ["ok", 0], JSON.stringify(r));
  assert(r.read_with.length >= 1 && r.read_with.every((x: any) => x.kind === "none" && x.app_reads === false));
  const aws = r.read_with.find((x: any) => x.store === "aws-sm");
  assert(aws.note.startsWith(CANNOT), aws.note);
});

Deno.test("read_with: no row for any store ever names a command that prints a value", async () => {
  const banned = [
    "get-secret-value",
    "kv get",
    "op read",
    "bw get",
    "versions access",
    "secrets get",
    "secret show",
    "--reveal",
    "--plain",
  ];
  const names = Object.keys(STORES);
  const ptrs = names.map((n) => ({
    store: n,
    loc: n === "op" ? "abcdefghijklmnopqrstuvwxyz" : `${n}:x/y/EXAMPLE_API_KEY`,
    scope: { vault: "Dev", project: "p", config: "dev", project_id: "proj-1", environment: "dev" },
    at: "",
  }));
  const rows = await readWith(names.map((n) => ({ store: n })), ptrs, "EXAMPLE_API_KEY", null, null, STORES);
  assertEquals(rows.length, names.length);
  const text = JSON.stringify(rows);
  for (const b of banned) assert(!text.includes(b), `read_with names a value-printing command: ${b}`);
  for (const n of ["bw", "vault", "aws-sm", "gcp-sm", "keychain"]) {
    const r = rows.find((x) => x.store === n)!;
    assertEquals([r.kind, r.app_reads], ["none", false], n);
  }
  // and the module itself has none of them outside its own comment
  const src = (await Deno.readTextFile(new URL("../../src/helper/readwith.ts", import.meta.url)))
    .split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
  for (const b of banned) assert(!src.includes(b), `readwith.ts mentions ${b}`);
});

Deno.test("read_with: 1Password is a runner only when a .env.tpl line points at that item", async () => {
  const root = await Deno.makeTempDir();
  try {
    const ptr = { store: "op", loc: "itemid0123456789abcdefghij", scope: { vault: "Dev" }, at: "" };
    let [r] = await readWith([{ store: "op" }], [ptr], "EXAMPLE_API_KEY", root, null, STORES);
    assertEquals([r.kind, r.app_reads], ["none", false]);
    assert(r.note!.includes("op://Dev/itemid0123456789abcdefghij/credential"), r.note);
    await Deno.writeTextFile(`${root}/.env.tpl`, "EXAMPLE_API_KEY=op://Dev/itemid0123456789abcdefghij/credential\n");
    [r] = await readWith([{ store: "op" }], [ptr], "EXAMPLE_API_KEY", root, null, STORES);
    assertEquals([r.kind, r.command], ["runner", "op run --env-file .env.tpl -- <your start command>"]);
    await Deno.writeTextFile(`${root}/.env.tpl`, "EXAMPLE_API_KEY=op://Dev/another-item/credential\n");
    [r] = await readWith([{ store: "op" }], [ptr], "EXAMPLE_API_KEY", root, null, STORES);
    assertEquals(r.kind, "none", "a line pointing at another item doesn't count");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

// ---------------------------------------------------------------- store_not_ready
both("store_not_ready: a signed-out store gives store, reason, then, nothing_created, safe_to_rerun", async (w0) => {
  const w = fw(w0);
  await w.f.scenario({ doppler: { mode: "logged_out" } });
  const r = await get(w, { to: DOPPLER_TO });
  assertEquals([r.status, r.exit, r.action, r.store, r.reason], [
    "needs_human",
    2,
    "store_not_ready",
    "doppler",
    "signed_out",
  ]);
  assertEquals([r.nothing_created, r.safe_to_rerun, r.human.then], [true, true, "keystand get example"]);
  assertEquals(w.minted, 0);
});

Deno.test("store_not_ready: every status reason is one of the fixed codes", () => {
  const cases: Array<[StoreStatus, string]> = [
    [new StoreStatus(false, false, "op not found"), "not_installed"],
    [new StoreStatus(true, false, "not logged in (not_ready)"), "signed_out"],
    [new StoreStatus(true, false, "Vault is locked"), "locked"],
    [new StoreStatus(true, false, "logged in; no project/config set"), "not_configured"],
    [new StoreStatus(true, false, "permission denied"), "denied"],
    [new StoreStatus(true, false, "1Password didn't answer"), "timeout"],
    [new StoreStatus(true, false, "timed out; sign in to Windows?"), "timeout"],
    [new StoreStatus(true, false, "something odd"), "not_ready"],
    [new StoreStatus(true, false, "whatever", null, "locked"), "locked"],
  ];
  for (const [st, want] of cases) assertEquals(statusReason(st), want, st.detail);
  for (const [st] of cases) assert((STATUS_REASONS as readonly string[]).includes(statusReason(st)));
});

// A recovery store that timed out (the Windows run, 2026-12-15: Credential Manager took over 30 s) is there and
// signed in: the human step says it didn't answer and to try again, never "unavailable" or the store's sign-in hint.
Deno.test("store_not_ready: a timeout says the store didn't answer, never its sign-in hint", async () => {
  const home = await Deno.makeTempDir();
  try {
    const W = STORES.wincred as any;
    class Slow extends W {
      status() {
        return Promise.resolve(new StoreStatus(true, false, "wincred: timed out after 30s", W.loginHint));
      }
    }
    const cfg = await Config.load(home);
    const ledger = new Ledger(`${home}/ledger.json`);
    const fl = new Flow(home, { ledger, cfg, env: {}, registry: { ...STORES, wincred: Slow as any } });
    const [[name, , fix, reason]] = await fl.notReady([["wincred", {}]]);
    assertEquals([name, reason], ["wincred", "timeout"]);
    assert(fix!.startsWith("Windows Credential Manager didn't answer within 30 s"), fix!);
    assert(fix!.includes("try again") && fix!.includes("keystand doctor"), fix!);
    const b = await fl.preflightBlock({ targets: [["wincred", {}]], recovery: "wincred" } as any, {
      then: "keystand get x",
    });
    const text = b!.human.action;
    assertEquals([b!.fields.reason, b!.fields.safe_to_rerun], ["timeout", true]);
    for (const bad of ["unavailable", "sign in to Windows", "Keychain"]) assert(!text.includes(bad), text);
    assert(text.includes("didn't answer within 30 s"), text);
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

// ---------------------------------------------------------------- init: coverage and the recommendation
Deno.test("init coverage: a pointer in a store the app can't read provides nothing", () => {
  const det = { names: { code: ["OPENAI_API_KEY"], templates: [], env: [] } };
  const entries = [{
    status: "active",
    var: "OPENAI_API_KEY",
    pointers: [{ store: "aws-sm", name: "OPENAI_API_KEY" }],
  }];
  assertEquals(ob.coverage(det, "aws-sm", "none", entries).gaps, ["OPENAI_API_KEY"]);
  const opEntries = [{ status: "active", var: "OPENAI_API_KEY", pointers: [{ store: "op", name: "OPENAI_API_KEY" }] }];
  assertEquals(ob.coverage(det, "op", "runner", opEntries).gaps, ["OPENAI_API_KEY"], "op needs a .env.tpl line");
  assertEquals(ob.coverage(det, "op", "runner", opEntries, "OPENAI_API_KEY=op://Dev/x/credential\n").gaps, []);
});

Deno.test("init recommendation: a vault the code uses isn't claimed to receive Keystand's keys", () => {
  const det = {
    client: false,
    kinds: [],
    mechanisms: [{ kind: "aws-sm", why: "@aws-sdk/client-secrets-manager" }],
    readers: [],
    names: { code: [], templates: [], env: [] },
  };
  const rec = ob.recommend(det, {});
  const text = JSON.stringify(rec);
  assert(!text.includes("already reads"), text);
  assert(text.includes("Keystand cannot make your app read them"), text);
});
