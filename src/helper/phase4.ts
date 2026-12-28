// keystand Phase 4 in the helper: the jobs that need the browser. `get` (reuse -> find in read stores -> mint
// through the extension, then deliver), the site revoke behind the lifecycle decision table and popup approvals,
// `match` (which row on the keys page is this key) and `discover` (read the keys page's rows; Cloudflare's token API).
// Everything that needs no browser (stores, sync, import, where, rotate's bookkeeping, link, replace, track) runs in
// the CLI process, as in the Python build. Routes are dispatched from src/helper/server.ts; each returns
// [HTTP status, body]. No body ever carries a key value.
// deno-lint-ignore-file no-explicit-any
import {
  consentRenewGap,
  EXT_VERSIONS,
  readConsents,
  TERMINAL_CONSENT_REQUIRED,
  TERMINAL_PROFILE,
  TERMINAL_VERSIONS,
  terminalConsent,
} from "./consent.ts";
import { chromeWays, PAIR_EXT_CMD, PAIR_PW_CMD } from "../cli/chromes.ts";
import * as fs from "../core/fs.ts";
import { apiMint } from "./apimint.ts";
import { isAbsolute, join } from "../core/path.ts";
import { keyRegexOf } from "../learn/hooks.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { type Places, resolveRecipe, userRecipeProblem } from "../core/resolve.ts";
import { isStep } from "../core/recipe/names.ts";
import {
  b64WholeOk,
  base64SecretOk,
  checkUsesPart,
  hasKeyParts,
  keyPartsOf,
  keyPartsShapeProblem,
  partValueOk,
} from "../core/recipe/parts.ts";
import { allowedOf } from "../core/perms.ts";
import { Config, ConfigError, loadProject } from "../core/config.ts";
import { pickBackend, pwPairings, readBrowser } from "../cli/browser.ts";
import { cleanLayers, layersWords } from "../core/layers.ts";
import { readDefaultProfile } from "../core/defaultprofile.ts";
import { pwMint, pwPing, pwProfileFor, pwRevoke, pwRows } from "./pwjob.ts";
import { navFlag } from "../playwright/nav_flags.ts";
import { parsePwToken } from "../core/pwtoken.ts";
import { checkKey as recipeCheck } from "./check.ts";
import { expiredProof } from "../core/expire.ts";
import { JSON_FILE, ledgerFor } from "../core/db.ts";
import { migrateV1 } from "../core/ledger.ts";
import { make as makeStore } from "./stores/registry.ts";
import type { KeychainStore } from "./stores/keychain.ts";
import * as labels from "../core/labels.ts";
import { InvalidIdent, valid } from "../core/idents.ts";
import { SITE_KEY_ID_RE } from "../core/facts.ts";
import { renderScope, scopeMissingError } from "../core/scope.ts";
import { maskFits, matchRows, nameWhole, provenGone, siteId } from "../core/rows.ts";
import { CONFIRM_TYPE_RE, renderRowText } from "../core/recipe/lint_v1.ts";
import { human, result } from "../core/result.ts";
import { Flow, MintFailed, Project, projectRoot } from "./flow.ts";
import { shortKeyRegexMin, strictKeyRegexBounds } from "../core/injection.ts";
import { runErrorText } from "./runerror.ts";
import { extGetNeed, extRevokeNeed, SHORT_KEY_ENGINE } from "../core/recipe/features.ts";
import { isRevokeWhy } from "../core/revoke_why.ts";
import { Secret, StoreError } from "./stores/base.ts";
import {
  type CheckCtx,
  checkCtxOf,
  checkHostBaked,
  checkJobRecipe,
  checkKey,
  checkNeedsEmail,
  cleanCheckVars,
} from "./check.ts";
import { decideProof, recheckDelays } from "../playwright/revoke_proof.ts";
import {
  createRecipe,
  type Driver,
  finderKnown,
  foundKeyCard,
  isFoundKey,
  jobMinEngine,
  keyFlags,
  lastUsedMs,
  listUrlOf,
  pairIdRow,
  pairSepOf,
  readsExisting,
  recipePrefix,
  recipeValidUntil,
  revokeGate,
  revokeJobArgs,
  revokeTrusted,
  revokeUnsupportedOf,
  rowTextIs,
  scrubKey,
  siteRecord,
  textIdFor,
  validateKey,
  valueKnownOf,
  withCreateId,
} from "./sitekeys.ts";
import { answeredBy, gatedApprove } from "./phase3.ts";
import { decide } from "../core/rowfind.ts";
import { KEY_TYPES } from "../generated/sites.ts";
import { manualOpenRoute, manualSlot, mintStepIndex, newToken, saveSlot } from "./manual.ts";
import type { Helper } from "./server.ts";
import { jobPolicy } from "./policy.ts";
import { history as signinHistory } from "../core/signin.ts";
import { isNotice } from "../core/notices.ts";
import { cleanTrace } from "../core/telemetry_schema.ts";
/** A key is invalid only after two clear "unauthorised" answers at least this far apart (`keystand check`). */
export const STRIKE_GAP_MS = 10 * 60 * 1000;

/** The key's own site said it is dead: the last check left validity invalid, and that check was made at least 10 minutes
 * after the key was minted (the check's two-answer rule). Unknown or valid, or no dates, is never dead. */
export function deadByCheck(e: Obj): boolean {
  if (e.validity !== "invalid") return false;
  const made = Date.parse(String(e.createdAt ?? "")), seen = Date.parse(String(e.checkedAt ?? ""));
  return Number.isFinite(made) && Number.isFinite(seen) && seen - made >= STRIKE_GAP_MS;
}

import { cleanAccounts, CREATOR_NOTE, CREATOR_VAR, isCreatorRequest } from "./apimint/cloudflare.ts";

type Obj = Record<string, any>;
type Res = [number, Obj];

export async function flowFor(
  home: string,
  o: { forwarded?: Obj; fetchFn?: typeof fetch; cwd?: string | null; places?: Places | null } = {},
): Promise<Flow> {
  const cfg = await Config.load(home);
  await migrateLedger(home);
  // where a store that needs the site's API host (OneCLI) finds the recipe: the caller's places, else the user's
  // recipes and the verified feed under this home (what a released binary resolves from)
  const places: Places = o.places ??
    { userRecipes: join(home, "recipes"), devRecipes: null, feedDir: join(home, "feed"), bundled: null };
  const fl = new Flow(home, {
    cfg,
    ledger: ledgerFor(home),
    forwarded: o.forwarded ?? {},
    fetchFn: o.fetchFn,
    recipeFor: async (site) => (await resolveRecipe(site, { ...places, warn: () => {} }))[0],
  });
  if (o.cwd) {
    try {
      fl.here = await Project.at(cfg, { start: o.cwd });
    } catch { /* not a folder we can use: no project */ }
  }
  return fl;
}

const migrated = new Set<string>();

/** A v1 ledger (before pointers) is upgraded once per process, adopting each key's existing Keychain item
 * (keystand-py migrate_ledger). Never throws: a ledger that can't be migrated is reported by the write that needs it. */
export async function migrateLedger(home: string, keychainHas?: (site: string, id: string) => Promise<boolean>) {
  const path = join(home, JSON_FILE);
  if (migrated.has(path)) return;
  migrated.add(path);
  try {
    const has = keychainHas ?? (async (site: string, id: string) => {
      const kc = makeStore("keychain", null, { home }) as KeychainStore;
      return !!(await kc.which()) && await kc.exists(site, id);
    });
    await migrateV1(path, has);
  } catch { /* leave it; V1_MESSAGE names the fix */ }
}

export function closeFlow(fl: Flow) {
  (fl.ledger.inner as any).close?.();
}

const envvarOk = (v: unknown) => valid("var", v);

/** The recipe's check, from the helper (baked host) or in the extension (other hosts). */
export async function checkWith(
  h: Helper,
  recipe: any,
  key: string,
  site: string,
  ctx?: CheckCtx,
): Promise<boolean | null> {
  if (!recipe?.check) return null;
  if (checkHostBaked(recipe.check.url)) return await checkKey(recipe, key, h.o.fetchFn, false, ctx);
  if (checkUsesPart(recipe.check)) return null; // a two-part key's parts never go into a job for the extension
  const rt = await h.route(null, site);
  if (!rt.target && !h.connected().length) return null;
  // {b64(...)} templates need env (the extension has none); never hand a key to a check off the recipe's own domains
  // (as the domain ceiling caps them); the job's domains are the one host the check calls
  const [pre, preWhy] = checkJobRecipe(recipe, key, undefined, ctx);
  if (!pre) {
    h.log(preWhy!);
    return null;
  }
  const r = await h.dispatch("check", { recipe: pre, key }, { profile: rt.target, site, seconds: 30 });
  return r.error ? null : r.data?.valid ?? null;
}

/** The prompt kinds the extension's native-prompt guard reports (docs/native-prompts.md); anything else reads as
 * "unresponsive". Never page text. */
export const NATIVE_PROMPTS: Record<string, string> = {
  alert: "an alert box",
  confirm: "a confirm box",
  prompt: "a text prompt",
  beforeunload: 'a "Leave site?" box',
  "file-chooser": "a file picker",
  "http-auth": "the browser's own sign-in box",
  "error-page": "the browser's own error page (a certificate or network error)",
  dialog: "a dialog box",
  unresponsive: "a page that stopped answering",
};
/** What the human should do about a run a native browser prompt stopped. */
export function nativePromptHuman(site: string, errorInfo: Obj | null): string {
  const p = NATIVE_PROMPTS[String(errorInfo?.prompt ?? "")] ?? NATIVE_PROMPTS.unresponsive;
  return `A native browser prompt (${p}) came up in the ${site} tab and Keystand can't answer it safely: it chose ` +
    `Cancel (or nothing) and stopped. Look at that tab in Chrome, deal with the prompt yourself, then run the same ` +
    `command again.`;
}

/** The human step for a run that stopped on a sign-in (errorInfo kind needs-login): the extension's own sentence when it
 * already says what to do (a 4-minute wait for a sign-in, a site's sign-up questions, a sign-up the site refused),
 * else the plain "sign in, then run it again" with the reason after it. Never page text: the extension's messages are
 * its own fixed sentences with the site's name in them. */
export function loginHuman(site: string, error: unknown): string {
  const m = String(error ?? "").trim().replace(/\.$/, "");
  if (/then run the same command again|by hand$/.test(m)) return m.charAt(0).toUpperCase() + m.slice(1) + ".";
  return `Sign in to ${site} in Chrome (in the tab Keystand opened), then run the same command again` +
    (m ? ` (Keystand stopped: ${m}).` : ".");
}

function failureHints(site: string, errorInfo: Obj | null): string[] {
  const k = errorInfo?.kind;
  if (k === "needs-login") return [`sign in to ${site} in Chrome, then run the same command again`];
  if (k === "native-prompt") return [nativePromptHuman(site, errorInfo)];
  if (k === "step-failed") {
    const why = layersWords(cleanLayers(errorInfo?.layers));
    return [
      ...(why ? [`${why}. Look at the tab in Chrome, deal with what it shows, then run the same command again`] : []),
      `the ${site} page changed: keystand heal ${site}`,
    ];
  }
  return [];
}

// ---------------------------------------------------------------- get
/** The brief's key regex for the extension's keyProblem check on readKey (prompt-injection §5.7), or null. */
/** key_regex_for in keystand-py: the full-match key regex from the pattern catalog (the checkout's
 * patterns/<site>.json: secret key types at "docs" confidence or better, consistent with the recipe's prefix), so
 * readKey only takes a string shaped like this site's key. Else the site brief's keyFormat regex (keystand's
 * own source); null when neither knows. A strict one (injection.ts shortKeyRegexMin) also lets a key under the generic
 * 24+ shape through (MapTiler's 20 characters): such a job needs SHORT_KEY_ENGINE (jobNeed). `h`: the helper, or the
 * CLI's { o: { home, repo } }. */
export async function keyRegexFor(h: KeyRegexSrc, site: string, recipe: any): Promise<string | null> {
  if (pyMatch(SITE_RE, site)) {
    let d: any = null;
    if (h.o.repo) {
      try {
        d = JSON.parse(await fs.readText(join(h.o.repo, "patterns", `${site}.json`)));
      } catch { /* no catalog entry */ }
    }
    // an installed binary has no checkout: the key types baked in at compile (src/generated/sites.ts)
    if (d === null && Object.hasOwn(KEY_TYPES, site)) d = { keyTypes: KEY_TYPES[site] };
    const pre = recipePrefixRaw(recipe);
    const rx: string[] = [];
    for (const kt of Array.isArray(d?.keyTypes) ? d.keyTypes : []) {
      if (!kt || typeof kt !== "object") continue;
      const r = kt.regex;
      if (
        !(kt.secret && kt.site === site && ["docs", "verified", "live"].includes(kt.confidence) &&
          typeof r === "string" && r.length > 0 && r.length <= 300 && !r.includes("(?<") && !r.includes("(?P"))
      ) continue;
      if (pre && !(r.startsWith(pre) || r.startsWith(pyEscape(pre)))) continue;
      try {
        new RegExp(r);
      } catch {
        continue;
      }
      rx.push(`(?:${r})`);
    }
    if (d !== null) return rx.join("|") || null;
  }
  return await briefKeyRegex(h, site);
}

/** re.escape (Python 3.7+): only the characters with a special meaning in a regex get a backslash. */
function pyEscape(s: string): string {
  return s.replace(/[()[\]{}?*+\-|^$\\.&~# \t\n\r\v\f]/g, (c) => "\\" + c);
}

/** recipe_prefix as the Python helper returns it: the readKey's prefix as written (null for a prefixless site). */
export function recipePrefixRaw(recipe: any): string | null {
  for (const s of recipe?.steps ?? []) {
    if (!s || typeof s !== "object") continue;
    if (s.action === "readKey") return "prefix" in s ? s.prefix : "";
    if (isStep(s, "readKey")) {
      return s.parameters && "prefix" in s.parameters ? s.parameters.prefix : "";
    }
  }
  return "";
}

async function briefKeyRegex(h: KeyRegexSrc, site: string): Promise<string | null> {
  return keyRegexOf(await briefOf(h, site));
}

/** Where keyRegexFor looks: the data dir (briefs) and the checkout (patterns, briefs). */
export type KeyRegexSrc = { o: { home: string; repo: string | null } };

/** The engine a job needs: the recipe's (jobMinEngine), and SHORT_KEY_ENGINE when its strict key regex describes only
 * keys under the generic 24+ shape (MapTiler: an older engine refuses every such key after the run, wasting it). A
 * regex that also allows longer keys (Fireworks' fw_ + 20-40) keeps the recipe's engine: an older engine reads its
 * usual keys fine and refuses only a short one, safely. */
export function jobNeed(recipe: any, keyRegex: string | null): number {
  const need = jobMinEngine(recipe);
  const b = strictKeyRegexBounds(keyRegex);
  return b !== null && b[1] < 24 ? Math.max(need, SHORT_KEY_ENGINE) : need;
}

/** keyRegexFor, only when it vouches for keys under the generic 24+ shape (strict, minimum under 24), else null: what
 * the CLI's paste paths (add, link/replace) hand validateKey and checkManualKey, so nothing changes for other sites. */
export async function shortKeyRegexFor(h: KeyRegexSrc, site: string, recipe: any): Promise<string | null> {
  // a site with a dotted key format (Doppler, Soniox): all its key types, not only the recipe's prefix (a pasted
  // Doppler service token is as good as the personal one the recipe makes)
  const all = await keyRegexFor(h, site, null).catch(() => null);
  if (all && /dp\\\.|snx_proj_/.test(all)) return all;
  const rx = await keyRegexFor(h, site, recipe).catch(() => null);
  const m = shortKeyRegexMin(rx);
  return (m !== null && m < 24) || rx?.replaceAll("(?:", "(").includes(":") ? rx : null; // or an id:secret pair's format (fal)
}

/** The site's brief (~/.keystand/briefs first, then the checkout's briefs/), or null. */
async function briefOf(h: KeyRegexSrc, site: string): Promise<Obj | null> {
  if (!pyMatch(SITE_RE, site)) return null;
  for (const dir of [join(h.o.home, "briefs"), ...(h.o.repo ? [join(h.o.repo, "briefs")] : [])]) {
    try {
      const f = join(dir, `${site}.json`);
      if (!(await fs.exists(f))) continue;
      const b = JSON.parse(await fs.readText(f));
      return b && typeof b === "object" ? b : null;
    } catch { /* unreadable brief */ }
  }
  return null;
}

/** The id:secret separator of the site's keys, when its brief says they are such a pair (keyFormat.pair). */
export async function briefPairSep(h: Helper, site: string): Promise<string | null> {
  return pairSepOf(await briefOf(h, site));
}

/** A browser job's trace (page kinds, route, stop reason, timings, counts: fixed words and buckets only, re-checked
 * here) on the answer's top level, for the CLI's anonymous usage event (docs/telemetry.md). The CLI takes it off
 * before printing anything. */
export function withTrace(out: Res, raw: unknown): Res {
  const t = cleanTrace(raw);
  if (t && out[1] && typeof out[1] === "object" && !Array.isArray(out[1])) (out[1] as Obj).trace = t;
  return out;
}

/** How long a get may go on after its key is in hand (storing it, the ledger, the key's row) before it answers anyway. */
export const POST_MINT_WAIT_MS = { v: 240_000 };

export async function getRoute(h: Helper, b: Obj): Promise<Res> {
  const tr: { v: unknown } = { v: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late: (kid: string) => void = () => {};
  const overdue = new Promise<string>((r) => late = r);
  const run = getRun(h, b, tr, (kid) => {
    timer = setTimeout(() => late(kid), POST_MINT_WAIT_MS.v);
  });
  try {
    const first = await Promise.race([run, overdue]);
    if (typeof first !== "string") return withTrace(first, tr.v);
    // the work is left running (it closes its own flow); only the answer stops waiting for it
    run.catch((x) => h.log(`get: after the answer for ${first}: ${(x as Error)?.name ?? "Error"}`));
    h.log(`get: ${first} was made; what follows the mint is still running after ${POST_MINT_WAIT_MS.v / 1000} s`);
    return withTrace(stillStoring(String(b.site ?? ""), first), tr.v);
  } finally {
    clearTimeout(timer);
  }
}

/** The answer for a get whose key exists but whose storing hasn't finished. */
function stillStoring(site: string, kid: string): Res {
  const res = result("needs_human", {
    action: "minted",
    site,
    human: human(
      `A new ${site} key was made (id ${kid}), but Keystand is still storing it and hasn't finished. Don't make ` +
        `another one. Look in a minute with \`keystand where ${kid}\`; if a place is missing, run \`keystand sync\``,
      `keystand where ${kid}`,
    ),
  });
  Object.assign(res, { key_id: kid, key_exists: true, nothing_created: false, safe_to_rerun: false });
  return [200, { ok: false, result: res }];
}

/** `get` on a computer where Keystand isn't set up yet (reason no_consent): the one step, consent first. */
export const NO_CONSENT = {
  error: "Keystand isn't set up on this computer yet: nobody has allowed it to use your Chrome. Run `keystand setup` " +
    "(or your agent, after explaining each step: `keystand setup --yes`)",
  kind: "consent",
  reason: "no_consent",
};

/** `get` with the consent given but no Chrome paired either way (reason not_paired): both pair commands. */
export function notPaired(os: string = Deno.build.os): Obj {
  return {
    error: `No Chrome is paired with Keystand yet. Pair one: ${
      chromeWays(os).length > 1
        ? `${PAIR_EXT_CMD} (the Keystand extension, recommended), or ${PAIR_PW_CMD}`
        : PAIR_EXT_CMD
    }`,
    kind: "no-extension",
    reason: "not_paired",
  };
}

/** Before a new key: is this computer set up? No consent at all (the terminal's or a Keystand extension's page) is
 * no_consent; a consent but nothing paired either way (and nothing connected) is not_paired. null: go on. */
export async function setupGap(h: Helper, pwBrowser: boolean, isApi = false): Promise<Obj | null> {
  if (pwBrowser) return null; // the Playwright pairing exists and its consent was checked first
  // the paired extension agreed only to an older text (before automation-4): it takes no job until renewed
  const renew = isApi ? null : await consentRenewGap(h.o.home, h.paired.map((p) => p.profile), h.connected());
  if (renew) return { error: renew.error, kind: renew.kind, reason: renew.reason };
  const rows = await readConsents(h.o.home);
  const consent = rows.some((r) =>
    (r.profile === TERMINAL_PROFILE && TERMINAL_VERSIONS.includes(r.version)) || EXT_VERSIONS.includes(r.version)
  );
  if (!consent && !h.paired.length && !h.connected().length) return NO_CONSENT;
  if (isApi) return null; // no browser step
  if (!h.paired.length && !h.connected().length && !pwPairings(await readBrowser(h.o.home)).length) {
    return notPaired();
  }
  return null;
}

/** Playwright, when the last pairing chose it (browser.json) or the project's .keystand.json says "playwright" and a
 * Playwright pairing exists; else the Keystand extension. A broken project file never blocks a get: the pairing decides. */
export async function browserIsPlaywright(home: string, cwd: string | null): Promise<boolean> {
  let project: unknown;
  if (cwd) {
    try {
      fs.allow(cwd); // the folder the CLI ran in, allowed through the folder guard exactly as Project.at does for the flow
      const root = await projectRoot(cwd);
      fs.allow(root);
      project = (await loadProject(root)).browser;
    } catch { /* no or broken project file */ }
  }
  return pickBackend(await readBrowser(home), project) === "playwright";
}

async function getRun(h: Helper, b: Obj, tr: { v: unknown }, onKey: (kid: string) => void): Promise<Res> {
  const site = String(b.site ?? "");
  const env = typeof b.env === "string" ? b.env : "";
  if (!pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  const own = await userRecipeProblem(site, h.o.places);
  if (own) return [409, { error: own, kind: "recipe" }];
  const wantAccount = b.account;
  if (
    wantAccount != null && !(typeof wantAccount === "string" && wantAccount.length > 0 && wantAccount.length <= 200)
  ) {
    return [400, { error: "bad --account" }];
  }
  // the browser the last pairing chose (or this project's .keystand.json says): Playwright runs the browser step itself and
  // needs no paired Keystand extension
  const pwBrowser = await browserIsPlaywright(h.o.home, typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null);
  if (TERMINAL_CONSENT_REQUIRED && pwBrowser && !(await terminalConsent(h.o.home))) return [409, NO_CONSENT];
  let pwProfile: string | null = null;
  if (pwBrowser) {
    const cfg = await readBrowser(h.o.home);
    let named = typeof b.profile === "string" && b.profile ? b.profile : null;
    // no --profile and several Playwright pairings: the human's default_profile (never another pairing instead)
    const dflt = named || pwPairings(cfg).length < 2 ? null : await readDefaultProfile(h.o.home);
    if (dflt) named = dflt;
    const p = await pwProfileFor(cfg, { named });
    if ("error" in p) {
      return [409, { error: dflt ? `default_profile ${dflt}: ${p.error}` : p.error, kind: "profile" }];
    }
    pwProfile = p.profile;
  }
  const rt = pwBrowser
    ? { target: null } as Awaited<ReturnType<typeof h.route>>
    : await h.route(typeof b.profile === "string" ? b.profile : null, site, wantAccount ?? null);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind, profiles: rt.candidates }];
  const target = rt.target;
  if (!env) return [400, { error: "--env is required" }];
  let [recipe, meta] = await resolveRecipe(site, { ...h.o.places, warn: (m) => h.log(m) });
  if (!recipe) return [404, { error: `no recipe for ${site}` }];
  const [rendered, missing] = renderScope(recipe, b.scope && typeof b.scope === "object" ? b.scope : {});
  if (missing.length) return [400, { error: scopeMissingError(site, missing) }];
  recipe = rendered;
  // engine 12: a rotation of a one-key site (`rotate`: the old key is already revoked) makes the key through the recipe's
  // create flow. Only with a new key (--new), never as a way to reuse or adopt.
  if (b.create === true) {
    if (!b.new) return [400, { error: "create is only for a new key" }];
    const [cr, why] = createRecipe(recipe);
    if (!cr) return [400, { error: why }];
    // a regenerate-only site's rotation (`regenerating`) runs in an extension from engine 20 (extGetNeed below); an
    // older one is told to update, unstarted (nothing was pressed)
    recipe = cr;
  }
  // The Cloudflare token creator goes to the project's stores like any key (changed by the maintainer 2026-12-20; it
  // used to be the recovery store only), always as CLOUDFLARE_TOKEN_CREATOR so an app never picks it up.
  const creatorRun = isCreatorRequest(site, b.label);
  if (creatorRun) b.var = CREATOR_VAR;
  const rvar = recipe.envVar;
  if (!b.var && rvar && !envvarOk(rvar)) {
    return [400, { error: `the recipe's envVar ${rvar} isn't allowed; pass --var NAME` }];
  }
  const varName = b.var || rvar || `${site.toUpperCase().replaceAll("-", "_")}_API_KEY`;
  if (!envvarOk(varName)) return [400, { error: `variable name ${varName} isn't allowed; pass --var NAME` }];
  const fwd: Obj = {};
  for (const [k, v] of Object.entries(b.fwd_env ?? {})) if (typeof v === "string") fwd[k] = v;
  const cwd = typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null;
  let fl: Flow;
  try {
    fl = await flowFor(h.o.home, { forwarded: fwd, fetchFn: h.o.fetchFn, places: h.o.places });
  } catch (x) {
    if (x instanceof ConfigError) return [400, { error: `~/.keystand/config.json: ${x.message}` }];
    throw x;
  }
  try {
    let label = "";
    let pickLabel = b.label != null ? b.label : null;
    const pickId = b.key_id != null ? b.key_id : null;
    if (pickLabel !== null && !labels.shapeOk(pickLabel)) {
      return [400, { error: "bad label (letters, digits, . _ -; max 128 chars)" }];
    }
    if (pickId !== null && !(typeof pickId === "string" && labels.ID_REF_RE.test(pickId))) {
      return [400, { error: "bad key id (4-12 hex characters)" }];
    }
    // a form that takes only lowercase letters, digits and underscore (recipe labelFormat): the label is made that
    // before the run, so the key's label and its name on the site are the same
    const snaked = recipe.labelFormat === "snake";
    if (snaked && pickLabel !== null) pickLabel = labels.snake(pickLabel);
    if (pickLabel !== null) label = pickLabel;
    else {
      // `name_as`: the word the CLI names this key after instead of the folder (tour)
      const project = typeof b.name_as === "string" && b.name_as ? b.name_as : env.slice(0, env.lastIndexOf("/"));
      label = labels.freeLabel(await fl.ledger.load(), site, labels.nameAlone(recipe), () => {
        const n = labels.defaultLabel(project);
        return snaked ? labels.snake(n) : n;
      });
    }
    const keyRegex = await keyRegexFor(h, site, recipe);
    // a two-part key (the recipe's keyParts, docs/two-part-keys.md): declared wrongly it is refused, never run as a
    // one-value recipe. The Playwright runner and an engine-20 extension read both parts (extGetNeed below); an older
    // extension, which would read one, is told to update. Nothing made.
    const twoPart = keyPartsOf(recipe);
    if (hasKeyParts(recipe)) {
      const bad = keyPartsShapeProblem(recipe);
      if (bad || !twoPart) return [400, { error: `the ${site} recipe is not usable (${bad ?? "keyParts"})` }];
      if (!envvarOk(twoPart.id.envVar)) {
        return [400, { error: `the recipe's id variable ${twoPart.id.envVar} isn't allowed` }];
      }
      if (b.var && b.var === twoPart.id.envVar) return [400, { error: "--var is the name of this key's id part" }];
    }
    // engine 20 (docs/extension-parity.md): keyParts, a regenerate rotation and check.vars run in an extension only from
    // EXT_GET_PARITY_ENGINE; the job's minEngine says so too, so a waiting job is never taken by an older extension
    const need = Math.max(jobNeed(recipe, keyRegex), pwBrowser ? 0 : extGetNeed(recipe));
    const eerr = pwBrowser ? null : h.engineError(target, need);
    if (eerr) return [409, { error: eerr }];
    const seen: Obj = {};
    // finish by hand: a single-use token the extension keeps with its paste box; the slot below is what POST /manual
    // delivers into (only created when the run failed at or after the mint click)
    const manualToken = newToken();
    const mintAt = mintStepIndex(recipe);
    let mintApprovedBy: string | null = null; // the setting that approved this get's mint without a person
    let mintAnswered: "terminal" | "flag" | null = null; // the yes that stood in for the popup (no extension to ask in)
    const mint = async (lbl: string | null) => {
      // engine 8: a recipe with permsAllowed ticks these checkboxes (get --perm, else its default perms); computed
      // here, after fl.get has checked the requested perms
      const tick = allowedOf(recipe)
        ? Flow.newKeyPerms(recipe, Array.isArray(b.perms) ? b.perms : [])?.perms ?? null
        : null;
      h.inflightMint++;
      let r: Obj;
      try {
        const isApi = recipe.kind === "api" && Array.isArray(recipe.apiSteps);
        if (pwBrowser && !isApi && typeof wantAccount === "string") {
          // before the approval and before any Chrome is touched: a refusal makes nothing, so fl.get drops the row
          const p = await pwProfileFor(await readBrowser(h.o.home), {
            named: typeof b.profile === "string" && b.profile ? b.profile : null,
            account: wantAccount,
          });
          if ("error" in p) throw new MintFailed(409, { error: p.error, kind: "profile" }, false);
          pwProfile = p.profile;
        }
        // Nothing set up on this computer yet (no consent, no Chrome paired): say that step, never "approve in the
        // popup" to someone with no popup. Before the approval, so nothing is clicked and fl.get drops the row.
        const gap = await setupGap(h, pwBrowser, isApi);
        if (gap) throw new MintFailed(409, gap, false);
        // A new key is about to be made (reuse and adopt found none; they never get here): mint_approval decides who
        // approves it (popup / terminal / trusted), for a browser mint and a kind: "api" one alike. The pending row is
        // already written; a refusal clicks nothing, so fl.get drops it.
        const ok = await gatedApprove(
          h,
          isApi
            ? {
              kind: "api-mint",
              site,
              title: `Create a ${site} key through the site's API (recipe kind: api)`,
              detail: `The helper signs up / creates a key at ${
                String((recipe.apiSteps as Obj[])[0]?.url ?? "").slice(0, 80)
              } and delivers it to your stores; the agent never sees it.`,
            }
            : {
              kind: "get-mint",
              site,
              title: `Create a new ${site} key in Chrome`,
              detail: `Keystand found no usable ${site} key for this project, so it opens ${site} in Chrome, creates ` +
                `one and delivers it to your stores; the agent never sees it.`,
            },
          {
            setting: "mint_approval",
            trusted: (m) => m === "trusted",
            profile: target,
            cwd,
            hostile: false,
            pw: pwBrowser,
            terminalYes: b.terminal_yes === true,
            answeredBy: answeredBy(b),
          },
        );
        if (!ok.ok) {
          throw new MintFailed(403, {
            error: `mint not approved: ${ok.why}`,
            approved: false,
            ...(ok.terminal ? { kind: "needs-terminal" } : {}),
          }, false);
        }
        if (ok.by) mintApprovedBy = ok.by;
        if (ok.answer) mintAnswered = ok.answer;
        if (isApi) {
          // kind: "api" - no browser: the helper itself runs the recipe's declarative http steps (agent-auth
          // signups like polar.sh); failures after a POST keep the pending row for keystand sync.
          r = await apiMint(recipe, lbl, h.o.fetchFn ?? fetch);
        } else if (pwBrowser) {
          r = await pwMint(h.o.home, {
            site,
            label: lbl ?? label,
            recipe,
            ...(tick && tick.length ? { perms: [...tick] } : {}),
            scopes: b.scope && typeof b.scope === "object" ? b.scope : undefined,
            profileEmail: typeof b.profile === "string" && b.profile.includes("@") ? b.profile : null,
            // a site whose keys are shorter than the generic shape (Segmind): the runner may read them only by its own
            // strict regex, as the extension job above has had since engine 11
            ...((shortKeyRegexMin(keyRegex) ?? 99) < 24 ? { keyRegex } : {}),
            // the same sign-in policy an extension job carries; the Playwright browser has no paired profile, so the global one
            policy: await jobPolicy(h.o.home, cwd ?? env.slice(0, env.lastIndexOf("/")), target) as unknown as Record<
              string,
              unknown
            >,
          }, { seconds: 360, profile: pwProfile, spawn: h.o.pwSpawn });
        } else {
          r = await h.dispatch("get", {
            site,
            recipe,
            recipeMeta: meta,
            label: lbl,
            keyRegex,
            policy: await jobPolicy(h.o.home, cwd ?? env.slice(0, env.lastIndexOf("/")), target), // the extension denies without it
            manual: {
              token: manualToken,
              url: recipe.keysPage || recipe.startUrl || null,
              prefix: recipePrefixRaw(recipe),
            },
            ...(tick && tick.length ? { perms: [...tick] } : {}),
          }, {
            profile: target,
            site,
            minEngine: need,
            seconds: 360,
            policyStart: cwd ?? env.slice(0, env.lastIndexOf("/")),
          });
        }
      } finally {
        h.inflightMint--;
      }
      tr.v = r.trace ?? tr.v;
      if (r.timeout) {
        throw new MintFailed(504, {
          error:
            "Keystand was still waiting in Chrome after 6 minutes (most often for a sign-in or a site's sign-up questions in the open tab): finish it there, then run the same command again",
        }, true);
      }
      // The helper checks what came back too: the site's key format in full, and never the key's own name (WeatherAPI,
      // 2026-12-15: a row's label was read as the key, stored, and the check then said unauthorised). The create click
      // happened, so it goes the finish-by-hand way below; nothing is stored.
      if (!r.error && typeof r.key === "string") {
        const [, bad0] = validateKey(r.key, recipePrefix(recipe), keyRegex, lbl);
        // a two-part key's secret may be base64 (Mux): for such a recipe only, that shape is a key too
        // B64_WHOLE (since 1.1.8; Teable): with the recipe's own prefix, one unbroken value of key characters plus
        // base64's + / = is a key too (the runner read it whole from the named element)
        const k0 = r.key.trim();
        const b64 = navFlag("B64_WHOLE") && b64WholeOk(k0, recipePrefix(recipe));
        const bad = bad0 === "doesn't look like an API key" && ((twoPart && base64SecretOk(k0)) || b64) ? null : bad0;
        if (bad) {
          delete r.key;
          delete r.idPart;
          r.error = `Keystand read something on the page that isn't a ${site} key (it ${bad}), so nothing was stored`;
          r.errorInfo = { kind: "key-rejected", step: mintAt >= 0 ? mintAt : null };
        }
      }
      // a two-part key: the id part must have come back with the secret, shaped as the recipe says. Without it the pair
      // is no key: nothing is stored and it goes the finish-by-hand way (the create click happened; never retried).
      if (!r.error && typeof r.key === "string") {
        if (!twoPart) delete r.idPart; // a one-value recipe has no id part, whatever a runner says
        else if (!partValueOk(r.idPart, twoPart.id.match) || r.idPart === r.key) {
          delete r.key;
          delete r.idPart;
          r.error = `Keystand made a ${site} key but could not read its id part beside it, so nothing was stored`;
          r.errorInfo = { kind: "key-rejected", step: mintAt >= 0 ? mintAt : null };
        }
      }
      if (r.error) {
        if (r.errorInfo?.kind === "needs-login") { // remember it: the next routing sees it
          await h.learnSite(site, h.runProfile(target), null, "signed-out", "scan");
        }
        const step = r.errorInfo?.step;
        const after = Number.isInteger(step) && mintAt >= 0 && step >= mintAt;
        if (after) {
          saveSlot(h, manualToken, {
            site,
            varName,
            env,
            to: b.to || null,
            cwd,
            fwd,
            label: lbl,
            recipe,
            keyRegex,
            rowId: null,
            perms: Flow.newKeyPerms(
              recipe,
              Array.isArray(b.perms) ? b.perms : [],
              b.scope && typeof b.scope === "object" ? b.scope : null,
            ),
          });
        }
        const failed = new MintFailed(502, {
          // one clean line: a run error carries a fixed kind, step and action; page words in it are data at most
          error: runErrorText(r.error, r.errorInfo),
          errorInfo: r.errorInfo ?? null,
          recipeMeta: meta,
          hints: failureHints(site, r.errorInfo ?? null),
          ...(after ? { manual: true } : {}),
          // neverRan is set only by pwjob.ts when no runner process could be started: no browser step, so no key. Never
          // decided by the error's kind, which a runner that did run could also say.
        }, r.neverRan !== true && mayHaveMinted(r.errorInfo ?? null, mintAt));
        // what the run did about the account before it failed (a new account, accepted terms): onto the pending row it
        // leaves (fl.get), so a proven sign-up is on record. Fixed words only (core/signin.ts history); the mint is not retried
        failed.history = failedRunHistory(r.signin, site, recipe.domains ?? []);
        throw failed;
      }
      Object.assign(seen, r);
      delete seen.idPart; // the id part goes to the stores with the key (fl.get takes it from r), nowhere else
      if (typeof r.key === "string" && r.key) onKey((await new Secret(r.key.trim()).sha256()).slice(0, 12));
      // the key is in hand and not stored yet: a failed sites.json write must not throw it away
      await h.learnSite(site, r.profile || h.runProfile(target), r.account, "signed-in", "mint").catch(() =>
        h.log(`${site}: the signed-in state wasn't recorded`)
      );
      if (pwProfile) r.profile = seen.profile = pwProfile; // the ledger row remembers which Chrome, for its revoke
      seen._label = lbl;
      return r;
    };
    const check = (rc: any, value: string, parts?: { id: string } | null) =>
      checkWith(h, rc, value, site, {
        vars: seen.checkVars ?? null,
        profileEmail: typeof b.profile === "string" && b.profile.includes("@") ? b.profile : null,
        ...(parts ? { parts } : {}),
      });
    let res: Obj;
    try {
      res = await fl.get(site, {
        varName,
        envFile: env,
        to: b.to || null,
        isNew: !!b.new,
        recipe,
        check,
        mint,
        label,
        prefix: recipePrefix(recipe),
        start: cwd,
        reuseOnly: !!b.reuse_only,
        perms: Array.isArray(b.perms) ? b.perms : null,
        scope: b.scope && typeof b.scope === "object" ? b.scope : null,
        pickLabel,
        pickId,
        account: typeof b.account === "string" ? b.account : null,
        profile: typeof b.profile === "string" && b.profile ? pwProfile ?? target : null, // only when one was named
        ...(twoPart ? { idVar: twoPart.id.envVar } : {}),
      });
    } catch (x) {
      if (x instanceof MintFailed) {
        const slot = x.body?.manual ? manualSlot(h, manualToken) : null;
        if (slot) {
          slot.rowId = x.rowId;
          const url = recipe.keysPage || recipe.startUrl;
          const pre = recipePrefix(recipe);
          const r = result("needs_human", {
            action: "manual",
            site,
            variable: varName,
            human: human(
              // a Playwright run has no popup and no paste box: the terminal is the only way in
              `Finish by hand${
                pwBrowser ? "" : " in the Keystand popup (Chrome toolbar)"
              }: the run stopped at or after the create click, ` +
                `so a key may already exist on ${site}. ${url ? `Open ${url}, ` : "Open the site's keys page, "}` +
                (pwBrowser
                  ? `copy the new key (or make one)${pre ? ` (it starts with ${pre})` : ""}` +
                    ` and run \`keystand add ${site}\` in your own terminal. `
                  : `copy the new key (or make one) and paste it into the popup${
                    pre ? ` (it starts with ${pre})` : ""
                  }` + ` (safest), or run \`keystand add ${site}\` in your own terminal. `) +
                `Keystand checks it and stores it like any other key.`,
              `keystand get ${site}`,
            ),
            notes: x.body.hints ?? [],
          });
          r.error = x.body.error ?? null;
          return [200, { ok: false, result: r, errorInfo: x.body.errorInfo ?? null, recipeMeta: meta }];
        }
        if (x.body?.errorInfo?.kind === "needs-login") { // the human's: a sign-in Keystand couldn't finish (nothing made)
          const r = result("needs_human", {
            action: "needs-login",
            site,
            variable: varName,
            human: human(loginHuman(site, x.body.error), `keystand get ${site}`),
          });
          r.error = x.body.error ?? null;
          return [200, { ok: false, result: r, errorInfo: x.body.errorInfo, recipeMeta: meta }];
        }
        if (x.body?.errorInfo?.kind === "native-prompt") { // the human's: a browser prompt the guard won't answer
          const r = result("needs_human", {
            action: "native-prompt",
            site,
            variable: varName,
            human: human(nativePromptHuman(site, x.body.errorInfo), `keystand get ${site}`),
          });
          r.error = x.body.error ?? null;
          return [200, { ok: false, result: r, errorInfo: x.body.errorInfo, recipeMeta: meta }];
        }
        return [x.code, x.body];
      }
      if (x instanceof InvalidIdent || x instanceof StoreError) return [400, { error: (x as Error).message }];
      throw x;
    }
    const key = typeof seen.key === "string" ? seen.key : null;
    // from here the key exists and is delivered (or pending): what follows is bookkeeping and can't change the status
    if (key && res.key_id) {
      try {
        const vu = recipeValidUntil(recipe);
        // the rows are masked in the page by the site's own key shape (engine 12); the key itself comes out here too, so
        // a key a site shows in plain text in its row (MapTiler) never reaches the ledger as row text
        const news = scrubKey(
          (Array.isArray(seen.newRows) ? seen.newRows : []).filter((x: any) => x && typeof x === "object"),
          key,
        );
        // a one-key site's existing key (readKey.existing): the page's one row is its own, pinned by the site's key id
        const existingPin = !!seen.sawBefore && readsExisting(recipe) && news.length === 1 && !!siteId(news[0]);
        let newRows = news.filter((x: Obj) => x.display && maskFits(x.display, key));
        let rowMatch: string | null = null;
        if (!newRows.length) {
          rowMatch = renderRowText(recipe.revoke?.rowText, seen._label || label, key);
          newRows = news.filter((x: Obj) => rowMatch && rowTextIs(x.text, rowMatch, seen._label || label));
        }
        let byId = false;
        const lab = seen._label || label;
        // An account's first key is often drawn twice the moment it exists: its row, and a box elsewhere on the page that
        // shows the only key (Tavily's MCP picker). Both are new and both show our mask. The row is the one that shows our
        // name, whole, and it is pinned by that name (a revoke also checks its masked display): the display alone is on
        // two places of the page. No row, or several, with our name: not pinned, as before.
        if (
          !rowMatch && newRows.length > 1 && typeof lab === "string" && lab.length >= 8 &&
          new Set(newRows.map((x: Obj) => x.display)).size === 1
        ) {
          const whole = new RegExp(
            `(^|[^A-Za-z0-9_\\-])${lab.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_\\-]|$)`,
          );
          const named = newRows.filter((x: Obj) => whole.test(String(x.text ?? "")));
          if (named.length === 1) {
            newRows = named;
            rowMatch = lab;
          }
        }
        if (
          !newRows.length && !rowMatch && news.length === 1 && siteId(news[0]) && lab &&
          nameWhole(news[0].text, lab)
        ) {
          // no masked key and no key text in the row (Webshare): the one new row, by the site's own id
          newRows = news;
          byId = true;
        }
        // no masked key, row text or attribute id, but the site shows its own key id as text (Cartesia's shortened
        // internal id) in the one new row, next to our label: that id plus the name pins the row (textIdFor)
        // an id:secret key (fal): the row's id may be a piece of the public id half (the brief's keyFormat.pair)
        const textId = !newRows.length && news.length === 1 && lab
          ? textIdFor(news[0], key, lab, await briefPairSep(h, site))
          : null;
        if (textId) {
          newRows = news;
          byId = true;
        }
        const disp = seen.rowDisplays;
        const after = Array.isArray(disp)
          ? disp.filter((x: any) => typeof x === "string").map((x: string) => ({ display: x }))
          : null;
        const pinned = !!(seen.sawBefore && newRows.length === 1);
        await fl.ledger.update(res.key_id, (e) => {
          if (vu) e.validUntil = vu;
          // the site's own id from the create response, from the record that holds OUR generated label (decided 2026-12-18):
          // kept as a hint, and as the certain row identity when nothing pins the key yet or the pin has no id of its own
          if (typeof seen.siteKeyIdHint === "string" && SITE_KEY_ID_RE.test(seen.siteKeyIdHint) && !e.siteKeyIdHint) {
            e.siteKeyIdHint = seen.siteKeyIdHint;
          }
          // the run passed a screen saying a card-free trial started: one fixed word on the row, one line after `get`
          if (isNotice(seen.notice)) e.notice = seen.notice;
          // a name Keystand made up itself (no --label, no name from a caller): one condition of a revoke by name alone
          if (pickLabel === null && (seen._label || label) === label) e.labelGenerated = true;
          // could the runner find this key's row and delete control by its name, right after making it?
          if (seen.rehearsal && typeof seen.rehearsal === "object") {
            const lu = listUrlOf(seen.rehearsal.url, recipe, key);
            e.rehearsal = { found: seen.rehearsal.found === true, ...(lu ? { listUrl: lu } : {}) };
          }
          if (pinned) {
            const rec = siteRecord(newRows[0], "diff-at-creation", "certain", {
              rows: rowMatch || byId ? null : after,
              key,
              rowMatch,
            });
            if (!rec.rowBy && textId) {
              rec.textId = textId;
              rec.rowBy = "textId";
            }
            // A "certain" record that pins nothing (no site id, no unique display, no row text) is no identity, and
            // would keep the name-alone revoke (sitekeys.ts nameAlonePin) from ever applying. Leave the key unpinned:
            // the rehearsal's listUrl and the random name then decide, under the same two conditions.
            if (rec.siteKeyId || rec.rowBy) {
              e.siteRecord = rec;
              e.row = { grade: "EXACT", evidence: ["creation-diff"] };
              // the list the new row was on (per-account ids in its path): a revoke opens it (listUrlOf validates)
              const lu = listUrlOf(seen.listUrl, recipe, key);
              if (lu) e.siteRecord.listUrl = lu;
            }
          } else if (existingPin) {
            // The key was already there (readKey.existing), not made by a diff: the page's one row, read from, is its own.
            // Pinned by the site's own key id and graded STRONG (never certain: nothing was watched being created).
            e.siteRecord = siteRecord(news[0], "existing-key", "strong", { rows: null, key });
            e.row = { grade: "STRONG", evidence: ["only-row"] };
            const lu = listUrlOf(seen.listUrl, recipe, key);
            if (lu) e.siteRecord.listUrl = lu;
          }
          e.siteRecord = withCreateId(e.siteRecord, seen.siteKeyIdHint);
          if (e.siteRecord?.matchedBy === "create-response") {
            e.row ??= { grade: "EXACT", evidence: ["create-response"] };
          }
          if (typeof seen.account === "string" && seen.account) e.ownerAccountId ??= seen.account;
          // non-secret facts the recipe's check needs (docs/recipes.md "Per-key values in checks"): the values the run
          // read by the recipe's own labels (short, letters/digits/dash only), and the profile email a template names
          const cv = cleanCheckVars(seen.checkVars, recipe);
          if (cv) e.checkVars = cv;
          if (checkNeedsEmail(recipe) && typeof b.profile === "string" && b.profile.includes("@")) {
            e.checkEmail = b.profile;
          }
        });
        res.siteRecord = pinned || existingPin;
        if (seen.rehearsal && seen.rehearsal.found !== true) {
          res.notes = [
            ...(res.notes ?? []),
            `${site}: the key is made, but Keystand could not find its row and delete button on the keys page, so revoking it later may need you`,
          ];
        }
        // docs/agent-sign-in.md: sign-in, terms and consent events go in the key's history
        for (const [kind, det] of signinHistory(seen.signin, site, recipe.domains ?? [])) {
          if (kind === "account") res.notes = [...(res.notes ?? []), `${site}: ${det}`];
          await fl.addEventBeforeMint(res.key_id, kind, det); // they happened before the create click
        }
      } catch (x) {
        h.log(`${site}: bookkeeping after the get of ${res.key_id} failed (${(x as Error)?.name ?? "Error"})`);
        res.notes = [
          ...(res.notes ?? []),
          `the key was made and recorded as ${res.key_id}, but some of its details (history or its row on the site) ` +
          "weren't saved; don't make another one",
        ];
      }
    }
    if (mintApprovedBy && res.key_id) { // docs/settings.md: the setting that approved the new key, in its history
      await fl.addEventBeforeMint(res.key_id, "mint approved by setting", `(${mintApprovedBy})`).catch(() => {});
    }
    if (mintAnswered && res.key_id) { // who said yes for this key: the terminal, or --yes with none (user or agent)
      await fl.addEventBeforeMint(res.key_id, ...answerEvent("mint", mintAnswered)).catch(() => {});
    }
    for (const k of Object.keys(seen)) delete seen[k];
    if (creatorRun) res.notes = [...(res.notes ?? []), CREATOR_NOTE];
    return [200, { ok: ["ok", "partial"].includes(res.status), result: res }];
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- revoke on the site
/** Keep the ledger's `revokeUnsupported` note (the recipe's sentence) in step with the recipe, so `list` can say
 * "cannot be revoked here" without resolving recipes. Writes only when it changes; touches nothing else. */
export async function stampRevokeUnsupported(fl: Flow, e: Obj, sentence: string | null): Promise<void> {
  if ((e.revokeUnsupported ?? null) === sentence) return;
  await fl.ledger.update(e.id, (x) => {
    if (sentence) x.revokeUnsupported = sentence;
    else delete x.revokeUnsupported;
  }).catch(() => {});
}

/** Revoke one key on its site: the decision table (§3.4), approvals, the row-scoped revoke job, then every copy. */
export async function revokeRoute(h: Helper, b: Obj): Promise<Res> {
  return await revokeWith(h, b, false);
}

/** approvedClick: the caller (phase3's keystand_revoke) already got a click in the popup, or revoke_approval stood in
 * for one (`bySetting`: its mode, recorded in the key's history). Never set from HTTP input. */
export async function revokeWith(
  h: Helper,
  b: Obj,
  approvedClick: boolean,
  bySetting: string | null = null,
): Promise<Res> {
  // Never trust a client-claimed "human": every caller of this route is treated as an agent (a claim of
  // "unattended" only restricts more). Human-only consent is a click in the Keystand popup (approve(), below).
  const driver: Driver = b.driver === "unattended" ? "unattended" : "agent";
  const fl = await flowFor(h.o.home, {
    places: h.o.places,
    fetchFn: h.o.fetchFn,
    cwd: typeof b.cwd === "string" ? b.cwd : null,
  });
  try {
    const entries = await fl.ledger.load();
    // a pending row (an interrupted mint): no stored key, so nothing to revoke from here; explained, nothing runs
    const pend = labels.pendingRow(entries, b.id);
    if (pend) {
      const pa = labels.pendingAnswer(entries, pend, "revoke");
      return [200, {
        ...result("needs_human", {
          entry: pend,
          site: pend.site,
          action: "refused",
          error: pa.error,
          human: human(pa.human.say, pa.human.run),
          candidates: pa.candidates.length ? pa.candidates : null,
        }),
        reason: pa.reason,
      }];
    }
    const [e, prob, hits] = labels.resolve(entries, String(b.id ?? "-"));
    if (!e) {
      const amb = hits.length > 1;
      return [200, {
        ...result(amb ? "needs_human" : "error", {
          error: prob,
          candidates: amb ? hits.map(labels.candidate) : null,
          human: amb ? human("Say which key (its full id)", "keystand revoke <key_id>") : null,
        }),
        reason: amb ? "ambiguous" : "not_found",
      }];
    }
    // Early answers, before any approval, job, browser or store; nothing else changes. Not for a key already revoked.
    if (e.status !== "revoked") {
      const [rrecipe] = await resolveRecipe(e.site, { ...h.o.places, warn: () => {} });
      // A recipe that says the site can't delete its keys (`revoke.unsupported`): answer with its sentence. The
      // ledger row stays as it is (only a note that `list` shows).
      const sentence = revokeUnsupportedOf(rrecipe);
      await stampRevokeUnsupported(fl, e, sentence);
      if (sentence) {
        return [200, {
          ...result("needs_human", { entry: e, site: e.site, action: "refused", notes: [sentence] }),
          reason: "revoke_unsupported",
          message: sentence,
          key: keyFlags(e),
        }];
      }
      // a regenerate-only site (recipe.oneKey + regenerate): the site has no delete. Pressing Regenerate replaces the
      // key, it doesn't remove one, so a revoke never presses it.
      if (rrecipe?.oneKey === true && rrecipe.regenerate) {
        return [200, {
          ...result("error", {
            entry: e,
            site: e.site,
            error: `${e.site} has no delete: its only way to change the key is Regenerate, which replaces the key ` +
              `rather than removing it. Nothing was clicked. To replace it: keystand rotate ${e.id}`,
          }),
          reason: "no_delete_regenerate_only",
          key: keyFlags(e),
        }];
      }
    }
    const lastUsed = lastUsedMs(e);
    const breaks: string[] = [];
    for (const p of e.pointers ?? []) {
      const cls = fl.registry[p.store];
      if (!cls || !cls.caps.delete) breaks.push(`${p.store}:${p.name ?? p.loc}`);
    }
    for (const x of Array.isArray(b.breaks) ? b.breaks : []) if (typeof x === "string") breaks.push(x.slice(0, 120));
    const ctx = { driver, lastUsed, breaks, yes: !!b.yes, typed: null }; // typed text from a request proves nothing
    // rotate --finish: the consent was captured when the rotation started (§3.3); the ledger shows it is due
    const rot = e.rotation ?? {};
    const due = Date.parse(String(rot.graceUntil ?? ""));
    // never for a discovered row (Keystand never held its value, so it can't have rotated it)
    const finishOk = b.finish === true && e.status === "retiring" && rot.state === "retiring" && valueKnownOf(e) &&
      (!Number.isFinite(due) || Date.now() >= due) && ["yours", "team", undefined].includes(e.owner);
    // `rotate` of a one-key site (engine 12): the rotation itself (started with the consent rotate asked for, its row
    // already marked "replacing" in the ledger) revokes the old key ON THE SITE first, leaving every store copy alone
    // (the old key stays in the recovery store until the new one is delivered). Only that: no store is touched here.
    const replaceOk = b.replace === true && b.siteOnly === true && e.status === "retiring" &&
      rot.state === "replacing" &&
      rot.oneKey === true && valueKnownOf(e) && ["yours", "team", undefined].includes(e.owner);
    // The yes for this one key from the CLI: typed at a real terminal after the card, or (answered_by "flag") the
    // --yes the user's own agent gave for them with no terminal (decided 2026-12-20, docs/invariants.md "Human in the
    // loop"). Only the CLI token reaches this route (server.ts isCli: no Origin), so a page, a content script, a recipe
    // or the extension can never set it. Honoured for a key `discover` found and Keystand never held.
    const ttyYes = b.terminal_yes === true && isFoundKey(e);
    let gate = finishOk || replaceOk
      ? { allow: true, status: "ok" as const, reason: null, need: null, message: "rotation finish" }
      : revokeGate(e, {
        ...ctx,
        approved: (approvedClick || ttyYes) && driver === "agent", // a popup click, or a person's typed yes (found keys)
        bySetting: !!bySetting && !ttyYes,
      });
    const flags = keyFlags(e);
    const blast = {
      deletes: (e.pointers ?? []).filter((p: Obj) => fl.registry[p.store]?.caps.delete).map((p: Obj) => p.store),
      breaks,
    };
    if (gate.already) {
      return [200, {
        ...result("ok", { entry: e, site: e.site, action: "revoked", notes: [gate.message] }),
        reason: null,
        already: true,
        key: flags,
      }];
    }
    if (!gate.allow && gate.need === "approval" && b.approve !== false) {
      // revoke_approval (docs/settings.md) may stand in for the popup click; the row checks below are unchanged
      const card = isFoundKey(e) ? foundKeyCard(e) : null; // name, the site's mask, last used, the warning
      const ok = await gatedApprove(h, {
        kind: "revoke",
        site: e.site,
        title: card?.title ?? `Revoke ${e.label || e.id} on ${e.site}${e.hint ? ` (${e.hint})` : ""}`,
        detail: (card?.detail ?? gate.message) + (breaks.length ? `. Will break: ${breaks.join(", ")}` : ""),
      }, {
        setting: "revoke_approval",
        trusted: (m) => revokeTrusted(e, m),
        profile: revokeProfile(h, e),
        cwd: typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null,
        // a terminal yes can only ever stand in for the popup on a key Keystand made and still knows
        pw: valueKnownOf(e) && await browserIsPlaywright(h.o.home, typeof b.cwd === "string" ? b.cwd : null),
        terminalYes: b.terminal_yes === true,
        answeredBy: answeredBy(b),
      });
      if (!ok.ok && ok.terminal) {
        return [200, {
          ...result("needs_human", {
            entry: e,
            site: e.site,
            error: `not approved: ${ok.why}`,
            human: human(
              "This revoke needs a yes: ask the user, then run it again with --yes and no terminal, or run it " +
                "at a terminal and type yes",
              `keystand revoke ${e.id} --yes`,
            ),
          }),
          reason: "needs-terminal",
          key: flags,
          blast,
        }];
      }
      if (ok.ok) {
        gate = revokeGate(e, { ...ctx, approved: true, bySetting: !!ok.by });
        if (ok.by) bySetting = ok.by;
        if (ok.answer && !ttyYes) await fl.addEvent(e.id, ...answerEvent("revoke", ok.answer)).catch(() => {});
      } else {
        return [200, {
          ...result("needs_human", {
            entry: e,
            site: e.site,
            error: `not approved: ${ok.why}`,
            human: human(
              `Approve revoking ${e.label || e.id} (${e.site}) in the Keystand popup, or run it in a terminal`,
            ),
          }),
          reason: ok.why.includes("no answer")
            ? "approval_timeout"
            : ok.why.includes("denied")
            ? "denied"
            : "no_extension",
          key: flags,
          blast,
        }];
      }
    }
    if (!gate.allow) {
      return [200, {
        ...result(gate.status === "error" ? "error" : "needs_human", {
          entry: e,
          site: e.site,
          error: gate.message,
          human: human(gate.message, gate.need?.startsWith("typed:") ? `keystand revoke ${e.id}` : undefined),
        }),
        reason: gate.reason,
        need: gate.need,
        key: flags,
        blast,
      }];
    }
    if (!["active", "retiring", "orphan", "expired", "invalid"].includes(e.status)) {
      return [200, {
        ...result("error", { entry: e, site: e.site, error: `key is ${e.status}, not active` }),
        reason: "status",
      }];
    }
    if (bySetting) { // docs/settings.md: an approval a setting gave goes in the key's history and the output
      await fl.addEvent(e.id, "revoke approved by setting", `(${bySetting})`).catch(() => {});
    }
    if (ttyYes) {
      const [kind, detail] = answerEvent("revoke", answeredBy(b));
      await fl.addEvent(e.id, kind, `${detail} (a key Keystand did not make)`.trim()).catch(() => {});
    }
    const named = typeof b.profile === "string" && b.profile ? b.profile : null; // revoke --profile
    // The one "are you sure" (docs/revoke-simple.md), asked only when the best row is a low-probability match: answered by a
    // person at a terminal (sure_by person), by --sure (flag), or by a trusted revoke_approval setting. A popup click or
    // plain --yes is the revoke's own consent, not this answer. Nothing else: no nonce, no terminal-only gate.
    const sure: string | null = b.sure === true
      ? (b.sure_by === "person" ? "person" : "flag")
      : bySetting
      ? "setting"
      : null;
    const out = await revokeOnSite(
      h,
      fl,
      e,
      typeof b.cwd === "string" ? b.cwd : null,
      flags,
      blast,
      replaceOk,
      named,
      sure,
    );
    if (bySetting) out[1].approval = `revoke approved by setting (${bySetting})`;
    return out;
  } finally {
    closeFlow(fl);
  }
}

/** The history event for a yes that stood in for the popup: typed at the terminal, or --yes with no terminal (the user
 * or the agent the user is driving, decided 2026-12-20). Never recorded as a person's click. */
export function answerEvent(what: "mint" | "revoke", by: "terminal" | "flag"): [string, string] {
  return by === "flag"
    ? [`${what} approved by --yes`, "(no terminal: the user or their agent for them)"]
    : [`${what} approved at the terminal`, ""];
}

/** The Chrome profile a key's revoke job is sent to: the one that made the key, while it is connected (else the
 * routing decides). The revoke_approval that governs the revoke is this profile's (docs/settings.md: computed for the
 * profile that runs the job), and its popup is where the Approve card shows. */
export function revokeProfile(h: Helper, e: Obj): string | null {
  return typeof e?.profile === "string" && h.connected().includes(e.profile) ? e.profile : null;
}

/** The row-scoped revoke job and the cleanup (the gate has already passed). */
export async function revokeOnSite(
  h: Helper,
  fl: Flow,
  e: Obj,
  cwd: string | null,
  flags: Obj = keyFlags(e),
  blast: Obj = {},
  siteOnly = false,
  named: string | null = null,
  sure: string | null = null,
): Promise<Res> {
  const tr: { v: unknown; why?: string } = { v: null };
  const out = withTrace(await revokeOnSiteRun(h, fl, e, cwd, flags, blast, tr, siteOnly, named, sure), tr.v);
  // why the site part stopped, as one fixed code (src/core/revoke_why.ts): for the logs, read by nothing. A key the helper
  // proved revoked (the immediate check answered 401 after our one press: proof "check"; or the request / the list) did not
  // stop on the site, whatever the runner said before that proof: a store copy left behind (partial) is no "proof-unclear".
  const revokedOnSite = out[1] && typeof out[1] === "object" && !Array.isArray(out[1]) &&
    (((out[1] as Obj).action === "revoked" || (out[1] as Obj).action === "revoked-on-site") &&
      ["check", "request", "list", "list-response"].includes(String((out[1] as Obj).proof ?? "")));
  if (
    tr.why && !revokedOnSite && out[1] && typeof out[1] === "object" && !Array.isArray(out[1]) &&
    (out[1] as Obj).status !== "ok"
  ) {
    (out[1] as Obj).why = tr.why;
  }
  return out;
}

/** The one-slot words the revoke job may carry (recipe revoke.slot, on since 1.1.5), or null. Only on the Playwright browser,
 * only fixed words, only for a stored key whose recipe check is on a baked check host, and only when that check answers 2xx
 * right now (`check` is called with the key only then; only its yes/no is used). */
export async function revokeSlotFor(
  recipe: Obj | null | undefined,
  secret: { revealStr(): string } | null,
  pwBrowser: boolean,
  check: (recipe: Obj, key: string) => Promise<boolean | null | undefined>,
): Promise<string | null> {
  const w = recipe?.revoke?.slot;
  if (!pwBrowser || typeof w !== "string" || !/^[A-Za-z][A-Za-z ()-]{1,38}$/.test(w)) return null;
  if (!secret || !recipe?.check || !checkHostBaked(recipe.check.url)) return null;
  if ((await check(recipe, secret.revealStr())) === true) return w;
  return null;
}

async function revokeOnSiteRun(
  h: Helper,
  fl: Flow,
  e: Obj,
  cwd: string | null,
  flags: Obj,
  blast: Obj,
  tr: { v: unknown; why?: string },
  siteOnly = false,
  named: string | null = null,
  sure: string | null = null,
): Promise<Res> {
  const [recipe, meta] = await resolveRecipe(e.site, { ...h.o.places, warn: () => {} });
  const sr = e.siteRecord ?? {};
  const secret = !sr.siteKeyId && e.sha256 ? await fl.readKey(e.id) : null;
  // the paired browser decides who runs the job (docs/browser-backend.md); both engines find the row with the simple finder
  // (docs/revoke-simple.md: src/core/rowfind.ts, mirrored in extension/engine.js)
  const pwBrowser = await browserIsPlaywright(h.o.home, cwd && isAbsolute(cwd) ? cwd : null);
  const [rargs, need, prob] = revokeJobArgs(e, recipe ?? {}, secret ? secret.revealStr() : null, true);
  if (rargs && sure) rargs.sure = true;
  // One-slot revoke (recipe revoke.slot, on since 1.1.5, Playwright only; docs/invariants.md "Navigator engine features"):
  // the row words of the site's one key of that kind (no name or usable mask is shown). The finder's `slot` tool may point
  // at that row ONLY when the stored key answers its check on a baked check host 2xx right now: one key per slot, and ours
  // is live, so the slot holds ours. The recipe alone never sets it (anything the recipe put under revoke.slot is dropped
  // first). `slot` is no clear tool: the pick always asks once (a typed yes, --sure, or revoke_approval trusted_own/trusted).
  if (rargs) delete rargs.slot;
  if (rargs) {
    const slot = await revokeSlotFor(recipe, secret, pwBrowser, (r, k) => checkKey(r, k, h.o.fetchFn, false));
    if (slot) rargs.slot = slot;
  }
  if (prob) {
    return [200, {
      ...result("error", { entry: e, site: e.site, error: prob }),
      reason: "no_row_identity",
      key: flags,
    }];
  }
  let want = revokeProfile(h, e);
  let pwProfile: string | null = null;
  if (pwBrowser) {
    // --profile names the Chrome for a record that doesn't say; for one that does, it can only agree
    const p = await pwProfileFor(await readBrowser(h.o.home), {
      named,
      made: typeof e.profile === "string" ? e.profile : null,
    });
    if ("error" in p) return [409, { error: p.error, kind: "profile" }];
    pwProfile = p.profile;
  }
  if (!pwBrowser) {
    // the extension runs goneStatus, openVia (17), inlineConfirm, overlayConfirm and expire (18), rowOpen + after, panel and
    // method "auto" (19) and emailConfirm (21): docs/extension-parity.md. extRevokeNeed tells an older one to update.
    const rt = await h.route(want, e.site, null);
    if (rt.error) return [409, { error: rt.error, kind: rt.kind, profiles: rt.candidates }];
    want = rt.target;
    // goneStatus / openVia run in an extension only from engine 17 (docs/extension-parity.md): an older one refuses
    // goneStatus by name and opens keysPage without pressing openVia, so it is told to update instead
    const eerr = h.engineError(want, Math.max(need!, extRevokeNeed(recipe?.revoke)));
    if (eerr) return [409, { error: eerr }];
  }
  // A revoke that is an expiry is proved by the key itself, so the proof runs here (the runner never gets the key):
  // the key must answer 2xx before anything is pressed and 401 twice in a row afterwards. No key, no press.
  let keyStatus: (() => Promise<number | null>) | null = null;
  if (rargs!.expire) {
    const held = secret ?? (e.sha256 ? await fl.readKey(e.id) : null);
    const url = String(recipe?.check?.url ?? "");
    const cannot = !held
      ? "no readable copy of this key"
      : !checkHostBaked(url)
      ? "the recipe's check can't run in the helper"
      : (await h.blockedFor(e.site, { recipe: recipe! }))
      ? `${e.site} is blocked`
      : null;
    if (!cannot) {
      keyStatus = async () => {
        let status: number | null = null;
        const f = h.o.fetchFn ?? fetch;
        await recipeCheck(
          recipe!,
          held!.revealStr(),
          (async (u: string | URL | Request, i?: RequestInit) => {
            const res = await f(u, i);
            status = res.status;
            return res;
          }) as typeof fetch,
        );
        return status;
      };
    }
    const before = keyStatus ? await keyStatus() : null;
    if (before === null || before < 200 || before > 299) {
      return [200, {
        ...result("error", {
          entry: e,
          site: e.site,
          error: `this site has no delete, only an expiry, which is proved by the key itself: ${
            cannot ?? "the key does not check as working now"
          }. Nothing was clicked`,
        }),
        reason: "site_failed",
        key: flags,
      }];
    }
  }
  // the site's own key shape: masked in the rows the revoke tab reads (engine 12), never in what comes back
  const keyRegex = await keyRegexFor(h, e.site, recipe).catch(() => null);
  const r = pwBrowser
    ? await pwRevoke(h.o.home, { ...rargs, site: e.site }, {
      // a delete that ends with an emailed confirmation reads mail for longer, and only as the person's settings allow
      seconds: rargs!.emailConfirm ? 360 : 240,
      profile: pwProfile,
      site: e.site,
      spawn: h.o.pwSpawn,
      ...(rargs!.emailConfirm
        ? {
          policy: await jobPolicy(h.o.home, cwd && isAbsolute(cwd) ? cwd : null, null, false) as unknown as Record<
            string,
            unknown
          >,
        }
        : {}),
    })
    : await h.dispatch(
      "revoke",
      {
        ...rargs,
        ...(keyRegex ? { keyRegex } : {}),
        recipeMeta: meta,
        // a delete that ends with an emailed confirmation: the mail readers the person's settings open (email_codes for
        // a code, magic_links for a link), as the Playwright job carries them; nothing else of the policy
        ...(rargs!.emailConfirm ? { mail: await revokeMailFor(h.o.home, cwd) } : {}),
      },
      {
        profile: want,
        site: e.site,
        minEngine: need!,
        seconds: rargs!.emailConfirm ? 360 : 120,
      },
    );
  tr.v = r.trace ?? null;
  if (isRevokeWhy(r.errorInfo?.why ?? r.data?.why)) tr.why = r.errorInfo?.why ?? r.data?.why;
  const kind0 = r.errorInfo?.kind as string | undefined;
  if (r.error && ["confirm-match", "match-tie", "match-none"].includes(kind0 ?? "")) {
    // Nothing was pressed. A low-probability best row asks once ("are you sure"); a tie lists the candidates for
    // `keystand match <id> --pick`; no row on a list that did not load stops.
    if (kind0 === "match-none" && !siteOnly && deadByCheck(e)) {
      // The one case where no row was pressed or even seen: the list never loaded, and the site's own check has said
      // twice that this key is dead. Closed as revoked, stored copies cleared by the same marker+id rule. No deletion claim.
      const note = "the site's own check says this key is dead; the row was not seen (list did not load)";
      await fl.addEvent(e.id, "revoke closed", note).catch(() => {});
      const proj1 = cwd ? await Project.at(fl.cfg, { start: cwd }) : new Project();
      const [deleted1, pending1] = await fl.cleanup(e.id, proj1);
      return [200, {
        ...result(pending1.length ? "partial" : "ok", {
          action: "closed-dead",
          site: e.site,
          entry: e,
          delivered: deleted1,
          pending: pending1,
          notes: [note],
          human: pending1.length
            ? human(`${pending1[0].store}: ${pending1[0].fix || pending1[0].message}`, "keystand sync")
            : null,
        }),
        reason: null,
        matchedBy: "dead-check",
        confirmed: "none",
        key: { ...flags, status: "revoked" },
        blast,
      }];
    }
    const f = r.errorInfo?.found;
    if (f) {
      await fl.addEvent(e.id, "revoke row not chosen", `${kind0}: ${(f.tools ?? []).join("+")} (${f.score})`).catch(
        () => {},
      );
    }
    const ask = kind0 === "confirm-match";
    return [200, {
      ...result("needs_human", {
        entry: e,
        site: e.site,
        error: ask
          ? "the best row on the site is only a low-probability match for this key. Are you sure? Nothing was deleted"
          : kind0 === "match-tie"
          ? "several rows on the site match this key equally well. Nothing was deleted"
          : /did not load|still loading|masked/i.test(String(r.error ?? ""))
          ? "could not load the keys list on the site, so no row was looked at. Nothing was deleted"
          : "no row on the site looks like this key; the keys list was drawn, but nothing was matched. Nothing was deleted",
        human: ask
          ? human("Answer the one question: are you sure this row is the key", `keystand revoke ${e.id} --yes --sure`)
          : human("Pick the row yourself, in a terminal", `keystand match ${e.id} --pick`),
      }),
      reason: ask ? "confirm_match" : kind0 === "match-tie" ? "match_tie" : "match_none",
      ...(f ? { found: f } : {}),
      ...(Array.isArray(r.errorInfo?.candidates) ? { candidates: r.errorInfo.candidates } : {}),
      key: flags,
      blast,
    }];
  }
  if (r.error) {
    return [200, {
      ...result(
        r.errorInfo?.kind === "needs-login" || r.errorInfo?.kind === "native-prompt" ||
          r.errorInfo?.kind === "wrong-key"
          ? "needs_human"
          : "error",
        {
          entry: e,
          site: e.site,
          error: r.error,
          notes: failureHints(e.site, r.errorInfo ?? null),
          human: r.errorInfo?.kind === "needs-login"
            ? human(loginHuman(e.site, r.error), `keystand revoke ${e.id} --yes`)
            : r.errorInfo?.kind === "native-prompt"
            ? human(nativePromptHuman(e.site, r.errorInfo), `keystand revoke ${e.id} --yes`)
            : null,
        },
      ),
      reason: r.errorInfo?.kind === "wrong-key"
        ? "wrong_key"
        : r.errorInfo?.kind === "needs-login"
        ? "signed_out"
        : r.errorInfo?.kind === "native-prompt"
        ? "native_prompt"
        : "site_failed",
      errorInfo: r.errorInfo ?? null,
      key: flags,
    }];
  }
  const d = r.data ?? {};
  // the simple finder chose the row (docs/revoke-simple.md): what it used goes in the key's history and the answer. The
  // ledger's display and row text are only two of its tools, so no equality is demanded of them here.
  const found = d.found ?? null;
  const confirmed = found && !found.clear ? (sure === "person" ? "person" : sure ? "flag" : "none") : "none";
  const foundMark = found
    ? `matched by ${(found.tools ?? []).join("+") || "finder"} (score ${found.score}${
      found.clear ? "" : `, low probability, confirmed: ${confirmed}`
    })`
    : null;
  if (foundMark) await fl.addEvent(e.id, "revoke row chosen", foundMark).catch(() => {});
  if (d.alreadyGone === true) {
    // the keys list loaded and no row looks like our key: it is gone from the site (deleted there, by hand or by another
    // run). Recorded as revoked with that note; the stored copies are cleared by the same marker+id rule as any revoke.
    // Security review 2026-12-21 M2: the stored key is checked first when it can be. Still working (2xx) is not gone:
    // nothing is deleted anywhere. Gone only by the list's own JSON answer (list-response, read in the page) and no
    // check to agree: kept, could not verify (a later `keystand check` seeing 401 settles it).
    let gck: boolean | null = null;
    try {
      const held = secret ?? (e.sha256 ? await fl.readKey(e.id) : null);
      if (held && recipe?.check) {
        const parts = e.idPart ? await fl.partsFor(e) : null;
        const gctx = { ...checkCtxOf(e), ...(parts ? { parts } : {}) };
        const gv = await h.verdictFor(recipe, held.revealStr(), e.site, gctx);
        gck = gv[0];
      }
    } catch { /* no clear answer */ }
    const byList = d.by === "list-response" || d.matchedBy === "list-response";
    if (gck === true || (gck === null && byList)) {
      const still = gck === true;
      await fl.addEvent(e.id, "revoke proof", still ? "not-found-but-still-valid" : "not-found-unverified").catch(
        () => {},
      );
      if (still) {
        return [200, {
          ...result("error", {
            entry: e,
            site: e.site,
            error:
              "no row of our key on the site's list, but the stored key still works, so it is NOT revoked; nothing was deleted from the stores",
          }),
          reason: "key_still_valid",
          proof: "check",
          key: flags,
          blast,
        }];
      }
      return [200, {
        ...result("partial", {
          entry: e,
          site: e.site,
          action: "revoked-unverified",
          notes: [
            "the site's list answer did not name our key, but nothing else proves it is gone: the stored copies are kept",
          ],
          human: human("Run the check: an invalid key means it is gone", `keystand check ${e.id}`),
        }),
        reason: "could_not_verify",
        proof: "unverified",
        key: flags,
        blast,
      }];
    }
    await fl.addEvent(e.id, "revoke row chosen", "not found on the site, assumed already deleted").catch(() => {});
    if (siteOnly) {
      return [200, {
        ...result("ok", { action: "revoked-on-site", site: e.site, entry: e, delivered: [], pending: [] }),
        reason: null,
        alreadyGone: true,
        key: flags,
        blast,
      }];
    }
    const proj0 = cwd ? await Project.at(fl.cfg, { start: cwd }) : new Project();
    const [deleted0, pending0] = await fl.cleanup(e.id, proj0);
    return [200, {
      ...result(pending0.length ? "partial" : "ok", {
        action: "revoked",
        site: e.site,
        entry: e,
        delivered: deleted0,
        pending: pending0,
        notes: ["not found on the site, assumed already deleted"],
        human: pending0.length
          ? human(`${pending0[0].store}: ${pending0[0].fix || pending0[0].message}`, "keystand sync")
          : null,
      }),
      reason: null,
      alreadyGone: true,
      matchedBy: "not found on the site, assumed already deleted",
      confirmed: "none",
      key: { ...flags, status: "revoked" },
      blast,
    }];
  }
  // The proof (docs/revoke-simple.md, decided 2026-12-18): the confirm press's own request (the runner's `proof`), then an
  // immediate check of the stored key, then the reloaded list (the runner's too). A key that still checks valid is a
  // failure: never retried, never deleted from the stores. Only the unverified fallback waits for a later check.
  let afterRecheck = false;
  let proofHow: string | null = d.revoked === true || d.unverified === true ? String(d.proof ?? "list") : null;
  if ((d.revoked === true || d.unverified === true) && !keyStatus && !d.expireSet) {
    let ck: boolean | null = null;
    let rechecked = false;
    // the immediate check; if it says "still works" (the press went through, the dialog closed, but the site may answer 2xx
    // for a few seconds more), ask again after each wait in RECHECK_DELAYS_MS. Only the check repeats, nothing is pressed.
    for (let i = 0;; i++) {
      ck = null;
      try {
        const held = secret ?? (e.sha256 ? await fl.readKey(e.id) : null);
        if (held && recipe?.check) {
          // a two-part key is asked with both parts, read from the stores before any stored copy is deleted
          const parts = e.idPart ? await fl.partsFor(e) : null;
          ck =
            (await h.verdictFor(recipe, held.revealStr(), e.site, { ...checkCtxOf(e), ...(parts ? { parts } : {}) }))[
              0
            ];
        }
      } catch { /* no clear answer */ }
      // a delete waiting on its emailed confirmation still works for now: that is not a lag to wait out
      // revoke.checkLag (since 1.1.8; Kong Konnect answers a deleted key 2xx for about 6 minutes): the recipe's own
      // seconds, 30 to 600, stretch the waits (every LAG_STEP_MS after the usual ones); only the check repeats
      const delays = recheckDelays(recipe);
      if (ck !== true || i >= delays.length || d.emailPending === true) break;
      rechecked = true;
      await (h.o.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms))))(delays[i]);
    }
    if (d.emailPending === true && ck !== false) {
      // The site finishes this delete only after an emailed confirmation (revoke.emailConfirm) and it was not acted on
      // (no mail in time, mail closed by the settings, a link that was refused). Pressed once, never retried; nothing
      // local is deleted and the ledger is untouched. A key that already answers 401 falls through: revoked, by the check.
      await fl.addEvent(e.id, "revoke proof", "email-confirm-pending").catch(() => {});
      return [200, {
        ...result("partial", {
          entry: e,
          site: e.site,
          action: "revoked-unverified",
          notes: [
            "the delete was pressed on the site, which finishes it only after an emailed confirmation: not confirmed yet",
          ],
          human: human(
            "Open the site's confirmation email and confirm the delete, then run the check: an invalid key means it worked",
            `keystand check ${e.id}`,
          ),
        }),
        reason: "email_confirm_pending",
        proof: "unverified",
        ...(found ? { found, matchedBy: foundMark, confirmed } : {}),
        key: flags,
        blast,
      }];
    }
    const dec = rechecked && ck === false
      ? { done: true, failure: false, proof: "check" as const }
      : decideProof({ revoked: d.revoked === true, proof: d.proof }, ck);
    proofHow = dec.proof;
    afterRecheck = rechecked && ck === false;
    await fl.addEvent(
      e.id,
      "revoke proof",
      dec.failure
        ? `check: the key still works${rechecked ? " after rechecks" : ""}`
        : rechecked && ck === false
        ? "check: after recheck"
        : dec.proof,
    ).catch(() => {});
    if (dec.failure) {
      return [200, {
        ...result("error", {
          entry: e,
          site: e.site,
          error:
            "the delete was pressed on the site, but the key still works, so it is NOT revoked; nothing was deleted from the stores and nothing was retried",
        }),
        reason: "key_still_valid",
        proof: "check",
        key: flags,
        blast,
      }];
    }
    d.revoked = dec.done;
    d.unverified = !dec.done;
  }
  if (d.unverified === true) {
    // the delete was pressed and confirmed; the list never loaded again. Not a failure of the delete: nothing local is
    // deleted and the ledger is untouched; `keystand check` (key invalid) settles it.
    return [200, {
      ...result("partial", {
        entry: e,
        site: e.site,
        action: "revoked-unverified",
        notes: [
          "the delete was confirmed on the site but the keys list did not load again to prove it: could not verify",
        ],
        human: human("Run the check: an invalid key means the delete worked", `keystand check ${e.id}`),
      }),
      reason: "could_not_verify",
      proof: "unverified",
      ...(found ? { found, matchedBy: foundMark, confirmed } : {}),
      key: flags,
      blast,
    }];
  }
  if (keyStatus) {
    // the runner's word is never enough for an expiry: only the key answering 401 twice counts
    d.revoked = d.expireSet === true &&
      await expiredProof(keyStatus, h.o.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms))));
    if (!d.revoked) {
      return [200, {
        ...result("error", {
          entry: e,
          site: e.site,
          error:
            "the expiry was confirmed on the site, but the key has not answered 401 twice, so it is not proven revoked; nothing deleted",
        }),
        reason: "not_confirmed",
        display: d.display ?? null,
        key: flags,
      }];
    }
  }
  if (!d.revoked) {
    return [200, {
      ...result("error", {
        entry: e,
        site: e.site,
        error: "the row didn't go away after the revoke click; nothing deleted",
      }),
      reason: "not_confirmed",
      display: d.display ?? null,
      key: flags,
    }];
  }
  if (!pwBrowser) { // the row is gone on the site: nothing here may stop the cleanup or the answer
    await h.learnSite(e.site, h.runProfile(want), e.account, "signed-in", "mint").catch(() =>
      h.log(`${e.site}: the signed-in state wasn't recorded`)
    );
  }
  if (siteOnly) {
    // a one-key rotation's first step: the row is gone on the site; every store copy stays (the old key is kept in the
    // recovery store until the new one is delivered; rotate cleans up after)
    return [200, {
      ...result("ok", { action: "revoked-on-site", site: e.site, entry: e, delivered: [], pending: [] }),
      reason: null,
      display: d.display ?? null,
      key: flags,
      blast,
    }];
  }
  const proj = cwd ? await Project.at(fl.cfg, { start: cwd }) : new Project();
  const [deleted, pending] = await fl.cleanup(e.id, proj);
  const res = result(pending.length ? "partial" : "ok", {
    action: "revoked",
    site: e.site,
    entry: e,
    delivered: deleted,
    pending,
    ...(afterRecheck ? { notes: ["the key answered 401 after recheck"] } : {}),
    human: pending.length
      ? human(`${pending[0].store}: ${pending[0].fix || pending[0].message}`, "keystand sync")
      : null,
  });
  return [200, {
    ...res,
    reason: null,
    display: d.display ?? null,
    key: { ...flags, status: "revoked" },
    blast,
    ...(proofHow ? { proof: proofHow } : {}),
    ...(found ? { found, matchedBy: foundMark, score: found.score, confirmed } : {}),
  }];
}

// ---------------------------------------------------------------- match
function rowFindArgs(recipe: Obj, label: string | null): Obj {
  const b = Array.isArray(recipe.revoke?.rowButton) && recipe.revoke.rowButton.length === 1
    ? recipe.revoke.rowButton[0]
    : recipe.revoke?.rowButton;
  const s = recipe.revoke?.rowButtonSelector;
  const out: Obj = {
    ...(typeof b === "string" && b ? { rowButton: b } : {}),
    ...(typeof s === "string" && s ? { rowButtonSelector: s } : {}),
  };
  return label && Object.keys(out).length ? { label, ...out } : {};
}

export async function matchRoute(h: Helper, b: Obj): Promise<Res> {
  const fl = await flowFor(h.o.home, { places: h.o.places, fetchFn: h.o.fetchFn });
  try {
    if (typeof b.cwd === "string") fl.here = await Project.at(fl.cfg, { start: b.cwd }).catch(() => null);
    const all = await fl.ledger.load();
    const pend = labels.pendingRow(all, b.id);
    if (pend) {
      const pa = labels.pendingAnswer(all, pend, "match");
      return [409, { error: pa.error, kind: pa.reason, human: pa.human, candidates: pa.candidates }];
    }
    const [e, why, hits] = labels.resolveId(all, String(b.id ?? "-"));
    if (!e) {
      return [hits.length > 1 ? 409 : 404, {
        error: why ?? "no such id",
        candidates: hits.length > 1 ? hits.map(labels.candidate) : [],
      }];
    }
    const [recipe] = await resolveRecipe(e.site, { ...h.o.places, warn: () => {} });
    const secret = await fl.readKey(e.id);
    const key = secret ? secret.revealStr() : null;
    const listUrl = key ? listUrlOf(e.siteRecord?.listUrl, recipe, key) : null;
    if (!key || !recipe || !(listUrl || recipe.keysPage)) {
      return [400, { error: "need a readable copy of the key (keystand where) and a keysPage in the recipe" }];
    }
    // the profile that made the key, while it is connected (as revoke does): with several Chrome profiles signed in
    // to the site, routing by site alone could read another profile's keys page and find none of ours
    // the paired browser decides (docs/browser-backend.md): with Playwright the list is read through its own runner
    const pwBrowser = await browserIsPlaywright(
      h.o.home,
      typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null,
    );
    const pwp = pwBrowser
      ? await pwProfileFor(await readBrowser(h.o.home), {
        named: typeof b.profile === "string" && b.profile ? b.profile : null,
        made: typeof e.profile === "string" ? e.profile : null,
      })
      : { profile: null };
    if ("error" in pwp) return [409, { error: pwp.error, kind: "profile" }];
    const rt = pwBrowser ? { target: null, error: null } as const : await h.route(revokeProfile(h, e), e.site, null);
    if (rt.error) return [409, { error: rt.error, kind: (rt as any).kind, profiles: (rt as any).candidates }];
    const keyRegex = await keyRegexFor(h, e.site, recipe).catch(() => null);
    const r = pwBrowser
      ? await pwRows(h.o.home, {
        url: listUrl ?? recipe.keysPage,
        domains: Array.isArray(recipe.domains) ? recipe.domains : [],
        ...(keyRegex ? { keyRe: keyRegex } : {}),
        // never when the ledger pins a site key id: rows read by name carry no ids (a list without ids never proves gone)
        ...(e.siteRecord?.siteKeyId ? {} : rowFindArgs(recipe, labels.siteLabel(e))),
      }, { seconds: 120, profile: pwp.profile, site: e.site, spawn: h.o.pwSpawn })
      : await h.dispatch("keyrows", {
        url: listUrl ?? recipe.keysPage,
        recipe,
        ...(keyRegex ? { keyRegex } : {}),
      }, {
        profile: rt.target,
        site: e.site,
        seconds: 120,
      });
    if (r.error) return [502, { error: r.error }];
    if (r.data?.status !== "ok") {
      return [409, { error: `the keys page didn't load (${r.data?.status ?? "?"}); sign in` }];
    }
    const rows: Obj[] = scrubKey(r.data.rows ?? [], key);
    const prefix = recipePrefix(recipe);
    let known = e.siteRecord?.siteKeyId ?? null;
    let row: Obj | null = null, how: [string, string] = ["", ""], rowMatch: string | null = null;
    if (known) {
      row = rows.find((x) => siteId(x as any) === known) ?? null;
      how = row ? ["site-key-id", e.siteRecord.confidence] : ["site-key-id-missing", "gone"];
      // a missing id alone never means gone (src/core/rows.ts provenGone): the list must carry site ids at all (Kong
      // Konnect's rows carry none: its live key was read as gone, 2026-12-27), show no row with our mask or our name;
      // otherwise our name and mask decide, as for a key with no id
      if (!row && !provenGone(rows as any, known, e.siteRecord?.display ?? null, key, labels.siteLabel(e))) {
        known = null;
      }
    }
    if (!known) {
      const name = labels.siteLabel(e);
      rowMatch = renderRowText(recipe.revoke?.rowText, name, key);
      [row, how] = matchRows(rows as any, key, prefix, name, rowMatch) as any;
    }
    // a row pinned at creation by the site's id shown as text: the same id and our name in exactly one row; the
    // confidence stays what it was (never upgraded)
    const tid = e.siteRecord?.rowBy === "textId" && typeof e.siteRecord.textId === "string"
      ? e.siteRecord.textId
      : null;
    const nm = labels.siteLabel(e);
    if (!row && tid && nm) {
      const hit = rows.filter((x) =>
        Array.isArray(x.textIds) && x.textIds.includes(tid) && String(x.text ?? "").includes(nm)
      );
      if (hit.length === 1) [row, how] = [hit[0], ["text-id+name", e.siteRecord.confidence]];
    }
    // an id:secret key (the brief's keyFormat.pair, fal): exactly one row shows a piece (6+ characters) of our key's
    // public id half, the site's own key id: strong, as a mask with 6+ visible characters fitting one row
    let pairTid: string | null = null;
    if (!row) {
      const hit = pairIdRow(rows, key, await briefPairSep(h, e.site));
      if (hit) [row, how, pairTid] = [hit[0], ["pair-id", "strong"], hit[1]];
    }
    let rec: Obj | null = null;
    if (row) {
      rec = siteRecord(row, how[0], how[1], { rows, key, rowMatch: how[0] === "label+key-suffix" ? rowMatch : null });
      if (known) rec.matchedBy = e.siteRecord.matchedBy + " + site-key-id";
      if (how[0] === "text-id+name" && !rec.rowBy) Object.assign(rec, { textId: tid, rowBy: "textId" });
      // a revoke by it still needs our key's name in that one row (revokeIdentity: rowBy textId needs a label)
      if (how[0] === "pair-id" && !rec.rowBy && pairTid) Object.assign(rec, { textId: pairTid, rowBy: "textId" });
      if (listUrl) rec.listUrl = listUrl;
      await fl.ledger.update(e.id, (x) => {
        x.siteRecord = rec;
        // our row is on the site: an earlier "revoked-on-site" (only match writes it) was wrong, the key is active again
        if (x.status === "revoked-on-site") x.status = "active";
      });
    } else if (how[1] === "gone") {
      // a record that doesn't say which Chrome made it, read in one of several: a list without the row proves nothing
      if (pwBrowser && typeof e.profile !== "string" && pwPairings(await readBrowser(h.o.home)).length > 1) {
        return [409, {
          error: "this key isn't in that Chrome's list, and its record doesn't say which Chrome made it, so nothing " +
            "was changed. If another paired Chrome made it: keystand match <id> --profile <email>",
          kind: "profile",
        }];
      }
      await fl.ledger.update(e.id, (x) => {
        x.status = "revoked-on-site";
      });
    }
    // the simple finder's view of the same rows (docs/revoke-simple.md): the tools that point at each row and what a
    // revoke would do. Metadata only; recorded in the key's history. `keystand match` shows it.
    const ev = rows.map((r, index) => ({ index, pieces: [String(r.text ?? "")], display: r.display ?? null }));
    const dec = decide(ev, finderKnown(e));
    const finder = dec.action === "pick"
      ? {
        action: dec.clear ? "delete" : "ask",
        tools: dec.pick.tools,
        score: dec.pick.score,
        row: scrubKey(rows[dec.pick.index]?.text ?? null, key),
      }
      : dec.action === "tie"
      ? { action: "tie", candidates: dec.candidates.map((c) => scrubKey(rows[c.index]?.text ?? null, key)) }
      : { action: "none" };
    if (dec.action === "pick") {
      await fl.addEvent(
        e.id,
        "match scored by similarity",
        `${finder.action}: ${dec.pick.tools.join("+")} (${dec.pick.score})`,
      )
        .catch(() => {});
    }
    return [200, {
      ok: true,
      data: {
        finder,
        rows: rows.length,
        matchedBy: how[0],
        confidence: how[1],
        rowBy: rec?.rowBy ?? null,
        row: row ? { display: row.display ?? null, text: row.text ?? null, siteKeyId: siteId(row as any) } : null,
      },
    }];
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- Cloudflare account ids from the dashboard
/** The Cloudflare account id(s) the signed-in profile sees, read by the extension from dash.cloudflare.com's URL
 * path and account switcher (a token creator from the "Create additional tokens" template can't list accounts).
 * Public identifiers; validated as 32 lowercase hex here and again where they are recorded. Never a snapshot. */
export async function cloudflareAccountsRoute(h: Helper, b: Obj): Promise<Res> {
  const site = "cloudflare";
  const [recipe] = await resolveRecipe(site, { ...h.o.places, warn: () => {} });
  if (!recipe) return [404, { error: "no recipe for cloudflare" }];
  const acct = typeof b.account === "string" && b.account.length <= 200 ? b.account : null;
  const rt = await h.route(typeof b.profile === "string" ? b.profile : null, site, acct);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind, profiles: rt.candidates }];
  if (!rt.target && !h.connected().length) return [409, { error: "no paired Keystand extension is connected" }];
  const r = await h.dispatch("cfaccounts", { recipe }, { profile: rt.target, site, seconds: 60 });
  if (r.error) return [502, { error: r.error }];
  const st = r.data?.status;
  if (st !== "ok") {
    return [409, {
      error: st === "needs-login" ? "sign in to Cloudflare in Chrome" : `no account id found (${st ?? "?"})`,
    }];
  }
  return [200, { ok: true, profile: rt.target, accounts: cleanAccounts(r.data.accounts) }];
}

// ---------------------------------------------------------------- discover (rows only; the CLI upserts)
/** Read the keys page's rows in the signed-in profile (nothing is clicked). The CLI side turns them into tracked
 * entries (src/cli/lifecycle.ts), so the ledger logic is testable without a browser. */
export async function keyRowsRoute(h: Helper, b: Obj): Promise<Res> {
  const site = String(b.site ?? "");
  if (!pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  const [recipe] = await resolveRecipe(site, { ...h.o.places, warn: () => {} });
  if (!recipe?.keysPage) return [404, { error: `no recipe with a keysPage for ${site}` }];
  const rt = await h.route(typeof b.profile === "string" ? b.profile : null, site, b.account ?? null);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind, profiles: rt.candidates }];
  if (!rt.target && !h.connected().length) return [409, { error: "no paired Keystand extension is connected" }];
  const keyRegex = await keyRegexFor(h, site, recipe).catch(() => null);
  const r = await h.dispatch("keyrows", { url: recipe.keysPage, recipe, ...(keyRegex ? { keyRegex } : {}) }, {
    profile: rt.target,
    site,
    seconds: 120,
  });
  if (r.error) return [502, { error: r.error, errorInfo: r.errorInfo ?? null }];
  return [200, { ok: true, site, profile: rt.target, data: r.data ?? {}, prefix: recipePrefix(recipe) }];
}

/** Check one value against a site's check endpoint (link/replace: the CLI never sends values elsewhere). */
export async function checkValueRoute(h: Helper, b: Obj): Promise<Res> {
  const site = String(b.site ?? "");
  if (!pyMatch(SITE_RE, site)) return [400, { error: "bad site name" }];
  const [recipe] = await resolveRecipe(site, { ...h.o.places, warn: () => {} });
  const [k, why] = validateKey(
    b.key,
    "",
    (await shortKeyRegexFor(h, site, recipe)) ?? await keyRegexFor(h, site, recipe),
  );
  if (!k) return [400, { error: `not a key: ${why}` }];
  return [200, { valid: await checkWith(h, recipe, k, site) }];
}

/** A popup approval for one key and action (rotate of a key Keystand didn't make; lifecycle decision 2). */
export async function approveRoute(h: Helper, b: Obj): Promise<Res> {
  const fl = await flowFor(h.o.home, { places: h.o.places, fetchFn: h.o.fetchFn });
  try {
    const [e] = labels.resolve(await fl.ledger.load(), String(b.id ?? "-"));
    if (!e) return [404, { approved: false, error: "no such key" }];
    const action = ["rotate", "replace", "link", "owner"].includes(b.action) ? b.action : "rotate";
    // revoke_approval trusted (not trusted_own: Keystand didn't make this key) stands in for the popup click
    const ok = await gatedApprove(h, {
      kind: "revoke",
      site: e.site,
      title: `${action[0].toUpperCase()}${action.slice(1)} ${e.label || e.id} on ${e.site}${
        e.hint ? ` (${e.hint})` : ""
      }`,
      detail: "Keystand didn't make this key.",
    }, {
      setting: "revoke_approval",
      trusted: (m) => m === "trusted",
      profile: revokeProfile(h, e),
      cwd: typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null, // a project may tighten it
    });
    if (ok.ok && ok.by) {
      await fl.addEvent(e.id, "revoke approved by setting", `(${ok.by}) ${action}`).catch(() => {});
    }
    return [200, { approved: ok.ok, why: ok.why, ...(ok.by ? { by: ok.by } : {}) }];
  } finally {
    closeFlow(fl);
  }
}

// ---------------------------------------------------------------- learn test: create -> check -> revoke
/** Revoke one test key's row (pinned by its display, or our label + key suffix) with the recipe's revoke steps. */
export async function revokeTestRow(
  h: Helper,
  site: string,
  recipe: Obj,
  meta: Obj | null,
  profile: string | null,
  ident: { display?: string; rowText?: string },
  label: string | null = null,
): Promise<Obj> {
  const how: Obj = {};
  for (const [k, v] of Object.entries(recipe.revoke ?? {})) {
    if (!["rowText", "confirmType", "note", "notes", "docs"].includes(k)) how[k] = v;
  }
  // as revoke_job_args: the key's name for the engine's dialog checks, and a typed confirmation filled here
  const extra: Obj = { name: label || null };
  const ct = recipe.revoke?.confirmType;
  if (ct !== undefined && ct !== null) {
    if (typeof ct !== "string" || !CONFIRM_TYPE_RE.test(ct)) {
      return { status: "error", error: "recipe's revoke.confirmType isn't valid" };
    }
    const val = ct === "{label}" || ct === "{siteLabel}" ? label : ct;
    if (!val) return { status: "error", error: `revoke needs the key's name typed (${ct}) and it isn't known` };
    extra.confirmValue = val;
  }
  const r = await h.dispatch("revoke", {
    url: recipe.keysPage,
    ...how,
    ...ident,
    ...extra,
    domains: Array.isArray(recipe.domains) ? recipe.domains : [],
    recipeMeta: meta,
  }, { profile, site, minEngine: Math.max(jobMinEngine(recipe), 4), seconds: 120 });
  if (r.error) return { status: "error", error: String(r.error), errorInfo: r.errorInfo ?? null };
  const d = r.data ?? {};
  if (ident.display && d.display !== ident.display) {
    return { status: "error", error: `clicked row shows ${d.display}, expected ${ident.display}` };
  }
  return d.revoked
    ? { status: "ok", display: d.display ?? null }
    : { status: "error", error: "the row didn't go away" };
}

/** The test key a learn run made, when `learn test` couldn't revoke it on the site (no revoke steps, the row can't be
 * pinned, or the revoke failed): taken out of the extension's memory (job `learn-take`; the key travels only to this
 * helper on 127.0.0.1, as readkey's does) and delivered through the normal path, fl.recordNew to the recovery store
 * (Keychain / secret-tool): a ledger row, so it is tracked like every key Keystand made, listed, and revocable later
 * (`keystand revoke <id>` once the recipe can, or `keystand forget <id> --revoked-by-hand` with a proof after the human
 * deletes the row). Without a recovery store it is left in the extension (30 minutes) and the human is told. The
 * agent never sees the key; the answer carries the ledger id only. */
export async function trackLearnKey(
  h: Helper,
  site: string,
  recipe: Obj,
  profile: string | null,
): Promise<Obj> {
  let fl: Flow;
  try {
    fl = await flowFor(h.o.home, { places: h.o.places, fetchFn: h.o.fetchFn });
  } catch (x) {
    if (x instanceof ConfigError) return { status: "error", error: `~/.keystand/config.json: ${x.message}` };
    throw x;
  }
  try {
    const to = fl.cfg.recovery();
    if (!to) {
      return {
        status: "untracked",
        why: "no recovery store (the Keychain is off), so the test key can't be tracked; it stays in the extension " +
          "for 30 minutes and then is gone",
      };
    }
    const r = await h.dispatch("learn-take", { site }, { profile, site, seconds: 20 });
    const key = typeof r.key === "string" ? r.key.trim() : "";
    delete r.key;
    if (r.error || !key) return { status: "error", error: r.error ? String(r.error) : "no test key held" };
    const proj = await Project.at(fl.cfg, { envFile: null });
    const pl = await fl.plan(site, to, proj);
    const varName = envvarOk(recipe?.envVar) ? recipe.envVar : `${site.toUpperCase().replaceAll("-", "_")}_API_KEY`;
    const rk = (Array.isArray(recipe?.steps) ? recipe.steps : []).find((x: Obj) => isStep(x, "readKey"));
    const prefix = typeof rk?.parameters?.prefix === "string" ? rk.parameters.prefix : "";
    const res = await fl.recordNew(site, new Secret(key), pl, proj, varName, { profile, prefix, source: "learn" });
    return {
      status: ["ok", "partial"].includes(res.status) ? "tracked" : "error",
      key_id: res.key_id ?? null,
      store: to,
      ...(res.status === "needs_human" || res.status === "error"
        ? { error: res.human?.action ?? res.error ?? null }
        : {}),
    };
  } catch (x) {
    if (x instanceof ConfigError || x instanceof InvalidIdent || x instanceof StoreError) {
      return { status: "error", error: (x as Error).message };
    }
    throw x;
  } finally {
    closeFlow(fl);
  }
}

/** `learn test <site> --full`: mint with the learned recipe (the key stays in this process only, never stored),
 * check it, revoke it on the site by its row. Nothing is written to the ledger or any store. */
export async function learnTestFull(
  h: Helper,
  site: string,
  recipe: Obj,
  meta: Obj | null,
  profile: string | null,
): Promise<Obj> {
  const label = labels.defaultLabel("learntest");
  const out: Obj = { schema: "keystand.learntest/2", site, label, create: null, check: null, revoke: null };
  const keyRegex = await keyRegexFor(h, site, recipe);
  h.inflightMint++;
  let r: Obj;
  try {
    r = await h.dispatch(
      "get",
      { site, recipe, recipeMeta: meta, label, keyRegex },
      {
        profile,
        site,
        minEngine: jobNeed(recipe, keyRegex),
        seconds: 360,
      },
    );
  } finally {
    h.inflightMint--;
  }
  if (r.error || typeof r.key !== "string") {
    out.create = { status: "error", error: String(r.error ?? "no key came back"), errorInfo: r.errorInfo ?? null };
    out.status = "error";
    return out;
  }
  let key: string | null = r.key;
  r.key = null;
  const [k, why] = validateKey(key, recipePrefix(recipe), keyRegex);
  out.create = { status: k ? "ok" : "error", keyLength: key.length, prefixOk: !!k, ...(why ? { why } : {}) };
  out.check = { valid: k ? await checkWith(h, recipe, key, site) : null };
  const news = (Array.isArray(r.newRows) ? r.newRows : []).filter((x: any) => x && typeof x === "object");
  const fit = news.filter((x: Obj) => x.display && maskFits(x.display, key!));
  let ident: { display?: string; rowText?: string } | null = null;
  const after = Array.isArray(r.rowDisplays) ? r.rowDisplays.filter((x: any) => typeof x === "string") : [];
  // the creation diff (a "before" list was seen), or: the one new row's display is the only one on the page that
  // fits this key (the rowBy "display" rule)
  if (fit.length === 1 && (r.sawBefore || after.filter((x: string) => maskFits(x, key!)).length === 1)) {
    ident = { display: fit[0].display };
  }
  if (!ident) {
    const rm = renderRowText(recipe.revoke?.rowText, label, key);
    const hit = rm ? news.filter((x: Obj) => rowTextIs(x.text, rm, label)) : [];
    if (rm && hit.length === 1) ident = { rowText: rm };
  }
  key = null;
  if (!recipe.revoke || !recipe.keysPage) {
    out.revoke = {
      status: "needs_human",
      human: human(`Delete the test key Keystand just made on ${site} by hand (the recipe has no revoke steps)`),
    };
  } else if (!ident) {
    out.revoke = {
      status: "needs_human",
      human: human(
        `Delete the test key Keystand just made on ${site} by hand: its row couldn't be pinned (${news.length} new rows)`,
      ),
    };
  } else out.revoke = await revokeTestRow(h, site, recipe, meta, profile, ident, label);
  out.status = out.create.status === "ok" && out.check.valid !== false && out.revoke.status === "ok"
    ? "ok"
    : out.revoke.status === "needs_human" && out.create.status === "ok"
    ? "needs_human"
    : "error";
  return out;
}

/** CLI only (as every /p4 route): the "does Chrome answer?" check of `keystand pair playwright`. */
export async function pwPingRoute(h: Helper, b: Obj): Promise<Res> {
  const profile = String(b.profile ?? "");
  if (!/^(Default|Profile \d{1,3})$/.test(profile)) return [400, { error: "bad profile" }];
  const dir = b.chromeDir ?? null;
  if (dir !== null && !(typeof dir === "string" && isAbsolute(dir))) return [400, { error: "bad chromeDir" }];
  const token = b.token == null ? null : parsePwToken(String(b.token));
  if (b.token != null && !token) return [400, { error: "bad token" }];
  return [200, { ok: await pwPing({ profile, chromeDir: dir, token }, h.o.home) }];
}

export const P4_ROUTES: Record<string, (h: Helper, b: Obj) => Promise<Res>> = {
  "/p4/get": getRoute,
  "/p4/revoke": revokeRoute,
  "/p4/match": matchRoute,
  "/p4/keyrows": keyRowsRoute,
  "/p4/cloudflare-accounts": cloudflareAccountsRoute,
  "/p4/checkvalue": checkValueRoute,
  "/p4/pwping": pwPingRoute,
  "/p4/approve": approveRoute,
  "/p4/manual-open": manualOpenRoute,
};
export const _forTests = { join };

/** The history a failed run leaves on its pending row: its account and terms/consent events (core/signin.ts history),
 * the sign-in routine's own "signin" lines left out (those belong to a key's history only when the key exists). */
export function failedRunHistory(events: unknown, site: string, domains: string[]): [string, string][] {
  return signinHistory(events, site, domains).filter(([kind]) => kind !== "signin");
}

/** Whether a failed run may have made a key (its pending row stays an "interrupted mint" for `doctor`): not a sign-in
 * or off-domain stop, and not a step the run reported before the create step (the extension's own pastMint rule). An
 * error with no step (a timeout) may have, so it stays flagged. */
export function mayHaveMinted(info: { kind?: unknown; step?: unknown } | null, mintAt: number): boolean {
  if (info?.kind === "needs-login" || info?.kind === "off-domain") return false;
  return !(Number.isInteger(info?.step) && mintAt >= 0 && (info!.step as number) < mintAt);
}

/** The mail readers an extension revoke with `revoke.emailConfirm` may use: the person's settings, nothing else. */
async function revokeMailFor(
  home: string,
  cwd: string | null | undefined,
): Promise<{ codes: boolean; links: boolean }> {
  const p = await jobPolicy(home, cwd && isAbsolute(cwd) ? cwd : null, null, false) as unknown as Record<
    string,
    unknown
  >;
  return { codes: p?.email_codes === true, links: p?.magic_links === true };
}
