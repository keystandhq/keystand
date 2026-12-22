// The only module that touches the file system. Every path is checked against a short list of roots
// (the Keystand data dir, the current folder, the dev recipe folder, files named on the command line).
// The compiled binary can't bake "~/.keystand" as a permission (Deno doesn't expand ~ or $HOME at runtime;
// docs/keystand-v2-plan.md §0), so this guard is what keeps reads narrow. tests/deno/fs_guard_test.ts fails if
// any other module calls Deno's file APIs.
import { dirname, isAbsolute, resolve, within } from "./path.ts";
import { aclUsers, icaclsArgs, isWindows, system32, toNative } from "./platform.ts";

const roots = new Set<string>();

export class FsDenied extends Error {}

/** Allow a folder (and everything in it) or a single file. */
export function allow(path: string): void {
  roots.add(resolve(path));
}

export function allowed(): string[] {
  return [...roots];
}

export function resetForTests(): void {
  roots.clear();
}

// chmod 0600/0700 on POSIX. On Windows there is no chmod: a path asked to be private (no group/other bits) is
// restricted to the current user with icacls (the runner registers how to spawn it; src/core/fs.ts may not spawn),
// anything else is left alone. Best effort: under %USERPROFILE% the default ACL already excludes other users.
type AclRunner = (exe: string, args: string[]) => Promise<boolean>;
let aclRunner: AclRunner | null = null;
export function setAclRunner(f: AclRunner | null): void {
  aclRunner = f;
}
/** Test hook: act as Windows for `secure` (the ACL commands are captured instead of run). */
let forceWin: boolean | null = null;
export function setWindowsForTests(v: boolean | null): void {
  forceWin = v;
}
async function secure(path: string, mode: number): Promise<void> {
  if (!(forceWin ?? isWindows)) return await Deno.chmod(path, mode);
  if ((mode & 0o077) !== 0 || !aclRunner) return;
  const exe = system32("icacls.exe"), users = aclUsers();
  if (!exe || !users.length) return;
  let isDir = false;
  try {
    isDir = (await Deno.stat(path)).isDirectory;
  } catch {
    /* gone: nothing to restrict */ return;
  }
  for (const user of users) {
    if (await aclRunner(exe, icaclsArgs(toNative(path, true), user, isDir)).catch(() => false)) return;
  }
}

function guard(path: string): string {
  const p = resolve(path);
  for (const r of roots) if (within(p, r)) return p;
  throw new FsDenied(`keystand: refusing to touch ${p} (outside Keystand's folders)`);
}

export async function readText(path: string): Promise<string> {
  return await Deno.readTextFile(guard(path));
}

export async function readBytes(path: string): Promise<Uint8Array> {
  return await Deno.readFile(guard(path));
}

export async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(guard(path));
    return true;
  } catch (e) {
    if (e instanceof FsDenied) throw e;
    return false;
  }
}

export async function isDir(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(guard(path))).isDirectory;
  } catch (e) {
    if (e instanceof FsDenied) throw e;
    return false;
  }
}

export async function isSymlink(path: string): Promise<boolean> {
  try {
    return (await Deno.lstat(guard(path))).isSymlink;
  } catch (e) {
    if (e instanceof FsDenied) throw e;
    return false;
  }
}

export async function mtime(path: string): Promise<number | null> {
  try {
    return (await Deno.stat(guard(path))).mtime?.getTime() ?? null;
  } catch (e) {
    if (e instanceof FsDenied) throw e;
    return null;
  }
}

/** Names in a folder ending with `suffix`, sorted (Python sorted(glob)). Missing folder: []. */
export async function list(dir: string, suffix = ""): Promise<string[]> {
  const d = guard(dir);
  const out: string[] = [];
  try {
    for await (const e of Deno.readDir(d)) if (e.name.endsWith(suffix) && (e.isFile || e.isSymlink)) out.push(e.name);
  } catch {
    return [];
  }
  return out.sort();
}

export async function mkdirp(dir: string, mode?: number): Promise<void> {
  const d = guard(dir);
  await Deno.mkdir(d, { recursive: true, ...(mode ? { mode } : {}) });
  if (mode) await secure(d, mode);
}

/** A tmp name beside `p`, unique per write: two writes of one file at once (two requests on the same project .env)
 * must never share a tmp file, or one renames it away while the other still chmods it (NotFound mid-revoke). */
export function tmpName(p: string): string {
  return `${p}.${crypto.randomUUID().slice(0, 8)}.tmp`;
}

async function dropTmp(tmp: string): Promise<void> {
  try {
    await Deno.remove(tmp);
  } catch { /* already renamed or never made */ }
}

/** Atomic write, 0600 from creation (tmp file + fsync + rename), like the Python _write_0600. */
export async function writeAtomic0600(path: string, text: string): Promise<void> {
  await writeAtomic0600Bytes(path, new TextEncoder().encode(text));
}

/** Atomic write with the default mode (tmp file + rename), like Python's `write_text` to a tmp name + os.replace
 * (`keystand init` writing a project's .keystand.json, which is safe to commit). */
export async function writeAtomic(path: string, text: string): Promise<void> {
  const p = guard(path);
  const tmp = tmpName(p);
  try {
    await Deno.writeTextFile(tmp, text);
    await Deno.rename(tmp, p);
  } catch (e) {
    await dropTmp(tmp);
    throw e;
  }
}

/** Plain write (output files such as converted recipes), creating folders. */
export async function writeText(path: string, text: string): Promise<void> {
  const p = guard(path);
  await Deno.mkdir(dirname(p), { recursive: true });
  await Deno.writeTextFile(p, text);
}

/** Binary write (a human's debug screenshot), creating folders. */
export async function writeBytes(path: string, data: Uint8Array): Promise<void> {
  const p = guard(path);
  await Deno.mkdir(dirname(p), { recursive: true });
  await Deno.writeFile(p, data);
}

/** Append text to a file that already exists (never creates it), keeping it 0600. */
export async function appendExisting0600(path: string, text: string): Promise<void> {
  const p = guard(path);
  const f = await Deno.open(p, { append: true });
  try {
    await f.write(new TextEncoder().encode(text));
  } finally {
    f.close();
  }
  await secure(p, 0o600);
}

export async function chmod(path: string, mode: number): Promise<void> {
  await secure(guard(path), mode);
}

/** Exclusive lock on `<path>` (flock, the same lock Python's fcntl.flock takes), released by the callback's end. */
export async function withLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  const p = guard(lockPath);
  await Deno.mkdir(dirname(p), { recursive: true });
  const f = await Deno.open(p, { read: true, write: true, create: true, mode: 0o600 });
  try {
    await f.lock(true);
    return await fn();
  } finally {
    f.close();
  }
}

/** Rename a file or folder (both ends guarded): the one-time ~/.keyrack -> ~/.keystand and keyrack.db -> keystand.db moves. */
export async function rename(from: string, to: string): Promise<void> {
  const a = guard(from), b = guard(to);
  await Deno.rename(a, b);
}

/** A symlink at `path` pointing to `target` (relative to the link's folder, e.g. ".keystand"); the link path is
 * guarded and the target must resolve inside an allowed root too. Deno needs full read and write permission. */
export async function symlink(target: string, path: string): Promise<void> {
  const p = guard(path);
  guard(isAbsolute(target) ? target : `${dirname(p)}/${target}`);
  await Deno.symlink(target, p);
}

/** Whether this process may move a data folder and leave a symlink behind: Deno grants symlinks only with
 * unscoped read and write (the Phase 4 binaries, deno task, tests); scoped binaries leave old folders alone. */
export function mayMoveFolders(): boolean {
  try {
    return Deno.permissions.querySync({ name: "write" }).state === "granted" &&
      Deno.permissions.querySync({ name: "read" }).state === "granted";
  } catch {
    return false;
  }
}

/** Path.resolve(): the real path when it exists, else the normalized absolute path. */
export async function realPath(path: string): Promise<string> {
  const p = guard(path);
  try {
    return await Deno.realPath(p);
  } catch {
    return p;
  }
}

// ---------- Phase 4 additions (stores, scan, SQLite) ----------

export interface DirEntry {
  name: string;
  isFile: boolean;
  isDir: boolean;
  isSymlink: boolean;
}

/** Every entry in a folder (files, folders, links), sorted by name. Missing/unreadable folder: null. */
export async function readDir(dir: string): Promise<DirEntry[] | null> {
  const d = guard(dir);
  const out: DirEntry[] = [];
  try {
    for await (const e of Deno.readDir(d)) {
      out.push({ name: e.name, isFile: e.isFile, isDir: e.isDirectory, isSymlink: e.isSymlink });
    }
  } catch {
    return null;
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export interface StatInfo {
  size: number;
  mtime: number | null;
  mode: number | null;
  isFile: boolean;
  isDir: boolean;
  isSymlink: boolean;
}

/** stat (follow = true) or lstat; null when missing or unreadable. */
export async function stat(path: string, follow = true): Promise<StatInfo | null> {
  const p = guard(path);
  try {
    const s = follow ? await Deno.stat(p) : await Deno.lstat(p);
    return {
      size: s.size,
      mtime: s.mtime?.getTime() ?? null,
      mode: s.mode ?? null,
      isFile: s.isFile,
      isDir: s.isDirectory,
      isSymlink: s.isSymlink,
    };
  } catch (e) {
    if (e instanceof FsDenied) throw e;
    return null;
  }
}

/** Delete a file (missing is fine). Returns true when something was removed. */
export async function remove(path: string): Promise<boolean> {
  const p = guard(path);
  try {
    await Deno.remove(p);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

/** A new 0600 file in a 0700 folder holding `data` (runner.secret_file). Returns its path; the caller removes it. */
export async function tempFile0600(dir: string, data: Uint8Array, prefix = "s-"): Promise<string> {
  const d = guard(dir);
  await Deno.mkdir(d, { recursive: true, mode: 0o700 });
  await secure(d, 0o700);
  const path = guard(await Deno.makeTempFile({ dir: d, prefix }));
  await secure(path, 0o600);
  const f = await Deno.open(path, { write: true, truncate: true });
  try {
    let off = 0;
    while (off < data.length) off += await f.write(data.subarray(off));
    await f.sync();
  } finally {
    f.close();
  }
  return path;
}

/** A new 0700 folder in `dir` (made 0700 too) holding one new 0600 file `name` with `data`, for a CLI that only reads a
 * secret from a file of a fixed name in its working folder (authsome onboard: `.env`). Returns the folder; the caller
 * removes it with removeTree in a finally. */
export async function tempDirWithFile0600(dir: string, name: string, data: Uint8Array, prefix = "d-"): Promise<string> {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(name) || name === "." || name === "..") throw new Error("bad file name");
  const d = guard(dir);
  await Deno.mkdir(d, { recursive: true, mode: 0o700 });
  await secure(d, 0o700);
  const sub = guard(await Deno.makeTempDir({ dir: d, prefix }));
  try {
    await secure(sub, 0o700);
    const path = guard(`${sub}/${name}`);
    const f = await Deno.open(path, { write: true, createNew: true, mode: 0o600 });
    try {
      await secure(path, 0o600);
      let off = 0;
      while (off < data.length) off += await f.write(data.subarray(off));
      await f.sync();
    } finally {
      f.close();
    }
  } catch (e) {
    await Deno.remove(sub, { recursive: true }).catch(() => {});
    throw e;
  }
  return sub;
}

/** Delete a folder and everything in it (missing is fine). Only inside the allowed roots, never a root itself. */
export async function removeTree(path: string): Promise<boolean> {
  const p = guard(path);
  if (roots.has(p)) throw new FsDenied(`keystand: refusing to remove ${p}`);
  try {
    await Deno.remove(p, { recursive: true });
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
}

/** Atomic 0600 write of bytes (the SQLite export, the env store). */
export async function writeAtomic0600Bytes(path: string, data: Uint8Array): Promise<void> {
  const p = guard(path);
  await Deno.mkdir(dirname(p), { recursive: true });
  const tmp = tmpName(p);
  try {
    const f = await Deno.open(tmp, { write: true, createNew: true, mode: 0o600 });
    try {
      let off = 0;
      while (off < data.length) off += await f.write(data.subarray(off));
      await f.sync();
    } finally {
      f.close();
    }
    await secure(tmp, 0o600);
    await Deno.rename(tmp, p);
  } catch (e) {
    await dropTmp(tmp);
    throw e;
  }
}

/** Path for the SQLite opener (src/core/db.ts): checked against the roots, folder created 0700. */
export async function dbPath(path: string): Promise<string> {
  const p = guard(path);
  await Deno.mkdir(dirname(p), { recursive: true, mode: 0o700 });
  return p;
}

/** The path to hand SQLite for a database at `path` (already checked by dbPath): its folder by real path,
 * because SQLite won't open a database through a symlinked folder, and ~/.keyrack is a symlink to ~/.keystand
 * after the rename. The real path must still lie under an allowed root's real path. File operations keep using
 * `path`. */
export async function sqlitePath(path: string): Promise<string> {
  const p = guard(path);
  const dir = dirname(p);
  const real = `${await Deno.realPath(dir)}/${p.slice(dir.length + 1)}`;
  for (const r of roots) { // each root's real path (a symlinked root; /var -> /private/var on macOS)
    let rr: string;
    try {
      rr = await Deno.realPath(r);
    } catch {
      continue;
    }
    if (within(real, rr)) return real;
  }
  throw new FsDenied(`keystand: refusing to touch ${real} (outside Keystand's folders)`);
}

/** shutil.which / os.access(X_OK) for the store runner: a stat of an absolute path, nothing read. Unguarded on
 * purpose (binaries live on PATH, outside Keystand's folders); returns only true/false. */
export async function isExecutableFile(path: string): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  try {
    const s = await Deno.stat(path);
    // Windows has no mode bits: a file with an executable extension (the caller adds PATHEXT ones) is executable
    if (isWindows) return s.isFile && /\.(exe|com|cmd|bat)$/i.test(path);
    return s.isFile && s.mode !== null && (s.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

// ---------- where/scan/fingerprint (src/helper/scan.ts, fingerprint.ts) ----------

/** Create a new file 0600, failing if it exists (os.open O_CREAT|O_EXCL, 0o600): the fingerprint salt file. */
export async function createExclusive0600(path: string, text: string): Promise<void> {
  const p = guard(path);
  const f = await Deno.open(p, { write: true, createNew: true, mode: 0o600 });
  try {
    const data = new TextEncoder().encode(text);
    let off = 0;
    while (off < data.length) off += await f.write(data.subarray(off));
  } finally {
    f.close();
  }
  await secure(p, 0o600);
}

/** os.listdir with the reason it failed: entries (sorted, symlinks classified by their target), or
 * "denied" (permissions / macOS privacy / the sandbox), "missing", "error". */
export async function readDirChecked(
  dir: string,
): Promise<{ entries: (DirEntry & { targetIsDir: boolean })[] } | { error: "denied" | "missing" | "error" }> {
  const d = guard(dir);
  const out: (DirEntry & { targetIsDir: boolean })[] = [];
  try {
    for await (const e of Deno.readDir(d)) {
      let targetIsDir = e.isDirectory;
      if (e.isSymlink) {
        try {
          targetIsDir = (await Deno.stat(`${d}/${e.name}`)).isDirectory;
        } catch {
          targetIsDir = false;
        }
      }
      out.push({ name: e.name, isFile: e.isFile, isDir: e.isDirectory, isSymlink: e.isSymlink, targetIsDir });
    }
  } catch (e) {
    if (e instanceof Deno.errors.PermissionDenied || e instanceof Deno.errors.NotCapable) return { error: "denied" };
    if (e instanceof Deno.errors.NotFound) return { error: "missing" };
    return { error: "error" };
  }
  return { entries: out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) };
}

/** Append text to a file, creating it (the env store adding a line to a project's .gitignore, like Python's
 * open(path, "a")). An existing file keeps its mode. */
export async function appendText(path: string, text: string): Promise<void> {
  const p = guard(path);
  await Deno.writeTextFile(p, text, { append: true, create: true });
}

/** Can this folder be listed? ("ok" | "denied" | "error"). os.listdir as a probe for `where`'s "couldn't read"
 * report: unguarded on purpose (a fixed scan place's parent, e.g. the home folder, isn't a root), and returns no
 * names, only whether listing worked. */
export async function canList(dir: string): Promise<"ok" | "denied" | "error"> {
  try {
    for await (const _ of Deno.readDir(dir)) break;
    return "ok";
  } catch (e) {
    if (e instanceof Deno.errors.PermissionDenied || e instanceof Deno.errors.NotCapable) return "denied";
    return "error";
  }
}
