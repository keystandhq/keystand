// The local half of `keystand where` (kgstores/scan.py): look for copies of ledger keys in a FIXED list of places.
//
// What is scanned (never the whole disk):
//   - the repo: .env*, *.env, config files, docker-compose files, scripts and code (no node_modules/.git/vendor/...,
//     <= 5000 files, <= 512 KB each);
//   - the repo's git history, via pickaxe (`git log -S<hint head>`; the head is already public in `keystand list`);
//   - shell history and shell rc files; a short list of dotfiles where keys end up (~/.npmrc, ~/.aws/*, ~/.config);
//   - extra paths from the global config (`"where": {"paths": [...], "exclude": [...]}`).
// Never browser profiles, mail, messages, photos, the Keychain, ~/.ssh, ~/.gnupg or ~/.keystand (and the pre-rename
// ~/.keyrack, ~/.keygal) (DENY), even if the
// config names them.
//
// A copy is recognised by the key's hint (prefix + 8 chars ... last 4), then CONFIRMED by hash (the ledger's HMAC
// fingerprint, or its sha256 for rows that have none). A hint match alone is never reported. Values only in memory;
// the report holds path, line, variable name, key id and kind of place, never the matched text.
//
// Each fixed place is fs.allow()ed just before it is read (src/core/fs.ts guards every read).
import * as fs from "../core/fs.ts";
import { join, resolve, within } from "../core/path.ts";
import { homeDir, isWindows } from "../core/platform.ts";
import * as fp from "./fingerprint.ts";
import type { RunFn } from "./stores/runner.ts";
import { runCli } from "./stores/runner.ts";

export const MAX_FILES = 5000;
export const MAX_BYTES = 512 * 1024;
export const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
export const GIT_MAX_COMMITS = 200;
export const GIT_MAX_BYTES = 64 * 1024 * 1024;
export const GIT_TIMEOUT = 60;
export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "vendor",
  "venv",
  ".venv",
  "env",
  "dist",
  "build",
  "__pycache__",
  ".next",
  ".nuxt",
  ".svelte-kit",
  "target",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
  "coverage",
  ".turbo",
]);
export const TEXT_EXT = new Set(
  (".env .json .jsonc .yaml .yml .toml .ini .cfg .conf .properties .sh .bash .zsh .fish .ps1 .py .js .jsx .ts .tsx " +
    ".mjs .cjs .rb .go .rs .php .java .kt .swift .cs .ex .exs .tf .tfvars .hcl .txt .md .xml .plist .vue .svelte " +
    ".astro .dockerfile .http .rest").split(" "),
);
export const TEXT_NAMES = new Set([
  "Dockerfile",
  "Makefile",
  "Procfile",
  "Justfile",
  ".npmrc",
  ".netrc",
  ".pypirc",
  ".envrc",
  ".profile",
  ".bashrc",
  ".zshrc",
  ".bash_profile",
  ".zprofile",
  ".zshenv",
  "credentials",
  "config",
]);
export const SHELL_HISTORY = [
  "~/.zsh_history",
  "~/.bash_history",
  "~/.local/share/fish/fish_history",
  "~/.history",
  "~/.python_history",
  "~/.node_repl_history",
  "~/.psql_history",
  "~/.mysql_history",
];
export const HOME_FILES = [
  "~/.zshrc",
  "~/.zshenv",
  "~/.zprofile",
  "~/.bashrc",
  "~/.bash_profile",
  "~/.profile",
  "~/.config/fish/config.fish",
  "~/.npmrc",
  "~/.yarnrc",
  "~/.yarnrc.yml",
  "~/.netrc",
  "~/.pypirc",
  "~/.gitconfig",
  "~/.git-credentials",
  "~/.env",
  "~/.envrc",
  "~/.aws/credentials",
  "~/.aws/config",
  "~/.docker/config.json",
  "~/.kube/config",
  "~/.terraformrc",
  "~/.cargo/credentials.toml",
  "~/.gem/credentials",
  "~/.config",
];
export const HOME_DIR_DEPTH = 3;
// Never scanned, whatever the config says: browser, mail, messages, photos, key stores.
export const DENY = [
  "~/Library/Mail",
  "~/Library/Messages",
  "~/Library/Safari",
  "~/Library/Cookies",
  "~/Library/Keychains",
  "~/Library/Containers",
  "~/Library/Group Containers",
  "~/Library/Photos",
  "~/Pictures",
  "~/Movies",
  "~/Music",
  "~/Library/Application Support/Google",
  "~/Library/Application Support/Firefox",
  "~/Library/Application Support/BraveSoftware",
  "~/Library/Application Support/Microsoft Edge",
  "~/Library/Application Support/Arc",
  "~/Library/Application Support/com.apple.TCC",
  "~/Library/Application Support/AddressBook",
  "~/Library/Calendars",
  "~/.mozilla",
  "~/.thunderbird",
  "~/.config/google-chrome",
  "~/.config/chromium",
  "~/.config/BraveSoftware",
  "~/.config/microsoft-edge",
  "~/.ssh",
  "~/.gnupg",
  "~/.keystand",
  "~/.keyrack", // pre-rename data dir (a symlink to ~/.keystand after the move)
  "~/.keygal",
  "~/.password-store",
  "~/.local/share/keyrings",
  // Windows: browsers' profiles, mail, saved credentials and DPAPI master keys (src/core/platform.ts)
  "~/AppData/Local/Google",
  "~/AppData/Local/Microsoft/Edge",
  "~/AppData/Local/BraveSoftware",
  "~/AppData/Local/Chromium",
  "~/AppData/Local/Mozilla",
  "~/AppData/Roaming/Mozilla",
  "~/AppData/Roaming/Thunderbird",
  "~/AppData/Local/Microsoft/Credentials",
  "~/AppData/Roaming/Microsoft/Credentials",
  "~/AppData/Roaming/Microsoft/Protect",
  "~/AppData/Local/Microsoft/Windows/INetCookies",
  "~/AppData/Local/Packages",
];
const KEYCH = "A-Za-z0-9_\\-.";
const STOP = new Set(" \t\r\n\"'`,;()[]{}<>|\\");
const VAR_LEFT = /([A-Za-z_][A-Za-z0-9_.\-]{0,63})["']?\s*(?:=|:|=>|\s)\s*["']?\s*$/;
export const UNREADABLE = "couldn't read: grant access";

export interface Hit {
  path: string;
  kind: string;
  line: number;
  var: string | null;
  key_id: string;
  commit?: string;
}
export interface Unreadable {
  path: string;
  error: string;
  why: string;
}
export interface Finding {
  finding: string;
  path: string;
  line: number;
  key_id: string;
  advice: string;
}
export interface Report {
  hits: Hit[];
  unreadable: Unreadable[];
  findings: Finding[];
  files: number;
}

function envHome(): string | null {
  return homeDir(); // $HOME; %USERPROFILE% on Windows
}

/** os.path.expanduser (the process's HOME) + abspath. */
export function expand(p: string, home: string | null = envHome()): string {
  if (home && (p === "~" || p.startsWith("~/") || (isWindows && p.startsWith("~\\")))) p = home + p.slice(1);
  return resolve(p);
}

/** Python str.splitlines(). */
export function splitlines(text: string): string[] {
  // deno-lint-ignore no-control-regex
  const parts = text.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** Path.suffix */
function suffix(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i) : "";
}

/** Inside a DENY place? Checked against the process's HOME (as Python) and every extra home given (the scanner's). */
export function denied(path: string, homes: (string | null)[] = []): boolean {
  const p = resolve(path);
  for (const h of new Set([envHome(), ...homes])) {
    if (!h) continue;
    for (const d of DENY) {
      const x = expand(d, h);
      if (within(p, x)) return true;
    }
  }
  return false;
}

async function sha256Hex(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(b)));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function stripQuotes(s: string): string {
  return s.trim().replace(/^['"]+/, "").replace(/['"]+$/, "");
}

/** One ledger key to look for. Only metadata from the ledger: id, hint, sha256, fingerprint. */
export class Target {
  id: string;
  sha: string | null;
  fp: string | null;
  salt: Uint8Array | null;
  head: string | null = null;
  tail: string | null = null;
  length: number | null = null;

  constructor(entry: Record<string, any>, salt: Uint8Array | null = null) {
    this.id = entry.id;
    this.sha = entry.sha256 || null;
    this.fp = salt !== null ? entry.fingerprint || null : null;
    this.salt = salt;
    const hint = typeof entry.hint === "string" ? entry.hint : "";
    const i = hint.indexOf("…");
    if (i >= 0) {
      this.head = hint.slice(0, i);
      this.tail = hint.slice(i + 1);
    } else {
      const m = hint.match(/^\((\d+) chars\)$/);
      if (m) this.length = parseInt(m[1], 10);
    }
  }

  usable(): boolean {
    return !!(this.sha || this.fp) && !!((this.head && this.head.length >= 6) || this.length);
  }

  async confirm(cand: string): Promise<boolean> {
    if (this.fp && this.salt !== null) return fp.same(await fp.compute(this.salt, cand), this.fp);
    const v = new TextEncoder().encode(stripQuotes(cand));
    return !!this.sha && (await sha256Hex(v)) === this.sha;
  }
}

/** [start, candidate] pairs in a line that could be this key: start at the hint head, end where the hint's last 4
 * chars end. Short keys (no head): tokens of exactly the hinted length. */
export function* candidates(line: string, t: Target): Generator<[number, string]> {
  if (t.head) {
    const tail = t.tail ?? "";
    let i = line.indexOf(t.head);
    while (i >= 0) {
      let j = i;
      while (j < line.length && !STOP.has(line[j]) && j - i <= 1024) j++;
      const run = line.slice(i, j);
      for (let end = t.head.length + tail.length; end <= run.length; end++) {
        if (!tail || run.slice(0, end).endsWith(tail)) yield [i, run.slice(0, end)];
      }
      i = line.indexOf(t.head, i + 1);
    }
  } else if (t.length) {
    const re = new RegExp(`(?<![${KEYCH}])[${KEYCH}]{${t.length}}(?![${KEYCH}])`, "g");
    for (const m of line.matchAll(re)) yield [m.index!, m[0]];
  }
}

/** The variable / field name the value at `start` is assigned to, if the line says (KEY=..., "key": ..., key: ...,
 * export KEY=..., --header NAME ...). Only an identifier is returned. */
export function varName(line: string, start: number): string | null {
  const m = line.slice(0, start).match(VAR_LEFT);
  if (!m) return null;
  const name = m[1];
  return !name.startsWith("-") && name.length <= 64 ? name : null;
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** (rc, stdout bytes) or null. Plain git, argv only, no shell, stdin closed, output captured. */
export type GitRun = (root: string, args: string[], timeout: number) => Promise<[number, Uint8Array] | null>;

export function gitRunner(run: RunFn = runCli): GitRun {
  return async (root, args, timeout) => {
    try {
      const r = await run(["git", "-C", root, ...args], { timeout });
      return r.timedOut ? null : [r.rc, r.out];
    } catch {
      return null;
    }
  };
}

function errWhy(e: unknown): string {
  return e instanceof Error ? e.name || "Error" : "Error";
}

const isDenied = (e: unknown) => e instanceof Deno.errors.PermissionDenied || e instanceof Deno.errors.NotCapable;

export interface ScannerOpts {
  home?: string | null;
  extraPaths?: string[];
  exclude?: string[];
}

export class Scanner {
  targets: Target[];
  home: string;
  extra: string[];
  exclude: string[];
  hits: Hit[] = [];
  unreadable: Unreadable[] = [];
  findings: Finding[] = [];
  files = 0;
  private seen = new Set<string>();
  private headRe: RegExp | null;
  private short: Target[];

  constructor(targets: Target[], o: ScannerOpts = {}) {
    this.targets = targets.filter((t) => t.usable());
    this.home = o.home ? resolve(o.home) : (envHome() ?? "/");
    this.extra = (o.extraPaths ?? []).map((p) => expand(p));
    this.exclude = (o.exclude ?? []).map((p) => expand(p));
    const heads = [...new Set(this.targets.filter((t) => t.head).map((t) => t.head!))].sort((a, b) =>
      b.length - a.length
    );
    this.headRe = heads.length ? new RegExp(heads.map(reEsc).join("|"), "g") : null;
    this.short = this.targets.filter((t) => !t.head);
  }

  // ---------- matching ----------
  private async scanText(text: string, where: { path: string; kind: string }): Promise<Hit[]> {
    const found: Hit[] = [];
    const lines = splitlines(text);
    for (let n = 1; n <= lines.length; n++) {
      if (this.headRe === null && !this.short.length) break;
      const line = lines[n - 1];
      const hitHeads = new Set<string>();
      if (this.headRe) { for (const m of line.matchAll(this.headRe)) hitHeads.add(m[0]); }
      const ts = [
        ...this.targets.filter((t) => t.head !== null && hitHeads.has(t.head)),
        ...(this.short.length && line.length < 4096 ? this.short : []),
      ];
      for (const t of ts) {
        for (const [start, cand] of candidates(line, t)) {
          if (await t.confirm(cand)) {
            found.push({ ...where, line: n, var: varName(line, start), key_id: t.id });
            break;
          }
        }
      }
    }
    return found;
  }

  private excluded(p: string): boolean {
    const a = resolve(p);
    return denied(p, [this.home]) || this.exclude.some((x) => a === x || a.startsWith(x + "/"));
  }

  /** Text or null. Unreadable files are recorded (never "no copies"). */
  private async read(f: string, limit = MAX_BYTES): Promise<string | null> {
    let data: Uint8Array;
    try {
      const l = await fs.stat(f, false);
      if (!l || l.isSymlink) return null;
      const s = await fs.stat(f);
      if (!s || !s.isFile || s.size > limit) return null;
      data = await fs.readBytes(f);
    } catch (e) {
      if (e instanceof fs.FsDenied) throw e;
      if (isDenied(e)) {
        this.unreadable.push({
          path: f,
          error: UNREADABLE,
          why: "macOS privacy (Full Disk Access / Files and Folders) or file permissions",
        });
      } else this.unreadable.push({ path: f, error: "couldn't read", why: errWhy(e) });
      return null;
    }
    if (data.length > limit) data = data.subarray(0, limit + 1);
    if (data.subarray(0, 4096).includes(0)) return null;
    return new TextDecoder().decode(data).replaceAll("�", ""); // decode(errors="ignore")
  }

  /** Scan one file (allowed for reading here unless it is DENY/excluded). */
  async scanFile(f: string, kind = "file", limit = MAX_BYTES): Promise<void> {
    if (!this.excluded(f)) fs.allow(resolve(f));
    await this.scanAllowed(f, kind, limit);
  }

  /** scanFile for a path already under an allowed root (the walk's files). */
  private async scanAllowed(f: string, kind: string, limit = MAX_BYTES): Promise<void> {
    const key = resolve(f);
    if (this.seen.has(key) || this.excluded(f)) return;
    this.seen.add(key);
    const text = await this.read(f, limit);
    if (text === null) return;
    this.files += 1;
    for (const h of await this.scanText(text, { path: f, kind })) {
      this.hits.push(h);
      if (kind === "shell-history") {
        this.findings.push({
          finding: "key in shell history",
          path: f,
          line: h.line,
          key_id: h.key_id,
          advice:
            "delete that line from the history file (then open a new shell), and rotate the key: keystand rotate " +
            h.key_id,
        });
      }
    }
  }

  /** os.walk(root) top-down, sorted, no symlinked dirs, SKIP_DIRS and excluded dirs pruned, <= MAX_FILES files. */
  private async *walk(root: string, depth: number | null = null, textOnly = true): AsyncGenerator<string> {
    fs.allow(root);
    const counter = { n: 0 };
    yield* this.walkDir(root, 0, depth, textOnly, counter);
  }

  private async *walkDir(
    d: string,
    relDepth: number,
    depth: number | null,
    textOnly: boolean,
    counter: { n: number },
  ): AsyncGenerator<string> {
    const r = await fs.readDirChecked(d);
    if ("error" in r) {
      if (r.error === "denied") {
        this.unreadable.push({
          path: d,
          error: UNREADABLE,
          why: "macOS privacy (Full Disk Access / Files and Folders) or folder permissions",
        });
      }
      return;
    }
    const dirs: string[] = [];
    const files: string[] = [];
    for (const e of r.entries) (e.targetIsDir ? dirs : files).push(e.name);
    const keep = dirs.filter((x) =>
      !SKIP_DIRS.has(x) && !r.entries.find((e) => e.name === x)!.isSymlink && !this.excluded(join(d, x)) &&
      (depth === null || relDepth < depth)
    );
    for (const name of files) {
      counter.n += 1;
      if (counter.n > MAX_FILES) {
        counter.n = Infinity;
        return;
      }
      const f = join(d, name);
      if (
        textOnly && !(TEXT_EXT.has(suffix(name).toLowerCase()) || TEXT_NAMES.has(name) ||
          name.startsWith(".env") || name.startsWith("docker-compose") || name.startsWith("compose.") ||
          name.endsWith(".env"))
      ) continue;
      yield f;
    }
    for (const x of keep) {
      if (counter.n > MAX_FILES) return;
      yield* this.walkDir(join(d, x), relDepth + 1, depth, textOnly, counter);
    }
  }

  // ---------- places ----------
  async scanRepo(root: string): Promise<void> {
    fs.allow(resolve(root));
    root = await fs.realPath(root);
    if (denied(root, [this.home])) return;
    fs.allow(root);
    if ((await fs.canList(root)) === "denied") {
      this.unreadable.push({
        path: root,
        error: UNREADABLE,
        why: "macOS privacy (Files and Folders for Desktop/Documents) or permissions",
      });
      return;
    }
    for await (const f of this.walk(root)) await this.scanAllowed(f, "repo");
  }

  private async isDirNotLink(p: string): Promise<boolean> {
    const l = await fs.stat(p, false);
    if (!l || l.isSymlink) return false;
    return l.isDir;
  }

  async scanHome(): Promise<void> {
    for (const p of SHELL_HISTORY) {
      const f = join(this.home, p.slice(2));
      fs.allow(f);
      if (await fs.exists(f)) await this.scanAllowed(f, "shell-history", MAX_HISTORY_BYTES);
      else await this.probeParent(f);
    }
    for (const p of HOME_FILES) {
      const f = join(this.home, p.slice(2));
      if (this.excluded(f)) continue;
      fs.allow(f);
      if (await this.isDirNotLink(f)) {
        for await (const g of this.walk(f, HOME_DIR_DEPTH)) await this.scanAllowed(g, "config");
      } else if ((await fs.stat(f)) !== null) await this.scanAllowed(f, "config");
    }
    for (const p of this.extra) {
      if (this.excluded(p)) continue; // a DENY place named in the config isn't even listed
      fs.allow(p);
      if (await this.isDirNotLink(p)) {
        for await (const g of this.walk(p)) await this.scanAllowed(g, "extra");
      } else if ((await fs.stat(p)) !== null) await this.scanAllowed(p, "extra");
    }
  }

  private async probeParent(f: string): Promise<void> {
    const parent = f.slice(0, f.lastIndexOf("/")) || "/";
    if ((await fs.canList(parent)) === "denied") {
      this.unreadable.push({ path: parent, error: UNREADABLE, why: "macOS privacy or permissions" });
    }
  }

  /** Pickaxe per hint head; confirm by hash in the added lines of each patch. Reports git:<short commit>:<path>,
   * line number in that commit's version of the file, variable, key id. */
  async scanGitHistory(root: string, run: GitRun = gitRunner()): Promise<void> {
    fs.allow(resolve(root));
    root = await fs.realPath(root);
    const heads = new Map<string, Target[]>();
    for (const t of this.targets) {
      if (t.head) {
        if (!heads.has(t.head)) heads.set(t.head, []);
        heads.get(t.head)!.push(t);
      }
    }
    if (!heads.size) return;
    const r0 = await run(root, ["rev-parse", "--is-inside-work-tree"], GIT_TIMEOUT);
    if (r0 === null || r0[0] !== 0) return;
    for (const [head, ts] of heads) {
      const r = await run(root, [
        "log",
        "--all",
        "-p",
        "--no-color",
        "--no-ext-diff",
        "-U0",
        `--max-count=${GIT_MAX_COMMITS}`,
        "--format=commit %H",
        `-S${head}`,
      ], GIT_TIMEOUT);
      if (r === null) {
        this.unreadable.push({
          path: `git history of ${root}`,
          error: "couldn't read",
          why: "git log timed out or failed",
        });
        continue;
      }
      const [rc, out] = r;
      if (rc !== 0) continue;
      const text = new TextDecoder().decode(out.subarray(0, GIT_MAX_BYTES)).replaceAll("�", "");
      let commit: string | null = null, path: string | null = null, newline = 0;
      for (const line of splitlines(text)) {
        if (line.startsWith("commit ") && line.length === 47) {
          commit = line.slice(7, 19);
          path = null;
        } else if (line.startsWith("+++ ")) {
          path = line.slice(4).startsWith("b/") ? line.slice(6) : null;
        } else if (line.startsWith("@@")) {
          const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
          newline = m ? parseInt(m[1], 10) : 0;
        } else if (line.startsWith("+") && path !== null) {
          const body = line.slice(1);
          for (const t of ts) {
            for (const [start, cand] of candidates(body, t)) {
              if (!(await t.confirm(cand))) continue;
              const h: Hit = {
                path: `git:${commit}:${path}`,
                kind: "git-history",
                line: newline,
                var: varName(body, start),
                key_id: t.id,
                commit: commit!,
              };
              const hs = JSON.stringify(h);
              if (!this.hits.some((x) => JSON.stringify(x) === hs)) {
                this.hits.push(h);
                this.findings.push({
                  finding: "key in git history",
                  path: h.path,
                  line: newline,
                  key_id: t.id,
                  advice:
                    "the key is in this repo's history (and any clone or fork of it): rotate it (keystand rotate " +
                    t.id + "); rewriting history (git filter-repo) only helps if nobody else has a copy",
                });
              }
              break;
            }
          }
          newline += 1;
        } else if (line.startsWith(" ")) {
          newline += 1;
        }
      }
    }
  }

  report(): Report {
    return { hits: this.hits, unreadable: this.unreadable, findings: this.findings, files: this.files };
  }
}
