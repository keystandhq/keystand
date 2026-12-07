// The anonymous usage event (docs/telemetry.md): the one definition both sides use. The CLI (src/core/telemetry.ts)
// validates every event against it before queueing it and every batch before sending; the Worker
// (telemetry/worker/src/index.ts) validates every batch again and rejects the whole batch on any bad field. Every
// field is an allowlisted word, a fixed bucket or a strict grammar: nothing free-form can pass (no key, account,
// email, URL, path, page text, argument or env var name). There is no install, user or machine id. Pure, zero deps.

export const SCHEMA = "keystand.telemetry/1";
/** The only endpoint. Baked in: no env var or config redirects it (tests inject a transport instead). */
export const HOST = "telemetry.keystand.dev";
export const ENDPOINT = `https://${HOST}/v1/events`;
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
] as const;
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
  // helper job errors
  "revoke-not-acked",
  "needs-approval",
  "needs-terminal",
  "engine",
  "helper-down",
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
  "exception",
  "other",
] as const;
/** Store types (src/core/stores_table.json "order"; tests/deno/telemetry_test.ts keeps them in step). Never a vault,
 * item, project or path: only the adapter's type. */
export const STORES = [
  "env",
  "keychain",
  "secret-tool",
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
export const BROWSERS = ["chrome", "edge", "brave", "arc", "other", "none"] as const;
export const INSTALL_AGES = ["0", "1-7", "8-30", "30+"] as const;

/** A recipe/registry site slug (src/core/patterns.ts SITE_RE), or "other"; siteOk narrows it further. */
export const SITE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** An event's site: the slug grammar, and short and plain enough that it can't be a key someone typed as a site
 * (at most 32 characters, 4 parts of at most 16, 2 digits). Every real site fits (the longest today is 16, its
 * longest part 11, none has a digit); a string that doesn't is recorded as "other". */
export function siteOk(v: unknown): boolean {
  if (typeof v !== "string" || v.length > 32 || !SITE_RE.test(v)) return false;
  const parts = v.split(/[-_]/);
  return parts.length <= 4 && parts.every((x) => x.length <= 16) && (v.match(/[0-9]/g) ?? []).length <= 2;
}
/** A release version: 1.2.3 with an optional short lowercase tag (2.0.0-phase4, 0.0.0-test). */
export const VERSION_RE = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}(-[a-z0-9][a-z0-9.]{0,23})?$/;
/** The per-invocation random id: 16 hex characters, new every command (never stored or reused). */
export const RUN_RE = /^[0-9a-f]{16}$/;
/** An hour in UTC: 2026-12-07T13:00:00Z. */
export const HOUR_RE = /^20[2-9][0-9]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):00:00Z$/;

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
  run: string;
  install_age: string;
  first_key: boolean;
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
  "run",
  "install_age",
  "first_key",
] as const;

const inList = (list: readonly string[], v: unknown) => typeof v === "string" && list.includes(v);
const nullOr = (ok: (v: unknown) => boolean) => (v: unknown) => v === null || ok(v);
const grammar = (re: RegExp, max: number) => (v: unknown) => typeof v === "string" && v.length <= max && re.test(v);

const CHECKS: Record<typeof FIELDS[number], (v: unknown) => boolean> = {
  ts: grammar(HOUR_RE, 20),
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
  run: grammar(RUN_RE, 16),
  install_age: (v) => inList(INSTALL_AGES, v),
  first_key: (v) => typeof v === "boolean",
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

export const durationBucket = (ms: number): string => ms < 10_000 ? "<10s" : ms <= 60_000 ? "10-60s" : ">60s";
export const ageBucket = (days: number): string => days < 1 ? "0" : days <= 7 ? "1-7" : days <= 30 ? "8-30" : "30+";
/** The hour `ms` falls in, UTC, as HOUR_RE. */
export const hourOf = (ms: number): string =>
  new Date(Math.floor(ms / 3_600_000) * 3_600_000).toISOString()
    .replace(/\.000Z$/, "Z");
/** A site as an event may carry it: the slug when it fits the grammar, else "other"; none -> null. */
export const siteSlug = (s: unknown): string | null =>
  s === null || s === undefined || s === "" ? null : siteOk(s) ? s as string : "other";
/** The browser family from a User-Agent (Brave and Arc send Chrome's, so they show as chrome). */
export function browserFamily(ua: string | null | undefined): string {
  if (!ua) return "other";
  if (/\bEdg\//.test(ua)) return "edge";
  if (/\bChrome\//.test(ua)) return "chrome";
  return "other";
}
