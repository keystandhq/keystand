// OneCLI and authsome (src/helper/stores/onecli.ts, authsome.ts) against their fakes (tests/fakes/fakecli.ts):
// - the key never reaches argv or env (OneCLI: stdin only; authsome: a 0600 .env in a 0700 folder under
//   ~/.keystand/run that is gone afterwards, also when the tool fails);
// - a value or service Keystand didn't put there is refused before the mint (name_taken) and again in store(), and
//   authsome's overwrite-on-differ import never runs over it;
// - delete removes only our own item (OneCLI: the service named for this ledger key; authsome: only when the scan
//   says it holds exactly this key's value), leaving foreign ones alone;
// - a site OneCLI can't address (no check host, a key format its CLI can't set) or a var no authsome provider reads
//   stops get before the mint (store_not_ready, not_configured).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { caught, type Fakes, fakeTest } from "./_fakes.ts";
import { both, flowOf, sha256, type World, writeCfg } from "./_flowkit.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { KeyCtx, type Owner, Secret, StoreError } from "../../src/helper/stores/base.ts";
import { make } from "../../src/helper/stores/registry.ts";
import { injectionOf, type OnecliStore } from "../../src/helper/stores/onecli.ts";
import type { AuthsomeStore } from "../../src/helper/stores/authsome.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY = "ex_" + hexu() + "Ab" + "z".repeat(20);
const THEIRS = "theirs_" + hexu(); // a value Keystand never made

ceilingForTests("example", ["example.com", "api.example.com"]);
const RECIPE = (check: Record<string, any> | null) => ({
  site: "example",
  domains: ["example.com", "api.example.com"],
  ...(check ? { check } : {}),
});
const BEARER = { url: "https://api.example.com/v1/me", header: "Authorization", value: "Bearer {key}" };

async function ctx(value = KEY, variable = "EXAMPLE_API_KEY", owners: Owner[] = []) {
  const sha = await sha256(value);
  return new KeyCtx({ key_id: sha.slice(0, 12), site: "example", var: variable, sha256: sha, owners });
}

function onecli(f: Fakes, check: Record<string, any> | null = BEARER, vault: string | null = "Agents") {
  return make("onecli", vault ? { vault } : {}, {
    env: {},
    home: f.home,
    recipeFor: (site) => Promise.resolve(site === "example" ? RECIPE(check) : null),
  }) as OnecliStore;
}
const authsome = (f: Fakes) => make("authsome", {}, { env: {}, home: f.home }) as AuthsomeStore;

async function noKeyInArgvOrEnv(f: Fakes, tool: string, value = KEY) {
  const calls = await f.calls(tool);
  assert(calls.length > 0, `${tool} was called`);
  for (const c of calls) {
    assert(!c.argv.join(" ").includes(value), `${tool} argv: ${c.argv.join(" ")}`);
    assert(!JSON.stringify(c.env).includes(value), `${tool} env`);
  }
}

async function runDirEmpty(f: Fakes) {
  const left: string[] = [];
  try {
    for await (const e of Deno.readDir(`${f.home}/run`)) left.push(e.name);
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  assertEquals(left, [], "nothing left under ~/.keystand/run");
}

// ---------------------------------------------------------------- OneCLI
Deno.test("onecli: the injection comes from the recipe's check (host on its domains; Bearer or one header)", () => {
  assertEquals(injectionOf("example", RECIPE(BEARER)), { host: "api.example.com", header: null });
  assertEquals(injectionOf("example", RECIPE({ ...BEARER, header: "x-api-key", value: "{key}" })), {
    host: "api.example.com",
    header: "x-api-key",
  });
  for (
    const bad of [
      null,
      RECIPE(null),
      RECIPE({ ...BEARER, value: "Token {key}" }),
      RECIPE({ ...BEARER, url: "https://evil.example.net/v1" }),
      RECIPE({ ...BEARER, url: "http://api.example.com/v1" }),
      RECIPE({ ...BEARER, url: "https://$TENANT.example.com/v1" }),
    ]
  ) {
    assertEquals(typeof injectionOf("example", bad), "string", JSON.stringify(bad));
  }
});

fakeTest("onecli: status needs a sign-in and a vault", async (f) => {
  assertEquals((await onecli(f, BEARER, null).status()).ready, false);
  assert((await onecli(f).status()).ready);
  assertEquals((await onecli(f, BEARER, "Nope").status()).ready, false); // a vault that isn't there
  await f.scenario({ onecli: { mode: "logged_out" } });
  const st = await onecli(f).status();
  assert(!st.ready && /onecli login/.test(st.fix ?? ""), JSON.stringify(st));
});

fakeTest("onecli: store sends the key on stdin only, named for the key, for the check's host", async (f) => {
  const s = onecli(f, { ...BEARER, header: "X-Api-Key", value: "{key}" });
  const c = await ctx();
  const p = await s.store(c, new Secret(KEY));
  assertEquals(p.loc, `onecli:keystand-example-${c.key_id}`);
  assertEquals(p.scope, { vault: "Agents", service: `keystand-example-${c.key_id}`, host: "api.example.com" });
  const add = (await f.calls("onecli")).find((x) => x.argv.slice(0, 3).join(" ") === "vaults services add")!;
  assertEquals(add.stdin, KEY, "the value alone, no line ending");
  assert(add.argv.includes("--header") && add.argv.includes("X-Api-Key"));
  const v = (await f.store("onecli")).vaults.Agents;
  assertEquals([v.length, v[0].value, v[0].host], [1, KEY, "api.example.com"]);
  assertEquals(p.service_id, v[0].id);
  await noKeyInArgvOrEnv(f, "onecli");
  // a second delivery of the same key (sync after a lost answer) adds nothing
  await s.store(c, new Secret(KEY));
  assertEquals((await f.store("onecli")).vaults.Agents.length, 1);
});

fakeTest("onecli: a site it can't address is not ready for it, and store refuses", async (f) => {
  const s = onecli(f, { ...BEARER, value: "Token {key}" });
  assert(/OneCLI's CLI can't set/.test((await s.readyFor("example", "EXAMPLE_API_KEY"))!));
  assert(/no recipe/.test((await onecli(f).readyFor("other", "OTHER_API_KEY"))!));
  assertEquals(await onecli(f).readyFor("example", "EXAMPLE_API_KEY"), null);
  const e = await caught(async () => s.store(await ctx(), new Secret(KEY)));
  assert(e instanceof StoreError && e.kind === "unsupported", String(e));
  assert(!(await f.calls("onecli")).some((x) => x.argv.includes("add")));
});

fakeTest("onecli: a service someone else added for the host is name_taken and refused in store()", async (f) => {
  const s = onecli(f);
  await Deno.writeTextFile(
    `${f.state}/onecli.json`,
    JSON.stringify({
      vaults: {
        Agents: [{ id: "svc_x", vault: "Agents", name: "Example prod", host: "api.example.com", value: THEIRS }],
      },
    }),
  );
  assert(/Example prod/.test((await s.nameTaken("EXAMPLE_API_KEY", [], null, "example"))!));
  const e = await caught(async () => s.store(await ctx(), new Secret(KEY)));
  assert(e instanceof StoreError && e.kind === "refused", String(e));
  assertEquals((await f.store("onecli")).vaults.Agents.length, 1);
});

fakeTest("onecli: delete removes only the service named for this ledger key", async (f) => {
  const s = onecli(f);
  const c = await ctx();
  const p = await s.store(c, new Secret(KEY));
  // another key's ctx: not ours to delete
  assertEquals(await s.delete(p, await ctx(THEIRS)), "left_alone");
  assertEquals((await f.store("onecli")).vaults.Agents.length, 1);
  // a pointer at a service without our marker is never deleted
  const foreign = { ...p, scope: { ...p.scope, service: "Example-prod" } };
  assertEquals(await s.delete(foreign, c), "left_alone");
  assertEquals(await s.delete(p, c), "deleted");
  assertEquals((await f.store("onecli")).vaults.Agents.length, 0);
  assertEquals(await s.delete(p, c), "absent");
  assert((await f.calls("onecli")).some((x) => x.argv.slice(0, 3).join(" ") === "vaults services delete"));
});

// ---------------------------------------------------------------- authsome
async function seedAuthsome(f: Fakes, example: string | null) {
  await Deno.writeTextFile(
    `${f.state}/authsome.json`,
    JSON.stringify({
      providers: {
        example: { env_var: "EXAMPLE_API_KEY", key: example },
        github: { env_var: null, key: null },
      },
    }),
  );
}

fakeTest("authsome: store imports through a temporary .env that is gone afterwards", async (f) => {
  const s = authsome(f);
  const p = await s.store(await ctx(), new Secret(KEY));
  assertEquals([p.loc, p.scope], ["authsome:example", { provider: "example", var: "EXAMPLE_API_KEY" }]);
  const st = await f.store("authsome");
  assertEquals(st.providers.example.key, KEY);
  const argvs = (await f.calls("authsome")).map((c) => c.argv.join(" "));
  assertEquals(argvs, ["onboard --scan-only", "onboard"], "scanned first, then imported");
  for (const c of st.cwds) {
    assert(c.env_file, "the .env was there while authsome ran");
    assert(c.cwd.includes("/run/"), c.cwd);
    assert(!(await Deno.stat(c.cwd).then(() => true, () => false)), `${c.cwd} removed`);
  }
  await runDirEmpty(f);
  await noKeyInArgvOrEnv(f, "authsome");
  assert((await f.calls("authsome")).every((c) => c.stdin === ""), "nothing on stdin");
});

fakeTest("authsome: a stopped daemon is not ready, with the one command to run", async (f) => {
  const s = authsome(f);
  const up = await s.status();
  assert(up.ready && up.detail.includes("daemon running"), up.detail);
  await f.scenario({ authsome: { mode: "down" } });
  const st = await s.status();
  assert(!st.ready && st.fix?.includes("authsome daemon start"), JSON.stringify(st));
  const e = await caught(async () => s.store(await ctx(), new Secret(KEY)));
  assert(e instanceof StoreError && e.kind === "not_ready" && e.fix?.includes("authsome daemon start"), String(e));
  assert(!e.message.includes(KEY));
  await runDirEmpty(f);
});

fakeTest("authsome: an unclaimed install is not ready, quickly, with the claim to do", async (f) => {
  await f.scenario({ authsome: { mode: "unclaimed" } });
  const t0 = Date.now();
  const st = await authsome(f).status();
  assert(!st.ready && st.detail.includes("claimed") && st.fix?.includes("authsome onboard"), JSON.stringify(st));
  assert(Date.now() - t0 < 20_000);
});

fakeTest("authsome: the temporary folder is removed when authsome fails", async (f) => {
  await f.scenario({ authsome: { mode: "error" } });
  const e = await caught(async () => authsome(f).store(await ctx(), new Secret(KEY)));
  assert(e instanceof StoreError, String(e));
  assert(!e.message.includes(KEY));
  await runDirEmpty(f);
});

fakeTest("authsome: a key it already holds that Keystand didn't put there is never overwritten", async (f) => {
  await seedAuthsome(f, THEIRS);
  const s = authsome(f);
  assertEquals(await s.nameTaken("EXAMPLE_API_KEY", []), "authsome provider example");
  const e = await caught(async () => s.store(await ctx(), new Secret(KEY)));
  assert(e instanceof StoreError && e.kind === "refused" && e.message.includes("left alone"), String(e));
  assertEquals((await f.store("authsome")).providers.example.key, THEIRS);
  assert(!(await f.calls("authsome")).some((c) => c.argv.join(" ") === "onboard"), "no import ran");
  await runDirEmpty(f);
});

fakeTest("authsome: a ledger copy at that provider may be replaced (rotate)", async (f) => {
  const old = "ex_old_" + hexu();
  await seedAuthsome(f, old);
  const s = authsome(f);
  const owner = {
    key_id: (await sha256(old)).slice(0, 12),
    sha256: await sha256(old),
    loc: "authsome:example",
    scope: {},
    read: () => Promise.resolve(new Secret(old)),
  };
  assertEquals(await s.nameTaken("EXAMPLE_API_KEY", [owner]), null);
  await s.store(await ctx(KEY, "EXAMPLE_API_KEY", [owner]), new Secret(KEY));
  assertEquals((await f.store("authsome")).providers.example.key, KEY);
});

fakeTest(
  "authsome: a ledger pointer is not enough: a key the user swapped in since is never overwritten",
  async (f) => {
    const old = "ex_old_" + hexu();
    await seedAuthsome(f, THEIRS); // the ledger put `old` there once; the user has since replaced it with their own
    const s = authsome(f);
    const base = {
      key_id: (await sha256(old)).slice(0, 12),
      sha256: await sha256(old),
      loc: "authsome:example",
      scope: {},
    };
    for (
      const owner of [
        { ...base, read: () => Promise.resolve(new Secret(old)) }, // Keystand's copy: authsome says "different"
        { ...base, read: () => Promise.resolve(null) }, // no copy left: can't be checked, so not ours
        base, // no reader at all
      ]
    ) {
      assertEquals(await s.nameTaken("EXAMPLE_API_KEY", [owner]), "authsome provider example");
      const e = await caught(async () => s.store(await ctx(KEY, "EXAMPLE_API_KEY", [owner]), new Secret(KEY)));
      assert(e instanceof StoreError && e.kind === "refused", String(e));
      assertEquals((await f.store("authsome")).providers.example.key, THEIRS, "the user's key is still there");
    }
    await runDirEmpty(f);
  },
);

fakeTest("authsome: a var no provider reads is not ready, and store refuses", async (f) => {
  const s = authsome(f);
  assert(/no authsome provider reads NOPE_API_KEY/.test((await s.readyFor("example", "NOPE_API_KEY"))!));
  assertEquals(await s.readyFor("example", "EXAMPLE_API_KEY"), null);
  const e = await caught(async () => s.store(await ctx(KEY, "NOPE_API_KEY"), new Secret(KEY)));
  assert(e instanceof StoreError && e.kind === "unsupported", String(e));
  await runDirEmpty(f);
});

fakeTest("authsome: delete logs out only when authsome holds exactly this key", async (f) => {
  const s = authsome(f);
  const c = await ctx();
  const p = await s.store(c, new Secret(KEY));
  // no value to compare: nothing deleted, the human is told how
  assert(/authsome logout example/.test(await s.delete(p, c, null)));
  assertEquals((await f.store("authsome")).providers.example.key, KEY);
  // someone replaced it since: left alone
  await seedAuthsome(f, THEIRS);
  assertEquals(await s.delete(p, c, new Secret(KEY)), "left_alone");
  assertEquals((await f.store("authsome")).providers.example.key, THEIRS);
  // ours: logged out
  await seedAuthsome(f, KEY);
  assertEquals(await s.delete(p, c, new Secret(KEY)), "deleted");
  assertEquals((await f.store("authsome")).providers.example.key, null);
  assertEquals(await s.delete(p, c, new Secret(KEY)), "absent");
  await runDirEmpty(f);
  await noKeyInArgvOrEnv(f, "authsome");
});

// ---------------------------------------------------------------- through Flow (get, revoke)
interface FW extends World {
  minted: number;
}
async function get(w: FW, to: string, o: { site?: string; varName?: string } = {}) {
  // experimental stores are used only once the global config lists them
  await writeCfg(w.home, { stores: { authsome: {}, onecli: { vault: "Agents" } } });
  const fl = await flowOf(w);
  fl.recipeFor = (site) => Promise.resolve(site === "example" ? RECIPE(BEARER) : null);
  return [
    fl,
    await fl.get(o.site ?? "example", {
      varName: o.varName ?? "EXAMPLE_API_KEY",
      envFile: `${w.proj}/.env`,
      recipe: null,
      check: null,
      to,
      mint: () => {
        w.minted++;
        return Promise.resolve({ key: KEY, account: "user@example.com" });
      },
      label: "l1",
      prefix: "ex_",
    }),
  ] as const;
}

both("get --to authsome: a provider holding someone else's key stops it before the mint", async (w0) => {
  const w = Object.assign(w0, { minted: 0 });
  await seedAuthsome(w.f, THEIRS);
  const [, r] = await get(w, "authsome");
  assertEquals([r.status, r.action, r.store, r.where], [
    "needs_human",
    "name_taken",
    "authsome",
    "authsome provider example",
  ]);
  assertEquals(w.minted, 0);
  assertEquals((await w.f.store("authsome")).providers.example.key, THEIRS);
});

both("get --to onecli: a site with no known API host stops before the mint", async (w0) => {
  const w = Object.assign(w0, { minted: 0 });
  const [, r] = await get(w, "onecli:vault=Agents", { site: "other", varName: "OTHER_API_KEY" });
  assertEquals([r.status, r.action, r.store, r.reason], ["needs_human", "store_not_ready", "onecli", "not_configured"]);
  assertEquals(w.minted, 0);
});

both("get then revoke: authsome and OneCLI copies are made, then removed with the key's own value", async (w0) => {
  const w = Object.assign(w0, { minted: 0 });
  const [fl, r] = await get(w, "authsome,onecli:vault=Agents");
  assertEquals([r.status, w.minted], ["ok", 1], JSON.stringify(r));
  const kinds = Object.fromEntries((r.read_with ?? []).map((x: any) => [x.store, x.command]));
  assert(String(kinds.onecli).startsWith('onecli exec --vault "Agents" -- '), JSON.stringify(r.read_with));
  assert(String(kinds.authsome).startsWith("authsome run -- "), JSON.stringify(r.read_with));
  assertEquals((await w.f.store("authsome")).providers.example.key, KEY);
  assertEquals((await w.f.store("onecli")).vaults.Agents.length, 1);
  const [deleted] = await fl.cleanup(r.key_id);
  const how = Object.fromEntries(deleted.map((d: any) => [d.store, d.result]));
  assertEquals([how.authsome, how.onecli], ["deleted", "deleted"], JSON.stringify(deleted));
  assertEquals((await w.f.store("authsome")).providers.example.key, null);
  assertEquals((await w.f.store("onecli")).vaults.Agents.length, 0);
  await runDirEmpty(w.f);
  await noKeyInArgvOrEnv(w.f, "authsome");
  await noKeyInArgvOrEnv(w.f, "onecli");
});
