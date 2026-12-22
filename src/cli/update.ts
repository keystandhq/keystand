// `keystand update`: one command. This CLI's version and the extension's against the latest released ones; then, for
// an install made by the install script (Homebrew, npm and a checkout keep their own command, which is printed), when
// a newer release exists it is downloaded from GitHub and verified like install.sh does it
// (src/core/self_update.ts), the binaries and the unpacked extension in ~/.local/share/keystand/extension are swapped
// in, the helper is restarted when it runs as a login item, and the extension is asked to reload. It runs only when
// someone types it; nothing updates on its own.
// `--check` and `--json`: the report only, read-only (downloads nothing, changes nothing). `--install` is the 1.0.2
// spelling of the plain command, still accepted. The latest versions come from the signed feed's
// `release` block (src/core/update.ts) in the verified feed cache the helper keeps; the running helper (GET /version)
// adds the extensions connected to it. Exit 0.
import { dumps } from "../core/pyjson.ts";
import { result } from "../core/result.ts";
import { VERSION } from "../generated/build_info.ts";
import { ensureRunner, realRunnerDeps, runnerState } from "./pwrunner.ts";
import type { Incompatible, Side, VersionReport } from "../core/update.ts";
import { localVersionReport } from "../helper/versions.ts";
import { call, type Ctx, HelperDown } from "./next.ts";
import * as fs from "../core/fs.ts";
import { dirname, join } from "../core/path.ts";
import { homeDir } from "../core/platform.ts";
import {
  applyUpdate,
  type FetchBytes,
  fetchVerifiedRelease,
  httpsFetch,
  releaseTarget,
  UpdateError,
} from "../core/self_update.ts";
import { realAutostart } from "./autostart.ts";
import { usesBrowser } from "./browser.ts";
import { done as ending } from "./outcome.ts";

type Flags = Record<string, string | true>;
type Ext = Side & { profile: string; engine: number | null; incompatible: Incompatible };

const INCOMPATIBLE: Record<string, string> = {
  "extension-old": "The Keystand extension is older than this CLI: update the extension.",
  "helper-old": "This Keystand CLI is older than the extension: update the CLI.",
  both: "The Keystand CLI and extension don't match: update both.",
};

/** One line for `keystand doctor` when a newer CLI is released (null otherwise): [text, next step]. */
export function doctorUpdateLine(r: VersionReport): [string, string] | null {
  if (!r.cli.updateAvailable && !r.cli.required) return null;
  return [
    `Keystand ${r.cli.latest} is available (this is ${r.cli.current})` +
    (r.cli.required ? "; this one is too old" : ""),
    r.channel === "curl" ? "keystand update" : `${r.command}, then restart the helper (keystand update)`,
  ];
}

const side = (s: Side) =>
  s.current === null
    ? "unknown"
    : s.latest === null
    ? `${s.current} (latest unknown)`
    : s.updateAvailable
    ? `${s.current}, ${s.latest} available` + (s.required ? " (required)" : "")
    : `${s.current} (up to date)`;

/** The extensions the running helper sees, from its /version (null when no helper, or an older one without it). */
async function helperView(home: string): Promise<{ version: string | null; extensions: Ext[] } | null> {
  try {
    const [hs, health] = await call(home, "GET", "/health", undefined, 3000);
    const version = hs === 200 && typeof health?.version === "string" && health.version.length <= 48
      ? health.version
      : null;
    const [st, d] = await call(home, "GET", "/version", undefined, 5000);
    const extensions = st === 200 && Array.isArray(d?.extensions) ? d.extensions as Ext[] : [];
    return { version, extensions };
  } catch (e) {
    if (!(e instanceof HelperDown) && (e as Error).name !== "TimeoutError") throw e;
    return null;
  }
}

/** What `keystand update` reaches outside itself; the tests pass fakes. */
export interface UpdateDeps {
  report: () => Promise<VersionReport>;
  /** the running helper's version and connected extensions (null: not running) */
  helper: () => Promise<{ version: string | null; extensions: Ext[] } | null>;
  target: string | null;
  binDir: string;
  extDir: string;
  keys?: Record<string, string>;
  fetchBytes: FetchBytes;
  /** true: restarted and answering; false: not run as a login item (the person restarts it) */
  restartHelper: (version: string) => Promise<boolean>;
  /** true: the extension was asked to reload */
  reloadExtension: () => Promise<boolean>;
  /** keystand-playwright is missing or left behind by an older updater: offer to add it (src/cli/pwrunner.ts) */
  fixRunner: () => Promise<void>;
}

function realDeps(c: Ctx): UpdateDeps {
  let exe = "";
  try {
    exe = Deno.execPath();
  } catch { /* no exec path: binDir "" is refused below */ }
  return {
    report: () => localVersionReport(c.places),
    helper: () => helperView(c.home),
    target: releaseTarget(Deno.build.os, Deno.build.arch),
    binDir: exe ? dirname(exe) : "",
    extDir: join(homeDir() ?? "", ".local", "share", "keystand", "extension"),
    fetchBytes: httpsFetch,
    restartHelper: async (version) => {
      const api = realAutostart();
      if (!api || (await api.status()) !== "on") return false;
      await api.on(); // unload + load the login item: the new binary starts
      for (let i = 0; i < 80; i++) {
        try {
          const [st, h] = await call(c.home, "GET", "/health", undefined, 2000);
          if (st === 200 && h?.version === version) return true;
        } catch { /* still starting */ }
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    },
    fixRunner: async () => {
      const r = realRunnerDeps(c.out, (q) => prompt(q));
      if ((await runnerState(r)) === "ok") return;
      if (Deno.stdin.isTerminal()) await ensureRunner(r);
      else c.out("The Playwright part of Keystand needs adding: run  keystand update  in your own terminal.");
    },
    reloadExtension: async () => {
      try {
        const [st] = await call(c.home, "POST", "/reload", {}, 30_000);
        return st < 400;
      } catch {
        return false;
      }
    },
  };
}

/** Install rep.cli.latest (a curl install with a newer release; the caller checked). */
async function install(c: Ctx, d: UpdateDeps, rep: VersionReport): Promise<number> {
  const latest = rep.cli.latest!;
  if (!d.target || !d.binDir) {
    c.err("keystand: no release build for this system; update with: curl -fsSL https://keystand.dev/install.sh | sh");
    return 1;
  }
  c.out(`Installing Keystand ${latest} (this is ${rep.cli.current}) from GitHub...`);
  try {
    fs.allow(d.binDir);
    fs.allow(dirname(d.extDir));
    const rel = await fetchVerifiedRelease({
      version: latest,
      target: d.target,
      fetchBytes: d.fetchBytes,
      keys: d.keys,
    });
    c.out("Signature and checksum OK.");
    const done = await applyUpdate(rel, { binDir: d.binDir, extDir: d.extDir });
    c.out(`Keystand ${latest} installed: ${done.binaries.join(", ")}`);
    if (done.extension) c.out(`Chrome extension (unpacked): ${done.extension}`);
  } catch (e) {
    if (!(e instanceof UpdateError) && !(e instanceof fs.FsDenied) && !(e instanceof Deno.errors.PermissionDenied)) {
      throw e;
    }
    c.err(`keystand: ${(e as Error).message.replace(/^keystand: /, "")}`);
    if (!/not installing/.test((e as Error).message)) c.err("keystand: nothing was changed; not installing");
    return 1;
  }
  const restarted = await d.restartHelper(latest);
  // someone who paired the Playwright way has no Keystand extension to hear about
  if ((await usesBrowser(c.home)) !== "playwright") {
    if (await d.reloadExtension()) c.out("The Keystand extension was asked to reload.");
    else c.out("If you loaded the Keystand extension yourself, press its reload button in chrome://extensions.");
  }
  if (restarted) ending(c, `Keystand is up to date (${latest})`, "nothing to do");
  else {ending(
      c,
      `Keystand ${latest} is installed, but the old one is still running`,
      "keystand stop && keystand start",
      "wait",
    );}
  return 0;
}

export async function cmdUpdate(c: Ctx, f: Flags, deps: Partial<UpdateDeps> = {}): Promise<number> {
  const d: UpdateDeps = { ...realDeps(c), ...deps };
  const rep = await d.report(); // this binary against the verified feed cache
  if (!f["--json"] && !f["--check"] && rep.channel === "curl" && rep.cli.updateAvailable) {
    return await install(c, d, rep);
  }
  const hv = await d.helper();
  const playwright = (await usesBrowser(c.home)) === "playwright";
  const exts = hv?.extensions ?? [];
  const incompatible = exts.find((x) => x.incompatible)?.incompatible ?? null;
  const notes: string[] = [];
  // upgraded but not restarted: the helper still running is another build than this CLI
  const staleHelper = !!hv?.version && hv.version !== VERSION;
  if (staleHelper) notes.push(`the running helper is ${hv!.version} and this CLI is ${VERSION}: restart the helper`);
  if (!hv) notes.push("Keystand isn't running: connected extensions unknown (keystand start)");
  if (rep.cli.latest === null && rep.extension.latest === null) {
    notes.push("latest versions unknown: no verified feed with release information yet (keystand feed pull)");
  }
  if (incompatible) notes.push(INCOMPATIBLE[incompatible]);
  const cliUpdate = rep.cli.updateAvailable || rep.cli.required || incompatible === "helper-old" ||
    incompatible === "both";
  const extUpdate = exts.some((x) => x.updateAvailable || x.required) || incompatible === "extension-old" ||
    incompatible === "both";
  if (f["--json"]) {
    const doc = result("ok", { action: "update", notes });
    const versions = {
      ...rep,
      incompatible,
      extensions: exts,
      helperVersion: hv?.version ?? null,
      updateCli: cliUpdate || staleHelper,
      updateExtension: extUpdate,
    };
    c.out(dumps({ ...doc, versions }, { indent: 2 }));
    return 0;
  }
  // for a person: what there is, then one outcome line and one Next line; nothing about the other browser's way
  if (!f["--check"] && !cliUpdate && rep.channel === "curl") await d.fixRunner();
  const shown = playwright ? [] : exts;
  for (const x of shown) c.out(`Keystand extension (${x.profile}): ${side(x)}`);
  const extNow = !playwright && extUpdate;
  const dev = rep.channel === "checkout" || rep.channel === "source";
  if (!hv) c.out("Keystand isn't running right now.");
  if (cliUpdate) {
    if (rep.cli.latest) c.out(`You have ${rep.cli.current}. ${rep.cli.latest} is out.`);
    c.out("Once it's upgraded, restart it with: keystand stop && keystand start");
  }
  if (extNow && incompatible === "extension-old") c.out(INCOMPATIBLE[incompatible]);
  if (cliUpdate) ending(c, "A newer Keystand is out", rep.command, "wait");
  else if (staleHelper) ending(c, "Almost done: Keystand needs a restart", "keystand stop && keystand start", "wait");
  else if (extNow) {
    ending(
      c,
      "The Keystand extension needs an update",
      dev ? "git pull, then keystand reload" : "click Update now in the Keystand popup in Chrome",
      "wait",
    );
  } else if (rep.cli.latest === null) {
    ending(
      c,
      `Couldn't check for a newer Keystand (you have ${rep.cli.current})`,
      hv ? "keystand feed pull" : "keystand start",
      "wait",
    );
  } else ending(c, `Keystand is up to date (${rep.cli.current})`, "nothing to do");
  return 0;
}
