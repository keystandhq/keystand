// Read a key back from the recovery store, in memory only, for `check` (Phase 2). Only the two recovery stores
// (macOS Keychain via `security`, Linux Secret Service via `secret-tool`); every other store arrives with the
// full store port in Phase 4. Same rules as kgstores/runner.py: no shell, env built from scratch, no secret in
// argv, output never logged. Tests put fake `security`/`secret-tool` first on PATH (tests/fakes/fakecli.py).
import type { Entry } from "../core/ledger.ts";

const SERVICES = ["keyrack", "keygal"]; // keygal: items written before the rename (read only)
const NOT_FOUND = 44; // security(1): "The specified item could not be found in the keychain."

function childEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR"]) {
    const v = Deno.env.get(k);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

async function run(bin: string, args: string[], timeoutMs = 10000): Promise<{ code: number; out: string } | null> {
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(bin, {
      args,
      clearEnv: true,
      env: childEnv(),
      stdin: "null",
      stdout: "piped",
      stderr: "null",
    })
      .spawn();
  } catch {
    return null; // not installed
  }
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch { /* gone */ }
  }, timeoutMs);
  try {
    const r = await child.output();
    return { code: r.code, out: new TextDecoder().decode(r.stdout) };
  } finally {
    clearTimeout(timer);
  }
}

const ACCOUNT_RE = /^[a-z0-9][a-z0-9_-]{0,63}:[0-9a-f]{4,32}$/;

/** [value, null] or [null, why]. The value must go straight into the check and be dropped. */
export async function readRecovery(e: Entry): Promise<[string | null, string | null]> {
  const ptrs: Entry[] = Array.isArray(e.pointers) ? e.pointers : [];
  for (const p of ptrs) {
    const acct = String(p.loc ?? "");
    if (!ACCOUNT_RE.test(acct)) continue;
    if (p.store === "keychain") {
      for (const svc of SERVICES) {
        const r = await run("security", ["find-generic-password", "-s", svc, "-a", acct, "-w"]);
        if (!r) return [null, "security not found"];
        if (r.code === NOT_FOUND) continue;
        if (r.code !== 0) return [null, "keychain: read failed (locked?)"];
        const v = r.out.replace(/\n$/, "");
        if (v) return [v, null];
      }
    } else if (p.store === "secret-tool") {
      const [site, kid] = acct.split(":");
      // the attributes kgstores/secret_tool.py writes (names keep the KeyGal spelling, kgstores/base.py)
      const r = await run("secret-tool", [
        "lookup",
        "service",
        "keygal",
        "account",
        acct,
        "keygal_id",
        kid,
        "keygal_site",
        site,
        "managed_by",
        "keygal",
      ]);
      if (!r) return [null, "secret-tool not found"];
      const v = r.out.replace(/\n$/, "");
      if (r.code === 0 && v) return [v, null];
    }
  }
  return [null, "no copy keyrack-next can read yet (Keychain/secret-tool only until Phase 4; use `keyrack check`)"];
}
