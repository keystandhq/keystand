// The one way keystand runs an external CLI (kgstores/runner.py, MUST rules 3 and 4):
// - argv list only, no shell; the binary is resolved to an absolute path at call time (or pinned by the config);
// - the child's env is built from scratch: a small base (PATH, HOME, ...) plus only the auth variables the store
//   allows (`clearEnv: true`);
// - stdin is the data we supply or /dev/null; the child can't prompt (no TTY: stdin is a pipe or null);
// - a timeout kills the child (SIGKILL);
// - output is captured, never forwarded, and every message derived from it is redacted.
import * as fs from "../../core/fs.ts";
import { isAbsolute, join } from "../../core/path.ts";
import {
  baseEnvNames,
  exeCandidates,
  isBatchFile,
  isWindows,
  pathDelimiter,
  system32,
  taskkillArgs,
} from "../../core/platform.ts";
import { resolverRef, Secret, setDefaultRunner, StoreError } from "./base.ts";

export const BASE_ENV = baseEnvNames();
const DEFPATH = isWindows
  ? `${Deno.env.get("SystemRoot") ?? "C:\\Windows"}\\System32;${Deno.env.get("SystemRoot") ?? "C:\\Windows"}`
  : "/bin:/usr/bin";
const enc = new TextEncoder();
const dec = new TextDecoder();

export type SecretLike = Secret | string | Uint8Array;

export class Result {
  constructor(
    public rc: number,
    public out: Uint8Array,
    public err: Uint8Array,
    public timedOut: boolean,
    readonly secrets: SecretLike[] = [],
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
    // redact before cutting to one line: the last line of a multi-line secret would not match the whole value
    const t = redact(dec.decode(src), [...secrets, ...this.secrets]).trim();
    const lines = t ? t.split(/\r\n|\n|\r/) : [];
    return (lines.length ? lines[lines.length - 1] : `exit ${this.rc}`).slice(0, limit);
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
    out.add(dec.decode(b)); // a tool that trims its input echoes the value without our trailing newline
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
  // Windows: an executable is name.exe/.com/.cmd/.bat (PATHEXT), tried per folder, .exe first
  if (pinned) return isAbsolute(pinned) ? await firstExecutable([pinned]) : null;
  if (name.includes("/") || (isWindows && name.includes("\\"))) return await firstExecutable([name]);
  for (const dir of (Deno.env.get("PATH") ?? DEFPATH).split(pathDelimiter())) {
    // only absolute folders: a "." on PATH would let a project's own `op` or `gh` receive a key on stdin
    if (!dir || !isAbsolute(dir)) continue;
    const hit = await firstExecutable(exeCandidates(name).map((n) => join(dir, n)));
    if (hit) return hit;
  }
  return null;
}
async function firstExecutable(paths: string[]): Promise<string | null> {
  for (const p of paths.flatMap((x) => isWindows && !/\.(exe|com|cmd|bat)$/i.test(x) ? exeCandidates(x) : [x])) {
    if (await fs.isExecutableFile(p)) return p;
  }
  return null;
}

/** A .cmd/.bat runs through cmd.exe, which re-parses its command line: only plain argument characters go to one
 * (the store adapters already allowlist every identifier; this is the second check). */
export function batchArgsSafe(args: string[]): boolean {
  return args.every((a) => /^[A-Za-z0-9_.:/\\=@,+ -]*$/.test(a) && !a.includes(".."));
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
}
export type RunFn = (argv: string[], o?: RunOpts) => Promise<Result>;

const basename = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);

/** End a child and everything it started: SIGKILL on POSIX, `taskkill /T /F /PID` (from %SystemRoot%) on Windows. */
async function killTree(child: Deno.ChildProcess): Promise<void> {
  if (isWindows) {
    const exe = system32("taskkill.exe");
    if (exe) {
      try {
        await new Deno.Command(exe, {
          args: taskkillArgs(child.pid),
          clearEnv: true,
          env: {},
          stdin: "null",
          stdout: "null",
          stderr: "null",
        }).output();
        return;
      } catch { /* fall through to a plain kill */ }
    }
  }
  try {
    child.kill("SIGKILL");
  } catch { /* already gone */ }
}

/** How long a child's pipes may stay open after the child itself has ended (tests shorten it). */
export const pipes = { graceMs: 2000 };

/** `child.output()`, bounded: that waits for stdout and stderr to close, and a program the child started inherits both,
 * so a child that had exited (or been killed at its deadline) could keep a get waiting for as long as its own child
 * lived. Waits for the child, then gives the pipes a short grace and takes what has arrived. */
export async function outputOf(
  child: Deno.ChildProcess,
): Promise<{ code: number; stdout: Uint8Array; stderr: Uint8Array }> {
  const take = (s: ReadableStream<Uint8Array>) => {
    const rd = s.getReader();
    const parts: Uint8Array[] = [];
    const done = (async () => {
      for (;;) {
        const { done, value } = await rd.read();
        if (done) return;
        parts.push(value);
      }
    })().catch(() => {});
    return {
      done,
      bytes: () => {
        rd.cancel().catch(() => {});
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let i = 0;
        for (const p of parts) {
          out.set(p, i);
          i += p.length;
        }
        return out;
      },
    };
  };
  const out = take(child.stdout), err = take(child.stderr);
  const st = await child.status;
  let t: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([out.done, err.done]),
    new Promise<void>((r) => t = setTimeout(r, pipes.graceMs)),
  ]);
  clearTimeout(t);
  return { code: st.code, stdout: out.bytes(), stderr: err.bytes() };
}

// src/core/fs.ts may not spawn a process; on Windows it asks this to run icacls (restrict a file to its owner).
fs.setAclRunner(async (exe, args) => {
  try {
    const r = await new Deno.Command(exe, {
      args,
      clearEnv: true,
      env: { SystemRoot: Deno.env.get("SystemRoot") ?? "" },
      stdin: "null",
      stdout: "null",
      stderr: "null",
    }).output();
    return r.success;
  } catch {
    return false;
  }
});

/** Run argv[0] (resolved) with argv[1:]. Throws StoreError(unavailable) when the binary is missing and
 * StoreError(refused) when a secret would reach argv or env. */
export const runCli: RunFn = async (argv, o = {}) => {
  if (!argv.length || typeof argv[0] !== "string") throw new StoreError("no command", { kind: "error" });
  const secrets: SecretLike[] = [...(o.secrets ?? []), ...(o.stdin instanceof Secret ? [o.stdin] : [])];
  const raws = secrets.filter((s) => s instanceof Secret && s.length >= 4).map((s) => (s as Secret).revealStr());
  for (const a of argv) {
    if (typeof a !== "string") throw new StoreError("argv must be strings", { kind: "error" });
    if (raws.some((r) => a.includes(r))) {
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
  if (isWindows && isBatchFile(exe) && !batchArgsSafe(argv.slice(1))) {
    throw new StoreError(`${basename(argv[0])}: refusing odd characters in arguments for a .cmd shim`, {
      kind: "refused",
    });
  }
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
    void killTree(child);
  }, (o.timeout ?? 20) * 1000);
  try {
    if (data !== null) {
      const w = child.stdin.getWriter();
      try {
        await w.write(data);
        await w.close();
      } catch { /* the child closed stdin early */ }
    }
    const r = await outputOf(child);
    // a store's own auth token is in env: a tool that echoes it in an error must not show it
    const auth = Object.entries(o.env ?? {}).filter(([k, v]) =>
      /TOKEN|SECRET|PASSWORD|KEY|SESSION|CREDENTIAL/i.test(k) && String(v).length >= 8
    ).map(([, v]) => new Secret(String(v)));
    return new Result(timedOut ? -9 : r.code, r.stdout, r.stderr, timedOut, [...secrets, ...auth]);
  } finally {
    clearTimeout(timer);
  }
};
setDefaultRunner(runCli);

/** A 0600 temp file holding the secret, in a 0700 dir under ~/.keystand/run, removed after fn (finally).
 * Only for CLIs that can't read the value from stdin. */
export async function withSecretFile<T>(secret: Secret, home: string, fn: (path: string) => Promise<T>): Promise<T> {
  const path = await fs.tempFile0600(join(home, "run"), secret.reveal());
  try {
    return await fn(path);
  } finally {
    await fs.remove(path).catch(() => {});
  }
}

/** A fresh 0700 folder under ~/.keystand/run holding one 0600 file `name` with the secret, removed with everything in
 * it after fn (finally, also when fn throws). For a CLI that only reads a key from a file of a fixed name in its working
 * folder (authsome onboard reads `.env` there): run it with cwd = the folder. */
export async function withSecretDir<T>(
  secret: Secret,
  home: string,
  name: string,
  fn: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await fs.tempDirWithFile0600(join(home, "run"), name, secret.reveal());
  try {
    return await fn(dir);
  } finally {
    await fs.removeTree(dir).catch(() => {});
  }
}
