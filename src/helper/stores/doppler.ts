// Doppler via the `doppler` CLI (kgstores/doppler.py; DOPPLER_TOKEN or `doppler login`).
//   doppler secrets set NAME --silent --no-interactive -p P -c C   (value on stdin)
//   doppler secrets get NAME --plain --raw -p P -c C                ("Could not find requested secret")
//   doppler secrets delete NAME --yes --silent -p P -c C
//   doppler me --json
//   doppler secrets --only-names --json -p P -c C                  ({"NAME": {}, ...}; names only, no values)
// Doppler has no tags: the secret is named after the env var, and Keystand only deletes it when the stored value
// still hashes to the ledger's sha256. The ledger is the only record of where a key came from: nothing but the
// value is written to Doppler (no companion secret), so a Doppler key is held by this machine's ledger alone.
// Write access: `doppler login` (a CLI token) and personal tokens can write; a service token (`dp.st.`) is read-only
// unless it was made with write access, which Keystand can't check, so status() reports it not ready.
import {
  Caps,
  type KeyCtx,
  type OptionSpec,
  type Owner,
  type Pointer,
  pointer,
  Secret,
  Store,
  StoreError,
  StoreStatus,
  validate,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { lastPart, rstripBytes, scopeOf } from "./_py.ts";

// A name no one uses: status asks for it to check the project and config are reachable.
const PROBE = "KEYSTAND_PROBE";

/** A warning when a config looks shared or live (Doppler: environments dev/stg/prd hold root configs everyone in the
 * environment reads; branch configs such as dev_personal are a person's own). Only a warning, never a block. */
export function configWarning(config: string): string | null {
  const c = config.toLowerCase();
  if (/^(prd|prod|production|live|stg|stage|staging)(_|$)/.test(c)) {
    return `Doppler config ${config} looks like production or staging: new keys there reach that app; a dev branch ` +
      "config (e.g. dev_yourname) keeps a test key out of it";
  }
  if (!c.includes("_")) {
    return `Doppler config ${config} is an environment's root config, shared with everyone who uses it; a branch ` +
      `config (e.g. ${c}_yourname) keeps a personal key personal`;
  }
  return null;
}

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
  static override loginHint = "run `doppler login` (or set DOPPLER_TOKEN to a token that can write, such as a " +
    "personal token, and list it in stores.doppler.forward_env; a service token is read-only)";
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

  /** `doppler setup` links a folder (and the folders under it) to a project and config. A DOPPLER_TOKEN service token
   * is bound to its own project/config, so with one the token decides and the folder's link is not read. */
  override async folderScope(root: string): Promise<Record<string, string> | null> {
    if (this.env.DOPPLER_TOKEN || !(await this.which())) return null;
    let j: any;
    try {
      j = (await this.cli(["configure", "get", "project", "config", "--json", "--scope", root], { timeout: 10 }))
        .json();
    } catch (e) {
      if (e instanceof StoreError) return null;
      throw e;
    }
    const project = j?.["enclave.project"], config = j?.["enclave.config"];
    if (typeof project !== "string" || typeof config !== "string" || !project || !config) return null;
    try {
      return { project: validate("name", project)!, config: validate("name", config)! };
    } catch {
      return null;
    }
  }

  /** A service token (Doppler's `dp.st.` prefix; only the prefix is looked at, the token is never shown) is
   * read-only unless it was made with write access, and nothing short of a write tells which. */
  serviceToken(): boolean {
    return String(this.env.DOPPLER_TOKEN ?? "").startsWith("dp.st.");
  }

  override unlinkedNote(pinned: Set<string>): string | null {
    const p = this.opt("project"), c = this.opt("config");
    if (!p || !c || (pinned.has("project") && pinned.has("config"))) return null;
    const why = this.env.DOPPLER_TOKEN
      ? "DOPPLER_TOKEN is set, so this folder's `doppler setup` link was not read"
      : "this folder has no `doppler setup` link";
    return `doppler: ${why}; used ${p}/${c} from ~/.keystand/config.json (run \`doppler setup\` here, or set ` +
      "store_options.doppler in .keystand.json, to choose otherwise)";
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      // an invalid DOPPLER_TOKEN answers `{"error":"Invalid Auth token"}` with exit 0 (Doppler 3.77)
      const me = (await this.cli(["me", "--json"], { timeout: 10 })).json();
      if (me && typeof me === "object" && typeof me.error === "string") {
        return new StoreStatus(true, false, `not logged in (${me.error.slice(0, 80)})`, this.cls.loginHint);
      }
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
    // The project/config must exist and this token must reach it: ask for a secret that is never there. "Could not
    // find requested secret" is the good answer; anything else says what is wrong.
    try {
      await this.cli(["secrets", "get", PROBE, "--plain", ...this.scopeArgs()], { timeout: 15 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      if (e.kind !== "not_found") {
        return new StoreStatus(true, false, e.message, e.fix || "check stores.doppler.project and .config");
      }
    }
    // A service token may be read-only, and only a write tells: warn, don't block. If the write after a mint fails, the
    // key waits in the recovery store as `pending` and `keystand sync` delivers it once the token can write.
    const warns = [
      configWarning(this.opt("config")!),
      this.serviceToken()
        ? "DOPPLER_TOKEN is a service token, which is read-only unless it was made with write access " +
          "(Keystand can't check which); if the write fails, run `doppler login` or use a personal token, then `keystand sync`"
        : null,
    ].filter(Boolean);
    return new StoreStatus(
      true,
      true,
      `logged in; ${this.opt("project")}/${this.opt("config")}` + (warns.length ? ` (${warns.join("; ")})` : ""),
    );
  }

  override errorKind(r: Result) {
    const e = (r.errText() + r.text()).toLowerCase();
    if (e.includes("could not find requested secret")) return "not_found" as const;
    // Doppler 3.77: "you must provide a token" (no login), "Invalid Auth token" (bad DOPPLER_TOKEN)
    if (e.includes("must provide a token") || e.includes("invalid auth token")) return "not_ready" as const;
    if (e.includes("does not have access")) return "denied" as const;
    if (e.includes("could not find requested")) return "invalid" as const; // a project or config that isn't there
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (kind === "invalid") return "check stores.doppler.project and stores.doppler.config";
    return super.fixFor(kind);
  }

  private locOf(a: string[], variable: string): string {
    return `doppler:${a[1]}/${a[3]}/${variable}`;
  }

  /** The value at `variable` in this project/config, or null when there is none. */
  private async current(a: string[], variable: string): Promise<Secret | null> {
    try {
      const r = await this.cli(["secrets", "get", variable, "--plain", "--raw", ...a]);
      return new Secret(rstripBytes(r.out, "\n"));
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return null;
      throw e;
    }
  }

  // Names only first (`secrets --only-names`); a value is read only when the ledger holds a copy at that very name, to
  // compare its hash. Check-then-write leaves a short window (another writer between this and `secrets set`);
  // store() checks again just before it writes.
  override async nameTaken(variable: string, owners: Owner[]): Promise<string | null> {
    const a = this.scopeArgs();
    const d = (await this.cli(["secrets", "--only-names", "--json", ...a], { timeout: 15 })).json();
    const names = Array.isArray(d) ? d : d && typeof d === "object" ? Object.keys(d) : [];
    if (!names.includes(variable)) return null;
    const mine = owners.filter((o) => o.loc === this.locOf(a, variable));
    if (mine.length) {
      const cur = await this.current(a, variable);
      if (cur === null) return null;
      const h = await cur.sha256();
      if (mine.some((o) => o.sha256 === h)) return null;
    }
    return `Doppler ${a[1]}/${a[3]} ${variable}`;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const a = this.scopeArgs();
    // never replace someone else's value: only the key itself or a ledger copy at this very name
    const cur = await this.current(a, ctx.var);
    if (
      cur !== null && !(await Store.replaceable(cur, ctx, ctx.owners.filter((o) => o.loc === this.locOf(a, ctx.var))))
    ) {
      throw new StoreError(`doppler: ${a[1]}/${a[3]} already has ${ctx.var}, and it isn't a Keystand key; left alone`, {
        kind: "refused",
        fix: `use another --var, delete ${ctx.var} in Doppler yourself, or record it with keystand import`,
      });
    }
    await this.cli(["secrets", "set", ctx.var, "--silent", "--no-interactive", ...a], {
      stdin: secret,
      secrets: [secret],
    });
    const p = pointer(this.name, this.locOf(a, ctx.var), { project: a[1], config: a[3] });
    // Flow.plan: the folder's link was used, or no link was found; plus a shared or live config's warning
    const notes = [this.opts._note, configWarning(a[3])].filter((n) => typeof n === "string" && n);
    if (notes.length) p._note = notes.join(". ");
    return p;
  }

  private parse(ptr: Pointer): [string[], string] {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const variable = lastPart(String(ptr.loc), "/");
    return [["-p", validate("name", sc.project)!, "-c", validate("name", sc.config)!], validate("var", variable)!];
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const [a, variable] = this.parse(ptr);
    const r = await this.cli(["secrets", "get", variable, "--plain", "--raw", ...a]); // raw: no ${REF} expansion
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
    if (!(await Store.matches(cur, ctx.sha256))) return "left_alone"; // someone changed it since: not our key any more
    await this.cli(["secrets", "delete", variable, "--yes", "--silent", ...a]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `Doppler: ${sc.project}/${sc.config} ${lastPart(String(ptr.loc), "/")}`;
  }
}

export const STORES = [DopplerStore];
