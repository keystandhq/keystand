// A browser run's trace, for the keystand CLI's anonymous usage event (docs/telemetry.md): the kinds of page the run
// passed through (fixed words), how it signed in, why the sign-in routine stopped, how long it waited and a few
// small counts. Only for jobs from the paired keystand helper (get, revoke, signin); it goes to that helper on
// 127.0.0.1 with the job's answer, and the helper and the CLI check every value again. Nothing here is a URL, a
// title, page text, a label, an account or a key. The extension itself sends nothing anywhere else.

// The same list as src/core/telemetry_schema.ts PAGE_KINDS (tests/deno/telemetry_test.ts keeps them in step).
const TRACE_PAGES = [
  "login", "signup", "password-form", "email-code-form", "code-boxes", "magic-link-sent", "provider-chooser",
  "provider-consent", "provider-login", "provider-passkey", "provider-2fa", "passkey", "2fa", "captcha", "terms",
  "cookie-banner", "paywall", "reauth", "keys-page", "create-dialog", "key-revealed", "revoke-dialog", "popup-opened",
  "popup-blocked", "popup-adopted", "popup-closed", "signed-in", "off-domain", "page-error", "unknown",
];
const TRACE_MAX_PAGES = 20;
const TRACE_PROVIDERS = ["google", "github", "microsoft"];

const traceTabs = new Map(); // a run's own tab id -> its trace (bound while the job runs)

function traceNew(now = Date.now()) {
  return { t0: now, pages: [], route: null, stop: null, loginAt: null, signinMs: null, mailMs: 0, humanMs: 0, steps: 0, retries: 0, tabs: [] };
}
/** The run's tab carries this trace until traceOut. */
function traceBind(tr, tabId) {
  if (!tr || tabId == null) return;
  traceTabs.set(tabId, tr);
  tr.tabs.push(tabId);
}
const traceAt = (tabId) => (tabId == null ? null : traceTabs.get(tabId) || null);
/** One page kind (a word from TRACE_PAGES; anything else is ignored); a repeat of the last one isn't added again. */
function tracePage(tr, kind) {
  if (!tr || !TRACE_PAGES.includes(kind)) return;
  if (tr.pages[tr.pages.length - 1] === kind || tr.pages.length >= TRACE_MAX_PAGES) return;
  tr.pages.push(kind);
}
/** The sign-in route as one word: sso-google / sso-github / sso-microsoft / sso-other, email-code, magic-link,
 * autofill or none. */
function traceRouteOf(route, provider) {
  if (route === "sso" || route === "chooser" || route === "consent") return TRACE_PROVIDERS.includes(provider) ? `sso-${provider}` : "sso-other";
  return ["email-code", "magic-link", "autofill", "none"].includes(route) ? route : null;
}
/** Time spent on one thing (mailMs, humanMs), added up. */
function traceAdd(tr, field, ms) {
  if (tr && typeof ms === "number" && ms > 0 && (field === "mailMs" || field === "humanMs")) tr[field] += ms;
}
/** The first sign-in page this run met: the clock for "time to signed in" starts. */
function traceLogin(tr, now = Date.now()) {
  if (tr && tr.loginAt == null) tr.loginAt = now;
}
/** Signed in (by the routine or the person): the time since the first sign-in page. */
function traceSignedIn(tr, now = Date.now()) {
  if (!tr) return;
  tracePage(tr, "signed-in");
  if (tr.loginAt != null && tr.signinMs == null) tr.signinMs = Math.max(0, now - tr.loginAt);
}

/** The page kind for one step of the sign-in routine, from where it was (site / provider), what signInPage answered
 * and two booleans about the page (signInPageHints). Fixed words only. */
function tracePageOf(where, r, hint = {}) {
  if (!r) return "page-error";
  const prov = where === "provider";
  const code = hint && hint.boxes ? "code-boxes" : "email-code-form";
  if (r.outcome === "stopped") {
    const byReason = {
      captcha: "captcha", payment: "paywall", passkey: prov ? "provider-passkey" : "passkey",
      phone: prov ? "provider-2fa" : "2fa", authenticator: prov ? "provider-2fa" : "2fa",
      "provider-password": "provider-login", "off-domain": "off-domain", "page-error": "page-error",
      "signup-form": "signup", "password-signup": "signup", "password-empty": "password-form",
      "chooser-none": "provider-chooser", "chooser-several": "provider-chooser", "chooser-no-effect": "provider-chooser",
      "no-profile": prov ? "provider-chooser" : null,
      "consent-not-basic": "provider-consent", "consent-unknown": "provider-consent",
      "no-accept-button": prov ? "provider-consent" : "terms", "terms-not-signup": "terms", "age-statement": "terms",
      "code-rejected": code, "code-field-unknown": code, "no-code": code,
    };
    if (byReason[r.reason]) return byReason[r.reason];
  }
  if (prov) return r.route === "consent" ? "provider-consent" : r.route === "chooser" ? "provider-chooser" : "provider-login";
  if (r.route === "terms") return "terms";
  if (r.route === "magic-link") return "magic-link-sent";
  if (r.route === "email-code" && (r.outcome === "need-code" || r.outcome === "filled")) return code;
  if (["sso", "email-code", "autofill"].includes(r.route)) return hint && hint.signup ? "signup" : "login";
  return "unknown";
}

/** What the job's answer carries: page kinds, route, stop reason, milliseconds and counts (the helper turns the
 * times into buckets and checks every value again). Unbinds the run's tabs. */
function traceOut(tr) {
  for (const id of tr.tabs) if (traceTabs.get(id) === tr) traceTabs.delete(id);
  const n = (v, max) => Math.min(Math.max(0, Math.floor(Number(v) || 0)), max);
  return {
    pages: tr.pages.slice(0, TRACE_MAX_PAGES),
    route: tr.route,
    stop: tr.stop,
    signin_ms: tr.signinMs,
    mail_ms: tr.mailMs || null,
    human_ms: tr.humanMs || null,
    steps: n(tr.steps, 40),
    retries: n(tr.retries, 10),
  };
}

// In the page (ISOLATED world), only for a traced run: is this a sign-up page, and is the code split over one box per
// digit? Two booleans, never page text. Self-contained (serialised into the page).
function signInPageHints() {
  const shown = (el) => { try { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch (_) { return false; } };
  const vis = (sel) => [...document.querySelectorAll(sel)].filter(shown);
  const heads = vis("h1, h2, h3, [role=heading], legend").map((h) => String(h.innerText || h.textContent || "").toLowerCase());
  const path = String(location.pathname || "").toLowerCase();
  const signup = /(^|[\/_-])(sign-?up|register|join)([\/_-]|$)/.test(path)
    || heads.some((h) => /\b(sign ?up|create (an |your )?account|register|get started|join)\b/.test(h));
  const boxes = vis('input[maxlength="1"]').length >= 4;
  return { signup, boxes };
}

if (typeof module !== "undefined") {
  module.exports = { TRACE_PAGES, TRACE_MAX_PAGES, traceNew, traceBind, traceAt, tracePage, traceRouteOf, traceAdd, traceLogin, traceSignedIn, tracePageOf, traceOut, signInPageHints };
}
