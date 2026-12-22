// Update indicator (keystand update, the helper's /version and /ext/version, the popup's update card). Pure: no
// network, no subprocess, no file access. What the latest released versions are comes only from the signed feed's
// optional `release` block ({cli, extension, minCli?, minExtension?}), which shares the feed's Ed25519 signature and
// anti-rollback; every string in it is validated here (digits and dots, short) before it is compared or shown.
// Nothing from the feed ever becomes a command: the update command is one of the fixed strings below, chosen by how
// this binary was installed. Keystand never downloads or runs an update on its own; the human runs the shown command
// (for the install script's installs that is `keystand update` itself, src/core/self_update.ts).
import { isObj } from "./recipe/lint_v1.ts";

/** The released versions the feed announces, already validated. */
export interface Release {
  cli?: string;
  extension?: string;
  minCli?: string;
  minExtension?: string;
}

/** CLI versions in the feed: semver digits only (X.Y.Z), at most 5 digits each. */
export const CLI_VERSION_RE = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
/** Extension versions in the feed: Chrome's format, 1 to 4 dot-separated integers, at most 5 digits each. */
export const EXT_VERSION_RE = /^\d{1,5}(\.\d{1,5}){0,3}$/;
/** This binary's own version (deno.json): X.Y.Z with an optional -prerelease (e.g. 2.0.0-phase4). */
const OWN_VERSION_RE = /^(\d{1,5}(?:\.\d{1,5}){0,3})(?:-([0-9A-Za-z.-]{1,32}))?$/;

const RELEASE_FIELDS: [keyof Release, RegExp][] = [
  ["cli", CLI_VERSION_RE],
  ["extension", EXT_VERSION_RE],
  ["minCli", CLI_VERSION_RE],
  ["minExtension", EXT_VERSION_RE],
];

/** The feed's `release` block, or null. Fail closed: any known field that isn't a valid version string, a minimum
 * above its latest, or no version at all drops the whole block. Unknown fields are ignored (a later format may add
 * some), and only the four known fields are kept. */
export function parseRelease(x: unknown): Release | null {
  if (!isObj(x)) return null;
  const out: Release = {};
  for (const [k, re] of RELEASE_FIELDS) {
    if (!(k in x) || x[k] === undefined) continue;
    const v = x[k];
    if (typeof v !== "string" || v.length > 23 || !re.test(v)) return null;
    out[k] = v;
  }
  if (!out.cli && !out.extension) return null;
  if (out.minCli && (!out.cli || cmpVersion(out.minCli, out.cli)! > 0)) return null;
  if (out.minExtension && (!out.extension || cmpVersion(out.minExtension, out.extension)! > 0)) return null;
  return out;
}

/** {nums, pre} for a version string (ours, the feed's or an extension's), or null when it isn't one. */
export function parseVersion(s: unknown): { nums: number[]; pre: string | null } | null {
  if (typeof s !== "string" || s.length > 48) return null;
  const m = s.match(OWN_VERSION_RE);
  if (!m) return null;
  return { nums: m[1].split(".").map(Number), pre: m[2] ?? null };
}

/** -1, 0 or 1 (a < b, equal, a > b); null when either isn't a version. Missing parts count as 0; a prerelease
 * (2.0.0-phase4) sorts before its release (2.0.0), and two prereleases of one release compare equal. */
export function cmpVersion(a: unknown, b: unknown): number | null {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return 0;
}

/** Is `latest` newer than `current`? false when either is unknown. */
export const isNewer = (latest: unknown, current: unknown): boolean => cmpVersion(latest, current) === 1;

// ------------------------------------------------------------------ install channel and the fixed commands

export type Channel = "brew" | "npm" | "curl" | "powershell" | "checkout" | "source";

/** The one command per channel. Fixed strings in the package: nothing from the feed or the helper's caller. */
export const UPDATE_COMMANDS: Record<Channel, string> = {
  brew: "brew upgrade keystand",
  npm: "npm install -g keystand",
  curl: "keystand update",
  powershell: "irm https://keystand.dev/install.ps1 | iex",
  checkout: "git pull && deno task compile",
  source: "git pull",
};

/** CLAUDE.md "Restart a running helper after upgrading": a helper started before the upgrade keeps running old code. */
export const RESTART_NOTE =
  "After upgrading, restart the helper: stop the running keystand serve, then start it again.";

/** How this binary was installed, from its executable path (and that path with symlinks resolved, when known).
 * `deno` running the sources (a git checkout) -> source; Homebrew's Cellar/prefix -> brew; inside node_modules (the npm
 * launcher's platform package) -> npm; <checkout>/dist/keystand (deno task compile) -> checkout; else the curl
 * installer (~/.local/bin, or wherever KEYSTAND_INSTALL_DIR put it); a Windows .exe -> the PowerShell installer. */
export function installChannel(execPath: string, realPath?: string | null): Channel {
  const paths = [execPath, realPath ?? ""].filter(Boolean).map((p) => p.replaceAll("\\", "/"));
  const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  if (/^deno(\.exe)?$/i.test(base(execPath.replaceAll("\\", "/")))) return "source";
  if (paths.some((p) => /\/Cellar\/|\/homebrew\/|\/\.?linuxbrew\//.test(p))) return "brew";
  if (paths.some((p) => p.includes("/node_modules/"))) return "npm";
  if (paths.some((p) => /\/dist\/keystand(-helper)?(\.exe)?$/.test(p))) return "checkout";
  // Windows: the PowerShell installer (%LOCALAPPDATA%\Keystand\bin) or the zip put somewhere by hand
  if (paths.some((p) => /\.exe$/i.test(p))) return "powershell";
  return "curl";
}

// ------------------------------------------------------------------ the report

export const VERSIONS_SCHEMA = "keystand.versions/1";

export interface Side {
  current: string | null;
  latest: string | null;
  updateAvailable: boolean;
  /** current is below the feed's minimum: this side no longer works with the current recipes or the other side */
  required: boolean;
}

export type Incompatible = null | "extension-old" | "helper-old" | "both";

export interface VersionReport {
  schema: string;
  cli: Side;
  extension: Side;
  engine: { helper: number; extension: number | null };
  incompatible: Incompatible;
  channel: Channel;
  command: string;
  restart: string;
  feedVersion: number | null;
}

function side(current: string | null, latest: string | undefined, min: string | undefined): Side {
  return {
    current,
    latest: latest ?? null,
    updateAvailable: current !== null && isNewer(latest, current),
    required: current !== null && min !== undefined && cmpVersion(current, min) === -1,
  };
}

/** A version string an extension reported (a request header): kept only when it is one. */
export const cleanExtVersion = (v: unknown): string | null =>
  typeof v === "string" && EXT_VERSION_RE.test(v) && v.length <= 23 ? v : null;

/** An engine number an extension reported, or null. */
export const cleanEngine = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 999 ? n : null;
};

/** What the helper (and `keystand update`) tells the extension and the human. The pair is incompatible when the
 * extension's engine is below the helper's (the helper refuses jobs it is too old for) or the extension is below the
 * feed's minExtension ("extension-old"), or this CLI is below the feed's minCli ("helper-old"). An extension engine
 * above the helper's is fine: the helper never sends a job its own engine does not know. */
export function versionReport(o: {
  cli: string;
  engine: number;
  release: Release | null;
  feedVersion: number | null;
  channel: Channel;
  extension?: { version: string | null; engine: number | null } | null;
}): VersionReport {
  const r = o.release ?? {};
  const ext = o.extension ?? null;
  const cli = side(parseVersion(o.cli) ? o.cli : null, r.cli, r.minCli);
  const extension = side(ext?.version ?? null, r.extension, r.minExtension);
  const extEngine = ext?.engine ?? null;
  const extOld = extension.required || (extEngine !== null && extEngine < o.engine);
  // A newer extension engine is NOT a reason to update the helper: this helper sends only jobs it knows, and the
  // extension runs every one of them (each engine only adds). Only the feed's minCli makes the helper too old.
  const helperOld = cli.required;
  return {
    schema: VERSIONS_SCHEMA,
    cli,
    extension,
    engine: { helper: o.engine, extension: extEngine },
    incompatible: extOld && helperOld ? "both" : extOld ? "extension-old" : helperOld ? "helper-old" : null,
    channel: o.channel,
    command: UPDATE_COMMANDS[o.channel],
    restart: RESTART_NOTE,
    feedVersion: o.feedVersion,
  };
}

/** The `release` block of the newest verified bundle that has a valid one (bundles newest first), with its version. */
export function releaseFrom(
  bundles: [string, Record<string, unknown>][],
): { release: Release; version: number } | null {
  for (const [, b] of bundles) {
    const r = parseRelease(b.release);
    if (r) return { release: r, version: Number(b.version) };
  }
  return null;
}
