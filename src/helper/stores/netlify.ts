// Netlify site environment variables via the `netlify` CLI (kgstores/netlify.py; experimental; argv opt-in).
// `env:set KEY VALUE` takes the value ONLY on the command line, so writing is refused unless the global config sets
// "allow_argv_secrets": true and lists "netlify" (the flow then passes opts._allow_argv). `env:list --json` prints
// {KEY: value} for the linked site, which lets `keystand where` match by fingerprint without writing anything.
// `env:unset KEY`. The CLI uses the folder's link (.netlify/state.json, cwd = opts._root) or NETLIFY_SITE_ID.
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
import { isObj, lastPart, or } from "./_py.ts";

export const ALLOW_FIX =
  'set "allow_argv_secrets": true and list "netlify" in ~/.keystand/config.json (netlify env:set ' +
  "takes the key on its command line), or set it in the Netlify UI";

export class NetlifyStore extends Store {
  static override storeName = "netlify";
  static override title = "Netlify env var";
  static override caps = new Caps({ write_only: true, delete: true, argv_secret: true, scoped_to_project: true });
  static override binary = "netlify";
  static override authEnv = ["NETLIFY_AUTH_TOKEN", "NETLIFY_SITE_ID"];
  static override verifiedDocs = false;
  static override experimental = true;
  static override docs = "https://cli.netlify.com/commands/env";
  static override options: Record<string, OptionSpec> = { context: ["envname", ["global", "project", "inline"]] };
  static override installHint = "npm i -g netlify-cli";
  static override loginHint = "run `netlify login` and `netlify link` in the project folder";
  static override consumes = "Netlify reads env vars at build/deploy time";
  static override timeout = 60.0;
  static override detectRules = [
    { file: "netlify.toml", why: "netlify.toml", opts: {} },
    { dir: ".netlify", why: ".netlify/", opts: {} },
  ];
  static override listBy = "value" as const;
  static override after = "redeploy" as const;
  static override afterNote = "builds and functions get the new value on the next deploy";

  private cwd(): string | null {
    return this.opts._root ?? null; // live only (the linked project folder); never stored
  }

  private ctxArgs(): string[] {
    const c = this.opt("context");
    return c ? ["--context", c] : [];
  }

  allowed(): boolean {
    return this.opts._allow_argv === true;
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["status"], { timeout: 20, cwd: this.cwd() });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    if (!this.allowed()) {
      return new StoreStatus(true, false, "listing only (netlify env:set takes keys on the command line)", ALLOW_FIX);
    }
    return new StoreStatus(true, true, "logged in; allowed to take keys on its command line");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    if (!this.allowed()) {
      throw new StoreError("netlify: refused: env:set only takes a key on the command line", {
        kind: "refused",
        fix: ALLOW_FIX,
      });
    }
    await this.cli(["env:set", ctx.var, secret.revealStr(), ...this.ctxArgs()], {
      secrets: [secret],
      argvSecretOk: true,
      cwd: this.cwd(),
    });
    return pointer(this.name, `netlify:${ctx.var}`, {});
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
    if (typeof v === "string" && ctx && (await new Secret(v).sha256()) !== ctx.sha256) return "absent";
    await this.cli(["env:unset", variable, ...this.ctxArgs()], { cwd: this.cwd() });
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
