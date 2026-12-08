// Validate sites/access.json (docs/access.md): shape, vocabulary and the evidence rules.
// Zero dependencies. Exit 0 when valid, 1 with one line per problem otherwise.
//   deno task access [path]      default: sites/access.json
import { pyRepr } from "../src/core/pyrepr.ts";
import { codePointCompare, dumps } from "../src/core/pyjson.ts";

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

const END_TO_END = new Set(["yes", "after-setup", "no"]);
const METHODS = new Set(["google", "github", "microsoft", "email-code", "magic-link", "password", "sso-enterprise"]);
export const BLOCKERS = new Set([
  "password-only",
  "captcha",
  "phone",
  "payment",
  "paid-plan",
  "signups-closed",
  "account-link-password",
  "cluster-or-project",
  "popup",
  "invite-only",
  "region",
  "manual-review",
  "passkey",
]);
const CHECK_BY = new Set(["public-page", "docs", "live-run", "second-check"]);
const SITE_KEYS = new Set(["endToEnd", "signIn", "signUp", "blockers", "humanSteps", "checked"]);
const CHECK_KEYS = new Set(["by", "date", "result"]);
const SITE_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Blockers that need three independent checks that agree (public-page, docs, second-check).
const TRIPLE = new Set(["password-only"]);
const NO_PERSONAL: [RegExp, string][] = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "an email address"],
  [/\b(sk|pk|rk|gsk|hf|r8|fc|tvly|sbp|napi|re|vcp|e2b|oak|rlwy)[-_][A-Za-z0-9]{12,}/, "a key-like string"],
];

type Obj = Record<string, any>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const sorted = (xs: Iterable<string>) => [...xs].sort(codePointCompare);
const sameKeys = (o: Obj, want: Set<string>) =>
  Object.keys(o).length === want.size && Object.keys(o).every((k) => want.has(k));
const PY_WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
// Python's str.strip() whitespace and len() in code points
const strip = (s: string) => s.replace(new RegExp(`^[${PY_WS}]+`), "").replace(new RegExp(`[${PY_WS}]+$`), "");
const len = (s: string) => Array.from(s).length;

export function check(doc: unknown): string[] {
  const errs: string[] = [];
  if (!isObj(doc) || !sameKeys(doc, new Set(["version", "sites"]))) {
    return ["top level must be exactly {version, sites}"];
  }
  if (doc.version !== 1 && doc.version !== true) errs.push("version must be 1"); // Python: True == 1
  const sites = doc.sites;
  if (!isObj(sites) || !Object.keys(sites).length) return [...errs, "sites must be a non-empty object"];
  for (const [name, s] of Object.entries(sites)) {
    const p = `${name}:`;
    if (!SITE_RE.test(name)) errs.push(`${p} site name must be lowercase letters, digits and dashes`);
    if (!isObj(s)) {
      errs.push(`${p} must be an object`);
      continue;
    }
    if (!sameKeys(s, SITE_KEYS)) {
      const keys = new Set(Object.keys(s));
      const missing = [...SITE_KEYS].filter((k) => !keys.has(k)), extra = [...keys].filter((k) => !SITE_KEYS.has(k));
      errs.push(
        `${p} keys must be ${pyRepr(sorted(SITE_KEYS))} (missing ${pyRepr(sorted(missing))}, extra ${
          pyRepr(sorted(extra))
        })`,
      );
      continue;
    }
    if (!END_TO_END.has(s.endToEnd)) errs.push(`${p} endToEnd must be one of ${pyRepr(sorted(END_TO_END))}`);
    for (const [field, vocab] of [["signIn", METHODS], ["signUp", METHODS], ["blockers", BLOCKERS]] as const) {
      const v = s[field];
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
        errs.push(`${p} ${field} must be a list of strings`);
        continue;
      }
      const bad = v.filter((x) => !vocab.has(x));
      if (bad.length) errs.push(`${p} ${field} has unknown values ${pyRepr(bad)}`);
      if (new Set(v).size !== v.length) errs.push(`${p} ${field} has duplicates`);
    }
    let hs = s.humanSteps;
    if (!Array.isArray(hs) || !hs.every((x) => typeof x === "string" && strip(x) && len(x) <= 200)) {
      errs.push(`${p} humanSteps must be a list of non-empty strings of at most 200 characters`);
      hs = [];
    }
    let ch = s.checked;
    if (!Array.isArray(ch) || !ch.length) {
      errs.push(`${p} checked must be a non-empty list`);
      ch = [];
    }
    (ch as unknown[]).forEach((c, i) => {
      if (!isObj(c) || !sameKeys(c, CHECK_KEYS)) {
        errs.push(`${p} checked[${i}] keys must be ${pyRepr(sorted(CHECK_KEYS))}`);
        return;
      }
      if (!CHECK_BY.has(c.by)) errs.push(`${p} checked[${i}].by must be one of ${pyRepr(sorted(CHECK_BY))}`);
      if (typeof c.date !== "string" || !DATE_RE.test(c.date)) errs.push(`${p} checked[${i}].date must be YYYY-MM-DD`);
      if (
        typeof c.result !== "string" || !strip(c.result) || len(c.result) > 400 || c.result.includes("\n")
      ) errs.push(`${p} checked[${i}].result must be one line of at most 400 characters`);
    });
    const e2e = s.endToEnd;
    const blockers = new Set<string>(Array.isArray(s.blockers) ? s.blockers : []);
    // Consistency between the fields.
    if (e2e === "yes" && (hs.length || blockers.size)) {
      errs.push(`${p} endToEnd 'yes' means no humanSteps and no blockers`);
    }
    if ((e2e === "after-setup" || e2e === "no") && !hs.length) {
      errs.push(`${p} endToEnd '${e2e}' needs humanSteps (what the human must do, or why it can't be done)`);
    }
    if (blockers.has("password-only")) {
      const methods = [...(Array.isArray(s.signIn) ? s.signIn : []), ...(Array.isArray(s.signUp) ? s.signUp : [])];
      const bad = methods.filter((m) => m !== "password" && m !== "sso-enterprise");
      if (bad.length) errs.push(`${p} password-only but signIn/signUp list ${pyRepr(bad)}`);
      if (e2e === "yes") errs.push(`${p} password-only can't be endToEnd 'yes'`);
    }
    if (blockers.has("signups-closed") && Array.isArray(s.signUp) && s.signUp.length) {
      errs.push(`${p} signups-closed but signUp lists methods`);
    }
    const by = new Set((ch as unknown[]).filter(isObj).map((c) => c.by));
    for (const b of [...TRIPLE].filter((b) => blockers.has(b))) {
      const need = ["public-page", "docs", "second-check"].filter((x) => !by.has(x));
      if (need.length) errs.push(`${p} ${b} needs the three independent checks; missing ${pyRepr(sorted(need))}`);
    }
    for (const b of ["signups-closed", "captcha"]) {
      if (blockers.has(b) && !by.has("public-page") && !by.has("live-run")) {
        errs.push(`${p} ${b} needs a public-page or live-run check that saw it`);
      }
    }
    const text = dumps(s);
    for (const [rx, what] of NO_PERSONAL) {
      if (rx.test(text)) errs.push(`${p} contains ${what}; no personal data or key fragments in this file`);
    }
  }
  return errs;
}

/** argv as Python's sys.argv: [program, path?]. */
export async function main(argv: string[], print = console.log): Promise<number> {
  const path = argv.length > 1 ? argv[1] : `${ROOT}/sites/access.json`;
  let doc: any;
  try {
    doc = JSON.parse(await Deno.readTextFile(path));
  } catch (e) {
    print(`access: can't read ${path.slice(path.lastIndexOf("/") + 1)}: ${(e as Error).message}`);
    return 1;
  }
  const errs = check(doc);
  // Every site in the domain registry has a row.
  const reg = `${ROOT}/sites/registry.json`;
  let regText: string | null = null;
  try {
    regText = await Deno.readTextFile(reg);
  } catch { /* no registry */ }
  if (argv.length <= 1 && regText !== null && isObj(doc) && isObj(doc.sites)) {
    const missing = sorted(Object.keys(JSON.parse(regText).sites ?? {}).filter((k) => !(k in doc.sites)));
    if (missing.length) errs.push(`registry sites without an access row: ${pyRepr(missing)}`);
  }
  for (const e of errs) print(`access: ${e}`);
  if (!errs.length) {
    const vals = Object.values(doc.sites) as Obj[];
    const n = (k: string) => vals.filter((s) => s.endToEnd === k).length;
    print(`access: ${vals.length} sites valid (${n("yes")} yes, ${n("after-setup")} after-setup, ${n("no")} no)`);
  }
  return errs.length ? 1 : 0;
}

if (import.meta.main) Deno.exit(await main(["access_check.ts", ...Deno.args]));
