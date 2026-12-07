// Agent sign-in events from a run (docs/agent-sign-in.md) -> the key's ledger history. Port of kgstores/signin.py.
// The extension returns `signin` (extension/signin.js signInEvent); nothing here trusts it: every field is re-checked
// against the same fixed lists, a terms URL is kept only as origin + path on the recipe's own domains, anything else
// is dropped. Never page text.
import { DETAIL_RE } from "./facts.ts";

export const PROVIDERS = ["google", "github", "microsoft"];
export const ROUTES = ["sso", "chooser", "consent", "email-code", "magic-link", "autofill", "terms", "none"];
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
  "no-route",
  "page-error",
  "too-many-steps",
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
];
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
      out.push(["signin", `${route} ${outcome}` + (outcome === "stopped" ? ` (${reason})` : "")]);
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
