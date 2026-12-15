// Netlify site environment variables (experimental). The key never goes on a command line: `netlify env:set KEY
// VALUE` takes the value only as an argument (https://cli.netlify.com/commands/env), so Keystand doesn't use it.
// - No `context` option: `netlify env:import <file>` reads a dotenv file (a 0600 temp file under ~/.keystand/run,
//   deleted in finally) and sets the variable for every context and scope, like `env:set` without --context. It uses
//   the CLI's own login and the folder's link (cwd = opts._root, or NETLIFY_SITE_ID).
// - With `context`: env:import has no --context, so the value goes in the HTTPS body of Netlify's API, as the CLI's
//   env:set does it (https://open-api.netlify.com): GET /api/v1/sites/{site} for the account,
//   GET /api/v1/accounts/{account}/env/{key}?site_id=  then PATCH {context, value} (existing) or POST
//   [{key, scopes, values: [{context, value}]}] (new). Token: NETLIFY_AUTH_TOKEN (listed in forward_env); site:
//   NETLIFY_SITE_ID, else `netlify status --json` in the linked folder.
// `env:list --json` prints {KEY: value} for the linked site, which lets `keystand where` match by fingerprint and lets
// delete check the value still hashes to the ledger's before `env:unset KEY` (no value on any command line).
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
import { withSecretFile } from "./runner.ts";
import { dotenvLine } from "./supabase.ts";
import { checkAddr, type HttpFn, httpJson } from "./vault.ts";
import { get, isObj, lastPart, needHome, or, quote } from "./_py.ts";

export const API = "https://api.netlify.com";
/** Netlify's own deploy contexts; anything else is a branch name (context "branch" + context_parameter). */
const CONTEXTS = new Set(["all", "dev", "dev-server", "branch-deploy", "deploy-preview", "production"]);
const SCOPES = ["builds", "functions", "runtime", "post-processing"];
export const TOKEN_FIX = "a context-specific value goes through Netlify's API: export NETLIFY_AUTH_TOKEN (a personal " +
  "access token) and list it in stores.netlify.forward_env, or leave out `context` to set it for every context";

export class NetlifyStore extends Store {
  static override storeName = "netlify";
  static override title = "Netlify env var";
  static override caps = new Caps({ write_only: true, delete: true, scoped_to_project: true });
  static override binary = "netlify";
  static override authEnv = ["NETLIFY_AUTH_TOKEN", "NETLIFY_SITE_ID"];
  static override verifiedDocs = false;
  static override experimental = true;
  static override docs = "https://cli.netlify.com/commands/env";
  static override options: Record<string, OptionSpec> = {
    context: ["envname", ["global", "project", "inline"]],
    api: ["url", ["global"]],
  };
  static override installHint = "npm i -g netlify-cli";
  static override loginHint = "run `netlify login` and `netlify link` in the project folder";
  static override consumes = "Netlify reads env vars at build/deploy time";
  static override timeout = 60.0;
  static override runsInProject = true; // the CLI reads the folder's link/config
  static override detectRules = [
    { file: "netlify.toml", why: "netlify.toml", opts: {} },
    { dir: ".netlify", why: ".netlify/", opts: {} },
  ];
  static override listBy = "value" as const;
  static override after = "redeploy" as const;
  static override afterNote = "builds and functions get the new value on the next deploy";

  http: HttpFn;

  constructor(opts: Record<string, any> | null = null, init: StoreInit & { http?: HttpFn } = {}) {
    super(opts, init);
    this.http = init.http ?? ((m, u, h, b, o) => httpJson(this.fetchFn, m, u, h, b, o));
  }

  private cwd(): string | null {
    return this.opts._root ?? null; // live only (the linked project folder); never stored
  }

  private ctxArgs(): string[] {
    const c = this.opt("context");
    return c ? ["--context", c] : [];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["status"], { timeout: 20, cwd: this.cwd() });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    if (this.opt("context") && !this.env.NETLIFY_AUTH_TOKEN) {
      return new StoreStatus(true, false, "logged in; a context-specific value needs NETLIFY_AUTH_TOKEN", TOKEN_FIX);
    }
    return new StoreStatus(true, true, "logged in");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const context = this.opt("context");
    if (context) await this.storeApi(ctx, secret, context);
    else {
      const line = dotenvLine(ctx.var, secret); // refuses a value a dotenv file can't hold literally
      await withSecretFile(line, needHome(this.home, this.name), async (path) => {
        await this.cli(["env:import", path], { secrets: [secret, line], cwd: this.cwd() });
      });
    }
    return pointer(this.name, `netlify:${ctx.var}`, {});
  }

  // ---- the API path (a `context` option) ----
  private api(): string {
    try {
      return checkAddr(this.opts.api || API);
    } catch (e) {
      if (e instanceof ConfigError) throw new StoreError(`netlify: ${e.message}`, { kind: "invalid" });
      throw e;
    }
  }

  private async call(
    method: string,
    path: string,
    body: unknown = null,
    secrets: Secret[] = [],
  ): Promise<[number, any]> {
    const tok = this.env.NETLIFY_AUTH_TOKEN;
    if (!tok) throw new StoreError("netlify: no NETLIFY_AUTH_TOKEN", { kind: "not_ready", fix: TOKEN_FIX });
    const [code, d] = await this.http(
      method,
      `${this.api()}/api/v1/${path}`,
      { Authorization: `Bearer ${tok}`, Accept: "application/json", "User-Agent": "keystand" },
      body,
      { secrets: [...secrets, new Secret(tok)], timeout: this.timeout },
    );
    if (code === 401 || code === 403) {
      throw new StoreError("netlify: permission denied", { kind: "denied", fix: TOKEN_FIX });
    }
    if (code >= 300 && code !== 404) throw new StoreError(`netlify: HTTP ${code}`, { kind: "error" });
    return [code, d];
  }

  /** The linked site's id: NETLIFY_SITE_ID, else what `netlify status --json` reports for the folder's link. */
  private async siteId(): Promise<string> {
    let sid: unknown = this.env.NETLIFY_SITE_ID;
    if (!sid) {
      const d = or((await this.cli(["status", "--json"], { timeout: 20, cwd: this.cwd() })).json(), {});
      sid = get(get(d, "siteData"), "site-id");
    }
    if (!sid || typeof sid !== "string") {
      throw new StoreError(
        "netlify: no linked site (run `netlify link` in the project folder, or set NETLIFY_SITE_ID)",
        {
          kind: "invalid",
        },
      );
    }
    return validate("name", sid)!;
  }

  private async storeApi(ctx: KeyCtx, secret: Secret, context: string): Promise<void> {
    if (!this.env.NETLIFY_AUTH_TOKEN) {
      throw new StoreError("netlify: a context-specific value needs NETLIFY_AUTH_TOKEN", {
        kind: "not_ready",
        fix: TOKEN_FIX,
      });
    }
    const site = await this.siteId();
    const [sc, info] = await this.call("GET", `sites/${quote(site)}`);
    if (sc === 404) throw new StoreError("netlify: site not found", { kind: "not_found" });
    const account = isObj(info) ? info.account_slug || info.account_id : null;
    if (!account || typeof account !== "string") {
      throw new StoreError("netlify: the site's account is unknown", { kind: "error" });
    }
    const base = `accounts/${quote(validate("name", account)!)}/env`;
    const q = `?site_id=${quote(site)}`;
    const v = CONTEXTS.has(context)
      ? { context, value: secret.revealStr() }
      : { context: "branch", context_parameter: context, value: secret.revealStr() };
    const [ec] = await this.call("GET", `${base}/${quote(ctx.var)}${q}`);
    const [wc] = ec === 404
      ? await this.call("POST", `${base}${q}`, [{ key: ctx.var, scopes: SCOPES, values: [v], is_secret: false }], [
        secret,
      ])
      : await this.call("PATCH", `${base}/${quote(ctx.var)}${q}`, v, [secret]);
    if (wc === 404) throw new StoreError("netlify: not found", { kind: "not_found" });
  }

  private async values(): Promise<Record<string, any>> {
    const d = or((await this.cli(["env:list", "--json", ...this.ctxArgs()], { cwd: this.cwd() })).json(), {});
    return isObj(d) ? d : {};
  }

  override async delete(ptr: Pointer, ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const variable = validate("var", lastPart(String(ptr.loc), ":"))!;
    const vals = await this.values();
    const v = Object.hasOwn(vals, variable) ? vals[variable] : null;
    if (v === null || v === undefined) return "absent";
    if (typeof v === "string" && ctx && (await new Secret(v).sha256()) !== ctx.sha256) return "left_alone";
    await this.cli(["env:unset", variable, "--force", ...this.ctxArgs()], { cwd: this.cwd() });
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Netlify (linked site): ${lastPart(String(ptr.loc), ":")}`;
  }

  override async listHeld(): Promise<HeldRow[]> {
    return Object.keys(await this.values()).map((name) => ({ name }));
  }

  override async heldSecret(row: HeldRow): Promise<Secret> {
    const vals = await this.values();
    const v = Object.hasOwn(vals, row.name) ? vals[row.name] : null;
    if (typeof v !== "string") throw new StoreError("netlify: secret value hidden or missing", { kind: "not_found" });
    return new Secret(v);
  }

  override afterCommand(): string {
    return "netlify deploy --prod --build  (in the project folder; or trigger a deploy in the Netlify UI)";
  }
}

export const STORES = [NetlifyStore];
