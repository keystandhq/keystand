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

/** The sh wrapper for one fake tool (tests/fakes/fakecli.ts). Deno is called by absolute path with its own
 * DENO_DIR, so it works under the stores runner's env-from-scratch, even with PATH set to nothing but a fakes
 * folder; FAKECLI_PATH carries the PATH the caller really passed (the fake records that, not Deno's). */
export function fakeWrapperText(state: string, tool: string): string {
  return [
    "#!/bin/sh",
    'if [ "${PATH+x}" = x ]; then FAKECLI_PATH="P$PATH"; else FAKECLI_PATH=U; fi',
    "export FAKECLI_PATH",
    `DENO_DIR="${denoCacheDir()}" exec "${Deno.execPath()}" run --quiet --no-config --no-lock --no-prompt -A ` +
    `"${ROOT}/tests/fakes/fakecli.ts" "${state}" "${tool}" "$@"`,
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
