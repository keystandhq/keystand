// Path helpers (no std dependency). Paths are handled with `/` everywhere inside Keystand; on Windows `\` is
// accepted as input and turned into `/` (Deno takes both), a drive (`C:/`) or UNC (`//server/share/`) root is kept,
// and comparisons ignore case. On macOS and Linux nothing changes. The `...For(…, win)` forms take the OS as an
// argument so the Windows rules are tested on any machine (tests/deno/windows_test.ts).
import { isWindows } from "./platform.ts";

/** Split off the root: ["/", rest] (absolute POSIX), ["C:/", rest] (Windows drive), ["//host/share/", rest] (UNC),
 * ["C:", rest] (drive-relative), or ["", p]. POSIX: the root is "/" or "". */
function splitRoot(p: string, win: boolean): [string, string] {
  if (!win) return [p.startsWith("/") ? "/" : "", p];
  let q = p.replaceAll("\\", "/");
  if (q.startsWith("//?/")) { // the verbatim prefix realPath may return: //?/C:/x or //?/UNC/host/share/x
    q = q.slice(4);
    if (q.startsWith("UNC/")) q = "//" + q.slice(4);
  }
  let m = q.match(/^([A-Za-z]:)(\/*)/);
  if (m) return [m[1] + (m[2] ? "/" : ""), q.slice(m[0].length)];
  m = q.match(/^\/\/([^/]+)\/+([^/]+)/);
  if (m) return [`//${m[1]}/${m[2]}/`, q.slice(m[0].length)];
  return [q.startsWith("/") ? "/" : "", q];
}

export function isAbsoluteFor(p: string, win: boolean): boolean {
  const [root] = splitRoot(p, win);
  return root.endsWith("/");
}
export const isAbsolute = (p: string): boolean => isAbsoluteFor(p, isWindows);

export function normalizeFor(p: string, win: boolean): string {
  const [root, rest] = splitRoot(p, win);
  const abs = root.endsWith("/");
  const out: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else if (!abs) out.push("..");
      continue;
    }
    out.push(part);
  }
  const s = out.join("/");
  if (abs) return root + s;
  if (root) return root + s; // "C:" + "dir" (drive-relative)
  return s || ".";
}
export const normalize = (p: string): string => normalizeFor(p, isWindows);

export function joinFor(win: boolean, ...parts: string[]): string {
  // a later absolute part does not reset the path (as before); on Windows `\` separators are accepted
  return normalizeFor(parts.filter((p) => p !== "").join("/"), win);
}
export function join(...parts: string[]): string {
  return joinFor(isWindows, ...parts);
}

export function resolveFor(p: string, cwd: string, win: boolean): string {
  return normalizeFor(isAbsoluteFor(p, win) ? p : `${cwd}/${p}`, win);
}
export function resolve(p: string, cwd: string = Deno.cwd()): string {
  return resolveFor(p, cwd, isWindows);
}

export function dirnameFor(p: string, win: boolean): string {
  const n = normalizeFor(p, win);
  const [root] = splitRoot(n, win);
  const i = n.lastIndexOf("/");
  if (i < 0) return root && !root.endsWith("/") ? root : ".";
  if (i < root.length) return root; // "/" or "C:/"
  return n.slice(0, i);
}
export const dirname = (p: string): string => dirnameFor(p, isWindows);

export function basename(p: string): string {
  const n = normalize(p);
  return n.slice(n.lastIndexOf("/") + 1);
}

/** File name without its last extension (Python Path.stem). */
export function stem(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(0, i) : b;
}

export function withinFor(p: string, root: string, win: boolean): boolean {
  let a = normalizeFor(p, win), r = normalizeFor(root, win);
  if (win) { // Windows paths are case-insensitive
    a = a.toLowerCase();
    r = r.toLowerCase();
  }
  return a === r || a.startsWith(r.endsWith("/") ? r : r + "/");
}
/** True if `p` is `root` or inside it (both absolute, normalized). */
export const within = (p: string, root: string): boolean => withinFor(p, root, isWindows);
