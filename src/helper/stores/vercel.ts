// Vercel environment variables via `vercel env` (kgstores/vercel.py; write-only: sensitive values can't be read
// back). CLI >= 64.6:
//   vercel env add NAME --environment E --sensitive --force --yes --project P   (value on stdin)
//   vercel env remove NAME --environment E --yes --project P
//   vercel whoami
// Auth: `vercel login` or VERCEL_TOKEN (env, never --token).
import {
  Caps,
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
import { lastPart, scopeOf } from "./_py.ts";

export class VercelStore extends Store {
  static override storeName = "vercel";
  static override title = "Vercel env";
  static override caps = new Caps({ write_only: true, delete: true, scoped_to_project: true });
  static override binary = "vercel";
  static override authEnv = ["VERCEL_TOKEN", "VERCEL_ORG_ID", "VERCEL_PROJECT_ID"];
  static override verifiedDocs = true;
  static override docs = "https://vercel.com/docs/cli/env";
  static override options: Record<string, OptionSpec> = {
    project: ["name", ["global", "project", "inline"]],
    environment: ["envname", ["global", "project", "inline"]],
    scope: ["name", ["global"]],
  };
  static override installHint = "npm i -g vercel (64.6 or newer)";
  static override loginHint = "run `vercel login` (or set VERCEL_TOKEN and list it in stores.vercel.forward_env)";
  static override timeout = 40.0;
  static override runsInProject = true; // the CLI reads the folder's link/config
  static override detectRules = [
    { dir: ".vercel", why: ".vercel/", opts: { project: [".vercel/project.json", "json", "projectName"] } },
    { file: "vercel.json", why: "vercel.json", opts: { project: ["vercel.json", "json", "name"] } },
  ];
  static override listBy = null; // `vercel env ls` prints a table only: matching relies on Keystand's delivery record
  static override after = "redeploy" as const;
  static override afterNote = "running deployments keep the old value until the next deployment";

  target(project: unknown = null, environment: unknown = null, scope: unknown = null): string[] {
    const p = project || this.opt("project");
    if (!p) {
      throw new StoreError("vercel: set the project (--to vercel:project=NAME or stores.vercel.project)", {
        kind: "invalid",
      });
    }
    const a = [
      "--environment",
      validate("envname", environment || this.opt("environment") || "production")!,
      "--project",
      validate("name", p)!,
      "--non-interactive",
    ];
    const s = scope || this.opt("scope");
    return [...a, ...(s ? ["--scope", validate("name", s)!] : [])];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["whoami", "--non-interactive"], { timeout: 15 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, "logged in");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const t = this.target();
    await this.cli(["env", "add", ctx.var, ...t, "--sensitive", "--force", "--yes"], {
      stdin: secret,
      secrets: [secret],
    });
    return pointer(this.name, `vercel:${t[3]}:${t[1]}:${ctx.var}`, {
      project: t[3],
      environment: t[1],
      ...(t.includes("--scope") ? { scope: t[t.length - 1] } : {}),
    });
  }

  override async delete(ptr: Pointer, _ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const variable = validate("var", lastPart(String(ptr.loc), ":"))!;
    try {
      await this.cli(["env", "remove", variable, ...this.target(sc.project, sc.environment, sc.scope), "--yes"]);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    return "deleted";
  }

  override afterCommand(): string {
    return "vercel deploy --prod  (in the project folder; or redeploy from the dashboard)";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `Vercel: ${sc.project} (${sc.environment}) ${lastPart(String(ptr.loc), ":")}`;
  }
}

export const STORES = [VercelStore];
