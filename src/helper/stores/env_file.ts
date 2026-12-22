// .env file in the project (kgstores/env_file.py; today's default delivery).
//
// - Written atomically, 0600 from creation (fs.writeAtomic0600); other lines are kept.
// - Single-line values only; the final path component must not be a symlink.
// - If the folder is a git repo, the file is added to .gitignore and verified ignored (and not tracked) *before*
//   the value is written; otherwise Keystand refuses.
// - The pointer names the project by id (salted hash of its root) and the variable, never a path.
// - Revoke removes the line only if its value still hashes to the ledger's sha256.
// - A line for the variable that holds someone else's value (not the key being written, not a ledger copy, not an
//   empty or placeholder value) is left alone: the write is refused, and before a mint get stops with name_taken.
// Every file touch goes through src/core/fs.ts, so the caller allows the project root (fs.allow) first.
import * as fs from "../../core/fs.ts";
import { FsDenied } from "../../core/fs.ts";
import { userHome } from "../../core/compat.ts";
import { basename, dirname, isAbsolute, join, normalize, within } from "../../core/path.ts";
import {
  Caps,
  type HeldRow,
  type KeyCtx,
  type Owner,
  type Pointer,
  pointer,
  Secret,
  Store,
  StoreError,
  StoreStatus,
  valid,
  validate,
} from "./base.ts";
import { runCli } from "./runner.ts";
import { scopeOf, sha256Hex } from "./_py.ts";

export const SAFE_VALUE = /^[A-Za-z0-9_\-.:+/=~@%^,]+$/;
export const ENV_NAME = /^(\.env[A-Za-z0-9_.-]{0,60}|[A-Za-z0-9_.-]{1,60}\.env)$/;
/** The one honest line about .env, wherever a user or an agent learns about stores (`keystand stores`, `init`, the
 * docs, the skill): a plaintext file in the project is readable by any agent with file access. */
export const ENV_WARNING = ".env: supported, but any agent that can read files can read it. Prefer a vault.";
export const FORBIDDEN_DIRS = [".ssh", ".aws", ".gnupg", ".keystand", ".keyrack", ".keygal", ".config", "AppData"]; // .keyrack, .keygal: pre-rename

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lineRe = (v: string) => new RegExp(`^\\s*(export\\s+)?${reEsc(v)}\\s*=`);

/** str.strip().strip("'\"") */
function stripVal(s: string): string {
  return s.trim().replace(/^['"]+/, "").replace(/['"]+$/, "");
}

function valueOf(line: string): string | null {
  const i = line.indexOf("=");
  return i < 0 ? null : stripVal(line.slice(i + 1));
}

const sha = (v: string) => sha256Hex(stripVal(v));

/** Python str.splitlines(). */
export function splitlines(t: string): string[] {
  if (!t) return [];
  // deno-lint-ignore no-control-regex
  const parts = t.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** os.path.relpath(path, start) for absolute, normalized paths. */
export function relpath(path: string, start: string): string {
  const a = normalize(path).split("/").filter(Boolean), b = normalize(start).split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const parts = [...Array(b.length - i).fill(".."), ...a.slice(i)];
  return parts.length ? parts.join("/") : ".";
}

/** git -C <dir> ... through the runner (argv only, base env, 10 s). null when git is missing or hangs. */
async function git(d: string, ...args: string[]) {
  try {
    const r = await runCli(["git", "-C", d, ...args], { timeout: 10 });
    return r.timedOut ? null : r;
  } catch (e) {
    if (e instanceof StoreError) return null;
    throw e;
  }
}

/** Path.resolve() of a folder: the real path when Keystand may look at it, else the normalized path. */
async function resolveDir(p: string): Promise<string> {
  try {
    return await fs.realPath(p);
  } catch (e) {
    if (e instanceof FsDenied) return normalize(p);
    throw e;
  }
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof FsDenied) throw new StoreError("env: that folder isn't one Keystand may use", { kind: "refused" });
    throw e;
  }
}

export async function checkEnvPath(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new StoreError("env file path must be absolute", { kind: "invalid" });
  const name = basename(path);
  if (!ENV_NAME.test(name)) throw new StoreError("env file must be named .env* or *.env", { kind: "invalid" });
  return await guarded(async () => {
    const parent = await fs.realPath(dirname(path));
    const homeRaw = normalize(userHome());
    const homes = [...new Set([homeRaw, await resolveDir(homeRaw)])];
    for (const d of FORBIDDEN_DIRS) {
      for (const h of homes) {
        for (const par of new Set([parent, normalize(dirname(path))])) {
          if (within(par, join(h, d))) {
            throw new StoreError(`refusing to write an env file under ~/${d}`, { kind: "refused" });
          }
        }
      }
    }
    if (await fs.isSymlink(path)) throw new StoreError("refusing to write through a symlink", { kind: "refused" });
    if (!(await fs.isDir(parent))) throw new StoreError("the env file's folder doesn't exist", { kind: "invalid" });
    return join(parent, name);
  });
}

/** Make sure a git repo will ignore the file. Returns a note or null; throws if it can't. */
export async function ensureGitignored(env: string): Promise<string | null> {
  const d = dirname(env), name = basename(env);
  const r = await git(d, "rev-parse");
  if (r === null || r.rc !== 0) return null;
  const t = await git(d, "ls-files", "--error-unmatch", "--", name);
  if (t !== null && t.rc === 0) {
    throw new StoreError(`${name} is tracked by git; refusing to write a key into it`, {
      kind: "refused",
      fix: `git rm --cached ${name}`,
    });
  }
  let c = await git(d, "check-ignore", "-q", "--", name);
  if (c !== null && c.rc === 0) return null;
  const gi = join(d, ".gitignore");
  const existing = (await fs.exists(gi)) ? await fs.readText(gi) : "";
  await fs.appendText(gi, (existing.endsWith("\n") || !existing ? "" : "\n") + name + "\n");
  c = await git(d, "check-ignore", "-q", "--", name);
  if (c !== null && c.rc !== 0) {
    throw new StoreError(`couldn't make git ignore ${name}; refusing to write the key`, { kind: "refused" });
  }
  return `added ${name} to .gitignore`;
}

/** The file's lines; a symlink is refused (Python opens with O_NOFOLLOW). */
export async function readLines(path: string): Promise<string[]> {
  if (!(await fs.exists(path))) return [];
  if (await fs.isSymlink(path)) throw new StoreError("env: refusing to read through a symlink", { kind: "refused" });
  return splitlines(await fs.readText(path));
}

/** One read-modify-write of a given .env at a time in this process: two requests on one project (a get delivering
 * one var while a revoke removes another) would otherwise each read the old file and the later rename would drop the
 * other's change (a new key's line lost, or a revoked key's line back). */
const fileLocks = new Map<string, Promise<unknown>>();
export async function withFileLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const k = normalize(path);
  const prev = fileLocks.get(k) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  fileLocks.set(k, tail);
  try {
    return await run;
  } finally {
    if (fileLocks.get(k) === tail) fileLocks.delete(k);
  }
}

async function writeAtomic(path: string, lines: string[]): Promise<void> {
  await fs.writeAtomic0600(path, lines.join("\n") + (lines.length ? "\n" : ""));
}

/** An empty or obviously placeholder value (copied from a .env.example): nobody's key, so it may be replaced. */
export function placeholder(v: string): boolean {
  const s = stripVal(v).trim();
  return !s || /^<.*>$/.test(s) || /^\.{3}$|^x{4,}$|^(changeme|todo|tbd|none|null|placeholder)$/i.test(s) ||
    /^(your|my)[-_ ]|replace[-_ ]?me|_here$|-here$/i.test(s);
}

/** The value VAR has in the file now (the last line for it), or null when there is none. */
export async function currentValue(path: string, variable: string): Promise<string | null> {
  const re = lineRe(variable);
  for (const l of (await readLines(path)).reverse()) if (re.test(l)) return valueOf(l);
  return null;
}

/** Set VAR in the file, keeping every other line. Atomic, 0600 from creation. */
export async function writeEnv(path: string, v_: string, secret: Secret): Promise<void> {
  const variable = validate("var", v_)!;
  const v = secret.revealStr();
  // deno-lint-ignore no-control-regex
  if (/[\n\r\x00]/.test(v)) {
    throw new StoreError("the key has a line break; refusing to write it to an env file", { kind: "refused" });
  }
  let line: string;
  if (SAFE_VALUE.test(v)) line = `${variable}=${v}`;
  else if (!v.includes("'")) line = `${variable}='${v}'`; // single quotes: no expansion in dotenv parsers or shells
  else if (!/["$`\\]/.test(v)) line = `${variable}="${v}"`;
  else throw new StoreError("the key has characters an env file can't hold safely", { kind: "refused" });
  const re = lineRe(variable);
  await withFileLock(path, async () => {
    const lines = (await readLines(path)).filter((l) => !re.test(l));
    lines.push(line);
    await writeAtomic(path, lines);
  });
}

/** pathlib's root.glob(pattern) for the simple patterns the env store uses ("*", ".env*", "*.env" segments). */
async function glob(root: string, pattern: string): Promise<string[]> {
  const segs = pattern.split("/");
  const fit = (seg: string, name: string) =>
    seg === "*"
      ? true
      : seg.startsWith("*")
      ? name.endsWith(seg.slice(1))
      : seg.endsWith("*")
      ? name.startsWith(seg.slice(0, -1))
      : name === seg;
  let dirs = [root];
  for (let i = 0; i < segs.length; i++) {
    const last = i === segs.length - 1, next: string[] = [];
    for (const d of dirs) {
      for (const e of (await fs.readDir(d)) ?? []) {
        if (!fit(segs[i], e.name)) continue;
        const p = join(d, e.name);
        if (last) next.push(p);
        else if (e.isDir || (e.isSymlink && (await fs.stat(p))?.isDir)) next.push(p);
      }
    }
    dirs = next;
  }
  return dirs;
}

async function isFile(p: string): Promise<boolean> {
  return (await fs.stat(p))?.isFile ?? false;
}

export class EnvStore extends Store {
  static override storeName = "env";
  static override title = ".env file";
  static override caps = new Caps({ read: true, find: false, delete: true, scoped_to_project: true });
  static override verifiedDocs = true;
  static override docs = "https://github.com/motdotla/dotenv#what-rules-does-the-parsing-engine-follow";
  static override options = { file: ["file", ["global", "project", "inline"]] as [string, string[]] };
  static override listBy = "value" as const;
  static override after = "restart" as const;
  static override afterNote = "processes that already loaded the .env keep the old value until restarted";
  static override warning = ENV_WARNING;

  override status(): Promise<StoreStatus> {
    return Promise.resolve(
      new StoreStatus(true, true, "plaintext file in the project (gitignored, 0600); agents can read it"),
    );
  }

  async scope(ctx: KeyCtx, path: string): Promise<Record<string, any>> {
    const root = await guarded(() => fs.realPath(ctx.project_root!));
    const rel = relpath(path, root);
    const scope: Record<string, any> = { project: ctx.project_id };
    if (!rel.includes("/") && valid("file", rel)) scope.file = rel;
    else scope.file_h = (await sha256Hex(ctx.project_id + rel)).slice(0, 8);
    return scope;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    if (!ctx.env_file || !ctx.project_id || !ctx.project_root) {
      throw new StoreError("env: no project here (run from the project folder or pass --env)", { kind: "unreachable" });
    }
    const path = await checkEnvPath(ctx.env_file);
    const loc = `env:${ctx.project_id}:${ctx.var}`;
    const cur = await guarded(() => currentValue(path, ctx.var));
    if (
      cur !== null && !placeholder(cur) &&
      !(await Store.replaceable(new Secret(cur), ctx, ctx.owners.filter((o) => o.loc === loc)))
    ) {
      throw new StoreError(`env: ${basename(path)} already has ${ctx.var}, and it isn't a Keystand key; left alone`, {
        kind: "refused",
        fix: `use another --var, remove the line yourself, or record it with keystand import`,
      });
    }
    const note = await guarded(() => ensureGitignored(path));
    await guarded(() => writeEnv(path, ctx.var, secret));
    const p = pointer(this.name, `env:${ctx.project_id}:${ctx.var}`, await this.scope(ctx, path));
    if (note) p._note = note; // not persisted (the flow drops keys starting with _)
    return p;
  }

  override async nameTaken(variable: string, owners: Owner[], envFile: string | null = null): Promise<string | null> {
    if (!envFile) return null;
    let path: string, cur: string | null;
    try {
      path = await checkEnvPath(envFile);
      cur = await guarded(() => currentValue(path, variable));
    } catch (e) {
      if (e instanceof StoreError) return null; // store() reports it
      throw e;
    }
    if (cur === null || placeholder(cur)) return null;
    const h = await sha(cur);
    if (owners.some((o) => String(o.loc).endsWith(`:${variable}`) && o.sha256 === h)) return null;
    return `${basename(path)} ${variable}`;
  }

  private async locate(ptr: Pointer, ctx: KeyCtx | null | undefined): Promise<string | null> {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    if (!ctx || !ctx.project_root || sc.project !== ctx.project_id) {
      throw new StoreError("env: that project isn't reachable from here; run `keystand sync` inside it", {
        kind: "unreachable",
      });
    }
    const root = await guarded(() => fs.realPath(ctx.project_root!));
    if (sc.file) return join(root, validate("file", sc.file)!);
    const want = sc.file_h;
    for (const g of [".env*", "*/.env*", "*/*/.env*", "*/*/*/.env*", "*.env", "*/*.env"]) {
      for (const f of await guarded(() => glob(root, g))) {
        const rel = relpath(f, root);
        if ((await sha256Hex(ctx.project_id + rel)).slice(0, 8) === want && (await isFile(f))) return f;
      }
    }
    return null;
  }

  private varOf(ptr: Pointer): string {
    const loc = String(ptr.loc).split(":");
    if (loc.length !== 3 || loc[0] !== "env") throw new StoreError("env: malformed pointer", { kind: "invalid" });
    return validate("var", loc[2])!;
  }

  override async read(ptr: Pointer, ctx: KeyCtx | null = null): Promise<Secret> {
    const f = await this.locate(ptr, ctx), variable = this.varOf(ptr);
    if (!f || !(await guarded(() => fs.exists(f)))) throw new StoreError("env: file is gone", { kind: "not_found" });
    const re = lineRe(variable);
    for (const l of (await guarded(() => readLines(f))).reverse()) if (re.test(l)) return new Secret(valueOf(l)!);
    throw new StoreError(`env: ${variable} not in the file`, { kind: "not_found" });
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const f = await this.locate(ptr, ctx), variable = this.varOf(ptr);
    if (!f || !(await guarded(() => fs.exists(f)))) return "absent";
    return await withFileLock(f, async () => {
      const lines = await guarded(() => readLines(f));
      const re = lineRe(variable);
      const keep: string[] = [];
      for (const l of lines) if (!(re.test(l) && (await sha(valueOf(l) ?? "")) === ctx.sha256)) keep.push(l);
      if (keep.length === lines.length) { // gone, or now another value: not ours to delete
        return lines.some((l) => re.test(l)) ? "left_alone" : "absent";
      }
      await guarded(() => writeAtomic(f, keep));
      return "deleted";
    });
  }

  /** Names in the project's .env files (opts._root = project root, live only). Values stay in memory. */
  override async listHeld(): Promise<HeldRow[]> {
    const root = this.opts._root;
    if (!root) throw new StoreError("env: no project folder", { kind: "unreachable" });
    const files = [...new Set([...(await glob(root, ".env*")), ...(await glob(root, "*.env"))])].sort();
    const out: HeldRow[] = [];
    for (const f of files) {
      const name = basename(f);
      if (
        !(await isFile(f)) || (await fs.isSymlink(f)) || !ENV_NAME.test(name) ||
        [".example", ".sample", ".template", ".tpl"].some((s) => name.endsWith(s))
      ) continue;
      let lines: string[];
      try {
        lines = await readLines(f);
      } catch {
        continue;
      }
      for (const l of lines) {
        const m = l.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (m) out.push({ name: m[1], file: name });
      }
    }
    return out;
  }

  override async heldSecret(row: HeldRow): Promise<Secret> {
    const file = String(row.file ?? "");
    const f = file.startsWith(".env") ? join(this.opts._root, validate("file", file)!) : join(this.opts._root, file);
    const re = lineRe(row.name);
    for (const l of (await readLines(f)).reverse()) if (re.test(l)) return new Secret(valueOf(l) ?? "");
    throw new StoreError("env: name not in the file", { kind: "not_found" });
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `.env: ${this.varOf(ptr)} in project ${sc.project}` + (sc.file ? ` (${sc.file})` : "");
  }
}

export const STORES = [EnvStore];
