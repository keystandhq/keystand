// Anonymous usage events (docs/telemetry.md; the Deno build only). One event per command from the ACTIONS allowlist,
// each field validated against src/core/telemetry_schema.ts before it is queued. Events wait in ~/.keystand/
// telemetry.json (0600, with the local install date, which is never sent) and go out in one batch at most once a day
// (the first a day after install), fire-and-forget: a short timeout, no retry, a failure only drops the batch.
//
// Off when the `anonymous_telemetry` setting is off (keystand settings; a project's .keystand.json may turn it off),
// when KEYSTAND_TELEMETRY=0 or DO_NOT_TRACK=1 (env can only turn it off), and when a config file is broken (fails
// closed). When off nothing is recorded, written or sent. The endpoint is baked in: no env var or config redirects it;
// tests inject a transport (setTransportForTests). Nothing here may throw into a command: every entry point catches.
import * as fs from "./fs.ts";
import * as DL from "./devlog.ts";
import { join } from "./path.ts";
import { denoEnv, env, type EnvGet } from "./compat.ts";
import * as P from "./policy.ts";
import * as S from "./telemetry_schema.ts";
import { officialBundles, type Places } from "./resolve.ts";

export const FILE = "telemetry.json";
export const BROWSER_FILE = join("next", "browser.json");
/** Past this many queued events the queue is dropped (not trimmed): a day's batch never grows without bound. */
export const QUEUE_MAX = 200;
export const DAY_MS = 86_400_000;
export const SEND_TIMEOUT_MS = 2_000;
export const NOTICE =
  "Keystand sends anonymous usage events once a day (command, official site name, outcome, kinds of page seen, " +
  "timings; no keys, accounts, URLs, IP or any ID). " +
  "See exactly what: keystand telemetry show. Turn off: keystand settings set anonymous_telemetry off";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

export interface State {
  format: 1;
  installed: number; // ms, local only: install_age is computed from it; never sent
  lastSent: number; // ms: the next batch goes at lastSent + a day
  notified: boolean; // the first-run notice was shown
  firstKey: boolean; // the first-ever delivered key was already reported
  queue: S.Event[];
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
  return { format: 1, installed: now, lastSent: now, notified: false, firstKey: false, queue: [] };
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
const WHY_KINDS: Record<string, string> = {
  // revoke and rotate reasons
  ambiguous: "ambiguous",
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
      note({ kind: why(r.reason) ?? why(r.action) });
    }
    if (step === "mint" && delivered.length && (r.status === "ok" || r.status === "partial")) note({ delivered: true });
    if (typeof r.key_id === "string") cur.notes.keyId = r.key_id;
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
  },
  firstKey: boolean,
  official: ReadonlySet<string> = S.OFFICIAL_SITES,
): S.Event | null {
  const version = S.releaseVersion(o.version);
  if (!o.os || !version) return null;
  const outcome = outcomeOf(o.code);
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
  };
  return S.eventProblem(e) === null ? e : null;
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
    stop: n.trace?.stop ?? null,
  });
}

/** Record the command that just finished (begin() named it) and send the day's batch if one is due. Never throws. */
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
    let due: S.Batch | null = null;
    await locked(c.home, async () => {
      const s = await loadState(c.home, now, official);
      const first = it.notes.delivered && !s.firstKey;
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
        },
        first,
        official,
      );
      if (ev) {
        if (s.queue.length >= QUEUE_MAX) s.queue = [];
        s.queue.push(ev);
        if (first) s.firstKey = true;
        if (!s.notified) {
          s.notified = true;
          s.lastSent = now; // nothing goes out until a full day after the notice: time to turn it off first
          (c.warn ?? console.error)(NOTICE);
        }
      }
      if (s.queue.length && now - s.lastSent >= DAY_MS) {
        const b = batchOf(s.queue);
        if (S.batchProblem(b) === null) due = b;
        s.queue = []; // sent once or dropped: never retried
        s.lastSent = now;
      }
      await saveState(c.home, s);
    });
    if (due) await send(due);
  } catch { /* telemetry never breaks a command */ }
}

export const batchOf = (events: S.Event[]): S.Batch => ({ schema: S.SCHEMA, events: events.slice(0, S.MAX_EVENTS) });

export type Transport = (body: string) => Promise<void>;
let testTransport: Transport | null = null;
/** Tests only: where batches go instead of the network (null restores the real one). */
export function setTransportForTests(t: Transport | null): void {
  testTransport = t;
}

const realTransport: Transport = async (body) => {
  // only when this process may reach the host (never prompts; a test runner without it sends nothing)
  if (Deno.permissions.querySync({ name: "net", host: S.HOST }).state !== "granted") return;
  const r = await fetch(S.ENDPOINT, {
    method: "POST",
    // no version or anything else in the user agent: the Worker reads no header but the content type and length
    headers: { "content-type": "application/json", "user-agent": "keystand" },
    body,
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  await r.body?.cancel();
};

async function send(b: S.Batch): Promise<void> {
  try {
    const body = JSON.stringify(b);
    if (body.length > S.MAX_BODY) return;
    await (testTransport ?? realTransport)(body);
  } catch { /* fire and forget */ }
}

/** Turning telemetry off drops what was queued (nothing already queued is sent later). */
export async function dropQueue(home: string): Promise<void> {
  try {
    if (!(await fs.exists(join(home, FILE)))) return;
    await locked(home, async () => {
      const s = await loadState(home, Date.now());
      s.queue = [];
      await saveState(home, s);
    });
  } catch { /* best effort */ }
}

/** `keystand telemetry show`: the queue and the exact JSON the next batch would send (null when empty). */
export async function preview(
  home: string,
  now = Date.now(),
  official: ReadonlySet<string> = S.OFFICIAL_SITES,
): Promise<{ queued: S.Event[]; next: string | null; due: number }> {
  const s = await loadState(home, now, official);
  return {
    queued: s.queue,
    next: s.queue.length ? JSON.stringify(batchOf(s.queue)) : null,
    due: s.lastSent + DAY_MS,
  };
}
