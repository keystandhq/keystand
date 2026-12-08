"""Agent sign-in events from a run (docs/agent-sign-in.md) -> the key's ledger history.

The extension returns `signin`: a list of events with fixed kinds (extension/signin.js signInEvent). Nothing here
trusts it: every field is re-checked against the same fixed lists, a terms URL is kept only when it is an https
URL on the recipe's own domains (origin + path), and anything else is dropped. Never page text.
"""
import re
from urllib.parse import urlsplit

from . import facts as _facts

PROVIDERS = ("google", "github", "microsoft")
ROUTES = ("sso", "chooser", "consent", "email-code", "magic-link", "autofill", "terms", "none")
REASONS = ("policy", "captcha", "phone", "passkey", "authenticator", "payment", "off-domain", "provider-unknown",
           "provider-password", "no-profile", "chooser-none", "chooser-several", "consent-not-basic", "consent-unknown",
           "no-accept-button", "sso-ambiguous", "sso-no-effect", "email-code-unconfigured", "no-code", "code-rejected",
           "code-field-unknown", "password-empty", "password-signup", "needs-gesture", "no-submit", "signup-form",
           "terms-not-signup", "no-route", "page-error", "too-many-steps", "chooser-no-effect",
           "popup-blocked", "popup-closed",
           # magic links (policy magic_links)
           "gmail-signed-out", "no-email", "wrong-sender", "message-stale", "no-link", "links-several",
           "link-off-domain", "link-not-https", "link-rejected",
           # emailed-code sender discovery (no sender named)
           "code-sender-ambiguous")
SITE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
URL_RE = re.compile(r"^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._~/-]*)?$")
MAX_EVENTS = 20


def terms_url(url, domains):
    """origin + path of an https URL on the recipe's domains, else None."""
    if not isinstance(url, str) or len(url) > 300:
        return None
    try:
        u = urlsplit(url)
    except ValueError:
        return None
    host = (u.hostname or "").lower()
    if u.scheme != "https" or u.username or u.password or u.port or not any(host == d or host.endswith("." + d) for d in domains or []):
        return None
    out = f"https://{host}{u.path}"
    return out if URL_RE.fullmatch(out) and len(out) <= 140 else None


def history(events, site, domains):
    """[(kind, detail)] for the ledger, from the run's sign-in events (invalid ones are skipped)."""
    out = []
    if not isinstance(events, list):
        return out
    site = site if isinstance(site, str) and SITE_RE.fullmatch(site) else "unknown"
    for ev in events[:MAX_EVENTS]:
        if not isinstance(ev, dict):
            continue
        kind = ev.get("event")
        if kind == "signin":
            route, outcome, reason = ev.get("route"), ev.get("outcome"), ev.get("reason")
            if route not in ROUTES or outcome not in ("ok", "stopped") or (outcome == "stopped" and reason not in REASONS):
                continue
            out.append(("signin", f"{route} {outcome}" + (f" ({reason})" if outcome == "stopped" else "")))
        elif kind == "terms accepted":
            url = terms_url(ev.get("url"), domains)
            out.append(("terms accepted", f"{site} {url}" if url else site))
        elif kind == "consent accepted (basic identity)":
            prov = ev.get("provider") if ev.get("provider") in PROVIDERS else "unknown"
            out.append(("consent accepted", f"(basic identity) {site} {prov}"))
        elif kind == "consent accepted (broad, by setting)":   # consent = any (docs/settings.md)
            prov = ev.get("provider") if ev.get("provider") in PROVIDERS else "unknown"
            out.append(("consent accepted", f"(broad, consent=any) {site} {prov}"))
    return [(k, d) for k, d in out if _facts.DETAIL_RE.fullmatch(d)]
