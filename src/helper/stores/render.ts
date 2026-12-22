// Render service environment variables over Render's REST API (kgstores/render.py; experimental: written from the
// API reference, not run live). The `render` CLI has no command for a service's env vars.
// GET /v1/services/{id}/env-vars -> [{envVar: {key, value}, cursor}]; PUT /v1/services/{id}/env-vars/{key}
// {"value": ...} (value in the HTTPS body, never a URL); DELETE /v1/services/{id}/env-vars/{key}.
// Token: RENDER_API_KEY. Service id: option `service_id`. A new value takes effect on the next deploy.
import { ConfigError } from "../../core/config.ts";
import {
  Caps,
  type HeldRow,
  type KeyCtx,
  type OptionSpec,
  type Pointer,
  pointer,
  Secret,
  Store,
  StoreError,
  type StoreInit,
  StoreStatus,
  validate,
} from "./base.ts";
import { checkAddr, type HttpFn, httpJson } from "./vault.ts";
import { get, isObj, lastPart, quote, scopeOf } from "./_py.ts";

export const API = "https://api.render.com";

export class RenderStore extends Store {
  static override storeName = "render";
  static override title = "Render env var";
  static override caps = new Caps({ read: true, find: false, delete: true, scoped_to_project: true });
  static override authEnv = ["RENDER_API_KEY"];
  static override verifiedDocs = false;
  static override experimental = true;
  static override docs = "https://api-docs.render.com/reference/update-env-var";
  static override options: Record<string, OptionSpec> = {
    service_id: ["name", ["global", "project", "inline"]],
    api: ["url", ["global"]],
  };
  static override installHint = "create an API key in the Render dashboard and export RENDER_API_KEY";
  static override loginHint = "export RENDER_API_KEY (and list it in stores.render.forward_env)";
  static override detectRules = [{ file: "render.yaml", why: "render.yaml", opts: {} }];
  static override listBy = "value" as const;
  static override after = "redeploy" as const;
  static override afterNote = "the service gets the value on its next deploy";

  http: HttpFn;

  constructor(opts: Record<string, any> | null = null, init: StoreInit & { http?: HttpFn } = {}) {
    super(opts, init);
    this.http = init.http ?? ((m, u, h, b, o) => httpJson(this.fetchFn, m, u, h, b, o));
  }

  private api(): string {
    try {
      return checkAddr(this.opts.api || API);
    } catch (e) {
      if (e instanceof ConfigError) throw new StoreError(`render: ${e.message}`, { kind: "invalid" });
      throw e;
    }
  }

  private svc(sid: unknown = null): string {
    const s = sid || this.opt("service_id");
    if (!s) throw new StoreError("render: set the service (--to render:service_id=srv-...)", { kind: "invalid" });
    return validate("name", s)!;
  }

  private async call(method: string, path: string, body: unknown = null, secrets: Secret[] = []): Promise<any> {
    const tok = this.env.RENDER_API_KEY;
    if (!tok) throw new StoreError("render: no RENDER_API_KEY", { kind: "not_ready", fix: this.cls.loginHint });
    const [code, d] = await this.http(
      method,
      `${this.api()}/v1/${path}`,
      { Authorization: `Bearer ${tok}`, Accept: "application/json" },
      body,
      { secrets: [...secrets, new Secret(tok)], timeout: this.timeout },
    );
    if (code === 404) throw new StoreError("render: not found", { kind: "not_found" });
    if (code === 401 || code === 403) {
      throw new StoreError("render: permission denied", { kind: "denied", fix: this.cls.loginHint });
    }
    if (code >= 300) throw new StoreError(`render: HTTP ${code}`, { kind: "error" });
    return d;
  }

  override async status(): Promise<StoreStatus> {
    if (!this.env.RENDER_API_KEY) return new StoreStatus(false, false, "no RENDER_API_KEY", this.cls.loginHint);
    try {
      await this.call("GET", "owners?limit=1");
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, e.message, e.fix || this.cls.loginHint);
    }
    return new StoreStatus(true, true, "API key works");
  }

  private async values(sid: unknown = null): Promise<Map<string, any>> {
    const d = (await this.call("GET", `services/${this.svc(sid)}/env-vars?limit=100`)) || [];
    const out = new Map<string, any>();
    for (const row of Array.isArray(d) ? d : []) {
      const ev = get(row, "envVar") || row;
      if (isObj(ev) && typeof ev.key === "string") out.set(ev.key, ev.value ?? null);
    }
    return out;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const sid = this.svc();
    await this.call("PUT", `services/${sid}/env-vars/${quote(ctx.var)}`, { value: secret.revealStr() }, [secret]);
    return pointer(this.name, `render:${sid}:${ctx.var}`, { service_id: sid });
  }

  private parse(ptr: Pointer): [unknown, string] {
    this.checkPointer(ptr);
    return [scopeOf(ptr).service_id, validate("var", lastPart(String(ptr.loc), ":"))!];
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const [sid, variable] = this.parse(ptr);
    const v = (await this.values(sid)).get(variable);
    if (typeof v !== "string") throw new StoreError("render: env var not found", { kind: "not_found" });
    return new Secret(v);
  }

  override async delete(ptr: Pointer, ctx: KeyCtx | null): Promise<string> {
    const [sid, variable] = this.parse(ptr);
    const v = (await this.values(sid)).get(variable);
    if (v === null || v === undefined) return "absent";
    if (ctx && typeof v === "string" && (await new Secret(v).sha256()) !== ctx.sha256) return "left_alone";
    await this.call("DELETE", `services/${this.svc(sid)}/env-vars/${quote(variable)}`);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Render service ${scopeOf(ptr).service_id}: ${lastPart(String(ptr.loc), ":")}`;
  }

  override async listHeld(): Promise<HeldRow[]> {
    return [...(await this.values()).keys()].map((name) => ({ name }));
  }

  override async heldSecret(row: HeldRow): Promise<Secret> {
    const v = (await this.values()).get(row.name);
    if (typeof v !== "string") throw new StoreError("render: not found", { kind: "not_found" });
    return new Secret(v);
  }

  override afterCommand(ptr: Pointer | null = null): string {
    const sid = scopeOf(ptr).service_id || this.opt("service_id");
    return `trigger a deploy of ${sid || "<service>"} in the Render dashboard ` +
      `(or POST /v1/services/${sid || "<id>"}/deploys)`;
  }
}

export const STORES = [RenderStore];
