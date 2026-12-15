// Fake store CLIs and REST servers for the store tests.
// Every CLI a store can call is a sh wrapper around tests/fakes/fakecli.ts, first on PATH, for every test: nothing
// here can reach the real Keychain, 1Password, gh, ... even if they're installed. HOME is a temp folder, so nothing
// touches the real ~/.keyrack. `fakeTest` sets PATH/HOME (and clears the stores' auth variables) only while a test
// runs and restores them after, so other test modules in the same process see the normal environment.
import { allowTestRoots, tempHome, writeFakeWrappers } from "./_helpers.ts";

export const FAKE_TOOLS = [
  "security",
  "secret-tool",
  "powershell", // the wincred store (Windows); its tests use their own fake runner (wincred_test.ts)
  "op",
  "bw",
  "pass",
  "doppler",
  "aws",
  "gcloud",
  "az",
  "gh",
  "vercel",
  "wrangler",
  "fly",
  "flyctl",
  "authsome",
  "onecli",
  "latchkey",
  "node",
  "supabase",
  "firebase",
  "railway",
  "netlify",
];

const CLEARED = [
  "OP_",
  "BW_",
  "VAULT_",
  "AWS_",
  "DOPPLER_",
  "INFISICAL_",
  "GH_",
  "VERCEL_",
  "CLOUDFLARE_",
  "FLY_",
  "PASSWORD_STORE",
  "SUPABASE_",
  "FIREBASE_",
  "RAILWAY_",
  "NETLIFY_",
  "RENDER_",
  "KEYSTAND_",
  "KEYRACK_",
  "KEYGAL_",
  "LATCHKEY_",
];

export interface Call {
  tool: string;
  argv: string[];
  stdin: string;
  env: Record<string, string>;
}

export interface Fakes {
  bin: string;
  state: string;
  /** this test's fresh Keyrack home */
  home: string;
  reset(): Promise<void>;
  scenario(d: unknown): Promise<void>;
  calls(tool?: string): Promise<Call[]>;
  store(tool: string): Promise<any>;
}

let base: { root: string; bin: string; state: string } | null = null;
/** A sh wrapper named after the real tool that runs the fake. Deno is called by absolute path, so a test may set
 * PATH to nothing but a fakes folder (then no real tool can be found at all). */
export async function writeWrapper(dir: string, state: string, tool: string): Promise<string> {
  await writeFakeWrappers(dir, state, [tool]);
  return `${dir}/${tool}`;
}

async function setup() {
  if (base) return base;
  const root = await tempHome();
  const bin = `${root}/fakebin`, state = `${root}/fakestate`;
  await Deno.mkdir(bin, { recursive: true });
  await Deno.mkdir(state, { recursive: true });
  for (const t of FAKE_TOOLS) await writeWrapper(bin, state, t);
  base = { root, bin, state };
  return base;
}

/** The fake CLIs, with a fresh home and an empty fake state. */
export async function makeFakes(): Promise<Fakes> {
  const b = await setup();
  const home = await Deno.makeTempDir({ dir: b.root, prefix: "keyrack-test-" });
  allowTestRoots(b.root, home);
  const f: Fakes = {
    bin: b.bin,
    state: b.state,
    home,
    async reset() {
      for await (const e of Deno.readDir(b.state)) await Deno.remove(`${b.state}/${e.name}`, { recursive: true });
    },
    async scenario(d) {
      await Deno.writeTextFile(`${b.state}/scenario.json`, JSON.stringify(d));
    },
    async calls(tool) {
      let text = "";
      try {
        text = await Deno.readTextFile(`${b.state}/calls.jsonl`);
      } catch { /* no calls yet */ }
      const rows = text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call);
      return rows.filter((r) => tool === undefined || r.tool === tool);
    },
    async store(tool) {
      try {
        return JSON.parse(await Deno.readTextFile(`${b.state}/${tool}.json`));
      } catch {
        return {};
      }
    },
  };
  await f.reset();
  return f;
}

/** Run fn with the fakes first on PATH and HOME at a temp folder; restore the environment after. */
export async function withFakeEnv<T>(f: Fakes, fn: () => Promise<T>): Promise<T> {
  const saved = Deno.env.toObject();
  for (const k of Object.keys(saved)) if (CLEARED.some((p) => k.startsWith(p))) Deno.env.delete(k);
  Deno.env.set("PATH", `${f.bin}:${saved.PATH ?? "/usr/bin:/bin"}`);
  Deno.env.set("HOME", f.home);
  try {
    return await fn();
  } finally {
    for (const k of Object.keys(Deno.env.toObject())) if (!(k in saved)) Deno.env.delete(k);
    for (const [k, v] of Object.entries(saved)) if (Deno.env.get(k) !== v) Deno.env.set(k, v);
  }
}

/** Deno.test with fresh fakes and the fake environment. */
export function fakeTest(name: string, fn: (f: Fakes) => Promise<void>, o: { ignore?: boolean } = {}) {
  Deno.test({
    name,
    ignore: o.ignore,
    fn: async () => {
      const f = await makeFakes();
      await withFakeEnv(f, () => fn(f));
    },
  });
}

// ---------------- fake REST servers ----------------
export interface RestRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}
export type RestHandler = (
  srv: FakeRest,
  method: string,
  path: string,
  body: string,
  headers: Headers,
) => [number, unknown];

export class FakeRest {
  store = new Map<string, any>();
  meta = new Map<string, any>();
  /** vault: current version per path */
  versions = new Map<string, number>();
  requests: RestRequest[] = [];
  mode: string | null = null;
  url: string;
  private server: Deno.HttpServer<Deno.NetAddr>;

  constructor(handler: RestHandler) {
    this.server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
      const u = new URL(req.url);
      const body = await req.text();
      const path = u.pathname + u.search;
      this.requests.push({ method: req.method, path, headers: Object.fromEntries(req.headers), body });
      if (this.mode === "timeout") await new Promise((r) => setTimeout(r, 3000));
      const [code, d] = this.mode === "locked"
        ? [503, null]
        : this.mode === "denied"
        ? [403, { errors: ["permission denied"] }]
        : handler(this, req.method, path, body, req.headers);
      return new Response(d === null || d === undefined ? null : JSON.stringify(d), { status: code });
    });
    this.url = `http://127.0.0.1:${this.server.addr.port}`;
  }

  async close() {
    await this.server.shutdown();
  }
}

function split(path: string): { path: string; query: string } {
  const i = path.indexOf("?");
  return i < 0 ? { path, query: "" } : { path: path.slice(0, i), query: path.slice(i + 1) };
}

export const vaultHandler: RestHandler = (srv, method, raw, body, headers) => {
  if (headers.get("X-Vault-Token") !== "tok") return [403, { errors: ["permission denied"] }];
  const { path: p, query } = split(raw);
  if (p === "/v1/auth/token/lookup-self") return [200, { data: { display_name: "token" } }];
  // As Vault 2.2.2 answered live (dev server): the mount "secret" is KV v2 (mode "kv1": version 1); any other mount is
  // a 403 from the preflight check.
  if (p.startsWith("/v1/sys/internal/ui/mounts/")) {
    return p === "/v1/sys/internal/ui/mounts/secret"
      ? [200, { data: { type: "kv", path: "secret/", options: { version: srv.mode === "kv1" ? "1" : "2" } } }]
      : [403, { errors: ["preflight capability check returned 403, please ensure client's policies grant access"] }];
  }
  if (srv.mode === "kv1" && p.startsWith("/v1/secret/")) { // KV v1: any path is an ordinary secret, a write is a 204
    const k = "v1:" + p.slice("/v1/secret/".length);
    if (method === "POST") srv.store.set(k, JSON.parse(body));
    else if (method === "DELETE") srv.store.delete(k);
    else return srv.store.has(k) ? [200, { data: srv.store.get(k) }] : [404, { errors: [] }];
    return [204, null];
  }
  if (p.startsWith("/v1/secret/data/")) {
    const k = p.slice("/v1/secret/data/".length);
    if (method === "POST") {
      const b = JSON.parse(body);
      const cur = srv.versions.get(k) ?? 0;
      // mode "cas": the mount has cas_required, as Vault 2.2.2 answered live (400); cas must equal the current version
      if (srv.mode === "cas" && b.options?.cas !== cur) {
        return [400, {
          errors: [
            b.options
              ? "check-and-set parameter did not match the current version"
              : "check-and-set parameter required for this call",
          ],
        }];
      }
      srv.store.set(k, b.data);
      srv.versions.set(k, cur + 1);
      return [200, { data: { version: cur + 1 } }];
    }
    return srv.store.has(k) ? [200, { data: { data: srv.store.get(k), metadata: {} } }] : [404, { errors: [] }];
  }
  if (p.startsWith("/v1/secret/metadata/")) {
    const k = p.slice("/v1/secret/metadata/".length);
    if (query.includes("list=true")) { // folders end in "/"
      const keys = [
        ...new Set(
          [...srv.store.keys()].filter((x) => x.startsWith(k)).map((x) => x.slice(k.length).split("/")).map((x) =>
            x.length > 1 ? x[0] + "/" : x[0]
          ),
        ),
      ]
        .sort();
      return keys.length ? [200, { data: { keys } }] : [404, { errors: [] }];
    }
    if (method === "POST") {
      // real limits: 64 keys, keys up to 128 bytes, values up to 512 bytes, printable characters only
      const cm = JSON.parse(body).custom_metadata ?? {};
      const len = (s: string) => new TextEncoder().encode(s).length;
      const bad = Object.entries(cm).find(([key, v]) =>
        typeof v !== "string" || len(key) > 128 || len(v) > 512 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(key + v)
      );
      if (bad || Object.keys(cm).length > 64) {
        return [400, { errors: [`custom_metadata validation failed: value for key "${bad?.[0]}" is not allowed`] }];
      }
      srv.meta.set(k, cm);
      return [204, null];
    }
    if (!srv.store.has(k)) return [404, { errors: [] }];
    if (method === "DELETE") {
      srv.store.delete(k);
      srv.meta.delete(k);
      srv.versions.delete(k);
      return [204, null];
    }
    return [200, { data: { custom_metadata: srv.meta.get(k) ?? {}, current_version: srv.versions.get(k) ?? 0 } }];
  }
  return [404, null];
};

export const infisicalHandler: RestHandler = (srv, method, raw, body, headers) => {
  if (headers.get("Authorization") !== "Bearer tok") return [401, { message: "unauthorized" }];
  const { path, query } = split(raw);
  const q = Object.fromEntries(new URLSearchParams(query));
  if (path === "/api/v4/secrets") {
    const flt = q.metadataFilter ?? "";
    const out = [];
    for (const [name, s] of srv.store) {
      const md = Object.fromEntries(s.secretMetadata.map((m: any) => [m.key, m.value]));
      const [kv, v] = flt.split(",");
      if (!flt || md[kv.split("=")[1]] === v.split("=")[1]) {
        out.push({ secretKey: name, secretMetadata: s.secretMetadata });
      }
    }
    return [200, { secrets: out }];
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (srv.mode === "approval" && method === "DELETE") return [200, { approval: { id: "req-1" } }]; // secret protection
  if (srv.mode === "badname" && method === "POST") { // as the API answers a body it rejects
    return [400, { statusCode: 400, error: "BadRequest", message: "Secret name is invalid" }];
  }
  if (method === "POST") {
    if (srv.store.has(name)) return [400, { message: "Secret already exist" }];
    srv.store.set(name, JSON.parse(body));
    return [200, { secret: { secretKey: name } }];
  }
  if (method === "PATCH") { // real API: fields left out (secretValue on a metadata-only update) keep their values
    if (!srv.store.has(name)) return [404, { message: "not found" }];
    srv.store.set(name, { ...srv.store.get(name), ...JSON.parse(body) });
    return [200, { secret: { secretKey: name } }];
  }
  if (!srv.store.has(name)) return [404, { message: "not found" }];
  if (method === "DELETE") {
    srv.store.delete(name);
    return [200, { secret: {} }];
  }
  const s = srv.store.get(name);
  if (q.viewSecretValue === "false") return [200, { secret: { secretKey: name, secretMetadata: s.secretMetadata } }];
  return [200, { secret: { secretKey: name, secretValue: s.secretValue, secretMetadata: s.secretMetadata } }];
};

export const renderHandler: RestHandler = (srv, method, raw, body, headers) => {
  if (headers.get("Authorization") !== "Bearer tok") return [401, { message: "unauthorized" }];
  const { path } = split(raw);
  if (path === "/v1/owners") return [200, [{ owner: { id: "own-1" } }]];
  const parts = path.split("/"); // ['', 'v1', 'services', id, 'env-vars', key?]
  if (parts.length < 5 || parts[2] !== "services" || parts[4] !== "env-vars") return [404, null];
  if (parts.length === 5) return [200, [...srv.store].map(([k, v]) => ({ envVar: { key: k, value: v }, cursor: k }))];
  const key = decodeURIComponent(parts[5]);
  if (method === "PUT") {
    srv.store.set(key, JSON.parse(body).value);
    return [200, { key, value: srv.store.get(key) }];
  }
  if (method === "DELETE") {
    if (!srv.store.has(key)) return [404, null];
    srv.store.delete(key);
    return [204, null];
  }
  return [404, null];
};

/** Netlify's API as the netlify store uses it for a context-specific value (open-api.netlify.com): site "site-1" in
 * account "acct"; srv.store maps KEY -> {scopes, values: [{context, context_parameter?, value}]}. */
export const netlifyHandler: RestHandler = (srv, method, raw, body, headers) => {
  if (headers.get("Authorization") !== "Bearer tok") return [401, { message: "unauthorized" }];
  const { path, query } = split(raw);
  if (path === "/api/v1/sites/site-1" && method === "GET") return [200, { id: "site-1", account_slug: "acct" }];
  if (!path.startsWith("/api/v1/accounts/acct/env") || new URLSearchParams(query).get("site_id") !== "site-1") {
    return [404, { message: "not found" }];
  }
  const key = decodeURIComponent(path.slice("/api/v1/accounts/acct/env".length).replace(/^\//, ""));
  if (!key && method === "POST") {
    for (const v of JSON.parse(body)) srv.store.set(v.key, { scopes: v.scopes, values: v.values });
    return [201, JSON.parse(body)];
  }
  if (!srv.store.has(key)) return [404, { message: "not found" }];
  const cur = srv.store.get(key);
  if (method === "GET") return [200, { key, ...cur }];
  if (method === "PATCH") {
    const v = JSON.parse(body);
    const same = (x: any) => x.context === v.context && (x.context_parameter ?? "") === (v.context_parameter ?? "");
    cur.values = [...cur.values.filter((x: any) => !same(x)), v];
    return [200, v];
  }
  return [405, null];
};

/** The error fn throws or rejects with (fails if it doesn't). */
export async function caught(fn: () => unknown): Promise<any> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  throw new Error("expected an error");
}
