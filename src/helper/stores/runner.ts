// The one way keyrack-next runs an external CLI (kgstores/runner.py, MUST rules 3 and 4):
// - argv list only, no shell; the binary is resolved to an absolute path at call time (or pinned by the config);
// - the child's env is built from scratch: a small base (PATH, HOME, ...) plus only the auth variables the store
//   allows (`clearEnv: true`);
// - stdin is the data we supply or /dev/null; the child can't prompt (no TTY: stdin is a pipe or null);
// - a timeout kills the child (SIGKILL);
// - output is captured, never forwarded, and every message derived from it is redacted.
import * as fs from "../../core/fs.ts";
import { join } from "../../core/path.ts";
import { resolverRef, Secret, setDefaultRunner, StoreError } from "./base.ts";

export const BASE_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR"];
const DEFPATH = "/bin:/usr/bin";
const enc = new TextEncoder();
const dec = new TextDecoder();

export type SecretLike = Secret | string | Uint8Array;

export class Result {
  constructor(
    public rc: number,
    public out: Uint8Array,
    public err: Uint8Array,
    public timedOut: boolean,
    private secrets: SecretLike[] = [],
  ) {}
  text(): string {
    return dec.decode(this.out);
  }
  errText(): string {
    return dec.decode(this.err);
  }
  json(): any {
    try {
      return JSON.parse(this.text() || "null");
    } catch {
      throw new StoreError("unexpected output from the tool (not JSON)", { kind: "error" });
    }
  }
  safeErr(secrets: SecretLike[] = [], limit = 200): string {
    const src = this.err.length ? this.err : this.out;
    const t = dec.decode(src).trim();
    const lines = t ? t.split(/\r\n|\n|\r/) : [];
    const msg = lines.length ? lines[lines.length - 1] : `exit ${this.rc}`;
    return redact(msg, [...secrets, ...this.secrets]).slice(0, limit);
  }
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const b64url = (b: Uint8Array) => b64(b).replaceAll("+", "-").replaceAll("/", "_");
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
// urllib.parse.quote(safe="") / quote_plus: unreserved = A-Za-z0-9_.-~
function pyQuote(b: Uint8Array, plus: boolean): string {
  let s = "";
  for (const c of b) {
    const ch = String.fromCharCode(c);
    if (/[A-Za-z0-9_.\-~]/.test(ch)) s += ch;
    else if (plus && c === 0x20) s += "+";
    else s += "%" + c.toString(16).toUpperCase().padStart(2, "0");
  }
  return s;
}
function stripWs(b: Uint8Array): Uint8Array {
  const ws = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c]);
  let s = 0, e = b.length;
  while (s < e && ws.has(b[s])) s++;
  while (e > s && ws.has(b[e - 1])) e--;
  return b.subarray(s, e);
}

/** Every encoding of a secret we scrub from text (runner._forms). */
export function forms(s: Uint8Array): string[] {
  const out = new Set<string>([dec.decode(s)]);
  for (const b of [s, stripWs(s)]) {
    out.add(b64(b));
    out.add(b64(b).replace(/=+$/, ""));
    out.add(b64url(b));
    out.add(b64url(b).replace(/=+$/, ""));
    out.add(hex(b));
    out.add(hex(b).toUpperCase());
    out.add(pyQuote(b, false));
    out.add(pyQuote(b, true));
    out.add(JSON.stringify(dec.decode(b)).slice(1, -1));
  }
  return [...out].filter((f) => enc.encode(f).length >= 4).sort((a, b) => b.length - a.length);
}

const raw = (s: SecretLike): Uint8Array => s instanceof Secret ? s.reveal() : typeof s === "string" ? enc.encode(s) : s;

/** Replace each secret and its raw/base64/hex/urlencoded/json forms with <redacted>. */
export function redact(text: string | Uint8Array, secrets: SecretLike[] = []): string {
  let t = typeof text === "string" ? text : dec.decode(text);
  for (const s of secrets) {
    const r = raw(s);
    if (!r || r.length < 4) continue;
    for (const f of forms(r)) t = t.replaceAll(f, "<redacted>");
  }
  return t;
}

/** Absolute path of a binary: the config's pin if given, else a PATH lookup now. */
export async function resolveBin(name: string, pinned: string | null = null): Promise<string | null> {
  if (pinned) return (pinned.startsWith("/") && (await fs.isExecutableFile(pinned))) ? pinned : null;
  if (name.includes("/")) return (await fs.isExecutableFile(name)) ? name : null;
  for (const dir of (Deno.env.get("PATH") ?? DEFPATH).split(":")) {
    if (!dir) continue;
    const p = join(dir, name);
    if (await fs.isExecutableFile(p)) return p;
  }
  return null;
}
resolverRef.fn = resolveBin;

export function childEnv(auth: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of BASE_ENV) {
    const v = Deno.env.get(k);
    if (v !== undefined) env[k] = v;
  }
  env.PATH ??= DEFPATH;
  for (const [k, v] of Object.entries(auth)) if (typeof v === "string" && !v.includes("\x00")) env[k] = v;
  return env;
}

export interface RunOpts {
  stdin?: Uint8Array | Secret | null;
  timeout?: number; // seconds
  env?: Record<string, string>;
  secrets?: SecretLike[];
  cwd?: string | null;
  binary?: string | null;
  argvSecretOk?: boolean;
}
export type RunFn = (argv: string[], o?: RunOpts) => Promise<Result>;

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** Run argv[0] (resolved) with argv[1:]. Throws StoreError(unavailable) when the binary is missing and
 * StoreError(refused) when a secret would reach argv or env. */
export const runCli: RunFn = async (argv, o = {}) => {
  if (!argv.length || typeof argv[0] !== "string") throw new StoreError("no command", { kind: "error" });
  const secrets: SecretLike[] = [...(o.secrets ?? []), ...(o.stdin instanceof Secret ? [o.stdin] : [])];
  const raws = secrets.filter((s) => s instanceof Secret && s.length >= 4).map((s) => (s as Secret).revealStr());
  for (const a of argv) {
    if (typeof a !== "string") throw new StoreError("argv must be strings", { kind: "error" });
    if (!o.argvSecretOk && raws.some((r) => a.includes(r))) {
      throw new StoreError("refusing to put a secret on a command line", { kind: "refused" });
    }
  }
  for (const v of Object.values(o.env ?? {})) {
    if (raws.some((r) => String(v).includes(r))) {
      throw new StoreError("refusing to put a secret in a child's environment", { kind: "refused" });
    }
  }
  const exe = await resolveBin(argv[0], o.binary ?? null);
  if (!exe) throw new StoreError(`${basename(argv[0])} not found`, { kind: "unavailable" });
  const data = o.stdin instanceof Secret ? o.stdin.reveal() : o.stdin ?? null;
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(exe, {
      args: argv.slice(1),
      clearEnv: true,
      env: childEnv(o.env ?? {}),
      cwd: o.cwd ?? undefined,
      stdin: data !== null ? "piped" : "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
  } catch (e) {
    throw new StoreError(`${basename(argv[0])} could not start (${(e as Error).name})`, { kind: "unavailable" });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch { /* already gone */ }
  }, (o.timeout ?? 20) * 1000);
  try {
    if (data !== null) {
      const w = child.stdin.getWriter();
      try {
        await w.write(data);
        await w.close();
      } catch { /* the child closed stdin early */ }
    }
    const r = await child.output();
    return new Result(timedOut ? -9 : r.code, r.stdout, r.stderr, timedOut, secrets);
  } finally {
    clearTimeout(timer);
  }
};
setDefaultRunner(runCli);

/** A 0600 temp file holding the secret, in a 0700 dir under ~/.keyrack/run, removed after fn (finally).
 * Only for CLIs that can't read the value from stdin. */
export async function withSecretFile<T>(secret: Secret, home: string, fn: (path: string) => Promise<T>): Promise<T> {
  const path = await fs.tempFile0600(join(home, "run"), secret.reveal());
  try {
    return await fn(path);
  } finally {
    await fs.remove(path).catch(() => {});
  }
}
