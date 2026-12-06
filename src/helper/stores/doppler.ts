// Doppler via the `doppler` CLI (kgstores/doppler.py; DOPPLER_TOKEN or `doppler login`).
//   doppler secrets set NAME --silent --no-interactive -p P -c C   (value on stdin)
//   doppler secrets get NAME --plain -p P -c C                      ("Could not find requested secret")
//   doppler secrets delete NAME --yes --silent -p P -c C
//   doppler me --json
// Doppler has no tags: the secret is named after the env var, and Keystand only deletes it when the stored value
// still hashes to the ledger's sha256.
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
import type { Result } from "./runner.ts";
import { lastPart, pyDumps, rstripBytes, scopeOf } from "./_py.ts";
import * as facts from "../../core/facts.ts";

const COMPANION = "KEYSTAND_META__";
const COMPANION_RE = /^KEYSTAND_META__[A-Z][A-Z0-9_]{0,63}$/;

export class DopplerStore extends Store {
  static override storeName = "doppler";
  static override title = "Doppler";
  static override caps = new Caps({ read: true, find: false, delete: true });
  static override binary = "doppler";
  static override authEnv = ["DOPPLER_TOKEN", "DOPPLER_CONFIG_DIR"];
  static override verifiedDocs = true;
  static override docs = "https://docs.doppler.com/docs/setting-secrets";
  static override options: Record<string, OptionSpec> = {
    project: ["name", ["global", "project", "inline"]],
    config: ["name", ["global", "project", "inline"]],
  };
  static override installHint = "brew install dopplerhq/cli/doppler";
  static override loginHint = "run `doppler login` (or set DOPPLER_TOKEN and list it in stores.doppler.forward_env)";
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "`doppler run` picks it up on the next start";

  scopeArgs(): string[] {
    const p = this.opt("project"), c = this.opt("config");
    if (!p || !c) {
      throw new StoreError("doppler: set stores.doppler.project and .config (or --to doppler:project=P,config=C)", {
        kind: "invalid",
      });
    }
    return ["-p", p, "-c", c];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["me", "--json"], { timeout: 10 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    if (!(this.opt("project") && this.opt("config"))) {
      return new StoreStatus(
        true,
        false,
        "logged in; no project/config set",
        "set stores.doppler.project and stores.doppler.config in ~/.keystand/config.json",
      );
    }
    return new StoreStatus(true, true, `logged in; ${this.opt("project")}/${this.opt("config")}`);
  }

  override errorKind(r: Result) {
    if (r.errText().toLowerCase().includes("could not find requested secret")) return "not_found" as const;
    return super.errorKind(r);
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const a = this.scopeArgs();
    await this.cli(["secrets", "set", ctx.var, "--silent", "--no-interactive", ...a], {
      stdin: secret,
      secrets: [secret],
    });
    return pointer(this.name, `doppler:${a[1]}/${a[3]}/${ctx.var}`, { project: a[1], config: a[3] });
  }

  private parse(ptr: Pointer): [string[], string] {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const variable = lastPart(String(ptr.loc), "/");
    return [["-p", validate("name", sc.project)!, "-c", validate("name", sc.config)!], validate("var", variable)!];
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const [a, variable] = this.parse(ptr);
    const r = await this.cli(["secrets", "get", variable, "--plain", ...a]);
    return new Secret(rstripBytes(r.out, "\n"));
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const [a, variable] = this.parse(ptr);
    let cur: Secret;
    try {
      cur = await this.read(ptr);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    if (!(await Store.matches(cur, ctx.sha256))) return "absent"; // someone changed it since: not our key any more
    await this.cli(["secrets", "delete", variable, "--yes", "--silent", ...a]);
    try { // its facts go with it (only a companion that names this key)
      if ((await this.readFacts(ptr))?.keystand_id === ctx.key_id) {
        await this.cli(["secrets", "delete", DopplerStore.companion(variable), "--yes", "--silent", ...a]);
      }
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
    }
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `Doppler: ${sc.project}/${sc.config} ${lastPart(String(ptr.loc), "/")}`;
  }

  // ---- key facts: the companion secret KEYSTAND_META__<VAR> (JSON, no value) ----
  static companion(variable: string): string {
    const name = COMPANION + variable;
    if (!COMPANION_RE.test(name)) {
      throw new StoreError("doppler: variable name too long for a facts companion", { kind: "invalid" });
    }
    return name;
  }

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    const [a, variable] = this.parse(ptr);
    const cur = await this.read(ptr);
    if (!(await Store.matches(cur, ctx.sha256))) {
      throw new StoreError(`doppler: ${variable} holds another value now; facts not written`, { kind: "refused" });
    }
    const body: Record<string, any> = {};
    for (const k of Object.keys(f ?? {}).filter(facts.isFactField).sort()) body[k] = f[k]; // json.dumps(sort_keys=True)
    await this.cli(["secrets", "set", DopplerStore.companion(variable), "--silent", "--no-interactive", ...a], {
      stdin: new Secret(pyDumps(body)),
      secrets: [cur],
    });
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    const [a, variable] = this.parse(ptr);
    let r: Result;
    try {
      r = await this.cli(["secrets", "get", DopplerStore.companion(variable), "--plain", ...a]);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return null;
      throw e;
    }
    let d: unknown;
    try {
      d = JSON.parse(new TextDecoder().decode(r.out) || "null");
    } catch {
      return null;
    }
    if (!d || typeof d !== "object" || Array.isArray(d)) return null;
    return Object.fromEntries(Object.entries(d).filter(([k]) => facts.isFactField(k)));
  }
}

export const STORES = [DopplerStore];
