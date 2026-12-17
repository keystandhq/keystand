// Agent sign-in events from a run (docs/agent-sign-in.md) -> the key's ledger history. Port of kgstores/signin.py.
// The extension returns `signin` (extension/signin.js signInEvent); nothing here trusts it: every field is re-checked
// against the same fixed lists, a terms URL is kept only as origin + path on the recipe's own domains, anything else
// is dropped. Never page text.
import { DETAIL_RE } from "./facts.ts";

export const PROVIDERS = ["google", "github", "microsoft"];
export const ROUTES = [
  "sso",
  "chooser",
  "consent",
  "email-code",
  "magic-link",
  "autofill",
  "terms",
  "onboarding",
  "none",
];
export const REASONS = [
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
  // magic links (policy magic_links)
  "gmail-signed-out",
  "no-email",
  "wrong-sender",
  "message-stale",
  "no-link",
  "links-several",
  "link-off-domain",
  "link-not-https",
  "link-rejected",
  // emailed-code sender discovery (no sender named)
  "code-sender-ambiguous",
  "signup-refused",
];
/** a sender domain (never an address): what `signIn.emailCode.from` takes */
export const SENDER_DOMAIN_RE =
  /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** The emailed-code sender the run found by itself (extension/signin.js signInEvent "sender"): its domain, else null. */
export function codeSender(events: unknown): string | null {
  if (!Array.isArray(events)) return null;
  for (const ev of events.slice(0, MAX_EVENTS)) {
    if (typeof ev !== "object" || ev === null || Array.isArray(ev) || ev.event !== "code sender") continue;
    const d = typeof ev.domain === "string" ? ev.domain.toLowerCase() : "";
    return SENDER_DOMAIN_RE.test(d) ? d : null;
  }
  return null;
}
/** What a get did about the site account, in the words the history and the summary use. */
export const ACCOUNT_WORDS: Record<string, string> = {
  signed_up: "signed up (new account)",
  signed_in: "signed in (existing account)",
  session: "already signed in",
  unknown: "signed up or signed in (could not tell which)",
};
const SITE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const URL_RE = /^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/;
const MAX_EVENTS = 20;

/** origin + path of an https URL on the recipe's domains, else null. */
export function termsUrl(url: unknown, domains: string[]): string | null {
  if (typeof url !== "string" || url.length > 300) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (
    u.protocol !== "https:" || u.username || u.password || u.port ||
    !domains.some((d) => host === d || host.endsWith("." + d))
  ) return null;
  const out = `https://${host}${u.pathname}`;
  return URL_RE.test(out) && out.length <= 140 ? out : null;
}

/** [kind, detail] pairs for the ledger, from the run's sign-in events (invalid ones are skipped). */
/** Which payment signal stopped a sign-in (fixed codes; extension/signin.js PAY_SIGNALS). */
export const PAY_SIGNALS = ["card-field", "stripe-frame", "braintree-frame", "paypal-frame", "path", "heading"];
const STEP_OUTCOMES = ["clicked", "filled", "need-code", "need-link", "trusted", "other"];

/** The drive `signin` trace: one line per page the routine acted on (fixed codes only; not kept in key history). */
export function signinSteps(events: unknown): string[] {
  if (!Array.isArray(events)) return [];
  const out: string[] = [];
  for (const ev of events.slice(0, MAX_EVENTS)) {
    if (typeof ev !== "object" || ev === null || Array.isArray(ev) || ev.event !== "signin-step") continue;
    const { step, where, route, outcome } = ev as Record<string, unknown>;
    if (!Number.isInteger(step) || (step as number) < 1 || (step as number) > 20) continue;
    if (!["site", "provider"].includes(where as string) || !ROUTES.includes(route as string)) continue;
    if (!STEP_OUTCOMES.includes(outcome as string)) continue;
    const page = where === "provider" && typeof (ev as Record<string, unknown>).page === "string" &&
        /^\/[a-z0-9/_-]{0,80}$/i.test((ev as Record<string, unknown>).page as string)
      ? ` ${(ev as Record<string, unknown>).page}`
      : "";
    out.push(`step ${step}: ${where} ${route} ${outcome}${page}`);
  }
  return out;
}

export function history(events: unknown, site: unknown, domains: string[]): [string, string][] {
  const out: [string, string][] = [];
  if (!Array.isArray(events)) return out;
  const s = typeof site === "string" && SITE_RE.test(site) ? site : "unknown";
  for (const ev of events.slice(0, MAX_EVENTS)) {
    if (typeof ev !== "object" || ev === null || Array.isArray(ev)) continue;
    const kind = ev.event;
    if (kind === "signin") {
      const { route, outcome, reason } = ev;
      if (
        !ROUTES.includes(route) || !["ok", "stopped"].includes(outcome) ||
        (outcome === "stopped" && !REASONS.includes(reason))
      ) continue;
      const sig = outcome === "stopped" && reason === "payment" && PAY_SIGNALS.includes(ev.signal)
        ? `: ${ev.signal}`
        : "";
      out.push(["signin", `${route} ${outcome}` + (outcome === "stopped" ? ` (${reason}${sig})` : "")]);
    } else if (kind === "account") {
      if (typeof ev.how === "string" && Object.hasOwn(ACCOUNT_WORDS, ev.how)) {
        out.push(["account", ACCOUNT_WORDS[ev.how]]);
      }
    } else if (kind === "terms accepted") {
      const url = termsUrl(ev.url, domains);
      out.push(["terms accepted", url ? `${s} ${url}` : s]);
    } else if (kind === "consent accepted (basic identity)") {
      const prov = PROVIDERS.includes(ev.provider) ? ev.provider : "unknown";
      out.push(["consent accepted", `(basic identity) ${s} ${prov}`]);
    } else if (kind === "consent accepted (broad, by setting)") { // consent = any (docs/settings.md)
      const prov = PROVIDERS.includes(ev.provider) ? ev.provider : "unknown";
      out.push(["consent accepted", `(broad, consent=any) ${s} ${prov}`]);
    }
  }
  return out.filter(([, d]) => DETAIL_RE.test(d));
}
