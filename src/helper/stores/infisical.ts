// Infisical over its REST API v4 (kgstores/infisical.py; the CLI only takes a value from argv or a file path).
//   POST   /api/v4/secrets/{name}  {projectId, environment, secretPath, secretValue, secretComment, secretMetadata}
//   PATCH  /api/v4/secrets/{name}  (same body; update)
//   GET    /api/v4/secrets/{name}?projectId&environment&secretPath&viewSecretValue=true -> secret.secretValue
//   GET    /api/v4/secrets?projectId&environment&secretPath&viewSecretValue=false&metadataFilter=key=K,value=V
//   DELETE /api/v4/secrets/{name}  (JSON body: projectId, environment, secretPath, type)
// Auth: Authorization: Bearer $INFISICAL_TOKEN. The secret is named after the env var; secretMetadata carries
// managed_by / keystand_id / keystand_site (secrets from before the rename carry keygal / keygal_id / keygal_site:
// still found, read and deleted).
import { ConfigError } from "../../core/config.ts";
import {
  Caps,
  FIELD_ID,
  FIELD_PERMS,
  FIELD_SITE,
  fieldNames,
  fieldOf,
  isMarker,
  type KeyCtx,
  MARKER,
  type OptionSpec,
  type Owner,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  StoreError,
  type StoreInit,
  StoreStatus,
  valid,
  validate,
} from "./base.ts";
import { checkAddr, type HttpFn, httpJson } from "./vault.ts";
import { redact } from "./runner.ts";
import { get, isObj, lastPart, or, pyDumps, scopeOf, urlencode } from "./_py.ts";
import * as facts from "../../core/facts.ts";

/** Infisical Cloud US, the default; EU (https://eu.infisical.com) or a self-hosted instance is the global
 * `stores.infisical.domain`. Both cloud hosts are in the compiled network allowlist (src/permissions.ts
 * INFISICAL_CLOUD_HOSTS); a self-hosted one needs a local build. */
export const INFISICAL_DEFAULT = "https://app.infisical.com";

const stripSlashes = (s: string) => s.replace(/^\/+/, "").replace(/\/+$/, "");

export class InfisicalStore extends Store {
  static override storeName = "infisical";
  static override title = "Infisical";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override authEnv = ["INFISICAL_TOKEN", "INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN"];
  static override verifiedDocs = true;
  static override docs = "https://infisical.com/docs/api-reference/endpoints/secrets/create";
  static override options: Record<string, OptionSpec> = {
    domain: ["url", ["global"]],
    project_id: ["opaque", ["global", "project", "inline"]],
    environment: ["name", ["global", "project", "inline"]],
    path: ["item", ["global", "project"]],
  };
  static override installHint = "set stores.infisical.project_id/environment and INFISICAL_TOKEN (machine identity)";
  static override loginHint = "Keystand doesn't use a plain `infisical login`: export INFISICAL_TOKEN (the access " +
    "token of a machine identity with write access on the environment) and list it in stores.infisical.forward_env";
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "`infisical run` picks it up on the next start";

  http: HttpFn;

  constructor(opts: Record<string, any> | null = null, init: StoreInit & { http?: HttpFn } = {}) {
    super(opts, init);
    this.http = init.http ?? ((m, u, h, b, o) => httpJson(this.fetchFn, m, u, h, b, o));
  }

  base(): string {
    try {
      return checkAddr(this.opts.domain || INFISICAL_DEFAULT);
    } catch (e) {
      if (e instanceof ConfigError) throw new StoreError(`infisical: ${e.message}`, { kind: "invalid" });
      throw e;
    }
  }

  token(): string | undefined {
    return this.env.INFISICAL_TOKEN || this.env.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN || undefined;
  }

  scope(): { projectId: string; environment: string; secretPath: string } {
    const pid = this.opt("project_id"), env = this.opt("environment");
    if (!pid || !env) {
      throw new StoreError("infisical: set stores.infisical.project_id and .environment", { kind: "invalid" });
    }
    // pointers record secretPath ("/" at the root) and Flow feeds it back as the `path` option, so normalise before
    // validating (found live: "/" failed the item check and broke find/read/delete)
    const raw = this.opts.path || "";
    const path = typeof raw === "string" ? stripSlashes(raw) : raw;
    return { projectId: pid, environment: env, secretPath: "/" + (path ? validate("item", path) : "") };
  }

  async call(
    method: string,
    path: string,
    body: unknown = null,
    query: Record<string, unknown> | null = null,
    secrets: Secret[] = [],
  ) {
    const tok = this.token();
    if (!tok) throw new StoreError("infisical: no token", { kind: "not_ready", fix: this.cls.loginHint });
    const url = `${this.base()}${path}` + (query && Object.keys(query).length ? "?" + urlencode(query) : "");
    const [code, d] = await this.http(method, url, { Authorization: `Bearer ${tok}` }, body, {
      secrets: [...secrets, new Secret(tok)],
      timeout: this.timeout,
    });
    if (code === 404) throw new StoreError("infisical: not found", { kind: "not_found" });
    if (code === 401 || code === 403) {
      throw new StoreError("infisical: permission denied", { kind: "denied", fix: this.cls.loginHint });
    }
    if (code >= 300) {
      // Infisical's own reason: {"statusCode","error","message"}; message may be an array of field errors
      const m = get(d, "message");
      const why = redact(String(Array.isArray(m) ? get(m[0], "message") ?? m[0] : m ?? "").split(/\r?\n/)[0], [
        ...secrets,
        new Secret(tok),
      ]).trim().slice(0, 160);
      throw new StoreError(`infisical: HTTP ${code}${why ? ` (${why})` : ""}`, {
        kind: [400, 409, 422].includes(code) ? "conflict" : "error",
      });
    }
    return or(d, {});
  }

  /** The honest not-ready text: Keystand doesn't use a plain `infisical login` (a user session has the user's full
   * reach and is short-lived); it needs a machine identity scoped to write in one environment. */
  needIdentity(): string {
    const env = this.opt("environment") || "the environment";
    return `Keystand doesn't use a plain \`infisical login\`; it needs a machine identity with write access on ${env}: ` +
      "export its access token as INFISICAL_TOKEN and list it in stores.infisical.forward_env";
  }

  override async status(): Promise<StoreStatus> {
    if (!this.token()) return new StoreStatus(true, false, "no machine-identity token", this.needIdentity());
    try {
      await this.call("GET", "/api/v4/secrets", null, { ...this.scope(), viewSecretValue: "false" });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      if (e.kind === "not_found") { // live: a secretPath whose folders don't exist yet is a 404
        const sc = this.scope();
        return new StoreStatus(
          true,
          false,
          `infisical: no folder ${sc.secretPath} in ${sc.environment} (or no such project)`,
          `create the folder ${sc.secretPath} in Infisical, or change stores.infisical.path`,
        );
      }
      return new StoreStatus(
        true,
        false,
        e.message,
        e.kind === "denied" ? this.needIdentity() : e.fix || this.cls.loginHint,
      );
    }
    return new StoreStatus(true, true, `token ok; ${this.opt("environment")}`);
  }

  /** The ledger copies at exactly this project/environment/path and name. */
  private mine(owners: Owner[], variable: string): Owner[] {
    const sc = this.scope();
    return owners.filter((o) =>
      o.loc === `infisical:${sc.projectId}/${sc.environment}/${variable}` &&
      "/" + stripSlashes(String(o.scope?.path ?? "/")) === "/" + stripSlashes(sc.secretPath)
    );
  }

  /** Whether the secret now at `variable` may be replaced: our marker with one of `ids`, or (read only when the ledger
   * has a copy there) a value that hashes to one of `shas`. null when there is no secret at that name. */
  private async replaceableAt(variable: string, ids: string[], shas: string[]): Promise<boolean | null> {
    const sc = this.scope();
    let s: any;
    try { // names and metadata only: no value leaves Infisical here
      s = or(
        get(await this.call("GET", `/api/v4/secrets/${variable}`, null, { ...sc, viewSecretValue: "false" }), "secret"),
        {},
      );
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return null;
      throw e;
    }
    const m = InfisicalStore.metaOf(s);
    if (isMarker(m.managed_by) && ids.includes(fieldOf((n) => m[n], "id") ?? "")) return true;
    if (!shas.length) return false;
    const v = get(
      get(await this.call("GET", `/api/v4/secrets/${variable}`, null, { ...sc, viewSecretValue: "true" }), "secret"),
      "secretValue",
    );
    if (!v) return false;
    const h = await new Secret(v).sha256();
    return shas.includes(h);
  }

  // Check-then-write leaves a short window (another writer between this and the POST); store() checks again.
  override async nameTaken(variable: string, owners: Owner[]): Promise<string | null> {
    const mine = this.mine(owners, variable);
    const ok = await this.replaceableAt(variable, mine.map((o) => o.key_id), mine.map((o) => o.sha256));
    if (ok !== false) return null;
    const sc = this.scope();
    return `Infisical ${sc.environment}${sc.secretPath === "/" ? "" : " " + sc.secretPath} ${variable}`;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const sc = this.scope();
    const meta = [
      { key: "managed_by", value: MARKER },
      { key: FIELD_ID, value: ctx.key_id },
      { key: FIELD_SITE, value: ctx.site },
      ...(ctx.meta ? [{ key: FIELD_PERMS, value: ctx.meta }] : []),
      ...Object.entries(facts.flat(ctx.facts, { skip: facts.OWN_FIELDS })).map(([k, v]) => ({ key: k, value: v })),
    ];
    const body = new TextEncoder().encode(pyDumps({
      ...sc,
      secretValue: secret.revealStr(),
      secretComment: "Managed by Keystand",
      secretMetadata: meta,
      type: "shared",
    }));
    let d: any;
    try {
      d = await this.call("POST", `/api/v4/secrets/${ctx.var}`, body, null, [secret]);
    } catch (e) {
      // a name that is taken answers 400 "Secret already exist"; any other 400 (a bad name or value) is not an update
      if (!(e instanceof StoreError) || e.kind !== "conflict" || !/already exist/i.test(e.message)) throw e;
      // replace only our own: this key, or a ledger copy at this very name (marker and id, or its value's hash)
      const mine = this.mine(ctx.owners, ctx.var);
      const ok = await this.replaceableAt(
        ctx.var,
        [ctx.key_id, ...mine.map((o) => o.key_id)],
        [ctx.sha256, ...mine.map((o) => o.sha256)],
      );
      if (ok === false) {
        throw new StoreError(
          `infisical: ${sc.environment} already has ${ctx.var}, and it isn't a Keystand key; left alone`,
          {
            kind: "refused",
            fix: `use another --var, delete ${ctx.var} in Infisical yourself, or record it with keystand import`,
          },
        );
      }
      d = await this.call("PATCH", `/api/v4/secrets/${ctx.var}`, body, null, [secret]);
    }
    if (isObj(d) && "approval" in d && !("secret" in d)) {
      throw new StoreError("infisical: the change needs approval in Infisical first", { kind: "conflict" });
    }
    return pointer(this.name, `infisical:${sc.projectId}/${sc.environment}/${ctx.var}`, {
      project_id: sc.projectId,
      environment: sc.environment,
      path: sc.secretPath,
    });
  }

  private parse(ptr: Pointer): [Record<string, string>, string] {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const q = {
      projectId: validate("opaque", sc.project_id)!,
      environment: validate("name", sc.environment)!,
      secretPath: sc.path || "/",
    };
    if (q.secretPath !== "/") validate("item", stripSlashes(q.secretPath));
    return [q, validate("var", lastPart(String(ptr.loc), "/"))!];
  }

  private async getSecret(ptr: Pointer): Promise<any> {
    const [q, variable] = this.parse(ptr);
    return or(
      get(await this.call("GET", `/api/v4/secrets/${variable}`, null, { ...q, viewSecretValue: "true" }), "secret"),
      {},
    );
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const v = get(await this.getSecret(ptr), "secretValue");
    if (!v) throw new StoreError("infisical: no value", { kind: "not_found" });
    return new Secret(v);
  }

  static metaOf(s: unknown): Record<string, any> {
    const out: Record<string, any> = {};
    for (const m of or(get(s, "secretMetadata"), []) as unknown[]) if (isObj(m)) out[m.key] = m.value;
    return out;
  }

  override async find(q: Query): Promise<Pointer[]> {
    const sc = this.scope();
    const out: Pointer[] = [], seen = new Set<string>();
    for (const siteField of fieldNames("site")) {
      const d = await this.call("GET", "/api/v4/secrets", null, {
        ...sc,
        viewSecretValue: "false",
        metadataFilter: `key=${siteField},value=${q.site}`,
      });
      for (const s of or(get(d, "secrets"), []) as unknown[]) {
        const m = InfisicalStore.metaOf(s);
        const key = get(s, "secretKey");
        if (isMarker(m.managed_by) && m[siteField] === q.site && key && !seen.has(key)) {
          seen.add(key);
          out.push(
            pointer(
              this.name,
              `infisical:${sc.projectId}/${sc.environment}/${validate("var", key)}`,
              { project_id: sc.projectId, environment: sc.environment, path: sc.secretPath },
              { key_id: fieldOf((n) => m[n], "id") },
            ),
          );
        }
      }
    }
    return out;
  }

  override async meta(ptr: Pointer): Promise<string | null> {
    const m = InfisicalStore.metaOf(await this.getSecret(ptr));
    return fieldOf((n) => m[n], "perms");
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const [q, variable] = this.parse(ptr);
    let s: any;
    try {
      s = await this.getSecret(ptr);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    const m = InfisicalStore.metaOf(s);
    if (!isMarker(m.managed_by) || fieldOf((n) => m[n], "id") !== ctx.key_id) return "left_alone"; // holds something else now
    const d = await this.call("DELETE", `/api/v4/secrets/${variable}`, { ...q, type: "shared" });
    if (isObj(d) && "approval" in d && !("secret" in d)) { // secret protection: the delete is only requested
      throw new StoreError("infisical: the delete needs approval in Infisical first", { kind: "conflict" });
    }
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Infisical: ${scopeOf(ptr).environment} ${lastPart(String(ptr.loc), "/")}`;
  }

  // ---- key facts: secretMetadata (no minting-marker item: secrets are named after the env var) ----
  static override factsOnCreate = true;

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    const [q, variable] = this.parse(ptr);
    const s = await this.getSecret(ptr);
    const m = InfisicalStore.metaOf(s);
    const v = new Secret(or(get(s, "secretValue"), ""));
    if (!isMarker(m.managed_by) || fieldOf((n) => m[n], "id") !== ctx.key_id || !(await Store.matches(v, ctx.sha256))) {
      throw new StoreError("infisical: secret isn't Keystand's (metadata/value mismatch); facts not written", {
        kind: "refused",
      });
    }
    const keep = (or(get(s, "secretMetadata"), []) as unknown[]).filter((x): x is Record<string, any> =>
      isObj(x) && !(facts.isFactField(x.key) && !facts.OWN_FIELDS.includes(x.key))
    );
    const meta = [
      ...keep.map((x) => ({ key: get(x, "key") ?? null, value: get(x, "value") ?? null })),
      ...Object.entries(facts.flat(f, { skip: facts.OWN_FIELDS })).map(([k, x]) => ({ key: k, value: x })),
    ];
    // PATCH without secretValue: only the metadata changes
    const body = new TextEncoder().encode(pyDumps({ ...q, secretMetadata: meta, type: "shared" }));
    const d = await this.call("PATCH", `/api/v4/secrets/${variable}`, body, null, [v]);
    if (isObj(d) && "approval" in d && !("secret" in d)) {
      throw new StoreError("infisical: the change needs approval in Infisical first", { kind: "conflict" });
    }
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    const m = InfisicalStore.metaOf(await this.getSecret(ptr));
    if (!isMarker(m.managed_by)) return null;
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(m)) if (facts.isFactField(k) && typeof x === "string") out[k] = x;
    return out;
  }

  override async findAll(): Promise<Pointer[]> {
    const sc = this.scope();
    const out: Pointer[] = [], seen = new Set<string>();
    const d = await this.call("GET", "/api/v4/secrets", null, {
      ...sc,
      viewSecretValue: "false",
      metadataFilter: `key=managed_by,value=${MARKER}`,
    });
    for (const s of or(get(d, "secrets"), []) as unknown[]) {
      const m = InfisicalStore.metaOf(s);
      const kid = fieldOf((n) => m[n], "id"), site = fieldOf((n) => m[n], "site");
      const key = get(s, "secretKey");
      if (isMarker(m.managed_by) && key && !seen.has(key) && valid("key_id", kid ?? "") && valid("site", site ?? "")) {
        seen.add(key);
        out.push(pointer(
          this.name,
          `infisical:${sc.projectId}/${sc.environment}/${validate("var", key)}`,
          { project_id: sc.projectId, environment: sc.environment, path: sc.secretPath },
          { key_id: kid, site },
        ));
      }
    }
    return out;
  }
}

export const STORES = [InfisicalStore];
