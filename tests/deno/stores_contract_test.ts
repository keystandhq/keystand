// The contract every store passes, against fake CLIs (tests/fakes/)
// or in-process fake REST servers. No real vault, no network beyond 127.0.0.1.
// For each store: status ready / not installed / logged out; store returns a pointer with no secret and no path; the
// secret is never in argv or env (stdin, a deleted 0600 temp file, or an HTTPS body); store is idempotent; a
// 300-character value with special characters reads back exactly; find works without a pointer; delete only removes
// Keystand-marked items (any spelling: keystand, keyrack, keygal) and is idempotent; errors map to kinds; timeouts kill; tool output is redacted; write-only
// stores refuse read/find. Plus the registry (and its drift against src/core/stores_table.json) and the env-file rules.
import { assert, assertEquals } from "./_assert.ts";
import {
  caught,
  FakeRest,
  type Fakes,
  fakeTest,
  infisicalHandler,
  renderHandler,
  type RestHandler,
  vaultHandler,
} from "./_fakes.ts";
import { ROOT } from "./_helpers.ts";
import { ConfigError } from "../../src/core/config.ts";
import * as P from "../../src/core/perms.ts";
import {
  InvalidIdent,
  KeyCtx,
  NotSupported,
  type Pointer,
  Query,
  Secret,
  StoreError,
} from "../../src/helper/stores/base.ts";
import { make, ORDER, STORES } from "../../src/helper/stores/registry.ts";
import type { InfisicalStore } from "../../src/helper/stores/infisical.ts";
import type { AwsSmStore } from "../../src/helper/stores/aws_sm.ts";

const ALPHA = Array.from({ length: 26 }, (_, i) => String.fromCharCode(0x41 + i)).join("");
const VALUE = ("kgc_" + crypto.randomUUID().replaceAll("-", "") + '+/=$"\\!&;|<>()`#%^*~ []{}?@:,.' + ALPHA.repeat(10))
  .slice(0, 300);
assertEquals(VALUE.length, 300);

async function ctxFor(value = VALUE, site = "example", proj: string | null = null, meta: string | null = null) {
  const sha = await new Secret(value).sha256();
  return new KeyCtx({
    key_id: sha.slice(0, 12),
    site,
    var: "EXAMPLE_API_KEY",
    sha256: sha,
    meta,
    ...(proj ? { project_id: "p-0000abcd", project_root: proj, env_file: `${proj}/.env` } : {}),
  });
}

const clean = (p: Pointer) => Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("_"))) as Pointer;

// name: [opts, env, fake tool, value passed via]
const SPECS: Record<string, [Record<string, any>, Record<string, string>, string | null, string]> = {
  "keychain": [{}, {}, "security", "stdin"],
  "secret-tool": [{}, {}, "secret-tool", "stdin"],
  "op": [{ vault: "Keyrack" }, { OP_SERVICE_ACCOUNT_TOKEN: "ops_fake" }, "op", "stdin"],
  "bw": [{}, { BW_SESSION: "sess" }, "bw", "stdin"],
  "pass": [{}, {}, "pass", "stdin"],
  "doppler": [{ project: "app", config: "dev" }, { DOPPLER_TOKEN: "dp.pt.fake" }, "doppler", "stdin"],
  "aws-sm": [{ region: "us-east-1" }, {}, "aws", "file"],
  "gcp-sm": [{ project: "proj" }, {}, "gcloud", "stdin"],
  "azure-kv": [{ vault: "kv" }, {}, "az", "file"],
  "gh-secret": [{ repo: "me/app" }, {}, "gh", "stdin"],
  "vercel": [{ project: "app" }, {}, "vercel", "stdin"],
  "wrangler": [{ worker: "w" }, {}, "wrangler", "stdin"],
  "fly": [{ app: "app" }, {}, "fly", "stdin"],
  "supabase": [{ project_ref: "abcdefghijklmnopqrst" }, {}, "supabase", "file"],
  "firebase": [{ project: "proj" }, {}, "firebase", "stdin"],
  "railway": [{ service: "web" }, {}, "railway", "stdin"],
  "render": [{ service_id: "srv-1" }, { RENDER_API_KEY: "tok" }, null, "body"],
  "vault": [{}, { VAULT_TOKEN: "tok" }, null, "body"],
  "infisical": [{ project_id: "proj-1", environment: "dev" }, { INFISICAL_TOKEN: "tok" }, null, "body"],
  "env": [{}, {}, null, "file"],
};
const META_STORES = new Set(["gcp-sm", "aws-sm", "vault", "infisical", "op", "bw"]); // carry kgstores.perms text
const REST: Record<string, [RestHandler, string]> = {
  vault: [vaultHandler, "addr"],
  infisical: [infisicalHandler, "domain"],
  render: [renderHandler, "api"],
};

async function walk(dir: string, suffix: string): Promise<string[]> {
  const out: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) out.push(...await walk(p, suffix));
      else if (e.name.endsWith(suffix)) out.push(p);
    }
  } catch { /* missing */ }
  return out;
}

async function count(f: Fakes, tool: string): Promise<number> {
  const d = await f.store(tool);
  if (tool === "pass") return (await walk(`${f.home}/pass`, ".gpg")).length;
  if (["security", "secret-tool", "op", "bw"].includes(tool)) { // bw: trashed items carry deletedDate
    const items = d.items ?? {};
    return (Array.isArray(items) ? items : Object.values(items)).filter((x: any) => !x?.deletedDate).length;
  }
  if (tool === "aws") return Object.values(d.secrets ?? {}).filter((x: any) => !x.DeletedDate).length;
  if (["gcloud", "az", "gh"].includes(tool)) return Object.keys(d.secrets ?? {}).length;
  if (["supabase", "railway"].includes(tool)) {
    return Object.values(d).reduce((n: number, v: any) => n + Object.keys(v).length, 0);
  }
  return Object.keys(d).length;
}

/** One store's test fixture (Python ContractBase.setUp). */
class Fx {
  opts: Record<string, any>;
  env: Record<string, string>;
  tool: string | null;
  channel: string;
  rest: FakeRest | null = null;
  proj: string | null = null;
  constructor(public name: string, public f: Fakes) {
    const [o, e, t, c] = SPECS[name];
    this.opts = { ...o };
    this.env = { ...e };
    this.tool = t;
    this.channel = c;
  }
  async init() {
    if (REST[this.name]) {
      this.rest = new FakeRest(REST[this.name][0]);
      this.opts[REST[this.name][1]] = this.rest.url;
    }
    if (this.name === "pass") {
      await Deno.mkdir(`${this.f.home}/pass`);
      await Deno.writeTextFile(`${this.f.home}/pass/.gpg-id`, "fake\n");
      this.env.PASSWORD_STORE_DIR = `${this.f.home}/pass`;
    }
    if (this.name === "env") {
      this.proj = `${this.f.home}/proj`;
      await Deno.mkdir(this.proj);
    }
    return this;
  }
  open(extra: Record<string, any> = {}) {
    return make(this.name, { ...this.opts, ...extra }, { env: this.env, home: this.f.home });
  }
  ctx(value = VALUE, site = "example") {
    return ctxFor(value, site, this.proj);
  }
  async items(): Promise<number> {
    if (this.rest) return this.rest.store.size;
    if (this.name === "env") {
      return (await Deno.readTextFile(`${this.proj}/.env`)).split("\n").filter((l) => l.startsWith("EXAMPLE_API_KEY="))
        .length;
    }
    return await count(this.f, this.tool!);
  }
  async close() {
    if (this.rest) await this.rest.close();
  }
}

/** Stores whose items carry Keystand's name (marker, item name, service, folder) and can be read back. */
const COMPAT_STORES = new Set([
  "keychain",
  "secret-tool",
  "op",
  "bw",
  "pass",
  "aws-sm",
  "gcp-sm",
  "azure-kv",
  "vault",
  "infisical",
]);
const OLD_CAPS: Record<string, string> = { keygal: "KeyGal", keyrack: "Keyrack" };
/** Text with the Keystand spelling turned into an old one (keygal/KeyGal or keyrack/Keyrack). */
const spell = (t: string, old: string) => t.replaceAll("keystand", old).replaceAll("Keystand", OLD_CAPS[old]);

async function stateText(x: Fx): Promise<string> {
  if (x.rest) return JSON.stringify([[...x.rest.store], [...x.rest.meta]]);
  if (x.name === "pass") {
    const files = await walk(`${x.f.home}/pass`, ".gpg");
    const rel = files.map((f) => f.slice(`${x.f.home}/pass/`.length)); // the temp home's own name may say keyrack
    return rel.join("\n") + (await Promise.all(files.map((f) => Deno.readTextFile(f)))).join("\n");
  }
  return await Deno.readTextFile(`${x.f.state}/${x.tool}.json`);
}

/** Rewrite what the store holds as if a pre-rename build had written it. */
async function toOld(x: Fx, old: string): Promise<void> {
  if (x.rest) {
    for (const m of [x.rest.store, x.rest.meta]) {
      const rows = JSON.parse(spell(JSON.stringify([...m]), old)) as [string, any][];
      m.clear();
      for (const [k, v] of rows) m.set(k, v);
    }
  } else if (x.name === "pass") {
    for (const f of await walk(`${x.f.home}/pass/keystand`, ".gpg")) {
      await Deno.writeTextFile(f, spell(await Deno.readTextFile(f), old));
    }
    await Deno.rename(`${x.f.home}/pass/keystand`, `${x.f.home}/pass/${old}`);
  } else {
    const f = `${x.f.state}/${x.tool}.json`;
    await Deno.writeTextFile(f, spell(await Deno.readTextFile(f), old));
  }
}

/** One contract case for one store; `skip` (Python skipTest) marks it ignored instead of passing silently. */
function contract(name: string, label: string, fn: (x: Fx) => Promise<void>, skip = false) {
  fakeTest(`contract ${name}: ${label}`, async (f) => {
    const x = await new Fx(name, f).init();
    try {
      await fn(x);
    } finally {
      await x.close();
    }
  }, { ignore: skip });
}

/** raw, JSON-escaped (op/vault/infisical), base64 JSON (bw) or hex (security -i) */
function carries(text: string): boolean {
  const forms = [
    VALUE,
    JSON.stringify(VALUE).slice(1, -1),
    [...new TextEncoder().encode(VALUE)].map((b) => b.toString(16).padStart(2, "0")).join(""),
  ];
  let all = text;
  const t = text.trim();
  if (t && /^[A-Za-z0-9+/]+=*$/.test(t)) {
    try {
      all += new TextDecoder().decode(Uint8Array.from(atob(t), (c) => c.charCodeAt(0)));
    } catch { /* not base64 */ }
  }
  return forms.some((fm) => all.includes(fm));
}

for (const name of Object.keys(SPECS)) {
  // 1. status
  contract(name, "status ready", async (x) => {
    const st = await x.open().status();
    assert(st.installed && st.ready, st.detail);
  });

  contract(name, "status not installed", async (x) => {
    const st = await x.open({ _bin: "/nonexistent/tool" }).status();
    assert(!st.installed && !st.ready);
    assert(st.fix);
  }, !SPECS[name][2]); // no CLI

  contract(name, "status logged out has a next action", async (x) => {
    if (x.rest) x.env = {};
    else await x.f.scenario({ [x.tool!]: { mode: ["keychain", "bw"].includes(name) ? "locked" : "logged_out" } });
    const st = await x.open().status();
    assert(!st.ready);
    assert(st.fix, st.detail);
  }, ["env", "pass"].includes(name)); // no login state

  // 2-3. store: pointer safety, channel, idempotence
  contract(name, "store: pointer safe, secret off argv and env", async (x) => {
    const p = clean(await x.open().store(await x.ctx(), new Secret(VALUE)));
    assertEquals(p.store, name);
    const text = JSON.stringify(p);
    assertEquals(JSON.parse(text), p);
    assert(!text.includes(VALUE.slice(0, 16)));
    for (const bad of [x.f.home, "/Users/", "/home/", "/var/", "/tmp/", "/private/"]) assert(!text.includes(bad), bad);
    const desc = x.open().describe(p);
    assert(!desc.includes(VALUE.slice(0, 16)));
    assert(!desc.includes(x.f.home));
    const calls = await x.f.calls();
    for (const c of calls) {
      assert(!c.argv.join(" ").includes(VALUE.slice(0, 16)), `argv of ${c.tool}`);
      assert(!JSON.stringify(c.env).includes(VALUE.slice(0, 16)), `env of ${c.tool}`);
    }
    if (x.channel === "stdin") assert(calls.some((c) => carries(c.stdin)), "value not on any stdin");
    if (x.channel === "body") {
      assert(x.rest!.requests.some((r) => carries(r.body)), "value not in any body");
      assert(
        !x.rest!.requests.some((r) =>
          r.path.includes(VALUE.slice(0, 16)) || JSON.stringify(r.headers).includes(VALUE.slice(0, 16))
        ),
      );
    }
    let left: string[] = [];
    try {
      left = [...Deno.readDirSync(`${x.f.home}/run`)].map((e) => e.name);
    } catch { /* no run folder */ }
    assertEquals(left, []); // temp files gone
  });

  contract(name, "store is idempotent", async (x) => {
    const s = x.open();
    const p1 = await s.store(await x.ctx(), new Secret(VALUE));
    const n = await x.items();
    const p2 = await s.store(await x.ctx(), new Secret(VALUE));
    assertEquals(await x.items(), n);
    assertEquals(n, 1);
    assertEquals([p1.store, p1.loc], [p2.store, p2.loc]);
  });

  // 4-6. read / find / delete
  contract(name, "read, find, delete", async (x) => {
    const s = x.open();
    const ctx = await x.ctx();
    const p = clean(await s.store(ctx, new Secret(VALUE)));
    if (s.caps.read) assertEquals((await s.read(p, ctx)).revealStr(), VALUE);
    else assert((await caught(() => s.read(p, ctx))) instanceof NotSupported);
    if (s.caps.find) {
      const found = await s.find(new Query("example"));
      assertEquals(found.map((f) => f.loc), [p.loc]);
      assertEquals(found[0].key_id, ctx.key_id);
      assertEquals(await s.find(new Query("other-site")), []);
    } else {
      assert((await caught(() => s.find(new Query("example")))) instanceof NotSupported);
    }
    assertEquals(await s.delete(p, ctx), "deleted");
    assertEquals(await x.items(), 0);
    assertEquals(await s.delete(p, ctx), "absent");
    if (s.caps.read) {
      const e = await caught(() => s.read(p, ctx));
      assert(e instanceof StoreError && e.kind === "not_found", String(e));
    }
  });

  // perms/scope travel with the item where the store has labels/tags/fields (adoption elsewhere)
  contract(name, "perms meta round trip", async (x) => {
    const perms = ["r2:*", "zone:dns:edit"], scope = { bucket: "media", account: "main" };
    const s = x.open();
    const ctx = await ctxFor(VALUE, "example", x.proj, P.encode(perms, scope));
    const p = clean(await s.store(ctx, new Secret(VALUE)));
    const got = await s.meta(p);
    if (META_STORES.has(name)) {
      assertEquals(P.decode(got), [[...perms].sort(), { account: "main", bucket: "media" }]);
      if (s.caps.read) assertEquals((await s.read(p, ctx)).revealStr(), VALUE); // metadata doesn't disturb the value
    } else {
      assertEquals(got, null);
    }
    const other = "another-value-without-perms-123";
    const c2 = await ctxFor(other, "example", x.proj); // the ledger's copy at that name may be replaced
    c2.owners = [{ key_id: ctx.key_id, sha256: ctx.sha256, loc: p.loc, scope: p.scope }];
    const p2 = clean(await s.store(c2, new Secret(other)));
    if (META_STORES.has(name)) assertEquals(await s.meta(p2), null);
  });

  // The 2026-12-06 rename: new items carry only the Keystand spelling; an item (and its ledger pointer) written with
  // the KeyGal spelling (every item before the rename) or the Keyrack one is still found, read, meta'd and deleted.
  contract(name, "new items carry the keystand marker only", async (x) => {
    const s = x.open();
    await s.store(await ctxFor(VALUE, "example", x.proj, P.encode(["r2:*"], {})), new Secret(VALUE));
    const text = await stateText(x);
    assert(text.includes("keystand"), "no keystand marker written");
    assert(!/keygal|keyrack|KeyGal/.test(text), "an old marker was written");
  }, !COMPAT_STORES.has(name));

  for (const old of ["keygal", "keyrack"]) {
    contract(name, `items with the old ${old} marker are found, read, meta'd and deleted`, async (x) => {
      const s = x.open();
      const perms = ["r2:*"], scope = { bucket: "media" };
      const ctx = await ctxFor(VALUE, "example", x.proj, P.encode(perms, scope));
      const p = clean(await s.store(ctx, new Secret(VALUE)));
      await toOld(x, old);
      const oldPtr = JSON.parse(spell(JSON.stringify(p), old)) as Pointer;
      if (s.caps.find) {
        const found = await s.find(new Query("example"));
        assertEquals(found.map((f) => f.loc), [oldPtr.loc]);
        assertEquals(found[0].key_id, ctx.key_id);
      }
      assertEquals((await s.read(oldPtr, ctx)).revealStr(), VALUE);
      if (META_STORES.has(name)) assertEquals(P.decode(await s.meta(oldPtr)), [perms, scope]);
      // an old item is still only deleted for the matching ledger id
      let r: string;
      try {
        r = await s.delete(oldPtr, await x.ctx("a-different-key-value-123"));
      } catch (e) {
        if (!(e instanceof StoreError)) throw e;
        r = e.kind;
      }
      assert(["refused", "absent", "left_alone"].includes(r), r);
      assertEquals(await x.items(), 1);
      assertEquals(await s.delete(oldPtr, ctx), "deleted");
      assertEquals(await x.items(), 0);
    }, !COMPAT_STORES.has(name));
  }

  contract(name, "delete needs the matching ledger id", async (x) => {
    const s = x.open();
    const p = clean(await s.store(await x.ctx(), new Secret(VALUE)));
    const other = await x.ctx("a-different-key-value-123");
    let r: string;
    try {
      r = await s.delete(p, other);
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      r = e.kind;
    }
    if (!s.caps.write_only) { // deploy targets carry no id; the flow checks the ledger instead
      assert(["refused", "absent", "left_alone"].includes(r), r);
      assertEquals(await x.items(), 1);
    }
  });

  // 7-9. errors, timeouts, redaction
  contract(name, "errors map to kinds", async (x) => {
    if (x.rest) x.rest.mode = "denied";
    else await x.f.scenario({ [x.tool!]: { mode: ["keychain", "bw", "op"].includes(name) ? "locked" : "logged_out" } });
    const e = await caught(async () => x.open().store(await x.ctx(), new Secret(VALUE)));
    assert(e instanceof StoreError, String(e));
    assert(["locked", "not_ready", "denied", "error"].includes(e.kind), e.kind);
    assert(!e.message.includes(VALUE.slice(0, 16)));
  }, name === "env"); // file store

  contract(name, "timeout", async (x) => {
    if (x.rest) x.rest.mode = "timeout";
    else await x.f.scenario({ [x.tool!]: { mode: "timeout" } });
    const s = x.open();
    s.timeout = 1;
    const t = Date.now();
    const e = await caught(async () => s.store(await x.ctx(), new Secret(VALUE)));
    assert(e instanceof StoreError && e.kind === "timeout", String(e));
    assert(Date.now() - t < 8000);
  }, name === "env"); // file store

  contract(name, "a leaky tool is redacted", async (x) => {
    await x.f.scenario({ [x.tool!]: { mode: "leak" } });
    const e = await caught(async () => x.open().store(await x.ctx(), new Secret(VALUE)));
    assert(e instanceof StoreError, String(e));
    assert(!e.message.includes(VALUE.slice(0, 16)) && !e.message.includes(VALUE.slice(-16)), e.message);
  }, !SPECS[name][2] || SPECS[name][3] !== "stdin"); // no stdin CLI

  contract(name, "bad identifiers never reach the tool", async (x) => {
    const opts = (STORES[name] as any).options as Record<string, [string, string[]]>;
    const key = Object.keys(opts).find((k) => ["name", "vault", "repo", "opaque"].includes(opts[k][0]))!;
    const e = await caught(async () => x.open({ [key]: "-x; rm -rf ~" }).store(await x.ctx(), new Secret(VALUE)));
    assert(e instanceof StoreError || e instanceof InvalidIdent, String(e));
    assertEquals((await x.f.calls()).filter((c) => c.argv.join(" ").includes("rm -rf")), []);
  }, ["env", "keychain", "secret-tool", "pass", "vault"].includes(name)); // no free-form options
}

// ---------------- registry ----------------
/** Tested store by store in stores_list_test.ts instead (env:import / Netlify's API; latchkey through node + runCli),
 * and onecli / authsome in stores_onecli_authsome_test.ts (a recipe's API host; a temporary .env), with the same
 * never-in-argv-or-env checks. */
// wincred: Windows only; its command construction and logic are tested in wincred_test.ts with a fake PowerShell.
const LIST_TESTED = new Set(["latchkey", "netlify", "wincred", "onecli", "authsome"]);

Deno.test("registry: every storing store has a contract spec", () => {
  const storing = Object.entries(STORES).filter(([n, c]) => !c.caps.detect_only && !LIST_TESTED.has(n)).map(([n]) => n);
  assertEquals(new Set(storing), new Set(Object.keys(SPECS)));
});

Deno.test("registry: no store has a way to put a key on a command line", async () => {
  const caps = JSON.parse(await Deno.readTextFile(`${ROOT}/src/core/stores_table.json`)).stores;
  for (const [n, c] of Object.entries<any>(caps)) assert(!("argv_secret" in c.caps), n);
  for (const [n, c] of Object.entries(STORES)) assert(!("argv_secret" in c.caps), n);
  const runner = await Deno.readTextFile(`${ROOT}/src/helper/stores/runner.ts`);
  const base = await Deno.readTextFile(`${ROOT}/src/helper/stores/base.ts`);
  for (const t of [runner, base]) assert(!/argvSecretOk|_allow_argv/.test(t));
});

Deno.test("registry: caps consistent and flags declared", () => {
  for (const [n, c] of Object.entries(STORES)) {
    assertEquals(typeof c.verifiedDocs, "boolean", n);
    if (!c.verifiedDocs) assert(c.experimental, `${n}: unverified flags must be experimental`);
    if (c.caps.write_only) assert(!(c.caps.read || c.caps.find), n);
    if (c.caps.detect_only) assert(c.consumes, n);
    assert(c.docs, n);
    for (const [k, [kind, where]] of Object.entries(c.options)) {
      assert(where.every((w) => ["global", "project", "inline"].includes(w)), n);
      if (kind === "url") assertEquals(where, ["global"], `${n}.${k}: endpoints are global-only`);
    }
    assert(["none", "restart", "redeploy", "reload"].includes(c.after), n);
    assert([null, "value", "digest", "date", "name"].includes(c.listBy), n);
  }
});

Deno.test("registry: no generic stores", () => {
  for (const bad of ["webhook", "http", "exec", "script", "command", "plugin"]) assert(!(bad in STORES), bad);
});

Deno.test("infisical: the default (US cloud) and the EU cloud are in the compiled network allowlist", async () => {
  const { INFISICAL_DEFAULT } = await import("../../src/helper/stores/infisical.ts");
  const { INFISICAL_CLOUD_HOSTS, PHASE4_CLI, STORE_REST_HOSTS } = await import("../../src/permissions.ts");
  assertEquals(INFISICAL_DEFAULT, "https://app.infisical.com");
  assertEquals(INFISICAL_CLOUD_HOSTS, ["app.infisical.com", "eu.infisical.com"]);
  const net = PHASE4_CLI.flags.find((f) => f.startsWith("--allow-net="))!.slice("--allow-net=".length).split(",");
  for (const h of INFISICAL_CLOUD_HOSTS) {
    assert(STORE_REST_HOSTS.includes(h), h);
    assert(net.includes(h), `${h} in the CLI's --allow-net`);
  }
  for (const domain of [undefined, "https://eu.infisical.com"]) { // the default, then the EU cloud
    const s = make("infisical", { project_id: "proj-1", environment: "dev", ...(domain ? { domain } : {}) });
    assert(net.includes(new URL((s as InfisicalStore).base()).host), `${domain ?? "default"} is reachable`);
  }
});

Deno.test("registry matches src/core/stores_table.json", async () => {
  const table = JSON.parse(await Deno.readTextFile(`${ROOT}/src/core/stores_table.json`));
  assertEquals(ORDER, table.order);
  for (const name of ORDER) {
    const c = STORES[name], t = table.stores[name];
    assertEquals(c.title, t.title, `${name} title`);
    assertEquals(c.caps.asDict(), t.caps, `${name} caps`);
    assertEquals(c.experimental, t.experimental, `${name} experimental`);
    assertEquals(c.authEnv, t.auth_env, `${name} auth_env`);
    assertEquals(c.binary, t.binary, `${name} binary`);
    assertEquals(c.consumes ?? "", t.consumes ?? "", `${name} consumes`);
    assertEquals(Object.keys(c.options).sort(), Object.keys(t.options).sort(), `${name} options`);
    for (const [k, [kind, where]] of Object.entries(c.options)) {
      assertEquals(kind, t.options[k][0], `${name}.${k} kind`);
      assertEquals([...where].sort(), [...t.options[k][1]].sort(), `${name}.${k} where`);
    }
  }
});

// ---------------- the env file ----------------
async function envCtx(proj: string, v: string, envFile = `${proj}/.env`, sha?: string) {
  return new KeyCtx({
    key_id: sha ? "a".repeat(12) : (await new Secret(v).sha256()).slice(0, 12),
    site: "x",
    var: "K",
    sha256: sha ?? await new Secret(v).sha256(),
    project_id: "p-00000000",
    project_root: proj,
    env_file: envFile,
  });
}

fakeTest("env: quoting", async (f) => {
  const proj = `${f.home}/p`;
  await Deno.mkdir(proj);
  const s = make("env");
  let prev: KeyCtx | null = null;
  for (const [v, line] of [["abc+/=123", "K=abc+/=123"], ["a b", "K='a b'"], ["it's", `K="it's"`]]) {
    const c = await envCtx(proj, v);
    if (prev) c.owners = [{ key_id: prev.key_id, sha256: prev.sha256, loc: "env:p-00000000:K", scope: {} }];
    prev = c;
    await s.store(c, new Secret(v));
    assert((await Deno.readTextFile(`${proj}/.env`)).includes(line), line);
    const ptr = { store: "env", loc: "env:p-00000000:K", scope: { project: "p-00000000", file: ".env" }, at: "" };
    assertEquals((await s.read(ptr, c)).revealStr(), v);
  }
  assertEquals((await Deno.stat(`${proj}/.env`)).mode! & 0o777, 0o600);
});

fakeTest("env: refuses newlines and unquotable values", async (f) => {
  const proj = `${f.home}/p`;
  await Deno.mkdir(proj);
  const s = make("env");
  for (const v of ["a\nB=1", `it's "$x"`]) {
    const e = await caught(async () => s.store(await envCtx(proj, v, undefined, "x"), new Secret(v)));
    assert(e instanceof StoreError, String(e));
  }
});

fakeTest("env: refuses sensitive folders and names", async (f) => {
  const proj = `${f.home}/p`;
  await Deno.mkdir(proj);
  const s = make("env");
  for (const file of [`${f.home}/.ssh/.env`, `${proj}/config.json`]) {
    await Deno.mkdir(file.slice(0, file.lastIndexOf("/")), { recursive: true });
    const e = await caught(async () => s.store(await envCtx(proj, "v12345", file, "x"), new Secret("v12345")));
    assert(e instanceof StoreError, String(e));
  }
});

fakeTest("env: a git repo gets .gitignore first; a tracked file is refused", async (f) => {
  const proj = `${f.home}/repo`;
  await Deno.mkdir(proj);
  const git = (...a: string[]) =>
    new Deno.Command("git", { args: ["-C", proj, ...a], stdout: "null", stderr: "null" }).output();
  await git("init", "-q");
  const s = make("env");
  const p = await s.store(await envCtx(proj, "v12345abc"), new Secret("v12345abc"));
  assertEquals(p._note, "added .env to .gitignore");
  assertEquals(await Deno.readTextFile(`${proj}/.gitignore`), ".env\n");
  await Deno.writeTextFile(`${proj}/.env.local`, "X=1\n");
  await git("add", "-f", ".env.local");
  const e = await caught(async () =>
    s.store(await envCtx(proj, "v12345abc", `${proj}/.env.local`), new Secret("v12345abc"))
  );
  assert(e instanceof StoreError && e.kind === "refused" && e.fix === "git rm --cached .env.local", String(e));
});

// ---------------- regressions from the live runs (docs/research/stores-live-results.md) ----------------
fakeTest("live: a bw item in the trash is gone", async (f) => {
  const s = make("bw", {}, { env: { BW_SESSION: "sess" }, home: f.home });
  const ctx = await ctxFor();
  const p = await s.store(ctx, new Secret(VALUE));
  assertEquals(await s.delete(p, ctx), "deleted"); // default: moves to the trash
  const e = await caught(() => s.read(p, ctx)); // `bw get item` still returns it
  assert(e instanceof StoreError && e.kind === "not_found", String(e));
  assertEquals(await s.delete(p, ctx), "absent");
  assertEquals(await s.find(new Query("example")), []);
});

fakeTest("live: infisical pointer path round-trips", async (f) => {
  for (const [given, want] of [["/", "/"], ["", "/"], ["/kg/sub/", "/kg/sub"], ["kg/sub", "/kg/sub"]]) {
    const s = make("infisical", { project_id: "proj-1", environment: "dev", path: given }, {
      home: f.home,
    }) as InfisicalStore;
    assertEquals(s.scope().secretPath, want);
  }
  const bad = make("infisical", { project_id: "proj-1", environment: "dev", path: "/../x" }, { home: f.home });
  assert((await caught(() => (bad as InfisicalStore).scope())) instanceof InvalidIdent);
});

fakeTest("live: the aws endpoint is global-only and checked", async (f) => {
  const s = make("aws-sm", { endpoint: "http://127.0.0.1:4566", region: "us-east-1" }, { home: f.home }) as AwsSmStore;
  assertEquals(s.common().slice(2, 4), ["--endpoint-url", "http://127.0.0.1:4566"]);
  const { checkAddr } = await import("../../src/core/config.ts");
  for (const bad of ["http://example.com", "ftp://127.0.0.1", "https://user:pw@example.com"]) {
    assert((await caught(() => checkAddr(bad))) instanceof ConfigError, bad);
  }
  const e = await caught(() =>
    (make("aws-sm", { endpoint: "http://example.com" }, { home: f.home }) as AwsSmStore).common()
  );
  assert(e instanceof StoreError && e.kind === "invalid", String(e));
  assertEquals(STORES["aws-sm"].options.endpoint[1], ["global"]);
});

fakeTest("vault: refuses a pointer from another address and never follows redirects", async (f) => {
  const rest = new FakeRest(vaultHandler);
  const redirect = new FakeRest(() => [307, null]);
  try {
    const s = make("vault", { addr: rest.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const ctx = await ctxFor();
    const p = await s.store(ctx, new Secret(VALUE));
    const other = make("vault", { addr: redirect.url }, { env: { VAULT_TOKEN: "tok" }, home: f.home });
    const e = await caught(() => other.read(p, ctx));
    assert(e instanceof StoreError && e.kind === "unreachable", String(e));
    const st = await other.status(); // a 307 is an error, not a hop
    assert(!st.ready && st.detail.includes("HTTP 307"), st.detail);
    assertEquals(redirect.requests.length, 1);
  } finally {
    await rest.close();
    await redirect.close();
  }
});

fakeTest(
  "op: with no vault option, items in the pre-rename default vault (KeyGal) are found, read and deleted",
  async (f) => {
    const env = { OP_SERVICE_ACCOUNT_TOKEN: "ops_fake" };
    const s = make("op", {}, { env, home: f.home });
    const ctx = await ctxFor();
    const p = clean(await s.store(ctx, new Secret(VALUE)));
    assertEquals(p.scope.vault, "Keystand"); // new items go to the new default vault
    const file = `${f.state}/op.json`;
    await Deno.writeTextFile(file, spell(await Deno.readTextFile(file), "keygal"));
    const oldPtr = JSON.parse(spell(JSON.stringify(p), "keygal")) as Pointer;
    assertEquals(oldPtr.scope.vault, "KeyGal");
    const found = await s.find(new Query("example"));
    assertEquals(found.map((x) => [x.loc, x.scope.vault, x.key_id]), [[p.loc, "KeyGal", ctx.key_id]]);
    assertEquals((await s.read(found[0], ctx)).revealStr(), VALUE);
    assertEquals(await s.delete(oldPtr, ctx), "deleted");
    assertEquals(await s.find(new Query("example")), []);
  },
);

/** The fake op's vaults that exist (op can't create one). */
async function opVaults(f: Fakes, names: string[], items: Record<string, unknown> = {}) {
  await f.reset();
  await Deno.writeTextFile(`${f.state}/op.json`, JSON.stringify({ items, vaults: names }));
}

fakeTest(
  "op: with no vault option, new items go to Keystand, else an old default that exists, else not ready",
  async (f) => {
    const env = { OP_SERVICE_ACCOUNT_TOKEN: "ops_fake" };
    const ctx = await ctxFor();
    for (
      const [names, want] of [
        [["Private", "Keystand", "KeyGal"], "Keystand"],
        [["Private", "Keyrack", "KeyGal"], "Keyrack"],
        [["Private", "KeyGal"], "KeyGal"],
      ] as [string[], string][]
    ) {
      await opVaults(f, names);
      const st = await make("op", {}, { env, home: f.home }).status();
      assertEquals([st.ready, st.detail], [true, `signed in; vault ${want}`]);
      const p = await make("op", {}, { env, home: f.home }).store(ctx, new Secret(VALUE));
      assertEquals(p.scope.vault, want);
      assertEquals(Object.values((await f.store("op")).items).map((i: any) => i.vault), [want]);
    }
    await opVaults(f, ["Private"]);
    const st = await make("op", {}, { env, home: f.home }).status();
    assert(!st.ready && st.detail.includes("no vault named Keystand"), st.detail);
    assertEquals(st.fix, "create a vault named Keystand in 1Password, or set stores.op.vault");
    const e = await caught(() => make("op", {}, { env, home: f.home }).store(ctx, new Secret(VALUE)));
    assert(e instanceof StoreError && e.kind === "not_ready", String(e));
    assertEquals((await f.store("op")).items, {});
    assertEquals(
      (await make("op", { vault: "Private" }, { env, home: f.home }).status()).detail,
      "signed in; vault Private",
    );
  },
);

fakeTest("op: find skips a default vault that doesn't exist (no silent miss, so no duplicate mint)", async (f) => {
  const env = { OP_SERVICE_ACCOUNT_TOKEN: "ops_fake" };
  const ctx = await ctxFor();
  // only the pre-rename KeyGal vault exists, holding our item: Keystand and Keyrack error, KeyGal is still searched
  await opVaults(f, ["KeyGal"]);
  const p = await make("op", { vault: "KeyGal" }, { env, home: f.home }).store(ctx, new Secret(VALUE));
  const found = await make("op", {}, { env, home: f.home }).find(new Query("example"));
  assertEquals(found.map((x) => [x.loc, x.scope.vault, x.key_id]), [[p.loc, "KeyGal", ctx.key_id]]);
  // every default missing, or a configured vault missing: an error, never "nothing there"
  await opVaults(f, ["Private"]);
  const e = await caught(() => make("op", {}, { env, home: f.home }).find(new Query("example")));
  assert(e instanceof StoreError && /isn't a vault/.test(e.message), String(e));
  const e2 = await caught(() => make("op", { vault: "Gone" }, { env, home: f.home }).find(new Query("example")));
  assert(e2 instanceof StoreError, String(e2));
});
