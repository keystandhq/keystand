// HashiCorp Vault / OpenBao KV v2 over HTTP (kgstores/vault.py; no CLI, no argv at all).
//   POST   /v1/<mount>/data/<path>      {"data": {...}}
//   GET    /v1/<mount>/data/<path>      -> data.data
//   GET    /v1/<mount>/metadata/<path>?list=true -> data.keys
//   POST   /v1/<mount>/metadata/<path>  {"custom_metadata": {...}}
//   DELETE /v1/<mount>/metadata/<path>  (all versions)
//   GET    /v1/auth/token/lookup-self
// Token: VAULT_TOKEN. Address: stores.vault.addr in the global config, else VAULT_ADDR. The address used is recorded
// in the pointer; reads and deletes refuse a different address. https only (http for 127.0.0.1/localhost dev
// servers); redirects are never followed (the token would go along).
import { checkAddr, ConfigError } from "../../core/config.ts";
import { urlsplit } from "../../core/pyurl.ts";
import {
  Caps,
  FIELD_ID,
  FIELD_PERMS,
  FIELD_SITE,
  fieldOf,
  isMarker,
  type KeyCtx,
  MARKER,
  type OptionSpec,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  STORED_NAME,
  STORED_NAMES,
  StoreError,
  type StoreInit,
  StoreStatus,
  valid,
  validate,
} from "./base.ts";
import { redact, type SecretLike } from "./runner.ts";
import { get, or, pyDumps, scopeOf } from "./_py.ts";
import * as facts from "../../core/facts.ts";

export { checkAddr };

export interface HttpOpts {
  timeout?: number; // seconds
  secrets?: SecretLike[];
}
/** (status, parsed JSON or null). */
export type HttpFn = (
  method: string,
  url: string,
  headers: Record<string, string>,
  body?: unknown,
  o?: HttpOpts,
) => Promise<[number, any]>;

const enc = new TextEncoder();

// custom_metadata values must be printable (a real Vault answers 400 "contains unprintable characters" to a newline),
// so the history's lines are joined with " | ": "|" is in no history line (facts.DETAIL_RE, MACHINE_RE).
const HISTORY = "keystand_history";
const HISTORY_SEP = " | ";
const CM_MAX = 512; // bytes per custom_metadata value

/** Key facts as custom_metadata: every value one printable line of at most 512 bytes (oldest history lines dropped). */
export function cmFacts(f: Record<string, any> | null | undefined): Record<string, string> {
  const out = facts.flat(f, { maxLen: CM_MAX, history: false, skip: facts.OWN_FIELDS });
  const h = (f ?? {})[HISTORY];
  if (Array.isArray(h)) {
    const lines = h.filter((x): x is string => typeof x === "string" && !/[\n\r]/.test(x));
    while (lines.length && enc.encode(lines.join(HISTORY_SEP)).length > CM_MAX) lines.shift();
    if (lines.length) out[HISTORY] = lines.join(HISTORY_SEP);
  }
  return out;
}

function parseBody(raw: Uint8Array, ok: boolean): any {
  if (!raw.length) return null;
  try {
    return JSON.parse(new TextDecoder().decode(raw));
  } catch {
    if (!ok) return null;
    throw new StoreError("unexpected output from the server (not JSON)", { kind: "error" });
  }
}

/** vault.http_json: (status, json). Throws StoreError(timeout/unavailable) on network errors. Never follows
 * redirects (`redirect: "manual"`; a 3xx comes back as its status, which callers treat as an error). */
export async function httpJson(
  fetchFn: typeof fetch,
  method: string,
  url: string,
  headers: Record<string, string>,
  body: unknown = null,
  o: HttpOpts = {},
): Promise<[number, any]> {
  const data = body === null || body === undefined
    ? null
    : body instanceof Uint8Array
    ? body
    : enc.encode(pyDumps(body));
  const timeout = o.timeout ?? 15;
  const signal = AbortSignal.timeout(timeout * 1000);
  const timedOut = (e: unknown) =>
    signal.aborted || (e as Error)?.name === "TimeoutError" || /timed out/i.test(String((e as Error)?.message ?? e));
  try {
    const r = await fetchFn(url, {
      method,
      headers: { ...headers, "Content-Type": "application/json" },
      body: data as BodyInit | null,
      redirect: "manual",
      signal,
    });
    const raw = new Uint8Array(await r.arrayBuffer());
    return [r.status, parseBody(raw, r.status >= 200 && r.status < 300)];
  } catch (e) {
    if (e instanceof StoreError) throw e;
    if (timedOut(e)) throw new StoreError("request timed out", { kind: "timeout" });
    const reason = (e as Error)?.message ?? String(e);
    throw new StoreError(redact(`can't reach the server (${reason})`, o.secrets ?? []).slice(0, 200), {
      kind: "unavailable",
    });
  }
}

export class VaultStore extends Store {
  static override storeName = "vault";
  static override title = "HashiCorp Vault / OpenBao (KV v2)";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override authEnv = ["VAULT_TOKEN", "VAULT_ADDR", "VAULT_NAMESPACE", "BAO_TOKEN", "BAO_ADDR"];
  static override verifiedDocs = true;
  static override docs = "https://developer.hashicorp.com/vault/api-docs/secret/kv/kv-v2";
  static override options: Record<string, OptionSpec> = {
    addr: ["url", ["global"]],
    mount: ["name", ["global", "project", "inline"]],
    prefix: ["name", ["global"]],
    namespace: ["item", ["global"]],
  };
  static override installHint = "set VAULT_ADDR (or stores.vault.addr) and VAULT_TOKEN";
  static override loginHint = "run `vault login` and export VAULT_TOKEN (list it in stores.vault.forward_env)";
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "apps reading Vault at start need a restart";

  http: HttpFn;

  constructor(opts: Record<string, any> | null = null, init: StoreInit & { http?: HttpFn } = {}) {
    super(opts, init);
    this.http = init.http ?? ((m, u, h, b, o) => httpJson(this.fetchFn, m, u, h, b, o));
  }

  addr(): string | null {
    const a = this.opts.addr || this.env.VAULT_ADDR || this.env.BAO_ADDR;
    if (!a) return null;
    try {
      return checkAddr(a);
    } catch (e) {
      if (e instanceof ConfigError) throw new StoreError(`vault: ${e.message}`, { kind: "invalid" });
      throw e;
    }
  }

  token(): string | undefined {
    return this.env.VAULT_TOKEN || this.env.BAO_TOKEN || undefined;
  }

  mount(): string {
    return this.opt("mount") || "secret";
  }

  prefix(): string {
    return this.opt("prefix") || STORED_NAME;
  }

  async call(method: string, path: string, body: unknown = null, secrets: Secret[] = [], addr: string | null = null) {
    const a = addr || this.addr();
    const tok = this.token();
    if (!a || !tok) throw new StoreError("vault: no address or token", { kind: "not_ready", fix: this.cls.loginHint });
    const h: Record<string, string> = { "X-Vault-Token": tok };
    const ns = this.opts.namespace || this.env.VAULT_NAMESPACE;
    if (ns) h["X-Vault-Namespace"] = validate("item", ns)!;
    const [code, d] = await this.http(method, `${a}/v1/${path}`, h, body, {
      secrets: [...secrets, new Secret(tok)],
      timeout: this.timeout,
    });
    if (code === 404) throw new StoreError("vault: not found", { kind: "not_found" });
    if (code === 401 || code === 403) {
      // Vault answers 403 both for a token it doesn't know (expired, revoked) and for a policy that doesn't allow the
      // path. Every live token may look itself up (the default policy), so a 403 there, or Vault naming the token
      // invalid, is the token; a 403 elsewhere after the token looked fine is the policy.
      const errs = (Array.isArray(get(d, "errors")) ? get(d, "errors") : []).map(String).join(" ").toLowerCase();
      if (path === "auth/token/lookup-self" || /invalid token|token is expired|bad token/.test(errs)) {
        throw new StoreError("vault: permission denied: the token is expired, revoked or not valid here", {
          kind: "denied",
          fix: this.cls.loginHint,
        });
      }
      const where = path.split("/").slice(0, 3).join("/");
      throw new StoreError(`vault: permission denied by the token's policy on ${where}`, {
        kind: "denied",
        fix:
          `ask for a policy allowing create, read, update, delete and list on ${this.mount()}/data/${this.prefix()}/* ` +
          `and ${this.mount()}/metadata/${this.prefix()}/*; if the token may have expired, ${this.cls.loginHint}`,
      });
    }
    if (code === 503) {
      throw new StoreError("vault: sealed or unavailable", {
        kind: "not_ready",
        fix: "unseal it: `vault operator unseal`",
      });
    }
    if (code >= 300 && code < 400) { // redirects are never followed (the token would go along)
      throw new StoreError(`vault: HTTP ${code} redirect (a standby node?)`, {
        kind: "unreachable",
        fix: "point stores.vault.addr at the active node (or enable request forwarding)",
      });
    }
    if (code >= 300) {
      // Vault's own one-line reason (never a secret: it is redacted anyway), e.g. "check-and-set parameter required"
      const why = redact(String(get(d, "errors")?.[0] ?? "").split(/\r?\n/).find((l: string) => l.trim()) ?? "", [
        ...secrets,
        new Secret(tok),
      ]).trim().slice(0, 160);
      throw new StoreError(`vault: HTTP ${code}${why ? ` (${why})` : ""}`, { kind: "error" });
    }
    return or(d, {});
  }

  override async status(): Promise<StoreStatus> {
    if (!this.addr()) return new StoreStatus(false, false, "no Vault address", "set stores.vault.addr (or VAULT_ADDR)");
    if (!this.token()) return new StoreStatus(true, false, "no token", this.cls.loginHint);
    try {
      await this.call("GET", "auth/token/lookup-self");
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, e.message, e.fix || this.cls.loginHint);
    }
    const bad = await this.mountProblem();
    if (bad) return bad;
    return new StoreStatus(true, true, `token ok; ${this.mount()}/${this.prefix()}/`);
  }

  private notV2(): StoreStatus {
    const m = this.mount();
    return new StoreStatus(
      true,
      false,
      `vault: ${m}/ isn't a KV version 2 secrets engine`,
      `set stores.vault.mount to a KV v2 mount, or upgrade this one: \`vault kv enable-versioning ${m}/\``,
    );
  }

  /** null when the mount is a KV v2 engine this token can see (the check the `vault kv` commands make first), else
   * why not. A KV v1 mount would take our /data/ and /metadata/ writes as two ordinary secrets, and a delete would
   * then leave the value behind. */
  private async mountProblem(): Promise<StoreStatus | null> {
    const m = this.mount();
    let d: any;
    try {
      d = await this.call("GET", `sys/internal/ui/mounts/${m}`);
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      if (e.kind !== "denied" && e.kind !== "not_found") return new StoreStatus(true, false, e.message, e.fix);
      return new StoreStatus(
        true,
        false,
        `vault: no secrets engine at ${m}/ (or the token's policy has no access to it)`,
        `set stores.vault.mount to your KV v2 mount (see \`vault secrets list\`), or enable one: ` +
          `\`vault secrets enable -path=${m} kv-v2\``,
      );
    }
    const data = or(get(d, "data"), {});
    if (get(data, "type") !== "kv" || String(get(or(get(data, "options"), {}), "version")) !== "2") return this.notV2();
    return null;
  }

  private path(site: string, kid: string, prefix = this.prefix()): string {
    return `${prefix}/${validate("site", site)}/${validate("key_id", kid)}`;
  }

  private host(): string {
    return urlsplit(this.addr() ?? "").netloc;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const p = this.path(ctx.site, ctx.key_id);
    const meta: Record<string, string> = { managed_by: MARKER, [FIELD_ID]: ctx.key_id, [FIELD_SITE]: ctx.site };
    const body = enc.encode(pyDumps({ data: { value: secret.revealStr(), ...meta } }));
    let w: any;
    try {
      w = await this.call("POST", `${this.mount()}/data/${p}`, body, [secret]);
    } catch (e) {
      if (!(e instanceof StoreError) || !/check-and-set/.test(e.message)) throw e;
      // a mount (or this path) with cas_required: the write must say which version it replaces (0: a new secret)
      let cur = 0;
      try {
        const m = await this.call("GET", `${this.mount()}/metadata/${p}`);
        cur = Number(get(or(get(m, "data"), {}), "current_version")) || 0;
      } catch (e2) {
        if (!(e2 instanceof StoreError && e2.kind === "not_found")) throw e2;
      }
      const withCas = enc.encode(pyDumps({ options: { cas: cur }, data: { value: secret.revealStr(), ...meta } }));
      w = await this.call("POST", `${this.mount()}/data/${p}`, withCas, [secret]);
    }
    if (typeof get(or(get(w, "data"), {}), "version") !== "number") {
      // KV v2 answers with the new version. No version: a KV v1 mount just kept our body as an ordinary secret at
      // data/<path>; take that one back (a v1 delete of the path we wrote) and stop.
      await this.call("DELETE", `${this.mount()}/data/${p}`).catch(() => {});
      const st = this.notV2();
      throw new StoreError(st.detail, { kind: "not_ready", fix: st.fix });
    }
    if (ctx.meta && ctx.meta.length <= 512) meta[FIELD_PERMS] = ctx.meta; // custom_metadata values: up to 512 bytes
    Object.assign(meta, cmFacts(ctx.facts));
    await this.call("POST", `${this.mount()}/metadata/${p}`, { custom_metadata: meta });
    return pointer(this.name, `${this.mount()}/${p}`, { addr: this.host(), mount: this.mount() });
  }

  private parse(ptr: Pointer): [string, string] {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    if (urlsplit(this.addr() || "").netloc !== sc.addr) {
      throw new StoreError("vault: this key was stored on a different Vault address", { kind: "unreachable" });
    }
    const loc = String(ptr.loc), i = loc.indexOf("/");
    const [mount, rest] = i < 0 ? [loc, ""] : [loc.slice(0, i), loc.slice(i + 1)];
    const parts = rest.split("/");
    if (parts.length !== 3 || !valid("site", parts[1]) || !valid("key_id", parts[2])) {
      throw new StoreError("vault: malformed pointer", { kind: "invalid" });
    }
    return [validate("name", mount)!, rest];
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const [mount, rest] = this.parse(ptr);
    const d = await this.call("GET", `${mount}/data/${rest}`);
    const v = get(or(get(or(get(d, "data"), {}), "data"), {}), "value");
    if (!v) throw new StoreError("vault: no value", { kind: "not_found" });
    return new Secret(v);
  }

  override async find(q: Query): Promise<Pointer[]> {
    // no prefix option: the default and the pre-rename defaults (keystand/, keyrack/, keygal/)
    const prefixes = this.opt("prefix") ? [this.opt("prefix") as string] : [...STORED_NAMES];
    const out: Pointer[] = [];
    for (const prefix of prefixes) {
      let d: any;
      try {
        d = await this.call("GET", `${this.mount()}/metadata/${prefix}/${q.site}/?list=true`);
      } catch (e) {
        if (e instanceof StoreError && e.kind === "not_found") continue;
        throw e;
      }
      const keys = or(get(or(get(d, "data"), {}), "keys"), []) as unknown[];
      for (const k of keys.filter((k) => valid("key_id", k))) {
        out.push(
          pointer(this.name, `${this.mount()}/${this.path(q.site, k as string, prefix)}`, {
            addr: this.host(),
            mount: this.mount(),
          }, {
            key_id: k,
          }),
        );
      }
    }
    return out;
  }

  override async meta(ptr: Pointer): Promise<string | null> {
    const [mount, rest] = this.parse(ptr);
    const d = await this.call("GET", `${mount}/metadata/${rest}`);
    const cm = or(get(or(get(d, "data"), {}), "custom_metadata"), {});
    return fieldOf((n) => get(cm, n), "perms");
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const [mount, rest] = this.parse(ptr);
    let d: any;
    try {
      d = await this.call("GET", `${mount}/metadata/${rest}`);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    const cm = or(get(or(get(d, "data"), {}), "custom_metadata"), {});
    if (!isMarker(get(cm, "managed_by")) || fieldOf((n) => get(cm, n), "id") !== ctx.key_id) {
      throw new StoreError("vault: secret isn't Keystand's (metadata mismatch); left alone", { kind: "refused" });
    }
    await this.call("DELETE", `${mount}/metadata/${rest}`);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Vault: ${scopeOf(ptr).addr} ${ptr.loc}`;
  }

  // ---- key facts: custom_metadata (values up to 512 bytes) ----
  static override factsOnCreate = true;
  static override markerItem = true;

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    const [mount, rest] = this.parse(ptr);
    const cm = or(get(or(get(await this.call("GET", `${mount}/metadata/${rest}`), "data"), {}), "custom_metadata"), {});
    const d = await this.call("GET", `${mount}/data/${rest}`);
    const v = new Secret(or(get(or(get(or(get(d, "data"), {}), "data"), {}), "value"), ""));
    if (
      !isMarker(get(cm, "managed_by")) || fieldOf((n) => get(cm, n), "id") !== ctx.key_id ||
      !(await Store.matches(v, ctx.sha256))
    ) {
      throw new StoreError("vault: secret isn't Keystand's (metadata/value mismatch); facts not written", {
        kind: "refused",
      });
    }
    const keep: Record<string, any> = {};
    for (const [k, x] of Object.entries(cm)) {
      if (!(facts.isFactField(k) && !facts.OWN_FIELDS.includes(k))) keep[k] = x;
    }
    // custom_metadata on this endpoint replaces the whole map, so the marker and id are sent again
    Object.assign(keep, cmFacts(f));
    await this.call("POST", `${mount}/metadata/${rest}`, { custom_metadata: keep }, [v]);
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    const [mount, rest] = this.parse(ptr);
    const cm = or(get(or(get(await this.call("GET", `${mount}/metadata/${rest}`), "data"), {}), "custom_metadata"), {});
    if (!isMarker(get(cm, "managed_by"))) return null;
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(cm)) if (facts.isFactField(k) && typeof x === "string") out[k] = x;
    if (typeof out[HISTORY] === "string") out[HISTORY] = out[HISTORY].split(HISTORY_SEP).join("\n");
    return out;
  }

  override async findAll(): Promise<Pointer[]> {
    const prefixes = this.opt("prefix") ? [this.opt("prefix") as string] : [...STORED_NAMES];
    const out: Pointer[] = [];
    for (const prefix of prefixes) {
      let d: any;
      try {
        d = await this.call("GET", `${this.mount()}/metadata/${prefix}/?list=true`);
      } catch (e) {
        if (e instanceof StoreError && e.kind === "not_found") continue;
        throw e;
      }
      const sites = (or(get(or(get(d, "data"), {}), "keys"), []) as unknown[])
        .filter((x): x is string => typeof x === "string").map((x) => x.replace(/\/+$/, "")); // folders end in "/"
      for (const site of sites) {
        if (!valid("site", site)) continue;
        const dd = await this.call("GET", `${this.mount()}/metadata/${prefix}/${site}/?list=true`);
        for (const k of or(get(or(get(dd, "data"), {}), "keys"), []) as unknown[]) {
          if (!valid("key_id", k)) continue;
          out.push(pointer(this.name, `${this.mount()}/${this.path(site, k as string, prefix)}`, {
            addr: this.host(),
            mount: this.mount(),
          }, { key_id: k, site }));
        }
      }
    }
    return out;
  }
}

export const STORES = [VaultStore];
