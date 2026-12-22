// Delivery config rules, carried over from tests/test_config.py (precedence, what a project file may and may not do,
// --to parsing, salt, project ids) when the Python build was removed. Temp homes only.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, tempHome } from "./_helpers.ts";
import { checkProject, Config, ConfigError, loadProject, parseTo, plan } from "../../src/core/config.ts";
import { projectRoot } from "../../src/helper/flow.ts";

allowTestRoots();

const SALT = "00".repeat(16);
// recovery pinned to the Keychain so the answers don't depend on the OS (Python patched platform_recovery)
const cfg = (data: Record<string, unknown> = {}) =>
  new Config("/nonexistent", { version: 1, install_salt: SALT, recovery: "keychain", ...data });
const names = (p: { targets: [string, unknown][] }) => p.targets.map(([n]) => n);
const opts = (p: { targets: [string, Record<string, unknown>][] }, n: string) => p.targets.find(([x]) => x === n)![1];
function refuses(fn: () => unknown, msg?: string): void {
  try {
    fn();
  } catch (e) {
    assert(e instanceof ConfigError, `not a ConfigError: ${e}`);
    if (msg) assert(e.message.includes(msg), `"${e.message}" lacks "${msg}"`);
    return;
  }
  throw new Error("expected a ConfigError");
}

Deno.test("config: the built-in default is the Keychain + .env", () => {
  const pl = plan(cfg(), "virlo");
  assertEquals(names(pl), ["keychain", "env"]);
  assertEquals([pl.source, pl.recovery], ["builtin", "keychain"]);
});

Deno.test("config: precedence matrix - cli > project site > project > global site > global default", () => {
  const c = cfg({
    default: ["env", "op"],
    sites: { virlo: { stores: ["env", "doppler"] } },
    stores: { op: { vault: "Dev" }, "gh-secret": {} },
  });
  assertEquals(names(plan(c, "other")), ["keychain", "env", "op"]);
  assertEquals(opts(plan(c, "other"), "op"), { vault: "Dev" });
  assertEquals(plan(c, "virlo").source, "global-site");
  assertEquals(names(plan(c, "virlo")), ["keychain", "env", "doppler"]);
  const proj = checkProject({ stores: ["env", "op"], sites: { virlo: { stores: ["env"] } } });
  assertEquals(names(plan(c, "virlo", { project: proj })), ["keychain", "env"]);
  assertEquals(names(plan(c, "other", { project: proj })), ["keychain", "env", "op"]);
  const cli = plan(c, "virlo", { to: "op:vault=Work,gh-secret:repo=me/app", project: proj });
  assertEquals([cli.source, names(cli)], ["cli", ["keychain", "op", "gh-secret"]]);
  assertEquals(opts(cli, "op"), { vault: "Work" });
  assertEquals(opts(cli, "gh-secret"), { repo: "me/app" });
});

Deno.test("config: no KEYSTAND_/KEYRACK_/KEYGAL_ env var selects or redirects a store", () => {
  const vars = ["KEYSTAND_", "KEYRACK_", "KEYGAL_"].flatMap((p) => ["STORES", "TO"].map((n) => p + n));
  for (const v of vars) Deno.env.set(v, "op");
  try {
    assertEquals(names(plan(cfg(), "virlo")), ["keychain", "env"]);
  } finally {
    for (const v of vars) Deno.env.delete(v);
  }
});

Deno.test("config: a project can't add stores, endpoints, binaries, env forwarding, argv or recovery", async () => {
  const c = cfg({ stores: { vault: { addr: "https://vault.example.com" } } });
  refuses(() => plan(c, "x", { project: checkProject({ stores: ["op"] }) })); // op isn't enabled globally
  refuses(() =>
    plan(c, "x", {
      project: checkProject({ stores: ["vault"], store_options: { vault: { addr: "https://evil.example.com" } } }),
    })
  );
  const h = await tempHome();
  for (
    const bad of [{ stores_def: {} }, { bin: "/tmp/x" }, { forward_env: ["X"] }, { allow_argv_secrets: true }, {
      recovery: "op",
    }]
  ) {
    await Deno.writeTextFile(`${h}/.keystand.json`, JSON.stringify(bad));
    let threw = false;
    try {
      await loadProject(h);
    } catch (e) {
      threw = e instanceof ConfigError;
    }
    assert(threw, JSON.stringify(bad));
  }
  const ok = plan(c, "x", { project: checkProject({ stores: ["vault"], store_options: { vault: { mount: "kv" } } }) });
  assertEquals(opts(ok, "vault").mount, "kv");
});

Deno.test("config: inline --to options are allowlisted; detect-only and made-up stores refused", () => {
  const c = cfg();
  for (
    const to of [
      "vault:addr=https://evil.example.com",
      "op:account=someone",
      "op:vault=bad;name",
      "authsome",
      "webhook",
    ]
  ) {
    refuses(() => plan(c, "x", { to }), undefined);
  }
});

Deno.test("config: an experimental store needs a global listing", () => {
  refuses(() => plan(cfg(), "x", { to: "azure-kv:vault=kv" }), "experimental");
  assertEquals(names(plan(cfg({ stores: { "azure-kv": { vault: "kv" } } }), "x", { to: "azure-kv" })), [
    "keychain",
    "azure-kv",
  ]);
});

Deno.test("config: netlify and latchkey need no argv opt-in; the retired allow_argv_secrets is read and ignored", () => {
  for (const s of ["netlify", "latchkey"]) {
    assert(names(plan(cfg({ stores: { [s]: {} } }), "x", { to: s })).includes(s), s);
    for (const v of [true, false]) {
      assert(names(plan(cfg({ allow_argv_secrets: v, stores: { [s]: {} } }), "x", { to: s })).includes(s), s);
    }
  }
});

Deno.test("config: parseTo, and product names (1password, Bitwarden) map to the store", () => {
  assertEquals(parseTo("env,op:vault=Work,account=x,gh-secret:repo=me/app"), [
    ["env", {}],
    ["op", { vault: "Work", account: "x" }],
    ["gh-secret", { repo: "me/app" }],
  ]);
  for (const bad of ["", "vault=x", "op:novalue"]) refuses(() => parseTo(bad));
  assertEquals(parseTo("1password:vault=Work,Bitwarden,1Password"), [["op", { vault: "Work" }], ["bw", {}], [
    "op",
    {},
  ]]);
  assertEquals(parseTo("onepassword"), [["op", {}]]);
  assertEquals(names(plan(cfg(), "x", { to: "1password" })).at(-1), "op");
  refuses(() => plan(cfg(), "x", { to: "op,1password" })); // one store listed twice under two names
});

Deno.test("config: global validation - no generic store, forward_env only auth vars, absolute bin, known keys", () => {
  for (
    const bad of [
      { stores: { webhook: {} } },
      { stores: { op: { forward_env: ["PATH"] } } },
      { stores: { op: { bin: "relative/op" } } },
      { stores: { op: { nope: 1 } } },
      { unknown_key: 1 },
      { recovery: "gh-secret" },
      { stores: { vault: { addr: "http://evil.example.com" } } },
    ]
  ) refuses(() => cfg(bad), undefined);
  const c = cfg({ stores: { op: { forward_env: ["OP_SERVICE_ACCOUNT_TOKEN"], bin: "/opt/op" } } });
  assertEquals(c.forwardEnv("op"), ["OP_SERVICE_ACCOUNT_TOKEN"]);
  assertEquals(c.storeOpts("op"), { _bin: "/opt/op" });
});

Deno.test("config: a missing salt is created 0600; project ids are salted, stable and hold no path", async () => {
  const h = await tempHome();
  const c = await Config.load(h);
  assertEquals((await Deno.stat(`${h}/config.json`)).mode! & 0o777, 0o600);
  assertEquals(c.salt.length, 32);
  const pid = await c.projectId(h);
  assert(/^p-[0-9a-f]{8}$/.test(pid), pid);
  assertEquals(pid, await (await Config.load(h)).projectId(h));
  assert(!pid.includes(h));
  await Deno.mkdir(`${h}/x`);
  assert((await (await Config.load(`${h}/x`)).projectId(h)) !== pid);
});

Deno.test("config: the project root is the git top level", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/repo/.git`, { recursive: true });
  await Deno.mkdir(`${h}/repo/a/b`, { recursive: true });
  assertEquals(await projectRoot(`${h}/repo/a/b`), await Deno.realPath(`${h}/repo`));
});
