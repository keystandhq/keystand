// Anonymous usage events (docs/telemetry.md; the Deno build only). One event per command from the ACTIONS allowlist,
// each field validated against src/core/telemetry_schema.ts, sent as the command finishes, however it finishes (an
// error, a timeout, a Ctrl-C). Fire-and-forget: a short timeout, no retry, a failure only drops the event. Nothing is
// sent before the first-run notice was shown. ~/.keystand/telemetry.json (0600) holds what that takes locally: the
// install date (never sent), whether the notice was shown, today's first failures and the last event sent.
//
// Off when the `anonymous_telemetry` setting is off (keystand settings; a project's .keystand.json may turn it off),
// when KEYSTAND_TELEMETRY=0 or DO_NOT_TRACK=1 (env can only turn it off; the test scripts set both), when Keystand's
// folder is under the system temp folder (a test's throwaway home), and when a config file is broken (fails
// closed). When off nothing is recorded, written or sent. The endpoint is baked in: no env var or config redirects it;
// tests inject a transport (setTransportForTests). Nothing here may throw into a command: every entry point catches.
import * as fs from "./fs.ts";
import * as DL from "./devlog.ts";
import { isRevokeWhy, whyOfHelper } from "./revoke_why.ts";
import { join } from "./path.ts";
import { deps as latestDeps } from "./latest.ts";
import { denoEnv, env, type EnvGet } from "./compat.ts";
import * as P from "./policy.ts";
import * as S from "./telemetry_schema.ts";
import { officialBundles, type Places, resolveRecipe } from "./resolve.ts";

export const FILE = "telemetry.json";
export const BROWSER_FILE = join("next", "browser.json");
export const DAY_MS = 86_400_000;
/** A command waits at most this long for its event to leave, after its own output is printed. */
export const SEND_TIMEOUT_MS = 1_200;
/** ...and a command stopped with Ctrl-C waits at most this long before it exits. */
export const STOP_TIMEOUT_MS = 500;
/** The part that doesn't depend on the telemetry setting (src/core/latest.ts). */
export const COUNTED = "we count which recipes are requested, even with telemetry off, and we keep what you search " +
  "for (no IP or ID with either)";
export const NOTICE = "Keystand sends an anonymous usage event when a command finishes (command name, official " +
  "site name, outcome, kinds of page seen, timings; no keys, accounts, URLs, IP or any ID). " +
  "See exactly what: keystand telemetry show. Turn off: keystand settings set anonymous_telemetry off. " +
  `Separately, ${COUNTED}.`;
/** Said once, before a get, tour or search, to someone who wasn't shown NOTICE (telemetry off, or an older notice). */
export const COUNT_NOTICE = `Keystand: ${COUNTED}. Details: keystand telemetry status`;
async function countNotice(c: Ctx, on: boolean): Promise<void> {
  const p = join(c.home, "notices.json");
  const read = async (): Promise<Obj> => await fs.exists(p) ? JSON.parse(await fs.readText(p)) : {};
  if ((await read()).recipe_count) return;
  const mark = async () => {
    await fs.mkdirp(c.home, 0o700);
    await fs.writeAtomic0600(p, JSON.stringify({ ...await read(), recipe_count: true }, null, 2) + "\n");
  };
  if (on && !(await loadState(c.home, c.now ?? Date.now())).notified) return await mark(); // NOTICE is about to say it
  latestDeps.before = async () => {
    delete latestDeps.before;
    if ((await read()).recipe_count) return;
    (c.warn ?? console.error)(COUNT_NOTICE);
    await mark();
  };
}

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

export interface State {
  format: 1;
  installed: number; // ms, local only: install_age is computed from it; never sent
  lastSent: number; // ms: events an older version queued go at lastSent + a day
  notified: boolean; // the first-run notice was shown
  firstKey: boolean; // the first-ever delivered key was already reported
  queue: S.Event[]; // only what an older version queued for its daily batch; nothing is added
  activeDay: string | null; // the day this install last sent to ENDPOINT itself (the Worker counts those); local only
  failed: { day: string; seen: string[] }; // which sites already had their first failure today (`first`); local only
  last: S.Event | null; // the last event sent, for `keystand telemetry show`
}

// ---------------------------------------------------------------- on or off

const OFF_WORDS = ["0", "off", "false", "no"];
/** Whether the environment forces telemetry off, and which variable did. Env can only turn it off. */
export function envOff(get: EnvGet = denoEnv): string | null {
  const k = env("TELEMETRY", undefined, get);
  if (k !== undefined && OFF_WORDS.includes(k.trim().toLowerCase())) return "KEYSTAND_TELEMETRY=0";
  const d = get("DO_NOT_TRACK");
  if (d !== undefined && !["", "0", "false", "no"].includes(d.trim().toLowerCase())) return "DO_NOT_TRACK=1";
  return null;
}

// A home under the system's temp folder is a throwaway one: a test, a test script's CLI or a scratch run made it (each
// test builds a fresh temp HOME, and every one of them counted as a new install). No person's install lives there.
// Fixed roots only, no env var: TMPDIR can be anything, and this rule may only ever turn telemetry off.
const TEMP_ROOTS = [
  "/tmp",
  "/private/tmp",
  "/var/tmp",
  "/private/var/tmp",
  "/var/folders", // macOS: every user's TMPDIR (/var/folders/xx/yyyy/T/) and the caches beside it
  "/private/var/folders",
  "/dev/shm",
];
let tempHomesOn = false;
/** Tests only: telemetry in a temp home behaves as in a real one. While on, nothing goes to the real endpoint: only to
 * a transport the test set (setTransportForTests), else nowhere. */
export function allowTempHomeForTests(on: boolean): void {
  tempHomesOn = on;
}

/** Whether `home` (Keystand's folder) is under the system temp folder (macOS, Linux, or Windows' %TEMP%). */
export function inTempDir(home: string): boolean {
  const p = home.replaceAll("\\", "/").replace(/\/+/g, "/");
  if (TEMP_ROOTS.some((r) => p === r || p.startsWith(r + "/"))) return true;
  // Windows: C:\Users\<name>\AppData\Local\Temp\... and C:\Windows\Temp\...
  return /^[a-z]:\/(users\/[^/]+\/appdata\/local\/temp|windows\/temp)(\/|$)/i.test(p);
}

export interface Status {
  on: boolean;
  why: string;
}

async function readJson(path: string): Promise<unknown> {
  if (!(await fs.exists(path))) return undefined;
  return JSON.parse(await fs.readText(path)); // a broken file throws: the caller fails closed
}

/** On or off, and why: the env first (it can only turn it off), then the setting (global config, then the project,
 * which can only turn it off). A broken config fails closed. */
export async function status(home: string, projectPolicy: unknown, get: EnvGet = denoEnv): Promise<Status> {
  const e = envOff(get);
  if (e) return { on: false, why: `${e} is set` };
  if (!tempHomesOn && inTempDir(home)) {
    return { on: false, why: "Keystand's folder is in the system temp folder (a test or scratch home), so it is off" };
  }
  let cfg: unknown;
  try {
    cfg = await readJson(join(home, "config.json"));
    if (cfg !== undefined && (typeof cfg !== "object" || cfg === null || Array.isArray(cfg))) throw new Error();
    const [vals, src] = P.effective((cfg as Obj | undefined)?.policy, projectPolicy);
    const where = src.anonymous_telemetry;
    return vals.anonymous_telemetry
      ? { on: true, why: where === "default" ? "on by default (setting anonymous_telemetry)" : `on (${where})` }
      : { on: false, why: `setting anonymous_telemetry is off (${where})` };
  } catch {
    return { on: false, why: "a settings file is broken, so it is off (keystand settings shows why)" };
  }
}

// ---------------------------------------------------------------- the local file

function fresh(now: number): State {
  return {
    format: 1,
    installed: now,
    lastSent: now,
    notified: false,
    firstKey: false,
    queue: [],
    activeDay: null,
    failed: { day: S.dayOf(now), seen: [] },
    last: null,
  };
}

/** The state, repaired: anything malformed is replaced (a bad event is dropped, a bad date is reset). An event an
 * older version queued is brought up to date the way the Worker would (S.cleanEvent: no run id, the day only, the
 * release version, a site outside `official` as "other"). */
export async function loadState(
  home: string,
  now: number,
  official: ReadonlySet<string> = S.OFFICIAL_SITES,
): Promise<State> {
  let d: Obj;
  try {
    d = JSON.parse(await fs.readText(join(home, FILE)));
  } catch {
    return fresh(now);
  }
  if (typeof d !== "object" || d === null || Array.isArray(d)) return fresh(now);
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= now + DAY_MS;
  const installed = num(d.installed) ? d.installed : now;
  const day = (v: unknown): v is string => typeof v === "string" && S.DAY_RE.test(v);
  const seen: unknown = d.failed?.seen;
  const last = d.last ? S.cleanEvent(d.last, official) as S.Event : null;
  return {
    format: 1,
    installed,
    lastSent: num(d.lastSent) ? d.lastSent : installed,
    notified: d.notified === true,
    firstKey: d.firstKey === true,
    // an event queued by an older version has no run-detail fields: they are read as empty (S.cleanEvent)
    queue: Array.isArray(d.queue)
      ? d.queue.map((e: unknown) => S.cleanEvent(e, official) as S.Event).filter((e) => S.eventProblem(e) === null)
      : [],
    activeDay: day(d.activeDay) ? d.activeDay : null,
    failed: day(d.failed?.day) && Array.isArray(seen)
      ? { day: d.failed.day, seen: seen.filter((x): x is string => typeof x === "string").slice(0, 500) }
      : { day: S.dayOf(now), seen: [] },
    last: last !== null && S.eventProblem(last) === null ? last : null,
  };
}

async function saveState(home: string, st: State): Promise<void> {
  await fs.writeAtomic0600(join(home, FILE), JSON.stringify(st, null, 1) + "\n");
}

async function locked<T>(home: string, fn: () => Promise<T>): Promise<T> {
  return await fs.withLock(join(home, FILE + ".lock"), fn);
}

// ---------------------------------------------------------------- what one command did

export interface Notes {
  site: string | null;
  step: string | null;
  store: string | null;
  kind: string | null;
  delivered: boolean; // a key minted and delivered (first_key)
  trace: S.Trace | null; // a browser run's page kinds, route, stop reason, timings and counts (S.cleanTrace)
  failedStep?: number | null; // the recipe step a failed run stopped at
  keyId?: string | null; // the result's ledger id: the maintainers' dev log only (devlog.ts), never in an event
  proof?: string | null; // what proved a delete (request, check, list, unverified): the dev log only
  why?: string | null; // why a revoke stopped (revoke_why.ts, a closed list): the maintainers' dev log only
}
let cur: { action: string; notes: Notes } | null = null;

/** Start a command's event (an action outside the allowlist records nothing). */
export function begin(command: string): void {
  cur = (S.ACTIONS as readonly string[]).includes(command)
    ? { action: command, notes: { site: null, step: null, store: null, kind: null, delivered: false, trace: null } }
    : null;
}

/** Tests only: what the running command has noted so far. */
export const notesForTests = (): Notes | null => cur && { ...cur.notes };

/** Whether this command records an event. */
export const active = (): boolean => cur !== null;

/** What the command learned. Every value is coerced to the allowlists here; anything else is dropped. */
export function note(
  o: Partial<
    {
      site: unknown;
      step: unknown;
      failedStep: unknown;
      store: unknown;
      kind: unknown;
      delivered: boolean;
      trace: unknown;
    }
  >,
) {
  if (!cur) return;
  const n = cur.notes;
  if (Number.isInteger(o.failedStep) && (o.failedStep as number) >= 0) {
    n.failedStep = Math.min(o.failedStep as number, S.MAX_STEPS);
  }
  // the slug for now; finish() keeps it only when it names an official site (else "other")
  if (o.site !== undefined && o.site !== null && o.site !== "" && n.site === null) {
    n.site = S.siteOk(o.site) ? o.site as string : "other";
  }
  if (typeof o.step === "string" && (S.STEPS as readonly string[]).includes(o.step)) n.step = o.step;
  if (typeof o.store === "string" && n.store === null) n.store = storeType(o.store);
  if (o.kind !== undefined && o.kind !== null) {
    n.kind = typeof o.kind === "string" && (S.KINDS as readonly string[]).includes(o.kind) ? o.kind : "other";
  }
  if (o.delivered) n.delivered = true;
  if (o.trace !== undefined) n.trace = S.cleanTrace(o.trace) ?? n.trace;
}

/** The sites an event may name: the binary's copy of sites/registry.json plus the names in the verified official
 * recipe set (feed cache or bundled snapshot). Never the user's own recipes: a private site is "other". */
export async function officialSites(places?: Places | null): Promise<ReadonlySet<string>> {
  const out = new Set(S.OFFICIAL_SITES);
  try {
    if (places) {
      for (const [, b] of await officialBundles({ ...places, warn: () => {} })) {
        for (const k of Object.keys(b?.recipes ?? {})) if (S.siteOk(k)) out.add(k);
      }
    }
  } catch { /* the registry alone */ }
  return out;
}

/** A store name -> its type (stores are built-in adapters named by type), or null. */
export function storeType(name: string): string | null {
  return (S.STORES as readonly string[]).includes(name) ? name : null;
}

const RESULT_STEPS: Record<string, string> = {
  minted: "mint",
  reused: "reuse",
  adopted: "adopt",
  revoked: "revoke",
  synced: "sync",
  rotated: "rotate",
  imported: "import",
  copied: "copy",
};

/** A needs_human or error result with no run error: its fixed `reason` or `action` as a kind (S.KINDS). */
export const WHY_KINDS: Record<string, string> = {
  // revoke and rotate reasons
  ambiguous: "ambiguous",
  confirm_match: "confirm-row",
  match_tie: "ambiguous",
  match_none: "not_found",
  not_found: "not_found",
  needs_confirmation: "needs-confirmation",
  confirm_row: "confirm-row",
  declined: "denied",
  denied: "denied",
  helper_down: "helper-down",
  no_extension: "no-extension",
  engine: "engine",
  site_failed: "site-failed",
  signed_out: "needs-login",
  native_prompt: "native-prompt",
  no_row_identity: "no-row-identity",
  not_confirmed: "not-confirmed",
  status: "key-status",
  key_still_valid: "key-status",
  could_not_verify: "not-confirmed",
  email_confirm_pending: "not-confirmed",
  revoke_unsupported: "unsupported",
  no_delete_regenerate_only: "unsupported",
  needs_playwright: "engine",
  wrong_key: "confirm-mismatch",
  approval_timeout: "needs-approval",
  needs_approval: "needs-approval",
  in_use: "needs-approval",
  unknown_usage: "needs-approval",
  "needs-terminal": "needs-terminal",
  blocked: "blocked",
  locked_store: "locked",
  // store status reasons (get's store_not_ready)
  locked: "locked",
  timeout: "timeout",
  no_safety_net: "not_ready",
  not_configured: "not_ready",
  // get actions
  label_taken: "label-taken",
  store_not_ready: "not_ready",
  name_taken: "conflict",
  mint_needed: "mint-needed",
  minting_elsewhere: "minting-elsewhere",
  manual: "step-failed",
  "needs-login": "needs-login",
  "native-prompt": "native-prompt",
  // get before setup: no consent yet, or consent but no Chrome paired (src/helper/phase4.ts)
  no_consent: "consent",
  consent_renew: "consent",
  not_paired: "not-paired",
};
const why = (v: unknown): string | null => typeof v === "string" && Object.hasOwn(WHY_KINDS, v) ? WHY_KINDS[v] : null;

/** Notes from a keystand.result/1 (its action, site, delivered/pending stores and error kinds; never its text). */
export function noteResult(res: unknown): void {
  try {
    if (!cur || typeof res !== "object" || res === null) return;
    const r = res as Obj;
    const step = RESULT_STEPS[r.action];
    note({ site: r.site ?? undefined, step });
    const delivered = Array.isArray(r.delivered) ? r.delivered : [];
    const pending = Array.isArray(r.pending) ? r.pending : [];
    for (const d of [...delivered, ...pending]) {
      if (d && typeof d.store === "string") note({ store: d.store });
    }
    if (r.status === "partial" && !step) note({ step: "deliver" });
    if (pending.length && typeof pending[0]?.kind === "string") note({ kind: pending[0].kind });
    if (r.errorInfo && typeof r.errorInfo.kind === "string") {
      note({ kind: r.errorInfo.kind, failedStep: r.errorInfo.step });
    }
    if (cur.notes.kind === null && (r.status === "needs_human" || r.status === "error")) {
      note({
        kind: why(r.reason) ?? why(r.action) ??
          (typeof r.reason === "string" && r.reason !== "" ? "unmapped-reason" : null),
      });
    }
    if (step === "mint" && delivered.length && (r.status === "ok" || r.status === "partial")) note({ delivered: true });
    if (typeof r.key_id === "string") cur.notes.keyId = r.key_id;
    // why a revoke stopped: the runner's code, else the code for the helper's own reason; and what proved a delete
    if (isRevokeWhy(r.why)) cur.notes.why = r.why;
    else if (r.status !== "ok" && whyOfHelper(r.reason)) cur.notes.why = whyOfHelper(r.reason);
    if (["request", "check", "list", "unverified"].includes(r.proof)) cur.notes.proof = r.proof;
  } catch { /* telemetry never breaks a command */ }
}

// ---------------------------------------------------------------- recording and sending

export const outcomeOf = (code: number): string =>
  code === 0 ? "ok" : code === 2 ? "needs_human" : code === 3 ? "partial" : "error";

export function osName(os: string = Deno.build.os): string | null {
  return os === "darwin" ? "macos" : os === "linux" ? "linux" : os === "windows" ? "windows" : null;
}

/** The browser family the helper saw the paired extension in (next/browser.json), or "none". */
export async function browser(home: string): Promise<string> {
  try {
    const d = JSON.parse(await fs.readText(join(home, BROWSER_FILE)));
    return (S.BROWSERS as readonly string[]).includes(d?.browser) ? d.browser : "none";
  } catch {
    return "none";
  }
}

/** The helper records the extension's browser family (from its User-Agent; one word, nothing else). */
export async function saveBrowser(home: string, userAgent: string | null): Promise<void> {
  try {
    const fam = S.browserFamily(userAgent);
    if ((await browser(home)) === fam) return;
    await fs.writeAtomic0600(join(home, BROWSER_FILE), JSON.stringify({ browser: fam }) + "\n");
  } catch { /* best effort */ }
}

export interface Ctx {
  home: string;
  version: string;
  projectPolicy?: unknown;
  places?: Places | null; // where the verified official recipe set is (officialSites); none: the registry alone
  official?: ReadonlySet<string>; // tests: the official site names, instead of officialSites(places)
  now?: number;
  env?: EnvGet;
  os?: string;
  warn?: (s: string) => void;
  stopping?: boolean; // the command is being stopped: a shorter send, and no daily batch
}

/** The event for this command (validated), or null. */
export function buildEvent(
  action: string,
  notes: Notes,
  o: {
    code: number;
    ms: number;
    now: number;
    version: string;
    os: string | null;
    browser: string;
    installed: number;
    test?: boolean;
    recipe?: string | null;
  },
  firstKey: boolean,
  official: ReadonlySet<string> = S.OFFICIAL_SITES,
): S.Event | null {
  const version = S.releaseVersion(o.version);
  if (!o.os || !version) return null;
  // a command the person backed out of isn't a success, whatever it exited with
  const outcome = notes.kind === "cancelled" && o.code === 0 ? "needs_human" : outcomeOf(o.code);
  // a get, revoke or rotate that didn't go through always says why, if only "other"
  const stopped = ["get", "revoke", "rotate"].includes(action) && (outcome === "needs_human" || outcome === "error");
  const e: S.Event = {
    ts: S.dayOf(o.now),
    action,
    step: notes.step,
    outcome,
    kind: notes.kind ?? (stopped ? "other" : null),
    site: S.siteName(notes.site, official),
    store: notes.store,
    duration: S.durationBucket(o.ms),
    version,
    os: o.os,
    browser: o.browser,
    install_age: S.ageBucket(Math.floor((o.now - o.installed) / DAY_MS)),
    first_key: firstKey,
    pages: notes.trace?.pages ?? [],
    route: notes.trace?.route ?? null,
    stop: notes.trace?.stop ?? null,
    t_run: S.timeBucket(o.ms),
    t_signin: notes.trace?.t_signin ?? null,
    t_mail: notes.trace?.t_mail ?? null,
    t_human: notes.trace?.t_human ?? null,
    steps: notes.trace?.steps ?? null,
    retries: notes.trace?.retries ?? null,
    failed_step: stopped ? notes.failedStep ?? null : null,
    account: action === "get" || action === "signin" ? notes.trace?.account ?? null : null,
    test: o.test === true,
    recipe: S.STATUS_ACTIONS.includes(action) ? o.recipe ?? null : null,
    first: S.STATUS_ACTIONS.includes(action) ? false : null, // finish() sets true on the day's first failure
  };
  if (e.site === null || e.site === "other") e.recipe = null;
  return S.eventProblem(e) === null ? e : null;
}

/** The dev log's `detail` for a revoke: `why=<code>` (src/core/revoke_why.ts, a closed list) when it did not delete,
 * `proof=<what proved it>` when it did. Fixed words only. */
export function revokeDetail(
  action: string,
  outcome: string,
  n: { why?: string | null; proof?: string | null },
): string | null {
  if (action !== "revoke") return n.why ? `why=${n.why}` : null;
  if (outcome === "ok") return n.proof ? `proof=${n.proof}` : n.why ? `why=${n.why}` : null;
  return `why=${n.why ?? "other"}`;
}

/** The maintainers' dev log line for this command (devlog.ts: off unless the global config turns it on; local only,
 * whatever the telemetry setting). A command that names no site or store writes none. */
async function devlogLine(c: Ctx, it: { action: string; notes: Notes }, code: number, ms: number, now: number) {
  const n = it.notes;
  const target = n.site && n.site !== "other" ? n.site : n.store;
  if (!target) return;
  await DL.append(c.home, {
    at: new Date(now).toISOString(),
    source: "cli",
    subject: n.site && n.site !== "other" ? "site" : "store",
    target,
    action: it.action,
    outcome: outcomeOf(code),
    kind: n.kind,
    step: n.step,
    key_id: n.keyId ?? null,
    minted: n.delivered,
    store: n.store,
    ms,
    version: c.version,
    route: n.trace?.route ?? null,
    // the sign-in routine's stop, else (a Playwright run) the screen or budget it ended on: fixed words (DEV_STOPS)
    stop: n.trace?.stop ?? n.trace?.dev_stop ?? null,
    // why a revoke stopped: one fixed code (revoke_why.ts), both delete methods
    // every revoke line carries it: a failure its code ("other" when nothing more is known), a delete what proved it
    ...(revokeDetail(it.action, outcomeOf(code), n) ? { detail: revokeDetail(it.action, outcomeOf(code), n) } : {}),
  });
}

/** The day the official recipe for `site` was last verified, or null: the person's own recipe, a dev one, or none. */
export async function recipeDate(site: string | null, places?: Places | null): Promise<string | null> {
  if (!places || !site || site === "other" || !S.siteOk(site)) return null;
  try {
    const [r, m] = await resolveRecipe(site, { ...places, warn: () => {} });
    if (!r || !m || (m.source !== "feed" && m.source !== "bundled")) return null;
    const at = (r.verified as Obj | undefined)?.at;
    return typeof at === "string" && S.DAY_RE.test(at) ? at : null;
  } catch {
    return null;
  }
}

/** Show the first-run notice before the command starts: its event goes out as it finishes, so the notice (and the off
 * switch in it) comes first. Nothing when off or once shown. Never throws. */
export async function announce(c: Ctx): Promise<void> {
  try {
    if (!cur) return;
    const on = (await status(c.home, c.projectPolicy, c.env)).on;
    await countNotice(c, on).catch(() => {});
    if (!on) return;
    const now = c.now ?? Date.now();
    await locked(c.home, async () => {
      const s = await loadState(c.home, now);
      if (s.notified) return;
      s.notified = true;
      s.lastSent = now;
      (c.warn ?? console.error)(NOTICE);
      await saveState(c.home, s);
    });
  } catch { /* telemetry never breaks a command */ }
}

/** Record the command that just finished (begin() named it) and send its event. Never throws. */
export async function finish(c: Ctx, code: number, ms: number): Promise<void> {
  const it = cur;
  cur = null;
  if (!it) return;
  try {
    const now = c.now ?? Date.now();
    await devlogLine(c, it, code, ms, now);
    const st = await status(c.home, c.projectPolicy, c.env);
    if (!st.on) return;
    const br = await browser(c.home);
    const test = (await DL.settings(c.home)).on; // a maintainer's machine: its dev test log is on
    const official = c.official ?? await officialSites(c.places);
    const statused = S.STATUS_ACTIONS.includes(it.action);
    const recipe = statused ? await recipeDate(it.notes.site, c.places) : null;
    // a teardown may have just removed Keystand's files: send, and write nothing back
    const keep = it.action !== "teardown" || await fs.exists(join(c.home, FILE));
    let out: { batch: S.Batch; now: boolean } | null = null;
    const record = async () => {
      const s = await loadState(c.home, now, official);
      const today = S.dayOf(now);
      const firstKey = it.notes.delivered && !s.firstKey;
      const ev = buildEvent(
        it.action,
        it.notes,
        {
          code,
          ms,
          now,
          version: c.version,
          os: osName(c.os),
          browser: br,
          installed: s.installed,
          test,
          recipe,
        },
        firstKey,
        official,
      );
      if (!ev) return;
      if (!s.notified) {
        if (!keep) return; // the notice was never shown: nothing is sent
        s.notified = true;
        s.lastSent = now;
        (c.warn ?? console.error)(NOTICE);
      }
      if (firstKey) s.firstKey = true;
      if (statused && ev.site !== null && (ev.outcome === "error" || ev.outcome === "needs_human")) {
        if (s.failed.day !== today) s.failed = { day: today, seen: [] };
        const k = `${ev.site}|${S.pageFault(ev) ? "page" : "other"}`;
        if (!s.failed.seen.includes(k)) {
          s.failed.seen.push(k);
          ev.first = true;
        }
      }
      let events = [ev];
      // events an older version queued for its daily batch go with the first send after the day it promised
      if (s.queue.length && now - s.lastSent >= DAY_MS && !c.stopping) {
        events = [...s.queue, ev];
        s.queue = []; // sent once or dropped: never retried
      }
      const batch = batchOf(events);
      if (S.batchProblem(batch) !== null) return;
      // to ENDPOINT once a day (the Worker counts it as one active install), to ENDPOINT + NOW_SUFFIX after that
      out = { batch, now: s.activeDay === today };
      s.activeDay = today;
      s.last = ev;
      if (keep) await saveState(c.home, s);
    };
    if (keep) await locked(c.home, record);
    else await record();
    const o = out as { batch: S.Batch; now: boolean } | null;
    if (o) await send(o.batch, o.now, c.stopping ? STOP_TIMEOUT_MS : SEND_TIMEOUT_MS);
  } catch { /* telemetry never breaks a command */ }
}

let ending: Promise<void> | null = null;
let unwatch: (() => void) | null = null;

/** The end of a command, however it ended: finish() once, and everyone who asks gets the same promise, so whichever
 * of the normal path and a Ctrl-C comes second waits for the send instead of exiting over it. Never throws. */
export function end(ctx: () => Promise<Ctx | null>, code: number, ms: number): Promise<void> {
  if (ending) return ending;
  if (!cur) return Promise.resolve();
  return ending = (async () => {
    try {
      const c = await ctx();
      if (c) await finish(c, code, ms);
    } catch { /* telemetry never breaks a command */ }
  })();
}

/** For a command that is starting: a Ctrl-C (or SIGTERM) sends its event, kind `cancelled`, and then
 * exits with the usual code, within STOP_TIMEOUT_MS and a little. A second Ctrl-C exits at once. Commands that record
 * nothing keep the default handling. */
export function watchStop(ctx: () => Promise<Ctx | null>, started: number, exit: (code: number) => void = Deno.exit) {
  if (!cur || unwatch) return;
  const signals: [Deno.Signal, number][] = Deno.build.os === "windows"
    ? [["SIGINT", 130]]
    : [["SIGINT", 130], ["SIGTERM", 143]];
  let stopped = false;
  const undo: (() => void)[] = [];
  for (const [sig, code] of signals) {
    const h = () => {
      if (stopped) return exit(code);
      stopped = true;
      note({ kind: "cancelled" });
      const sent = end(
        async () => {
          const c = await ctx();
          return c && { ...c, stopping: true };
        },
        code,
        Date.now() - started,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((done) => timer = setTimeout(done, STOP_TIMEOUT_MS + 300));
      Promise.race([sent, late]).finally(() => {
        clearTimeout(timer);
        exit(code);
      });
    };
    try {
      Deno.addSignalListener(sig, h);
      undo.push(() => Deno.removeSignalListener(sig, h));
    } catch { /* no signals here */ }
  }
  unwatch = () => undo.forEach((f) => f());
}

/** After a command's event is dealt with: the default Ctrl-C handling is back (main() runs more than once in tests). */
export function unwatchStop(): void {
  unwatch?.();
  unwatch = null;
  ending = null;
}

export const batchOf = (events: S.Event[]): S.Batch => ({ schema: S.SCHEMA, events: events.slice(-S.MAX_EVENTS) });

/** `now`: not this install's first send of the day (it goes to ENDPOINT + NOW_SUFFIX). */
export type Transport = (body: string, now: boolean, signal: AbortSignal) => Promise<void>;
let testTransport: Transport | null = null;
/** Tests only: where batches go instead of the network (null restores the real one). */
export function setTransportForTests(t: Transport | null): void {
  testTransport = t;
}

const realTransport: Transport = async (body, now, signal) => {
  // only when this process may reach the host (never prompts; a test runner without it sends nothing)
  if (Deno.permissions.querySync({ name: "net", host: S.HOST }).state !== "granted") return;
  const r = await fetch(S.ENDPOINT + (now ? S.NOW_SUFFIX : ""), {
    method: "POST",
    // no version or anything else in the user agent: the Worker reads no header but the content type and length
    headers: { "content-type": "application/json", "user-agent": "keystand" },
    body,
    signal,
  });
  await r.body?.cancel();
};

/** One POST, awaited so the process's exit can't cut it off, and never for longer than `timeout` (the race covers a
 * DNS lookup or connect that doesn't notice the abort). */
async function send(b: S.Batch, now: boolean, timeout: number): Promise<void> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const body = JSON.stringify(b);
    if (body.length > S.MAX_BODY) return;
    const late = new Promise<void>((done) => {
      timer = setTimeout(() => {
        ac.abort();
        done();
      }, timeout);
    });
    // a process that let telemetry run in temp homes (a test) never reaches the network: its own transport or nothing
    const t = testTransport ?? (tempHomesOn ? null : realTransport);
    if (!t) return;
    await Promise.race([t(body, now, ac.signal).catch(() => {}), late]);
  } catch {
    /* fire and forget */
  } finally {
    clearTimeout(timer);
  }
}

/** Turning telemetry off drops what was queued (nothing already queued is sent later). */
export async function dropQueue(home: string): Promise<void> {
  try {
    if (!(await fs.exists(join(home, FILE)))) return;
    await locked(home, async () => {
      const s = await loadState(home, Date.now());
      s.queue = [];
      s.last = null;
      await saveState(home, s);
    });
  } catch { /* best effort */ }
}

/** `keystand telemetry show`: the queue and the exact JSON the next batch would send (null when empty). */
export async function preview(
  home: string,
  now = Date.now(),
  official: ReadonlySet<string> = S.OFFICIAL_SITES,
): Promise<{ queued: S.Event[]; next: string | null; due: number; last: string | null }> {
  const s = await loadState(home, now, official);
  return {
    last: s.last ? JSON.stringify(batchOf([s.last])) : null,
    queued: s.queue,
    next: s.queue.length ? JSON.stringify(batchOf(s.queue)) : null,
    due: s.lastSent + DAY_MS,
  };
}
