// The stores' listing against the fake CLIs / fake REST (digests, after-update actions, how netlify and latchkey
// get a key without a command line). The matching (certainty) and detection are tested elsewhere; here each listing row is checked against
// the stored value directly (heldSecret / digest), which is what certainty() builds on.
import { assert, assertEquals } from "./_assert.ts";
import {
  caught,
  FAKE_TOOLS,
  FakeRest,
  type Fakes,
  fakeTest,
  netlifyHandler,
  renderHandler,
  writeWrapper,
} from "./_fakes.ts";
import { resolveBin, runCli } from "../../src/helper/stores/runner.ts";
import { KeyCtx, Secret, type Store, StoreError } from "../../src/helper/stores/base.ts";
import { make, STORES } from "../../src/helper/stores/registry.ts";
import type { GhSecretStore } from "../../src/helper/stores/gh_secret.ts";

const KEY = "kgt_" + crypto.randomUUID().replaceAll("-", "") + "Zq9" +
  crypto.randomUUID().replaceAll("-", "").slice(0, 8);

async function ctx(value = KEY, variable = "EXAMPLE_API_KEY") {
  const sha = await new Secret(value).sha256();
  return new KeyCtx({ key_id: sha.slice(0, 12), site: "example", var: variable, sha256: sha });
}

const mk = (f: Fakes, name: string, opts: Record<string, any>, env: Record<string, string> = {}) =>
  make(name, opts, { env, home: f.home });

/** The value behind a "value" listing row matches the ledger's sha256 (stores.certainty -> "fingerprint"). */
async function fingerprint(s: Store, row: Record<string, any>, value = KEY): Promise<boolean> {
  return (await (await s.heldSecret(row as any)).sha256()) === (await new Secret(value).sha256());
}

fakeTest("list: gh env and dependabot secrets are separate places", async (f) => {
  const s = mk(f, "gh-secret", { repo: "me/app" });
  await s.store(await ctx(), new Secret(KEY));
  const e = mk(f, "gh-secret", { repo: "me/app", env: "production" });
  const pe = await e.store(await ctx(), new Secret(KEY));
  const d = mk(f, "gh-secret", { repo: "me/app", app: "dependabot" });
  const pd = await d.store(await ctx(), new Secret(KEY));
  assertEquals(pe.scope, { repo: "me/app", env: "production" });
  assertEquals(pd.scope, { repo: "me/app", app: "dependabot" });
  assert(pe.loc !== pd.loc);
  assertEquals((await e.listHeld()).map((r) => r.name), ["EXAMPLE_API_KEY"]);
  assert((await e.listHeld())[0].updated);
  assert((await f.calls("gh")).some((c) => c.argv.slice(-2).join(" ") === "--app dependabot"));
  const bad = await caught(() => (mk(f, "gh-secret", { repo: "me/app", app: "pages" }) as GhSecretStore).target());
  assert(bad instanceof StoreError, String(bad));
  assertEquals(await d.delete(pd, await ctx()), "deleted");
  assertEquals((await e.listHeld()).map((r) => r.name), ["EXAMPLE_API_KEY"]); // env-level one untouched
});

fakeTest("list: a gh secret changed after Keyrack wrote it is left alone", async (f) => {
  const s = mk(f, "gh-secret", { repo: "me/app" });
  const p = await s.store(await ctx(), new Secret(KEY));
  const gh = await f.store("gh");
  for (const v of Object.values(gh.secrets) as any[]) v.updatedAt = "2999-01-01T00:00:00Z";
  await Deno.writeTextFile(`${f.state}/gh.json`, JSON.stringify(gh));
  assertEquals(await s.delete(p, await ctx()), "left_alone");
});

fakeTest("list: fly listing and redeploy", async (f) => {
  const s = mk(f, "fly", { app: "app1" });
  const p = await s.store(await ctx(), new Secret(KEY));
  const rows = await s.listHeld();
  assertEquals(rows[0].name, "EXAMPLE_API_KEY");
  assert(rows[0].updated);
  const a = s.afterUpdate(p);
  assertEquals([a.kind, a.command, a.can_redeploy], ["redeploy", "fly secrets deploy -a app1", true]);
  assertEquals(await s.redeploy(p), "deployed");
  assertEquals((await f.calls("fly")).at(-1)!.argv.slice(0, 2), ["secrets", "deploy"]);
  assert((await f.calls("fly")).every((c) => c.argv.includes("-a")));
});

fakeTest("list: fly falls back to flyctl when fly isn't on PATH", async (f) => {
  // PATH holds only a fake flyctl: a real fly/flyctl elsewhere on the machine can't be reached
  const only = `${f.home}/only-flyctl`;
  await Deno.mkdir(only);
  await writeWrapper(only, f.state, "flyctl");
  Deno.env.set("PATH", only);
  const s = mk(f, "fly", { app: "app1" });
  assert((await s.status()).ready);
  assertEquals(s.binary, "flyctl");
  assertEquals((await f.calls()).map((c) => c.tool), ["flyctl"]);
});

fakeTest("list: supabase uses an env file (not argv or stdin) and a sha256 digest", async (f) => {
  const s = mk(f, "supabase", { project_ref: "abcdefghijklmnopqrst" });
  await s.store(await ctx(), new Secret(KEY));
  for (const c of await f.calls("supabase")) {
    assert(!c.argv.join(" ").includes(KEY));
    assert(!c.stdin.includes(KEY));
  }
  assertEquals([...Deno.readDirSync(`${f.home}/run`)], []); // temp file gone
  const rows = await s.listHeld();
  assertEquals(rows[0].name, "EXAMPLE_API_KEY");
  const want = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(KEY)))]
    .map((x) => x.toString(16).padStart(2, "0")).join("");
  assertEquals(await s.digest(new Secret(KEY)), want);
  assertEquals(rows[0].digest, want); // what stores.certainty compares ("digest")
  assert(rows[0].digest !== (await s.digest(new Secret(KEY + "x"))));
  assert(s.cls.digestVerified); // verified live with a known value
  assertEquals(s.afterUpdate().kind, "none");
});

fakeTest("list: supabase refuses a quote and reserved names", async (f) => {
  const s = mk(f, "supabase", { project_ref: "abcdefghijklmnopqrst" });
  assert((await caught(async () => s.store(await ctx(), new Secret("abc'def-123456789")))) instanceof StoreError);
  assert((await caught(async () => s.store(await ctx(KEY, "SUPABASE_URL"), new Secret(KEY)))) instanceof StoreError);
});

fakeTest("list: firebase lists the names the repo uses, by value", async (f) => {
  await mk(f, "firebase", { project: "fbp" }).store(await ctx(), new Secret(KEY));
  const h = mk(f, "firebase", { project: "fbp", _names: ["EXAMPLE_API_KEY", "MISSING_KEY", "lower_case"] });
  const rows = await h.listHeld();
  assertEquals(rows.map((r) => r.name), ["EXAMPLE_API_KEY"]);
  assert(await fingerprint(h, rows[0]));
  assert(!(await fingerprint(h, rows[0], "another-key-1234567890abcdef")));
  assertEquals(h.afterUpdate().command, "firebase deploy --only functions --project fbp");
});

fakeTest("list: railway and render listing by value", async (f) => {
  const r = mk(f, "railway", { service: "web" });
  await r.store(await ctx(), new Secret(KEY));
  assert(await fingerprint(r, (await r.listHeld())[0]));
  assert((await f.calls("railway")).some((c) => c.argv.includes("--skip-deploys")));
  assertEquals(r.afterUpdate().command, "railway redeploy --service web");
  const rest = new FakeRest(renderHandler);
  try {
    const d = mk(f, "render", { service_id: "srv-1", api: rest.url }, { RENDER_API_KEY: "tok" });
    await d.store(await ctx(), new Secret(KEY));
    assert(await fingerprint(d, (await d.listHeld())[0]));
    assert(!rest.requests.some((q) => q.path.includes(KEY)));
  } finally {
    await rest.close();
  }
});

/** No call put the key (or a form of it) on a command line or in a child's env. */
async function noArgvNoEnv(f: Fakes, value: string) {
  const calls = await f.calls();
  assert(calls.length > 0);
  for (const c of calls) {
    assert(!c.argv.join(" ").includes(value), `${c.tool}: key on argv`);
    assert(!JSON.stringify(c.env).includes(value), `${c.tool}: key in env`);
  }
}

fakeTest("list: netlify delivers through env:import of a deleted 0600 file, never argv", async (f) => {
  const s = mk(f, "netlify", {});
  assert((await s.status()).ready);
  const p = await s.store(await ctx(), new Secret(KEY));
  assertEquals([p.store, p.loc], ["netlify", "netlify:EXAMPLE_API_KEY"]);
  assert(!JSON.stringify(p).includes(KEY));
  const imp = (await f.calls("netlify")).filter((c) => c.argv[0] === "env:import");
  assertEquals(imp.length, 1);
  assert(imp[0].argv[1].startsWith(`${f.home}/run/`), imp[0].argv[1]);
  assertEquals([...Deno.readDirSync(`${f.home}/run`)], []); // the temp file is gone
  assert(await fingerprint(s, (await s.listHeld())[0]));
  await noArgvNoEnv(f, KEY);
  assertEquals(await s.delete(p, await ctx()), "deleted");
  assertEquals(await f.store("netlify"), {});
});

fakeTest("list: netlify refuses a value a dotenv file can't hold, before running anything", async (f) => {
  for (const v of ["it's", "a\nB=1"]) {
    const e = await caught(async () => mk(f, "netlify", {}).store(await ctx(v), new Secret(v)));
    assert(e instanceof StoreError && e.kind === "refused", String(e));
  }
  assertEquals(await f.calls("netlify"), []);
});

fakeTest("list: netlify with a context puts the value only in the API's HTTPS body", async (f) => {
  const rest = new FakeRest(netlifyHandler);
  try {
    const env = { NETLIFY_AUTH_TOKEN: "tok" };
    const prod = mk(f, "netlify", { context: "production", api: rest.url }, env);
    assert((await prod.status()).ready);
    await prod.store(await ctx(), new Secret(KEY)); // new: POST with the one context
    assertEquals(rest.store.get("EXAMPLE_API_KEY").values, [{ context: "production", value: KEY }]);
    const br = mk(f, "netlify", { context: "staging", api: rest.url }, env);
    await br.store(await ctx(), new Secret(KEY)); // existing: PATCH a branch value
    assertEquals(rest.store.get("EXAMPLE_API_KEY").values.at(-1), {
      context: "branch",
      context_parameter: "staging",
      value: KEY,
    });
    assertEquals(rest.requests.map((q) => q.method), ["GET", "GET", "POST", "GET", "GET", "PATCH"]);
    for (const q of rest.requests) assert(!q.path.includes(KEY) && !JSON.stringify(q.headers).includes(KEY));
    assert(rest.requests.filter((q) => q.body.includes(KEY)).length === 2);
    assertEquals((await f.calls("netlify")).map((c) => c.argv), [["status"], ["status", "--json"], [
      "status",
      "--json",
    ]]);
    await noArgvNoEnv(f, KEY);
    // without a token: not ready, and store refuses before any request
    const no = mk(f, "netlify", { context: "production", api: rest.url });
    assert(!(await no.status()).ready);
    const n = rest.requests.length;
    const e = await caught(async () => no.store(await ctx(), new Secret(KEY)));
    assert(e instanceof StoreError && e.kind === "not_ready" && e.fix?.includes("NETLIFY_AUTH_TOKEN"), String(e));
    assertEquals(rest.requests.length, n);
  } finally {
    await rest.close();
  }
});

fakeTest("list: wrangler lists names only", async (f) => {
  const s = mk(f, "wrangler", { worker: "w" });
  await s.store(await ctx(), new Secret(KEY));
  assertEquals(await s.listHeld(), [{ name: "EXAMPLE_API_KEY" }]);
  assertEquals(s.cls.listBy, "name");
});

fakeTest("list: the project's .env files by value", async (f) => {
  const proj = `${f.home}/p`;
  await Deno.mkdir(proj);
  await Deno.writeTextFile(`${proj}/.env`, `EXAMPLE_API_KEY=${KEY}\nOTHER=1\n`);
  await Deno.writeTextFile(`${proj}/.env.example`, "EXAMPLE_API_KEY=\n");
  const s = mk(f, "env", { _root: proj });
  const rows = await s.listHeld();
  assertEquals(
    new Set(rows.map((r) => `${r.name}|${r.file}`)),
    new Set(["EXAMPLE_API_KEY|.env", "OTHER|.env"]),
  );
  assert(await fingerprint(s, rows.find((r) => r.name === "EXAMPLE_API_KEY")!));
  assertEquals(s.afterUpdate().kind, "restart");
});

fakeTest("list: a store that can't list says so", async (f) => {
  for (const name of ["vercel", "keychain", "latchkey"]) {
    const e = await caught(() => mk(f, name, {}).listHeld());
    assert(e instanceof StoreError && e.kind === "unsupported", `${name}: ${e}`);
  }
});

Deno.test("every store binary has a fake (so no test can fall through to a real CLI)", () => {
  for (const [n, c] of Object.entries(STORES)) if (c.binary) assert(FAKE_TOOLS.includes(c.binary), `${n}: ${c.binary}`);
});

Deno.test("list: every holder declares after and listBy", () => {
  for (const [n, c] of Object.entries(STORES)) {
    assert(["none", "restart", "redeploy", "reload"].includes(c.after), n);
    assert([null, "value", "digest", "date", "name"].includes(c.listBy), n);
  }
});

// ---------------- latchkey (store level) ----------------
const LKEY = "sk-or-v1-" + "fake0".repeat(10);
async function lctx(site = "openrouter", variable = "OPENROUTER_API_KEY") {
  const sha = await new Secret(LKEY).sha256();
  return new KeyCtx({ key_id: sha.slice(0, 12), site, var: variable, sha256: sha });
}

fakeTest("latchkey: delivers through node + runCli with the key on stdin only", async (f) => {
  const s = mk(f, "latchkey", { service: "openrouter" });
  assert((await s.status()).ready);
  const p = await s.store(await lctx(), new Secret(LKEY));
  assertEquals([p.store, p.loc, p.scope], ["latchkey", "latchkey:openrouter", { service: "openrouter" }]);
  assertEquals(await f.store("latchkey"), { openrouter: `Authorization: Bearer ${LKEY}` });
  const set = (await f.calls("node")).filter((c) => c.argv[5] === "set");
  assertEquals(set.length, 1);
  assertEquals(set[0].argv.slice(4), [`${f.bin}/latchkey`, "set", "openrouter"]);
  assertEquals(set[0].stdin, `Authorization: Bearer ${LKEY}`);
  await noArgvNoEnv(f, LKEY);
  assertEquals((await f.calls("latchkey")).length, 0); // latchkey's own CLI never runs
  assert(!JSON.stringify(p).includes(LKEY));
  const how = await s.delete(p, await lctx());
  assert(how.includes("left in Latchkey") && how.includes("latchkey auth clear openrouter"), how);
});

fakeTest("latchkey: an unknown service says how to fix it", async (f) => {
  const s = mk(f, "latchkey", {});
  const e = await caught(async () => s.store(await lctx("openai", "OPENAI_API_KEY"), new Secret(LKEY)));
  assert(e instanceof StoreError && e.kind === "unsupported", String(e));
  assert(e.fix?.includes("services register"), String(e.fix));
  assert(!e.message.includes(LKEY));
});

fakeTest("latchkey: a latchkey too old to embed is not ready and never gets the key", async (f) => {
  await f.scenario({ node: { mode: "old" } });
  const st = await mk(f, "latchkey", {}).status();
  assert(st.installed && !st.ready && st.fix?.includes("runCli"), JSON.stringify(st));
  const e = await caught(async () => mk(f, "latchkey", {}).store(await lctx(), new Secret(LKEY)));
  assert(e instanceof StoreError && e.kind === "unavailable", String(e));
  assertEquals(await f.store("latchkey"), {});
});

fakeTest("latchkey: no node, not ready", async (f) => {
  Deno.env.set("PATH", "/nonexistent");
  const st = await make("latchkey", { _bin: `${f.bin}/latchkey` }, { home: f.home }).status();
  assert(st.installed && !st.ready && st.detail.includes("node not found"), JSON.stringify(st));
});

Deno.test("latchkey: forwards only its own store env", () => {
  const s = make("latchkey", {}, {
    env: { LATCHKEY_DIRECTORY: "/tmp/x", LATCHKEY_ENCRYPTION_KEY: "k", LATCHKEY_GATEWAY: "y" },
  });
  assertEquals(Object.keys(s.childEnv()).sort(), ["LATCHKEY_DIRECTORY", "LATCHKEY_ENCRYPTION_KEY"]);
});

fakeTest("latchkey: tool output is redacted", async (f) => {
  await f.scenario({ node: { mode: "leak", match: " set " } });
  const e = await caught(async () => mk(f, "latchkey", {}).store(await lctx(), new Secret(LKEY)));
  assert(e instanceof StoreError, String(e));
  assert(!e.message.includes(LKEY) && !e.message.includes(LKEY.slice(-12)), e.message);
});

fakeTest("no store can put a key on argv or in a child's env (no opt-in left)", async (f) => {
  for (const name of ["fly", "netlify", "latchkey"]) {
    const s = mk(f, name, { app: "app", _allow_argv: true });
    const e = await caught(() => s.cli(["secrets", "set", LKEY], { secrets: [new Secret(LKEY)] }));
    assert(e instanceof StoreError && e.kind === "refused", `${name}: ${e}`);
  }
  const e = await caught(() => runCli(["fly", "x"], { env: { FLY_API_TOKEN: LKEY }, secrets: [new Secret(LKEY)] }));
  assert(e instanceof StoreError && e.kind === "refused", String(e));
  assertEquals(await f.calls(), []);
});

/** The real EMBED script under the real node, against a stand-in latchkey package (no real latchkey, no vault). */
Deno.test("latchkey: EMBED finds the package beside the binary and passes the header from stdin", async () => {
  const node = await resolveBin("node");
  if (!node) return console.log("  (skipped: no node on PATH)");
  const dir = await Deno.makeTempDir({ prefix: "keystand-lk-" });
  try {
    await Deno.mkdir(`${dir}/pkg/dist/src`, { recursive: true });
    await Deno.mkdir(`${dir}/bin`);
    await Deno.mkdir(`${dir}/data`);
    await Deno.writeTextFile(
      `${dir}/pkg/package.json`,
      JSON.stringify({ name: "latchkey", version: "9.9.9", type: "module" }),
    );
    await Deno.writeTextFile(`${dir}/pkg/dist/src/cli.js`, "#!/usr/bin/env node\n");
    await Deno.chmod(`${dir}/pkg/dist/src/cli.js`, 0o755);
    await Deno.writeTextFile(
      `${dir}/pkg/dist/src/index.js`,
      'import { writeFileSync } from "node:fs";\n' +
        "export async function runCli(args) {\n" +
        '  writeFileSync(process.env.LATCHKEY_DIRECTORY + "/got.json", JSON.stringify({ args, argv: process.argv }));\n' +
        '  return { exitCode: 0, stdout: "Credentials stored.\\n", stderr: "" };\n' +
        "}\n",
    );
    await Deno.symlink(`${dir}/pkg/dist/src/cli.js`, `${dir}/bin/latchkey`);
    const seen: { argv: string[]; env: Record<string, string> }[] = [];
    const runner = (argv: string[], o: any = {}) => {
      seen.push({ argv, env: o.env ?? {} });
      return runCli(argv, o);
    };
    const s = make("latchkey", { _bin: `${dir}/bin/latchkey`, service: "openrouter" }, {
      env: { LATCHKEY_DIRECTORY: `${dir}/data` },
      runner,
    });
    const st = await s.status();
    assert(st.ready, JSON.stringify(st));
    await s.store(await lctx(), new Secret(LKEY));
    const got = JSON.parse(await Deno.readTextFile(`${dir}/data/got.json`));
    assertEquals(got.args, ["auth", "set", "openrouter", "-H", `Authorization: Bearer ${LKEY}`]);
    assertEquals(got.argv.slice(1), [`${dir}/bin/latchkey`, "set", "openrouter"]);
    assertEquals(seen.length, 2);
    for (const c of seen) {
      assertEquals(c.argv[0], node);
      assert(!c.argv.join(" ").includes(LKEY) && !JSON.stringify(c.env).includes(LKEY));
    }
    // a binary that isn't the latchkey package is refused before the key is read
    await Deno.writeTextFile(`${dir}/pkg/package.json`, JSON.stringify({ name: "not-latchkey" }));
    const e = await caught(async () => s.store(await lctx(), new Secret(LKEY)));
    assert(e instanceof StoreError && e.kind === "unavailable", String(e));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

fakeTest("onecli and authsome: status probes (store, delete: stores_onecli_authsome_test.ts)", async (f) => {
  assert((await mk(f, "authsome", {}).status()).ready, "authsome");
  assert((await mk(f, "onecli", { vault: "Agents" }).status()).ready, "onecli");
  assertEquals((await f.calls()).map((c) => c.argv), [["daemon", "status"], ["whoami"], ["whoami", "--json"], [
    "vaults",
    "services",
    "list",
    "--vault",
    "Agents",
    "--json",
  ]]);
});

Deno.test("every store has a verified/beta label, and every verified entry is a real store", async () => {
  const { storeLabel, storeEvidence, VERIFIED } = await import("../../src/helper/stores/verified.ts");
  for (const name of Object.keys(STORES)) {
    assert(["verified", "beta"].includes(storeLabel(name)), name);
    assertEquals(storeLabel(name) === "verified", storeEvidence(name) !== null, name);
  }
  for (const name of Object.keys(VERIFIED)) assert(name in STORES, `${name} is not a store`);
  assertEquals(storeLabel("not-a-store"), "beta");
  // docs/stores.md carries the same label for each store
  const doc = await Deno.readTextFile(new URL("../../docs/stores.md", import.meta.url));
  for (const name of Object.keys(STORES)) {
    const row = doc.split("\n").find((l) => l.startsWith(`| \`${name}\` `));
    assert(row, `docs/stores.md has no row for ${name}`);
    assert(row.includes(`| ${storeLabel(name)} `), `${name}: docs label differs from verified.ts`);
  }
});
