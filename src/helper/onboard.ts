// Onboarding a repo or folder (docs/onboarding-init.md): the port of kgstores/onboard.py. How the project stores and
// reads secrets, what Keystand recommends, the run-script wiring for a vault's own runner, and whether every name the
// code reads is provided. Nothing here reads a secret value: .env files give names only (projectscan.scan), code files
// are matched for the way they read env vars, manifests for dependencies. Wiring edits only run scripts and config files
// (package.json scripts, Makefile recipes, Procfile.dev, README.md, .env.tpl), never application source, and only when
// the caller applies it after a confirmation. Keep in step with the Python (differential tests in init_up_test.ts).
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { dirname, join, resolve } from "../core/path.ts";
import { unifiedDiff } from "../core/difflib.ts";
import { type ProjectScan, readSmall, walk } from "./projectscan.ts";
import { splitlines } from "./scan.ts";

type Obj = Record<string, any>;

export const MANIFESTS = [
  "package.json",
  "pubspec.yaml",
  "pyproject.toml",
  "requirements.txt",
  "go.mod",
  "Cargo.toml",
  "deno.json",
  "deno.jsonc",
];
const PROJECT_FILES = [".keystand.json", ".keyrack.json", ".keygal.json"];
const TEMPLATES = [".env.example", ".env.sample", ".env.template", ".env.tpl"];
const TEMPLATE_SUFFIXES = [".example", ".sample", ".template", ".tpl"];
export const TITLES: Record<string, string> = {
  doppler: "Doppler",
  infisical: "Infisical",
  op: "1Password",
  env: ".env file",
  vault: "HashiCorp Vault",
  "aws-sm": "AWS Secrets Manager",
  "gcp-sm": "Google Secret Manager",
  "gh-secret": "GitHub Actions secrets",
  vercel: "Vercel",
  netlify: "Netlify",
  fly: "Fly.io",
  wrangler: "Cloudflare Workers",
  supabase: "Supabase",
  firebase: "Firebase",
  railway: "Railway",
  render: "Render",
  "docker-compose": "docker-compose env_file",
  "env-file": ".env file",
};
const MECH_ORDER = [
  "env-file",
  "doppler",
  "infisical",
  "op",
  "vault",
  "aws-sm",
  "gcp-sm",
  "gh-secret",
  "vercel",
  "netlify",
  "fly",
  "wrangler",
  "supabase",
  "firebase",
  "railway",
  "render",
  "docker-compose",
];
export const RUNNERS: Record<string, string> = {
  doppler: "doppler run -- ",
  infisical: "infisical run -- ",
  op: "op run --env-file=.env.tpl -- ",
};
const RUNNER_MARKS = ["doppler run", "infisical run", "op run"];
const HOSTING = ["vercel", "netlify", "fly", "wrangler"];
const NOT_SECRET = new Set([
  "NODE_ENV",
  "PORT",
  "HOST",
  "HOSTNAME",
  "CI",
  "DEBUG",
  "TZ",
  "MODE",
  "DEV",
  "PROD",
  "SSR",
  "BASE_URL",
  "NEXT_RUNTIME",
  "TERM",
  "SHELL",
  "LOG_LEVEL",
]);
const NOT_SECRET_PREFIX = [
  "NPM_",
  "VERCEL_",
  "NETLIFY",
  "FLY_",
  "CF_PAGES",
  "GITHUB_",
  "RUNNER_",
  "RENDER_",
  "RAILWAY_",
];
const PUBLIC_PREFIX = ["NEXT_PUBLIC_", "VITE_", "EXPO_PUBLIC_", "REACT_APP_", "PUBLIC_"];
const KEYISH = /(?:KEY|TOKEN|SECRET|PASSWORD)/;
const JS = [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro"];
const CODE_READERS: [string, string[], RegExp][] = [
  ["process.env", JS, /\bprocess\.env\b/],
  ["import.meta.env", [".js", ".jsx", ".ts", ".tsx", ".mjs", ".vue", ".svelte", ".astro"], /\bimport\.meta\.env\b/],
  ["Deno.env", [".js", ".ts", ".tsx", ".mjs"], /\bDeno\.env\.get\(/],
  ["python-dotenv", [".py"], /\bload_dotenv\(/],
  ["os.environ", [".py"], /\bos\.(?:environ|getenv)\b/],
  ["dart-define", [".dart"], /\bString\.fromEnvironment\(/],
  ["os.Getenv", [".go"], /\bos\.(?:Getenv|LookupEnv)\(/],
  ["std::env", [".rs"], /\benv::var\(/],
];
const CODE_SUFFIXES = [...JS, ".py", ".dart", ".go", ".rs"];
const READER_TEXT: Record<string, string> = {
  next: "Next.js loads .env, .env.local and .env.<mode>(.local) into process.env itself",
  vite: "Vite loads .env files itself; the browser build sees only VITE_* names (import.meta.env)",
  dotenv: "dotenv loads .env into process.env",
  "react-native-config": "react-native-config compiles .env into the app",
  "react-native-dotenv": "react-native-dotenv compiles .env into the app",
  "process.env": "the code reads process.env",
  "import.meta.env": "the code reads import.meta.env",
  "Deno.env": "the code reads Deno.env",
  "python-dotenv": "python-dotenv loads .env into os.environ",
  "os.environ": "the code reads os.environ",
  flutter_dotenv: "flutter_dotenv bundles .env as an app asset",
  "dart-define": "values compiled in at build time (--dart-define / --dart-define-from-file)",
  godotenv: "godotenv loads .env into the environment",
  "os.Getenv": "the code reads os.Getenv",
  dotenvy: "dotenvy loads .env into the environment",
  "std::env": "the code reads std::env::var",
};
const READER_ORDER = Object.keys(READER_TEXT);
const DART_DEFINE = /--dart-define(?:-from-file)?\b/;
const SCRIPT_FILES = ["Makefile", "justfile", "Justfile", "codemagic.yaml"];
const MAKE_TARGET = /^([A-Za-z0-9_.-]+)\s*:(?!=)/;
const WRAP_TARGETS = ["dev", "run", "serve", "start"];

const sortStr = (a: string[]) => [...a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
const cmpTuple = (a: (string | number)[], b: (string | number)[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};
const isFile = async (p: string) => (await fs.stat(p))?.isFile ?? false;
const exists = async (p: string) => (await fs.stat(p, false)) !== null;
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function suffix(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 && i < name.length - 1 ? name.slice(i) : "";
}

function jsonObj(text: string | null): Obj {
  try {
    const d = JSON.parse(text || "{}");
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

function deps(pkg: Obj): Obj {
  const out: Obj = {};
  for (const k of ["dependencies", "devDependencies"]) {
    const v = pkg[k];
    if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(out, v);
  }
  return out;
}

export function isTemplate(rel: string): boolean {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  return TEMPLATES.includes(name) || TEMPLATE_SUFFIXES.some((s) => name.endsWith(s));
}

export function isEnvFile(rel: string): boolean {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  return name.startsWith(".env") || name.endsWith(".env");
}

// ---------- where init looks ----------
function upward(start: string, stop: string): string[] {
  const out: string[] = [];
  for (let d = start;;) {
    out.push(d);
    const up = dirname(d);
    if (d === stop || up === d) return out;
    d = up;
  }
}

async function gitTop(start: string): Promise<string | null> {
  for (let d = start;;) {
    fs.allow(d);
    if (await exists(join(d, ".git"))) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** The folder `init` (no path) works on: the nearest folder up to the git top level that holds a project file, else
 * one that holds an app manifest, else the git top level (else `start`). */
export async function initRoot(start: string): Promise<string> {
  start = await fs.realPath(resolve(start));
  const top = (await gitTop(start)) ?? start;
  const dirs = upward(start, top);
  for (const d of dirs) {
    for (const n of PROJECT_FILES) if (await isFile(join(d, n))) return d;
  }
  for (const d of dirs) {
    for (const n of MANIFESTS) if (await isFile(join(d, n))) return d;
  }
  return top;
}

// ---------- detection ----------
async function readIf(p: string): Promise<string | null> {
  return (await isFile(p)) ? (await readSmall(p)) ?? "" : null;
}

/** How the project stores and reads secrets. `sc` is projectscan.scan(root). Names and files only. */
export async function detect(root: string, sc: ProjectScan): Promise<Obj> {
  const pkgText = await readIf(join(root, "package.json"));
  const pkg = pkgText !== null ? jsonObj(pkgText) : null;
  const dp = pkg !== null ? deps(pkg) : {};
  const pubspec = await readIf(join(root, "pubspec.yaml"));
  let py = "";
  let hasPy = false;
  for (const n of ["requirements.txt", "pyproject.toml", "Pipfile"]) {
    const t = await readIf(join(root, n));
    if (t !== null) {
      py += t.toLowerCase();
      hasPy = true;
    }
  }
  const gomod = await readIf(join(root, "go.mod"));
  const cargo = await readIf(join(root, "Cargo.toml"));
  let deno: string | null = null;
  for (const n of ["deno.json", "deno.jsonc"]) {
    if (await isFile(join(root, n))) {
      deno = n;
      break;
    }
  }
  const kinds: string[] = [];
  if (pkg !== null) {
    kinds.push("node");
    for (const [k, dep] of [["next", "next"], ["vite", "vite"], ["react-native", "react-native"], ["expo", "expo"]]) {
      if (dep in dp) kinds.push(k);
    }
  }
  if (py || hasPy) kinds.push("python");
  if (pubspec !== null && /^\s*flutter\s*:/m.test(pubspec)) kinds.push("flutter");
  else if (pubspec !== null) kinds.push("dart");
  if (gomod !== null) kinds.push("go");
  if (cargo !== null) kinds.push("rust");
  if (deno) kinds.push("deno");
  const readers: Record<string, string> = {};
  const reader = (kind: string, why: string) => {
    if (!(kind in readers)) readers[kind] = why;
  };
  for (
    const [dep, kind] of [
      ["next", "next"],
      ["vite", "vite"],
      ["dotenv", "dotenv"],
      ["dotenv-cli", "dotenv"],
      ["@nestjs/config", "dotenv"],
      ["react-native-config", "react-native-config"],
      ["react-native-dotenv", "react-native-dotenv"],
    ]
  ) {
    if (dep in dp) reader(kind, `package.json (${dep})`);
  }
  if (py.includes("python-dotenv")) reader("python-dotenv", "requirements (python-dotenv)");
  if (pubspec && /^\s*flutter_dotenv\s*:/m.test(pubspec)) reader("flutter_dotenv", "pubspec.yaml (flutter_dotenv)");
  if (gomod && gomod.includes("joho/godotenv")) reader("godotenv", "go.mod (joho/godotenv)");
  if (cargo && /^\s*dotenvy?\s*=/m.test(cargo)) reader("dotenvy", "Cargo.toml (dotenvy)");
  const mech: Obj[] = [];
  for (const rel of sc.env_files ?? []) {
    if (!isTemplate(rel) && !(sc.op_files ?? []).includes(rel)) mech.push({ kind: "env-file", why: rel });
  }
  for (const [name, m] of Object.entries(sc.markers ?? {})) mech.push({ kind: name, why: m.why });
  const extra: Record<string, string> = {};
  if ("node-vault" in dp || py.includes("hvac") || "VAULT_ADDR" in (sc.vars ?? {})) {
    extra.vault = "node-vault" in dp
      ? "package.json (node-vault)"
      : py.includes("hvac")
      ? "requirements (hvac)"
      : "VAULT_ADDR in the code";
  }
  if ("@aws-sdk/client-secrets-manager" in dp) extra["aws-sm"] = "package.json (@aws-sdk/client-secrets-manager)";
  if ("@google-cloud/secret-manager" in dp || py.includes("google-cloud-secret-manager")) {
    extra["gcp-sm"] = "@google-cloud/secret-manager" in dp
      ? "package.json (@google-cloud/secret-manager)"
      : "requirements (google-cloud-secret-manager)";
  }
  const apps: string[] = [];
  const rootReal = await fs.realPath(root);
  for await (const f of walk(rootReal)) {
    const rel = f.slice(rootReal.length + (rootReal === "/" ? 0 : 1));
    const name = f.slice(f.lastIndexOf("/") + 1);
    const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    const sfx = suffix(name);
    if (MANIFESTS.includes(name) && parent && !apps.includes(parent) && parent.split("/").length - 1 < 3) {
      apps.push(parent);
    }
    const low = name.toLowerCase();
    if ((low.startsWith("docker-compose") || low.startsWith("compose")) && (sfx === ".yml" || sfx === ".yaml")) {
      if (/^\s*env_file\s*:/m.test((await readSmall(f)) ?? "")) extra["docker-compose"] ??= rel;
      continue;
    }
    if (SCRIPT_FILES.includes(name) || sfx === ".sh" || (name === "package.json" && !parent)) {
      if (DART_DEFINE.test((await readSmall(f)) ?? "")) reader("dart-define", rel);
      continue;
    }
    if (!CODE_SUFFIXES.includes(sfx)) continue;
    const text = await readSmall(f);
    if (!text) continue;
    for (const [kind, sfxs, rx] of CODE_READERS) {
      if (sfxs.includes(sfx) && !(kind in readers) && rx.test(text)) reader(kind, rel);
    }
    if (!("aws-sm" in extra) && /SecretsManagerClient|client\(\s*['"]secretsmanager['"]/.test(text)) {
      extra["aws-sm"] = rel;
    }
    if (!("gcp-sm" in extra) && text.includes("SecretManagerServiceClient")) extra["gcp-sm"] = rel;
  }
  for (const [k, why] of Object.entries(extra)) mech.push({ kind: k, why });
  const order = (k: string) => (MECH_ORDER.includes(k) ? MECH_ORDER.indexOf(k) : MECH_ORDER.length);
  mech.sort((a, b) => cmpTuple([order(a.kind), a.kind, a.why ?? ""], [order(b.kind), b.kind, b.why ?? ""]));
  const names: Obj = { code: [], templates: [], env: [], workflows: sortStr(Object.keys(sc.workflow_vars ?? {})) };
  for (const v of sortStr(Object.keys(sc.vars ?? {}))) {
    const srcs = sc.vars[v];
    if (srcs.some((s) => !isEnvFile(s))) names.code.push(v);
    if (srcs.some((s) => isEnvFile(s) && isTemplate(s))) names.templates.push(v);
    if (srcs.some((s) => isEnvFile(s) && !isTemplate(s))) names.env.push(v);
  }
  const scriptsObj = pkg?.scripts;
  const mk = await readIf(join(root, "Makefile"));
  const scripts = {
    "package.json": scriptsObj && typeof scriptsObj === "object" && !Array.isArray(scriptsObj)
      ? sortStr(Object.keys(scriptsObj))
      : [],
    Makefile: mk !== null ? makeTargets(mk) : [],
    "Procfile.dev": await isFile(join(root, "Procfile.dev")),
  };
  return {
    kinds,
    client: kinds.some((k) => ["flutter", "react-native", "expo"].includes(k)),
    readers: READER_ORDER.filter((k) => k in readers).map((k) => ({ kind: k, why: readers[k], how: READER_TEXT[k] })),
    mechanisms: mech,
    names,
    apps: sortStr(apps).slice(0, 20),
    scripts,
  };
}

export function makeTargets(text: string): string[] {
  const s = new Set<string>();
  for (const l of splitlines(text)) {
    const m = l.match(MAKE_TARGET);
    if (m) s.add(m[1]);
  }
  return sortStr([...s]);
}

export const wrapScripts = (names: string[]) =>
  names.filter((n) => ["dev", "develop", "serve"].includes(n) || n.startsWith("dev:"));

// ---------- recommendation ----------
export function usedNames(det: Obj): string[] {
  const out = new Set<string>([...det.names.code, ...det.names.templates]);
  return sortStr([...out].filter((n) => !NOT_SECRET.has(n) && !NOT_SECRET_PREFIX.some((p) => n.startsWith(p))));
}

export function vaultInUse(det: Obj): string | null {
  const kinds = det.mechanisms.map((m: Obj) => m.kind);
  return ["doppler", "infisical", "op", "vault", "aws-sm", "gcp-sm"].find((k) => kinds.includes(k)) ?? null;
}

export function defaultWiring(det: Obj, store: string): string {
  if (!(store in RUNNERS)) return store === "env" ? "env" : "none";
  const s = det.scripts;
  const has = !!(wrapScripts(s["package.json"]).length || s["package.json"].includes("start") ||
    s.Makefile.some((t: string) => WRAP_TARGETS.includes(t)) || s["Procfile.dev"]);
  return has ? "runner" : "env";
}

/** tools: {"op"|"doppler"|"infisical": {installed, ready}}. Returns the suggestion; never applied here. */
export function recommend(det: Obj, tools: Obj): Obj {
  const mech: Obj[] = det.mechanisms;
  const files = mech.filter((m) => m.kind === "env-file").map((m) => m.why);
  const where = (files.length ? files.join(", ") : "") + (files.length && mech.length > files.length ? "; " : "") +
    mech.filter((m) => m.kind !== "env-file").map((m) => `${TITLES[m.kind] ?? m.kind} (${m.why})`).join("; ");
  const how = det.readers.map((r: Obj) => r.kind).join(", ");
  const current = (where ? `secrets live in: ${where}` : "no secrets store found") +
    (how ? `; the code reads them with: ${how}` : "");
  const opReady = !!tools.op?.ready;
  const alts: Obj[] = [], warnings: string[] = [];
  let reasons: string[] = [];
  const inuse = vaultInUse(det);
  let store: string;
  if (det.client) {
    const app = det.kinds.includes("flutter") ? "Flutter" : "React Native";
    store = "env";
    reasons = [
      `${app} apps read config at build time (a bundled .env or --dart-define-from-file), so a build-time ` +
      "file is what the build needs",
      "Keystand keeps that file gitignored and 0600, and can refresh it from a vault",
    ];
    warnings.push(
      "Anything compiled into an app binary is public: anyone can extract it. Ship only publishable " +
        "keys in the app; keep server keys (payments, AI, admin) on a server or backend function and " +
        "call that.",
    );
    alts.push({
      store: "doppler",
      title: TITLES.doppler,
      why: "keep the master copy in Doppler (free Developer plan) and refresh the build file from it " +
        "(keystand copy --all --from doppler --to env --yes)",
    });
    if (opReady) {
      alts.push({
        store: "op",
        title: TITLES.op,
        why: "`op` is installed and signed in here; keep the master copy in 1Password",
      });
    }
  } else if (inuse) {
    store = inuse;
    if (inuse in RUNNERS) {
      reasons = [
        `this project already uses ${TITLES[inuse]}`,
        "Keystand writes new keys there; the code keeps " +
        `reading env vars through \`${RUNNERS[inuse].trim()} <cmd>\``,
      ];
    } else {
      // honest: Keystand names its items itself (keystand/<site>/<id>), so the code reads none of them on its own
      reasons = [
        `this project already uses ${TITLES[inuse]}`,
        `Keystand can keep new keys there (the ${inuse} store), but under its own item names, which your code ` +
        "doesn't read: Keystand cannot make your app read them. Point the code at those items yourself, or " +
        "also deliver to .env",
      ];
    }
  } else {
    store = "doppler";
    reasons = [
      "free Developer plan: one copy for every machine and teammate instead of .env files",
      "`doppler run -- <cmd>` injects the secrets as env vars, so code that reads them " +
      "(process.env, os.environ, ...) works unchanged",
      "Keystand writes new keys straight into it and can copy your .env keys there (keystand copy)",
    ];
    if (opReady) {
      alts.push({
        store: "op",
        title: TITLES.op,
        why: "`op` is installed and signed in here; `op run --env-file=.env.tpl -- <cmd>` " +
          "resolves op:// references",
      });
    }
    alts.push({
      store: "infisical",
      title: TITLES.infisical,
      why: "free and open source (cloud or self-hosted); `infisical run -- <cmd>`",
    });
  }
  const deploy = mech.filter((m) => HOSTING.includes(m.kind)).map((m) => ({
    store: m.kind,
    title: TITLES[m.kind],
    why: `${m.why}: production secrets go there (keystand get <site> --to ${m.kind}); the vault ` +
      "stays the copy for local dev",
  }));
  const pub = sortStr([
    ...new Set(
      [...usedNames(det), ...det.names.env].filter((n) => PUBLIC_PREFIX.some((p) => n.startsWith(p)) && KEYISH.test(n)),
    ),
  ]);
  if (pub.length) {
    warnings.push(
      `${pub.join(", ")}: names starting NEXT_PUBLIC_, VITE_, EXPO_PUBLIC_ or REACT_APP_ are ` +
        "bundled into the browser or app build and are public; use them only for publishable keys.",
    );
  }
  return {
    current,
    store,
    title: TITLES[store],
    reasons,
    wiring: defaultWiring(det, store),
    alternatives: alts,
    deploy,
    warnings,
  };
}

// ---------- wiring ----------
const INLINE0 = /\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*=[^\s$]/;
const INLINE1 = /[A-Za-z0-9_\-]{32,}/g;

/** A script line that may carry a value inline: never printed, never wired. */
export function inlineValue(s: string): boolean {
  if (INLINE0.test(s)) return true;
  for (const m of s.matchAll(INLINE1)) if (/[0-9]/.test(m[0]) && /[A-Za-z]/.test(m[0])) return true;
  return false;
}

const wrapped = (s: string) => RUNNER_MARKS.some((x) => s.includes(x));

export const udiff = (name: string, old: string, neu: string) =>
  unifiedDiff(old, neu, `${name} (now)`, `${name} (after wiring)`);

function scriptsSpan(text: string): [number, number] | null {
  const m = text.match(/"scripts"\s*:\s*\{/);
  if (!m) return null;
  const start = m.index! + m[0].length;
  let depth = 1, ins = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (ins) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') ins = false;
    } else if (c === '"') ins = true;
    else if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return [start, i];
    }
  }
  return null;
}

type Edit = [string, Obj[], Obj[]];

/** [new text, changes, skipped] for package.json: dev scripts wrapped; no dev script -> a start:local script. */
export function wirePackage(text: string, prefix: string, pm: string): Edit {
  const pkg = jsonObj(text);
  const scripts = pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts) ? pkg.scripts : {};
  const span = scriptsSpan(text);
  if (!Object.keys(scripts).length || !span) return [text, [], []];
  const changes: Obj[] = [], skipped: Obj[] = [];
  const [a, b] = span;
  let body = text.slice(a, b);
  const targets = wrapScripts(Object.keys(scripts));
  for (const n of targets) {
    const v = scripts[n];
    if (typeof v !== "string" || wrapped(v)) continue;
    if (inlineValue(v)) {
      skipped.push({
        file: "package.json",
        what: `scripts.${n}`,
        why: "it has an inline value; move it to the vault first",
      });
      continue;
    }
    const m = body.match(new RegExp(`("${reEscape(n)}"\\s*:\\s*")`));
    if (!m) continue;
    const end = m.index! + m[0].length;
    body = body.slice(0, end) + prefix + body.slice(end);
    changes.push({ file: "package.json", what: `scripts.${n}` });
  }
  if (
    !targets.length && typeof scripts.start === "string" && !("start:local" in scripts) && !wrapped(scripts.start)
  ) {
    const m = body.match(/([ \t]*)"start"\s*:\s*"(?:[^"\\]|\\.)*"/);
    if (m) {
      const run = ["npm", "yarn", "pnpm"].includes(pm) ? `${pm} start` : `${pm} run start`;
      const end = m.index! + m[0].length;
      body = body.slice(0, end) + `,\n${m[1]}"start:local": "${prefix}${run}"` + body.slice(end);
      changes.push({
        file: "package.json",
        what: "scripts.start:local",
        why: "start also runs in production, where the vault CLI may be missing, so it is left alone",
      });
    }
  }
  return [text.slice(0, a) + body + text.slice(b), changes, skipped];
}

export function wireMakefile(text: string, prefix: string): Edit {
  const out: string[] = [], changes: Obj[] = [], skipped: Obj[] = [];
  let cur: string | null = null;
  for (let l of text.split("\n")) {
    const m = l.match(MAKE_TARGET);
    if (m) cur = m[1];
    else if (l && !l.startsWith("\t")) cur = !l.startsWith("#") ? null : cur;
    const r = l.match(/^\t([@+-]*)(.*)$/);
    if (
      r && cur !== null && WRAP_TARGETS.includes(cur) && r[2].trim() && !wrapped(r[2]) &&
      !/^(\$\(MAKE\)|make\b)/.test(r[2])
    ) {
      if (inlineValue(r[2])) {
        skipped.push({
          file: "Makefile",
          what: `${cur}`,
          why: "a recipe line has an inline value; move it to the vault first",
        });
      } else {
        l = "\t" + r[1] + prefix + r[2];
        if (!changes.some((c) => c.what === cur)) changes.push({ file: "Makefile", what: cur });
      }
    }
    out.push(l);
  }
  return [out.join("\n"), changes, skipped];
}

export function wireProcfile(text: string, prefix: string): Edit {
  const out: string[] = [], changes: Obj[] = [], skipped: Obj[] = [];
  for (let l of text.split("\n")) {
    const m = l.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (m && m[2].trim() && !wrapped(m[2])) {
      if (inlineValue(m[2])) skipped.push({ file: "Procfile.dev", what: m[1], why: "it has an inline value" });
      else {
        l = `${m[1]}: ${prefix}${m[2]}`;
        changes.push({ file: "Procfile.dev", what: m[1] });
      }
    }
    out.push(l);
  }
  return [out.join("\n"), changes, skipped];
}

/** op://<vault>/<item id>/credential for the newest live ledger key named `name` with a 1Password copy, or null. */
export function opReference(entries: Obj[], name: string): string | null {
  let best: [string, string] | null = null;
  for (const e of entries ?? []) {
    if (!e || typeof e !== "object" || !["active", undefined, null].includes(e.status)) continue;
    for (const p of e.pointers ?? []) {
      if (p?.store === "op" && (p.name || e.var) === name) {
        const vault = (p.scope ?? {}).vault;
        if (
          typeof vault === "string" && typeof p.loc === "string" &&
          /^[A-Za-z0-9][A-Za-z0-9 _.@-]{0,99}$/.test(vault) && /^[A-Za-z0-9]{1,64}$/.test(p.loc)
        ) {
          const at = e.createdAt || "";
          if (best === null || at > best[0]) best = [at, `op://${vault}/${p.loc}/credential`];
        }
      }
    }
  }
  return best ? best[1] : null;
}

/** The .env.tpl for `op run`: references only (never values). Existing lines are kept, except that a line naming the
 * 1Password item of a rotated or revoked key points at the newest key's item; missing names are added. */
export function envTpl(existing: string, names: string[], entries: Obj[], cmd = "keystand"): [string, string[]] {
  const have = new Set<string>();
  const lines = existing
    ? splitlines(existing)
    : ["# 1Password references for `op run --env-file=.env.tpl -- <cmd>` (no values; written by keystand init)"];
  // the 1Password items of keys that are no longer active (rotated or revoked): a line naming one follows the newest key
  const retired = new Set<string>();
  for (const e of entries ?? []) {
    if (!e || typeof e !== "object" || ["active", undefined, null].includes(e.status)) continue;
    for (const p of e.pointers ?? []) if (p?.store === "op" && typeof p.loc === "string") retired.add(p.loc);
  }
  const add: string[] = [], updated: string[] = [];
  lines.forEach((l, i) => {
    const m = l.match(/^\s*#?\s*([A-Z][A-Z0-9_]*)\s*=/);
    if (!m) return;
    have.add(m[1]);
    const old = l.match(/op:\/\/[^/"'#\r\n]+\/([^/\s"'#]+)\//)?.[1];
    if (l.trimStart().startsWith("#") || !old || !retired.has(old)) return;
    const ref = opReference(entries, m[1]);
    if (ref && !ref.includes(`/${old}/`)) {
      lines[i] = ref.includes(" ") ? `${m[1]}="${ref}"` : `${m[1]}=${ref}`;
      updated.push(lines[i]);
    }
  });
  for (const n of names) {
    if (have.has(n)) continue;
    const ref = opReference(entries, n);
    if (ref) add.push(ref.includes(" ") ? `${n}="${ref}"` : `${n}=${ref}`);
    else add.push(`# ${n}=  (not in 1Password yet: ${cmd} copy ${n} --from env --to op)`);
  }
  if (!add.length && !updated.length) return [existing, []];
  return [[...lines, ...add].join("\n") + "\n", [...updated, ...add]];
}

/** The planned changes for this store and mode. Nothing is written here; applyWiring writes `files`. */
export async function wiring(
  root: string,
  det: Obj,
  store: string,
  mode: string,
  start: Obj | null | undefined,
  entries: Obj[] = [],
  cmd = "keystand",
): Promise<Obj> {
  const out: Obj = { store, mode, changes: [], skipped: [], diff: "", files: {}, run: null, notes: [] };
  const startcmd = start?.cmd || "<your start command>";
  if (mode === "env") {
    out.run = startcmd;
    if (store !== "env") {
      out.notes.push(
        `keep .env as a local copy (gitignored, 0600); refresh it from ${TITLES[store] ?? store}` +
          ` with \`${cmd} copy --all --from ${store} --to env --yes\` (rotate updates it too)`,
      );
    }
    return out;
  }
  if (mode !== "runner" || !(store in RUNNERS)) {
    out.mode = "none";
    out.run = startcmd;
    if (store !== "env") {
      out.notes.push(
        `${TITLES[store] ?? store} has no runner, and Keystand cannot make your app read it: the app gets these ` +
          "keys only if its code reads those items itself",
      );
    }
    return out;
  }
  const prefix = RUNNERS[store];
  out.run = prefix + startcmd;
  const pm = (await exists(join(root, "pnpm-lock.yaml")))
    ? "pnpm"
    : (await exists(join(root, "yarn.lock")))
    ? "yarn"
    : (await exists(join(root, "bun.lockb"))) || (await exists(join(root, "bun.lock")))
    ? "bun"
    : "npm";
  const edits: [string, string, string, Obj[], Obj[]][] = [];
  const pj = await readSmallIf(join(root, "package.json"));
  if (pj !== null) edits.push(["package.json", pj, ...wirePackage(pj, prefix, pm)]);
  const mk = await readSmallIf(join(root, "Makefile"));
  if (mk !== null) edits.push(["Makefile", mk, ...wireMakefile(mk, prefix)]);
  const pf = await readSmallIf(join(root, "Procfile.dev"));
  if (pf !== null) edits.push(["Procfile.dev", pf, ...wireProcfile(pf, prefix)]);
  if (store === "op") {
    const old = (await readIf(join(root, ".env.tpl"))) ?? "";
    const [neu, added] = envTpl(old, sortStr([...new Set([...usedNames(det), ...det.names.env])]), entries, cmd);
    if (added.length) {
      edits.push([".env.tpl", old, neu, [{ file: ".env.tpl", what: `${added.length} reference line(s)` }], []]);
    }
  }
  const isWired = edits.some(([, old, neu]) => neu !== old);
  const rd = await readSmallIf(join(root, "README.md"));
  if (isWired && rd !== null && !rd.includes(prefix.trim())) {
    const neu = rd + (rd.endsWith("\n") || !rd ? "" : "\n") +
      `\n## Secrets\n\nThis project's secrets live in ${TITLES[store]}. Run the app with \`${out.run}\` ` +
      "(the dev scripts already do). `keystand up` puts any missing key there.\n";
    edits.push(["README.md", rd, neu, [{ file: "README.md", what: "a Secrets section" }], []]);
  }
  for (const [name, old, neu, ch, sk] of edits) {
    out.skipped.push(...sk);
    if (neu !== old) {
      out.changes.push(...ch);
      out.files[name] = neu;
      out.diff += udiff(name, old, neu);
    }
  }
  if (!out.changes.length && !out.skipped.length) out.notes.push(`nothing to wrap: run the app with \`${out.run}\``);
  return out;
}

/** Python: `if (root / name).is_file(): old = _read(...); if old is not None` (a too-big or linked file is skipped). */
async function readSmallIf(p: string): Promise<string | null> {
  return (await isFile(p)) ? await readSmall(p) : null;
}

const WIRE_FILES = ["package.json", "Makefile", "Procfile.dev", "README.md", ".env.tpl"];

/** Write the planned files (atomic; mode kept). Only run scripts, README.md and .env.tpl. */
export async function applyWiring(root: string, files: Record<string, string>): Promise<string[]> {
  const done: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    if (!WIRE_FILES.includes(name)) continue;
    const f = join(root, name);
    const l = await fs.stat(f, false);
    if (l?.isSymlink) continue;
    const mode = l?.mode != null ? l.mode & 0o777 : 0o644;
    await fs.writeAtomic(f, text);
    await fs.chmod(f, mode);
    done.push(name);
  }
  return done;
}

// ---------- coverage ----------
/** Is every name the code reads provided by the chosen path? Names only (ledger pointers, .env names, .env.tpl).
 * A ledger pointer counts only in a store whose runner hands it to the app as an env var (Doppler, Infisical);
 * 1Password only through a .env.tpl line; a store the app can't read (Vault, AWS, GCP, Bitwarden) provides nothing. */
export function coverage(det: Obj, store: string, mode: string, entries: Obj[] = [], tplText: string | null = null) {
  const used = usedNames(det);
  const inStore = new Set<string>();
  for (const e of entries ?? []) {
    if (!e || typeof e !== "object" || !["active", undefined, null].includes(e.status)) continue;
    for (const p of e.pointers ?? []) if (p?.store === store) inStore.add(p.name || e.var);
  }
  const tpl = new Set<string>();
  for (const l of splitlines(tplText ?? "")) {
    const m = l.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*\S/);
    if (m) tpl.add(m[1]);
  }
  const env = new Set<string>(det.names.env);
  const provided: Record<string, string> = {}, gaps: string[] = [], copy: string[] = [];
  for (const n of used) {
    const viaRunner = (store === "doppler" || store === "infisical") && inStore.has(n);
    if (viaRunner || (store === "op" && tpl.has(n))) provided[n] = store;
    else if (env.has(n)) {
      provided[n] = "env";
      if (store !== "env") copy.push(n);
    } else gaps.push(n);
  }
  return { store, mode, used, provided, gaps, copy };
}
