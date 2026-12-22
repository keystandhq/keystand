// Railway service variables via the `railway` CLI (kgstores/railway.py; experimental: flags from source, not run live).
// `railway variable set NAME --stdin --skip-deploys` reads the value from stdin and doesn't trigger a deploy;
// `railway variable list --json` prints {NAME: value} (sealed variables show null); `railway variable delete NAME`;
// `--service` and `--environment` pick the target. A new value takes effect on the next deploy (`railway redeploy`).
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
  StoreStatus,
  validate,
} from "./base.ts";
import { isObj, lastPart, or, scopeOf } from "./_py.ts";

export class RailwayStore extends Store {
  static override storeName = "railway";
  static override title = "Railway variable";
  static override caps = new Caps({ read: true, find: false, delete: true, scoped_to_project: true });
  static override binary = "railway";
  static override authEnv = ["RAILWAY_TOKEN", "RAILWAY_API_TOKEN"];
  static override verifiedDocs = false;
  static override experimental = true;
  static override docs = "https://docs.railway.com/reference/cli-api";
  static override options: Record<string, OptionSpec> = {
    service: ["name", ["global", "project", "inline"]],
    environment: ["envname", ["global", "project", "inline"]],
  };
  static override installHint = "brew install railway";
  static override loginHint =
    "run `railway login` and `railway link` in the project folder (or set RAILWAY_TOKEN and list it in stores.railway.forward_env)";
  static override timeout = 60.0;
  static override runsInProject = true; // the CLI reads the folder's link/config
  static override detectRules = [{ file: ["railway.json", "railway.toml"], why: "railway.json/toml", opts: {} }];
  static override listBy = "value" as const;
  static override after = "redeploy" as const;
  static override afterNote = "set with --skip-deploys: the service gets the value on its next deploy";

  target(service: unknown = null, environment: unknown = null): string[] {
    const s = service || this.opt("service");
    if (!s) throw new StoreError("railway: set the service (--to railway:service=NAME)", { kind: "invalid" });
    const e = environment || this.opt("environment");
    return ["--service", validate("name", s)!, ...(e ? ["--environment", validate("envname", e)!] : [])];
  }

  private t(ptr: Pointer | null): string[] {
    const sc = scopeOf(ptr);
    return this.target(sc.service, sc.environment);
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["whoami"], { timeout: 20 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, "logged in");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const t = this.target();
    await this.cli(["variable", "set", ctx.var, "--stdin", "--skip-deploys", ...t], {
      stdin: secret,
      secrets: [secret],
    });
    const sc = { service: t[1], ...(t.length > 2 ? { environment: t[3] } : {}) };
    return pointer(this.name, `railway:${t[1]}:${ctx.var}`, sc);
  }

  private async values(t: string[]): Promise<Record<string, any>> {
    const d = or((await this.cli(["variable", "list", "--json", ...t])).json(), {});
    return isObj(d) ? d : {};
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    this.checkPointer(ptr);
    const variable = validate("var", lastPart(String(ptr.loc), ":"))!;
    const v = (await this.values(this.t(ptr)))[variable];
    if (typeof v !== "string") throw new StoreError("railway: variable not found (or sealed)", { kind: "not_found" });
    return new Secret(v);
  }

  override async delete(ptr: Pointer, ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const t = this.t(ptr), variable = validate("var", lastPart(String(ptr.loc), ":"))!;
    const vals = await this.values(t);
    const v = Object.hasOwn(vals, variable) ? vals[variable] : null;
    if (v === null || v === undefined) return "absent";
    if (ctx && typeof v === "string" && (await new Secret(v).sha256()) !== ctx.sha256) return "left_alone"; // another value
    await this.cli(["variable", "delete", variable, ...t]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `Railway service ${sc.service}` + (sc.environment ? ` (${sc.environment})` : "") +
      `: ${lastPart(String(ptr.loc), ":")}`;
  }

  override async listHeld(): Promise<HeldRow[]> {
    return Object.keys(await this.values(this.target())).map((name) => ({ name }));
  }

  override async heldSecret(row: HeldRow): Promise<Secret> {
    const vals = await this.values(this.target());
    const v = Object.hasOwn(vals, row.name) ? vals[row.name] : null;
    if (typeof v !== "string") throw new StoreError("railway: sealed or missing", { kind: "not_found" });
    return new Secret(v);
  }

  override afterCommand(ptr: Pointer | null = null): string {
    const s = scopeOf(ptr).service || this.opt("service");
    return "railway redeploy" + (s ? ` --service ${validate("name", s)}` : "");
  }
}

export const STORES = [RailwayStore];
