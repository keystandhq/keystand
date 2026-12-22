// Fly.io secrets via `fly secrets` (kgstores/fly.py; write-only).
// `fly secrets set NAME=- -a APP --stage` reads the value from piped stdin (64 KiB max); `--stage` saves without
// restarting machines (`fly secrets deploy` later); `fly secrets unset NAME -a APP --stage`; `fly secrets list -a APP
// --json`; auth `fly auth login` or FLY_API_TOKEN.
// Python picks `flyctl` in __init__ when `fly` isn't on PATH; resolving is async here, so it happens on first use.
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
import { resolveBin, type Result } from "./runner.ts";
import { get, isObj, lastPart, or, scopeOf } from "./_py.ts";

export class FlyStore extends Store {
  static override storeName = "fly";
  static override title = "Fly.io secret";
  static override caps = new Caps({ write_only: true, delete: true, scoped_to_project: true });
  static override binary = "fly";
  static override authEnv = ["FLY_API_TOKEN", "FLY_ACCESS_TOKEN"];
  static override verifiedDocs = true;
  static override docs = "https://docs.fly.io/flyctl/secrets-set";
  static override options: Record<string, OptionSpec> = {
    app: ["name", ["global", "project", "inline"]],
    stage: ["bool", ["global"]],
  };
  static override installHint = "brew install flyctl";
  static override loginHint = "run `fly auth login` (or set FLY_API_TOKEN and list it in stores.fly.forward_env)";
  static override timeout = 60.0;
  static override runsInProject = true; // the CLI reads the folder's link/config
  // DIGEST in `fly secrets list` is computed server-side with a key: it can't be recomputed from a value, so matching
  // is by name + updated time and Keystand's own delivery record, never by digest.
  static override detectRules = [
    {
      file: "fly.toml",
      why: "fly.toml",
      opts: { app: ["fly.toml", "re", String.raw`^\s*app\s*=\s*['\"]([^'\"]+)['\"]`] },
    },
  ];
  static override listBy = "date" as const;
  static override after = "redeploy" as const;
  static override afterNote = "secrets are staged; machines get them on the next deploy";

  private bin = "fly";
  private picked = false;

  override get binary(): string {
    return this.bin;
  }

  private async pick(): Promise<void> {
    if (this.picked) return;
    this.picked = true;
    if (!this.opts._bin && !(await resolveBin("fly")) && (await resolveBin("flyctl"))) this.bin = "flyctl";
  }

  override async which(): Promise<string | null> {
    await this.pick();
    return super.which();
  }

  override async cli(args: string[], o: Parameters<Store["cli"]>[1] = {}): Promise<Result> {
    await this.pick();
    return super.cli(args, o);
  }

  target(app: unknown = null): string[] {
    const a = app || this.opt("app");
    if (!a) throw new StoreError("fly: set the app (--to fly:app=NAME)", { kind: "invalid" });
    const stage = this.opt("stage");
    return ["-a", validate("name", a)!, ...(stage === null || stage ? ["--stage"] : [])];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["auth", "whoami"], { timeout: 15 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, "logged in");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const t = this.target();
    await this.cli(["secrets", "set", `${ctx.var}=-`, ...t], { stdin: secret, secrets: [secret] });
    return pointer(this.name, `fly:${t[1]}:${ctx.var}`, { app: t[1] });
  }

  override async delete(ptr: Pointer, _ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const t = this.target(scopeOf(ptr).app);
    const variable = validate("var", lastPart(String(ptr.loc), ":"))!;
    const rows = or((await this.cli(["secrets", "list", "--json", "-a", t[1]])).json(), []) as unknown[];
    if (!rows.filter(isObj).map((r) => get(r, "name") || get(r, "Name")).includes(variable)) return "absent";
    await this.cli(["secrets", "unset", variable, ...t]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Fly.io app ${scopeOf(ptr).app}: ${lastPart(String(ptr.loc), ":")}`;
  }

  override async listHeld(): Promise<HeldRow[]> {
    const app = this.target()[1];
    const rows = or((await this.cli(["secrets", "list", "--json", "-a", app])).json(), []);
    const out: HeldRow[] = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!isObj(r)) continue;
      const name = r.name || r.Name;
      if (typeof name === "string") {
        out.push({
          name,
          updated: r.updated_at || r.UpdatedAt || r.created_at || r.CreatedAt || null,
          status: r.status ?? null,
        });
      }
    }
    return out;
  }

  override afterCommand(ptr: Pointer | null = null): string {
    const app = scopeOf(ptr).app || this.opt("app");
    return app ? `fly secrets deploy -a ${validate("name", app)}` : "fly secrets deploy -a <app>";
  }

  override async redeploy(ptr: Pointer | null = null): Promise<string> {
    const app = scopeOf(ptr).app || this.opt("app");
    await this.cli(["secrets", "deploy", "-a", validate("name", app)!], { timeout: 600 });
    return "deployed";
  }
}

export const STORES = [FlyStore];
