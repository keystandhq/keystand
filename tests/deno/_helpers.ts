// Shared test helpers: repo paths, temp HOMEs (never the real ~/.keyrack), the Python oracle, CLI runners.
import * as fs from "../../src/core/fs.ts";

export const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
/** The Python build: ./keystand-py after the Keystand rename, else ./keyrack (a checkout from before it). */
export const PY_SCRIPT = (() => {
  try {
    if (Deno.statSync(`${ROOT}/keystand-py`).isFile) return `${ROOT}/keystand-py`;
  } catch { /* not renamed yet */ }
  return `${ROOT}/keyrack`;
})();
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

/** Extra settings for pyCli/tsCli: env vars set over the clean env (e.g. PATH with the fake CLIs first, a dead
 * KEYRACK_NEXT_PORT), and pyPort: run the Python CLI through tests/deno/py_port.py with its helper port moved there
 * (the script hard-codes 8799, where a live helper may listen). */
export interface CliOpts {
  env?: Record<string, string>;
  pyPort?: number;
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
    env: { ...cleanEnv(home), ...extraEnv },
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

/** The Python side (tests/deno/py_oracle.py), with its own temp HOME. */
export async function oracle<T = unknown>(cmd: string, input?: unknown, args: string[] = []): Promise<T> {
  const home = await tempHome();
  const r = await run(
    "python3",
    [`${ROOT}/tests/deno/py_oracle.py`, cmd, ...args],
    home,
    input === undefined ? undefined : JSON.stringify(input),
  );
  if (r.code !== 0) throw new Error(`oracle ${cmd} failed:\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

/** The Python CLI (PY_SCRIPT) with HOME set. */
export async function pyCli(args: string[], home: string, cwd = ROOT, o: CliOpts = {}): Promise<Run> {
  const head = o.pyPort === undefined ? [PY_SCRIPT] : [`${ROOT}/tests/deno/py_port.py`, String(o.pyPort)];
  return await run("python3", [...head, ...args], home, undefined, cwd, o.env);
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

/** Fake store CLIs (tests/fakes/fakecli.py) for `security` and `secret-tool`, first on PATH: never the real
 * Keychain. Returns {path, state}; the state folder holds security.json etc. */
export async function fakeTools(home: string): Promise<{ path: string; state: string }> {
  const bin = `${home}/fakebin`, state = `${home}/fakestate`;
  await Deno.mkdir(bin, { recursive: true });
  await Deno.mkdir(state, { recursive: true });
  for (const t of ["security", "secret-tool"]) {
    await Deno.writeTextFile(
      `${bin}/${t}`,
      `#!/bin/sh\nexec python3 "${ROOT}/tests/fakes/fakecli.py" "${state}" "${t}" "$@"\n`,
    );
    await Deno.chmod(`${bin}/${t}`, 0o755);
  }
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
