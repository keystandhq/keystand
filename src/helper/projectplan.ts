// The `init` / `up` half of kgstores/project.py: start_command, run_command, recipe_vars, build (the keystand.init/1
// plan), merge_additive, dumps/diff and gitignore_state. The repo reader (scan, markers) is projectscan.ts.
// Values in .env files are never kept: only names. Nothing here writes; src/cli/init.ts does.
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { valid } from "../core/idents.ts";
import { codePointCompare, dumps as pyDumps } from "../core/pyjson.ts";
import { unifiedDiff } from "../core/difflib.ts";
import type { Config } from "../core/config.ts";
import { runCli } from "./stores/runner.ts";
import { STORES } from "./stores/registry.ts";
import type { StoreStatus } from "./stores/base.ts";
import { add, first, isFile, jsonObj, KEYISH, type ProjectScan, readSmall } from "./projectscan.ts";

type Obj = Record<string, any>;

// ---------- how the app gets its keys ----------
export interface StartCommand {
  cmd: string | null;
  from: string | null;
  loads_env: string | null;
}

const LOADS_ENV = [
  "next",
  "vite",
  "nuxt",
  "@remix-run/dev",
  "astro",
  "@sveltejs/kit",
  "react-scripts",
  "@nestjs/config",
  "dotenv",
];

/** Python: "".join(c for c in s if c.isprintable()).strip()[:200] (not Other, not a separator but the ASCII space). */
function printable(s: string): string {
  return [...s].filter((c) => c === " " || !/[\p{C}\p{Z}]/u.test(c)).join("").trim().slice(0, 200);
}

export async function startCommand(root: string): Promise<StartCommand> {
  const out: StartCommand = { cmd: null, from: null, loads_env: null };
  const pj = join(root, "package.json");
  if (await isFile(pj)) {
    const d = jsonObj(await readSmall(pj));
    const has = (n: string) => fs.exists(join(root, n));
    const pm = (await has("pnpm-lock.yaml"))
      ? "pnpm"
      : (await has("yarn.lock"))
      ? "yarn"
      : ((await has("bun.lockb")) || (await has("bun.lock")))
      ? "bun"
      : "npm";
    const scripts = d.scripts && typeof d.scripts === "object" && !Array.isArray(d.scripts) ? d.scripts : {};
    if (Object.hasOwn(scripts, "dev")) {
      out.cmd = `${pm} run dev`;
      out.from = "package.json scripts.dev";
    } else if (Object.hasOwn(scripts, "start")) {
      out.cmd = ["npm", "yarn", "pnpm"].includes(pm) ? `${pm} start` : `${pm} run start`;
      out.from = "package.json scripts.start";
    }
    const deps: Obj = {};
    for (const k of ["dependencies", "devDependencies"]) {
      const v = d[k];
      if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(deps, v);
    }
    out.loads_env = LOADS_ENV.find((x) => Object.hasOwn(deps, x)) ?? null;
  }
  if (!out.cmd && await isFile(join(root, "Procfile"))) {
    const web = first(/^web:\s*(.+)$/, await readSmall(join(root, "Procfile")));
    if (web) {
      out.cmd = printable(web);
      out.from = "Procfile";
    }
  }
  if (!out.loads_env) {
    for (const n of ["requirements.txt", "pyproject.toml", "Gemfile"]) {
      const t = ((await readSmall(join(root, n))) ?? "").toLowerCase();
      if (t.includes("python-dotenv") || t.includes("dotenv-rails") || /^gem ['"]dotenv/m.test(t)) {
        out.loads_env = n !== "Gemfile" ? "python-dotenv" : "dotenv";
        break;
      }
    }
  }
  return out;
}

/** What kind of project a folder is, for the .env advice: the first marker file found, or null. */
export type ProjectKind = "node" | "deno" | "python" | "ruby" | "go";
export async function projectKind(root: string): Promise<ProjectKind | null> {
  const marks: Array<[ProjectKind, string[]]> = [
    ["node", ["package.json"]],
    ["deno", ["deno.json", "deno.jsonc"]],
    ["python", ["pyproject.toml", "requirements.txt", "Pipfile", "setup.py"]],
    ["ruby", ["Gemfile"]],
    ["go", ["go.mod"]],
  ];
  for (const [kind, files] of marks) {
    for (const f of files) if (await isFile(join(root, f))) return kind;
  }
  return null;
}

/** How an app of this kind loads a .env it doesn't load by itself: real commands only (no `dotenv run`, which needs
 * a CLI most machines don't have). */
export function envHow(envFile: string, kind: ProjectKind | null): string {
  const node =
    `Node.js 20.6+: \`node --env-file=${envFile} <your entry file>\`, or \`import "dotenv/config"\` with the ` +
    "dotenv package";
  const py = "Python: `from dotenv import load_dotenv; load_dotenv()` with python-dotenv";
  if (kind === "node") return `load ${envFile} before the app reads its environment. ${node}`;
  if (kind === "deno") return `load ${envFile} with \`deno run --env-file=${envFile} ...\``;
  if (kind === "python") return `load ${envFile} in code. ${py}`;
  if (kind === "ruby") return `load ${envFile} in code with the dotenv gem (\`require "dotenv/load"\`)`;
  if (kind === "go") return `load ${envFile} in code (for example with github.com/joho/godotenv)`;
  return `many frameworks load ${envFile} themselves (Next.js, Vite, Nuxt, Astro, Django with django-environ); ` +
    `otherwise load it before the app reads its environment. ${node}; ${py}`;
}

/** How the app receives the keys Keystand placed: {command, how}. `kind`: the project's kind, for the .env advice. */
export function runCommand(
  stores: Iterable<string>,
  start: StartCommand | null | undefined,
  envFile = ".env",
  opFile: string | null = null,
  infisicalEnv: string | null = null,
  kind: ProjectKind | null = null,
): { command: string; how: string } {
  const cmd = start?.cmd || "<your start command>";
  const s = new Set(stores);
  if (s.has("doppler")) return { command: `doppler run -- ${cmd}`, how: "Doppler injects the secrets as env vars" };
  if (s.has("infisical")) {
    const e = infisicalEnv ? ` --env=${infisicalEnv}` : "";
    return { command: `infisical run${e} -- ${cmd}`, how: "Infisical injects the secrets as env vars" };
  }
  if (s.has("op")) {
    const f = opFile || ".env.tpl";
    return {
      command: `op run --env-file ${f} -- ${cmd}`,
      how: `1Password resolves the op:// references in ${f} (point them at the Keystand items)`,
    };
  }
  if (s.has("env")) {
    const le = start?.loads_env;
    if (le) return { command: cmd, how: `${le} loads ${envFile} for you` };
    return { command: cmd, how: envHow(envFile, kind) };
  }
  return { command: cmd, how: "the keys are in your deploy targets' secrets" };
}

// ---------- the plan ----------
/** {VAR: site} from each recipe's envVar and envAliases. */
export function recipeVars(recipes: Obj): Record<string, string> {
  const out: Record<string, string> = {};
  for (const site of Object.keys(recipes).sort(codePointCompare)) {
    const r = recipes[site];
    if (!r || typeof r !== "object" || Array.isArray(r)) continue;
    for (const v of [r.envVar, ...(Array.isArray(r.envAliases) ? r.envAliases : [])]) {
      if (typeof v === "string" && valid("var", v)) out[v] ??= site;
    }
  }
  return out;
}

const REQUIRED: Record<string, string[]> = {
  doppler: ["project", "config"],
  infisical: ["project_id", "environment"],
  fly: ["app"],
  wrangler: ["worker"],
  vercel: ["project"],
  "gh-secret": ["repo"],
  supabase: ["project_ref"],
  firebase: ["project"],
  railway: ["service"],
  render: ["service_id"],
};
const VAULTS = ["doppler", "infisical", "op"]; // one primary store, in this order of preference
const DEPLOY = ["fly", "wrangler", "vercel"];
// GitHub/CI tokens and the like are never ours to mint
const NOT_OURS = new Set([
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITLAB_TOKEN",
  "NPM_TOKEN",
  "PYPI_TOKEN",
  "CARGO_REGISTRY_TOKEN",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "ACTIONS_RUNTIME_TOKEN",
  "CODECOV_TOKEN",
]);

export type Probe = (name: string, opts: Obj) => Promise<StoreStatus>;

export function mergedOpt(cfg: Config, m: Obj, name: string, key: string): string | null {
  const v = (m[name]?.opts ?? {})[key];
  return v || cfg.storeOpts(name)[key] || null;
}

/** The init plan (keystand.init/1). `status(name, opts)` probes a store; never throws on content. */
export async function build(root: string, sc: ProjectScan, recipes: Obj, cfg: Config, status: Probe): Promise<Obj> {
  const byvar = recipeVars(recipes);
  const allvars: Record<string, string[]> = { ...sc.vars };
  for (const [v, w] of Object.entries(sc.workflow_vars)) for (const x of w) add(allvars, v, x);
  const needed: Obj[] = [], unknown: Obj[] = [];
  const sites: Record<string, string> = {};
  for (const v of Object.keys(allvars).sort(codePointCompare)) {
    const site = byvar[v];
    if (site) {
      needed.push({ var: v, site, sources: allvars[v].slice(0, 5), workflow: v in sc.workflow_vars });
      if (!(site in sites) || v === recipes[site].envVar) sites[site] = v;
    } else if (KEYISH.test(v) && !NOT_OURS.has(v) && !v.startsWith("GITHUB_")) {
      unknown.push({ var: v, sources: allvars[v].slice(0, 5) });
    }
  }
  const enabled = cfg.enabled(), listed = cfg.listed();
  const detected: Obj[] = [];
  const usable: Obj = {};
  for (const [name, m] of Object.entries(sc.markers)) {
    const cls = STORES[name];
    if (!cls) continue;
    const gopts = cfg.storeOpts(name);
    const opts: Obj = {};
    for (const [k, v] of Object.entries(m.opts ?? {})) if (gopts[k] !== v) opts[k] = v;
    const merged = { ...gopts, ...(m.opts ?? {}) };
    const row: Obj = { store: name, why: m.why, options: opts };
    const missing = (REQUIRED[name] ?? []).filter((o) => !merged[o]);
    if (missing.length) {
      row.state = "not set up";
      row.next = (m.missing_why ? m.missing_why + "; " : "") +
        `set ${missing.map((o) => `${name}.${o}`).join(", ")} in ~/.keystand/config.json ` +
        `(stores.${name}) or .keystand.json store_options, then rerun keystand init`;
      detected.push(row);
      continue;
    }
    const st = await status(name, Object.fromEntries(Object.entries(merged).filter(([k]) => !k.startsWith("_"))));
    row.ready = !!st.ready;
    if (enabled.has(name) && (!cls.experimental || listed.has(name))) {
      row.state = "use";
      if (!st.ready) row.next = st.fix || st.detail;
      usable[name] = row;
    } else if (!cls.experimental && !cls.caps.detect_only && st.ready) {
      row.state = "suggested";
      row.next = `ready, but your global config doesn't enable it: add "${name}" to ` +
        `"default" (or "stores": {"${name}": {}}) in ~/.keystand/config.json, then rerun keystand init`;
    } else {
      row.state = "not set up";
      row.next = st.fix || cls.installHint || st.detail;
    }
    detected.push(row);
  }
  const vault = VAULTS.find((v) => v in usable) ?? null;
  const deploy = DEPLOY.filter((d) => d in usable);
  const base = [vault ?? "env", ...deploy];
  const gh = "gh-secret" in usable;
  const conf: Obj = { version: 1, stores: base, sites: {} };
  for (const site of Object.keys(sites).sort(codePointCompare)) {
    const e: Obj = {};
    if (sites[site] !== recipes[site].envVar) e.var = sites[site];
    if (gh && needed.some((n) => n.site === site && n.workflow)) e.stores = [...base, "gh-secret"];
    conf.sites[site] = e;
  }
  const used = new Set(base);
  if (gh && Object.values(conf.sites).some((e: any) => e.stores?.length)) used.add("gh-secret");
  const so: Obj = {};
  for (const n of [...used].sort(codePointCompare)) {
    if (n in usable && Object.keys(usable[n].options).length) so[n] = usable[n].options;
  }
  if (Object.keys(so).length) conf.store_options = so;
  const m = sc.markers;
  const why = vault
    ? `${usable[vault].why} and your global config enables ${vault}`
    : 'no vault detected that your global config enables: .env (gitignored) + the Keychain (the default; "keychain": false turns it off)';
  const run = runCommand(used, sc.start, ".env", m.op?.env_file ?? null, mergedOpt(cfg, m, "infisical", "environment"));
  const notes: string[] = [];
  if (gh && used.has("gh-secret")) {
    notes.push("GitHub Actions reads ${{ secrets.NAME }}: the next workflow run picks the keys up");
  }
  const dn: Record<string, string> = {
    fly: "fly: secrets are staged; the next `fly deploy` applies them",
    wrangler: "wrangler: each secret put deploys a new Worker version",
    vercel: "vercel: production env vars; redeploy to pick them up",
  };
  for (const d of deploy) notes.push(dn[d]);
  return {
    schema: "keystand.init/1",
    root,
    needed,
    unknown,
    // .env holds keys in plaintext: say so (before `why`, so the frozen init goldens compare with the line dropped)
    vault: { store: vault ?? "env", ...(base.includes("env") ? { warning: STORES.env.warning } : {}), why },
    deploy,
    detected,
    config: conf,
    run,
    notes,
    scan: { files: sc.files, truncated: sc.truncated, env_files: sc.env_files },
  };
}

// ---------- writing ----------
/** Python == on parsed JSON (True == 1). */
export function pyEq(a: any, b: any): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => pyEq(x, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && pyEq(a[k], b[k]));
  }
  if ((typeof a === "number" || typeof a === "boolean") && (typeof b === "number" || typeof b === "boolean")) {
    return Number(a) === Number(b);
  }
  return a === b;
}

const isDict = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);

/** [merged, kept]: `neu`'s keys added where `old` lacks them; `old`'s values always win. `kept` lists
 * [path, old, new] where init would have chosen something else. */
export function mergeAdditive(old: Obj, neu: Obj, path = ""): [Obj, [string, any, any][]] {
  const out: Obj = structuredClone(old);
  const kept: [string, any, any][] = [];
  for (const [k, v] of Object.entries(neu)) {
    const p = path ? `${path}.${k}` : k;
    if (!Object.hasOwn(out, k)) out[k] = structuredClone(v);
    else if (isDict(out[k]) && isDict(v)) {
      const [m, k2] = mergeAdditive(out[k], v, p);
      out[k] = m;
      kept.push(...k2);
    } else if (!pyEq(out[k], v)) kept.push([p, out[k], v]);
  }
  return [out, kept];
}

export const dumps = (d: unknown): string => pyDumps(d, { indent: 2 }) + "\n";

export const diff = (oldText: string, newText: string): string =>
  unifiedDiff(oldText, newText, ".keystand.json (now)", ".keystand.json (after init)");

/** 'ignored' | 'missing' (would append) | 'tracked' | 'no-git'. */
export async function gitignoreState(root: string, name = ".env"): Promise<string> {
  const git = async (...a: string[]): Promise<number | null> => {
    try {
      const r = await runCli(["git", "-C", root, ...a], { timeout: 10 });
      return r.timedOut ? null : r.rc;
    } catch {
      return null;
    }
  };
  if ((await git("rev-parse")) !== 0) return "no-git";
  if ((await git("ls-files", "--error-unmatch", "--", name)) === 0) return "tracked";
  return (await git("check-ignore", "-q", "--", name)) === 0 ? "ignored" : "missing";
}
