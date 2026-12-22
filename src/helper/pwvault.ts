// Where the Playwright Extension's token lives (docs/browser-backend.md): the environment, the OS vault (macOS Keychain, or the
// Linux secret-tool store, or the Windows Credential Manager), then Doppler. This is the one place
// that spawns the vault programs for it. The token goes to them on stdin only (hex encoded for the Keychain), never in argv, and
// comes back in memory only.
import { powershellPath } from "../core/platform.ts";
import { tokenPsArgs } from "./stores/wincred.ts";
import { PW_TOKEN_ENV } from "../core/pwtoken.ts";

export const KC_SERVICE = "keystand-playwright-extension";

export interface Vault {
  /** which OS vault Keystand can write the token to here */
  kind: "keychain" | "secret-tool" | "wincred" | "none";
  get(acct: string): Promise<string | null>;
  has(acct: string): Promise<boolean>;
  set(acct: string, token: string): Promise<boolean>;
  del(acct: string): Promise<boolean>;
  doppler(): Promise<string | null>;
}

async function run(cmd: string, args: string[], stdin?: string): Promise<{ ok: boolean; out: string }> {
  try {
    const p = new Deno.Command(cmd, {
      args,
      stdin: stdin === undefined ? "null" : "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    if (stdin !== undefined) {
      const w = p.stdin.getWriter();
      await w.write(new TextEncoder().encode(stdin));
      await w.close();
    }
    const o = await p.output();
    return { ok: o.success, out: new TextDecoder().decode(o.stdout) };
  } catch {
    return { ok: false, out: "" };
  }
}
const hex = (s: string) => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
const acctOk = (a: string) => a.replace(/[^A-Za-z0-9 _.-]/g, "");

export function realVault(os: string = Deno.build.os): Vault {
  const kind: Vault["kind"] = os === "darwin"
    ? "keychain"
    : os === "linux"
    ? "secret-tool"
    : os === "windows"
    ? "wincred"
    : "none";
  const doppler = async () => {
    const r = await run("doppler", ["secrets", "get", PW_TOKEN_ENV, "--plain"]);
    return r.ok ? r.out.trim() || null : null;
  };
  if (kind === "keychain") {
    return {
      kind,
      doppler,
      get: async (a) => {
        const r = await run("security", ["find-generic-password", "-s", KC_SERVICE, "-a", acctOk(a), "-w"]);
        return r.ok ? r.out.trim() || null : null;
      },
      has: async (a) => (await run("security", ["find-generic-password", "-s", KC_SERVICE, "-a", acctOk(a)])).ok,
      set: async (a, t) =>
        (await run(
          "security",
          ["-i"],
          `add-generic-password -U -s "${KC_SERVICE}" -a "${acctOk(a)}" -l "keystand playwright extension token" -X ${
            hex(t)
          }\n`,
        )).ok,
      del: async (a) => (await run("security", ["delete-generic-password", "-s", KC_SERVICE, "-a", acctOk(a)])).ok,
    };
  }
  if (kind === "secret-tool") {
    return {
      kind,
      doppler,
      get: async (a) => {
        const r = await run("secret-tool", ["lookup", "service", KC_SERVICE, "account", acctOk(a)]);
        return r.ok ? r.out.trim() || null : null;
      },
      has: async (a) =>
        !!(await run("secret-tool", ["lookup", "service", KC_SERVICE, "account", acctOk(a)])).out.trim(),
      set: async (a, t) =>
        (await run("secret-tool", [
          "store",
          "--label=keystand playwright extension token",
          "service",
          KC_SERVICE,
          "account",
          acctOk(a),
        ], t)).ok,
      del: async (a) => (await run("secret-tool", ["clear", "service", KC_SERVICE, "account", acctOk(a)])).ok,
    };
  }
  if (kind === "wincred") {
    const ps = powershellPath() ?? "powershell";
    const read = async (a: string) => {
      const r = await run(ps, tokenPsArgs("read", a));
      if (!r.ok) return null;
      const b64 = r.out.slice(r.out.indexOf("\n") + 1).trim();
      try {
        return atob(b64).trim() || null;
      } catch {
        return null;
      }
    };
    return {
      kind,
      doppler,
      get: read,
      has: async (a) => (await run(ps, tokenPsArgs("probe", a))).ok,
      // written, then read back: a logon with no Credential Manager (SSH) must fall back to the file
      set: async (a, t) => (await run(ps, tokenPsArgs("write", a), t)).ok && (await read(a)) === t,
      del: async (a) => (await run(ps, tokenPsArgs("delete", a))).ok,
    };
  }
  return {
    kind,
    doppler,
    get: () => Promise.resolve(null),
    has: () => Promise.resolve(false),
    set: () => Promise.resolve(false),
    del: () => Promise.resolve(false),
  };
}
