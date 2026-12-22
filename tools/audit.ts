// `deno task audit`: the deterministic, offline evidence behind security/claims.json (AUDIT.md explains how an
// auditor uses it). It reads the source tree and nothing else: no network, no subprocess, no env, no writes, no
// ~/.keystand (the task grants --allow-read=. only). It prints one JSON report on stdout and a short summary on
// stderr, and exits 1 when the tree drifted from what claims.json allows: a new network destination or call site, a
// new compiled permission, a manifest change, a new Secret.reveal() site, a new subprocess site, dynamic code, a new
// telemetry field, a tripwire pattern gone, an off-domain or code-like recipe value, or a feed key mismatch.
//
//   deno task audit                      JSON on stdout, summary on stderr
//   deno task audit --summary            the summary only
//   deno task audit --root <dir>         audit another tree (tools/trust_eval.ts runs the clean tree's audit on mutants)
//   deno task audit --bundle <file>      also verify this feed bundle (<file>.sig next to it) under the pinned keys
//
// This is a tripwire, not a proof: it finds call sites by pattern, so code written to dodge the patterns (an alias of
// fetch, a computed property) needs a reader. What it guarantees is that every change to the listed surfaces shows up
// as drift until a human updates claims.json, and that the evidence an auditor needs is in one place.
import { checkSchema, type Schema, Validator } from "./jsonschema.ts";

type Obj = Record<string, any>;
export interface Item {
  section: string;
  item: string;
  why: string;
  at?: string; // file:line
}
export interface Report {
  format: "keystand.audit/1";
  root: string;
  ok: boolean;
  failures: Item[];
  warnings: Item[];
  knownIssues: Obj[];
  sections: Record<string, Obj>;
}

const SCAN_DIRS = ["src", "extension"];
const SCAN_EXT = [".ts", ".js", ".html", ".json"];
const SKIP = [/^extension\/icons\//, /^extension\/recipes\.json/];
/** A line this long in a source file looks minified or packed (generated data files are allowlisted in claims). */
const MINIFIED_LINE = 2000;

// ------------------------------------------------------------------ files

interface Src {
  rel: string;
  lines: string[];
}
async function walk(root: string, dir: string, out: string[]): Promise<void> {
  let ents: Deno.DirEntry[];
  try {
    ents = [...Deno.readDirSync(`${root}/${dir}`)];
  } catch {
    return;
  }
  for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory) await walk(root, rel, out);
    else if (e.isFile && SCAN_EXT.some((x) => e.name.endsWith(x)) && !SKIP.some((re) => re.test(rel))) out.push(rel);
  }
}
async function sources(root: string): Promise<Src[]> {
  const rels: string[] = [];
  for (const d of SCAN_DIRS) await walk(root, d, rels);
  const out: Src[] = [];
  for (const rel of rels) out.push({ rel, lines: (await Deno.readTextFile(`${root}/${rel}`)).split("\n") });
  return out;
}
const isComment = (line: string) => /^\s*(\/\/|\/?\*|<!--)/.test(line);
const code = (s: Src) => s.rel.endsWith(".ts") || s.rel.endsWith(".js");

interface Hit {
  file: string;
  line: number;
  code: string;
}
function grep(srcs: Src[], re: RegExp, o: { codeOnly?: boolean; comments?: boolean } = {}): Hit[] {
  const hits: Hit[] = [];
  for (const s of srcs) {
    if (o.codeOnly !== false && !code(s)) continue;
    s.lines.forEach((l, i) => {
      if (!o.comments && isComment(l)) return;
      if (re.test(l)) hits.push({ file: s.rel, line: i + 1, code: l.trim().slice(0, 200) });
    });
  }
  return hits;
}

// ------------------------------------------------------------------ allowlist matching

interface Allow {
  file: string;
  match: string;
  count?: number;
  why?: string;
  to?: string;
  claim?: string;
  dependsOn?: string[];
}
/** Every hit must fit an entry ({file, match: a substring of the line}) at most `count` times (default 1). Hits beyond
 * that are failures; entries that matched fewer times than `count` are warnings (stale: update claims.json). */
function matchAllow(section: string, hits: Hit[], allow: Allow[], R: Ctx): Obj[] {
  const used = new Map<Allow, number>();
  const rows: Obj[] = [];
  for (const h of hits) {
    const a = allow.find((x) => x.file === h.file && h.code.includes(x.match) && (used.get(x) ?? 0) < (x.count ?? 1));
    if (a) used.set(a, (used.get(a) ?? 0) + 1);
    else R.fail(section, h.code, "not in security/claims.json (new site: read it, then list it with a reason)", h);
    rows.push({ at: `${h.file}:${h.line}`, code: h.code, allowed: !!a, ...(a?.why ? { why: a.why } : {}) });
  }
  for (const a of allow) {
    const n = used.get(a) ?? 0;
    if (n < (a.count ?? 1)) {
      R.warn(section, `${a.file}: ${a.match}`, `listed ${a.count ?? 1}x in claims.json, found ${n}x (stale entry)`);
    }
  }
  return rows;
}

class Ctx {
  failures: Item[] = [];
  warnings: Item[] = [];
  fail(section: string, item: string, why: string, h?: Hit) {
    this.failures.push({ section, item, why, ...(h ? { at: `${h.file}:${h.line}` } : {}) });
  }
  warn(section: string, item: string, why: string, h?: Hit) {
    this.warnings.push({ section, item, why, ...(h ? { at: `${h.file}:${h.line}` } : {}) });
  }
}

// ------------------------------------------------------------------ sections

const NET_CALL = new RegExp(
  String
    .raw`\bfetch\(|\bfetchFn\(|XMLHttpRequest|\bWebSocket\b|\bEventSource\b|sendBeacon|Deno\.(connect|connectTls|listen|listenTls|serve|startTls)\b|\bnew Image\(`,
);
const URL_RE = /\b(?:https?|wss?):\/\/([A-Za-z0-9*.-]*[A-Za-z0-9*-](?::\d+)?)/g;
const TEMPLATED_URL = /\b(?:https?|wss?):\/\/\$\{/;

function networkSection(srcs: Src[], A: Obj, R: Ctx): Obj {
  // 1. hosts named in URL literals (comments left out)
  const hosts = new Map<string, string[]>();
  for (const s of srcs) {
    s.lines.forEach((l, i) => {
      if (isComment(l)) return;
      for (const m of l.matchAll(URL_RE)) {
        const h = m[1].toLowerCase();
        const at = `${s.rel}:${i + 1}`;
        hosts.set(h, [...(hosts.get(h) ?? []), at]);
      }
    });
  }
  const allowHosts: Obj[] = A.hosts ?? [];
  const hostRows = [...hosts].sort(([a], [b]) => a.localeCompare(b)).map(([host, at]) => {
    const a = allowHosts.find((x) => x.host === host);
    if (!a) {
      R.fail("network.hosts", host, `URL host not in security/claims.json (seen at ${at.slice(0, 3).join(", ")})`);
    } else {
      const files = [...new Set(at.map((x) => x.replace(/:\d+$/, "")))];
      const off = files.filter((f) => !(a.files ?? []).includes(f));
      if (off.length) {
        R.fail("network.hosts", host, `named in a file claims.json doesn't list for it: ${off.join(", ")}`);
      }
    }
    return { host, contacted: a?.contacted ?? null, by: a?.by ?? null, sends: a?.sends ?? null, at };
  });
  for (const a of allowHosts) if (!hosts.has(a.host)) R.warn("network.hosts", a.host, "listed but not found (stale)");
  // 2. call sites that can reach the network
  const calls = matchAllow("network.calls", grep(srcs, NET_CALL), A.networkCalls ?? [], R);
  // 3. URLs built from a template (their host isn't a literal)
  const templated = matchAllow("network.templatedUrls", grep(srcs, TEMPLATED_URL), A.templatedUrls ?? [], R);
  return {
    contacted: hostRows.filter((h) => h.contacted === true).map((h) => ({ host: h.host, by: h.by, sends: h.sends })),
    references: hostRows.filter((h) => h.contacted === false).map((h) => h.host),
    hosts: hostRows,
    calls,
    templated,
  };
}

function flagsOf(flags: string[]): Obj {
  const o: Obj = {};
  for (const f of flags) {
    const [k, v] = f.split("=", 2) as [string, string | undefined];
    o[k] = v === undefined ? true : v.split(",");
  }
  return o;
}

async function permissionsSection(root: string, A: Obj, recipeCheckHosts: Set<string>, R: Ctx): Promise<Obj> {
  const P = await import(`file://${root}/src/permissions.ts`);
  const fixed = new Set<string>(A.netFixed ?? []);
  // hosts baked one release ahead of their recipe (src/permissions.ts CHECK_HOSTS_AHEAD; helper_test.ts keeps it honest)
  const ahead = new Set<string>(Object.values((P.CHECK_HOSTS_AHEAD ?? {}) as Record<string, string>));
  const out: Obj = {};
  for (const [name, prof] of Object.entries(P.PROFILES as Record<string, { flags: string[]; why: string }>)) {
    const f = flagsOf(prof.flags);
    const net: string[] = Array.isArray(f["--allow-net"]) ? f["--allow-net"] : [];
    const unknown = net.filter((h) => !fixed.has(h) && !recipeCheckHosts.has(h) && !ahead.has(h));
    for (const h of unknown) {
      R.fail(
        "permissions",
        `${name}: --allow-net ${h}`,
        "neither a fixed host in claims.json nor a first-party recipe's check host",
      );
    }
    const rest = prof.flags.filter((x) => !x.startsWith("--allow-net")).sort();
    const want = A.profiles?.[name];
    if (!want) R.fail("permissions", name, "a compiled profile claims.json doesn't list");
    else if (JSON.stringify(rest) !== JSON.stringify([...want].sort())) {
      const add = rest.filter((x) => !want.includes(x)), gone = want.filter((x: string) => !rest.includes(x));
      R.fail("permissions", name, `flags changed (added: ${add.join(" ") || "-"}; removed: ${gone.join(" ") || "-"})`);
    }
    out[name] = {
      why: prof.why,
      net: { fixed: net.filter((h) => fixed.has(h)), recipeCheckHosts: net.filter((h) => !fixed.has(h)).length },
      run: f["--allow-run"] ?? [],
      env: f["--allow-env"] ?? [],
      read: f["--allow-read"] ?? false,
      write: f["--allow-write"] ?? false,
      sys: f["--allow-sys"] ?? false,
    };
  }
  for (const name of Object.keys(A.profiles ?? {})) {
    if (!(name in P.PROFILES)) R.warn("permissions", name, "listed but no longer compiled");
  }
  return { profiles: out, netFixed: [...fixed], recipeCheckHosts: [...recipeCheckHosts].sort() };
}

/** The backticked names in the first column of docs/store-listing.md's permission table. */
export function storeListingPermissions(md: string): string[] {
  const sec = md.split("## Permissions")[1]?.split("\n## ")[0] ?? "";
  const names: string[] = [];
  for (const l of sec.split("\n")) {
    if (!l.startsWith("| `")) continue;
    const cell = l.split("|")[1];
    for (const m of cell.matchAll(/`([^`]+)`/g)) names.push(m[1]);
  }
  return names;
}

async function extensionSection(root: string, srcs: Src[], A: Obj, R: Ctx): Promise<Obj> {
  const m = JSON.parse(await Deno.readTextFile(`${root}/extension/manifest.json`));
  const want = A.manifest ?? {};
  for (const k of ["permissions", "optional_permissions", "host_permissions"]) {
    const got = [...(m[k] ?? [])].sort(), exp = [...(want[k] ?? [])].sort();
    if (JSON.stringify(got) !== JSON.stringify(exp)) {
      R.fail("extension.manifest", k, `manifest ${JSON.stringify(got)} != claims.json ${JSON.stringify(exp)}`);
    }
  }
  for (const k of want.absent ?? []) {
    if (k in m) R.fail("extension.manifest", k, "must not be in the manifest (claims.json: absent)");
  }
  const csp = JSON.stringify(m.content_security_policy ?? "");
  if (/unsafe-eval|wasm-unsafe-eval|https?:/.test(csp)) R.fail("extension.manifest", "content_security_policy", csp);
  const declared = [...(m.permissions ?? []), ...(m.optional_permissions ?? []), ...(m.host_permissions ?? [])];
  const listed = storeListingPermissions(await Deno.readTextFile(`${root}/docs/store-listing.md`));
  for (const p of declared) {
    if (!listed.includes(p)) {
      R.fail("extension.storeListing", p, "manifest permission without a row in docs/store-listing.md");
    }
  }
  for (const p of listed) {
    if (!declared.includes(p)) {
      R.fail("extension.storeListing", p, "docs/store-listing.md row for a permission the manifest doesn't ask for");
    }
  }
  // remote scripts or styles in the extension's pages
  const remote: Hit[] = [];
  for (const s of srcs.filter((x) => x.rel.startsWith("extension/") && x.rel.endsWith(".html"))) {
    s.lines.forEach((l, i) => {
      if (/<script[^>]+src=["']?(https?:)?\/\//i.test(l) || /<link[^>]+href=["']?(https?:)?\/\//i.test(l)) {
        remote.push({ file: s.rel, line: i + 1, code: l.trim() });
      }
    });
  }
  for (const h of remote) R.fail("extension.pages", h.code, "a page loads a remote script or stylesheet", h);
  // registered content scripts (on demand) and injected files: list them so a reader sees every one
  const registered = grep(srcs.filter((s) => s.rel.startsWith("extension/")), /registerContentScripts|executeScript\(/);
  return {
    manifest: {
      permissions: m.permissions ?? [],
      optional_permissions: m.optional_permissions ?? [],
      host_permissions: m.host_permissions ?? [],
      content_scripts: m.content_scripts ?? null,
      background: m.background ?? null,
      externally_connectable: m.externally_connectable ?? null,
      web_accessible_resources: m.web_accessible_resources ?? null,
      content_security_policy: m.content_security_policy ?? null,
    },
    storeListingRows: listed,
    remotePageResources: remote.length,
    scriptInjectionSites: registered.map((h) => `${h.file}:${h.line}`),
  };
}

function secretsSection(srcs: Src[], A: Obj, R: Ctx): Obj {
  return {
    revealSites: matchAllow("secrets.reveal", grep(srcs, /\.reveal(Str)?\(/), A.reveals ?? [], R),
    argvSecretOk: matchAllow("secrets.argv", grep(srcs, /argvSecretOk:\s*true/), A.argvSecretOk ?? [], R),
    consoleOfKey: matchAllow(
      "secrets.logging",
      grep(srcs, /console\.(log|error|warn|info|debug)\([^)]*\b(key|secret|token|value)\b/i),
      A.logging ?? [],
      R,
    ),
  };
}

function subprocessSection(srcs: Src[], A: Obj, R: Ctx): Obj {
  const re = /Deno\.Command\b|Deno\.run\(|child_process|\bexecSync\b|\bspawnSync\b|Deno\.dlopen|\bnew Worker\(/;
  return { sites: matchAllow("subprocess", grep(srcs, re), A.subprocesses ?? [], R) };
}

function dynamicCodeSection(srcs: Src[], A: Obj, R: Ctx): Obj {
  const banned = grep(
    srcs,
    /\beval\s*\(|new\s+Function\b|(^|[^.\w])Function\s*\(|set(Timeout|Interval)\(\s*["'`]|document\.write\(|WebAssembly\.|createElement\(\s*["']script|javascript:/,
  );
  // allowlisted: tests that this file itself is clean say "javascript:" in a regex, etc.
  const bannedRows = matchAllow("dynamicCode.banned", banned, A.dynamicBanned ?? [], R);
  const imports = grep(srcs, /\bimport\s*\(/);
  const nonLiteral = imports.filter((h) => !/\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/.test(h.code));
  // the only allowed ones are text that says "import (" (an error message), each listed with a reason
  matchAllow("dynamicCode.import", nonLiteral, A.dynamicImports ?? [], R);
  const scripts = grep(srcs, /\bimportScripts\s*\(/);
  for (const h of scripts) {
    if (!/importScripts\(\s*"[\w-]+\.js"\s*\)/.test(h.code)) {
      R.fail("dynamicCode.importScripts", h.code, "not a literal local file", h);
    }
  }
  const atob = matchAllow("dynamicCode.atob", grep(srcs, /\batob\s*\(/), A.atob ?? [], R);
  const longLines: Obj[] = [];
  for (const s of srcs.filter(code)) {
    const max = Math.max(0, ...s.lines.map((l) => l.length));
    if (max > MINIFIED_LINE) {
      const ok = (A.longLines ?? []).includes(s.rel);
      if (!ok) R.fail("dynamicCode.minified", s.rel, `a ${max}-character line: minified or packed code?`);
      longLines.push({ file: s.rel, maxLine: max, allowed: ok });
    }
  }
  return {
    banned: bannedRows,
    dynamicImports: imports.length,
    dynamicImportsNonLiteral: nonLiteral.length,
    importScripts: scripts.map((h) => h.code),
    atob,
    longLines,
  };
}

async function telemetrySection(root: string, A: Obj, R: Ctx): Promise<Obj> {
  const S = await import(`file://${root}/src/core/telemetry_schema.ts`);
  const want = A.telemetry ?? {};
  const fields = [...S.FIELDS];
  if (JSON.stringify(fields) !== JSON.stringify(want.fields)) {
    const add = fields.filter((f) => !(want.fields ?? []).includes(f));
    const gone = (want.fields ?? []).filter((f: string) => !fields.includes(f));
    R.fail(
      "telemetry",
      "FIELDS",
      `event fields changed (added: ${add.join(",") || "-"}; removed: ${gone.join(",") || "-"})`,
    );
  }
  if (S.ENDPOINT !== want.endpoint) R.fail("telemetry", "ENDPOINT", `${S.ENDPOINT} != claims.json ${want.endpoint}`);
  return { endpoint: S.ENDPOINT, fields, schema: S.SCHEMA, maxEvents: S.MAX_EVENTS };
}

async function tripwireSection(root: string, A: Obj, R: Ctx): Promise<Obj> {
  const rows: Obj[] = [];
  for (const t of A.tripwires ?? []) {
    let text = "";
    try {
      text = await Deno.readTextFile(`${root}/${t.file}`);
    } catch { /* missing file = tripwire gone */ }
    const lines = text.split("\n");
    const re = new RegExp(t.pattern);
    const i = lines.findIndex((l) => re.test(l));
    if (i < 0) R.fail("tripwires", t.id, `${t.file} no longer matches /${t.pattern}/ (${t.why})`);
    rows.push({ id: t.id, claim: t.claim, at: i < 0 ? null : `${t.file}:${i + 1}`, holds: i >= 0 });
  }
  return { tripwires: rows };
}

// ------------------------------------------------------------------ recipes

const FREE_TEXT = new Set(["note", "notes", "docs", "description"]);
const CODE_LIKE = /javascript:|<script|\beval\s*\(|\bFunction\s*\(|=>|\bimport\s*\(|\bdocument\.|\bwindow\.|\$\{/i;

/** Is `host` one of the recipe's domains or a subdomain of one? (A second implementation, WHATWG URL based, next to
 * src/core/pyurl.ts urlOn.) */
export function hostOn(url: string, domains: string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const h = u.hostname.toLowerCase();
  return domains.some((d) => h === d || h.endsWith("." + d));
}

/** Every string in a recipe with its JSON path; free-text fields (note, notes, docs) flagged. */
function strings(x: unknown, path: string[] = [], free = false, out: [string, string, boolean][] = []) {
  if (typeof x === "string") out.push([path.join("."), x, free]);
  else if (Array.isArray(x)) x.forEach((v, i) => strings(v, [...path, String(i)], free, out));
  else if (x && typeof x === "object") {
    for (const [k, v] of Object.entries(x)) strings(v, [...path, k], free || FREE_TEXT.has(k), out);
  }
  return out;
}

const label = (v: unknown) => Array.isArray(v) ? String(v[0]) : String(v);
const short = (url: string) => {
  try {
    const u = new URL(url);
    return u.host + (u.pathname === "/" ? "" : u.pathname);
  } catch {
    return url;
  }
};

/** One plain-English line for what a v1 recipe does, from its steps (no notes, no key formats). */
export function describeRecipe(r: Obj): string {
  const parts: string[] = [];
  for (const s of Array.isArray(r.steps) ? r.steps : []) {
    const what = s.text != null ? `"${label(s.text)}"` : s.selector ? `the element ${s.selector}` : "an element";
    switch (s.action) {
      case "click":
        parts.push(`click ${what}${s.mints ? " (this creates the key)" : ""}`);
        break;
      case "fill": {
        const v = String(s.value ?? "");
        parts.push(
          v === "{label}"
            ? "type the key's name"
            : /\{date\+\d+\}/.test(v)
            ? "type an expiry date"
            : v.includes("{code}")
            ? "type the emailed code"
            : `type "${v}"`,
        );
        break;
      }
      case "select":
        parts.push(`choose "${label(s.option ?? s.value ?? "")}"`);
        break;
      case "readKey":
        parts.push(s.from === "response" ? "read the new key from the page's own network answer" : "read the new key");
        break;
      case "gmailCode":
        parts.push(`read a code from the newest Gmail message from "${s.from ?? r.emailVerify?.from ?? "the site"}"`);
        break;
      case "checkPerms":
        parts.push("tick the permission boxes the user asked for");
        break;
      case "goto":
        parts.push(`open ${short(String(s.url ?? ""))}`);
        break;
      default:
        parts.push(String(s.action));
    }
  }
  let line = `${r.site}: opens ${short(String(r.startUrl ?? r.keysPage ?? ""))}; ${parts.join(", ")}.`;
  if (r.apiSteps) line += " Makes the key through the site's own API with the user's token (apiSteps).";
  if (r.check?.url) line += ` Checks the key at ${short(String(r.check.url))}.`;
  else line += " No key check.";
  const rv = r.revoke;
  if (rv && typeof rv === "object" && Object.keys(rv).length) {
    const chain = [
      rv.rowButton ?? rv.rowButtonSelector,
      rv.menuItem,
      rv.confirmType ? "types the confirmation" : null,
      rv.confirmButton,
    ]
      .filter((x) => x != null).map((x) => typeof x === "string" && x.startsWith("types") ? x : `"${label(x)}"`);
    line += ` Revokes in its own row: ${chain.join(" > ")}.`;
  } else line += " Cannot revoke (no revoke steps).";
  line += ` Acts only on ${(r.domains ?? []).join(", ")}.`;
  return line;
}

async function recipesSection(root: string, R: Ctx): Promise<{ section: Obj; checkHosts: Set<string> }> {
  const L = await import(`file://${root}/src/core/recipe/lint_v2.ts`);
  let registry: unknown = undefined;
  try {
    registry = JSON.parse(await Deno.readTextFile(`${root}/sites/registry.json`));
  } catch { /* no registry: lint without it */ }
  const files: string[] = [];
  for (const dir of ["recipes", "recipes/v2"]) {
    try {
      for (const e of Deno.readDirSync(`${root}/${dir}`)) {
        if (e.isFile && e.name.endsWith(".json")) files.push(`${dir}/${e.name}`);
      }
    } catch { /* none */ }
  }
  files.sort();
  if (!files.length) {
    // the recipes live in keystandhq/keystand-recipes; `deno task recipes` puts the locked commit in recipes/
    R.fail("recipes", "recipes/", "no recipes: fetch them first with `deno task recipes` (recipes.lock.json)");
  }
  const checkHosts = new Set<string>();
  const allDomains = new Set<string>();
  const rows: Obj[] = [];
  const offDomain: Obj[] = [];
  let lintErrors = 0;
  for (const f of files) {
    let r: Obj;
    try {
      r = JSON.parse(await Deno.readTextFile(`${root}/${f}`));
    } catch {
      R.fail("recipes", f, "not valid JSON");
      continue;
    }
    const v2 = f.startsWith("recipes/v2/");
    const domains: string[] = Array.isArray(r.domains) ? r.domains.filter((d: unknown) => typeof d === "string") : [];
    if (!domains.length) R.fail("recipes", f, "no domains");
    const urls: Obj[] = [];
    for (const [path, s, free] of strings(r)) {
      for (const m of s.matchAll(/\b(?:https?|wss?):\/\/[^\s"'<>)\]]+/g)) {
        const ok = hostOn(m[0], domains);
        if (!free) {
          urls.push({ path, url: m[0], onDomain: ok });
          if (!ok) {
            offDomain.push({ file: f, path, url: m[0] });
            R.fail(
              "recipes.offDomain",
              `${f} ${path}`,
              `${m[0]} is not an https URL on the recipe's domains (${domains.join(", ")})`,
            );
          }
        }
      }
      if (!free && path !== "textRe" && !path.endsWith(".textRe") && CODE_LIKE.test(s)) {
        R.fail("recipes.dataOnly", `${f} ${path}`, "a code-like value in a recipe (recipes are data only)");
      }
    }
    const [E] = L.lintAny(r, f.split("/").pop()!.replace(/\.json$/, ""), registry ? { registry } : {});
    lintErrors += E.length;
    for (const e of E) R.fail("recipes.lint", f, e);
    if (v2) continue; // the v2 files are generated from the v1 sources: URLs and lint above, the summary from v1
    for (const d of domains) allDomains.add(d);
    const chk = r.check?.url ? String(r.check.url) : null;
    if (
      chk && hostOn(chk, domains) && !chk.includes("$") && !chk.includes("{var:") && !chk.includes("{profileEmail}")
    ) {
      // the same rule as the helper's baked CHECK_HOSTS (tests/deno/helper_test.ts): a per-key {key} in the path or query
      // leaves the host static; per-user hosts ($ENV, {var:..}) are checked by the extension, not baked
      checkHosts.add(new URL(chk).host);
    }
    const steps: Obj[] = Array.isArray(r.steps) ? r.steps : [];
    rows.push({
      site: r.site,
      domains,
      level: r.verified?.level ?? null,
      check: chk ? { url: chk, onDomain: hostOn(chk, domains) } : null,
      mints: steps.filter((s) => s.mints).length,
      readsKey: steps.some((s) => s.action === "readKey"),
      readsEmail: steps.some((s) => s.action === "gmailCode") || !!r.emailVerify || !!r.signIn?.emailCode,
      revokes: !!(r.revoke && Object.keys(r.revoke).length),
      apiSteps: !!r.apiSteps,
      urls: urls.length,
      does: describeRecipe(r),
    });
  }
  return {
    section: {
      count: rows.length,
      v2Files: files.filter((f) => f.startsWith("recipes/v2/")).length,
      domains: [...allDomains].sort(),
      lintErrors,
      offDomain,
      recipes: rows,
    },
    checkHosts,
  };
}

// ------------------------------------------------------------------ feed

function trustedKeysIn(text: string): Record<string, string> {
  const i = text.indexOf("TRUSTED_KEYS");
  const body = text.slice(i, text.indexOf("}", i) + 1);
  return Object.fromEntries(
    [...body.matchAll(/"?([\w-]+)"?\s*:\s*"([A-Za-z0-9+/=]*)"/g)].map((m) => [m[1], m[2]]),
  );
}

async function feedSection(root: string, bundle: string | undefined, R: Ctx): Promise<Obj> {
  const a = trustedKeysIn(await Deno.readTextFile(`${root}/src/core/feed.ts`));
  const b = trustedKeysIn(await Deno.readTextFile(`${root}/extension/bundled.js`));
  const real = (k: Record<string, string>) =>
    Object.fromEntries(Object.entries(k).filter(([n, v]) => n !== "UNSET" && v));
  if (JSON.stringify(real(a)) !== JSON.stringify(real(b))) {
    R.fail("feed", "TRUSTED_KEYS", "src/core/feed.ts and extension/bundled.js pin different keys");
  }
  if (!Object.keys(real(a)).length) R.warn("feed", "TRUSTED_KEYS", "no pinned key: the feed is disabled");
  const F = await import(`file://${root}/src/core/feed.ts`);
  const verifyOne = async (p: string) => {
    try {
      const data = await Deno.readFile(p);
      const sig = await Deno.readTextFile(`${p}.sig`);
      const b = await F.verifyBundle(data, sig);
      return { file: p, verified: true, version: b.version, recipes: Object.keys(b.recipes).length };
    } catch (e) {
      return { file: p, verified: false, error: (e as Error).message.slice(0, 120) };
    }
  };
  let snapshot: Obj = {
    file: "extension/recipes.json",
    status: "absent (fetched and verified at release time, never committed: .gitignore)",
  };
  try {
    Deno.statSync(`${root}/extension/recipes.json`);
    snapshot = await verifyOne(`${root}/extension/recipes.json`);
    if (!snapshot.verified) R.fail("feed", "extension/recipes.json", `snapshot fails verification: ${snapshot.error}`);
  } catch { /* absent */ }
  let given: Obj | null = null;
  if (bundle) {
    given = await verifyOne(bundle);
    if (!given.verified) R.fail("feed", bundle, `bundle fails verification: ${given.error}`);
  }
  return {
    pinnedKeys: Object.keys(real(a)),
    sameKeysInExtension: JSON.stringify(real(a)) === JSON.stringify(real(b)),
    feedUrl: F.FEED_URL,
    shipLevels: F.SHIP_LEVELS,
    snapshot,
    ...(given ? { bundle: given } : {}),
  };
}

// ------------------------------------------------------------------ main

export async function loadClaims(root: string): Promise<Obj> {
  return JSON.parse(await Deno.readTextFile(`${root}/security/claims.json`));
}

export async function audit(root: string, o: { bundle?: string; claims?: Obj } = {}): Promise<Report> {
  const R = new Ctx();
  const claims = o.claims ?? await loadClaims(root);
  const schema: Schema = JSON.parse(await Deno.readTextFile(`${root}/schema/claims.v1.schema.json`));
  checkSchema(schema);
  for (const e of new Validator(schema).errors(claims)) {
    R.fail("claims", e.path.join("/") || "(top)", e.message.slice(0, 160));
  }
  const ids = (claims.claims ?? []).map((c: Obj) => c.id);
  for (const id of ids.filter((x: string, i: number) => ids.indexOf(x) !== i)) {
    R.fail("claims", id, "duplicate claim id");
  }
  const A: Obj = claims.allow ?? {};
  for (const [k, list] of Object.entries(A)) {
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      if (e?.claim && !ids.includes(e.claim)) R.fail("claims", `${k}: ${e.claim}`, "unknown claim id");
    }
  }
  const srcs = await sources(root);
  const sections: Record<string, Obj> = {};
  const rec = await recipesSection(root, R);
  sections.network = networkSection(srcs, A, R);
  sections.permissions = await permissionsSection(root, A, rec.checkHosts, R);
  sections.extension = await extensionSection(root, srcs, A, R);
  sections.secrets = secretsSection(srcs, A, R);
  sections.subprocess = subprocessSection(srcs, A, R);
  sections.dynamicCode = dynamicCodeSection(srcs, A, R);
  sections.telemetry = await telemetrySection(root, A, R);
  sections.tripwires = await tripwireSection(root, A, R);
  sections.recipes = rec.section;
  sections.feed = await feedSection(root, o.bundle, R);
  sections.claims = {
    count: ids.length,
    ids,
    pendingBranches: claims.pendingBranches ?? {},
    filesScanned: srcs.length,
  };
  return {
    format: "keystand.audit/1",
    root: root.split("/").pop() ?? root,
    ok: R.failures.length === 0,
    failures: R.failures,
    warnings: R.warnings,
    knownIssues: claims.knownIssues ?? [],
    sections,
  };
}

export function summary(r: Report): string {
  const s = r.sections;
  const n = (x: unknown[] | undefined) => (x ?? []).length;
  const lines = [
    `keystand audit: ${r.ok ? "OK, no drift from security/claims.json" : `${r.failures.length} FAILURE(S)`}` +
    ` (${s.claims?.filesScanned} files, ${s.claims?.count} claims)`,
    `  network: ${n(s.network?.contacted)} hosts contacted, ${n(s.network?.references)} reference-only URLs, ` +
    `${n(s.network?.calls)} call sites`,
    `  permissions: ${Object.keys(s.permissions?.profiles ?? {}).length} compiled profiles; fixed net hosts: ` +
    `${(s.permissions?.netFixed ?? []).join(", ")}`,
    `  extension: permissions ${(s.extension?.manifest?.permissions ?? []).join(", ")}; hosts ` +
    `${(s.extension?.manifest?.host_permissions ?? []).join(", ")}; content_scripts ` +
    `${s.extension?.manifest?.content_scripts ? "PRESENT" : "none"}`,
    `  secrets: ${n(s.secrets?.revealSites)} reveal sites, ${n(s.secrets?.argvSecretOk)} argv opt-ins; ` +
    `subprocess sites: ${n(s.subprocess?.sites)}`,
    `  dynamic code: ${n(s.dynamicCode?.banned)} banned-pattern hits, ${s.dynamicCode?.dynamicImportsNonLiteral} ` +
    `non-literal imports`,
    `  telemetry: ${s.telemetry?.endpoint} with ${n(s.telemetry?.fields)} fields`,
    `  tripwires: ${(s.tripwires?.tripwires ?? []).filter((t: Obj) => t.holds).length}/${
      n(s.tripwires?.tripwires)
    } hold`,
    `  recipes: ${s.recipes?.count} (${n(s.recipes?.domains)} domains), ${n(s.recipes?.offDomain)} off-domain URLs, ` +
    `${s.recipes?.lintErrors} lint errors`,
    `  feed: pinned ${(s.feed?.pinnedKeys ?? []).join(", ") || "none"}; snapshot ` +
    `${s.feed?.snapshot?.verified === true ? "verified" : s.feed?.snapshot?.status ?? "NOT verified"}`,
  ];
  if (r.knownIssues.length) lines.push(`  known issues: ${r.knownIssues.map((k) => k.id).join(", ")}`);
  for (const f of r.failures.slice(0, 40)) {
    lines.push(`  FAIL ${f.section}: ${f.item} (${f.why})${f.at ? ` at ${f.at}` : ""}`);
  }
  if (r.failures.length > 40) lines.push(`  ... and ${r.failures.length - 40} more`);
  for (const w of r.warnings.slice(0, 20)) lines.push(`  warn ${w.section}: ${w.item} (${w.why})`);
  return lines.join("\n");
}

if (import.meta.main) {
  const args = Deno.args;
  const val = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const root = (val("--root") ?? new URL("..", import.meta.url).pathname).replace(/\/$/, "");
  const r = await audit(root, { bundle: val("--bundle") });
  if (!args.includes("--summary")) console.log(JSON.stringify(r, null, 2));
  console.error(summary(r));
  Deno.exit(r.ok ? 0 : 1);
}
