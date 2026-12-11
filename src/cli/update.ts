// `keystand update [--json]`: this CLI's version and the extension's against the latest released ones, the fixed
// update command for how this binary was installed, and the restart reminder. Read-only: it downloads nothing, runs
// nothing and changes nothing (the human runs the printed command). The latest versions come from the signed feed's
// `release` block (src/core/update.ts) in the verified feed cache the helper keeps; the running helper (GET /version)
// adds the extensions connected to it. Exit 0.
import { dumps } from "../core/pyjson.ts";
import { result } from "../core/result.ts";
import { VERSION } from "../generated/build_info.ts";
import type { Incompatible, Side, VersionReport } from "../core/update.ts";
import { localVersionReport } from "../helper/versions.ts";
import { call, type Ctx, HelperDown } from "./next.ts";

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

export async function cmdUpdate(c: Ctx, f: Flags): Promise<number> {
  const rep = await localVersionReport(c.places); // this binary against the verified feed cache
  const hv = await helperView(c.home);
  const exts = hv?.extensions ?? [];
  const incompatible = exts.find((x) => x.incompatible)?.incompatible ?? null;
  const notes: string[] = [];
  // upgraded but not restarted: the helper still running is another build than this CLI
  const staleHelper = !!hv?.version && hv.version !== VERSION;
  if (staleHelper) notes.push(`the running helper is ${hv!.version} and this CLI is ${VERSION}: restart the helper`);
  if (!hv) notes.push("the helper isn't running: connected extensions unknown (keystand serve)");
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
