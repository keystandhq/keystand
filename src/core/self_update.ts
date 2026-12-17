// `keystand update` for an install made by the curl installer (site/install.sh): download one release from
// GitHub, verify it exactly as install.sh does, unpack it here (no tar), and swap in the two binaries and the unpacked
// extension. Nothing from the feed or the network becomes a path or a command:
//   - the version comes from the signed feed's `release` block and must be digits and dots;
//   - every URL is RELEASE_BASE/download/v<version>/<fixed name>; RELEASE_BASE is a constant;
//   - SHA256SUMS must carry BOTH signatures (SSHSIG and raw Ed25519) by a pinned release key (release_verify.ts),
//     checked before the archive is downloaded; then the archive's SHA-256 must match its SHA256SUMS line;
//   - the archive may hold only regular files and folders under keystand-<version>-<target>/, no "..", no absolute
//     paths, no links, and must hold keystand and keystand-helper.
// Writes go through src/core/fs.ts: each binary to a temp name beside it, then renamed over the old one (a running
// binary keeps its old inode); the extension to a new folder that replaces the old one. A failure before the swap
// changes nothing.
import * as fs from "./fs.ts";
import { dirname, join } from "./path.ts";
import { RELEASE_KEYS, verifySums } from "./release_verify.ts";
import { RELEASE_HOSTS } from "../permissions.ts";

export const RELEASE_BASE = "https://github.com/keystandhq/keystand/releases";
export const BINARIES = ["keystand", "keystand-helper"];
/** Installed when the archive has them (keystand-playwright: releases before 1.0.16 had it for macOS only), never required. */
export const OPTIONAL_BINARIES = ["keystand-playwright"];
const MAX_DOWNLOAD = 256 * 1024 * 1024; // one archive is ~70 MB
const MAX_UNPACKED = 1024 * 1024 * 1024;

export class UpdateError extends Error {}

export type FetchBytes = (url: string) => Promise<Uint8Array>;

/** The release archive's target for this OS and CPU (tools/release.ts TARGETS), or null (Windows: install.ps1). */
export function releaseTarget(os: string, arch: string): string | null {
  const o = os === "darwin" ? "darwin" : os === "linux" ? "linux" : null;
  const a = arch === "aarch64" ? "arm64" : arch === "x86_64" ? "x64" : null;
  return o && a ? `${o}-${a}` : null;
}

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/;

export interface TarEntry {
  path: string;
  type: "file" | "dir";
  mode: number;
  data: Uint8Array;
}

export interface Release {
  version: string;
  name: string;
  /** path inside keystand-<version>-<target>/ -> contents */
  files: Map<string, { data: Uint8Array; mode: number }>;
}

// ---------------------------------------------------------------- tar

const dec = new TextDecoder();
const cstr = (b: Uint8Array) => {
  const z = b.indexOf(0);
  return dec.decode(z < 0 ? b : b.subarray(0, z));
};
const octal = (b: Uint8Array) => {
  const s = cstr(b).trim();
  if (!/^[0-7]*$/.test(s)) throw new UpdateError("the archive is not a tar file");
  return s ? parseInt(s, 8) : 0;
};

/** Every entry of a .tar.gz: ustar (with its prefix field) and pax path records; anything else is refused. */
export async function untarGz(gz: Uint8Array): Promise<TarEntry[]> {
  let tar: Uint8Array;
  try {
    const s = new Blob([gz as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
    tar = new Uint8Array(await new Response(s).arrayBuffer());
  } catch {
    throw new UpdateError("the archive is not a valid .tar.gz");
  }
  if (tar.length > MAX_UNPACKED) throw new UpdateError("the archive unpacks to more than 1 GB");
  const out: TarEntry[] = [];
  let o = 0, paxPath: string | null = null;
  while (o + 512 <= tar.length) {
    const h = tar.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== octal(h.subarray(148, 156))) throw new UpdateError("the archive has a damaged tar header");
    const size = octal(h.subarray(124, 136));
    const type = String.fromCharCode(h[156] || 48);
    const body = o + 512;
    if (body + size > tar.length) throw new UpdateError("the archive is truncated");
    const data = tar.slice(body, body + size);
    o = body + Math.ceil(size / 512) * 512;
    if (type === "x") { // pax: only the path record matters to us
      for (const rec of dec.decode(data).split("\n")) {
        const m = rec.match(/^\d+ path=(.*)$/);
        if (m) paxPath = m[1];
      }
      continue;
    }
    if (type === "g") continue;
    const prefix = dec.decode(h.subarray(257, 263)) === "ustar\0" ? cstr(h.subarray(345, 500)) : "";
    const path = paxPath ?? (prefix ? `${prefix}/${cstr(h.subarray(0, 100))}` : cstr(h.subarray(0, 100)));
    paxPath = null;
    if (type === "0") out.push({ path, type: "file", mode: octal(h.subarray(100, 108)), data });
    else if (type === "5") out.push({ path: path.replace(/\/+$/, ""), type: "dir", mode: 0o755, data });
    else throw new UpdateError(`the archive holds ${path}, which is not a plain file or folder; not installing`);
  }
  return out;
}

// ---------------------------------------------------------------- download + verify

const hex = async (b: Uint8Array) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource)),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");

/** Download keystand-<version>-<target>.tar.gz, verify it (see the top of this file) and unpack it in memory. */
export async function fetchVerifiedRelease(o: {
  version: string;
  target: string;
  fetchBytes: FetchBytes;
  keys?: Record<string, string>;
}): Promise<Release> {
  if (!VERSION_RE.test(o.version)) throw new UpdateError(`not a release version: ${JSON.stringify(o.version)}`);
  if (!/^(darwin|linux)-(arm64|x64)$/.test(o.target)) throw new UpdateError(`no release for ${o.target}`);
  const name = `keystand-${o.version}-${o.target}`;
  const url = `${RELEASE_BASE}/download/v${o.version}`;
  const sums = await o.fetchBytes(`${url}/SHA256SUMS`);
  let sig: Uint8Array, raw: Uint8Array;
  try {
    sig = await o.fetchBytes(`${url}/SHA256SUMS.sig`);
    raw = await o.fetchBytes(`${url}/SHA256SUMS.ed25519`);
  } catch {
    throw new UpdateError(`release ${o.version} is missing a signature over SHA256SUMS; not installing`);
  }
  try {
    await verifySums(sums, dec.decode(sig), raw, o.keys ?? RELEASE_KEYS);
  } catch (e) {
    throw new UpdateError(`release ${o.version}: ${(e as Error).message}; not installing`);
  }
  let want = "";
  for (const line of dec.decode(sums).split("\n")) {
    const m = line.match(/^([0-9a-f]{64}) [ *]?(\S+)$/);
    if (m && m[2] === `${name}.tar.gz`) want = m[1];
  }
  if (!want) throw new UpdateError(`SHA256SUMS has no line for ${name}.tar.gz; not installing`);
  const archive = await o.fetchBytes(`${url}/${name}.tar.gz`);
  const got = await hex(archive);
  if (got !== want) throw new UpdateError(`checksum mismatch for ${name}.tar.gz; not installing`);
  const files = new Map<string, { data: Uint8Array; mode: number }>();
  for (const e of await untarGz(archive)) {
    if (e.path === name) continue;
    const parts = e.path.split("/");
    if (!e.path.startsWith(`${name}/`) || parts.some((p) => p === ".." || p === ".") || e.path.includes("\\")) {
      throw new UpdateError(`the archive holds ${e.path}, outside ${name}/; not installing`);
    }
    if (e.type === "file") files.set(e.path.slice(name.length + 1), { data: e.data, mode: e.mode & 0o755 });
  }
  for (const b of BINARIES) {
    if (!files.has(b)) throw new UpdateError(`${name}.tar.gz has no ${b}; not installing`);
  }
  return { version: o.version, name, files };
}

/** The real download: https only, GitHub's redirect followed, a size cap. */
export const httpsFetch: FetchBytes = async (url) => {
  if (!url.startsWith(`${RELEASE_BASE}/`)) throw new UpdateError(`refusing to download ${url}`);
  let r: Response;
  try {
    r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(300_000) });
  } catch (e) {
    throw new UpdateError(`couldn't download ${url}: ${(e as Error).message}`);
  }
  if (!r.ok) {
    await r.body?.cancel();
    throw new UpdateError(`couldn't download ${url}: HTTP ${r.status}`);
  }
  const { hostname: host, protocol } = new URL(r.url);
  if (protocol !== "https:") throw new UpdateError(`the download was sent over ${protocol} not https; not installing`);
  if (!RELEASE_HOSTS.includes(host)) throw new UpdateError(`the download was sent to ${host}; not installing`);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length > MAX_DOWNLOAD) throw new UpdateError(`${url} is larger than expected; not installing`);
  return b;
};

// ---------------------------------------------------------------- install

/** Swap the release in: binaries into binDir, the extension (when the release has one) into extDir. */
export async function applyUpdate(
  rel: Release,
  o: { binDir: string; extDir: string },
): Promise<{ binaries: string[]; extension: string | null }> {
  const tag = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  // 1. stage everything first: a failure here changes nothing
  const staged: [string, string][] = [];
  try {
    for (const b of [...BINARIES, ...OPTIONAL_BINARIES.filter((b) => rel.files.has(b))]) {
      const tmp = join(o.binDir, `.${b}.new.${tag}`);
      await fs.writeBytes(tmp, rel.files.get(b)!.data);
      await fs.chmod(tmp, 0o755);
      staged.push([tmp, join(o.binDir, b)]);
    }
    const extFiles = [...rel.files].filter(([p]) => p.startsWith("extension/"));
    let extNew: string | null = null;
    if (extFiles.length) {
      extNew = `${o.extDir}.new.${tag}`;
      for (const [p, f] of extFiles) {
        await fs.writeBytes(join(extNew, p.slice("extension/".length)), f.data);
        await fs.chmod(join(extNew, p.slice("extension/".length)), f.mode & 0o111 ? 0o755 : 0o644);
      }
    }
    // 2. swap
    for (const [tmp, dest] of staged) await fs.rename(tmp, dest);
    staged.length = 0;
    if (extNew) {
      const old = `${o.extDir}.old.${tag}`;
      const had = await fs.exists(o.extDir);
      await fs.mkdirp(dirname(o.extDir));
      if (had) await fs.rename(o.extDir, old);
      await fs.rename(extNew, o.extDir);
      if (had) await fs.removeTree(old);
    }
    return { binaries: BINARIES.map((b) => join(o.binDir, b)), extension: extNew ? o.extDir : null };
  } catch (e) {
    for (const [tmp] of staged) await fs.remove(tmp).catch(() => {});
    await fs.removeTree(`${o.extDir}.new.${tag}`).catch(() => {});
    throw e;
  }
}
