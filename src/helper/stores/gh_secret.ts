// GitHub Actions secrets via `gh secret` (kgstores/gh_secret.py; write-only: GitHub never returns a value).
// `gh secret set NAME --repo R [--env E]` reads the value from stdin when --body is omitted; `gh secret list --json
// name,updatedAt`; `gh auth status` exits 1 when logged out.
// Deploy targets carry no metadata, so the "marker" is the ledger itself: Keystand deletes NAME only if the secret's
// updatedAt is not later than Keystand's own write (and the flow checks no newer Keystand key took the name).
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
import { get, isObj, lastPart, or, parseTs, scopeOf } from "./_py.ts";

export const APPS = ["actions", "dependabot", "codespaces"];

export class GhSecretStore extends Store {
  static override storeName = "gh-secret";
  static override title = "GitHub Actions secret";
  static override caps = new Caps({ write_only: true, delete: true, scoped_to_project: true });
  static override binary = "gh";
  static override authEnv = ["GH_TOKEN", "GH_HOST", "GH_CONFIG_DIR"];
  static override verifiedDocs = true;
  static override docs = "https://cli.github.com/manual/gh_secret_set";
  static override options: Record<string, OptionSpec> = {
    repo: ["repo", ["global", "project", "inline"]],
    env: ["envname", ["global", "project", "inline"]],
    app: ["envname", ["global", "project", "inline"]], // actions (default) | dependabot | codespaces
  };
  static APPS = APPS;
  static override installHint = "brew install gh";
  static override loginHint = "run `gh auth login`";
  // detection is custom (stores.py detect_github: workflows, environments, dependabot.yml)
  static override listBy = "date" as const;
  static override after = "none" as const;
  static override afterNote = "the next workflow run reads the new value";

  target(): string[] {
    const repo = this.opt("repo");
    if (!repo) {
      throw new StoreError("gh-secret: set the repo (--to gh-secret:repo=owner/name or .keystand.json store_options)", {
        kind: "invalid",
      });
    }
    return this.args(repo, this.opt("env"), this.opt("app"));
  }

  private args(repo: unknown, env: unknown = null, app: unknown = null): string[] {
    if (app && !APPS.includes(app as string)) {
      throw new StoreError("gh-secret: app must be actions, dependabot or codespaces", { kind: "invalid" });
    }
    if (env && app && app !== "actions") {
      throw new StoreError("gh-secret: environment secrets are Actions secrets only", { kind: "invalid" });
    }
    return [
      "--repo",
      validate("repo", repo)!,
      ...(env ? ["--env", validate("envname", env)!] : []),
      ...(app && app !== "actions" ? ["--app", app as string] : []),
    ];
  }

  static scopeOf(t: string[]): Record<string, string> {
    const sc: Record<string, string> = { repo: t[1] };
    if (t.includes("--env")) sc.env = t[t.indexOf("--env") + 1];
    if (t.includes("--app")) sc.app = t[t.indexOf("--app") + 1];
    return sc;
  }

  override fixFor(kind: string): string | null {
    if (kind === "not_found") {
      return "check the repo (and --env) exists and that `gh auth status` shows a login that can write its secrets";
    }
    return super.fixFor(kind);
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["auth", "status"], { timeout: 10 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, "logged in" + (this.opt("repo") ? `; repo ${this.opt("repo")}` : ""));
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    if (ctx.var.startsWith("GITHUB_")) {
      throw new StoreError("gh-secret: names can't start with GITHUB_", { kind: "invalid" });
    }
    const t = this.target();
    await this.cli(["secret", "set", ctx.var, ...t], { stdin: secret, secrets: [secret] });
    const sc = GhSecretStore.scopeOf(t);
    const where = ["env", "app"].filter((k) => k in sc).map((k) => `${k}=${sc[k]}:`).join("");
    return pointer(this.name, `gh:${t[1]}:${where}${ctx.var}`, sc);
  }

  private parse(ptr: Pointer): [string[], string] {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const t = this.args(sc.repo, sc.env, sc.app);
    return [t, validate("var", lastPart(String(ptr.loc), ":"))!];
  }

  override async delete(ptr: Pointer, _ctx: KeyCtx | null): Promise<string> {
    const [t, variable] = this.parse(ptr);
    const rows = or((await this.cli(["secret", "list", "--json", "name,updatedAt", ...t])).json(), []) as unknown[];
    const row = rows.find((r) => get(r, "name") === variable);
    if (!row) return "absent";
    const upd = parseTs(get(row, "updatedAt")), ours = parseTs(ptr.at);
    if (upd !== null && ours !== null && upd > ours + 2 * 60_000) return "left_alone"; // changed after Keystand wrote it
    await this.cli(["secret", "delete", variable, ...t]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `GitHub secret: ${sc.repo} ${lastPart(String(ptr.loc), ":")}` + (sc.env ? ` (env ${sc.env})` : "") +
      (sc.app ? ` (${sc.app})` : "");
  }

  override async listHeld(): Promise<HeldRow[]> {
    const rows = or((await this.cli(["secret", "list", "--json", "name,updatedAt", ...this.target()])).json(), []);
    return (rows as unknown[]).filter((r) => isObj(r) && typeof r.name === "string").map((r: any) => ({
      name: r.name,
      updated: r.updatedAt ?? null,
    }));
  }
}

export const STORES = [GhSecretStore];
