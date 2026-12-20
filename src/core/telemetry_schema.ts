// The anonymous usage event (docs/telemetry.md): the one definition both sides use. The CLI (src/core/telemetry.ts)
// validates every event against it before queueing it and every batch before sending; the Worker
// (telemetry/worker/src/receiver.ts) drops unknown fields and out-of-list run details (cleanBatch), then validates every
// batch again and rejects the whole batch on any other bad field. Every field is an allowlisted word, a fixed bucket,
// a small capped count or a strict grammar: nothing free-form can pass (no key, account, email, URL, path, page text,
// label, argument or env var name). There is no install, user, machine, batch or run id. Pure, zero deps (the
// official site list is the binary's own copy of sites/registry.json).
import { REGISTRY_DOMAINS } from "../generated/sites.ts";

export const SCHEMA = "keystand.telemetry/1";
/** The only endpoint. Baked in: no env var or config redirects it (tests inject a transport instead). */
export const HOST = "telemetry.keystand.dev";
export const ENDPOINT = `https://${HOST}/v1/events`;
/** A send that isn't this install's first of the day goes to ENDPOINT + NOW_SUFFIX: the same batch, and the Worker adds
 * no `batches` row for it (those count daily active installs). */
export const NOW_SUFFIX = "/now";
/** At most this many events per batch (the Worker refuses more) and bytes per body. */
export const MAX_EVENTS = 500;
export const MAX_BODY = 256 * 1024;

/** The commands that record an event (the command name only; never its arguments). */
export const ACTIONS = [
  "get",
  "revoke",
  "rotate",
  "signin",
  "sync",
  "init",
  "up",
  "doctor",
  "list",
  "check",
  "import",
  "copy",
  "learn",
  "heal",
  "match",
  "resolve",
  "forget",
  "discover",
  "link",
  "track",
  "replace",
  "identify",
  "adopt",
  "facts",
  "label",
  "perms",
  "where",
  "stores",
  "profiles",
  "info",
  "pair",
  "session",
  "readkey",
  "save",
  "feed",
  "recipe",
  "cloudflare",
  "ledger",
  "add",
  "plan",
  "dry-run",
  "terms",
  "setup",
  "tour",
  "consent",
  "update",
  "settings",
  "start",
  "stop",
  "autostart",
  "teardown",
  "search",
  "sites",
  "recipes",
  "unstick",
] as const;
/** The commands the status page is made from: only their events carry `recipe` and `first`, and only for them does the
 * Worker keep the arrival hour. */
export const STATUS_ACTIONS: readonly string[] = ["get", "revoke", "rotate"];
/** The error codes that mean the site's page didn't match the recipe. Only these count against a site on the status
 * page; a sign-in, a CAPTCHA, an approval or a locked store doesn't. */
export const PAGE_FAULT_KINDS: readonly string[] = [
  "bad-recipe",
  "confirm-mismatch",
  "confirm-unhandled",
  "expect-missing",
  "mint-no-effect",
  "mint-uncertain",
  "no-key",
  "no-mint",
  "no-row-identity",
  "not-confirmed",
  "reveal-failed",
  "selector-miss",
  "step-failed",
];
/** A failure the site's page or our recipe for it could be to blame for (and the sign-in didn't stop for a reason). */
export function pageFault(e: { kind: string | null; stop: string | null }): boolean {
  return e.kind !== null && PAGE_FAULT_KINDS.includes(e.kind) && e.stop === null;
}
/** Where the command ended up (the result's action, mapped). */
export const STEPS = [
  "reuse",
  "adopt",
  "mint",
  "deliver",
  "check",
  "revoke",
  "rotate",
  "sync",
  "signin",
  "import",
  "copy",
  "none",
] as const;
export const OUTCOMES = ["ok", "needs_human", "partial", "error"] as const;
/** The fixed error codes Keystand already uses: the extension's run errors, the helper's job errors and the stores'
 * error kinds. Any other code is recorded as "other". */
export const KINDS = [
  // extension run errors (RunError)
  "ambiguous",
  "bad-recipe",
  "closetabs-refused",
  "confirm-mismatch",
  "confirm-unhandled",
  "expect-missing",
  "fill-refused",
  "gmail-off",
  "key-refused",
  "key-rejected",
  "learn-refused",
  "mint-no-effect",
  "needs-consent",
  "needs-login",
  "native-prompt",
  "no-code",
  "no-email",
  "no-key",
  "no-link",
  "no-mint",
  "no-recipe",
  "no-session",
  "off-domain",
  "off-session",
  "open-refused",
  "perms-refused",
  "refused",
  "reveal-failed",
  "revoke-busy",
  "job-timeout", // the extension gave up on a job that never finished (docs/job-supervision.md)
  "job-aborted", // the helper cancelled a job over the keepalive socket
  "page-timeout", // a page or debugger call did not answer in time
  "revoke-refused",
  "rowclick-refused",
  "save-refused",
  "selector-miss",
  "signin-refused",
  "step-failed",
  "tab-closed",
  "tab-discarded",
  "tab-hidden",
  "tab-navigated-away",
  "wrong-tab",
  "stale-ref",
  "ref-failed",
  "unknown",
  "mint-uncertain",
  "needs-mint",
  "stopped",
  // helper job errors
  "revoke-not-acked",
  "needs-approval",
  "needs-terminal",
  "engine",
  "helper-down",
  "blocked", // the signed block list
  "profile", // no Chrome profile to run in, or several
  "consent", // the person hasn't agreed to automation yet
  "stale-extension",
  "no-extension",
  "not-paired", // set up, but no Chrome paired either way (get reason not_paired)
  "other-extension",
  "no-runner", // Playwright is chosen and its runner can't be started
  "bad-job",
  // why a get, revoke or rotate stopped without a run error (the result's fixed action or reason)
  "label-taken",
  "mint-needed",
  "minting-elsewhere",
  "needs-confirmation",
  "confirm-row",
  "site-failed",
  "no-row-identity",
  "not-confirmed",
  "key-status",
  "unmapped-reason", // a helper reason with no entry in WHY_KINDS (tests/deno/telemetry_why_test.ts keeps none unmapped)
  // store error kinds (src/helper/stores/base.ts KINDS)
  "unavailable",
  "not_ready",
  "locked",
  "denied",
  "not_found",
  "conflict",
  "timeout",
  "invalid",
  "unsupported",
  "unreachable",
  "error",
  // the CLI itself
  "usage",
  "exception", // it threw
  "cancelled", // stopped with Ctrl-C (or a SIGTERM) before it finished
  "other",
] as const;
/** Store types (src/core/stores_table.json "order"; tests/deno/telemetry_test.ts keeps them in step). Never a vault,
 * item, project or path: only the adapter's type. */
export const STORES = [
  "env",
  "keychain",
  "secret-tool",
  "wincred",
  "op",
  "bw",
  "doppler",
  "vault",
  "infisical",
  "aws-sm",
  "gcp-sm",
  "azure-kv",
  "pass",
  "gh-secret",
  "vercel",
  "wrangler",
  "fly",
  "supabase",
  "firebase",
  "railway",
  "render",
  "netlify",
  "latchkey",
  "authsome",
  "onecli",
] as const;
export const DURATIONS = ["<10s", "10-60s", ">60s"] as const;
export const OSES = ["macos", "linux", "windows"] as const;
/** Brave and Arc send Chrome's User-Agent, so they are "chrome"; nothing finer is ever told apart. */
export const BROWSERS = ["chrome", "edge", "other", "none"] as const;
export const INSTALL_AGES = ["0", "1-7", "8-30", "30+"] as const;

// ---------------------------------------------------------------- what kind of pages a run saw (never the page)
/** The kinds of page a browser run (get, revoke, signin) passed through, in order: fixed words the extension picks
 * (extension/trace.js TRACE_PAGES is the same list; tests/deno/telemetry_test.ts keeps them in step). Never a URL,
 * a title or any page text. */
export const PAGE_KINDS = [
  "login", // the site's sign-in page
  "signup", // the site's sign-up page
  "password-form", // a password field nobody filled (the human's)
  "email-code-form", // one field for an emailed code
  "code-boxes", // an emailed code split over one box per digit
  "magic-link-sent", // "we emailed you a sign-in link"
  "provider-chooser", // the Google/GitHub/Microsoft account chooser
  "provider-consent", // the provider's consent or authorize page
  "provider-login", // the provider asking for its own password
  "provider-passkey",
  "provider-2fa", // the provider's phone or authenticator step
  "passkey", // the site's own passkey prompt
  "2fa", // the site's own phone or authenticator step
  "captcha",
  "terms", // a terms checkbox or an updated-terms gate
  "cookie-banner", // declined or closed, never accepted
  "paywall", // payment fields or a plan picker
  "reauth", // "confirm your password" before a key action
  "keys-page", // the site's API keys list
  "create-dialog", // what the create click opened
  "key-revealed", // the new key was read
  "revoke-dialog", // the revoke confirmation
  "popup-opened", // a provider sign-in popup opened
  "popup-blocked", // Chrome blocked that popup
  "popup-adopted", // a popup the person's own click opened, driven by the routine
  "popup-closed",
  "signed-in", // back on the site, signed in
  "off-domain", // the page left the recipe's domains
  "page-error", // the page didn't answer
  "unknown",
] as const;
/** At most this many page kinds per event (the first ones; a repeat of the previous kind isn't added again). */
export const MAX_PAGES = 20;
/** How the run signed in, if it had to. */
export const ROUTES = [
  "sso-google",
  "sso-github",
  "sso-microsoft",
  "sso-other",
  "email-code",
  "magic-link",
  "autofill",
  "none",
] as const;
/** Why the sign-in routine stopped: its fixed reasons (src/core/signin.ts REASONS; a test keeps them in step). */
export const STOPS = [
  "policy",
  "captcha",
  "phone",
  "passkey",
  "authenticator",
  "payment",
  "off-domain",
  "provider-unknown",
  "provider-password",
  "no-profile",
  "chooser-none",
  "chooser-several",
  "consent-not-basic",
  "consent-unknown",
  "no-accept-button",
  "sso-ambiguous",
  "sso-no-effect",
  "email-code-unconfigured",
  "no-code",
  "code-rejected",
  "code-field-unknown",
  "password-empty",
  "password-signup",
  "needs-gesture",
  "no-submit",
  "signup-form",
  "terms-not-signup",
  "age-statement",
  "no-route",
  "page-error",
  "too-many-steps",
  "chooser-no-effect",
  "popup-blocked",
  "popup-closed",
  "gmail-signed-out",
  "no-email",
  "wrong-sender",
  "message-stale",
  "no-link",
  "links-several",
  "link-off-domain",
  "link-not-https",
  "link-rejected",
  "code-sender-ambiguous",
  "signup-refused",
] as const;
/** Why a Playwright run stopped, when it was none of the sign-in routine's STOPS: the screen a new account's run ended on
 * (src/playwright/screen.ts kinds, src/core/layers.ts pages), the pre-create time budget (tools/pw_get.ts), a sign-in
 * chooser met mid-recipe, or the step's own failure word. The maintainers' dev log only (devlog.ts `stop`): never in an
 * anonymous event. */
export const DEV_STOPS = [
  "onboarding",
  "survey",
  "person-question",
  "create-org",
  "welcome",
  "terms",
  "sign-in-chooser",
  "account-picker",
  "password-only",
  "emailed-wait",
  "wall",
  "error",
  "blocked-by-cover",
  "keys-page",
  "create-key-dialog",
  "unknown",
  "login",
  "provider",
  "missing-field",
  "verify-email",
  "budget",
  "mid-recipe-signin",
  "target-not-found",
  "timeout",
  "step-failed",
] as const;
/** Finer time buckets: the whole command, time to signed in, waiting for mail, waiting for the human. */
export const TIMES = ["<1s", "1-3s", "3-10s", "10-30s", "30-120s", ">120s"] as const;
/** Small counts, capped (a bigger number is recorded as the cap): steps a browser run took (recipe steps and
 * sign-in pages acted on) and repeats (a click tried again, a chooser pressed again). */
export const MAX_STEPS = 40;
export const MAX_RETRIES = 10;

/** What a get or signin did about the site account. Null: no browser run, or it can't be told. */
export const ACCOUNTS = ["signed_up", "signed_in", "already_in"] as const;
/** The account word from a run's page kinds (the extension reports no other). Null unless they say so: signed in during
 * the run (with a sign-up page, terms or a provider's first-time consent on the way: signed up), or the run reached
 * the site's keys without meeting anything but them. */
export function accountFromPages(pages: readonly string[]): string | null {
  const has = (...k: string[]) => k.some((x) => pages.includes(x));
  if (has("signed-in")) return has("signup", "terms", "provider-consent") ? "signed_up" : "signed_in";
  const keys = ["keys-page", "create-dialog", "key-revealed", "revoke-dialog"];
  return pages.length && pages.every((x) => keys.includes(x) || x === "cookie-banner") && has(...keys)
    ? "already_in"
    : null;
}
/** The Playwright runner's word (tools/pw_signin.ts accountOf) as an event's word. */
export function accountWord(how: unknown): string | null {
  return how === "session" ? "already_in" : how === "signed_up" || how === "signed_in" ? how : null;
}

/** A recipe/registry site slug (src/core/patterns.ts SITE_RE), or "other"; siteOk narrows it further. */
export const SITE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** An event's site: the slug grammar, and short and plain enough that it can't be a key someone typed as a site
 * (at most 32 characters, 4 parts of at most 16, 2 digits). Every real site fits (the longest today is 16, its
 * longest part 11, none has a digit); a string that doesn't is refused. */
export function siteOk(v: unknown): boolean {
  if (typeof v !== "string" || v.length > 32 || !SITE_RE.test(v)) return false;
  const parts = v.split(/[-_]/);
  return parts.length <= 4 && parts.every((x) => x.length <= 16) && (v.match(/[0-9]/g) ?? []).length <= 2;
}
/** The sites an event may name: the official library (the binary's copy of sites/registry.json, which lists every
 * first-party recipe; the CLI adds the names in the verified feed). Any other site, such as a recipe someone taught
 * Keystand privately for an internal tool, is sent and stored as "other": its name could identify a company. */
export const OFFICIAL_SITES: ReadonlySet<string> = new Set(Object.keys(REGISTRY_DOMAINS).filter((s) => siteOk(s)));
/** A site as an event carries it: an official site's name, else "other"; none -> null. */
export function siteName(s: unknown, official: ReadonlySet<string> = OFFICIAL_SITES): string | null {
  if (s === null || s === undefined || s === "") return null;
  return typeof s === "string" && siteOk(s) && official.has(s) ? s : "other";
}
/** A release version, 1.2.3. A pre-release or build tag (2.0.0-phase4, 2.0.0-acme) is never sent: a custom tag
 * could name a company or a person's own build. */
export const VERSION_RE = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
/** The release part of a version (2.0.0-phase4 -> 2.0.0), or null when it has none. */
export function releaseVersion(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = v.match(/^([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})(?:[-+][A-Za-z0-9.+-]{0,40})?$/);
  return m ? m[1] : null;
}
/** A day in UTC: 2026-12-07. Nothing finer: an hour would show which hours one install works (its time zone). */
export const DAY_RE = /^20[2-9][0-9]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
/** What an older client sent: an hour in UTC (2026-12-07T13:00:00Z). The Worker cuts it to the day. */
const HOUR_RE = /^20[2-9][0-9]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):00:00Z$/;

export interface Event {
  ts: string;
  action: string;
  step: string | null;
  outcome: string;
  kind: string | null;
  site: string | null;
  store: string | null;
  duration: string;
  version: string;
  os: string;
  browser: string;
  install_age: string;
  first_key: boolean;
  pages: string[];
  route: string | null;
  stop: string | null;
  t_run: string | null;
  t_signin: string | null;
  t_mail: string | null;
  t_human: string | null;
  steps: number | null;
  retries: number | null;
  failed_step: number | null;
  account: string | null;
  /** true: a maintainer's machine (the dev test log is on). Null only for events from clients before 1.0.17. */
  test: boolean | null;
  /** get/revoke/rotate on an official site: the day its official recipe was last verified. Null otherwise. */
  recipe: string | null;
  /** get/revoke/rotate: true on the first failure of that site on this computer that day (page faults and other
   * failures counted apart), else false. Null for other commands and for events from older clients. */
  first: boolean | null;
}
export interface Batch {
  schema: string;
  events: Event[];
}
/** Every field an event has, in order. An event with any other field is refused. */
export const FIELDS = [
  "ts",
  "action",
  "step",
  "outcome",
  "kind",
  "site",
  "store",
  "duration",
  "version",
  "os",
  "browser",
  "install_age",
  "first_key",
  "pages",
  "route",
  "stop",
  "t_run",
  "t_signin",
  "t_mail",
  "t_human",
  "steps",
  "retries",
  "failed_step",
  "account",
  "test",
  "recipe",
  "first",
] as const;
/** Fields added in 1.0.17 (failed_step, account, test) and after it (recipe, first): like the run details, the Worker reads a missing or bad one as empty. */
export const LATE_FIELDS = ["failed_step", "account", "test", "recipe", "first"] as const;
/** Fields older clients sent that are no longer kept: the Worker drops them (cleanEvent), never stores them. */
export const RETIRED_FIELDS = ["run"] as const;
/** The run-detail fields (added 2026-12-08). An older client's event has none of them: the Worker reads a missing
 * one as empty, and drops (sets empty) a value outside its list, never storing it. */
export const RUN_FIELDS = [
  "pages",
  "route",
  "stop",
  "t_run",
  "t_signin",
  "t_mail",
  "t_human",
  "steps",
  "retries",
] as const;

const inList = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
const nullOr = (ok: (v: unknown) => boolean) => (v: unknown) => v === null || ok(v);
const grammar = (re: RegExp, max: number) => (v: unknown) => typeof v === "string" && v.length <= max && re.test(v);
const count = (max: number) => (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
const pagesOk = (v: unknown) => Array.isArray(v) && v.length <= MAX_PAGES && v.every((x) => inList(PAGE_KINDS, x));

const CHECKS: Record<typeof FIELDS[number], (v: unknown) => boolean> = {
  ts: grammar(DAY_RE, 10),
  action: (v) => inList(ACTIONS, v),
  step: nullOr((v) => inList(STEPS, v)),
  outcome: (v) => inList(OUTCOMES, v),
  kind: nullOr((v) => inList(KINDS, v)),
  site: nullOr(siteOk),
  store: nullOr((v) => inList(STORES, v)),
  duration: (v) => inList(DURATIONS, v),
  version: grammar(VERSION_RE, 40),
  os: (v) => inList(OSES, v),
  browser: (v) => inList(BROWSERS, v),
  install_age: (v) => inList(INSTALL_AGES, v),
  first_key: (v) => typeof v === "boolean",
  pages: pagesOk,
  route: nullOr((v) => inList(ROUTES, v)),
  stop: nullOr((v) => inList(STOPS, v)),
  t_run: nullOr((v) => inList(TIMES, v)),
  t_signin: nullOr((v) => inList(TIMES, v)),
  t_mail: nullOr((v) => inList(TIMES, v)),
  t_human: nullOr((v) => inList(TIMES, v)),
  steps: nullOr(count(MAX_STEPS)),
  retries: nullOr(count(MAX_RETRIES)),
  failed_step: nullOr(count(MAX_STEPS)),
  account: nullOr((v) => inList(ACCOUNTS, v)),
  test: nullOr((v) => typeof v === "boolean"),
  recipe: nullOr(grammar(DAY_RE, 10)),
  first: nullOr((v) => typeof v === "boolean"),
};

/** Why `e` isn't a valid event (the field name only, never its value), or null when it is. */
export function eventProblem(e: unknown): string | null {
  if (typeof e !== "object" || e === null || Array.isArray(e)) return "not an object";
  const keys = Object.keys(e);
  const extra = keys.filter((k) => !(FIELDS as readonly string[]).includes(k));
  if (extra.length) return "unknown field";
  for (const f of FIELDS) {
    if (!(f in e)) return `missing ${f}`;
    if (!CHECKS[f]((e as Record<string, unknown>)[f])) return `bad ${f}`;
  }
  return null;
}

/** The Worker's first pass over one received event (docs/telemetry.md "The server"): only the known fields are kept
 * (any other, such as an older client's `run`, is dropped, never stored); an older client's hour is cut to its day
 * and its version to the release (2.0.0-phase4 -> 2.0.0); a site that fits the grammar but isn't in `official` is
 * "other"; a run-detail field that is missing (an older client) or outside its list is set empty, and a page kind
 * outside the list is dropped from `pages`. Any other bad core field is left as it came: eventProblem still refuses
 * the whole batch on it. */
export function cleanEvent(e: unknown, official: ReadonlySet<string> = OFFICIAL_SITES): unknown {
  if (typeof e !== "object" || e === null || Array.isArray(e)) return e;
  const d = e as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of FIELDS) if (f in d) out[f] = d[f];
  if (typeof out.ts === "string" && HOUR_RE.test(out.ts)) out.ts = out.ts.slice(0, 10);
  if (typeof out.version === "string" && !VERSION_RE.test(out.version)) {
    out.version = releaseVersion(out.version) ?? out.version;
  }
  if (typeof out.site === "string" && siteOk(out.site)) out.site = siteName(out.site, official);
  for (const f of RUN_FIELDS) {
    if (f === "pages") {
      out.pages = Array.isArray(d.pages) ? d.pages.filter((x) => inList(PAGE_KINDS, x)).slice(0, MAX_PAGES) : [];
    } else if (!(f in d) || !CHECKS[f](d[f])) out[f] = null;
  }
  for (const f of LATE_FIELDS) if (!(f in d) || !CHECKS[f](d[f])) out[f] = null;
  return out;
}

/** The Worker's first pass over a batch: unknown top-level fields dropped, every event cleaned (cleanEvent). */
export function cleanBatch(b: unknown, official: ReadonlySet<string> = OFFICIAL_SITES): unknown {
  if (typeof b !== "object" || b === null || Array.isArray(b)) return b;
  const d = b as Record<string, unknown>;
  return {
    schema: d.schema,
    events: Array.isArray(d.events) ? d.events.map((e) => cleanEvent(e, official)) : d.events,
  };
}

/** Why `b` isn't a valid batch, or null. Any bad event rejects the whole batch. */
export function batchProblem(b: unknown): string | null {
  if (typeof b !== "object" || b === null || Array.isArray(b)) return "not an object";
  const keys = Object.keys(b).sort().join(",");
  if (keys !== "events,schema") return "unknown field";
  const d = b as Record<string, unknown>;
  if (d.schema !== SCHEMA) return "bad schema";
  if (!Array.isArray(d.events) || d.events.length === 0) return "no events";
  if (d.events.length > MAX_EVENTS) return "too many events";
  for (let i = 0; i < d.events.length; i++) {
    const p = eventProblem(d.events[i]);
    if (p) return `event ${i}: ${p}`;
  }
  return null;
}

/** A time in ms as a TIMES bucket (null for none or a nonsense value). */
export function timeBucket(ms: unknown): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1_000) return "<1s";
  if (ms < 3_000) return "1-3s";
  if (ms < 10_000) return "3-10s";
  if (ms < 30_000) return "10-30s";
  return ms <= 120_000 ? "30-120s" : ">120s";
}
const capped = (v: unknown, max: number): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), max) : null;

/** A browser run's details as the run-detail fields (all but t_run, which is the command's own time). */
export interface Trace {
  pages: string[];
  route: string | null;
  stop: string | null;
  t_signin: string | null;
  t_mail: string | null;
  t_human: string | null;
  steps: number | null;
  retries: number | null;
  account: string | null;
  /** DEV_STOPS: for the maintainers' dev log only (buildEvent never reads it) */
  dev_stop?: string;
}
/** What the extension sent (extension/trace.js traceOut: page kinds, route, stop reason, milliseconds, counts), or
 * what the helper already cleaned (the same fields as an event), as a Trace. Every value is checked against its list
 * here; anything else is dropped. Null when it isn't an object at all. */
export function cleanTrace(raw: unknown): Trace | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const pages: string[] = [];
  for (const x of Array.isArray(d.pages) ? d.pages.slice(0, 200) : []) {
    if (pages.length >= MAX_PAGES) break;
    if (inList(PAGE_KINDS, x) && pages[pages.length - 1] !== x) pages.push(x as string);
  }
  const time = (ms: unknown, bucket: unknown) => inList(TIMES, bucket) ? bucket as string : timeBucket(ms);
  return {
    pages,
    route: inList(ROUTES, d.route) ? d.route as string : null,
    stop: inList(STOPS, d.stop) ? d.stop as string : null,
    t_signin: time(d.signin_ms, d.t_signin),
    t_mail: time(d.mail_ms, d.t_mail),
    t_human: time(d.human_ms, d.t_human),
    steps: capped(d.steps, MAX_STEPS),
    retries: capped(d.retries, MAX_RETRIES),
    account: inList(ACCOUNTS, d.account) ? d.account as string : accountFromPages(pages),
    ...(!inList(STOPS, d.stop) && inList(DEV_STOPS, d.dev_stop) ? { dev_stop: d.dev_stop as string } : {}),
  };
}

export const durationBucket = (ms: number): string => ms < 10_000 ? "<10s" : ms <= 60_000 ? "10-60s" : ">60s";
export const ageBucket = (days: number): string => days < 1 ? "0" : days <= 7 ? "1-7" : days <= 30 ? "8-30" : "30+";
/** The day `ms` falls in, UTC, as DAY_RE. */
export const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** The browser family from a User-Agent (Brave and Arc send Chrome's, so they show as chrome). */
export function browserFamily(ua: string | null | undefined): string {
  if (!ua) return "other";
  if (/\bEdg\//.test(ua)) return "edge";
  if (/\bChrome\//.test(ua)) return "chrome";
  return "other";
}
