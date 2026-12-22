// Cloudflare Workers secrets via `wrangler secret` (kgstores/wrangler.py; write-only).
// `wrangler secret put KEY --name W [--env E]` reads piped stdin; `wrangler secret delete KEY --name W` has no --yes
// flag and auto-confirms when stdin isn't a TTY (the runner gives it /dev/null); `wrangler secret list --name W
// --format json`. Each put/delete deploys a new Worker version.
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
import { get, isObj, lastPart, or, scopeOf } from "./_py.ts";

export class WranglerStore extends Store {
  static override storeName = "wrangler";
  static override title = "Cloudflare Workers secret";
  static override caps = new Caps({ write_only: true, delete: true, scoped_to_project: true });
  static override binary = "wrangler";
  static override authEnv = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
  static override verifiedDocs = true;
  static override docs = "https://developers.cloudflare.com/workers/wrangler/commands/workers/";
  static override options: Record<string, OptionSpec> = {
    worker: ["name", ["global", "project", "inline"]],
    env: ["envname", ["global", "project", "inline"]],
  };
  static override installHint = "npm i -g wrangler";
  static override loginHint =
    "run `wrangler login` (or set CLOUDFLARE_API_TOKEN and list it in stores.wrangler.forward_env; with several " +
    "accounts also CLOUDFLARE_ACCOUNT_ID)";
  static override timeout = 60.0;
  static override runsInProject = true; // the CLI reads the folder's link/config
  static override detectRules = [
    {
      file: "wrangler.toml",
      why: "wrangler.toml",
      opts: { worker: ["wrangler.toml", "re", String.raw`^\s*name\s*=\s*['\"]([^'\"]+)['\"]`] },
    },
    {
      file: ["wrangler.jsonc", "wrangler.json"],
      why: "wrangler.json",
      opts: { worker: [["wrangler.jsonc", "wrangler.json"], "re", String.raw`\"name\"\s*:\s*\"([^\"]+)\"`] },
    },
  ];
  static override listBy = "name" as const; // names only: no updated time, no digest
  static override after = "none" as const;
  static override afterNote = "each `wrangler secret put` deploys a new Worker version";

  target(worker: unknown = null, env: unknown = null): string[] {
    const w = worker || this.opt("worker");
    if (!w) throw new StoreError("wrangler: set the worker (--to wrangler:worker=NAME)", { kind: "invalid" });
    const e = env || this.opt("env");
    return ["--name", validate("name", w)!, ...(e ? ["--env", validate("envname", e)!] : [])];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    // wrangler 4.33 has no `whoami --json` and `whoami` exits 0 even when logged out, so read its text
    let text: string;
    try {
      const r = await this.cli(["whoami"], { timeout: 20 });
      text = (r.text() + r.errText()).toLowerCase();
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    if (text.includes("not authenticated") || !text.includes("logged in")) {
      return new StoreStatus(true, false, "not logged in", this.cls.loginHint);
    }
    return new StoreStatus(true, true, "logged in");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const t = this.target();
    // `secret put` for a Worker that doesn't exist yet asks "create a new Worker?" and, with no TTY, says yes: a typo
    // in `worker=` would leave a stray empty Worker holding the key. Look first (the list fails for a missing Worker).
    try {
      await this.cli(["secret", "list", "--format", "json", ...t]);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") {
        throw new StoreError(`wrangler: Worker ${t[1]} not found (deploy it first, or fix worker=)`, {
          kind: "not_found",
        });
      }
      throw e;
    }
    await this.cli(["secret", "put", ctx.var, ...t], { stdin: secret, secrets: [secret] });
    return pointer(this.name, `wrangler:${t[1]}:${ctx.var}`, { worker: t[1], ...(t.length > 2 ? { env: t[3] } : {}) });
  }

  override async delete(ptr: Pointer, _ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const t = this.target(sc.worker, sc.env);
    const variable = validate("var", lastPart(String(ptr.loc), ":"))!;
    const rows = or((await this.cli(["secret", "list", "--format", "json", ...t])).json(), []) as unknown[];
    if (!rows.map((s) => get(s, "name")).includes(variable)) return "absent";
    await this.cli(["secret", "delete", variable, ...t]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Cloudflare Worker ${scopeOf(ptr).worker}: ${lastPart(String(ptr.loc), ":")}`;
  }

  override async listHeld(): Promise<HeldRow[]> {
    const rows = or((await this.cli(["secret", "list", "--format", "json", ...this.target()])).json(), []) as unknown[];
    return rows.filter((r) => isObj(r) && typeof r.name === "string").map((r: any) => ({ name: r.name }));
  }
}

export const STORES = [WranglerStore];
