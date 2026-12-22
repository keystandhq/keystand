// Using the Playwright Extension takes one more program, keystand-playwright, beside `keystand`. It can be missing (an
// install that never had it) or left behind (an updater before 1.0.16 could not replace it). `keystand pair playwright`
// asks here: check, and if it isn't there or is old, offer to add it from this version's signed release.
import * as fs from "../core/fs.ts";
import { dirname, join } from "../core/path.ts";
import { exeName, isWindows } from "../core/platform.ts";
import { resolveBin } from "../helper/stores/runner.ts";
import { type FetchBytes, fetchVerifiedRelease, httpsFetch, releaseTarget } from "../core/self_update.ts";
import { VERSION } from "../generated/build_info.ts";

export interface RunnerDeps {
  /** this is an installed `keystand`, not a checkout run with deno */
  compiled: boolean;
  binDir: string;
  version: string;
  target: string | null;
  windows: boolean;
  fetchBytes: FetchBytes;
  keys?: Record<string, string>;
  /** modification time in ms, or null when the file isn't there */
  mtime: (path: string) => Promise<number | null>;
  onPath: () => Promise<string | null>;
  ask: (q: string) => string | null;
  say: (s: string) => void;
}

const NAME = "keystand-playwright";
// files from one install or one update are written within seconds of each other
const SLACK_MS = 10 * 60 * 1000;

export async function runnerState(d: RunnerDeps): Promise<"ok" | "missing" | "old"> {
  if (!d.compiled || !d.binDir) return "ok";
  const beside = join(d.binDir, d.windows ? `${NAME}.exe` : NAME);
  const path = (await d.mtime(beside)) !== null ? beside : await d.onPath();
  if (!path) return "missing";
  const own = await d.mtime(join(d.binDir, d.windows ? "keystand.exe" : "keystand"));
  const theirs = await d.mtime(path);
  return own !== null && theirs !== null && dirname(path) === d.binDir && theirs < own - SLACK_MS ? "old" : "ok";
}

/** True when Playwright can be used now. False after saying why not and what to do. */
export async function ensureRunner(d: RunnerDeps): Promise<boolean> {
  const state = await runnerState(d);
  if (state === "ok") return true;
  d.say(
    state === "missing"
      ? "To use the Playwright Extension, Keystand needs one more program on this computer: keystand-playwright."
      : "The part of Keystand that talks to the Playwright Extension is from an older version and needs replacing.",
  );
  if (!d.target) {
    d.say(
      d.windows
        ? "Run the installer again and it will be added:  irm https://keystand.dev/install.ps1 | iex"
        : "There is no build of it for this computer yet.",
    );
    return false;
  }
  const a = (d.ask(`Download it from Keystand's signed release (about 90 MB) into ${d.binDir}? [Y/n]`) ?? "n")
    .trim().toLowerCase();
  if (a !== "" && a !== "y" && a !== "yes") {
    d.say("OK, nothing was downloaded. Run  keystand pair playwright  again when you want it.");
    return false;
  }
  d.say("Downloading...");
  const tmp = join(d.binDir, `.${NAME}.new.${Date.now().toString(36)}`);
  try {
    fs.allow(d.binDir);
    const rel = await fetchVerifiedRelease({
      version: d.version,
      target: d.target,
      fetchBytes: d.fetchBytes,
      keys: d.keys,
    });
    const f = rel.files.get(NAME);
    if (!f) {
      d.say(`The ${d.version} release has no ${NAME} for this computer yet. Try again after  keystand update`);
      return false;
    }
    await fs.writeBytes(tmp, f.data);
    await fs.chmod(tmp, 0o755);
    await fs.rename(tmp, join(d.binDir, NAME));
  } catch (e) {
    await fs.remove(tmp).catch(() => {});
    d.say(`It couldn't be added: ${(e as Error).message}`);
    d.say("Running the installer again also adds it:  curl -fsSL https://keystand.dev/install.sh | sh");
    return false;
  }
  d.say("Added. Signature and checksum OK.");
  return true;
}

export function realRunnerDeps(say: (s: string) => void, ask: (q: string) => string | null): RunnerDeps {
  let exe = "";
  try {
    exe = Deno.execPath();
  } catch { /* no exec path */ }
  return {
    compiled: import.meta.url.includes("/deno-compile-"),
    binDir: exe ? dirname(exe) : "",
    version: VERSION,
    target: releaseTarget(Deno.build.os, Deno.build.arch),
    windows: isWindows,
    fetchBytes: httpsFetch,
    mtime: async (p) => {
      try {
        fs.allow(dirname(p));
        return (await fs.stat(p))?.mtime ?? null;
      } catch {
        return null;
      }
    },
    onPath: () => resolveBin(exeName(NAME)).catch(() => null),
    ask,
    say,
  };
}
