// authsome (https://authsome.ai, the Python `authsome` CLI; write-only, experimental). authsome has no command that
// takes one key from stdin; `authsome onboard` imports API keys from `.env` (and a few other dotenv files) in its
// working folder plus its own environment, each into the provider whose definition reads that env var
// (api_key.env_var, e.g. OPENAI_API_KEY -> openai), with no prompt. So Keystand writes a fresh 0700 folder under
// ~/.keystand/run holding one 0600 `.env` with exactly `VAR='<key>'`, runs authsome there (env built from scratch by
// the runner: no key in env or argv), and deletes the folder in a finally. Agents then use `authsome run -- cmd`.
//   authsome --version                       (status)
//   authsome onboard --scan-only             (JSON {results: [{provider, status, env_var}]}; imports nothing)
//   authsome onboard                         (imports; OVERWRITES a provider's different stored key: force=True)
//   authsome logout <provider>               (removes the provider's default connection, no prompt)
// Scan statuses (authsome 0.7.2 source): env_only (authsome has none), env_and_authsome_match (it holds this very
// value), env_and_authsome_different (it holds another key), no_env_mapping (no provider reads the var; no env_var).
// Because a plain onboard would replace a different key, every write scans first: a provider holding another key is
// left alone unless the ledger itself put a key there (a pointer authsome:<provider>). authsome can't be read back
// (Keystand never runs `authsome export` or `get --show-secret`), so delete asks Flow for the key from the ledger's own
// readable copies (deleteNeedsValue; the recovery store is deleted last) and logs out only when the scan says authsome
// holds exactly that value; with no copy left it deletes nothing and says how to.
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
import { redact, type Result, withSecretDir } from "./runner.ts";
import { dotenvLine } from "./supabase.ts";
import { isObj, needHome, scopeOf } from "./_py.ts";

/** A value no key has: what the pre-mint checks put in the scan's `.env` (they ask about the var, not a value). */
const PROBE = "keystand-probe-not-a-key";

export interface ScanRow {
  provider: string;
  status: string;
}

/** authsome holds some key for the provider (the scan compares it with the value in the folder's .env). */
const HOLDS = new Set(["env_and_authsome_different", "env_and_authsome_match"]);

const CLAIM_FIX = "run `authsome onboard` in a terminal once and open the claim link it prints";

const DAEMON_FIX = "run `authsome daemon start` (the first start can take a minute), then try again";

export class AuthsomeStore extends Store {
  static override storeName = "authsome";
  static override title = "authsome";
  static override caps = new Caps({ write_only: true, delete: true });
  static override binary = "authsome";
  static override authEnv = ["AUTHSOME_HOME", "AUTHSOME_BASE_URL"];
  static override verifiedDocs = true;
  static override experimental = true;
  static override docs = "https://authsome.ai/docs/reference/cli.md";
  static override options: Record<string, OptionSpec> = {};
  static override installHint = "uv tool install authsome";
  static override loginHint = "run `authsome onboard` once in a terminal";
  static override consumes = "authsome adds the key to the app's calls: `authsome run -- cmd`";
  static override timeout = 60.0; // the first command may start authsome's local daemon
  static override deleteNeedsValue = true;

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    // every authsome command talks to its local daemon; `daemon status` answers {"running": bool} (authsome 0.7.2)
    let j: any = null;
    try {
      j = (await this.cli(["daemon", "status"], { timeout: 15 })).json();
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `installed; ${e.kind}`, this.cls.installHint);
    }
    if (!isObj(j) || j.running !== true) {
      return new StoreStatus(true, false, "authsome's local daemon isn't running", DAEMON_FIX);
    }
    // an unclaimed install makes every command wait for a human's claim: `whoami` hangs too, so a short timeout
    // or anything but "registered" means not claimed (authsome 0.7.2 prints registration_status)
    let who: any = null;
    try {
      who = (await this.cli(["whoami"], { timeout: 8 })).json();
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      if (e.kind !== "timeout") return new StoreStatus(true, false, `installed; ${e.kind}`, this.cls.installHint);
    }
    if (!isObj(who) || who.registration_status !== "registered") {
      return new StoreStatus(true, false, "authsome isn't claimed yet", CLAIM_FIX);
    }
    return new StoreStatus(
      true,
      true,
      "daemon running; keys go in through a temporary .env that `authsome onboard` reads",
    );
  }

  /** A daemon that is down, or still starting (its first start sets up a database and keys and can outlast
   * authsome's own wait), is not_ready with the one command to run, never a bare error. */
  override errorKind(r: Result) {
    const t = r.text() + r.errText();
    if (/DaemonUnavailable|All connection attempts failed/i.test(t)) return "not_ready" as const;
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (kind === "not_ready") return DAEMON_FIX;
    return super.fixFor(kind);
  }

  /** authsome prints {"error", "message"} JSON on failure: show that message (first line, redacted). */
  override reason(r: Result, secrets: Secret[] = []): string {
    let msg: string | null = null;
    try {
      const j = JSON.parse(r.text() || "null");
      if (isObj(j) && typeof j.message === "string") msg = j.message;
    } catch { /* not JSON */ }
    if (msg === null) return r.safeErr(secrets);
    return redact(msg.split(/\r\n|\n|\r/)[0] ?? "", [...secrets, ...r.secrets]).slice(0, 200);
  }

  /** Run `authsome onboard [--scan-only]` in a fresh folder whose `.env` holds VAR='value'; the folder is gone after. */
  private async onboard(varName: string, value: Secret, scanOnly: boolean): Promise<any> {
    const line = dotenvLine(varName, value); // refuses a value a dotenv file can't hold literally
    return await withSecretDir(line, needHome(this.home, this.name), ".env", async (dir) => {
      const r = await this.cli(["onboard", ...(scanOnly ? ["--scan-only"] : [])], {
        cwd: dir,
        secrets: [value, line],
      });
      return r.json();
    });
  }

  /** The provider that reads `varName` and what authsome holds for it (vs `value`), or null: no provider reads it. */
  async scan(varName: string, value: Secret): Promise<ScanRow | null> {
    validate("var", varName);
    const j = await this.onboard(varName, value, true);
    const rows = isObj(j) && Array.isArray(j.results) ? j.results.filter(isObj) : null;
    if (!rows) throw new StoreError("authsome: unexpected output from onboard --scan-only", { kind: "error" });
    const hits = rows.filter((r: any) => r.env_var === varName && typeof r.provider === "string");
    if (!hits.length) return null;
    if (hits.length > 1) {
      throw new StoreError(`authsome: ${hits.length} providers read ${varName}; Keystand won't pick one`, {
        kind: "unsupported",
        fix: "deliver this key to another store",
      });
    }
    return { provider: validate("name", hits[0].provider)!, status: String(hits[0].status ?? "") };
  }

  private noMapping(varName: string): StoreError {
    return new StoreError(`authsome: no authsome provider reads ${varName}, so it can't take this key`, {
      kind: "unsupported",
      fix: "deliver it with another --var that authsome knows, or to another store",
    });
  }

  override async readyFor(_site: string, varName: string): Promise<string | null> {
    let row: ScanRow | null;
    try {
      row = await this.scan(varName, new Secret(PROBE));
    } catch (e) {
      if (e instanceof StoreError) return e.message;
      throw e;
    }
    return row ? null : this.noMapping(varName).message;
  }

  /** Does authsome hold, for `provider`, exactly a key the ledger put there? A pointer alone proves nothing (the user
   * may have swapped in their own key since), so each owner's own copy is handed to the scan, which compares it with
   * what authsome holds and answers match or different: a hash-free equality check that shows no value. An owner
   * with no copy left can't be checked, so it doesn't count. */
  async heldByOwner(varName: string, provider: string, owners: Owner[]): Promise<boolean> {
    for (const o of owners) {
      if (o.loc !== `authsome:${provider}` || !o.read) continue;
      const v = await o.read();
      if (!v || (await v.sha256()) !== o.sha256) continue;
      const row = await this.scan(varName, v);
      if (row?.provider === provider && row.status === "env_and_authsome_match") return true;
    }
    return false;
  }

  /** A provider that already holds a key is taken unless it is exactly a key the ledger put there (heldByOwner). */
  override async nameTaken(varName: string, owners: Owner[]): Promise<string | null> {
    const row = await this.scan(varName, new Secret(PROBE));
    if (!row || !HOLDS.has(row.status)) return null;
    if (await this.heldByOwner(varName, row.provider, owners)) return null;
    return `authsome provider ${row.provider}`;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const row = await this.scan(ctx.var, secret);
    if (!row) throw this.noMapping(ctx.var);
    const loc = `authsome:${row.provider}`;
    const p = pointer(this.name, loc, { provider: row.provider, var: ctx.var });
    if (row.status === "env_and_authsome_match") return p; // already holds this very key
    if (row.status === "env_and_authsome_different" && !(await this.heldByOwner(ctx.var, row.provider, ctx.owners))) {
      // a plain onboard would overwrite it: never replace a key that isn't provably one of the ledger's own
      throw new StoreError(`authsome: provider ${row.provider} already holds another key, not Keystand's; left alone`, {
        kind: "refused",
        fix: `remove it with \`authsome logout ${row.provider}\` yourself if it's unused, or deliver to another store`,
      });
    }
    if (row.status !== "env_only" && row.status !== "env_and_authsome_different") {
      throw new StoreError(`authsome: unexpected scan answer for ${row.provider}`, { kind: "error" });
    }
    const j = await this.onboard(ctx.var, secret, false);
    const done = isObj(j) && Array.isArray(j.results) &&
      j.results.some((r: any) =>
        isObj(r) && r.provider === row.provider && ["imported", "skipped_unchanged"].includes(r.status)
      );
    if (!done) throw new StoreError(`authsome: the import into ${row.provider} wasn't confirmed`, { kind: "error" });
    return p;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx | null, value: Secret | null = null): Promise<string> {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const provider = validate("name", sc.provider)!;
    const varName = validate("var", sc.var)!;
    if (!ctx || !value || (await value.sha256()) !== ctx.sha256) {
      return `left in authsome (Keystand has no copy of the key left to check that authsome still holds this one; ` +
        `the key is already revoked on the site): \`authsome logout ${provider}\``;
    }
    const row = await this.scan(varName, value);
    if (!row || row.provider !== provider) return "left_alone";
    if (row.status === "env_only") return "absent";
    if (row.status !== "env_and_authsome_match") return "left_alone"; // another key there now: not ours to remove
    await this.cli(["logout", provider]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `authsome provider ${scopeOf(ptr).provider}`;
  }
}

export const STORES = [AuthsomeStore];
