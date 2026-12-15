// `keystand update [--json]`: this CLI's version and the extension's against the latest released ones, the fixed
// update command for how this binary was installed, and the restart reminder. Read-only: it downloads nothing, runs
// nothing and changes nothing (the human runs the printed command).
// `keystand update --install`: only when the person asks, and only for an install made by the curl installer
// (Homebrew, npm and a checkout keep their own command): the latest release the signed feed names is downloaded from
// GitHub and verified like install.sh does it (src/core/self_update.ts), the binaries and the unpacked extension in
// ~/.local/share/keystand/extension are swapped in, the helper is restarted when it runs as a login item, and the
// extension is asked to reload. The latest versions come from the signed feed's
// `release` block (src/core/update.ts) in the verified feed cache the helper keeps; the running helper (GET /version)
// adds the extensions connected to it. Exit 0.
import { dumps } from "../core/pyjson.ts";
import { result } from "../core/result.ts";
import { VERSION } from "../generated/build_info.ts";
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
    `${r.command}, then restart the helper (keystand update)`,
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

/** What `update --install` reaches outside itself; the tests pass fakes. */
export interface UpdateDeps {
  report: () => Promise<VersionReport>;
  target: string | null;
  binDir: string;
  extDir: string;
  keys?: Record<string, string>;
  fetchBytes: FetchBytes;
  /** true: restarted and answering; false: not run as a login item (the person restarts it) */
  restartHelper: (version: string) => Promise<boolean>;
  /** true: the extension was asked to reload */
  reloadExtension: () => Promise<boolean>;
}

function realDeps(c: Ctx): UpdateDeps {
  let exe = "";
  try {
    exe = Deno.execPath();
  } catch { /* no exec path: binDir "" is refused below */ }
  return {
    report: () => localVersionReport(c.places),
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

async function install(c: Ctx, d: UpdateDeps): Promise<number> {
  const rep = await d.report();
  if (rep.channel !== "curl") {
    c.err(`keystand: this Keystand was installed with ${rep.channel}; update it with: ${rep.command}`);
    return 1;
  }
  const latest = rep.cli.latest;
  if (latest === null) {
    c.err("keystand: latest version unknown: no verified feed with release information yet (keystand feed pull)");
    return 1;
  }
  if (!rep.cli.updateAvailable) {
    c.out(`Up to date (Keystand ${rep.cli.current}).`);
    return 0;
  }
  if (!d.target || !d.binDir) {
    c.err(`keystand: no release build for this system; update with: ${rep.command}`);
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
  if (await d.restartHelper(latest)) c.out("The helper was restarted and runs the new version.");
  else c.out("Restart the helper so it runs the new version: keystand start (or restart keystand-helper serve).");
  if (await d.reloadExtension()) c.out("The extension was asked to reload.");
  else c.out("Reload the extension: keystand reload, or its reload button in chrome://extensions.");
  return 0;
}

export async function cmdUpdate(c: Ctx, f: Flags, deps: Partial<UpdateDeps> = {}): Promise<number> {
  if (f["--install"]) return await install(c, { ...realDeps(c), ...deps });
  const rep = await (deps.report ?? (() => localVersionReport(c.places)))(); // this binary against the verified feed cache
  const hv = await helperView(c.home);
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
  c.out(`Keystand CLI: ${side(rep.cli)}`);
  for (const x of exts) c.out(`Extension (${x.profile}): ${side(x)}`);
  if (!exts.length && rep.extension.latest) c.out(`Extension: latest ${rep.extension.latest}`);
  for (const n of notes) c.out(`  note: ${n}`);
  if (cliUpdate || staleHelper) {
    if (cliUpdate) {
      c.out(`Update the CLI (installed with ${rep.channel}):`);
      c.out(`  ${rep.command}`);
    }
    c.out(rep.restart);
  }
  if (extUpdate) {
    c.out(
      "Update the extension: press Update now in the Keystand popup (Chrome Web Store copy), " +
        "or for a developer copy run git pull, then keystand reload.",
    );
  }
  if (!cliUpdate && !extUpdate && !staleHelper && rep.cli.latest !== null) c.out("Up to date.");
  return 0;
}
