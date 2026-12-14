// Read a key back from the recovery store, in memory only, for `check` (Phase 2). Only the two recovery stores
// (macOS Keychain via `security`, Linux Secret Service via `secret-tool`); every other store arrives with the
// full store port in Phase 4. Same rules as kgstores/runner.py: no shell, env built from scratch, no secret in
// argv, output never logged. Tests put fake `security`/`secret-tool` first on PATH (tests/fakes/fakecli.py).
import type { Entry } from "../core/ledger.ts";
import { baseEnvNames, powershellPath } from "../core/platform.ts";
import { psArgs } from "./stores/wincred.ts";

// keystand: written now; keyrack, keygal: items written before the renames (read only). The Keychain service and the
// secret-tool attribute spelling (service=<s>, <s>_id, <s>_site, managed_by=<s>) are the same word.
const SERVICES = ["keystand", "keyrack", "keygal"];
const NOT_FOUND = 44; // security(1): "The specified item could not be found in the keychain."

function childEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of baseEnvNames()) {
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
    } else if (p.store === "wincred") {
      const ps = powershellPath();
      if (!ps) return [null, "Windows PowerShell not found"];
      const r = await run(ps, psArgs("read", acct), 30000);
      if (!r) return [null, "Windows PowerShell not found"];
      if (r.code === NOT_FOUND) continue;
      if (r.code !== 0) return [null, "wincred: read failed"];
      // the script prints the comment (our marker and this key's id), a line break and the value in base64
      const nl = r.out.indexOf("\n");
      const comment = (nl < 0 ? r.out : r.out.slice(0, nl)).trim();
      const b64 = (nl < 0 ? "" : r.out.slice(nl + 1)).trim();
      if (!SERVICES.some((n) => comment === `${n}:${acct.split(":")[1]}`) || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
        continue;
      }
      const v = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      if (v) return [v, null];
    } else if (p.store === "secret-tool") {
      const [site, kid] = acct.split(":");
      // the attributes the secret-tool store writes (src/helper/stores/secret_tool.ts), in every spelling
      for (const n of SERVICES) {
        const r = await run("secret-tool", [
          "lookup",
          "service",
          n,
          "account",
          acct,
          `${n}_id`,
          kid,
          `${n}_site`,
          site,
          "managed_by",
          n,
        ]);
        if (!r) return [null, "secret-tool not found"];
        const v = r.out.replace(/\n$/, "");
        if (r.code === 0 && v) return [v, null];
      }
    }
  }
  return [null, "no copy keystand can read yet (Keychain/secret-tool only until Phase 4; use `keystand check`)"];
}
