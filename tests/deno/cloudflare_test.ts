// Cloudflare API tokens (src/helper/apimint/cloudflare.ts) against a fake Cloudflare API
// behind an injected fetchFn: alias mapping, unknown perms, policy building, mint -> ledger, read-back, verify/check,
// revoke, R2 S3 derivation, the creator token, refusing tokens with no expiry unless asked, and the discover helpers
// (listTokens / verifyToken). No network, no browser, temp HOMEs, an in-memory Keychain. The pure parts are
// checked against the Python build's frozen answers (tests/fixtures/golden/cloudflare_pure.json).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects, assertThrows } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome } from "./_helpers.ts";
import { Config } from "../../src/core/config.ts";
import { Ledger } from "../../src/core/ledger.ts";
import * as FP from "../../src/helper/fingerprint.ts";
import { Flow, MintFailed, Project, result } from "../../src/helper/flow.ts";
import {
  Caps,
  KeyCtx,
  type Pointer,
  pointer,
  Secret,
  Store,
  StoreError,
  StoreStatus,
} from "../../src/helper/stores/base.ts";
import { EnvStore } from "../../src/helper/stores/env_file.ts";
import * as CF from "../../src/helper/apimint/cloudflare.ts";

allowTestRoots();
FP.settings.defaultBackend = "file";

const ACCT = "0123456789abcdef0123456789abcdef";
const ACCT2 = "fedcba9876543210fedcba9876543210";
const ZONE = "aaaabbbbccccddddeeeeffff00001111";
const A = "com.cloudflare.api.account",
  Z = "com.cloudflare.api.account.zone",
  B = "com.cloudflare.edge.r2.bucket",
  U = "com.cloudflare.api.user";
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const uuid = () => crypto.randomUUID().replaceAll("-", "");
async function sha256(s: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
}
// group ids: any stable 32-hex per name (Python uses md5; only the shape matters)
const GID: Record<string, string> = {};
async function gid(name: string) {
  return GID[name] ??= (await sha256(name)).slice(0, 32);
}
const G = async (name: string, scope: string) => ({ id: await gid(name), name, description: "", scopes: [scope] });
const GROUPS = [
  await G("Workers R2 Storage Read", A),
  await G("Workers R2 Storage Write", A),
  await G("Workers R2 Storage Bucket Item Read", B),
  await G("Workers R2 Storage Bucket Item Write", B),
  await G("DNS Read", Z),
  await G("DNS Write", Z),
  await G("Zone Read", Z),
  await G("Workers Scripts Write", A),
  await G("Email Routing Rules Write", Z),
  await G("API Tokens Write", U),
  await G("Logs Read", A),
  await G("Logs Read", Z),
];

/** Just enough of api.cloudflare.com/client/v4 for Keyrack, as a fetch function. Tokens are random strings. */
class FakeCloudflare {
  creator = "cfc_" + uuid() + "Zz9";
  tokens = new Map<string, any>(); // value -> record
  calls: Array<[string, string, string]> = [];
  inits: RequestInit[] = [];
  accounts: Array<{ id: string; name: string }>;
  drop = new Set<string>();
  failWithTokenInMessage = false;
  throwNetwork = false;
  groups: any[] = GROUPS;
  /** a deleted token still verifies (Cloudflare's lag, or a delete that did nothing) */
  deletedStillVerifies = false;
  /** the creator's own user id: GET /user/tokens/<creator id> shows its user policy (null: 404) */
  creatorUser: string | null = null;

  constructor(accounts: Array<[string, string]> = [[ACCT, "Main"]]) {
    this.accounts = accounts.map(([id, name]) => ({ id, name }));
  }

  created() {
    return [...this.tokens.values()];
  }

  fetch: typeof fetch = (input, init = {}) => {
    try {
      return Promise.resolve(this.handle(input, init));
    } catch (x) {
      return Promise.reject(x);
    }
  };

  handle(input: string | URL | Request, init: RequestInit): Response {
    const url = String(input);
    assert(url.startsWith("https://api.cloudflare.com/client/v4/"), url);
    this.inits.push(init);
    if (this.throwNetwork) throw new TypeError(`connection reset while sending Bearer ${this.creator}`);
    const headers = init.headers as Record<string, string>;
    const m0 = (headers.Authorization ?? "").match(/^Bearer (.+)$/);
    const tok = m0 ? m0[1] : null;
    const u = new URL(url);
    const path = u.pathname.slice("/client/v4".length);
    const method = init.method ?? "GET";
    this.calls.push([method, path, tok === this.creator ? "creator" : tok && this.tokens.has(tok) ? "token" : "?"]);
    const data = init.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : null;
    const ok = (res: unknown, status = 200) =>
      new Response(JSON.stringify({ success: true, errors: [], result: res }), { status });
    const err = (status: number, message: string) =>
      new Response(JSON.stringify({ success: false, errors: [{ code: 1000, message }] }), { status });
    if (path === "/user/tokens/verify") {
      if (tok === this.creator) return ok({ id: "c".repeat(32), status: "active" });
      const rec = tok ? this.tokens.get(tok) : null;
      if (!rec || (rec.status !== "active" && !(rec.status === "deleted" && this.deletedStillVerifies))) {
        return err(401, "Invalid API Token");
      }
      return ok({ id: rec.id, status: "active", expires_on: rec.expires_on ?? null });
    }
    if (tok !== this.creator) return err(403, "Unauthorized to access requested resource");
    if (this.failWithTokenInMessage) return err(400, `bad request for token ${tok}`);
    if (path === "/user/tokens/permission_groups") return ok(this.groups);
    if (path === "/accounts") return ok(this.accounts);
    if (path === "/zones") {
      return ok(u.searchParams.get("name") === "example.com" ? [{ id: ZONE, name: "example.com" }] : []);
    }
    if (path === "/user/tokens" && method === "POST") {
      const tid = uuid(), value = "cft" + uuid() + uuid().slice(0, 9);
      const pols = data.policies.map((p: any) => ({
        ...p,
        id: uuid(),
        permission_groups: p.permission_groups.filter((g: any) => !this.drop.has(g.name)),
      }));
      const rec = {
        id: tid,
        name: data.name,
        status: "active",
        policies: pols,
        expires_on: data.expires_on ?? null,
        condition: data.condition ?? null,
        issued_on: "2026-12-05T00:00:00Z",
        last_used_on: null,
        body: data,
      };
      this.tokens.set(value, rec);
      const { body: _b, ...pub } = rec;
      return ok({ ...pub, value });
    }
    if (path === "/user/tokens" && method === "GET") {
      const page = Number(u.searchParams.get("page") ?? 1), per = Number(u.searchParams.get("per_page") ?? 20);
      const all = this.created().map(({ body: _b, ...pub }) => pub);
      return ok(all.slice((page - 1) * per, page * per));
    }
    const m = path.match(/^\/user\/tokens\/([0-9a-f]{32})$/);
    if (m && m[1] === "c".repeat(32) && this.creatorUser && method === "GET") {
      return ok({
        id: m[1],
        status: "active",
        policies: [{
          effect: "allow",
          resources: { [`${U}.${this.creatorUser}`]: "*" },
          permission_groups: [{ id: "f".repeat(32), name: "API Tokens Write" }],
        }],
      });
    }
    if (m) {
      const rec = this.created().find((r) => r.id === m[1]);
      if (!rec) return err(404, "not found");
      if (method === "DELETE") {
        rec.status = "deleted";
        return ok({ id: rec.id });
      }
      const { body: _b, ...pub } = rec;
      return ok(pub);
    }
    return err(404, "no route");
  }
}

/** The Keychain, in memory (per test home). */
const VAULTS = new Map<string, Map<string, Uint8Array>>();
class MemKeychain extends Store {
  static override storeName = "keychain";
  static override title = "macOS Keychain";
  static override caps = new Caps({ read: true, find: false, delete: true, recovery: true });
  get vault() {
    const h = this.home ?? "-";
    if (!VAULTS.has(h)) VAULTS.set(h, new Map());
    return VAULTS.get(h)!;
  }
  override status() {
    return Promise.resolve(new StoreStatus(true, true, "memory"));
  }
  override store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const acct = `${ctx.site}:${ctx.key_id}`;
    this.vault.set(acct, new Uint8Array(secret.reveal()));
    return Promise.resolve(pointer("keychain", acct, { service: "keyrack" }));
  }
  override read(ptr: Pointer): Promise<Secret> {
    const v = this.vault.get(ptr.loc);
    if (!v) return Promise.reject(new StoreError("keychain: item not found", { kind: "not_found" }));
    return Promise.resolve(new Secret(v));
  }
  override delete(ptr: Pointer): Promise<string> {
    return Promise.resolve(this.vault.delete(ptr.loc) ? "deleted" : "absent");
  }
}

const CLOCK = () => new Date(Date.UTC(2026, 11, 5));

class Env {
  constructor(
    readonly home: string,
    readonly proj: string,
    readonly envPath: string,
    readonly api: FakeCloudflare,
    readonly ledgerPath: string,
  ) {}

  static async make(api = new FakeCloudflare()): Promise<Env> {
    const home = await tempHome();
    const proj = `${home}/proj`;
    await Deno.mkdir(`${proj}/.git`, { recursive: true });
    return new Env(home, proj, `${proj}/.env`, api, `${home}/ledger.json`);
  }
  flow(): Flow {
    return new Flow(this.home, {
      cfg: new Config(this.home, { version: 1, install_salt: "s".repeat(32), recovery: "keychain" }, this.home),
      ledger: new Ledger(this.ledgerPath),
      env: {},
      registry: { env: EnvStore, keychain: MemKeychain } as any,
    });
  }
  cf(fl: Flow = this.flow()) {
    return new CF.Cloudflare(fl, { fetchFn: this.api.fetch, clock: CLOCK });
  }
  async setupCreator() {
    const r = await this.cf().importCreator(new Secret(this.api.creator));
    assertEquals(r.status, "ok", JSON.stringify(r));
    return r;
  }
  async ledger(): Promise<any[]> {
    try {
      return JSON.parse(await Deno.readTextFile(this.ledgerPath));
    } catch {
      return [];
    }
  }
  async envvars(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    let text = "";
    try {
      text = await Deno.readTextFile(this.envPath);
    } catch { /* none yet */ }
    for (const l of text.split("\n")) {
      if (l.includes("=") && !l.startsWith("#")) {
        const i = l.indexOf("=");
        out[l.slice(0, i)] = l.slice(i + 1).trim().replace(/^['"]+|['"]+$/g, "");
      }
    }
    return out;
  }
  get(perms: string[], scope: string[], o: CF.GetOpts = {}) {
    return this.cf().get(perms, scope, { envFile: this.envPath, ...o });
  }
  vault() {
    return VAULTS.get(this.home) ?? new Map();
  }
}

const names = (raw: string[], bucket = false) =>
  CF.resolvePerms(raw, GROUPS, bucket).map(([p, gs]) => [p, [...new Set(gs.map((g) => g.name))].sort()]);

// ---------- vocabulary ----------
Deno.test("cloudflare: aliases, the :write synonym and exact names", () => {
  assertEquals(names(["r2:read"]), [["r2:read", ["Workers R2 Storage Read"]]]);
  assertEquals(names(["r2:write"]), names(["r2:edit"]));
  assertEquals(names(["Workers R2 Storage Write"]), [["r2:edit", ["Workers R2 Storage Write"]]]);
  assertEquals(names(["dns:edit", "zone:read"]), [["dns:edit", ["DNS Write"]], ["zone:read", ["Zone Read"]]]);
  assertEquals(names(["Email Routing Rules Write"]), [["cf:email-routing-rules-write", ["Email Routing Rules Write"]]]);
  assertEquals(names(["cf:email-routing-rules-write"]), names(["email routing rules write"]));
  assertEquals(CF.resolvePerms(["Logs Read"], GROUPS)[0][1].length, 2); // the same name at two levels: both
});

Deno.test("cloudflare: bucket scope maps r2 to the object groups", () => {
  assertEquals(names(["r2:edit"], true), [["r2-objects:edit", ["Workers R2 Storage Bucket Item Write"]]]);
});

Deno.test("cloudflare: unknown names suggest, user-level refused, missing alias group named", () => {
  assertThrows(() => CF.resolvePerms(["Workers R2 Storage Wrte"], GROUPS), "did you mean");
  assertThrows(() => CF.resolvePerms(["Workers R2 Storage Wrte"], GROUPS), "Workers R2 Storage Write");
  assertThrows(() => CF.resolvePerms(["r2:delete"], GROUPS), "unknown Cloudflare permission");
  assertThrows(() => CF.resolvePerms(["API Tokens Write"], GROUPS), "user-level");
  assertThrows(() => CF.resolvePerms(["d1:edit"], GROUPS), "D1 Write");
});

Deno.test("cloudflare: policies per resource kind", async () => {
  const res = CF.resolvePerms(["r2:read", "dns:edit"], GROUPS);
  let pols = CF.buildPolicies(res, ACCT);
  assertEquals(pols[0].resources, { [`com.cloudflare.api.account.${ACCT}`]: "*" });
  assertEquals(pols[0].permission_groups, [{
    id: await gid("Workers R2 Storage Read"),
    name: "Workers R2 Storage Read",
  }]);
  assertEquals(pols[1].resources, {
    [`com.cloudflare.api.account.${ACCT}`]: { "com.cloudflare.api.account.zone.*": "*" },
  });
  pols = CF.buildPolicies(res, ACCT, ZONE);
  assertEquals(pols[1].resources, { [`com.cloudflare.api.account.zone.${ZONE}`]: "*" });
  const b = CF.resolvePerms(["r2:edit"], GROUPS, true);
  assertEquals(CF.buildPolicies(b, ACCT, null, "media")[0].resources, {
    [`com.cloudflare.edge.r2.bucket.${ACCT}_default_media`]: "*",
  });
  assertEquals(CF.buildPolicies(b, ACCT, null, "media", "eu")[0].resources, {
    [`com.cloudflare.edge.r2.bucket.${ACCT}_eu_media`]: "*",
  });
  assertEquals(CF.buildPolicies(b, ACCT)[0].resources, {
    [`com.cloudflare.api.account.${ACCT}`]: { "com.cloudflare.edge.r2.bucket.*": "*" },
  });
  // zone= / bucket= with no permission of that kind limits nothing; it no longer stops the request
  assertEquals(CF.buildPolicies(CF.resolvePerms(["r2:read"], GROUPS), ACCT, null, "media").length, 1);
  assertEquals(CF.buildPolicies(CF.resolvePerms(["r2:read"], GROUPS), ACCT, ZONE).length, 1);
});

Deno.test("cloudflare: scope and ttl parsing", () => {
  const sc = CF.parseScope(["bucket=media,ttl=30d", "ip=192.0.2.1", "ip=198.51.100.0/24"]);
  assertEquals([sc.bucket, sc.ttl, sc.ip], ["media", "30d", ["192.0.2.1/32", "198.51.100.0/24"]]);
  for (const bad of [["colour=red"], ["bucket"], ["ip=nope"]]) assertThrows(() => CF.parseScope(bad));
  assertEquals(CF.parseTtl(null), 90 * 86_400_000);
  assertEquals(CF.parseTtl("12h"), 12 * 3_600_000);
  assertEquals(CF.parseTtl("none"), null);
  for (const bad of ["0d", "forever", "90", "-1d"]) assertThrows(() => CF.parseTtl(bad));
});

Deno.test("cloudflare: S3 secret is the SHA-256 hex of the token (known vector)", async () => {
  assertEquals(
    (await CF.s3Secret(new Secret("hello"))).revealStr(),
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  );
});

Deno.test("cloudflare: routing", () => {
  assert(CF.routesToApi("cloudflare"));
  assert(CF.routesToApi("cloudflare", null, "media"));
  assert(!CF.routesToApi("cloudflare", null, CF.CREATOR_LABEL));
  assert(!CF.routesToApi("openai"));
  assert(CF.routesToApi("cf-alt", { apiMint: "cloudflare" }));
});

// ---------- the pure parts against frozen answers ----------
// tests/fixtures/golden/cloudflare_pure.json: what the Python build (kgstores/cloudflare.py, last at commit 2ce80ba)
// answered for exactly these inputs, frozen when the Python build was removed.
const GOLDEN = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/golden/cloudflare_pure.json`));

Deno.test("cloudflare: resolve/policies/granted/suggest/ip/ttl/canonical equal the frozen answers", () => {
  const resolve: Array<[string[], boolean]> = [
    [["r2:read"], false],
    [["r2:write", "dns:edit", "zone:read"], false],
    [["R2:Write"], true],
    [["r2:read"], true],
    [["Workers R2 Storage Write"], false],
    [["email routing rules write", "cf:email-routing-rules-write"], false],
    [["Logs Read"], false],
    [["Workers R2 Storage Wrte"], false],
    [["r2:reed"], false],
    [["dns:wirte"], false],
    [["zzzz"], false],
    [["API Tokens Write"], false],
    [["d1:edit"], false],
    [["r2-objects:edit", "workers:edit"], false],
  ];
  const policies: Array<[string[], boolean, string, string | null, string | null, string]> = [
    [["r2:read", "dns:edit"], false, ACCT, null, null, "default"],
    [["r2:read", "dns:edit", "Logs Read"], false, ACCT, ZONE, null, "default"],
    [["r2:edit"], true, ACCT, null, "media", "eu"],
    [["r2:edit", "r2:read"], true, ACCT, null, null, "default"],
    [["r2:read"], false, ACCT, null, "media", "default"],
    [["r2:read"], false, ACCT, ZONE, null, "default"],
  ];
  const granted = [
    [{ effect: "allow", resources: { a: "*" }, permission_groups: [{ name: "DNS Write" }, { name: "Zone Read" }] }],
    [
      { effect: "deny", resources: { a: { b: "*" } }, permission_groups: [{ name: "Workers Scripts Write" }] },
      { effect: "allow", resources: { [`x.${ACCT}`]: { y: "*" } }, permission_groups: [{ name: "Some Odd Group" }, 7] },
      "junk",
    ],
    null,
  ];
  const suggest = ["r2:reed", "Workers R2 Storage Wrte", "dns:wirte", "logs reed", "zzzz", "DNS", "workers scripts"];
  const ip = [
    "192.0.2.1",
    "198.51.100.7/24",
    "10.0.0.0/255.0.0.0",
    "10.1.2.3/0.0.255.255",
    "2001:DB8:0:0:1:0:0:1/64",
    "::1",
    "::",
    "::ffff:1.2.3.4",
    "fe80::1%eth0",
    "1:2:3:4:5:6:7:8",
    "1::",
    "1:0:0:2:0:0:0:3",
    "01.2.3.4",
    "1.2.3.4/33",
    "1.2.3.4/",
    "1:2:3:4:5:6:7:8:9",
    "1::2::3",
    "nope",
    "0.0.0.0/0",
  ];
  const ttl = [null, "90d", "12h", "1H", "none", "NONE", "9999d", "0d", "10000d", "forever", "90", "-1d"];
  const canonical = [
    "DNS Write",
    "Workers R2 Storage Write",
    "Email Routing Rules Write",
    "  Odd -- Name!! ",
    "x".repeat(80),
  ];
  const ts = {
    resolve: resolve.map(([raw, b]) => {
      try {
        return ["ok", CF.resolvePerms(raw, GROUPS, b).map(([p, gs]) => [p, gs.map((g) => g.id)])];
      } catch (x) {
        return ["err", (x as Error).message];
      }
    }),
    policies: policies.map(([raw, b, acct, zone, bk, jur]) => {
      try {
        return ["ok", CF.buildPolicies(CF.resolvePerms(raw, GROUPS, b), acct, zone, bk, jur)];
      } catch (x) {
        return ["err", (x as Error).message];
      }
    }),
    granted: granted.map((p) => CF.granted(p)),
    suggest: suggest.map((w) => CF.suggest(w, GROUPS)),
    ip: ip.map((v) => {
      try {
        return ["ok", CF.parseScope(["ip=" + v]).ip];
      } catch (x) {
        return ["err", (x as Error).message];
      }
    }),
    ttl: ttl.map((v) => {
      try {
        return ["ok", CF.parseTtl(v)];
      } catch (x) {
        return ["err", (x as Error).message];
      }
    }),
    canonical: canonical.map(CF.canonical),
  };
  for (const k of Object.keys(ts) as Array<keyof typeof ts>) assertEquals(ts[k], GOLDEN[k], k);
});

// ---------- the client ----------
Deno.test("cloudflare: https only, no redirects, a timeout, redacted errors", async () => {
  let called = 0;
  const spy: typeof fetch = () => {
    called++;
    return Promise.resolve(new Response("{}"));
  };
  await assertRejects(() => CF.apiRequest(spy, "GET", "http://api.cloudflare.com/client/v4/x", {}, null, 5));
  await assertRejects(() => CF.apiRequest(spy, "GET", "https://evil.example/client/v4/x", {}, null, 5));
  await assertRejects(() => CF.apiRequest(spy, "GET", "https://api.cloudflare.com/client/v4.evil/x", {}, null, 5));
  assertEquals(called, 0);
  const api = new FakeCloudflare();
  api.failWithTokenInMessage = true;
  const c = new CF.Client(new Secret(api.creator), api.fetch);
  let err: any = null;
  try {
    await c.call("GET", "/user/tokens/permission_groups");
  } catch (x) {
    err = x;
  }
  assert(err instanceof CF.CFError);
  assert(!err.message.includes(api.creator));
  assert(err.message.includes("<redacted>"), err.message);
  assertEquals(api.inits[0].redirect, "manual");
  assert(api.inits[0].signal instanceof AbortSignal);
  assertThrows(() => new CF.Client(api.creator as any)); // a plain string is refused
  await assertRejects(() => c.call("GET", "https://elsewhere/x"), "bad API path");
  await assertRejects(() => c.call("GET", "/user/../x"), "bad API path");
  // network errors: kind unreachable, the token scrubbed even when the error text carries it
  api.throwNetwork = true;
  try {
    await c.call("GET", "/accounts");
    assert(false);
  } catch (x) {
    assertEquals((x as CF.CFError).kind, "unreachable");
    assert(!(x as Error).message.includes(api.creator), (x as Error).message);
  }
  // a redirect is never followed: the 3xx is an error
  const redir: typeof fetch = () =>
    Promise.resolve(new Response(null, { status: 302, headers: { location: "https://evil.example/" } }));
  await assertRejects(() => new CF.Client(new Secret("t".repeat(40)), redir).call("GET", "/accounts"), "HTTP 302");
});

// ---------- the creator ----------
Deno.test("cloudflare: no creator is needs_human and mints nothing", async () => {
  const t = await Env.make();
  const r = await t.get(["r2:read"], []);
  assertEquals([r.status, r.human.then], ["needs_human", CF.creatorCommand()]);
  assertEquals(t.api.created(), []);
});

Deno.test("cloudflare: import_creator verifies, records and caches (no value in the ledger or cache)", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const e = (await t.ledger())[0];
  assertEquals([e.site, e.label, e.perms, e.status], ["cloudflare", CF.CREATOR_LABEL, ["api_tokens:edit"], "active"]);
  assertEquals(e.cloudflare.tokenId, "c".repeat(32));
  assert(!JSON.stringify(await t.ledger()).includes(t.api.creator));
  assert([...t.vault().values()].some((v) => new TextDecoder().decode(v) === t.api.creator));
  const cache = JSON.parse(await Deno.readTextFile(`${t.home}/cloudflare.json`));
  assertEquals(cache.groups.length, GROUPS.length);
  assertEquals(cache.accounts, [{ id: ACCT, name: "Main" }]);
  assert(!JSON.stringify(cache).includes(t.api.creator));
  assertEquals((await Deno.stat(`${t.home}/cloudflare.json`)).mode! & 0o777, 0o600);
});

Deno.test("cloudflare: a bad creator is refused and nothing is recorded", async () => {
  const t = await Env.make();
  await assertRejects(() => t.cf().importCreator(new Secret("cfx_" + uuid())), "didn't accept");
  assertEquals(await t.ledger(), []);
});

Deno.test("cloudflare: an ordinary get never hands out the creator", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const cid = (await t.ledger())[0].id;
  let r = await t.get(["r2:read"], []);
  assertEquals(r.action, "minted");
  assert(r.key_id !== cid);
  assert((await t.envvars()).CLOUDFLARE_API_TOKEN !== t.api.creator);
  r = await t.get(["API Tokens Write"], []);
  assertEquals(r.status, "error");
  r = await t.get([], [], { preset: "wrangler" }); // the preset never includes API Tokens Write
  assert(!JSON.stringify(t.api.created().map((x) => x.body)).includes("API Tokens Write"));
  r = await t.get(["r2:read"], [], { label: CF.CREATOR_LABEL });
  assertEquals(r.status, "error");
});

// ---------- minting ----------
Deno.test("cloudflare: mint records what Cloudflare granted, then reuses", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:write"], ["bucket=media"], { label: "media-up" });
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals(r.action, "minted");
  const tok = t.api.created()[0];
  assertEquals(tok.name, "media-up");
  assertEquals(tok.body.expires_on, "2027-03-05T00:00:00Z"); // 90 days by default
  assertEquals(tok.body.policies[0].resources, { [`com.cloudflare.edge.r2.bucket.${ACCT}_default_media`]: "*" });
  const e = (await t.ledger()).find((x) => x.id === r.key_id);
  assertEquals(
    [e.perms, e.scope, e.permsSource, e.label],
    [["r2-objects:edit"], { account: ACCT.slice(0, 8), bucket: "media" }, "cloudflare-api", "media-up"],
  );
  assertEquals([e.cloudflare.tokenId, e.validUntil], [tok.id, "2027-03-05"]);
  assertEquals(e.cloudflare.policies[0].groups, ["Workers R2 Storage Bucket Item Write"]);
  assertEquals(e.siteRecord, { siteKeyId: tok.id, matchedBy: "api", confidence: "certain", rowBy: "api" });
  assert(t.api.calls.some(([m, p, w]) => m === "GET" && p === `/user/tokens/${tok.id}` && w === "creator"));
  const value = [...t.api.tokens.keys()][0];
  assertEquals((await t.envvars()).CLOUDFLARE_API_TOKEN, value);
  assert(!JSON.stringify(await t.ledger()).includes(value));
  assert(!JSON.stringify(r).includes(value));
  // the same request reuses (after a verify with the token itself), no second POST
  const n = t.api.created().length;
  const r2 = await t.get(["r2:edit"], ["bucket=media"]);
  assertEquals([r2.action, r2.key_id], ["reused", r.key_id]);
  assertEquals(t.api.created().length, n);
  assert(t.api.calls.some(([m, p, w]) => m === "GET" && p === "/user/tokens/verify" && w === "token"));
  // another bucket: another token
  assertEquals((await t.get(["r2:edit"], ["bucket=logs"])).action, "minted");
});

Deno.test("cloudflare: zone, account, ip and ttl", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["dns:edit"], ["zone=example.com", "account=Main", "ip=192.0.2.1", "ttl=7d"]);
  assertEquals(r.status, "ok", JSON.stringify(r));
  const body = t.api.created()[0].body;
  assertEquals(body.policies[0].resources, { [`com.cloudflare.api.account.zone.${ZONE}`]: "*" });
  assertEquals(body.condition, { "request.ip": { in: ["192.0.2.1/32"] } });
  assertEquals(body.expires_on, "2026-12-12T00:00:00Z");
  assertEquals(r.scope, { account: ACCT.slice(0, 8), zone: "example.com" });
});

Deno.test("cloudflare: no expiry only when said explicitly", async () => {
  const t = await Env.make();
  await t.setupCreator();
  await t.get(["r2:read"], []);
  assert("expires_on" in t.api.created()[0].body);
  await t.get(["dns:read"], ["ttl=none"]);
  assert(!("expires_on" in t.api.created()[1].body));
  const r = await t.get(["zone:read"], ["ttl=0d"]);
  assertEquals(r.status, "error");
  assertEquals(t.api.created().length, 2);
});

Deno.test("cloudflare: read-back records less when Cloudflare grants less", async () => {
  const t = await Env.make();
  t.api.drop = new Set(["DNS Write"]);
  await t.setupCreator();
  const r = await t.get(["r2:read", "dns:edit"], []);
  assertEquals(r.perms, ["r2:read"]);
  assert(r.notes.some((n: string) => n.includes("granted less") && n.includes("dns:edit")), JSON.stringify(r.notes));
});

Deno.test("cloudflare: several accounts: refuse to guess", async () => {
  const t = await Env.make();
  t.api.accounts.push({ id: ACCT2, name: "Work" });
  await t.setupCreator();
  let r = await t.get(["r2:read"], []);
  assertEquals(r.status, "error");
  assert(r.error.includes("several Cloudflare accounts"), r.error);
  r = await t.get(["r2:read"], ["account=work"]);
  assertEquals([r.status, r.scope.account], ["ok", ACCT2.slice(0, 8)]);
});

Deno.test("cloudflare: an unknown perm mints nothing", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:reed"], []);
  assertEquals(r.status, "error");
  assert(r.error.includes("did you mean"), r.error);
  assertEquals(t.api.created(), []);
});

Deno.test("cloudflare: a create failure leaves no pending row and no creator in the error", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const cf = t.cf();
  await cf.groups(); // cache warm
  t.api.failWithTokenInMessage = true;
  let err: any = null;
  try {
    await cf.get(["r2:read"], ["account=" + ACCT], { envFile: t.envPath });
  } catch (x) {
    err = x;
  }
  assert(err instanceof MintFailed, String(err));
  assert(!JSON.stringify(err.body).includes(t.api.creator));
  assertEquals((await t.ledger()).filter((e) => e.status === "pending"), []);
  // runGet turns it into an error result
  const r = await CF.runGet(t.flow(), {
    perms: ["r2:read"],
    scope: { account: ACCT },
    env: t.envPath,
    var: "R2_TOKEN",
    fmt: null,
    fetchFn: t.api.fetch,
    clock: CLOCK,
    cwd: t.proj,
  });
  assertEquals(r.status, "error");
  assert(!JSON.stringify(r).includes(t.api.creator));
});

// ---------- lifecycle ----------
Deno.test("cloudflare: check, refresh, revoke", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:read"], []);
  let e = (await t.ledger()).find((x) => x.id === r.key_id);
  assertEquals(await t.cf().checkEntry(e), [true, null]);
  assertEquals(await t.cf().lastUsed(e), 0); // Cloudflare answered: never used
  t.api.created()[0].last_used_on = "2026-12-06T10:00:00Z";
  assertEquals(await t.cf().lastUsed(e), Date.UTC(2026, 11, 6, 10));
  assertEquals(await t.cf().lastUsed({ ...e, apiMinted: null }), null);
  const e2 = await t.cf().refresh(e);
  assertEquals(e2.perms, ["r2:read"]);
  const fl = t.flow();
  const res = await t.cf(fl).revoke(e, await Project.at(fl.cfg, { start: t.proj }));
  assertEquals([res.status, res.action], ["ok", "revoked"], JSON.stringify(res));
  const tok = t.api.created()[0];
  assertEquals(tok.status, "deleted");
  assert(t.api.calls.some(([m, p, w]) => m === "DELETE" && p === `/user/tokens/${tok.id}` && w === "creator"));
  e = (await t.ledger()).find((x) => x.id === r.key_id);
  assertEquals([e.status, e.pointers], ["revoked", []]);
  assertEquals((await t.cf().checkEntry(e))[0], false);
  await assertRejects(() => t.cf().refresh({ ...e, cloudflare: null }), "no token id");
  // the creator itself isn't revoked this way
  const c = (await t.ledger()).find((x) => x.label === CF.CREATOR_LABEL);
  assertEquals((await t.cf().revoke(c)).status, "error");
});

// ---------- R2 S3 ----------
Deno.test("cloudflare: --format s3 delivers two linked values", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:edit"], ["bucket=media"], { format: "s3", start: t.proj });
  assertEquals(r.status, "ok", JSON.stringify(r));
  const [tokValue, rec] = [...t.api.tokens.entries()][0];
  const v = await t.envvars();
  assertEquals(v.R2_ACCESS_KEY_ID, rec.id);
  assertEquals(v.R2_SECRET_ACCESS_KEY, await sha256(tokValue));
  assert(!("CLOUDFLARE_API_TOKEN" in v));
  assert(!("CLOUDFLARE_R2_TOKEN" in v)); // the raw token stays in the recovery store
  const derived = (await t.ledger()).filter((e) => e.derivedFrom === r.key_id);
  assertEquals(derived.map((e) => e.derived).sort(), ["s3-access-key-id", "s3-secret-access-key"]);
  assert(derived.every((e) => !("perms" in e)));
  assertEquals(r.var, "R2_ACCESS_KEY_ID,R2_SECRET_ACCESS_KEY");
  // a plain token request reuses the token, never a derived value
  const r2 = await t.get(["r2:edit"], ["bucket=media"]);
  assertEquals([r2.action, r2.key_id], ["reused", r.key_id]);
  assertEquals((await t.envvars()).CLOUDFLARE_API_TOKEN, tokValue);
  // custom names, and again reuse
  const r3 = await t.get(["r2:edit"], ["bucket=media", "s3=true"], { varName: "AWS_KEY_ID,AWS_SECRET" });
  assertEquals(r3.status, "ok", JSON.stringify(r3));
  assertEquals((await t.envvars()).AWS_SECRET, v.R2_SECRET_ACCESS_KEY);
  assertEquals(t.api.created().length, 1);
  // bad --var with s3
  assertEquals((await t.get(["r2:edit"], ["bucket=media"], { format: "s3", varName: "ONE" })).status, "error");
  // derived entries can't be revoked on their own
  assertEquals((await t.cf().revoke(derived[0])).status, "error");
  // revoking the token removes the derived copies too
  const e = (await t.ledger()).find((x) => x.id === r.key_id);
  const fl = t.flow();
  assertEquals((await t.cf(fl).revoke(e, await Project.at(fl.cfg, { start: t.proj }))).status, "ok");
  assert((await t.ledger()).filter((x) => x.derivedFrom === r.key_id).every((x) => x.status === "revoked"));
  assert(!("R2_SECRET_ACCESS_KEY" in (await t.envvars())));
});

// ---------- known ----------
Deno.test("cloudflare: known lists aliases and live groups", async () => {
  const t = await Env.make();
  let k = await t.cf().known();
  assertEquals(k.source, "none");
  assertEquals(k.aliases[0].available, null);
  await t.setupCreator();
  k = await t.cf().known();
  assertEquals(k.source, "cloudflare");
  const al = Object.fromEntries(k.aliases.map((a: any) => [a.perm, a]));
  assertEquals(al["r2:read"].available, true);
  assertEquals(al["d1:edit"].available, false);
  assertEquals(al["r2:edit"].note, "with bucket=, maps to r2-objects:edit");
  const gs = Object.fromEntries(k.groups.map((g: any) => [g.name, g]));
  assertEquals(gs["Email Routing Rules Write"].perm, "cf:email-routing-rules-write");
  assert(!("API Tokens Write" in gs)); // user-level: not offered
  const text = CF.knownText(k);
  assert(text.startsWith("Cloudflare permissions (live from Cloudflare)"));
  assert(text.includes("  r2:edit                Workers R2 Storage Write  (with bucket=, maps to r2-objects:edit)"));
});

// ---------- setup ----------
Deno.test("cloudflare: setup via the browser labels the creator; again: ready", async () => {
  const t = await Env.make();
  const fl = t.flow();
  const browser = () => fl.importKey("cloudflare", new Secret(t.api.creator), { varName: "CLOUDFLARE_TOKEN_CREATOR" });
  const fail = (what: string) => () => {
    throw new Error(what);
  };
  let r = await CF.creatorStep(t.cf(fl), { browser, readToken: fail("pasted") as any, say: () => {} });
  assertEquals(r.status, "ok", JSON.stringify(r));
  const e = (await t.ledger())[0];
  assertEquals([e.label, e.perms, e.permsSource], [CF.CREATOR_LABEL, ["api_tokens:edit"], "recipe"]);
  r = await CF.creatorStep(t.cf(fl), {
    browser: fail("browser") as any,
    readToken: fail("pasted") as any,
    say: () => {},
  });
  assertEquals(r.action, "ready");
});

Deno.test("cloudflare: setup falls back to paste when the browser fails", async () => {
  const t = await Env.make();
  const said: string[] = [];
  const r = await CF.creatorStep(t.cf(), {
    browser: () => Promise.resolve(result("error", { error: "no recipe" })),
    readToken: () => Promise.resolve(new Secret(t.api.creator)),
    say: (m) => said.push(m),
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals((await t.ledger())[0].label, CF.CREATOR_LABEL);
  assert(said.some((m) => m.includes("no recipe")));
  assert(said.some((m) => m.includes("Create Additional Tokens")));
  assert(!said.join("").includes(t.api.creator));
});

// ---------- discover helpers ----------
Deno.test("cloudflare: listTokens gives value-free rows with perms/scope from policies; verifyToken", async () => {
  const t = await Env.make();
  await t.setupCreator();
  await t.get(["r2:edit"], ["bucket=media"], { label: "media-up" });
  await t.get(["dns:edit"], ["zone=example.com", "ttl=none"], { label: "dns" });
  const rows = await t.cf().listTokens();
  assertEquals(rows.length, 2);
  const [a, b] = rows;
  const values = [...t.api.tokens.keys()];
  for (const v of values) assert(!JSON.stringify(rows).includes(v));
  assertEquals(
    [a.siteKeyId, a.siteLabel, a.status, a.createdOnSite, a.lastUsed, a.expiresOn, a.perms, a.scope, a.permsSource],
    [
      t.api.created()[0].id,
      "media-up",
      "active",
      "2026-12-05T00:00:00Z",
      null,
      "2027-03-05T00:00:00Z",
      ["r2-objects:edit"],
      { account: ACCT.slice(0, 8), bucket: "media" },
      "site",
    ],
  );
  assertEquals([b.perms, b.scope, b.expiresOn], [["dns:edit"], { zone: "z-" + ZONE.slice(0, 8) }, null]);
  // paging: one per page still lists both
  assertEquals((await CF.listTokens(await t.cf().creator(), 1)).map((x) => x.siteLabel), ["media-up", "dns"]);
  assertEquals(await t.cf().verifyToken(new Secret(values[0])), { id: t.api.created()[0].id, status: "active" });
  assertEquals(await CF.verifyToken(new Secret("cft_nope_" + uuid()), t.api.fetch), { id: null, status: "invalid" });
  t.api.throwNetwork = true;
  await assertRejects(() => t.cf().verifyToken(new Secret(values[0])), "unreachable");
});

Deno.test("cloudflare: scopeFromPolicies keeps only single-valued names", () => {
  assertEquals(
    CF.scopeFromPolicies([
      { effect: "allow", resources: { [`com.cloudflare.edge.r2.bucket.${ACCT}_eu_media`]: "*" } },
    ]),
    { account: ACCT.slice(0, 8), bucket: "media", jurisdiction: "eu" },
  );
  assertEquals(
    CF.scopeFromPolicies([
      { effect: "allow", resources: { [`com.cloudflare.api.account.${ACCT}`]: "*" } },
      { effect: "allow", resources: { [`com.cloudflare.api.account.${ACCT2}`]: "*" } },
    ]),
    {},
  );
  assertEquals(CF.scopeFromPolicies([{ effect: "allow", resources: { "com.cloudflare.api.user.abc": "*" } }]), {});
  assertEquals(CF.scopeFromPolicies(null), {});
});

// ---------- one token creator per Cloudflare login ----------
/** Two Cloudflare users, each with its own creator and accounts: a request goes to the user whose token it carries. */
function twoLogins() {
  const main = new FakeCloudflare(), work = new FakeCloudflare([[ACCT2, "Work"]]);
  const fetchFn: typeof fetch = (input, init = {}) => {
    const m = ((init.headers as Record<string, string>)?.Authorization ?? "").match(/^Bearer (.+)$/);
    const tok = m ? m[1] : "";
    return (tok === work.creator || work.tokens.has(tok) ? work : main).fetch(input, init);
  };
  return { main, work, fetchFn };
}

async function multiEnv() {
  const t = await Env.make();
  const two = twoLogins();
  const cf = (o: { account?: string | null; profile?: string | null } = {}) =>
    new CF.Cloudflare(t.flow(), { fetchFn: two.fetchFn, clock: CLOCK, ...o });
  const get = (perms: string[], scope: string[], o: { account?: string | null } = {}) =>
    cf(o).get(perms, scope, { envFile: t.envPath, start: t.proj });
  return { t, two, cf, get };
}

Deno.test("cloudflare: two creators (one per login) side by side, chosen by --account, used by check/revoke", async () => {
  const { t, two, cf, get } = await multiEnv();
  assertEquals((await cf().importCreator(new Secret(two.main.creator))).status, "ok");
  {
    const rr = await cf().importCreator(new Secret(two.work.creator));
    assertEquals(rr.status, "ok", rr.error);
  }
  const live = (await t.ledger()).filter((e) => e.status === "active" && CF.isCreatorLabel(e.label));
  assertEquals(live.map((e) => e.account).sort(), [ACCT, ACCT2].sort()); // the second login replaced nothing
  let r = await get(["r2:read"], []);
  assertEquals(r.status, "needs_human", JSON.stringify(r));
  assert(r.human.action.includes("several Cloudflare token creators"));
  assertEquals([...two.main.created(), ...two.work.created()], []);
  r = await get(["r2:read"], [], { account: "work" });
  assertEquals([r.status, r.action], ["ok", "minted"], JSON.stringify(r));
  assertEquals([two.work.created().length, two.main.created().length], [1, 0]);
  const workCreator = live.find((e) => e.account === ACCT2);
  const minted = (await t.ledger()).find((e) => e.id === r.key_id);
  assertEquals(minted.cloudflare.creatorId, workCreator.id);
  const r2 = await get(["dns:read"], ["account=Main", "zone=example.com"]); // --scope account= names it too
  assertEquals(r2.status, "ok", JSON.stringify(r2));
  assertEquals(two.main.created().length, 1);
  const r3 = await get(["r2:read"], [], { account: "nobody@example.com" });
  assertEquals(r3.status, "needs_human");
  assert(
    r3.human.then.includes("get cloudflare --creator --account nobody@example.com"),
    r3.human.then,
  );
  assertEquals((await cf().checkEntry(minted))[0], true); // no --account: the creator that made it
  const fl = t.flow();
  const res = await new CF.Cloudflare(fl, { fetchFn: two.fetchFn, clock: CLOCK }).revoke(
    minted,
    await Project.at(fl.cfg, { start: t.proj }),
  );
  assertEquals(res.status, "ok", JSON.stringify(res));
  assertEquals(two.work.created()[0].status, "deleted");
});

Deno.test("cloudflare: a new creator replaces only its own login; setup picks by --account, asks when several", async () => {
  const { t, two, cf } = await multiEnv();
  await cf().importCreator(new Secret(two.main.creator));
  await cf().importCreator(new Secret(two.work.creator));
  const no = (() => {
    throw new Error("should not be called");
  }) as any;
  let r = await CF.creatorStep(cf(), { browser: no, readToken: no, say: () => {} });
  assertEquals(r.status, "needs_human", JSON.stringify(r));
  r = await CF.creatorStep(cf(), { browser: no, readToken: no, account: ACCT2, say: () => {} });
  const work = (await t.ledger()).find((e) => e.account === ACCT2);
  assertEquals([r.status, r.action, r.key_id], ["ok", "ready", work.id]);
  const oldMain = (await t.ledger()).find((e) => e.account === ACCT);
  two.main.creator = "cfc_" + uuid() + "Yy8"; // the Main user makes a new creator
  assertEquals((await cf().importCreator(new Secret(two.main.creator))).status, "ok");
  const byId = Object.fromEntries((await t.ledger()).map((e) => [e.id, e]));
  assertEquals(byId[oldMain.id].status, "replaced");
  const liveNow = (await t.ledger()).filter((e) => e.status === "active");
  assertEquals(liveNow.map((e) => e.account).sort(), [ACCT, ACCT2].sort());
});

Deno.test("cloudflare: a creator recorded before accounts were is still the one used", async () => {
  const { t, two, cf, get } = await multiEnv();
  await cf().importCreator(new Secret(two.main.creator));
  const eid = (await t.ledger())[0].id;
  await t.flow().ledger.update(eid, (x) => {
    delete x.cloudflare.accounts;
    delete x.account;
  });
  const r = await get(["r2:read"], []);
  assertEquals(r.status, "ok", JSON.stringify(r));
});

Deno.test("cloudflare: the creator goes only to the recovery store (isCreatorRequest)", () => {
  assert(CF.isCreatorRequest("cloudflare", CF.CREATOR_LABEL));
  assert(CF.isCreatorRequest("cloudflare", "keyrack-token-creator"));
  assert(!CF.isCreatorRequest("cloudflare", "ci-r2"));
  assert(!CF.isCreatorRequest("other", CF.CREATOR_LABEL));
  assert(!CF.isCreatorRequest("cloudflare", null));
});

// ---------- the wrangler preset (the default), CLOUDFLARE_ACCOUNT_ID, account ids from the dashboard ----------
const WRANGLER_GROUPS = [
  ...GROUPS,
  await G("Account Settings Read", A),
  await G("User Details Read", U),
  await G("Memberships Read", U),
  await G("Workers Routes Write", Z),
  await G("Workers KV Storage Write", A),
  await G("D1 Write", A),
  await G("Pages Write", A),
  await G("Queues Write", A),
  await G("Workers Tail Read", A),
  await G("Zone Write", Z),
  await G("Zone Settings Write", Z),
  await G("SSL and Certificates Write", Z),
  // no "Email Routing Addresses Write": skipped and named
];
const USER_ID = "9".repeat(32);

Deno.test("cloudflare: resolvePreset sorts groups by kind and names what the account lacks", () => {
  const p = CF.resolvePreset("wrangler", WRANGLER_GROUPS);
  assertEquals(p.missing, ["Email Routing Addresses Write"]);
  assertEquals(p.user.map(([q]) => q).sort(), ["cf:memberships-read", "cf:user-details-read"]);
  assert(p.resolved.some(([q]) => q === "workers:edit") && p.resolved.some(([q]) => q === "dns:edit"));
  assert(!p.resolved.some(([, gs]) => gs.some((g: any) => g.name === "API Tokens Write")));
  assertThrows(() => CF.resolvePreset("nope", WRANGLER_GROUPS), "unknown preset");
});

Deno.test("cloudflare: no --perm mints the wrangler preset and writes CLOUDFLARE_ACCOUNT_ID next to the token", async () => {
  const t = await Env.make();
  t.api.groups = WRANGLER_GROUPS;
  t.api.creatorUser = USER_ID;
  await t.setupCreator();
  const r = await t.get([], []);
  assertEquals(r.status, "ok", JSON.stringify(r));
  const body = t.api.created()[0].body;
  assertEquals(body.expires_on, "2027-03-05T00:00:00Z"); // 90 days
  const names = (p: any) => p.permission_groups.map((g: any) => g.name).sort();
  const acctPol = body.policies.find((p: any) =>
    JSON.stringify(p.resources) === JSON.stringify({ [`${A}.${ACCT}`]: "*" })
  );
  const zonePol = body.policies.find((p: any) =>
    JSON.stringify(p.resources) === JSON.stringify({ [`${A}.${ACCT}`]: { [`${Z}.*`]: "*" } })
  );
  const userPol = body.policies.find((p: any) => `${U}.${USER_ID}` in p.resources);
  assert(names(acctPol).includes("Workers Scripts Write") && names(acctPol).includes("Account Settings Read"));
  assert(names(zonePol).includes("DNS Write") && names(zonePol).includes("Workers Routes Write"));
  assertEquals(names(userPol), ["Memberships Read", "User Details Read"]);
  assert(r.notes.some((n: string) => n.includes("Email Routing Addresses Write") && n.includes("skipped")), r.notes);
  const vars = await t.envvars();
  assertEquals(vars.CLOUDFLARE_ACCOUNT_ID, ACCT);
  assertEquals(vars.CLOUDFLARE_API_TOKEN, [...t.api.tokens.keys()][0]);
  // the same default again reuses (the recorded perms cover the preset)
  const r2 = await t.get([], []);
  assertEquals([r2.action, r2.key_id], ["reused", r.key_id]);
  assertEquals(t.api.created().length, 1);
  // --perm and --preset together: one token with both (the user asked for both)
  const both = await t.get(["r2:read"], [], { preset: "wrangler" });
  assertEquals(both.status, "ok", JSON.stringify(both));
  assert(both.perms.includes("r2:read"), both.perms);
  assert(both.perms.length > 1, both.perms);
});

Deno.test("cloudflare: preset without the creator's user id skips the user groups and says so", async () => {
  const t = await Env.make();
  t.api.groups = WRANGLER_GROUPS;
  await t.setupCreator();
  const r = await t.get([], [], { preset: "wrangler" });
  assertEquals(r.status, "ok", JSON.stringify(r));
  assert(!JSON.stringify(t.api.created()[0].body).includes(U + "."));
  assert(r.notes.some((n: string) => n.includes("user id") && n.includes("User Details Read")), r.notes);
});

Deno.test("cloudflare: cleanAccounts keeps only 32 lowercase hex ids and safe names", () => {
  assertEquals(
    CF.cleanAccounts([
      { id: ACCT, name: "Main" },
      ACCT2,
      { id: ACCT.toUpperCase(), name: "x" },
      { id: ACCT + "0", name: "x" },
      { id: "not-hex", name: "x" },
      { id: ACCT, name: "dup" },
      { id: ZONE, name: "me@example.com's Account" },
    ]),
    [{ id: ACCT, name: "Main" }, { id: ACCT2, name: "" }, { id: ZONE, name: "" }],
  );
  assertEquals(CF.cleanAccounts(null), []);
  assertEquals(CF.cleanAccounts("nope"), []);
});

Deno.test("cloudflare: a creator that can't list accounts gets them from the dashboard (detect, record, reuse)", async () => {
  const t = await Env.make(new FakeCloudflare([])); // "Create additional tokens": no Account Settings Read
  await t.setupCreator();
  let asked = 0;
  const seen: any[] = [];
  const detectAccounts = (e: any) => {
    asked++;
    seen.push(e.id);
    return Promise.resolve([{ id: ACCT, name: "Main" }, { id: "Z".repeat(32), name: "bad" }]);
  };
  const cf = () => new CF.Cloudflare(t.flow(), { fetchFn: t.api.fetch, clock: CLOCK, detectAccounts });
  // without detection: the old error
  let r = await t.get(["r2:read"], []);
  assertEquals(r.status, "error");
  assert(r.error.includes("can't list your Cloudflare accounts"), r.error);
  r = await cf().get(["r2:read"], [], { envFile: t.envPath });
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals(r.scope.account, ACCT.slice(0, 8));
  const creator = (await t.ledger()).find((e) => e.label === CF.CREATOR_LABEL);
  assertEquals(creator.cloudflare.accounts, [{ id: ACCT, name: "Main" }]);
  assertEquals(seen, [creator.id]);
  // recorded: later gets (with or without detection) don't ask again, and --account <id> finds the creator
  r = await cf().get(["dns:read"], [], { envFile: t.envPath });
  assertEquals(r.status, "ok", JSON.stringify(r));
  r = await t.get(["zone:read"], []);
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals(asked, 1);
  const byId = new CF.Cloudflare(t.flow(), { fetchFn: t.api.fetch, clock: CLOCK, account: ACCT });
  assertEquals((await byId.creatorEntry())?.id, creator.id);
});

Deno.test("cloudflare: detection that finds nothing (or throws) keeps the old error and records nothing", async () => {
  for (const d of [() => Promise.resolve([]), () => Promise.reject(new Error("helper down"))]) {
    const t = await Env.make(new FakeCloudflare([]));
    await t.setupCreator();
    const r = await new CF.Cloudflare(t.flow(), { fetchFn: t.api.fetch, clock: CLOCK, detectAccounts: d }).get(
      ["r2:read"],
      [],
      { envFile: t.envPath },
    );
    assertEquals(r.status, "error");
    assert(!Array.isArray((await t.ledger())[0].cloudflare.accounts));
    assertEquals(t.api.created(), []);
  }
});

Deno.test("cloudflare: setup records the account read from the dashboard when the creator can't list them", async () => {
  const t = await Env.make(new FakeCloudflare([]));
  const fl = t.flow();
  const browser = () => fl.importKey("cloudflare", new Secret(t.api.creator), { varName: "CLOUDFLARE_TOKEN_CREATOR" });
  const detectAccounts = () => Promise.resolve([{ id: ACCT, name: "Main" }]);
  const cf = new CF.Cloudflare(fl, { fetchFn: t.api.fetch, clock: CLOCK, detectAccounts });
  const r = await CF.creatorStep(cf, { browser, readToken: () => Promise.resolve(null), say: () => {} });
  assertEquals(r.status, "ok", JSON.stringify(r));
  const e = (await t.ledger())[0];
  assertEquals(e.cloudflare.accounts, [{ id: ACCT, name: "Main" }]);
  assert(r.notes.some((n: string) => n.includes("read from dash.cloudflare.com") && n.includes(ACCT)), r.notes);
  // again: ready, nothing more to detect
  const never = () => Promise.reject(new Error("not asked"));
  const again = await CF.creatorStep(
    new CF.Cloudflare(fl, { fetchFn: t.api.fetch, clock: CLOCK, detectAccounts: never }),
    { readToken: () => Promise.resolve(null), say: () => {} },
  );
  assertEquals(again.action, "ready");
});

Deno.test("cloudflare: the user decides how powerful their token is: a user-level --perm and --preset master are minted", async () => {
  const t = await Env.make();
  t.api.groups = GROUPS;
  t.api.creatorUser = USER_ID;
  await t.setupCreator();
  // a user-level group asked for by name goes on the creator's own user, with the account groups beside it
  let r = await t.get(["API Tokens Write", "dns:edit"], []);
  assertEquals(r.status, "ok", JSON.stringify(r));
  let body = t.api.created()[0].body;
  const userPol = body.policies.find((p: any) => `${U}.${USER_ID}` in p.resources);
  assertEquals(userPol.permission_groups.map((g: any) => g.name), ["API Tokens Write"]);
  // master: every group the account offers, user-level included, except the ones that manage tokens
  // (live 2026-12-09: Cloudflare answered "sub-token is not allowed to have permissions to manage other tokens")
  r = await t.get([], [], { preset: "master" });
  assertEquals(r.status, "ok", JSON.stringify(r));
  body = t.api.created()[1].body;
  const all = body.policies.flatMap((p: any) => p.permission_groups.map((g: any) => g.name));
  for (const n of ["DNS Write", "Workers Scripts Write", "Logs Read"]) assert(all.includes(n), n);
  assert(!all.includes("API Tokens Write"), "master leaves out token management");
  assert(r.notes.some((n: string) => n.includes("API Tokens Write") && n.includes("left out")), r.notes);
  // without the creator's user id a user-level request stops, naming why (never silently dropped)
  const t2 = await Env.make();
  t2.api.groups = GROUPS;
  await t2.setupCreator();
  const r2 = await t2.get(["API Tokens Write"], []);
  assertEquals(r2.status, "error");
  assert(JSON.stringify(r2).includes("user id"), JSON.stringify(r2));
});

// ---------- a creator belongs to one login: setup/get --account never use another login's ----------
const MAIN_LOGIN = "main@example.com", WORK_LOGIN = "work@example.com";

async function twoNamedCreators() {
  const env = await multiEnv();
  await env.cf().importCreator(new Secret(env.two.main.creator), MAIN_LOGIN);
  await env.cf().importCreator(new Secret(env.two.work.creator), WORK_LOGIN);
  const rows = async () => (await env.t.ledger()).filter((e) => CF.isCreatorLabel(e.label));
  const mainRow = (await rows()).find((e) => e.account === MAIN_LOGIN)!;
  const workRow = (await rows()).find((e) => e.account === WORK_LOGIN)!;
  return { ...env, rows, mainRow, workRow };
}
const never = (what: string) =>
  (() => {
    throw new Error(what + " should not be called");
  }) as any;

Deno.test("cloudflare setup --account LOGIN reuses only that login's creator, and leaves the other untouched", async () => {
  const { cf, rows, mainRow, workRow } = await twoNamedCreators();
  const before = JSON.stringify(await rows());
  const r = await CF.creatorStep(cf(), {
    browser: never("browser"),
    readToken: never("paste"),
    account: WORK_LOGIN.toUpperCase(),
    say: () => {},
  });
  assertEquals([r.status, r.action, r.key_id], ["ok", "ready", workRow.id], JSON.stringify(r));
  const after = await rows();
  assertEquals(after.find((e) => e.id === mainRow.id), JSON.parse(before).find((e: any) => e.id === mainRow.id));
  assertEquals(after.find((e) => e.id === mainRow.id).perms, mainRow.perms);
});

Deno.test("cloudflare setup for an unknown login goes to the make path, never to another login's creator", async () => {
  const { t, cf, rows, mainRow, workRow, two } = await twoNamedCreators();
  const before = JSON.stringify(await rows());
  let asked = 0;
  // the browser step wrongly hands back another login's creator (the old flow reuse): refused, nothing recorded
  let r = await CF.creatorStep(cf(), {
    browser: () => {
      asked++;
      return Promise.resolve({ ...result("ok", { action: "reused" }), key_id: mainRow.id });
    },
    readToken: never("paste"),
    account: "other@example.com",
    say: () => {},
  });
  assertEquals(asked, 1);
  assertEquals(r.status, "error", JSON.stringify(r));
  assert(r.error.includes("other@example.com") && r.error.includes("nothing was changed"), r.error);
  assertEquals(JSON.stringify(await rows()), before);
  // the browser makes a new creator for that login: it is added; both existing creators stay live
  const third = new FakeCloudflare([["11112222333344445555666677778888", "Third"]]);
  const fetchFn: typeof fetch = (i, init = {}) =>
    (((init.headers as any)?.Authorization ?? "").includes(third.creator) ? third : two.main).fetch(i, init);
  const fl = t.flow();
  r = await CF.creatorStep(new CF.Cloudflare(fl, { fetchFn, clock: CLOCK }), {
    browser: () =>
      fl.importKey("cloudflare", new Secret(third.creator), { varName: "CLOUDFLARE_TOKEN_CREATOR" }).then((x) => {
        asked++;
        return x;
      }),
    readToken: never("paste"),
    account: "other@example.com",
    say: () => {},
  });
  assertEquals([asked, r.status], [2, "ok"], JSON.stringify(r));
  const live = (await rows()).filter((e) => e.status === "active");
  assert(live.some((e) => e.id === mainRow.id) && live.some((e) => e.id === workRow.id), "an old creator was retired");
  assertEquals(
    JSON.stringify((await rows()).filter((e) => e.id === mainRow.id || e.id === workRow.id)),
    JSON.stringify(
      JSON.parse(before).filter((e: any) => e.id === mainRow.id || e.id === workRow.id),
    ),
  );
  assert(!JSON.stringify(r).includes(third.creator));
});

Deno.test("cloudflare get --account LOGIN refuses a mismatch and never mints through another login's creator", async () => {
  const { two, get, cf } = await twoNamedCreators();
  const r = await get(["r2:read"], [], { account: "other@example.com" });
  assertEquals(r.status, "needs_human", JSON.stringify(r));
  assert(
    r.human.then.includes("get cloudflare --creator --account other@example.com"),
    r.human.then,
  );
  assertEquals([...two.main.created(), ...two.work.created()], []);
  const ok = await get(["r2:read"], [], { account: MAIN_LOGIN });
  assertEquals(ok.status, "ok", JSON.stringify(ok));
  assertEquals([two.main.created().length, two.work.created().length], [1, 0]);
  const none = await cf().creatorEntry(null, []).catch((x) => x);
  assert(String(none?.message).includes("several Cloudflare token creators")); // no --account: refuse, list them
});

Deno.test("the flow's creator reuse is strict: login and profile must match, a missing one never does", async () => {
  const { t, mainRow, workRow } = await twoNamedCreators();
  const fl = t.flow();
  fl.wantAccount = WORK_LOGIN;
  assertEquals([fl.creatorMatches(mainRow), fl.creatorMatches(workRow)], [false, true]);
  fl.wantAccount = "other@example.com";
  assertEquals([fl.creatorMatches(mainRow), fl.creatorMatches(workRow)], [false, false]);
  fl.wantAccount = WORK_LOGIN;
  fl.wantProfile = "Profile 2"; // the creator was made under no recorded profile
  assertEquals(fl.creatorMatches(workRow), false);
  assertEquals(fl.creatorMatches({ ...workRow, profile: "Profile 2" }), true);
  fl.wantAccount = null;
  fl.wantProfile = null;
  assertEquals(fl.creatorMatches(mainRow), true);
  assertEquals(fl.creatorMatches({ site: "other", label: "x", account: "someone" }), true);
});

// ---------- two explicit steps: get --creator, then get (decided 2026-12-20 by the maintainer) ----------
const base = (t: Env) => ({ perms: [], scope: [], env: t.envPath, cwd: t.proj, fetchFn: t.api.fetch, clock: CLOCK });

Deno.test("get cloudflare --creator (step 1) makes the creator in the browser; no API token, never handed out", async () => {
  const t = await Env.make();
  const fl = t.flow();
  let runs = 0;
  const browser = () => {
    runs++;
    return fl.importKey("cloudflare", new Secret(t.api.creator), { varName: CF.CREATOR_VAR });
  };
  const said: string[] = [];
  let r = await CF.cliGet(fl, { ...base(t), creator: true, browser, canPrompt: false, say: (m) => said.push(m) });
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals(runs, 1);
  assert(r.notes.includes(CF.CREATOR_NOTE));
  assertEquals(t.api.created(), []); // step 1 mints no API token
  assert(!JSON.stringify(r).includes(t.api.creator) && !said.join("\n").includes(t.api.creator));
  assert(!JSON.stringify(await t.ledger()).includes(t.api.creator));
  // again: the working creator is kept, no browser; `--label keystand-token-creator` is the same step
  r = await CF.cliGet(fl, { ...base(t), label: CF.CREATOR_LABEL, browser: never("browser"), canPrompt: false });
  assertEquals(r.action, "ready");
  for (const bad of [{ perms: ["r2:read"] }, { preset: "wrangler" }, { label: "mine" }]) {
    r = await CF.cliGet(fl, { ...base(t), creator: true, ...bad, browser: never("browser"), canPrompt: false });
    assertEquals(r.status, "error", JSON.stringify(bad));
  }
  assertEquals(t.api.created(), []);
});

Deno.test("get cloudflare (step 2) with no creator: needs_human with the step-1 command, no browser, nothing minted", async () => {
  const t = await Env.make();
  let r = await CF.cliGet(t.flow(), {
    ...base(t),
    perms: ["r2:read"],
    browser: never("browser"),
    readToken: never("paste"),
    canPrompt: true,
  });
  assertEquals([r.status, r.reason, r.key_id], ["needs_human", CF.CREATOR_NEEDED, null], JSON.stringify(r));
  assertEquals(r.human.then, "keystand get cloudflare --creator");
  r = await CF.cliGet(t.flow(), { ...base(t), account: "me@example.com", browser: never("browser") });
  assertEquals(r.human.then, "keystand get cloudflare --creator --account me@example.com");
  r = await CF.cliGet(t.flow(), { ...base(t), paste: true, browser: never("browser") }); // --paste belongs to step 1
  assertEquals(r.status, "error");
  assert(r.error.includes("--creator --paste"));
  assertEquals(t.api.created(), []);
  assertEquals(await t.ledger(), []);
});

Deno.test("get cloudflare (step 2) with a creator: the API only, no browser, no prompt", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await CF.cliGet(t.flow(), {
    ...base(t),
    perms: ["r2:read"],
    browser: never("browser"),
    readToken: never("paste"),
    canPrompt: true,
  });
  assertEquals([r.status, r.action], ["ok", "minted"], JSON.stringify(r));
  assertEquals(t.api.created().length, 1);
});

Deno.test("step 1: the browser can't make the creator and nobody can paste: a clean stage with the next command", async () => {
  const t = await Env.make();
  let r = await CF.cliGet(t.flow(), {
    ...base(t),
    creator: true,
    account: "me@example.com",
    browser: () => Promise.resolve(result("error", { site: "cloudflare", error: "no recipe" })),
    readToken: never("paste"),
    canPrompt: false,
  });
  assertEquals([r.status, r.reason, r.key_id], ["needs_human", CF.CREATOR_NEEDED, null], JSON.stringify(r));
  assertEquals(r.human.then, "keystand get cloudflare --creator --account me@example.com");
  assert(r.human.action.includes("--paste"));
  r = await CF.cliGet(t.flow(), { // the browser's own needs_human (a sign-in, an approval) is kept
    ...base(t),
    creator: true,
    browser: () =>
      Promise.resolve(result("needs_human", { site: "cloudflare", human: { who: "human", action: "sign in" } })),
    canPrompt: false,
  });
  assertEquals([r.reason, r.human.action, r.human.then], [CF.CREATOR_NEEDED, "sign in", CF.creatorCommand()]);
  assertEquals(t.api.created(), []);
  assertEquals(await t.ledger(), []);
});

Deno.test("step 1 --paste refuses without a person at a terminal; with one it reads the creator", async () => {
  const t = await Env.make();
  for (const o of [{ canPrompt: false, readToken: never("paste") }, { canPrompt: true, readToken: null }]) {
    const r = await CF.cliGet(t.flow(), { ...base(t), ...o, creator: true, paste: true, browser: never("browser") });
    assertEquals([r.status, r.reason], ["needs_human", CF.PASTE_NEEDS_TTY], JSON.stringify(r));
    assertEquals(r.human.then, "keystand get cloudflare --creator --paste");
  }
  const s = await CF.creatorStep(t.cf(), { paste: true, canPrompt: false, readToken: never("paste"), say: () => {} });
  assertEquals([s.status, s.reason], ["needs_human", CF.PASTE_NEEDS_TTY]);
  assertEquals(await t.ledger(), []);
  const r = await CF.cliGet(t.flow(), {
    ...base(t),
    creator: true,
    paste: true,
    canPrompt: true,
    browser: never("browser"),
    readToken: () => Promise.resolve(new Secret(t.api.creator)),
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals(t.api.created(), []);
});

Deno.test("the creator lives in the project's stores (here .env, Keychain off) and step 2 reads it back from there", async () => {
  const t = await Env.make();
  const fl = new Flow(t.home, {
    cfg: new Config(
      t.home,
      { version: 1, install_salt: "s".repeat(32), recovery: "keychain", keychain: false },
      t.home,
    ),
    ledger: new Ledger(t.ledgerPath),
    env: {},
    registry: { env: EnvStore, keychain: MemKeychain } as any,
  });
  await Deno.writeTextFile(`${t.proj}/.gitignore`, ".env\n");
  const r1 = await CF.cliGet(fl, {
    ...base(t),
    creator: true,
    paste: true,
    canPrompt: true,
    browser: never("browser"),
    readToken: () => Promise.resolve(new Secret(t.api.creator)),
  });
  assertEquals(r1.status, "ok", JSON.stringify(r1));
  const creator = (await t.ledger()).find((e) => e.label === CF.CREATOR_LABEL);
  assertEquals(creator.pointers.map((p: any) => p.store), ["env"]);
  assertEquals([...t.vault().values()].length, 0); // not the Keychain
  assertEquals((await t.envvars())[CF.CREATOR_VAR], t.api.creator); // under its own variable, never the app's
  assertEquals((await t.envvars()).CLOUDFLARE_API_TOKEN, undefined);
  const r2 = await CF.cliGet(fl, { ...base(t), perms: ["r2:read"], browser: never("browser"), canPrompt: false });
  assertEquals([r2.status, r2.action], ["ok", "minted"], JSON.stringify(r2));
  const env = await t.envvars();
  assert(env.CLOUDFLARE_API_TOKEN && env.CLOUDFLARE_API_TOKEN !== t.api.creator);
  assert(!JSON.stringify(r2).includes(t.api.creator));
  assert(!JSON.stringify(await t.ledger()).includes(t.api.creator));
});

Deno.test("`cloudflare setup` is gone; --creator is the CLI's generic step 1 for apiMint sites", async () => {
  const P = await import("../../src/cli/port.ts");
  await assertRejects(() => P.cmdCloudflare({} as any, ["setup"], {}), "get cloudflare --creator");
  assertEquals((P as any).SETUP_DEPRECATED, undefined);
  const P4 = await import("../../src/cli/phase4.ts");
  assertEquals(Object.keys(P4.API_MINT_GETS), ["cloudflare"]);
  const p4 = await Deno.readTextFile(`${ROOT}/src/cli/phase4.ts`);
  assert(p4.includes('if (f["--creator"] && !apiGet)'), "a site without an API master key answers an error");
  const port = await Deno.readTextFile(`${ROOT}/src/cli/port.ts`);
  assert(port.includes("Deno.stdin.isTerminal()"), "--paste needs a terminal on stdin");
  const help = await Deno.readTextFile(`${ROOT}/src/cli/main.ts`);
  assert(!help.includes("cloudflare setup"));
});

// ---------- one creator per Chrome profile / Cloudflare login: --profile selects it, labels per login ----------
const MAIN_PROFILE = "Profile 1", WORK_PROFILE = "Profile 2";

/** Two logins, each with a creator made in its own Chrome profile through the (fake) browser leg. */
async function twoProfileCreators() {
  const env = await multiEnv();
  const fl = env.t.flow();
  const labels: string[] = [];
  const browserFor = (token: string, profile: string, login: string) => async (label: string) => {
    labels.push(label);
    const r = await fl.importKey("cloudflare", new Secret(token), { varName: CF.CREATOR_VAR, label, account: login });
    await fl.ledger.update(r.key_id, (x) => Object.assign(x, { profile }));
    return r;
  };
  const step1 = (profile: string, browser: any) =>
    CF.creatorStep(new CF.Cloudflare(fl, { fetchFn: env.two.fetchFn, clock: CLOCK, profile }), {
      browser,
      readToken: never("paste"),
      canPrompt: false,
      say: () => {},
    });
  const r1 = await step1(MAIN_PROFILE, browserFor(env.two.main.creator, MAIN_PROFILE, MAIN_LOGIN));
  assertEquals(r1.status, "ok", JSON.stringify(r1));
  const r2 = await step1(WORK_PROFILE, browserFor(env.two.work.creator, WORK_PROFILE, WORK_LOGIN));
  assertEquals(r2.status, "ok", JSON.stringify(r2)); // the second login's creator is not blocked by label_taken
  return { ...env, fl, labels, step1, browserFor, mainId: r1.key_id, workId: r2.key_id };
}

Deno.test("creators per login: the second gets its own label, decided before the create click; both stay live", async () => {
  const { t, labels, mainId, workId } = await twoProfileCreators();
  assertEquals(labels, ["ks-cf-1", "ks-cf-2"]); // short, the index at the end; the login is in the ledger
  const rows = (await t.ledger()).filter((e) => CF.isCreatorLabel(e.label));
  assertEquals(rows.map((e) => [e.id, e.status]).sort(), [[mainId, "active"], [workId, "active"]].sort());
  assertEquals(new Set(rows.map((e) => e.label)).size, 2); // labels stay unique per site
  assert(CF.isCreatorRequest("cloudflare", labels[1]) && !CF.isCreatorLabel("retired-creator"));
});

Deno.test("--profile picks that profile's creator: ready without the browser, never another profile's", async () => {
  const { step1, mainId, workId, browserFor, two, t } = await twoProfileCreators();
  let r = await step1(WORK_PROFILE, never("browser"));
  assertEquals([r.action, r.key_id], ["ready", workId]);
  r = await step1(MAIN_PROFILE, never("browser"));
  assertEquals([r.action, r.key_id], ["ready", mainId]);
  // a third profile: never "already set up" with another profile's creator; the browser runs for it
  let ran = 0;
  r = await step1("Profile 3", (label: string) => {
    ran++;
    return browserFor(two.main.creator + "x", "Profile 3", "third@example.com")(label);
  });
  assertEquals(ran, 1);
  const live = (await t.ledger()).filter((e) => e.status === "active" && CF.isCreatorLabel(e.label)).map((e) => e.id);
  assert(live.includes(mainId) && live.includes(workId), "another profile's creator was retired");
});

Deno.test("a profile's dead creator is replaced; only that one is retired, never another login's", async () => {
  const { step1, mainId, workId, browserFor, two, t } = await twoProfileCreators();
  two.work.creator = "cfc_rotated_" + uuid(); // the work login's creator no longer verifies
  const fresh = two.work.creator;
  const r = await step1(WORK_PROFILE, browserFor(fresh, WORK_PROFILE, WORK_LOGIN));
  assertEquals(r.status, "ok", JSON.stringify(r));
  const byId = Object.fromEntries((await t.ledger()).map((e) => [e.id, e]));
  assertEquals(byId[mainId].status, "active"); // the other login's creator is untouched
  assertEquals(byId[workId].status, "replaced");
  assertEquals(byId[r.key_id].status, "active");
});

Deno.test("step 2 with --profile uses that login's creator; a profile with none is needs_human naming it, no fallback", async () => {
  const { t, two } = await twoProfileCreators();
  const get = (profile: string) =>
    CF.cliGet(t.flow(), {
      ...base(t),
      perms: ["r2:read"],
      profile,
      fetchFn: two.fetchFn,
      browser: never("browser"),
      canPrompt: false,
    });
  let r = await get(WORK_PROFILE);
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals([two.main.created().length, two.work.created().length], [0, 1]);
  r = await get("Profile 9");
  assertEquals([r.status, r.reason], ["needs_human", CF.CREATOR_NEEDED], JSON.stringify(r));
  assert(r.human.action.includes("Chrome profile Profile 9") && r.human.action.includes("2 for other logins"));
  assertEquals(r.human.then, "keystand get cloudflare --creator --profile Profile 9");
  assertEquals([two.main.created().length, two.work.created().length], [0, 1]);
});

Deno.test("creator labels: ks-cf-N, nothing personal; check() strict; the old names keep working", async () => {
  const L = await import("../../src/core/labels.ts");
  // labels.check is strict again: no exception for creator names (ks-cf-N is short)
  assertThrows(() => L.check("keystand-creator-profile-7"));
  assertEquals(L.check("ks-cf-12"), "ks-cf-12");
  // every older creator name stays a creator (detection only)
  for (
    const l of [
      "ks-cf-1",
      "ks-cf-42",
      "keystand-creator",
      "keystand-creator-rory",
      "keystand-creator-profile-7",
      "keystand-token-creator",
      "keyrack-token-creator",
      "keygal-token-creator",
    ]
  ) assert(CF.isCreatorLabel(l), l);
  for (const l of ["ks-cf-0", "ks-cf-x", "my-key", "retired-creator"]) assert(!CF.isCreatorLabel(l), l);
  // eve's creator from before, under keystand-token-creator: still used, never retired by another login's step 1
  const env = await multiEnv();
  const fl = env.t.flow();
  const old = await fl.importKey("cloudflare", new Secret(env.two.main.creator), {
    varName: CF.CREATOR_VAR,
    label: "keystand-token-creator",
    account: MAIN_LOGIN,
  });
  await fl.ledger.update(old.key_id, (x) => Object.assign(x, { profile: "Eve" }));
  let made = "";
  const r = await CF.creatorStep(
    new CF.Cloudflare(fl, { fetchFn: env.two.fetchFn, clock: CLOCK, profile: "me@example.com" }),
    {
      browser: async (label: string) => {
        made = label;
        const k = await fl.importKey("cloudflare", new Secret(env.two.work.creator), {
          varName: CF.CREATOR_VAR,
          label,
          account: WORK_LOGIN,
        });
        await fl.ledger.update(k.key_id, (x) => Object.assign(x, { profile: "me@example.com" }));
        return k;
      },
      readToken: never("paste"),
      canPrompt: false,
      say: () => {},
    },
  );
  assertEquals(r.status, "ok", JSON.stringify(r));
  assertEquals(made, "ks-cf-1"); // nothing personal in the name; eve's keystand-token-creator keeps its own
  assertEquals((await fl.ledger.get(old.key_id))?.status, "active");
  const eve = await CF.cliGet(env.t.flow(), {
    ...base(env.t),
    perms: ["r2:read"],
    profile: "Eve",
    fetchFn: env.two.fetchFn,
    browser: never("browser"),
    canPrompt: false,
  });
  assertEquals(eve.status, "ok", JSON.stringify(eve));
  assertEquals([env.two.main.created().length, env.two.work.created().length], [1, 0]);
});

// ---------- 2026-12-21 extension spot check (item 7): label, proof, --profile, history order, check ----------
Deno.test("cloudflare: a get with no --label records the name Cloudflare got, decided before the create call", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:read"], [], { start: t.proj });
  assertEquals(r.action, "minted", JSON.stringify(r));
  const tok = t.api.created()[0];
  assert(typeof r.label === "string" && /^ks-[a-z0-9]{4}-proj$/.test(r.label), String(r.label));
  assertEquals(tok.name, r.label); // the name on Cloudflare is the ledger's label
  assertEquals((await t.ledger()).find((x) => x.id === r.key_id).label, r.label);
  // a typed --label still names it, and still picks by name (reuse)
  const r2 = await t.get(["r2:read"], [], { label: "mine" });
  assertEquals([r2.action, r2.label, t.api.created()[1].name], ["minted", "mine", "mine"]);
  assertEquals((await t.get(["r2:read"], [], { label: "mine" })).action, "reused");
});

Deno.test("cloudflare revoke: proof is the delete answer, then the token's own verify refused; both said", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:read"], []);
  const e = (await t.ledger()).find((x) => x.id === r.key_id);
  const fl = t.flow();
  const res = await t.cf(fl).revoke(e, await Project.at(fl.cfg, { start: t.proj }));
  assertEquals([res.status, res.action, res.proof], ["ok", "revoked", "request"], JSON.stringify(res));
  assertEquals(res.proofs, ["request", "check"]);
  assertEquals(res.check, "refused (401/403)");
  assert(t.api.calls.some(([m, p, w]) => m === "GET" && p === "/user/tokens/verify" && w === "token"));
  const after = (await t.ledger()).find((x) => x.id === r.key_id);
  assertEquals(after.status, "revoked");
});

Deno.test("cloudflare revoke: a token that still verifies after the rechecks is NOT revoked; stores kept, no retry", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:read"], []);
  const e = (await t.ledger()).find((x) => x.id === r.key_id);
  t.api.deletedStillVerifies = true;
  const fl = t.flow();
  const waits: number[] = [];
  const cf = new CF.Cloudflare(fl, {
    fetchFn: t.api.fetch,
    clock: CLOCK,
    sleep: (ms) => (waits.push(ms), Promise.resolve()),
  });
  const res = await cf.revoke(e, await Project.at(fl.cfg, { start: t.proj }));
  assertEquals([res.status, res.reason, res.proof], ["error", "key_still_valid", "check"], JSON.stringify(res));
  assertEquals(waits.length, 3); // RECHECK_DELAYS_MS: only the check repeats
  assertEquals(t.api.calls.filter(([m]) => m === "DELETE").length, 1); // never retried
  const after = (await t.ledger()).find((x) => x.id === r.key_id);
  assertEquals(after.status, "active");
  assert(after.pointers.length > 0, "stores kept");
});

Deno.test("cloudflare revoke: already gone on Cloudflare (404) still says its proof", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:read"], []);
  const e = (await t.ledger()).find((x) => x.id === r.key_id);
  t.api.tokens.clear(); // Cloudflare has no such token
  const fl = t.flow();
  const res = await t.cf(fl).revoke(e, await Project.at(fl.cfg, { start: t.proj }));
  assertEquals([res.status, res.proof], ["ok", "check"], JSON.stringify(res)); // its own verify answered 401
  assert(res.notes.some((n: string) => n.includes("already removed")));
});

Deno.test("cloudflare ids --profile: that profile's creator, never asks which of several", async () => {
  const { fl, mainId, workId, two } = await twoProfileCreators();
  const ids = (profile: string | null) =>
    CF.cliIds(new CF.Cloudflare(fl, { fetchFn: two.fetchFn, clock: CLOCK, profile }));
  assertEquals((await ids(null)).status, "needs_human"); // several, none named
  assertEquals((await ids(WORK_PROFILE)).creator, workId);
  assertEquals((await ids(MAIN_PROFILE)).creator, mainId);
  // the CLI passes --profile through (src/cli/port.ts cmdCloudflare)
  const src = await Deno.readTextFile(`${ROOT}/src/cli/port.ts`);
  assert(/cliIds\(new cf\.Cloudflare\(fl, \{[^}]*profile: prof/.test(src), "cmdCloudflare drops --profile");
});

Deno.test("history: events known after the run that happened before the mint go in front of 'minted'", async () => {
  const t = await Env.make();
  await t.setupCreator();
  const r = await t.get(["r2:read"], []);
  const fl = t.flow();
  await fl.addEventBeforeMint(r.key_id, "mint approved by setting", "(trusted)");
  await fl.addEvent(r.key_id, "delivered", null);
  const h = (await t.ledger()).find((x) => x.id === r.key_id).history.map((x: any) => x.event);
  const mi = h.indexOf("minted");
  assert(mi > 0 && h[mi - 1] === "mint approved by setting", JSON.stringify(h));
  assert(h.length - 1 > mi, "a later event still goes after");
});

Deno.test("helper check of an API-minted Cloudflare token asks Cloudflare (checkEntry), not 'Phase 4 ports it'", async () => {
  const { Helper } = await import("../../src/helper/server.ts");
  const home = await tempHome();
  const kr = `${home}/.keystand`;
  await Deno.mkdir(kr, { recursive: true });
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ version: 1 }));
  const self = {
    o: { home: kr, places: { userRecipes: null, devRecipes: null, feedDir: null, bundled: null }, fetchFn: null },
    checkCwd: null,
  };
  const e = { id: "abcdefabcdef", site: "cloudflare", status: "active", apiMinted: "cloudflare", pointers: [] };
  const [ok, why] = await (Helper.prototype as any).checkCloudflare.call(self, e);
  assertEquals(ok, null);
  assertEquals(why, "no readable copy (keystand where)"); // Cloudflare.checkEntry's own answer
  const src = await Deno.readTextFile(`${ROOT}/src/helper/server.ts`);
  assert(!src.includes("Phase 4 ports it"));
});
