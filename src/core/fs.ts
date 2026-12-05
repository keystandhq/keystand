// The only module that touches the file system. Every path is checked against a short list of roots
// (the Keyrack data dir, the current folder, the dev recipe folder, files named on the command line).
// The compiled binary can't bake "~/.keyrack" as a permission (Deno doesn't expand ~ or $HOME at runtime;
// docs/keyrack-v2-plan.md §0), so this guard is what keeps reads narrow. tests/deno/fs_guard_test.ts fails if
// any other module calls Deno's file APIs.
import { dirname, resolve, within } from "./path.ts";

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

function guard(path: string): string {
  const p = resolve(path);
  for (const r of roots) if (within(p, r)) return p;
  throw new FsDenied(`keyrack: refusing to touch ${p} (outside Keyrack's folders)`);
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
  if (mode) await Deno.chmod(d, mode);
}

/** Atomic write, 0600 from creation (tmp file + fsync + rename), like the Python _write_0600. */
export async function writeAtomic0600(path: string, text: string): Promise<void> {
  const p = guard(path);
  await Deno.mkdir(dirname(p), { recursive: true });
  const tmp = p + ".tmp";
  const f = await Deno.open(tmp, { write: true, create: true, truncate: true, mode: 0o600 });
  try {
    await f.write(new TextEncoder().encode(text));
    await f.sync();
  } finally {
    f.close();
  }
  await Deno.chmod(tmp, 0o600);
  await Deno.rename(tmp, p);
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

export async function chmod(path: string, mode: number): Promise<void> {
  await Deno.chmod(guard(path), mode);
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

/** Path.resolve(): the real path when it exists, else the normalized absolute path. */
export async function realPath(path: string): Promise<string> {
  const p = guard(path);
  try {
    return await Deno.realPath(p);
  } catch {
    return p;
  }
}
