// Supabase Edge Function secrets via `supabase secrets` (kgstores/supabase.py; write-only: only a digest comes
// back). `set --env-file <file>` reads a dotenv file; there is no stdin flag, so Keystand writes one `NAME='value'` line
// to a 0600 temp file under <home>/run and deletes it in `finally`. `--yes` answers prompts; `--project-ref` picks the
// project. `list -o json` prints `[{name, value, updated_at?}]` where `value` is the server's DIGEST, sha256 hex of
// the value (verified live); never the secret. Secrets reach Edge Functions without a redeploy.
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
import { withSecretFile } from "./runner.ts";
import { get, isObj, lastPart, needHome, or, parseTs, scopeOf, sha256Hex } from "./_py.ts";

/** NAME='value' for npm dotenv (single quotes: literal). Values with ' or a newline are refused. */
export function dotenvLine(v_: string, secret: Secret): Secret {
  const v = secret.revealStr();
  // deno-lint-ignore no-control-regex
  if (/[\n\r\x00']/.test(v)) {
    throw new StoreError("the key has characters a dotenv file can't hold literally", { kind: "refused" });
  }
  return new Secret(`${validate("var", v_)}='${v}'\n`);
}

export class SupabaseStore extends Store {
  static override storeName = "supabase";
  static override title = "Supabase Edge Function secret";
  static override caps = new Caps({ write_only: true, delete: true, scoped_to_project: true });
  static override binary = "supabase";
  static override authEnv = ["SUPABASE_ACCESS_TOKEN"];
  static override verifiedDocs = true;
  static override docs = "https://supabase.com/docs/reference/cli/supabase-secrets-set";
  static override options: Record<string, OptionSpec> = { project_ref: ["name", ["global", "project", "inline"]] };
  static override installHint = "brew install supabase/tap/supabase";
  static override loginHint =
    "run `supabase login` (or set SUPABASE_ACCESS_TOKEN and list it in stores.supabase.forward_env)";
  static override timeout = 60.0;
  static override detectRules = [
    {
      file: "supabase/config.toml",
      why: "supabase/config.toml",
      opts: { project_ref: ["supabase/.temp/project-ref", "text", "^[a-z0-9]{20}$"] },
    },
    {
      dir: "supabase/functions",
      why: "supabase/functions/",
      opts: { project_ref: ["supabase/.temp/project-ref", "text", "^[a-z0-9]{20}$"] },
    },
  ];
  // DIGEST = sha256 hex of the raw value (verified live 2026-12-05 with a known value; CLI 2.75).
  static override listBy = "digest" as const;
  static override digestVerified = true;
  static override after = "none" as const;
  static override afterNote = "Edge Functions read secrets at invocation; no redeploy needed";

  target(ref: unknown = null): string[] {
    const r = ref || this.opt("project_ref");
    if (!r) {
      throw new StoreError(
        "supabase: set the project (--to supabase:project_ref=REF; `supabase link` writes supabase/.temp/project-ref)",
        { kind: "invalid" },
      );
    }
    return ["--project-ref", validate("name", r)!];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["projects", "list", "-o", "json"], { timeout: 30 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, "logged in");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    if (ctx.var.startsWith("SUPABASE_")) {
      throw new StoreError("supabase: names starting SUPABASE_ are reserved", { kind: "invalid" });
    }
    const t = this.target();
    const line = dotenvLine(ctx.var, secret);
    await withSecretFile(line, needHome(this.home, this.name), async (path) => {
      await this.cli(["secrets", "set", "--env-file", path, "--yes", ...t], { secrets: [secret, line] });
    });
    return pointer(this.name, `supabase:${t[1]}:${ctx.var}`, { project_ref: t[1] });
  }

  private async rows(ref: unknown = null): Promise<Record<string, any>[]> {
    let rows = or((await this.cli(["secrets", "list", "-o", "json", ...this.target(ref)])).json(), []);
    if (isObj(rows)) rows = or(rows.secrets, []);
    return (Array.isArray(rows) ? rows : []).filter((r) => isObj(r) && typeof r.name === "string");
  }

  override async delete(ptr: Pointer, _ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const ref = scopeOf(ptr).project_ref;
    const variable = validate("var", lastPart(String(ptr.loc), ":"))!;
    const row = (await this.rows(ref)).find((r) => r.name === variable);
    if (!row) return "absent";
    const upd = parseTs(get(row, "updated_at")), ours = parseTs(ptr.at);
    if (upd !== null && ours !== null && upd > ours + 2 * 60_000) return "left_alone"; // changed after Keystand wrote it
    await this.cli(["secrets", "unset", variable, "--yes", ...this.target(ref)]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Supabase project ${scopeOf(ptr).project_ref}: ${lastPart(String(ptr.loc), ":")}`;
  }

  override async listHeld(): Promise<HeldRow[]> {
    return (await this.rows()).map((r) => ({ name: r.name, updated: r.updated_at ?? null, digest: r.value ?? null }));
  }

  override digest(secret: Secret): Promise<string> {
    return sha256Hex(secret.reveal());
  }
}

export const STORES = [SupabaseStore];
