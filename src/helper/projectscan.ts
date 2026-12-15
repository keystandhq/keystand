// The repo reader `keystand where --repo` (and later `init`) needs, from kgstores/project.py: scan() (variable names
// the repo needs, .env files, workflow secrets, vault/deploy markers), markers(), githubRepo() and KEYISH.
// Values in .env files are never kept: only variable names, plus whether a value is a 1Password `op://` reference.
// The init/up half (start_command, run_command, build, merge_additive, gitignore_state) is in projectplan.ts.
import * as fs from "../core/fs.ts";
import { join, resolve } from "../core/path.ts";
import { valid } from "../core/idents.ts";
import { runCli } from "./stores/runner.ts";
import { splitlines } from "./scan.ts";
import { detectTable } from "./storeview.ts";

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
export const MAX_FILES = 5000;
export const MAX_BYTES = 512 * 1024;
export const CODE_EXT = new Set(
  ".js .jsx .ts .tsx .mjs .cjs .vue .svelte .astro .py .rb .rs .go .php .ex .exs .dart".split(" "),
);
const V = "([A-Za-z_][A-Za-z0-9_]{0,63})";
export const CODE_RES = [
  new RegExp(String.raw`process\.env\.` + V + String.raw`\b`, "g"),
  new RegExp(String.raw`process\.env\[\s*['"\x60]` + V + String.raw`['"\x60]\s*\]`, "g"),
  new RegExp(String.raw`import\.meta\.env\.` + V + String.raw`\b`, "g"),
  new RegExp(String.raw`os\.environ\[\s*['"]` + V + String.raw`['"]\s*\]`, "g"),
  new RegExp(String.raw`os\.environ\.get\(\s*['"]` + V + `['"]`, "g"),
  new RegExp(String.raw`os\.getenv\(\s*['"]` + V + `['"]`, "g"),
  new RegExp(String.raw`\bENV\[\s*['"]` + V + String.raw`['"]\s*\]`, "g"),
  new RegExp(String.raw`\bENV\.fetch\(\s*['"]` + V + `['"]`, "g"),
  new RegExp(String.raw`\benv::var\(\s*"` + V + `"`, "g"),
  new RegExp(String.raw`os\.Getenv\(\s*"` + V + `"`, "g"),
  new RegExp(String.raw`os\.LookupEnv\(\s*"` + V + `"`, "g"),
  new RegExp(String.raw`\bDeno\.env\.get\(\s*['"\x60]` + V + String.raw`['"\x60]`, "g"),
  new RegExp(String.raw`\bString\.fromEnvironment\(\s*['"]` + V + `['"]`, "g"),
  new RegExp(String.raw`\bdotenv\.env\[\s*['"]` + V + String.raw`['"]\s*\]`, "g"),
  new RegExp(String.raw`\bdotenv\.get\(\s*['"]` + V + `['"]`, "g"),
];
export const WF_RE = /\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g;
const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,63})\s*=\s*(.*)$/;
export const KEYISH = /(?:_API_KEY|_KEY|_TOKEN|_SECRET)$/;
/** op://<vault>/<item>/ in a line (a vault name may have spaces; the item is a name without them or an id) */
export const OP_REF = /op:\/\/([^/"'#\r\n]+?)\/([^/\s"'#]+)\//g;

export interface ProjectScan {
  vars: Record<string, string[]>;
  workflow_vars: Record<string, string[]>;
  env_files: string[];
  op_files: string[];
  files: number;
  truncated: boolean;
  markers: Record<string, Record<string, any>>;
  /** the vaults the op:// references name (init only: opVaults) */
  op_vaults?: string[];
  /** how the app starts (init/up; set by scan) */
  start?: { cmd: string | null; from: string | null; loads_env: string | null };
}

function suffix(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i) : "";
}

/** A text file (<= 512 KB, not a link), or null. */
export async function readSmall(f: string, max = MAX_BYTES): Promise<string | null> {
  try {
    const l = await fs.stat(f, false);
    if (!l || l.isSymlink) return null;
    const s = await fs.stat(f);
    if (!s || !s.isFile || s.size > max) return null;
    return new TextDecoder().decode(await fs.readBytes(f)).replaceAll("�", "");
  } catch (e) {
    if (e instanceof fs.FsDenied) throw e;
    return null;
  }
}

export function add(d: Record<string, string[]>, v: string, where: string): void {
  v = v.toUpperCase();
  if (valid("var", v)) {
    d[v] ??= [];
    if (!d[v].includes(where)) d[v].push(where);
  }
}

/** [names, hasOpRef] for a dotenv-style file. Values are looked at only for `op://` and never returned. */
export function envFileNames(text: string): [string[], boolean] {
  const names: string[] = [];
  let op = false;
  for (const line of splitlines(text)) {
    const m = line.match(ENV_LINE);
    if (!m) continue;
    names.push(m[1]);
    if (m[2].trim().replace(/^['"]+/, "").replace(/['"]+$/, "").startsWith("op://")) op = true;
  }
  return [names, op];
}

export async function* walk(root: string): AsyncGenerator<string> {
  const counter = { n: 0 };
  async function* dir(d: string): AsyncGenerator<string> {
    const r = await fs.readDirChecked(d);
    if ("error" in r) return;
    const dirs = r.entries.filter((e) =>
      e.targetIsDir && !e.isSymlink && !SKIP_DIRS.has(e.name) &&
      (e.name === ".github" || e.name === ".vercel" || !e.name.startsWith("."))
    );
    for (const e of r.entries) {
      if (e.targetIsDir) continue;
      counter.n += 1;
      if (counter.n > MAX_FILES) return;
      yield join(d, e.name);
    }
    for (const e of dirs) {
      if (counter.n > MAX_FILES) return;
      yield* dir(join(d, e.name));
    }
  }
  yield* dir(root);
}

/** Variable names the repo needs, and the vault/deploy markers it carries (project.scan; no start command). */
export async function scan(root: string): Promise<ProjectScan> {
  fs.allow(resolve(root));
  root = await fs.realPath(root);
  fs.allow(root);
  const out: ProjectScan = {
    vars: {},
    workflow_vars: {},
    env_files: [],
    op_files: [],
    files: 0,
    truncated: false,
    markers: {},
  };
  let count = 0;
  for await (const f of walk(root)) {
    count += 1;
    const rel = f.slice(root.length + (root === "/" ? 0 : 1));
    const name = f.slice(f.lastIndexOf("/") + 1);
    const sfx = suffix(name);
    if (name.startsWith(".env") || name.endsWith(".env")) {
      const text = await readSmall(f);
      if (text === null) continue;
      out.env_files.push(rel);
      const [names, op] = envFileNames(text);
      for (const v of names) add(out.vars, v, rel);
      if (op) out.op_files.push(rel);
    } else if (rel.startsWith(".github/workflows/") && (sfx === ".yml" || sfx === ".yaml")) {
      const text = await readSmall(f);
      for (const m of (text ?? "").matchAll(WF_RE)) add(out.workflow_vars, m[1], rel);
    } else if (CODE_EXT.has(sfx)) {
      const text = await readSmall(f);
      if (!text) continue;
      for (const rx of CODE_RES) for (const m of text.matchAll(rx)) add(out.vars, m[1], rel);
    }
  }
  out.files = count;
  out.truncated = count >= MAX_FILES;
  out.markers = await markers(root, out);
  return out;
}

/** The vaults op:// references name, in order of first use (a name or an id; invalid ones skipped). */
export function refVaults(text: string): string[] {
  const out: string[] = [];
  for (const l of text.split("\n")) {
    if (/^\s*#/.test(l)) continue;
    for (const m of l.matchAll(OP_REF)) {
      if (valid("vault", m[1]) && !out.includes(m[1])) out.push(m[1]);
    }
  }
  return out;
}

/** The vaults the op:// references in `files` name (a PROPOSAL for stores.op.vault: init asks, never picks). */
export async function opVaults(root: string, files: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const rel of files) {
    for (const v of refVaults((await readSmall(join(root, rel))) ?? "")) if (!out.includes(v)) out.push(v);
  }
  return out;
}

// ---------- markers ----------
export function first(rx: RegExp, text: string | null): string | null {
  const m = (text ?? "").match(new RegExp(rx.source, "m"));
  return m ? m[1] : null;
}

function ok(kind: string, v: unknown): string | null {
  return v != null && valid(kind, v) ? v as string : null;
}

/** owner/name of the `origin` remote if it is on github.com, validated; else null. */
export async function githubRepo(root: string): Promise<string | null> {
  let url = "";
  try {
    const r = await runCli(["git", "-C", root, "remote", "get-url", "origin"], { timeout: 10 });
    if (!r.timedOut && r.rc === 0) url = r.text().trim();
  } catch { /* no git */ }
  const m = url.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/,
  );
  return m ? ok("repo", m[1]) : null;
}

export function jsonObj(text: string | null): Record<string, any> {
  try {
    const d = JSON.parse(text || "{}");
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

export const isFile = async (p: string) => (await fs.stat(p))?.isFile ?? false;
const isDir = async (p: string) => (await fs.stat(p))?.isDir ?? false;

function compact(o: Record<string, string | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) if (v) out[k] = v;
  return out;
}

/** A tiny reader for a flat, two-level YAML file (no dependency, no anchors, lists or multi-line values): every
 * `key: value` as "key", or "section.key" under an unindented `section:`. Quotes and trailing comments are dropped. */
export function yamlFlat(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\s*)([A-Za-z0-9_.-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    const [, indent, key] = m;
    let v = m[3];
    if (!indent) section = "";
    const q = /^(['"])(.*)\1(\s+#.*)?$/.exec(v);
    v = q ? q[2] : v.replace(/\s+#.*$/, "");
    if (!v) {
      if (!indent) section = key;
      continue;
    }
    out[indent && section ? `${section}.${key}` : key] = v;
  }
  return out;
}

/** {store: {why, opts, ...}} for every vault / deploy target the repo hints at. */
export async function markers(root: string, sc: Pick<ProjectScan, "op_files" | "workflow_vars">) {
  const found: Record<string, Record<string, any>> = {};
  for (const n of ["doppler.yaml", "doppler.yml"]) {
    const f = join(root, n);
    if (await isFile(f)) {
      const t = (await readSmall(f)) ?? "";
      found.doppler = {
        why: n,
        opts: compact({
          project: ok("name", first(/^\s*-?\s*project:\s*['"]?([^'"\s#]+)/, t)),
          config: ok("name", first(/^\s*-?\s*config:\s*['"]?([^'"\s#]+)/, t)),
        }),
      };
      break;
    }
  }
  // `infisical init` writes .infisical.yaml now (secrets-management.project-id); older CLIs wrote .infisical.json
  // (workspaceId). The first one found wins.
  for (const n of [".infisical.yaml", ".infisical.yml", ".infisical.json"]) {
    if (!(await isFile(join(root, n)))) continue;
    const t = (await readSmall(join(root, n))) ?? "";
    const d = n.endsWith(".json") ? jsonObj(t) : yamlFlat(t);
    const pid = d["secrets-management.project-id"] ?? d["project-id"] ?? d.workspaceId;
    const env = d["secrets-management.default-environment"] ?? d.defaultEnvironment ?? d["default-environment"];
    found.infisical = { why: n, opts: compact({ project_id: ok("opaque", pid), environment: ok("name", env) }) };
    break;
  }
  if (sc.op_files.length) {
    const tpl = sc.op_files.find((x) => x.endsWith(".env.tpl")) ?? sc.op_files[0];
    found.op = { why: `op:// references in ${tpl}`, opts: {}, env_file: tpl };
  }
  let f = join(root, "fly.toml");
  if (await isFile(f)) {
    const app = ok("name", first(/^\s*app\s*=\s*['"]([^'"]+)['"]/, await readSmall(f)));
    found.fly = { why: "fly.toml", opts: app ? { app } : {} };
  }
  for (const n of ["wrangler.toml", "wrangler.jsonc", "wrangler.json"]) {
    f = join(root, n);
    if (await isFile(f)) {
      const t = (await readSmall(f)) ?? "";
      const w = ok(
        "name",
        n.endsWith(".toml") ? first(/^\s*name\s*=\s*['"]([^'"]+)['"]/, t) : first(/"name"\s*:\s*"([^"]+)"/, t),
      );
      found.wrangler = { why: n, opts: w ? { worker: w } : {} };
      break;
    }
  }
  const vdir = await isDir(join(root, ".vercel"));
  if (vdir || await isFile(join(root, "vercel.json"))) {
    let proj: string | null = null;
    for (const g of [join(root, ".vercel", "project.json"), join(root, "vercel.json")]) {
      const d = (await isFile(g)) ? jsonObj(await readSmall(g)) : {};
      proj = proj || ok("name", d.projectName || d.name);
    }
    found.vercel = { why: vdir ? ".vercel/" : "vercel.json", opts: proj ? { project: proj } : {} };
  }
  if (Object.keys(sc.workflow_vars).length) {
    const repo = await githubRepo(root);
    found["gh-secret"] = {
      why: "${{ secrets.* }} in .github/workflows",
      opts: repo ? { repo } : {},
      ...(repo ? {} : { missing_why: "no github.com `origin` remote" }),
    };
  }
  // stores declared as tables (supabase, firebase, railway, render, netlify, ...): storeview.detectTable
  for (const row of await detectTable(root)) found[row.store] ??= { why: row.why, opts: row.opts };
  return found;
}
