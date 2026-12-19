// Shared test helpers: repo paths, temp HOMEs (never the real ~/.keyrack), CLI runners, the fake store CLIs.
import * as fs from "../../src/core/fs.ts";

export const ROOT = decodeURIComponent(new URL("../..", import.meta.url).pathname)
  .replace(/^\/([A-Za-z]:)/, "$1") // file:///C:/x on Windows
  .replace(/\/$/, "");
export const FIX = `${ROOT}/tests/fixtures`;

/** Let src/core/fs.ts touch the repo and the temp folder (tests run with broad Deno permissions). */
export function allowTestRoots(...extra: string[]) {
  fs.allow(ROOT);
  fs.allow(Deno.env.get("TMPDIR") ?? "/tmp");
  fs.allow("/tmp");
  fs.allow("/private");
  // With TMPDIR unset (ssh, launchd) the OS temp dir is e.g. /var/folders/..: allow wherever makeTempDir really lands.
  try {
    const probe = Deno.makeTempDirSync({ prefix: "keyrack-deno-test-root-" });
    const real = Deno.realPathSync(probe);
    Deno.removeSync(probe);
    fs.allow(real.slice(0, real.lastIndexOf("/")) || "/");
    fs.allow(probe.slice(0, probe.lastIndexOf("/")) || "/");
  } catch { /* keep the static list */ }
  for (const e of extra) fs.allow(e);
}

export async function tempHome(): Promise<string> {
  return await Deno.makeTempDir({ prefix: "keyrack-deno-test-home-" });
}

function cleanEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(Deno.env.toObject())) {
    if (!k.startsWith("KEYSTAND_") && !k.startsWith("KEYRACK_") && !k.startsWith("KEYGAL_")) env[k] = v;
  }
  env.HOME = home;
  env.DO_NOT_TRACK = "1"; // CLIs under test never record or send anonymous telemetry (telemetry_test.ts unsets it)
  return env;
}

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** Extra settings for tsCli: env vars set over the clean env (e.g. PATH with the fake CLIs first, a dead
 * KEYRACK_NEXT_PORT). */
export interface CliOpts {
  env?: Record<string, string>;
}

async function run(
  cmd: string,
  args: string[],
  home: string,
  stdin?: string,
  cwd = ROOT,
  extraEnv: Record<string, string> = {},
): Promise<Run> {
  const p = new Deno.Command(cmd, {
    args,
    cwd,
    // dev mode is explicit now (KEYSTAND_DEV=1): the CLI under test serves the checkout's recipes, as a run from a
    // checkout used to by itself, unless the test chose a *_DEV value of its own
    env: {
      ...cleanEnv(home),
      ...(Object.keys(extraEnv).some((k) => /^(KEYSTAND|KEYRACK|KEYGAL)_DEV$/.test(k)) ? {} : { KEYSTAND_DEV: "1" }),
      ...extraEnv,
    },
    clearEnv: true,
    stdin: stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (stdin !== undefined) {
    const w = p.stdin.getWriter();
    await w.write(new TextEncoder().encode(stdin));
    await w.close();
  }
  const o = await p.output();
  const d = new TextDecoder();
  return { code: o.code, stdout: d.decode(o.stdout), stderr: d.decode(o.stderr) };
}

/** The TS CLI from source with HOME set. */
export async function tsCli(args: string[], home: string, cwd = ROOT, o: CliOpts = {}): Promise<Run> {
  const a = ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, ...args];
  return await run(Deno.execPath(), a, home, undefined, cwd, o.env);
}

export async function bin(
  path: string,
  args: string[],
  home: string,
  cwd = ROOT,
  extraEnv: Record<string, string> = {},
): Promise<Run> {
  return await run(path, args, home, undefined, cwd, extraEnv);
}

export async function readJson(path: string): Promise<any> {
  return JSON.parse(await Deno.readTextFile(path));
}

export async function listJson(dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(dir)) if (e.isFile && e.name.endsWith(".json")) out.push(`${dir}/${e.name}`);
  return out.sort();
}

let denoDir = "";
/** Deno's cache folder, found once (before any test moves HOME): the fake CLIs run with it under a scratch env. */
function denoCacheDir(): string {
  if (denoDir) return denoDir;
  denoDir = Deno.env.get("DENO_DIR") ?? "";
  if (!denoDir) {
    const o = new Deno.Command(Deno.execPath(), { args: ["info", "--json"], stdout: "piped", stderr: "null" })
      .outputSync();
    denoDir = JSON.parse(new TextDecoder().decode(o.stdout)).denoDir;
  }
  return denoDir;
}

const FAKECLI = `${ROOT}/tests/fakes/fakecli.ts`;
let fakeBinPath = "";
/** tests/fakes/fakecli.ts compiled once (`deno compile`) per content and Deno version, kept beside Deno's cache:
 * one binary for every test process and every run, so a fake call is an exec of that binary and never a `deno run`
 * of the source (each of which reads and locks DENO_DIR's caches, slow when many run at once). The first process
 * that needs it compiles it (a few seconds, once); the others don't wait for it: the wrappers run the binary when it
 * is there and `deno run` the source until then. Returns the binary's path (which may not exist yet). */
function compiledFakePath(): string {
  if (fakeBinPath) return fakeBinPath;
  const src = Deno.readFileSync(FAKECLI);
  let h = 0x811c9dc5, g = 0x01000193; // two FNV-1a variants (sync: crypto.subtle is async)
  for (const b of new TextEncoder().encode(Deno.version.deno)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  for (const b of src) {
    h = Math.imul(h ^ b, 0x01000193) >>> 0;
    g = Math.imul(g ^ b, 0x5bd1e995) >>> 0;
  }
  const dir = `${denoCacheDir()}/keystand-fakecli/${h.toString(16).padStart(8, "0")}${g.toString(16).padStart(8, "0")}`;
  fakeBinPath = `${dir}/fakecli`;
  try {
    Deno.statSync(fakeBinPath);
    return fakeBinPath;
  } catch { /* not built yet */ }
  const lock = `${dir}.lock`;
  try {
    Deno.mkdirSync(`${denoCacheDir()}/keystand-fakecli`, { recursive: true });
    try {
      Deno.mkdirSync(lock);
    } catch {
      // another process is compiling it; a lock left by a killed one (over 2 minutes old) is taken over
      const age = Date.now() - (Deno.statSync(lock).mtime?.getTime() ?? Date.now());
      if (age < 120_000) return fakeBinPath;
      Deno.removeSync(lock, { recursive: true });
      Deno.mkdirSync(lock);
    }
    try {
      Deno.mkdirSync(dir, { recursive: true });
      const tmp = `${dir}/fakecli.tmp-${Deno.pid}`;
      const o = new Deno.Command(Deno.execPath(), {
        args: ["compile", "--quiet", "--no-config", "--no-lock", "--no-prompt", "-A", "-o", tmp, FAKECLI],
        env: { DENO_DIR: denoCacheDir() },
        stdout: "null",
        stderr: "null",
      }).outputSync();
      if (o.success) Deno.renameSync(tmp, fakeBinPath); // atomic: a wrapper never runs a half-written binary
      else Deno.removeSync(tmp, { recursive: true });
    } finally {
      Deno.removeSync(lock, { recursive: true });
    }
  } catch { /* no binary (offline compile, read-only cache): the wrappers keep running the source */ }
  return fakeBinPath;
}

/** The sh wrapper for one fake tool (tests/fakes/fakecli.ts). It runs the compiled fake (compiledFakePath) when it
 * exists, else Deno by absolute path with its own DENO_DIR; either works under the stores runner's
 * env-from-scratch, even with PATH set to nothing but a fakes folder. FAKECLI_PATH carries the PATH the caller
 * really passed (the fake records that, not Deno's); the fake drops DENO_DIR and FAKECLI_PATH from what it records,
 * so both ways record the same call. */
export function fakeWrapperText(state: string, tool: string): string {
  const bin = compiledFakePath();
  return [
    "#!/bin/sh",
    'if [ "${PATH+x}" = x ]; then FAKECLI_PATH="P$PATH"; else FAKECLI_PATH=U; fi',
    "export FAKECLI_PATH",
    `if [ -x "${bin}" ]; then exec "${bin}" "${state}" "${tool}" "$@"; fi`,
    `DENO_DIR="${denoCacheDir()}" exec "${Deno.execPath()}" run --quiet --no-config --no-lock --no-prompt -A ` +
    `"${FAKECLI}" "${state}" "${tool}" "$@"`,
    "",
  ].join("\n");
}

/** Write fake tool wrappers into dir (mode 0755). */
export async function writeFakeWrappers(dir: string, state: string, tools: string[]): Promise<void> {
  for (const t of tools) {
    await Deno.writeTextFile(`${dir}/${t}`, fakeWrapperText(state, t));
    await Deno.chmod(`${dir}/${t}`, 0o755);
  }
}

/** Fake store CLIs (tests/fakes/fakecli.ts) for `security` and `secret-tool`, first on PATH: never the real
 * Keychain. Returns {path, state}; the state folder holds security.json etc. */
export async function fakeTools(home: string): Promise<{ path: string; state: string }> {
  const bin = `${home}/fakebin`, state = `${home}/fakestate`;
  await Deno.mkdir(bin, { recursive: true });
  await Deno.mkdir(state, { recursive: true });
  await writeFakeWrappers(bin, state, ["security", "secret-tool"]);
  return { path: `${bin}:${Deno.env.get("PATH") ?? ""}`, state };
}

/** A port nothing listens on (bound, then released). */
export function deadPort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const p = (l.addr as Deno.NetAddr).port;
  l.close();
  return p;
}

/** Run a command with exactly this env (no inherited KEYRACK_*). */
export async function runEnv(
  cmd: string,
  args: string[],
  env: Record<string, string>,
  cwd: string,
  stdin?: string,
): Promise<Run> {
  const p = new Deno.Command(cmd, {
    args,
    cwd,
    env,
    clearEnv: true,
    stdin: stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (stdin !== undefined) {
    const w = p.stdin.getWriter();
    await w.write(new TextEncoder().encode(stdin));
    await w.close();
  }
  const o = await p.output();
  const d = new TextDecoder();
  return { code: o.code, stdout: d.decode(o.stdout), stderr: d.decode(o.stderr) };
}

/** Repo recipes that bake in one account's org/project slug and await re-learning in another account (an error at the
 * verified lint tier). Pinned: shrink this list, never grow it. */
export const PERSONAL_SLUG_PENDING = ["composio", "e2b", "logfire", "trigger-dev"];
export const notPendingSlug = (e: string) => !/looks like one account's own org/.test(e);
