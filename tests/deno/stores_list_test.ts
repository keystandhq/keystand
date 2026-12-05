// Port of the store-level half of tests/test_stores.py (listing against the fake CLIs / fake REST, digests,
// after-update actions, the argv opt-in for netlify) and tests/test_latchkey_store.py (the opt-in argv store).
// The matching (certainty) and detection parts belong to stores.py's port; here each listing row is checked against
// the stored value directly (heldSecret / digest), which is what certainty() builds on.
import { assert, assertEquals } from "./_assert.ts";
import { caught, FAKE_TOOLS, FakeRest, type Fakes, fakeTest, renderHandler, writeWrapper } from "./_fakes.ts";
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
  assertEquals(await s.delete(p, await ctx()), "absent");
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
  assert(s.cls.digestVerified); // verified live with a known value (kgstores/supabase.py)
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

fakeTest("list: netlify needs the argv opt-in", async (f) => {
  const e = await caught(async () => mk(f, "netlify", {}).store(await ctx(), new Secret(KEY)));
  assert(e instanceof StoreError && e.kind === "refused", String(e));
  assertEquals(await f.calls("netlify"), []);
  const ok = mk(f, "netlify", { _allow_argv: true });
  await ok.store(await ctx(), new Secret(KEY));
  assert(await fingerprint(ok, (await ok.listHeld())[0]));
  for (const c of await f.calls()) assert(c.tool === "netlify" || !c.argv.join(" ").includes(KEY));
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

// ---------------- latchkey (tests/test_latchkey_store.py, store level) ----------------
const LKEY = "sk-or-v1-" + "fake0".repeat(10);
async function lctx(site = "openrouter", variable = "OPENROUTER_API_KEY") {
  const sha = await new Secret(LKEY).sha256();
  return new KeyCtx({ key_id: sha.slice(0, 12), site, var: variable, sha256: sha });
}

fakeTest("latchkey: detect only until allowed", async (f) => {
  const st = await mk(f, "latchkey", {}).status();
  assert(st.installed && !st.ready);
  assert(st.fix?.includes("allow_argv_secrets"));
  const e = await caught(async () => mk(f, "latchkey", {}).store(await lctx(), new Secret(LKEY)));
  assert(e instanceof StoreError && e.kind === "refused", String(e));
  assertEquals((await f.calls("latchkey")).filter((c) => c.argv.includes("auth")), []);
});

fakeTest("latchkey: delivers when allowed; only latchkey sees the key on argv", async (f) => {
  const s = mk(f, "latchkey", { _allow_argv: true, service: "openrouter" });
  assert((await s.status()).ready);
  const p = await s.store(await lctx(), new Secret(LKEY));
  assertEquals([p.store, p.loc, p.scope], ["latchkey", "latchkey:openrouter", { service: "openrouter" }]);
  assertEquals(await f.store("latchkey"), { openrouter: `Authorization: Bearer ${LKEY}` });
  for (const c of await f.calls()) {
    if (c.tool !== "latchkey") assert(!c.argv.join(" ").includes(LKEY));
    assert(!JSON.stringify(c.env).includes(LKEY));
  }
  assert(!JSON.stringify(p).includes(LKEY));
  const how = await s.delete(p, await lctx());
  assert(how.includes("left in Latchkey") && how.includes("latchkey auth clear openrouter"), how);
});

fakeTest("latchkey: an unknown service says how to fix it", async (f) => {
  const s = mk(f, "latchkey", { _allow_argv: true });
  const e = await caught(async () => s.store(await lctx("openai", "OPENAI_API_KEY"), new Secret(LKEY)));
  assert(e instanceof StoreError && e.kind === "unsupported", String(e));
  assert(e.fix?.includes("services register"), String(e.fix));
  assert(!e.message.includes(LKEY));
});

Deno.test("latchkey: forwards only its own store env", () => {
  const s = make("latchkey", { _allow_argv: true }, {
    env: { LATCHKEY_DIRECTORY: "/tmp/x", LATCHKEY_ENCRYPTION_KEY: "k", LATCHKEY_GATEWAY: "y" },
  });
  assertEquals(Object.keys(s.childEnv()).sort(), ["LATCHKEY_DIRECTORY", "LATCHKEY_ENCRYPTION_KEY"]);
});

fakeTest("latchkey: tool output is redacted", async (f) => {
  await f.scenario({ latchkey: { mode: "leak" } });
  const e = await caught(async () => mk(f, "latchkey", { _allow_argv: true }).store(await lctx(), new Secret(LKEY)));
  assert(e instanceof StoreError, String(e));
  assert(!e.message.includes(LKEY) && !e.message.includes(LKEY.slice(-12)), e.message);
});

fakeTest("latchkey: other stores still can't put a key on argv", async (f) => {
  const s = mk(f, "fly", { app: "app", _allow_argv: true });
  const e = await caught(() => s.cli(["secrets", "set", LKEY], { secrets: [new Secret(LKEY)], argvSecretOk: true }));
  assert(e instanceof StoreError && e.kind === "refused", String(e));
  assertEquals(await f.calls(), []);
});

fakeTest("detect-only stores: status probes, store refuses with how they get keys", async (f) => {
  for (const name of ["authsome", "onecli"]) {
    const s = mk(f, name, {});
    assert((await s.status()).ready, name);
    const e = await caught(async () => s.store(await ctx(), new Secret(KEY)));
    assert(e instanceof StoreError && e.kind === "unsupported" && e.message.startsWith(`${name}: `), String(e));
  }
  assertEquals((await f.calls()).map((c) => c.argv), [["--version"], ["status"]]);
});
