// `keystand get <site> --dry-run`: the keystand.dryrun/1 report of the Python `cmd_dry_get` / `dry_get_report`
// (recipe, delivery plan + store readiness, ledger reuse candidates, profile routing). No job, nothing minted, no
// value read. tests/deno/dryrun_test.ts compares it with the Python report for all 21 recipes; the intentional
// differences are in tests/deno/DIFFERENCES.md (D10-D12).
import * as fs from "../core/fs.ts";
import { dirname, join, resolve } from "../core/path.ts";
import { baseEnvNames, ownerOnly, powershellPath } from "../core/platform.ts";
import { psArgs } from "../helper/stores/wincred.ts";
import { type Places, resolveRecipe } from "../core/resolve.ts";
import { minEngineFor } from "../core/feed.ts";
import { isV2 } from "../core/recipe/types.ts";
import { lintAny } from "../core/recipe/lint_v2.ts";
import { isStep } from "../core/recipe/names.ts";
import { isObj, type Obj } from "../core/recipe/lint_v1.ts";
import { Config, ConfigError, loadProject, plan } from "../core/config.ts";
import { InvalidIdent } from "../core/idents.ts";
import { Ledger } from "../core/ledger.ts";
import * as perms from "../core/perms.ts";
import { ID_REF_RE, nameAlone, nameClash, shapeOk } from "../core/labels.ts";
import * as sites from "../core/siteprofiles.ts";
import { readDefaultProfile } from "../core/defaultprofile.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { pyRepr } from "../core/pyrepr.ts";

export interface DryOpts {
  home: string;
  places: Places;
  site: string;
  variable?: string | null;
  env?: string; // default ".env"
  to?: string | null;
  isNew?: boolean;
  perms?: string[];
  scope?: perms.Scope;
  /** Cloudflare: the raw --perm/--scope/--preset words (its own code plans them when it mints) */
  cfAsk?: string[];
  label?: string | null;
  id?: string | null;
  profile?: string | null;
  contact?: boolean;
  helper?: () => Promise<Obj[] | null>; // the helper's /profiles (null = not running)
  storeStatus?: (name: string, opts: Obj) => Promise<StoreStatus>;
  today?: Date;
  /** what sites/access.json says about the site: said even when there is no recipe */
  access?: { endToEnd: string; blockers: string[]; humanSteps: string[] } | null;
}

export interface StoreStatus {
  installed: boolean;
  ready: boolean;
  detail: string;
  fix: string | null;
}

// ---------- recipe ----------
const steps = (r: Obj): Obj[] => (Array.isArray(r.steps) ? r.steps : []).filter(isObj);

/** Which extension engine a recipe needs. One derivation for everyone (src/core/recipe/features.ts):
 * derived on the v2 parameters directly, never through v2ToV1 (which returns null for
 * non-invertible recipes and would silently floor the answer at 6). */
export function minEngineOf(r: Obj): number {
  return minEngineFor(r);
}

/** recipe_valid_until: expiry.days, else the furthest {date+N} the recipe fills in; local date like Python. */
export function validUntil(r: Obj, today?: Date): string | null {
  let days = isObj(r.expiry) ? r.expiry.days : undefined;
  if (!(typeof days === "number" && Number.isInteger(days) && days >= 1)) {
    const ns: number[] = [];
    for (const st of steps(r)) {
      const v = st.value ?? (isObj(st.parameters) ? st.parameters.value : undefined);
      for (const m of String(v || "").matchAll(/\{date\+(\d{1,4})\}/g)) ns.push(Number(m[1]));
    }
    days = ns.length ? Math.max(...ns) : null;
  }
  if (!days) return null;
  const t = today ?? new Date();
  const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() + days);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function dryRecipe(site: string, places: Places, today?: Date): Promise<Obj> {
  const [r, meta] = pyMatch(SITE_RE, site || "") ? await resolveRecipe(site, places) : [null, null];
  if (!r) return { found: false };
  const [errors, warnings] = lintAny(r, site);
  const ss = steps(r);
  const v2 = isV2(r);
  let mint: number | null = ss.findIndex((s) => v2 ? isStep(s, "mint") : !!s.mints);
  if (mint < 0) mint = null;
  const read = v2
    ? (ss.find((s) => isStep(s, "readKey"))?.parameters ?? {})
    : (ss.find((s) => s.action === "readKey") ?? {});
  return {
    found: true,
    source: meta?.source ?? null,
    version: meta?.version ?? null,
    hash: meta?.hash ?? null,
    level: meta?.level ?? null,
    shadows: meta?.shadows ?? null,
    minEngine: minEngineOf(r),
    lint: { errors, warnings },
    steps: Array.isArray(r.steps) ? r.steps.length : 0,
    mintStep: mint,
    readKeyFrom: read.from ?? "dom",
    envVar: r.envVar ?? null,
    check: !!r.check && (!isObj(r.check) || Object.keys(r.check).length > 0),
    revoke: !!r.revoke && (!isObj(r.revoke) || Object.keys(r.revoke).length > 0),
    validUntilIfMintedToday: validUntil(r, today),
    ...(v2 ? { format: "v2" } : {}),
  };
}

// ---------- store readiness (the recovery stores and env; the rest arrive in Phase 4) ----------
async function run(bin: string, args: string[], ms = 5000): Promise<{ code: number; err: string; out: string } | null> {
  const env: Record<string, string> = {};
  for (const k of baseEnvNames()) {
    const v = Deno.env.get(k);
    if (v !== undefined) env[k] = v;
  }
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(bin, { args, clearEnv: true, env, stdin: "null", stdout: "piped", stderr: "piped" })
      .spawn();
  } catch {
    return null;
  }
  let timedOut = false;
  const t = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch { /* gone */ }
  }, ms);
  const r = await child.output();
  clearTimeout(t);
  if (timedOut) return { code: -9, err: "timeout", out: "" };
  return { code: r.code, err: new TextDecoder().decode(r.stderr), out: new TextDecoder().decode(r.stdout) };
}

function errorKind(code: number, text: string): string {
  const e = text.toLowerCase();
  if (code === 127 || e.includes("command not found")) return "unavailable";
  if (["not found", "no such", "doesn't exist", "does not exist", "isn't in"].some((w) => e.includes(w))) {
    return "not_found";
  }
  if (e.includes("locked")) return "locked";
  if (
    ["not signed in", "not logged in", "unauthenticated", "log in", "login", "sign in", "signin"].some((w) =>
      e.includes(w)
    )
  ) {
    return "not_ready";
  }
  if (["denied", "forbidden", "permission", "unauthorized", "403"].some((w) => e.includes(w))) return "denied";
  return "error";
}

const KEYCHAIN_LOGIN = "unlock your login keychain (security unlock-keychain)";
const WINCRED_LOGIN = "sign in to Windows as the user that runs Keystand";
const SECRET_TOOL_LOGIN = "unlock your keyring (log in to the desktop session)";

export async function storeStatus(name: string, opts: Obj): Promise<StoreStatus> {
  if (name === "env") {
    return {
      installed: true,
      ready: true,
      detail: `plaintext file in the project (gitignored, ${ownerOnly()}); agents can read it`,
      fix: null,
    };
  }
  if (name === "keychain") {
    const r = await run("security", ["default-keychain"]);
    if (!r) {
      return { installed: false, ready: false, detail: "security not found", fix: "macOS only (the `security` tool)" };
    }
    if (r.code === -9) {
      return { installed: true, ready: false, detail: "keychain: timed out after 5s", fix: KEYCHAIN_LOGIN };
    }
    if (r.code !== 0) {
      const kind = errorKind(r.code, r.err + r.out);
      const msg = r.err.trim().split("\n")[0].slice(0, 200) || `exit ${r.code}`;
      return {
        installed: true,
        ready: false,
        detail: `keychain: ${kind.replace("_", " ")} (${msg})`,
        fix: KEYCHAIN_LOGIN,
      };
    }
    return {
      installed: true,
      ready: true,
      detail: `service "${typeof opts.service === "string" ? opts.service : "keystand"}"`,
      fix: null,
    };
  }
  if (name === "wincred") {
    const ps = powershellPath();
    const r = ps ? await run(ps, psArgs("probe", "probe:000000000000"), 30000) : null;
    if (!r) {
      return {
        installed: false,
        ready: false,
        detail: "Windows PowerShell not found",
        fix: "Windows only (Windows PowerShell 5.1, built in to Windows 10 and 11)",
      };
    }
    if (r.code === -9) {
      return { installed: true, ready: false, detail: "wincred: timed out after 30s", fix: WINCRED_LOGIN };
    }
    if (r.code !== 0 && r.code !== 44) {
      return {
        installed: true,
        ready: false,
        detail: "wincred: the Credential Manager isn't reachable",
        fix: WINCRED_LOGIN,
      };
    }
    return { installed: true, ready: true, detail: "Credential Manager reachable", fix: null };
  }
  if (name === "secret-tool") {
    const r = await run("secret-tool", ["lookup", "service", "keystand-probe", "account", "none"]);
    if (!r) {
      return {
        installed: false,
        ready: false,
        detail: "secret-tool not found",
        fix: "install libsecret-tools (apt install libsecret-tools)",
      };
    }
    if (r.code === -9) {
      return {
        installed: true,
        ready: false,
        detail: "secret-tool didn't answer (keyring locked?)",
        fix: SECRET_TOOL_LOGIN,
      };
    }
    if (![0, 1].includes(r.code) || r.err.trim()) {
      return { installed: true, ready: false, detail: "no Secret Service reachable", fix: SECRET_TOOL_LOGIN };
    }
    return { installed: true, ready: true, detail: "Secret Service reachable", fix: null };
  }
  return {
    installed: false,
    ready: false,
    detail: `not probed by keystand yet (stores arrive in Phase 4; \`keystand stores\` checks ${name})`,
    fix: null,
  };
}

/** project_root: the git toplevel above `start` (a folder holding .git), or `start` itself. */
async function projectRoot(start: string): Promise<string> {
  let p = resolve(start);
  let top: string | null = null;
  for (;;) {
    fs.allow(p);
    if (await fs.exists(join(p, ".git"))) {
      top = p;
      break;
    }
    const up = dirname(p);
    if (up === p) return resolve(start);
    p = up;
  }
  // the nearest folder up to the git toplevel holding a project file (monorepos), like kgstores.config.project_root
  for (let d = resolve(start);;) {
    for (const n of [".keystand.json", ".keyrack.json", ".keygal.json"]) {
      if (await fs.exists(join(d, n))) return d;
    }
    const up = dirname(d);
    if (d === top || up === d) return top;
    d = up;
  }
}

// ---------- the report ----------
export async function dryGetReport(o: DryOpts): Promise<Obj> {
  const site = o.site;
  const rep: Obj = { schema: "keystand.dryrun/1", cmd: "get", site, status: "ok", problems: [] as string[] };
  const P = o.perms ?? [], S = o.scope ?? {};
  // pick_args / perms_args
  const label = o.label ?? null, kid = o.id ?? null;
  const fail = (m: string) => ({ schema: "keystand.dryrun/1", cmd: "get", site, status: "error", problems: [m] });
  if (label !== null && kid !== null) return fail("give --label or --id, not both");
  if (kid !== null && o.isNew) return fail("--id picks an existing key; it can't be combined with --new");
  if (label !== null && !shapeOk(label)) {
    return fail(`invalid label ${pyRepr(label)}: letters, digits, . _ - (max 128 chars)`);
  }
  if (kid !== null && !ID_REF_RE.test(kid)) {
    return fail(`invalid key id ${pyRepr(kid)}: 4-12 hex characters (keystand list)`);
  }
  if (P.length || Object.keys(S).length) rep.want = { perms: [...P], scope: { ...S } };
  if (label !== null || kid !== null) rep.want = { ...(rep.want ?? {}), ...(label !== null ? { label } : { id: kid }) };
  const rec = await dryRecipe(site, o.places, o.today);
  rep.recipe = rec;
  const acc = o.access;
  if (!rec.found && acc && acc.endToEnd !== "yes" && (acc.blockers.length || acc.humanSteps.length)) {
    rep.human = { blockers: acc.blockers, steps: acc.humanSteps };
  }
  if (!rec.found) {
    rep.status = "error";
    rep.problems.push(`no recipe for ${site}`, ...(rep.human?.steps ?? []).map((s: string) => `${site}: ${s}`));
    return rep;
  }
  if (rec.lint.errors.length) {
    rep.status = "error";
    rep.problems.push("the recipe fails lint");
  }
  const [recipe] = await resolveRecipe(site, o.places);
  rep.var = o.variable || recipe!.envVar || `${site.toUpperCase().replaceAll("-", "_")}_API_KEY`;
  let notReady: Obj[] = [];
  try {
    const cfg = await Config.load(o.home, { writeSalt: false });
    const envFile = resolve(o.env ?? ".env");
    const root = await projectRoot(dirname(envFile));
    const pl = plan(cfg, site, { to: o.to ?? null, project: await loadProject(root) });
    const st = o.storeStatus ?? storeStatus;
    const targets = [];
    for (const [n, opts] of pl.targets) {
      const s = await st(n, opts);
      targets.push({ store: n, ready: s.ready, detail: s.detail, ...(s.fix ? { next: s.fix } : {}) });
    }
    rep.delivery = { source: pl.source, recovery: pl.recovery, targets };
    notReady = targets.filter((t) => !t.ready);
  } catch (x) {
    if (x instanceof ConfigError || x instanceof InvalidIdent) {
      rep.status = "error";
      rep.problems.push(x.message);
      return rep;
    }
    throw x;
  }
  const ents = await new Ledger(join(o.home, "ledger.json")).load();
  const every = ents.filter((e) => e.site === site && e.status === "active");
  let active = every.filter((e) => perms.matches(e, P, S));
  const cfAsked = (o.cfAsk ?? []).length > 0;
  if (cfAsked) { // the permission list is planned at mint time; a key is reused only if its recorded permissions cover it
    rep.want = { ...(rep.want ?? {}), asked: o.cfAsk };
    active = [];
  }
  if (label !== null) active = active.filter((e) => e.label === label);
  if (kid !== null) {
    const hits = ents.filter((x) => isObj(x) && String(x.id ?? "").startsWith(kid));
    const exact = hits.filter((x) => x.id === kid);
    const hit = exact.length ? exact[0] : hits.length === 1 ? hits[0] : null;
    active = active.filter((e) => hit && e.id === hit.id);
  }
  rep.ledger = active.map((e) => ({
    key_id: e.id,
    label: e.label ?? null,
    hint: e.hint ?? null,
    stores: (e.pointers ?? []).map((p: Obj) => p.store),
    validUntil: e.validUntil ?? null,
    validity: e.validity ?? null,
    perms: perms.known(e) ? e.perms ?? null : null,
    scope: perms.known(e) ? e.scope ?? null : null,
  }));
  if (active.length < every.length) {
    rep.skipped = active.length
      ? `${every.length - active.length} other ${site} key(s) don't match the requested perms/scope`
      : whyNone(site, every, P, S);
  }
  const reuse = active.length > 0 && !o.isNew;
  rep.wouldDo = reuse ? "reuse (checks the stored key first; mints only if it doesn't work)" : "mint a new key";
  if (cfAsked && !reuse) {
    rep.wouldDo +=
      " (Cloudflare plans the exact permissions at mint time; an existing key is reused only if its recorded permissions cover them)";
  }
  if (reuse && active.length > 1) {
    rep.wouldDo = "refuse: several keys match (ambiguous)";
    rep.candidates = active.map(candidate);
    rep.status = "needs_human";
    rep.problems.push(
      `${active.length} live ${site} keys match; say which: keystand get ${site} --id <key_id>, or --label <label>, or narrow ` +
        "it with --perm/--scope (keystand list --json shows them)",
    );
    return rep;
  }
  if (kid !== null && !active.length) {
    rep.wouldDo = "refuse: --id never mints";
    rep.status = "needs_human";
    rep.problems.push(
      `no usable ${site} key ${kid} (missing, revoked, another site's, or lacking the requested perms)`,
    );
    return rep;
  }
  if (label !== null && !reuse) {
    let taken = every.filter((e) => e.label === label);
    const clash = taken.length ? null : nameClash(ents, site, label, nameAlone(recipe));
    if (clash) taken = [clash];
    if (taken.length) {
      rep.wouldDo = "refuse: the label is taken by a live key";
      rep.status = "needs_human";
      rep.problems.push(`label ${label} is used by live key ${taken[0].id}`);
      return rep;
    }
    rep.wouldDo = `mint a new key named ${label}`;
  }
  rep.profiles = o.contact === false
    ? { helper: "not contacted (dry run)", ok: true }
    : await dryProfiles(o, site, rec.minEngine);
  if (!reuse) {
    if (!rep.profiles.ok && rep.status === "ok") {
      rep.status = "needs_human";
      rep.problems.push(rep.profiles.error ?? rep.profiles.human);
    }
    if (notReady.length && rep.status === "ok") {
      rep.status = "needs_human";
      rep.problems.push(...notReady.map((t) => `${t.store}: ${t.next ?? t.detail}`));
    }
  }
  return rep;
}

function candidate(e: Obj): Obj {
  const k = perms.known(e);
  return {
    key_id: e.id ?? null,
    label: e.label ?? null,
    site: e.site ?? null,
    account: e.account ?? null,
    status: e.status ?? null,
    hint: e.hint ?? null,
    createdAt: e.createdAt ?? null,
    perms: k ? e.perms ?? null : null,
    scope: k ? e.scope ?? null : null,
  };
}

function whyNone(site: string, entries: Obj[], want: string[], scope: perms.Scope): string {
  if (!entries.length) return "";
  const need = want.join(",");
  const on = Object.entries(scope).map(([k, v]) => `${k}=${v}`).join(",");
  const what = need ? need + (on ? ` on ${on}` : "") : (on || "the requested scope");
  const unknown = entries.filter((x) => !perms.known(x)).length;
  const n = entries.length;
  const tail = unknown ? ` (${unknown} with no perms recorded: \`keystand perms <id> --set ...\`)` : "";
  return `${n} ${site} key${n !== 1 ? "s" : ""} exist${n === 1 ? "s" : ""} but none has ${what}${tail}`;
}

async function dryProfiles(o: DryOpts, site: string, need: number): Promise<Obj> {
  const live = o.helper ? await o.helper() : null;
  if (live === null) {
    return { helper: "not running", ok: false, human: "Start Keystand: keystand start" };
  }
  const names = live.map((x) => String(x.profile));
  const read = async (f: string) => {
    try {
      return JSON.parse(await fs.readText(join(o.home, f)));
    } catch {
      return {};
    }
  };
  const rt = sites.route(
    sites.normalize(await read("sites.json")),
    await read("profiles.json"),
    o.profile ?? null,
    site,
    null,
    names,
    await readDefaultProfile(o.home),
  );
  const out: Obj = { helper: "running", connected: names, target: rt.target, ok: !rt.error && names.length > 0 };
  if (rt.error) out.error = rt.error;
  else if (!names.length) {
    out.human = "Open Chrome with the Keystand extension (engine 6) and pair it: keystand pair <code>";
  }
  const eng = rt.target
    ? live.find((x) => x.profile === rt.target)?.engine ?? null
    : live.length === 1
    ? live[0].engine ?? null
    : null;
  if (need && typeof eng === "number" && eng < need) {
    out.ok = false;
    out.error = `the extension runs engine ${eng}; this recipe needs ${need}: update Keystand`;
  }
  out.engine = eng;
  return out;
}
