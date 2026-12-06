// Key fingerprints: HMAC-SHA256(salt, key) with a per-install random salt (kgstores/fingerprint.py).
//
// Why: the ledger needs a way to recognise a key (in a .env file, shell history, a vault) without holding anything
// that lets someone *test a guess*. A plain hash can be checked against a guessed or leaked key by anyone who reads
// the ledger; an HMAC can't without the salt, and the salt lives in the OS secret store, not next to the ledger:
//   macOS:  Keychain, service "keystand-fingerprint", account "salt:install" (written via `security -i` on stdin)
//   Linux:  secret-tool, attributes service=keystand-fingerprint account=salt:install
//   else:   ~/.keystand/fp_salt (0600). Weaker.
// An install from before the renames has its salt under "keyrack-fingerprint" or "keygal-fingerprint" (OLD_SERVICES):
// read, copied under the new name (best effort), never written. A new salt is made only when none exists.
//
// The ledger keeps `fingerprint` = "h1:" + the first 32 hex chars of the HMAC. Values are normalised like
// Secret.sha256(): surrounding ASCII whitespace, then quotes, stripped. Byte-identical to the Python build.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { Secret, StoreError } from "./stores/base.ts";
import { resolveBin, runCli, type RunFn } from "./stores/runner.ts";

export const SERVICE = "keystand-fingerprint";
/** Before the renames (Keyrack, then KeyGal): read, copied under SERVICE, never written. */
export const OLD_SERVICES = ["keyrack-fingerprint", "keygal-fingerprint"] as const;
export const ACCOUNT = "salt:install";
export const SCHEME = "h1";

export type Backend = "keychain" | "secret-tool" | "file";
/** null = by platform. Tests set "file" so the fake Keychain holds only store items (Python DEFAULT_BACKEND). */
export const settings: { defaultBackend: Backend | null } = { defaultBackend: null };

const enc = new TextEncoder();

/** binascii.hexlify */
export function toHex(b: Uint8Array): string {
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** binascii.unhexlify: throws on odd length or a non-hex digit. */
export function fromHex(s: string): Uint8Array {
  if (s.length % 2 || !/^[0-9a-fA-F]*$/.test(s)) {
    throw new StoreError("fingerprint salt is malformed", { kind: "invalid" });
  }
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

const WS = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c]);

/** bytes(value).strip().strip(b"'\""): Python _norm. */
export function norm(value: string | Uint8Array | Secret): Uint8Array {
  const b = value instanceof Secret ? value.reveal() : typeof value === "string" ? enc.encode(value) : value;
  let s = 0, e = b.length;
  while (s < e && WS.has(b[s])) s++;
  while (e > s && WS.has(b[e - 1])) e--;
  while (s < e && (b[s] === 0x27 || b[s] === 0x22)) s++;
  while (e > s && (b[e - 1] === 0x27 || b[e - 1] === 0x22)) e--;
  return b.subarray(s, e);
}

const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(salt: Uint8Array): Promise<CryptoKey> {
  const k = toHex(salt);
  let p = keys.get(k);
  if (!p) {
    p = crypto.subtle.importKey("raw", new Uint8Array(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    keys.set(k, p);
  }
  return p;
}

/** "h1:" + hex(HMAC-SHA256(salt, norm(value)))[:32] */
export async function compute(salt: Uint8Array, value: string | Uint8Array | Secret): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(salt), new Uint8Array(norm(value))));
  return `${SCHEME}:` + toHex(mac).slice(0, 32);
}

/** Constant-time string compare (hmac.compare_digest); false unless both are strings. */
export function same(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = enc.encode(a), y = enc.encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

function dbusEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"]) {
    try {
      const v = Deno.env.get(k);
      if (v !== undefined) out[k] = v;
    } catch { /* not allowed: none */ }
  }
  return out;
}

/** Load or create the install's fingerprint salt. `backend` is "keychain", "secret-tool" or "file"; `runner` is
 * runner.runCli (tests put the fake CLIs first on PATH). */
export class SaltStore {
  readonly home: string;
  readonly run: RunFn;
  private backendArg: Backend | null;
  private resolved: Backend | null = null;
  private salt: Uint8Array | null = null;

  constructor(home: string, backend: Backend | null = null, runner: RunFn | null = null) {
    this.home = home;
    this.run = runner ?? runCli;
    this.backendArg = backend ?? settings.defaultBackend;
  }

  /** The backend in use (by platform when none was given; "file" when the platform's tool isn't installed). */
  async backend(): Promise<Backend> {
    if (this.resolved) return this.resolved;
    let b = this.backendArg;
    if (b === null) {
      const os = Deno.build.os;
      b = os === "darwin" ? "keychain" : os === "linux" ? "secret-tool" : "file";
      if (b !== "file" && !(await resolveBin(b === "keychain" ? "security" : "secret-tool"))) b = "file";
    }
    this.resolved = b;
    return b;
  }

  // ---- backends ----
  private async keychainGet(service = SERVICE): Promise<Uint8Array | null> {
    const r = await this.run(["security", "find-generic-password", "-s", service, "-a", ACCOUNT, "-w"], {
      timeout: 10,
    });
    if (r.rc === 44) return null;
    if (r.rc !== 0) {
      throw new StoreError("fingerprint salt: Keychain not readable (locked?)", {
        kind: "locked",
        fix: "unlock your login keychain",
      });
    }
    const v = r.text().trim();
    return v ? fromHex(v) : null;
  }

  private async keychainPut(salt: Uint8Array): Promise<void> {
    const cmd = enc.encode(
      `add-generic-password -U -s "${SERVICE}" -a "${ACCOUNT}" -l "keystand fingerprint salt" ` +
        `-j "keystand:salt" -X ${toHex(enc.encode(toHex(salt)))}\n`,
    );
    const r = await this.run(["security", "-i"], { stdin: cmd, timeout: 10 });
    if (r.rc !== 0 || r.errText().trim()) {
      throw new StoreError("fingerprint salt: couldn't write to the Keychain", {
        kind: "locked",
        fix: "unlock your login keychain",
      });
    }
  }

  private stAttrs(service = SERVICE): string[] {
    return ["service", service, "account", ACCOUNT];
  }

  private async secretToolGet(service = SERVICE): Promise<Uint8Array | null> {
    const r = await this.run(["secret-tool", "lookup", ...this.stAttrs(service)], { timeout: 10, env: dbusEnv() });
    if (r.rc !== 0 && r.rc !== 1) {
      throw new StoreError("fingerprint salt: Secret Service not readable", { kind: "locked" });
    }
    const v = r.text().trim();
    return v ? fromHex(v) : null;
  }

  private async secretToolPut(salt: Uint8Array): Promise<void> {
    const r = await this.run(["secret-tool", "store", "--label=keystand fingerprint salt", ...this.stAttrs()], {
      stdin: new Secret(toHex(salt)),
      timeout: 10,
      env: dbusEnv(),
    });
    if (r.rc !== 0) throw new StoreError("fingerprint salt: couldn't write to the Secret Service", { kind: "locked" });
  }

  private file(): string {
    return join(this.home, "fp_salt");
  }

  private async fileGet(): Promise<Uint8Array | null> {
    fs.allow(this.home);
    const f = this.file();
    if (!(await fs.exists(f))) return null;
    const v = (await fs.readText(f)).trim();
    return v ? fromHex(v) : null;
  }

  private async filePut(salt: Uint8Array): Promise<void> {
    fs.allow(this.home);
    await fs.mkdirp(this.home);
    await fs.createExclusive0600(this.file(), toHex(salt) + "\n");
  }

  private async getFrom(b: Backend, service = SERVICE): Promise<Uint8Array | null> {
    if (b === "keychain") return await this.keychainGet(service);
    if (b === "secret-tool") return await this.secretToolGet(service);
    return await this.fileGet();
  }

  private async putTo(b: Backend, salt: Uint8Array): Promise<void> {
    if (b === "keychain") return await this.keychainPut(salt);
    if (b === "secret-tool") return await this.secretToolPut(salt);
    return await this.filePut(salt);
  }

  /** The pre-rename salt (newest old name first), copied under the new name when found (best effort). null if
   * absent. */
  private async oldGet(b: Backend): Promise<Uint8Array | null> {
    if (b === "file") return null; // the file moved with the data dir
    for (const old of OLD_SERVICES) {
      const salt = await this.getFrom(b, old);
      if (salt === null) continue;
      try {
        await this.putTo(b, salt);
      } catch (e) {
        if (!(e instanceof StoreError)) throw e; // still readable under the old name next time
      }
      return salt;
    }
    return null;
  }

  // ---- API ----
  /** The salt (32 random bytes), created on first use. Throws StoreError if the store is locked. */
  async get(create = true): Promise<Uint8Array> {
    if (this.salt !== null) return this.salt;
    const b = await this.backend();
    let salt = await this.getFrom(b);
    if (salt === null) salt = await this.oldGet(b);
    if (salt === null) {
      if (!create) throw new StoreError("no fingerprint salt yet", { kind: "not_found" });
      await this.putTo(b, crypto.getRandomValues(new Uint8Array(32)));
      salt = await this.getFrom(b); // read back: whatever the store holds wins (two processes racing)
      if (salt === null) throw new StoreError("fingerprint salt: written but not readable", { kind: "error" });
    }
    if (salt.length < 16) throw new StoreError("fingerprint salt is malformed", { kind: "invalid" });
    this.salt = salt;
    return salt;
  }

  async fingerprint(value: string | Uint8Array | Secret): Promise<string> {
    return await compute(await this.get(), value);
  }
}

/** One SaltStore per Keystand home per process (the salt is read once). Tests may clear it. */
export const cache = new Map<string, SaltStore>();

export function storeFor(home: string): SaltStore {
  let s = cache.get(home);
  if (!s) {
    s = new SaltStore(home);
    cache.set(home, s);
  }
  return s;
}

/** Fingerprint, or null when the salt store isn't usable (never throws: minting must not fail on it). */
export async function tryFingerprint(home: string, value: string | Uint8Array | Secret): Promise<string | null> {
  try {
    return await storeFor(home).fingerprint(value);
  } catch {
    return null;
  }
}
