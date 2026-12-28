// Keystand agent sign-in and sign-up (docs/agent-sign-in.md). background.js calls these when a run lands on a
// detected login page, before it waits for the human. Only routes that need no password: provider SSO (the
// profile's own account in the chooser, consent only for basic identity), an emailed code, a password Chrome
// already filled. Everything else is the human's: CAPTCHAs, phone/SMS, passkeys, authenticator codes, payment,
// broad consent, unknown forms, any page off the recipe's domains other than the provider's sign-in pages.
//
// Nothing here reads a password value, returns page text, or logs a code. Events carry fixed route and reason
// kinds only (SIGNIN_ROUTES, SIGNIN_REASONS). `signInPage` is an in-page function (run in the ISOLATED world so
// the page's own scripts can't patch what it calls) and must stay self-contained: it is serialised into the page.

const SIGNIN_PROVIDERS = ["google", "github", "microsoft"];
const SIGNIN_ROUTES = ["sso", "chooser", "consent", "email-code", "magic-link", "autofill", "terms", "onboarding", "none"];
// Which payment signal stopped a run (fixed codes, never page text), so a false stop can be traced.
const PAY_SIGNALS = ["card-field", "stripe-frame", "braintree-frame", "paypal-frame", "path", "heading"];
const SIGNIN_REASONS = [
  "policy", // the job's policy (settings) doesn't allow this route
  "captcha", "phone", "passkey", "authenticator", "payment", // the stop lines
  "off-domain", "provider-unknown", "provider-password", "no-profile",
  "chooser-none", "chooser-several", "consent-not-basic", "consent-unknown", "no-accept-button",
  "sso-ambiguous", "sso-no-effect",
  "email-code-unconfigured", "no-code", "code-rejected", "code-field-unknown",
  "password-empty", "password-signup", "needs-gesture", "no-submit", "signup-form", "terms-not-signup",
  "age-statement", // a sign-up asks "I am 18 or over" and the person's consent has no age statement: the human answers it
  "no-route", "page-error", "too-many-steps", "chooser-no-effect",
  // an SSO button that opens the provider in a popup window (Jina): Chrome blocked it, or it closed before sign-in
  "popup-blocked", "popup-closed",
  // magic links (policy magic_links)
  "gmail-signed-out", "no-email", "wrong-sender", "message-stale", "no-link", "links-several", "link-off-domain",
  "link-not-https", "link-rejected",
  // emailed-code sender discovery (no sender named): two candidate messages or two codes in one
  "code-sender-ambiguous",
  // the site refused to make the account (a network/region block)
  "signup-refused",
];

// The policy a job carries (`keystand settings`; docs/agent-sign-in.md#settings). No policy (an older helper) is
// a default deny: no sign-in and no sign-up, the human signs in as before.
// consent (docs/settings.md): basic_only (default, and without a policy) or any (broader OAuth consent screens too).
const SIGNIN_DENY = Object.freeze({ sign_in: false, sign_up: false, accept_terms: false, email_codes: false, magic_links: false, sso_providers: [], consent: "basic_only", age_confirmed: false });
function signInPolicy(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return { ...SIGNIN_DENY, sso_providers: [] };
  const on = (k) => p[k] === true;
  const sso = Array.isArray(p.sso_providers) ? p.sso_providers.filter((x) => SIGNIN_PROVIDERS.includes(x)) : [];
  return { sign_in: on("sign_in"), sign_up: on("sign_up"), accept_terms: on("accept_terms"), email_codes: on("email_codes"),
    magic_links: on("magic_links"), sso_providers: [...new Set(sso)], consent: p.consent === "any" ? "any" : "basic_only",
    trusted_clicks: p.trusted_clicks === "chooser" ? "chooser" : "delete_only", sso_popups: p.sso_popups === "on" ? "on" : "off",
    age_confirmed: p.age_confirmed === true }; // the person's own consent has "You are 18 or older" (helper-computed; never a setting)
}

// The SSO providers to try, in order: the recipe's signIn.sso (else all known), narrowed by the policy.
function signInProviders(recipe, policy) {
  const want = recipe && recipe.signIn && Array.isArray(recipe.signIn.sso) ? recipe.signIn.sso : SIGNIN_PROVIDERS;
  return want.filter((p) => SIGNIN_PROVIDERS.includes(p) && policy.sso_providers.includes(p));
}

// Is this URL one of a provider's own sign-in / chooser / consent pages? -> "google" | "github" | "microsoft" | null.
// These are the only pages off the recipe's domains where anything is clicked, and only the chooser and the
// basic-identity consent at that.
function signInProvider(url) {
  let u;
  try { u = new URL(url); } catch (_) { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const h = u.hostname.toLowerCase(), p = u.pathname;
  if (h === "accounts.google.com") return "google";
  if (h === "github.com" && (p === "/login" || p === "/login/oauth/authorize" || p.startsWith("/login/oauth/authorize/"))) return "github";
  if (h === "login.microsoftonline.com" || h === "login.live.com") return "microsoft";
  return null;
}

// Roots where anyone can get a subdomain (same list as background.js): never "a subdomain of the site".
const SIGNIN_SHARED_ROOTS = ["atlassian.net", "fal.run", "railway.app", "weaviate.cloud", "amazonaws.com", "appspot.com", "azurewebsites.net", "cloudfront.net", "deno.dev", "firebaseapp.com", "fly.dev", "herokuapp.com", "hf.space", "modal.run", "netlify.app", "ngrok-free.app", "ngrok.io", "onrender.com", "pages.dev", "repl.co", "replit.app", "supabase.co", "vercel.app", "web.app", "workers.dev"];
function signInUnder(h, d) {
  return h === d || (h.endsWith("." + d) && !SIGNIN_SHARED_ROOTS.some((m) => d === m || d.endsWith("." + m)));
}

// Where the tab is for sign-in: "site" (on the recipe's domains), "provider", or null (refuse: off-domain).
function signInWhere(url, domains) {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    if (u.protocol === "https:" && !u.username && !u.password && !u.port && (domains || []).some((d) => signInUnder(h, d))) return "site";
  } catch (_) { return null; }
  return signInProvider(url) ? "provider" : null;
}

// A provider's passkey / WebAuthn / Touch ID page, by its URL: always the human's (CLAUDE.md hard limits). Google's
// /v3/signin/challenge/pk (passkey) and .../challenge/sk (security key), GitHub's /sessions/two-factor/webauthn,
// Microsoft's FIDO pages. Kimi, 2026-12-08: Google sent the run to challenge/pk after the chooser click; the routine
// went back and clicked the chooser again five times and ended too-many-steps. Now the run stops at once with
// "passkey" and never presses the chooser again (trySignIn). signInPage inlines the same pattern (it is serialised).
const SIGNIN_PASSKEY_URL = /^https:\/\/(accounts\.google\.com\/(v\d\/)?signin\/(v\d\/)?challenge\/(pk|sk|webauthn|passkey)(\/|\?|#|$)|github\.com\/sessions\/two-factor\/(webauthn|passkeys?)(\/|\?|#|$)|(login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com)\/([^?#]*\/)?fido(\/|\?|#|$))/i;
function signInPasskeyPage(url) {
  return typeof url === "string" && SIGNIN_PASSKEY_URL.test(url);
}
// Plain words for a stop reason, appended to its event line (fixed text, never page text).
const SIGNIN_HINTS = { passkey: "the human finishes with Touch ID / a passkey", "signup-refused": "the site refused the sign-up, often a VPN, proxy or cloud network" };

// One run event, fixed kinds only. kind "signin": {route, outcome: ok|stopped, reason}; "terms": {site, url};
// "consent": {site, provider}. Anything not in the lists is dropped (never page text).
function signInEvent(kind, o = {}) {
  const at = new Date().toISOString();
  if (kind === "signin") {
    const route = SIGNIN_ROUTES.includes(o.route) ? o.route : "none";
    const outcome = o.outcome === "ok" ? "ok" : "stopped";
    const reason = outcome === "stopped" ? (SIGNIN_REASONS.includes(o.reason) ? o.reason : "no-route") : null;
    const signal = reason === "payment" && PAY_SIGNALS.includes(o.signal) ? o.signal : null;
    const wait = reason === "no-code" ? signInWaitFacts(o.wait) : null;
    return { event: "signin", route, outcome, ...(reason ? { reason } : {}), ...(signal ? { signal } : {}), ...(wait ? { wait } : {}), at,
      line: `signin: ${route} ${outcome}${reason ? ` (${reason}${signal ? `: ${signal}` : ""}${SIGNIN_HINTS[reason] ? `: ${SIGNIN_HINTS[reason]}` : ""})` : ""}` };
  }
  const site = typeof o.site === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(o.site) ? o.site : "unknown";
  if (kind === "terms") {
    const url = signInTermsUrl(o.url, o.domains);
    return { event: "terms accepted", site, ...(url ? { url } : {}), at, line: `terms accepted: ${site}${url ? ` ${url}` : ""}` };
  }
  if (kind === "consent") {
    const provider = SIGNIN_PROVIDERS.includes(o.provider) ? o.provider : "unknown";
    // o.broad: more than basic identity, accepted only because the policy has consent = any
    const what = o.broad === true ? "broad, by setting" : "basic identity";
    return { event: `consent accepted (${what})`, site, provider, at, line: `consent accepted (${what}): ${site} ${provider}` };
  }
  if (kind === "sender") { // the emailed-code sender discovery found: its domain only, never the address
    const domain = signInSenderDomain(o.domain);
    return domain ? { event: "code sender", domain, at, line: `sender: ${domain}` } : null;
  }
  return null;
}

// What a `no-code` stop knows for a fact, so the agent and the human are told why only from those (fixed values):
// pressed (this run pressed the site's send-code button), captcha "not-seen" (the page was scanned for one after the
// press and before the wait), seconds (how long the mail was watched), mail: "none" (no message naming the site
// after the press), "no-code-in-message" (one arrived without a usable code), "not-searched" (nothing to search by).
const WAIT_MAIL = ["none", "no-code-in-message", "not-searched"];
function signInWaitFacts(w) {
  if (!w || typeof w !== "object" || Array.isArray(w)) return null;
  const seconds = Number.isInteger(w.seconds) && w.seconds >= 0 && w.seconds <= 3600 ? w.seconds : null;
  return { pressed: w.pressed === true, captcha: w.captcha === "not-seen" ? "not-seen" : "unknown",
    ...(seconds != null ? { seconds } : {}), mail: WAIT_MAIL.includes(w.mail) ? w.mail : "none" };
}

// A terms URL is kept only when it is on the recipe's domains, as origin + path (no query, no fragment).
function signInTermsUrl(url, domains) {
  if (typeof url !== "string" || signInWhere(url, domains) !== "site") return null;
  const u = new URL(url);
  const out = u.origin + u.pathname;
  return /^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~\/-]*)?$/.test(out) && out.length <= 140 ? out : null;
}

// ---------------- magic links (policy magic_links; docs/agent-sign-in.md) ----------------
// After the site says it emailed a sign-in link, background.js reads the newest message from the recipe's
// signIn.emailCode.from sender in the profile's own Gmail (the gmailCode mechanics), takes the links from that one
// message and opens exactly one of them in the run's tab. These pure checks decide; nothing here keeps, logs or
// returns the link beyond handing it to the navigation, and never any email text.

// Is the message's sender the recipe's? `from` is an address (exact) or a domain (that domain or a subdomain of it).
function signInSenderMatches(email, from) {
  const e = String(email || "").trim().toLowerCase(), f = String(from || "").trim().toLowerCase();
  if (!e || !f || !/^[^@\s]+@[^@\s]+$/.test(e)) return false;
  if (f.includes("@")) return e === f;
  const host = e.split("@")[1];
  return host === f || host.endsWith("." + f);
}

// The newest message the Gmail search showed ({rows, email, at}) -> null when it may be read, else a reason kind.
// `at` (ms) is the row's own date when Gmail's markup gave one; the search itself already asks for `after:`.
function signInMagicMessage(top, cfg = {}) {
  if (!top || !top.rows) return "no-email";
  if (!signInSenderMatches(top.email, cfg.from)) return "wrong-sender";
  const since = Math.min(60, Math.max(1, Math.round(Number(cfg.since) || 10)));
  const now = typeof cfg.now === "number" ? cfg.now : Date.now();
  if (typeof top.at === "number" && Number.isFinite(top.at) && (top.at < now - since * 60000 || top.at > now + 5 * 60000)) return "message-stale";
  return null;
}

// The links of that one message ([{href, text}]) -> {url} for exactly one https sign-in link on the recipe's
// domains (or a subdomain of them), else {reason}. The same URL twice (a button and its plain-text copy) is one.
// ESP click-trackers (brevo/sendgrid/mailchimp/klaviyo) wrap the real destination in a query
// param: the visible href is the tracker's domain, the destination rides encoded in ?url= / ?u= /
// ?dest= / the path. Decode up to two layers and return the https destination when it sits on the
// site's domains - the domain gate then applies to the DESTINATION, not the tracker.
function trackedDest(u, domains) {
  const onDom = (s) => {
    try {
      const d = new URL(s);
      if (d.protocol !== "https:" || d.username || d.password) return null;
      const h = d.hostname.toLowerCase();
      return (domains || []).some((x) => signInUnder(h, x)) ? d : null;
    } catch (_) { return null; }
  };
  const cands = [...u.searchParams.values()];
  const mp = u.pathname.match(/https?(?:%3A|%3a|%3A|%3a)%2{1,2}/i);
  if (mp) cands.push(u.pathname);
  for (const raw of cands) {
    let s = String(raw);
    for (let i = 0; i < 2; i++) {
      const d = onDom(s) || onDom(decodeURIComponent(s));
      if (d) return { href: d.href, host: d.hostname.toLowerCase() };
      try { s = decodeURIComponent(s); } catch (_) { break; }
    }
  }
  return null;
}

// navmodel-engine (dev branch only, opt-in `opts.selfFirst`, never set by the extension): an https link that is itself on the
// recipe's domains and whose OWN path is a sign-in path (Auth.js /api/auth/callback/<provider>?token=..&callbackUrl=https%3A..)
// is the link, not a tracker: its encoded callbackUrl is where the site goes AFTER the token, so unwrapping it would open the
// destination without the token (S5 loop 2, OpenStatus: the reader opened /overview and the session never began).
function signInMagicPick(links, domains, opts) {
  const selfFirst = !!(opts && opts.selfFirst);
  const LINKY = /(magic|sign[-_ ]?in|sign[-_ ]?up|signup|log[-_ ]?in|login|verif|confirm|auth|callback|passwordless|one[-_ ]?time|otp|token|activate|create[-_ ]?account|continue to)/i;
  const BAD = /(unsub|preferences?|privacy|terms|help|support|reset|\bpassword\b|report|abuse|feedback|survey)/i;
  const seen = [];
  for (const l of (Array.isArray(links) ? links : []).slice(0, 200)) {
    if (!l || typeof l.href !== "string" || l.href.length > 2000) continue;
    let u;
    try { u = new URL(l.href); } catch (_) { continue; }
    const text = String(l.text || "").slice(0, 200);
    const h = u.hostname.toLowerCase();
    let onDomain = (domains || []).some((d) => signInUnder(h, d));
    let href = u.href;
    let checkPath = u.pathname;
    // Unwrap both off-domain ESP click-trackers and on-domain click-trackers (e.g. Rails Ahoy
    // /ahoy/messages/<id>/click?url=...) so LINKY/BAD inspect the real destination path.
    const selfSignIn = selfFirst && onDomain && u.protocol === "https:" && LINKY.test(u.pathname) && !BAD.test(u.pathname);
    const d = selfSignIn ? null : trackedDest(u, domains);
    if (d) {
      href = d.href;
      onDomain = true;
      try { checkPath = new URL(d.href).pathname; } catch (_) {}
    }
    if (!(LINKY.test(checkPath) || LINKY.test(u.pathname) || LINKY.test(text)) || BAD.test(checkPath) || BAD.test(u.pathname) || BAD.test(text)) continue;
    const kind = u.protocol === "http:" ? "link-not-https"
      : (u.protocol !== "https:" || u.username || u.password || u.port || !onDomain) ? "link-off-domain" : "ok";
    seen.push({ kind, href, tracked: kind === "link-off-domain" });
  }
  const ok = [...new Set(seen.filter((x) => x.kind === "ok").map((x) => x.href))];
  if (ok.length === 1) return { url: ok[0] };
  // navmodel-engine (dev only, with selfFirst; S5 loop 6, Databuddy: a Better Auth sign-in mail held the sign-in link AND other
  // on-domain links with sign-in words, e.g. a "log in" footer): of several on-domain links, the ONE whose own path is a sign-in path
  // and which carries a one-time token parameter (16+ characters) is the sign-in link. Two such links, or none: still several.
  if (ok.length > 1 && selfFirst) {
    const TOKEN_KEY = /^(token|code|otp|t|key|magic|verification_?token|login_?token)$/i;
    const tok = ok.filter((h) => {
      try {
        const u = new URL(h);
        if (!LINKY.test(u.pathname) || BAD.test(u.pathname)) return false;
        for (const [k, v] of u.searchParams) if (TOKEN_KEY.test(k) && String(v).length >= 16) return true;
        return false;
      } catch (_) { return false; }
    });
    if (tok.length === 1) return { url: tok[0] };
  }
  if (ok.length > 1) return { reason: "links-several" };
  if (seen.some((x) => x.kind === "link-not-https")) return { reason: "link-not-https" };
  // ESP click-trackers (brevo/sendgrid/mailchimp) wrap the sign-in link: the visible href is the
  // tracker's domain and the destination rides a redirect. Exactly one tracked https CTA means the
  // run's tab follows it - the landing is verified on-domain before anything acts on the page.
  // a real ESP click-tracker's host is unrelated to the site (link.brevo.com, click.mailer.example.net);
  // a phishing look-alike embeds the site's domain in its host (example.com.evil.example, evil-example.com).
  // Only the former may be followed (the landing check still verifies the destination domain).
  const embedsSite = (href) => {
    try {
      const h = new URL(href).hostname.toLowerCase();
      return (domains || []).some((d) => h.includes(String(d).toLowerCase()));
    } catch (_) { return true; }
  };
  const tracked = [...new Set(seen.filter((x) => x.tracked && x.href.startsWith("https://") && !embedsSite(x.href)).map((x) => x.href))];
  if (ok.length === 0 && tracked.length === 1) return { url: tracked[0], tracked: true };
  if (ok.length === 0 && tracked.length > 1) return { reason: "links-several" };
  if (seen.some((x) => x.kind === "link-off-domain")) return { reason: "link-off-domain" };
  return { reason: "no-link" };
}

// IN-PAGE (the Gmail search tab, ISOLATED world): the newest row's sender address and date, never its text.
// textContent/attributes only (a background tab may never be painted). Self-contained.
function signInGmailNewest() {
  // classic Gmail renders rows as tr.zA; the refreshed UI (and some search views) uses div[role=link] rows.
  // Both carry the sender chip (span[email]) - require it so random div[role=link] controls don't count as rows.
  const rows = [...document.querySelectorAll("tr.zA, div[role='link']")].filter((r) => r.querySelector("span[email]"));
  const body = String((document.body && document.body.textContent) || "");
  const signedIn = body.length > 0 && !/to continue to Gmail|sign in to continue/i.test(body.slice(0, 2000));
  if (!rows.length) return { signedIn, rows: 0 };
  const tr = rows[0];
  const em = tr.querySelector(".yW span[email]") || tr.querySelector("span[email]");
  const dt = tr.querySelector("td.xW span[title]") || tr.querySelector(".xW span[title]");
  let at = null;
  if (dt) {
    const n = Date.parse(String(dt.getAttribute("title") || "").replace(/[  ]/g, " ").replace(/ at /, " "));
    if (Number.isFinite(n)) at = n;
  }
  const th = tr.querySelector("[data-legacy-thread-id]");
  const thread = th ? String(th.getAttribute("data-legacy-thread-id") || "") : "";
  return { signedIn, rows: rows.length, email: em ? String(em.getAttribute("email") || "") : "", thread, at };
}

// IN-PAGE (the Gmail tab, the conversation open, ISOLATED world): the links of the newest open message only
// (the last expanded body), as {href, text}. Never posted or logged: background.js keeps at most the one it opens.
function signInGmailLinks() {
  // Gmail renders the message body either inline (div.a3s) or inside a same-origin iframe (HTML
  // mail is sandboxed there). Walk div.a3s and iframes in DOM order and keep the LAST body that
  // carries a link: the newest open message, whether it renders inline or in the frame.
  let last = null;
  for (const el of document.querySelectorAll("div.a3s, iframe")) {
    if (el.tagName === "IFRAME") {
      try {
        const b = el.contentDocument && el.contentDocument.body;
        if (b && b.querySelector("a[href]")) last = b;
      } catch (_) { /* cross-origin frame: never ours */ }
    } else {
      last = el;
    }
  }
  if (!last) return { none: true, a3s: document.querySelectorAll("div.a3s").length, iframes: document.querySelectorAll("iframe").length };
  const links = [...last.querySelectorAll("a[href]")].slice(0, 200)
    .map((a) => ({ href: String(a.href || a.getAttribute("href") || ""), text: String(a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200) }));
  if (!links.length) return { none: true, a3s: document.querySelectorAll("div.a3s").length, iframes: document.querySelectorAll("iframe").length };
  return links;
}

// ---------------- emailed-code sender discovery (docs/agent-sign-in.md "Finding the code's sender") ----------------
// No sender named (the recipe's signIn.emailCode.from, --email-from), or the named one showed no code: after this run
// pressed the site's send-code button, the profile's own Gmail search page (in:inbox, never Spam or Trash; `after:` the
// press) is read once more, rows only. Exactly one message received after the press, whose sender name/address or
// subject names the site, with exactly one code-shaped token in its subject or list snippet, gives the code and its
// sender's domain; anything else stops with a fixed reason. No message is opened, nothing is clicked in Gmail, and
// the rows never leave background.js: only the code (typed into the site) and the sender's domain (an event).

// Free-mail and mail-service hosts: a sender there is a person (or anyone), never the site's own sender domain.
const SIGNIN_FREEMAIL = ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com",
  "me.com", "aol.com", "proton.me", "protonmail.com", "qq.com", "163.com", "126.com", "gmx.com", "mail.com", "yandex.ru"];
// Labels too generic to say which site a message is from.
const SIGNIN_GENERIC_LABELS = ["www", "app", "api", "apps", "platform", "console", "dashboard", "portal", "cloud", "mail",
  "email", "gmail", "google", "github", "microsoft", "login", "auth", "account", "accounts", "noreply", "support", "the",
  "dev", "developer", "developers", "com", "net", "org", "inc", "team", "service", "services", "info", "news"];

// A sender address or domain -> its domain (lower-case), or null. Never the part before the @.
function signInSenderDomain(x) {
  const s = String(x || "").trim().toLowerCase();
  const d = s.includes("@") ? s.slice(s.lastIndexOf("@") + 1) : s;
  if (d.length > 253 || !/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/.test(d) || /(^|\.)-|-(\.|$)/.test(d)) return null;
  return d;
}

// The words a message from this site would carry: the site's name and each domain's registrable label
// (platform.kimi.ai -> kimi, moonshot.cn -> moonshot, example.co.uk -> example), 3+ characters, not generic.
function signInSiteLabels(site, domains) {
  const out = new Set();
  for (const w of String(site || "").toLowerCase().split(/[^a-z0-9]+/)) if (w.length >= 3) out.add(w);
  for (const d of Array.isArray(domains) ? domains : []) {
    const parts = String(d || "").toLowerCase().split(".").filter(Boolean);
    if (parts.length < 2) continue;
    const sld = parts.length >= 3 && /^(co|com|net|org|ac|gov|edu)$/.test(parts[parts.length - 2]) ? parts[parts.length - 3] : parts[parts.length - 2];
    if (sld && sld.length >= 3) out.add(sld);
  }
  return [...out].filter((w) => !SIGNIN_GENERIC_LABELS.includes(w) && /^[a-z0-9-]+$/.test(w));
}

// Does the text name the site? A label of 4+ characters anywhere; a 3-character one as a whole word.
function signInNamesSite(text, labels) {
  const t = String(text || "").toLowerCase();
  return labels.some((w) => w.length >= 4 ? t.includes(w) : new RegExp(`(^|[^a-z0-9])${w}([^a-z0-9]|$)`).test(t));
}

// rows: [{emails: [addresses], name, subject, snippet, at (ms, the row's own date)}] from signInGmailRows.
// o: {site, domains, sentAt (ms: the send-code press), now, windowMin (default 5)}.
// -> {code, sender (a domain)} or {reason: "no-code" | "code-sender-ambiguous"}. Pure.
function signInCodeSender(rows, o = {}) {
  const labels = signInSiteLabels(o.site, o.domains);
  const sentAt = Number(o.sentAt), now = typeof o.now === "number" ? o.now : Date.now();
  if (!labels.length || !Number.isFinite(sentAt)) return { reason: "no-code" };
  const win = Math.min(15, Math.max(1, Number(o.windowMin) || 5)) * 60000;
  // Gmail's row date has minutes only: a message in the press's own minute shows that minute (`after:` the press, in
  // the search itself, keeps out one from earlier in that minute). A row with no readable date is never taken.
  const floor = sentAt - (sentAt % 60000);
  const fresh = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r.at === "number" && Number.isFinite(r.at) &&
    r.at >= floor && r.at <= Math.min(now + 60000, sentAt + win));
  const hits = fresh.filter((r) => {
    const emails = Array.isArray(r.emails) ? r.emails.map((e) => String(e || "").toLowerCase()).filter(Boolean) : [];
    return signInNamesSite(r.name, labels) || signInNamesSite(r.subject, labels) || emails.some((e) => signInNamesSite(e, labels));
  });
  if (!hits.length) return { reason: "no-code" };
  if (hits.length > 1) return { reason: "code-sender-ambiguous" };
  // From here on the one message is there: `final` says more waiting won't change the answer.
  const r = hits[0];
  const emails = [...new Set((r.emails || []).map((e) => String(e || "").toLowerCase()).filter(Boolean))];
  if (emails.length !== 1) return { reason: "code-sender-ambiguous" }; // a conversation with several senders
  const sender = signInSenderDomain(emails[0]);
  if (!sender || !/^[^@\s]+@[^@\s]+$/.test(emails[0])) return { reason: "no-code", final: true };
  if (SIGNIN_FREEMAIL.some((f) => sender === f || sender.endsWith("." + f))) return { reason: "no-code", final: true };
  const codes = new Set();
  for (const m of `${String(r.subject || "")} \n ${String(r.snippet || "")}`.matchAll(/(?<![0-9A-Za-z])\d{4,8}(?![0-9A-Za-z])/g)) codes.add(m[0]);
  if (!codes.size) return { reason: "no-code", final: true };
  if (codes.size > 1) return { reason: "code-sender-ambiguous" };
  return { code: [...codes][0], sender };
}

// IN-PAGE (the Gmail search tab, ISOLATED world): each result row's sender(s), sender name, subject, list snippet and
// date, for signInCodeSender only (it stays in background.js; nothing of it is logged, posted or kept). Reads the
// search results page only: no row is opened, nothing is clicked. textContent (a background tab may never be painted).
function signInGmailRows() {
  const body = String((document.body && document.body.textContent) || "");
  const signedIn = body.length > 0 && !/to continue to Gmail|sign in to continue/i.test(body.slice(0, 2000));
  const txt = (el) => (el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "");
  const rows = [];
  for (const tr of [...document.querySelectorAll("tr.zA")].slice(0, 50)) {
    const ems = [...tr.querySelectorAll("span[email]")];
    const name = ems.map((e) => String(e.getAttribute("name") || e.textContent || "").trim()).join(", ").slice(0, 200);
    const dt = tr.querySelector("td.xW span[title]") || tr.querySelector(".xW span[title]");
    let at = null;
    if (dt) {
      const n = Date.parse(String(dt.getAttribute("title") || "").replace(/[  ]/g, " ").replace(/ at /, " "));
      if (Number.isFinite(n)) at = n;
    }
    rows.push({
      emails: ems.map((e) => String(e.getAttribute("email") || "")).filter(Boolean).slice(0, 5),
      name,
      subject: txt(tr.querySelector(".bog")).slice(0, 300),
      snippet: txt(tr.querySelector(".y2")).replace(/^[-–—\s]+/, "").slice(0, 300),
      at,
    });
  }
  return { signedIn, rows };
}

// ---------------- in-page (self-contained) ----------------
// arg: {where: "site"|"provider", provider, profile (the Chrome profile's email), providers (SSO to try, in order),
//       listed (the providers the recipe's signIn.sso names: SSO with any other needs policy sign_up),
//       domains, policy {sign_in, sign_up, accept_terms, email_codes, magic_links}, emailCode (the recipe configures
//       a sender), discover (no sender needed for an emailed code: background.js finds it), code (an emailed code to type), signup (a sign-up this run started),
//       tried {sso, autofill, email, code, link}}.
// Returns {route, outcome: "clicked"|"filled"|"need-code"|"need-link"|"stopped", reason?, termsUrl?, provider?}.
function signInPage(arg) {
  const a = arg || {};
  const pol = a.policy || {};
  const tried = a.tried || {};
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const lower = (s) => norm(s).toLowerCase();
  // A control's own words: icon-font glyph names inside it ("login", "arrow_forward": Material / Quasar icons) left out.
  const ICON = '[aria-hidden="true"], svg, .material-icons, .material-icons-outlined, .material-icons-round, .material-symbols-outlined, .material-symbols-rounded, .q-icon, i[class*=icon], i[class*="fa-"]';
  const plain = (el) => {
    let icon = null;
    try { icon = el.querySelector ? el.querySelector(ICON) : null; } catch (_) { /* old engine */ }
    if (!icon) return el.innerText;
    const parts = [];
    const walk = (n) => {
      for (const c of n.childNodes || []) {
        if (c.nodeType === 3) parts.push(c.textContent);
        // a display:contents wrapper has no box of its own but its words are shown (Supermemory: Continue with Google)
        else if (c.nodeType === 1 && !c.matches(ICON) && (visible(c) || (typeof getComputedStyle === "function" && getComputedStyle(c).display === "contents"))) walk(c);
      }
    };
    walk(el);
    return parts.join(" ");
  };
  // An icon button that is only an <img alt="Google"> has no words of its own: the image's alt is its name.
  const imgAlt = (b) => { try { const i = b.querySelector && b.querySelector("img[alt]"); return i ? i.getAttribute("alt") : ""; } catch (_) { return ""; } };
  const label = (b) => norm(b.getAttribute("aria-label") || plain(b) || b.value || b.getAttribute("title") || imgAlt(b) || "");
  const all = (sel, root) => { try { return [...(root || document).querySelectorAll(sel)]; } catch (_) { return []; } };
  // the light DOM and every open shadow root under it (a sign-in modal a web component draws: Jina)
  const deepAll = (sel, root) => {
    const out = [];
    const visit = (r, depth) => {
      try { out.push(...r.querySelectorAll(sel)); } catch (_) { return; }
      if (depth > 6) return;
      for (const x of r.querySelectorAll("*")) if (x.shadowRoot) visit(x.shadowRoot, depth + 1);
    };
    visit(root || document, 0);
    return out;
  };
  const vis = (sel, root) => all(sel, root).filter(visible);
  // Really on screen: not display:none / visibility:hidden / opacity 0 anywhere up the tree, a usable size, and not
  // parked off the page. reCAPTCHA keeps its challenge frame ("recaptcha challenge expires in two minutes") loaded in a
  // hidden container at top:-10000px on every page that uses it; that is not a CAPTCHA shown to anyone.
  // min: the smallest width/height that counts as shown. 20 for CAPTCHA widgets; payment frames pass 8, because
  // Stripe's one-line Card Element frame is a single text line tall (19.2px at 16px) while its hidden helper frames are
  // 1px (click lab, 2026-12-07).
  const shown = (el, min = 20) => {
    if (!visible(el)) return false;
    try {
      if (typeof getComputedStyle === "function") {
        for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
          if (cs.opacity !== "" && cs.opacity != null && parseFloat(cs.opacity) === 0) return false;
        }
      }
      if (typeof el.getBoundingClientRect === "function") {
        const r = el.getBoundingClientRect();
        if (r.width < min || r.height < min) return false;
        const sx = window.scrollX || 0, sy = window.scrollY || 0;
        if (r.bottom + sy <= 0 || r.right + sx <= 0) return false; // above or left of the page: parked
      }
    } catch (_) { return true; } // can't tell: treat it as shown (stop)
    return true;
  };
  const stop = (route, reason) => ({ route, outcome: "stopped", reason });
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
  const PROVIDER_HOST = /^https:\/\/(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|github\.com\/login)(\/|\?|$)/i;
  const chrome_ = (el) => !!el.closest("footer, nav, header, [role=contentinfo], [role=navigation], [role=banner]");
  const cookieBanner = (el) => !!el.closest('[id*=cookie i], [class*=cookie i], [aria-label*=cookie i], [id*=consent i], [class*=consent i], [id*=gdpr i], [class*=gdpr i]');
  const disabled = (el) => el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
  const SSO_ALL = ["google", "github", "microsoft"];
  // an <a> with no href and a click handler is a button too (Zilliz's "Continue with Google")
  const ctrlSel = "button, a[href], a:not([href]), [role=button], [role=link], input[type=submit], input[type=button]";
  // A provider button may also be a div / span / li a script made clickable (an onclick attribute, tabindex >= 0, or
  // where a pointer cursor starts) holding no real control and only a short text: Jina's login modal.
  const pointerStart = (el) => {
    if (typeof getComputedStyle !== "function") return false;
    try {
      if (getComputedStyle(el).cursor !== "pointer") return false;
      const p = el.parentElement;
      return !p || getComputedStyle(p).cursor !== "pointer";
    } catch (_) { return false; }
  };
  let ssoSeen = null;
  const ssoCandidates = () => {
    if (ssoSeen) return ssoSeen;
    const hard = deepAll(ctrlSel);
    const soft = deepAll("[onclick], [tabindex], div, span, li").filter((el) => {
      if (el.matches(ctrlSel) || String(el.textContent || "").length > 80 || all(ctrlSel, el).length) return false;
      const ti = el.getAttribute("tabindex");
      return el.hasAttribute("onclick") || (ti != null && /^\d+$/.test(ti.trim())) || pointerStart(el);
    });
    // An <a> with no href drawn display:contents has no box of its own, its picture and words do (io.net's provider
    // anchors, 2026-12-20): shown when a child is.
    const shownA = (el) => visible(el) || (el.tagName === "A" && !el.hasAttribute("href") && [...(el.children || [])].some(visible));
    return (ssoSeen = [...hard, ...soft].filter(shownA));
  };
  // A control with no role of its own: an <a> with no href, or a div / span / li a script made clickable (ssoCandidates'
  // soft ones). Its provider may be named by any of its words, aria-label, title or picture (io.net: <a>Google</a> with
  // a click handler, under "Login with Email"; the aria-label may be a test hook like "google-login").
  const bareCtl = (b) => (b.tagName === "A" && !b.hasAttribute("href")) || !b.matches(ctrlSel);
  const click = (el) => {
    if (el.tagName === "A" && el.hasAttribute("target")) el.removeAttribute("target"); // links open in the same tab
    try { el.scrollIntoView({ block: "center" }); } catch (_) {}
    el.click();
  };
  // The press a mouse makes (pointer/mouse down and up, then one click): Google's account chooser ignores a bare
  // click() and acts on the down/up sequence. Page-level events only, never trusted (CDP) input; still one click.
  const press = (el) => {
    try { el.scrollIntoView({ block: "center" }); } catch (_) {}
    try { if (typeof el.focus === "function") el.focus(); } catch (_) {}
    let at = {};
    try { const r = el.getBoundingClientRect(); at = { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) }; } catch (_) {}
    const base = { bubbles: true, cancelable: true, composed: true, view: typeof window !== "undefined" ? window : undefined, button: 0, ...at };
    try {
      if (typeof PointerEvent === "function") el.dispatchEvent(new PointerEvent("pointerdown", { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 1 }));
      if (typeof MouseEvent === "function") el.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1 }));
      if (typeof PointerEvent === "function") el.dispatchEvent(new PointerEvent("pointerup", { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 0 }));
      if (typeof MouseEvent === "function") el.dispatchEvent(new MouseEvent("mouseup", { ...base, buttons: 0 }));
    } catch (_) {}
    el.click();
  };
  const setValue = (el, v) => {
    const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value");
    if (d && d.set) d.set.call(el, v); else el.value = v;
    for (const t of ["input", "change"]) el.dispatchEvent(new Event(t, { bubbles: true }));
  };
  const autofilled = (el) => {
    for (const s of [":autofill", ":-webkit-autofill"]) { try { if (el.matches(s)) return true; } catch (_) {} }
    return false;
  };
  const url = String(location.href);
  const path = (() => { try { return new URL(url).pathname.toLowerCase(); } catch (_) { return ""; } })();
  const heads = vis("h1, h2, h3, [role=heading], legend").map((h) => lower(h.innerText));
  const bodyText = lower(document.body ? document.body.innerText : "");

  if (a.where !== "site" && a.where !== "provider") return stop("none", "off-domain");
  // a.only (`keystand signin --route`): "sso" (the SSO button, the provider's chooser and consent), "email" (an
  // emailed code or link), "autofill" (a Chrome-filled password); "auto" or none = every route. Terms follow any.
  const allow = (r) => !a.only || a.only === "auto" || a.only === r;

  // ---- stop lines (both kinds of page) ----
  // A CAPTCHA the person can see (a hard limit: never solved, so it stops the run). One decision for the extension and
  // the Playwright runner: captchaOnPage, copied from src/core/captcha.ts (its comment says what counts and what not).
  // ---- generated from src/core/captcha.ts by deno task build (edit it there, not here) ----
  var CAPTCHA_SEL = [
    "iframe[src*=captcha i]",
    "iframe[src*=recaptcha i]",
    "iframe[src*=hcaptcha i]",
    "iframe[src*=turnstile i]",
    'iframe[src*="challenges.cloudflare.com"]',
    "iframe[src*=arkoselabs i]",
    "iframe[src*=funcaptcha i]",
    "iframe[src*=geetest i]",
    'iframe[src*="captcha.qq.com"]',
    'iframe[src*="captcha.qcloud.com"]',
    "iframe[src*=tcaptcha i]",
    'iframe[src*="dun.163"]',
    'iframe[src*="captcha.aliyuncs.com"]',
    "iframe[src*=aliyuncaptcha i]",
    "iframe[title*=captcha i]",
    "iframe[title*=challenge i]",
    ".g-recaptcha",
    ".h-captcha",
    ".cf-turnstile",
    "[data-sitekey]",
    "[id*=arkose i]",
    "[id*=funcaptcha i]",
    "[class*=geetest_]",
    "[id*=geetest i]",
    "[id*=aliyunCaptcha i]",
    "[class*=aliyunCaptcha i]",
    "[id^=nc_][id*=wrapper]",
    ".nc-container",
    ".nc_wrapper",
    "[id*=tcaptcha i]",
    "[class*=tcaptcha i]",
    "[class*=yidun_]",
    ".yidun"
  ].join(", ");
  function captchaOnPage(o) {
    const ANY = "[id*=captcha i], [class*=captcha i]";
    const PARTS = "iframe, canvas, img, [role=slider], [class*=slider i], [class*=puzzle i]";
    const TEXT = /\b(i'?m not a robot|verify (that )?you are (a )?human|are you a robot|drag the (slider|puzzle|piece)|slide (the slider )?to (verify|complete|unlock)|complete the (security|human) (check|verification|challenge)|please complete the captcha)\b|安全验证|拖动滑块|向右滑动|请完成验证|请按住滑块|滑动验证|人机验证/;
    const QUIET = '.grecaptcha-badge, [data-size="invisible"]';
    const lower = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const all = (sel, root) => {
      try {
        return Array.from(root.querySelectorAll(sel));
      } catch (_) {
        return [];
      }
    };
    const deepAll = (sel) => {
      const out = [];
      const visit = (r, depth) => {
        out.push(...all(sel, r));
        if (depth > 6) return;
        for (const x of all("*", r)) if (x.shadowRoot) visit(x.shadowRoot, depth + 1);
      };
      visit(document, 0);
      return out;
    };
    const shown = (el) => {
      try {
        const h = el;
        if (!(h.offsetWidth || h.offsetHeight || el.getClientRects().length)) return false;
        if (typeof getComputedStyle === "function") {
          for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            const cs = getComputedStyle(n);
            if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
            if (cs.opacity !== "" && cs.opacity != null && parseFloat(cs.opacity) === 0) return false;
          }
        }
        if (typeof el.getBoundingClientRect === "function") {
          const r = el.getBoundingClientRect();
          if (r.width < 20 || r.height < 20) return false;
          const sx = globalThis.scrollX || 0, sy = globalThis.scrollY || 0;
          if (r.bottom + sy <= 0 || r.right + sx <= 0) return false;
        }
      } catch (_) {
        return true;
      }
      return true;
    };
    const invisibleFrame = (el) => /[?&]size=invisible\b/i.test(el.getAttribute("src") || "");
    const notChallenge = (el) => /^(INPUT|TEXTAREA|SELECT|BUTTON|A|LABEL|SCRIPT|STYLE|LINK|META|NOSCRIPT)$/i.test(String(el.tagName || "")) || el.getAttribute("role") === "button";
    const quiet = (el) => {
      if (el.closest(QUIET) || invisibleFrame(el)) return true;
      const frames = all("iframe", el);
      return frames.length > 0 && frames.every((f) => invisibleFrame(f) || !!f.closest(QUIET)) && all("canvas, img, [role=slider]", el).length === 0;
    };
    if (deepAll(o.sel).some((el) => !notChallenge(el) && !quiet(el) && shown(el))) return true;
    const generic = (el) => {
      if (notChallenge(el) || quiet(el)) return false;
      const t = lower(el.innerText);
      if (/protected by (re|h)?captcha/.test(t)) return false;
      const parts = all(PARTS, el).filter((p) => !quiet(p));
      return (parts.length > 0 || TEXT.test(t)) && shown(el);
    };
    if (deepAll(ANY).some(generic)) return true;
    return !!o.words && TEXT.test(lower(document.body ? document.body.innerText : ""));
  }
  // ---- end of generated src/core/captcha.ts ----
  // The one sign-up rule set (src/core/consent.ts, the same file the Playwright loop and the Muse guide use): which
  // question a field asks, a field's hard limit, a sign-up form's own submit. Copied in by deno task build, through
  // src/core/consent_fields.ts (only these three and what they use).
  const consentRules = (() => {
  // ---- generated from src/core/consent_fields.ts by deno task build (edit src/core/consent.ts, not here) ----
  var norm = (s) => (s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
  var TERMS_WORDS = /\b(terms|conditions|privacy|polic(?:y|ies)|eula|agreements?|acceptable use|aup|code of conduct|i agree|i accept)\b/i;
  var TERMS_DOC = /\b(terms(?: of (?:service|use))?|terms (?:and|&) conditions|conditions of use|privacy (?:policy|notice|statement)|user agreement|eula|acceptable use(?: policy)?|aup|(?:\w+ )?(?:service|user|platform|licen[sc]e|subscription|customer|processing) agreement|api terms)\b/i;
  var TERMS_NAMED = /\b(terms|conditions|privacy|polic(?:y|ies)|eula|agreements?|acceptable use|aup|code of conduct)\b/i;
  var AGE_WORDS = /\b(?:over|at least|older than|above|under) (?:the age of )?\d{2}\b|\b(?:1[3-9]|2[01])\b|\b\d{2}\s*\+|years? (?:old|of age)|\bage\b|\badults?\b|\bparent|\bguardian/i;
  var MARKETING_WORDS = /\b(news ?letters?|marketing|promotions?|promotional|product (?:updates?|news)|updates?|news|offers?|tips|e-?mails?|communications?|subscribe|contact me|sms|text messages?|receive|sales)\b/i;
  var DATA_WORDS = /\b(research|participat\w*|surveys?|data[\s-]*shar\w*|shar(?:e|ing)|third[\s-]*part(?:y|ies)|partners?|improve\w*|train(?:ing)?|analytics|tracking|personali[sz]\w*)\b/i;
  var ROBOT_WORDS = /\b(robot|human|captcha)\b/i;
  var COOKIE_WORDS = /\bcookies?\b/i;
  var SESSION_WORDS = /\b(remember|trust|keep me|stay (?:signed|logged))\b/i;
  var CONSENT_WORDS = /\b(agree|accept|consent|acknowledge|opt[\s-]?in|gdpr)\b/i;
  var OPTIONAL_WORDS = /\(optional\)|\boptional\b/i;
  function boxKind(label) {
    const t = norm(label);
    if (!t) return "none";
    const terms = TERMS_WORDS.test(t.replace(/\bcookies? polic(?:y|ies)\b/gi, "cookie"));
    if (COOKIE_WORDS.test(t) && !TERMS_DOC.test(t.replace(/\bcookies? polic(?:y|ies)\b/gi, ""))) return "cookie";
    if (ROBOT_WORDS.test(t)) return "robot";
    if (AGE_WORDS.test(t)) return "age";
    if (COOKIE_WORDS.test(t)) return "cookie";
    if (DATA_WORDS.test(t)) return "data";
    if (SESSION_WORDS.test(t)) return "session";
    const named = TERMS_NAMED.test(t);
    if (terms && t.length <= 300 && (named || !MARKETING_WORDS.test(t))) {
      return MARKETING_WORDS.test(t) ? "terms+marketing" : "terms";
    }
    if (MARKETING_WORDS.test(t)) return "marketing";
    if (terms || CONSENT_WORDS.test(t)) return "consent";
    return "none";
  }
  var isBox = (c) => /^(checkbox|switch)$/i.test(c.kind);
  function signupSubmit(label, strict = false) {
    const t = norm(label);
    if (/^(complete|finish|confirm) (your )?(sign[\s-]?up|registration|your account)$/i.test(t)) return true;
    if (strict) return false;
    return /^(?:complete|finish|submit|confirm)?\s*(?:my\s+)?(?:sign[\s-]?up|registration|register)\b|^create (?:my |your |an? )?(?:free )?account\b|^complete (?:your )?(?:account|profile|registration)\b/i.test(t);
  }
  var PERSON_NAME = /\b(your|full|first|last|sur|family|given|display|legal|preferred)[\s_-]*name\b|\b(first|last|sur|family|given|display|full)name\b|\bgiven[\s_-]*name\b|\bwhat (should|do) we call you\b|\bwhat'?s your name\b|\bhow should we (address|call) you\b|\bperson[\s_-]*name\b|\bautocomplete[:=]\s*(name|given-name|family-name|additional-name|nickname)\b/i;
  var NOT_PERSON_NAME = /\b(key|token|secret|credential|project|organi[sz]ation|org|company|team|workspace|app|application|site|bot|webhook|client|database|db|cluster|instance|collection|index|dataset|repo|repository|environment|namespace|bucket|service|sandbox|deployment|pipeline|agent|workflow|folder)\b|\bname (your|the|a|this)\b|\bnew[\s_-]*name\b/i;
  var USERNAME = /\b(user ?name|handle|login ?name|screen ?name)\b|\bautocomplete[:=]\s*username\b/i;
  var EMAIL_WORDS = /\be-?mail\b/i;
  var ASKS = [
    [
      "organization name",
      /\b(organi[sz]ation|company|workspace|team|business|org)\s*(name|title)\b|\bname of (your|the) (organi[sz]ation|company|team|workspace|business)\b|\bhow should we call your (organi[sz]ation|company|team|workspace)\b/i
    ],
    [
      "project name",
      /\b(first |new )?project\s*name\b|\bname (your|the|a) (first )?project\b/i
    ],
    [
      "team size",
      /\b(team|company|org\w*|business)\s*size\b|\bhow (big|large) is your (team|company|org\w*)\b|\bhow many (people|employees|developers|engineers|members)\b|\bnumber of (employees|people|developers|engineers|seats)\b/i
    ],
    [
      "role",
      /\b(your )?(role|job ?(title|type|function|category)|position|occupation|seniority)\b|\bwhat (do|best describes what) you do\b|\bwhat best describes you\b|\bwhich best describes you\b|\bi am a\b/i
    ],
    [
      "company",
      /\b(company|employer|workplace|where do you work|your organi[sz]ation)\b/i
    ],
    [
      "how you heard",
      /how (did|do) you (hear|find|learn|know|discover)|where did you (hear|find|learn)|heard (about|of) us|referral source|referred by/i
    ],
    [
      "linkedin",
      /linked ?in/i
    ],
    [
      "phone",
      /\b(phone|mobile|telephone|cell ?phone|tel)\b/i
    ],
    [
      "birthday",
      /birth ?day|date of birth|\bdob\b|\bbirth ?date\b|\bhow old\b|\byour age\b|\bage\b/i
    ],
    [
      "address",
      /\b(street|postal|post ?code|zip(?: ?code)?|(?:home|billing|mailing|postal|street|your) address|address line|city|country of residence)\b/i
    ],
    [
      "survey",
      /what (do|will|would|are) you (plan|want|hope|intend|going|using|building|working)|\buse ?cases?\b|what brings you|primary goal|your goals?\b|tell us (about )?(yourself|you|more)|what are you (building|working on|looking)|\bindustry\b|\b(experience|skill) level\b|\bhow experienced\b|\bwhat will you use\b|\binterested in\b|\b(your|main|primary) interests?\b|\bwhat (kind|type) of (machine learning|ml|ai|work|projects?)\b|\b(project|product) stage\b|\bwhat stage\b|\bstage (is|of) your\b/i
    ]
  ];
  function fieldAsks(words) {
    const t = norm(words.join(" . "));
    if (!t) return null;
    if (USERNAME.test(t) && !EMAIL_WORDS.test(t)) return "username";
    if (PERSON_NAME.test(t) && !NOT_PERSON_NAME.test(t)) return "person name";
    for (const [kind, re] of ASKS) if (re.test(t)) return kind;
    return null;
  }
  function hardStop(c) {
    const t = norm(c.label), ty = (c.type ?? "").toLowerCase();
    if (isBox(c)) return boxKind(t) === "robot" ? "captcha" : null;
    if (!/^(field|textbox|input|textarea)$/i.test(c.kind)) return null;
    if (ty === "password" || /\bpassword\b/i.test(t)) return "password";
    if (ty === "card" || /\b(card number|credit card|cvc|cvv|expiry date)\b/i.test(t)) return "payment";
    if (ty === "tel" || /\b(phone|mobile)\b/i.test(t) && !OPTIONAL_WORDS.test(t)) return "phone";
    if (ty === "otp" || /\b(verification|one[\s-]time|security|confirmation) (code|pin)\b|\botp\b|\b\d[\s-]digit code\b/i.test(t)) return "emailed-code";
    return null;
  }
  // ---- end of generated src/core/consent_fields.ts ----
    return { fieldAsks, hardStop, signupSubmit };
  })();
  const CODE_SEL = 'input[autocomplete=one-time-code], input[name*=code i], input[id*=code i], input[placeholder*=code i], input[name*=otp i], input[id*=otp i], input[aria-label*=code i]';
  const PASSKEY = /\b(passkeys?|security key|webauthn|face id|touch id|windows hello|use your (fingerprint|face|screen lock))\b/;
  // A code field: by its attributes, or by the label it is shown with (<label for>, a wrapping label,
  // aria-labelledby: GoDaddy's "6-digit code" has none of the attributes), or a short numeric one-time box.
  const labelText = (el) => {
    const parts = [];
    try { for (const l of el.labels || []) parts.push(l.innerText || l.textContent || ""); } catch (_) {}
    if (!parts.length && el.id) {
      try { for (const l of document.querySelectorAll("label[for]")) if (l.getAttribute("for") === el.id) parts.push(l.innerText || l.textContent || ""); } catch (_) {}
    }
    for (const id of String(el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)) {
      const n = document.getElementById(id);
      if (n) parts.push(n.innerText || n.textContent || "");
    }
    return lower(parts.join(" "));
  };
  // "code" in a name or placeholder is also a postcode, zip, promo or country code: never a one-time code, unless the
  // field says so itself (WeatherAPI's dashboard: a "City, postcode" search box under an "add an authenticator app" banner).
  const NOT_OTP = /(post(al)?|zip|area|country|dial(ing)?|promo|coupon|discount|voucher|referr?al|invite)[\s_-]*code/i;
  const otherCode = (el) => !el.matches("input[autocomplete=one-time-code]")
    && NOT_OTP.test([el.getAttribute("name"), el.getAttribute("id"), el.getAttribute("placeholder"), el.getAttribute("aria-label"), labelText(el)].join(" "));
  const codeLike = (el) => !otherCode(el) && (el.matches(CODE_SEL)
    || /\b(code|otp|one-time|passcode|verification code|security code)\b/.test(labelText(el))
    || (el.getAttribute("inputmode") === "numeric" && /^[4-8]$/.test(el.getAttribute("maxlength") || "")));
  const codeFields = vis("input").filter((el) => codeLike(el) && !["hidden", "checkbox", "radio", "submit", "button", "password", "email", "tel"].includes(el.type));
  const splitBoxes = vis('input[maxlength="1"]').filter((el) => !["checkbox", "radio", "hidden"].includes(el.type));
  // A one-time code split over one-character boxes (Zilliz: six boxes, one digit each) is ONE code field: 4 to 8
  // visible text/tel/number inputs that each take one character, next to each other (no other field between them, the
  // same form, their common parent at most 3 levels up). Never password boxes. Exactly one such group, else
  // "several" (the human's) or null.
  const codeGroup = (() => {
    const one = (el) => el.getAttribute("maxlength") === "1" || el.maxLength === 1;
    const typeOk = (el) => ["text", "tel", "number", ""].includes(String(el.getAttribute("type") || "").toLowerCase());
    const fields = vis("input, textarea, select").filter((el) => !["hidden", "checkbox", "radio", "submit", "button", "image", "reset"].includes(String(el.type || "").toLowerCase()));
    const depth = (anc, el) => { let d = 0; for (let q = el.parentElement; q && q !== anc; q = q.parentElement) d++; return d; };
    const near = (x, y) => {
      let p = x.parentElement;
      for (let i = 0; p && i < 3; p = p.parentElement, i++) if (p.contains(y)) return depth(p, y) < 3;
      return false;
    };
    const groups = [];
    let run = [];
    for (const el of fields) {
      const ok = String(el.tagName).toUpperCase() === "INPUT" && one(el) && typeOk(el);
      if (!ok) { if (run.length) groups.push(run); run = []; continue; }
      const prev = run[run.length - 1];
      if (prev && (prev.form !== el.form || !near(prev, el))) { groups.push(run); run = []; }
      run.push(el);
    }
    if (run.length) groups.push(run);
    const fit = groups.filter((g) => g.length >= 4 && g.length <= 8);
    return fit.length === 1 ? fit[0] : fit.length > 1 ? "several" : null;
  })();
  const inGroup = (el) => Array.isArray(codeGroup) && codeGroup.includes(el);
  // Types the code into the group, one character per box: first as one paste into the first box (sites that spread a
  // pasted code over the boxes themselves), else each box gets its digit with the key and input events typing makes.
  // true when every box then holds its character (these are code boxes, never a password).
  const fillGroup = (boxes, code) => {
    const chars = [...String(code)];
    if (chars.length !== boxes.length) return false;
    const holds = () => boxes.every((b, i) => b.value === chars[i]);
    try { boxes[0].focus(); } catch (_) {}
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", String(code));
      boxes[0].dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true, composed: true }));
    } catch (_) { /* no DataTransfer: type instead */ }
    if (holds()) return true;
    boxes.forEach((b, i) => {
      const ch = chars[i];
      const o = { key: ch, code: /\d/.test(ch) ? `Digit${ch}` : `Key${ch.toUpperCase()}`, bubbles: true, cancelable: true, composed: true };
      try { b.focus(); } catch (_) {}
      const key = (type) => { try { b.dispatchEvent(new KeyboardEvent(type, o)); } catch (_) { /* no KeyboardEvent */ } };
      key("keydown");
      try { b.dispatchEvent(new InputEvent("beforeinput", { data: ch, inputType: "insertText", bubbles: true, cancelable: true, composed: true })); } catch (_) {}
      const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(b), "value");
      if (d && d.set) d.set.call(b, ch); else b.value = ch;
      try { b.dispatchEvent(new InputEvent("input", { data: ch, inputType: "insertText", bubbles: true, composed: true })); } catch (_) { b.dispatchEvent(new Event("input", { bubbles: true })); }
      key("keyup");
      b.dispatchEvent(new Event("change", { bubbles: true }));
    });
    return holds();
  };
  const captchaShown = captchaOnPage({ sel: CAPTCHA_SEL, words: true });
  let paySignal = null;
  const stopLine = (() => {
    if (captchaShown) return "captcha";
    // Payment fields actually on screen: Stripe.js, Braintree and PayPal load hidden helper frames on every page of a
    // site that uses them (login included); only a shown card field or payment frame counts.
    const payShown = (sel) => all(sel).some((el) => shown(el, 8));
    paySignal = payShown("input[autocomplete^=cc-]") ? "card-field"
      : payShown('iframe[src*="js.stripe.com"]') ? "stripe-frame"
      : payShown("iframe[src*=braintree i]") ? "braintree-frame"
      : payShown('iframe[src*="paypal.com"]') ? "paypal-frame"
      : /(^|\/)(billing|checkout|payment|payments|upgrade|plans?|pricing|subscribe)(\/|$)/.test(path) ? "path"
      : heads.some((h) => /\b(billing|payment|checkout|upgrade|choose (a|your) plan|select (a|your) plan|subscribe|credit card|add a card)\b/.test(h)) ? "heading"
      : null;
    if (paySignal) return "payment";
    if (heads.some((h) => PASSKEY.test(h))) return "passkey";
    // A provider's passkey / WebAuthn / Touch ID page: by its URL (the same pattern as SIGNIN_PASSKEY_URL), or, on a
    // provider page with no password field and no account list, by its words ("use your fingerprint, face or screen
    // lock"); a GitHub login page's "Sign in with a passkey" button sits beside a password field and is not this.
    if (/^https:\/\/(accounts\.google\.com\/(v\d\/)?signin\/(v\d\/)?challenge\/(pk|sk|webauthn|passkey)(\/|\?|#|$)|github\.com\/sessions\/two-factor\/(webauthn|passkeys?)(\/|\?|#|$)|(login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com)\/([^?#]*\/)?fido(\/|\?|#|$))/i.test(url)) return "passkey";
    if (a.where === "provider" && !vis('input[type="password"]').length && !heads.some((h) => /^(choose|pick|select) an account\b/.test(h))
      && /\b(use your passkey|use a passkey|sign in with (a |your )?passkey|use your (fingerprint|face|screen lock)|touch id|face id|windows hello|security key)\b/.test(bodyText)) return "passkey";
    // (a split code group's boxes are often type=tel: a code field, not a phone number)
    const tel = vis('input[type=tel], input[autocomplete^=tel], input[name*=phone i], input[id*=phone i]').filter((el) => !inGroup(el));
    if (tel.length || heads.some((h) => /\b(phone|sms|text message|mobile number)\b/.test(h))) return "phone";
    if ((codeFields.length || splitBoxes.length >= 4 || codeGroup) && /\b(authenticator|two-factor|2fa|2-step|two-step|totp|verification app|recovery code|backup code)\b/.test(bodyText)) {
      return "authenticator";
    }
    return null;
  })();
  // A sign-up by its URL: /signup, /register, and the page a site shows after a first OAuth sign-in to finish making
  // the account (Novita's ...oauth_signup, in the path or the query).
  const query = (() => { try { return new URL(url).search.toLowerCase(); } catch (_) { return ""; } })();
  // and the step that finishes an account the provider just started (Neuralwatt's /auth/oauth/finish, "Finish creating
  // your account", 2026-12-20): a sign-up page, never a login page
  const finishUrl = /(^|\/)(oauth2?|auth|sso|social|sign-?up|register)\/([^?#]*\/)?finish([-_](sign-?up|signup|registration|account))?(\/|$)|(^|\/)(finish|complete)[-_](sign-?up|signup|registration|account)(\/|$)/.test(path);
  const signupUrl = /(^|[\/_-])(sign-?up|register|join)([\/_-]|$)/.test(path) || /[?&=_-](oauth[_-]?)?sign-?up([&_-]|$)/.test(query) || finishUrl;
  // A new account's first-time page (background.js SETUP_PATH): with a terms box it is the sign-up's last step, the
  // account half made by an earlier run whose provider press this run didn't repeat (Anthropic's /onboarding: full
  // name + "I am at least 18 ... agree to the Terms", Windows run 2026-12-15).
  const setupUrl = /(^|\/)(onboarding|welcome|getting-started|about-you|profile-setup|survey|registration|signup-questions|sign-up-questions)(\/|$)/.test(path);
  const signupPage = heads.some((h) => /\b(sign ?up|create (an |your )?account|register|get started|join)\b/.test(h)) || signupUrl;
  // A provider button's words without a "Last used" badge drawn inside it (Clerk marks the provider this browser used
  // last: "Last used Continue with Google"). Unstripped, that button isn't recognised and the next listed provider is pressed.
  // A button that draws its words twice for a hover effect reads "Sign up with Google Sign up with Google" (New Relic).
  // The badge may sit before or after the words, set off by a comma, dash, dot, bar, colon or brackets, and read "Last
  // used", "Recent", "Recently used" or "Previously used" (Prefect, 2026-12-20: "Sign in with Google, last used"). A
  // badge alone, or badge words inside other words, are left as they are.
  const SSO_BADGE = "(?:last[ -]used|recently used|previously used|used last time|recent)";
  const ssoLabel = (b) => ssoStrip(label(b));
  function ssoStrip(t0) {
    let t = norm(t0);
    for (let i = 0; i < 2; i++) {
      t = t.replace(new RegExp(`^[(\\[]?${SSO_BADGE}[)\\]]?(?:\\s*[,:\\-\u2013\u2014\u00b7|]\\s*|\\s+)(?=\\S)`, "i"), "")
        .replace(new RegExp(`(?<=\\S)(?:\\s*[,:\\-\u2013\u2014\u00b7|]\\s*|\\s+|(?=[(\\[]))[(\\[]?${SSO_BADGE}[)\\]]?\\.?$`, "i"), "");
    }
    return t.replace(/^(.{6,}?)\s+\1$/i, "$1");
  }
  // Every name a roleless control gives (bareCtl): its words, aria-label, title, its picture's alt and svg title, each
  // without a badge. Any one may name the provider.
  const bareNames = (b) => [plain(b), b.getAttribute("aria-label"), b.getAttribute("title"),
    ...all("img[alt]", b).map((i) => i.getAttribute("alt")), ...all("svg title", b).map((x) => x.textContent)]
    .map((t) => ssoStrip(t || "").replace(/\s+(logo|icon)$/i, "")).filter(Boolean);
  // ...and only on the site's own sign-in or sign-up page with no password form shown (a password-first form is the
  // password stop's, never a guess at a roleless control): its address or a heading says so.
  const bareOk = a.where === "site" && !vis('input[type="password"]').length
    && (/(^|[\/_-])(log-?in|sign-?in|signin|login|sign-?up|signup|register|auth|join)([\/_-]|$)/.test(path)
      || heads.some((h) => /\b(log ?in|login|sign ?in|sign ?up|create (an |your )?account|register|welcome back)\b/.test(h)));
  // A control with no words of its own (an icon, a logo image): its name, if any, comes from aria-label, title or alt.
  const wordless = (b) => !norm(plain(b) || b.value || "");
  // Everything a logo-only link says about where it goes and what it shows: href, aria-label, title, its images' alt
  // and src, and its svg titles. Lower case.
  const logoSays = (b) => lower([b.getAttribute("href"), b.getAttribute("aria-label"), b.getAttribute("title"),
    ...all("img", b).flatMap((i) => [i.getAttribute("alt"), i.getAttribute("src")]),
    ...all("svg", b).flatMap((s) => [s.getAttribute("aria-label"), ...all("title", s).map((x) => x.textContent)])].filter(Boolean).join(" "));
  // Google's OAuth host, or the site's own /auth/google-like path (ImageRouter, 2026-12-20: a logo-only <a> to it).
  const GOOGLE_HREF = /^https:\/\/accounts\.google\.com\/(o\/oauth2|signin|v\d\/signin|gsi)(\/|\?|#|$)|(^|\/)(auth|oauth2?|login|log-in|signin|sign-in|sso|social|users\/auth|accounts)\/google(-?oauth2?|_oauth2?)?(\/(login|signin|redirect|start|authorize))?\/?(\?|#|$)/i;
  // Words that make a logo link something else: another provider, or anything that removes, disconnects or leaves.
  const NOT_GOOGLE_SIGNIN = /\b(github|gitlab|bitbucket|microsoft|azure|outlook|apple|facebook|meta|twitter|linkedin|discord|slack|okta|auth0|saml|drive|docs|sheets|calendar|gmail|youtube|play|cloud|analytics|ads|maps|delete|remove|revoke|disconnect|unlink|logout|log-?out|sign-?out|deauthori[sz]e|destroy)\b/;
  const googleLogoLink = (b) => {
    if (b.tagName !== "A" || !wordless(b)) return false;
    const href = b.getAttribute("href") || "";
    const says = logoSays(b);
    if (NOT_GOOGLE_SIGNIN.test(says.replace(/accounts\.google\.com/g, " "))) return false;
    let path = href;
    try { const u = new URL(href, url); path = u.origin === new URL(url).origin ? u.pathname + u.search : u.href; } catch (_) {}
    if (GOOGLE_HREF.test(href) || GOOGLE_HREF.test(path)) return true;
    // no telling address: its picture must name Google (alt, src, aria-label, title, Google's four colours) on a page
    // that offers to sign in at all
    if (!/\b(continue|sign ?in|sign ?up|log ?in|login|signin|signup) with\b|\b(sign ?in|log ?in|sign ?up)\b/.test(bodyText)) return false;
    const fills = new Set(all("[fill]", b).map((x) => String(x.getAttribute("fill")).toLowerCase()));
    if (["#4285f4", "#34a853", "#fbbc05", "#ea4335"].every((c) => fills.has(c))) return true;
    return /(^|[^a-z])google([^a-z]|$)/.test(says.replace(href.toLowerCase(), " "));
  };
  const ssoOf = (b) => {
    // A provider button drawn as its logo alone, under "or continue with" (VLM Run): Google's four colours, no words at all.
    if (b.tagName === "BUTTON" && !label(b) && /\b(continue|sign ?in|sign ?up|log ?in) with\b/.test(bodyText)) {
      const fills = new Set(all("[fill]", b).map((x) => String(x.getAttribute("fill")).toLowerCase()));
      if (["#4285f4", "#34a853", "#fbbc05", "#ea4335"].every((c) => fills.has(c))) return "google";
    }
    for (const p of SSO_ALL) {
      const name = p === "microsoft" ? "(microsoft|azure|outlook)" : p;
      if (new RegExp(`^(((((continue|sign ?in|log ?in|login|sign ?up|signup|register|connect|authenticate|join) )?(with|using|via)|use) )?${name}( account)?|${name} (log ?in|login|sign ?in|signin|sign ?up|signup))$`, "i").test(ssoLabel(b))) return p;
    }
    // A provider link drawn as its logo alone (ImageRouter): Google's by its address or its picture, never another's.
    if (googleLogoLink(b)) return "google";
    return null;
  };
  // An existing account asked to accept changed terms: a heading says so (never body or footer text alone), there is
  // exactly one accept button, and the page is not a sign-in form.
  const TERMS_CHANGED = /\b(updated|new|changes? to|we('ve| have) (updated|changed))\b.{0,40}\b(terms|privacy (policy|notice))\b|\b(terms( of (service|use))?|privacy (policy|notice))\b.{0,30}\b(updated|changed)\b/;
  // A new account's last step, on an address that says nothing about it: its own button reads "Complete signup" (Upstage's
  // /term, with an 18+ box beside the terms boxes). That is a sign-up page for the age box and the terms boxes below.
  const signupFinish = a.where === "site" && vis("button, input[type=submit], [role=button]").filter((b) => !chrome_(b) && !cookieBanner(b)
    && /^complete (your )?(sign ?up|registration)$/i.test(label(b))).length === 1 && !vis('input[type=password]').length;
  // Or a click-to-agree terms step (Voyage's /accept-tos after a Google sign-up, 2026-12-15): an accept-terms address and
  // the page's own "by clicking ..., you agree to the Terms" sentence; the same one-button, no-empty-field rules below.
  const clickAgree = /(^|\/)accept[-_]?(tos|terms)(\/|$)/.test(path)
    && /\bby (clicking|continuing|pressing)\b[^.]{0,60}\byou agree to\b[^.]{0,40}\b(terms|privacy)\b/.test(bodyText);
  // The same step worded by its button (Logfire's /auth/accept-tos: "By selecting Create account, you agree to the Terms of
  // Service"): pressing it makes the account, so it needs sign_up as well as accept_terms.
  const createAgree = /(^|\/)accept[-_]?(tos|terms)(\/|$)/.test(path)
    && /\bby (selecting|clicking|pressing) create (my |an )?account,? you agree to\b[^.]{0,40}\b(terms|privacy)\b/.test(bodyText);
  // Or a heading that asks for the terms review itself, on a page that calls them the latest ones (Luma's keys page).
  const reviewGate = heads.some((h) => /^(please )?review( and accept)? (our|the) terms( of (service|use))? to continue$/.test(h))
    && /\baccept (our |the )?(latest|updated|new) terms\b/.test(bodyText);
  const termsChanged = a.where === "site" && (heads.some((h) => TERMS_CHANGED.test(h)) || clickAgree || createAgree || reviewGate);
  const acceptTerms = termsChanged ? vis("button, input[type=submit], [role=button]").filter((b) => !chrome_(b) && !cookieBanner(b)
    && (createAgree ? /^create (my |an )?account$/i : /^(accept|agree|i (agree|accept)|(accept|agree) (and|&) continue|accept (the )?((new|updated) )?terms|continue)$/i).test(label(b))) : [];
  const termsUpdate = acceptTerms.length === 1 && !vis('input[type=password], input[type=email]').length && !vis(ctrlSel).some(ssoOf);
  // The site's terms checkboxes (never a marketing one, a cookie banner's or one in the page chrome).
  // A "footer"/contentinfo block that sits inside the page's main area, a form or a dialog is part of that form (Kimi puts
  // its terms box in a role=contentinfo block under the email form), not the page's footer.
  const formChrome = (el) => { const c = el.closest("footer, nav, header, [role=contentinfo], [role=navigation], [role=banner]"); return !!c && !c.parentElement?.closest("main, [role=main], form, dialog, [role=dialog]"); };
  const boxes = vis("input[type=checkbox]").filter((el) => !cookieBanner(el) && !formChrome(el));
  const labelOf = (el) => {
    const id = el.getAttribute("id");
    const byFor = id ? all(`label[for="${id.replace(/"/g, "")}"]`)[0] : null;
    const lab = byFor || el.closest("label");
    const own = lower((lab && lab.innerText) || el.getAttribute("aria-label") || (el.parentElement && el.parentElement.innerText) || "");
    // The box's aria-labelledby sentence, when its <label> holds only the start of it and the agreement links follow
    // outside (Atlas Cloud, 2026-12-20: label "By continuing, you agree to our", then the Terms links). Added to the
    // label's own words, so a marketing word anywhere in either still keeps the box out of the terms boxes.
    const by = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map((r) => all(`[id="${r.replace(/"/g, "")}"]`)[0]).filter(Boolean).map((n) => lower(n.innerText)).join(" ");
    return !by ? own : by.includes(own) ? by : lower(own + " " + by);
  };
  const TERMS = /\b(terms( of (service|use))?|privacy (policy|notice|statement)|user agreement|eula|acceptable use policy)\b/;
  const MARKETING = /\b(newsletters?|marketing|promotions?|promotional|offers?|news|updates|tips|communications?|partners?|third[- ]part(y|ies)|surveys?|sms|text messages?|subscribe|share|emails? (me|about))\b/;
  const termsBoxes = boxes.filter((el) => TERMS.test(labelOf(el)) && !MARKETING.test(labelOf(el)));
  // "I am 18 or over" during a sign-up (ElevenLabs' onboarding; decided 2026-12-16): part of accepting terms, so sign_up +
  // accept_terms, recorded like a terms acceptance. Only on the site's own page, in a sign-up (this run's, a sign-up
  // address, or a first-time address that asks the new account's name), and only an unambiguous attestation: one box
  // whose own label confirms 18 or legal majority, or one button that says so. Never with a birth date on the page
  // (nothing is typed or picked), never a box that also opts in to anything.
  const AGE = /\b(18 or (over|older|above)|at least 18|18 years( old| of age)? or (over|older|above)|over (the age of )?18|reached the age of (18|majority|legal majority))\b|(^|\s)18\+/;
  const AGE_SAYS = /^(by (checking|ticking) this box,? )?(i am|i'm|i (hereby )?(confirm|certify)|you confirm|i have reached|confirm (that )?(i am|you are)|yes,? i am)\b/;
  const isAttest = (t) => AGE.test(t) && AGE_SAYS.test(t) && !MARKETING.test(t) && !/\b(receive|e-?mails?|under 18|not (yet )?18|parent|guardian|born|birth)\b/.test(t);
  let ageGate = null;
  {
    const agePath = (() => { try { return new URL(url).pathname.toLowerCase(); } catch (_) { return ""; } })();
    const newName = /(^|\/)(onboarding|welcome|getting-started|about-you|profile-setup)(\/|$)/.test(agePath)
      && vis("input").some((el) => ["text", ""].includes(el.type || "") && /\b(first ?name|last ?name|full ?name|your name|name|firstname|given-name)\b/.test(lower([el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.getAttribute("autocomplete")].join(" "))));
    const signing = a.signup || newName || signupFinish || /(^|[\/_-])(sign-?up|register|join)([\/_-]|$)/.test(agePath);
    const birth = vis("input, select, [role=combobox], [role=spinbutton]").some((el) => el.type === "date"
      || /\b(date of birth|birth ?(date|day|year)?|bday|dob|year you were born)\b/.test(lower([el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.getAttribute("autocomplete"), el.id && (all(`label[for="${el.id.replace(/"/g, "")}"]`)[0] || {}).innerText].filter(Boolean).join(" ").replace(/[_-]/g, " "))));
    if (a.where === "site" && signing && !birth && !vis('input[type="password"]').length) {
      // a drawn checkbox (Radix) is a role=checkbox button with its real input aria-hidden beside it: the button is the box
      const drawn = vis("[role=checkbox]").filter((el) => el.tagName !== "INPUT" && !cookieBanner(el) && !formChrome(el));
      const ageBoxes = [...boxes.filter((el) => el.getAttribute("aria-hidden") !== "true"), ...drawn]
        .filter((el) => isAttest(labelOf(el)) && !TERMS.test(labelOf(el)));
      const btns = vis("button, [role=button], input[type=submit]").filter((b) => !chrome_(b) && !cookieBanner(b) && !disabled(b)
        && label(b).length <= 80 && isAttest(lower(label(b))));
      const box = ageBoxes.length === 1 && ageBoxes[0].checked !== true && ageBoxes[0].getAttribute("aria-checked") !== "true" ? ageBoxes[0] : null;
      const btn = !ageBoxes.length && btns.length === 1 ? btns[0] : null;
      if (box || btn) ageGate = () => {
        if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
        if (pol.age_confirmed !== true) return stop("terms", "age-statement"); // nothing pressed: the human answers it
        click(box || btn);
        return { route: "terms", outcome: "clicked", age: true, termsUrl: null };
      };
    }
  }
  const termsLink = (els) => {
    for (const el of els) {
      const lab = (el.getAttribute("id") && all(`label[for="${el.getAttribute("id").replace(/"/g, "")}"]`)[0]) || el.closest("label") || el.parentElement;
      const link = lab ? all("a[href]", lab).find((x) => /terms/i.test(x.innerText || "")) || all("a[href]", lab)[0] : null;
      if (link) { try { return new URL(link.getAttribute("href"), url).href; } catch (_) {} }
    }
    return null;
  };
  // A terms box in the same block as the provider buttons: one page for both logging in and signing up (Moonshot: the
  // buttons work only once the box is ticked; a new account is made on first use), or a sign-up page laid out the same
  // way. Ticking it accepts terms for what may be a sign-up: sign_up + accept_terms, as on any sign-up page.
  const ssoBlock = (el) => {
    let p = el.parentElement;
    for (let i = 0; p && p !== document.body && i < 7; p = p.parentElement, i++) {
      if (vis(ctrlSel, p).some((b) => ssoOf(b) && !chrome_(b))) return p;
    }
    return null;
  };
  const combinedBoxes = termsBoxes.filter((el) => { const b = ssoBlock(el); return !!b && !b.querySelector("input[type=password]"); });
  const ssoCombined = combinedBoxes.length > 0 && combinedBoxes.length === termsBoxes.length;
  // A terms box that gates the emailed-code submit (Kimi, 2026-12-08: one email box, "Send code" disabled until "Agree
  // to Platform Terms" is ticked, same form; a new account is made on first use): one page for both logging in and
  // signing up too. Every terms box sits in the email box's form (or the nearest block, up to 7 levels, holding it and
  // them), no password field there, exactly one send/continue control, and that control is disabled while a box is
  // unticked. Ticking it accepts terms for what may be a sign-up: sign_up + accept_terms, as on any sign-up page.
  const EMAIL_SEL = 'input[type=email], input[name=email], input[autocomplete~=email], input[autocomplete~=username]';
  const EMAIL_SUBMIT = /^(continue|next|sign ?in|log ?in|sign ?up|send( me)?( a)?( (sign-?in|login|verification))? code|email me a code|continue with email|send( me)?( a)?( (magic|sign-?in|login))? link|email me a( (magic|sign-?in|login))? link)$/i;
  const emailGate = (() => {
    const unticked = termsBoxes.filter((el) => el.checked !== true);
    if (!unticked.length) return null;
    const em = vis(EMAIL_SEL).filter((el) => !el.closest("[role=search]"));
    if (em.length !== 1) return null;
    const holds = (p) => termsBoxes.every((b) => p.contains(b));
    let block = em[0].closest("form");
    if (!block || !holds(block)) {
      block = null;
      for (let p = em[0].parentElement, i = 0; p && p !== document.body && i < 7; p = p.parentElement, i++) if (holds(p)) { block = p; break; }
    }
    if (!block || block.querySelector("input[type=password]")) return null;
    const sub = vis("button, input[type=submit], [role=button]", block).filter((b) => !chrome_(b) && EMAIL_SUBMIT.test(label(b)));
    // the control that sends the code or link when there is one (Kimi also has a disabled "Log in" for the code)
    const sends = sub.filter((b) => /\b(code|link)\b/i.test(label(b)));
    const pick = sends.length ? sends : sub;
    if (pick.length !== 1 || !disabled(pick[0])) return null;
    return { block, email: em[0], unticked };
  })();
  const combined = ssoCombined || !!emailGate;
  // Drive on a sign-in page (background.js, docs/agent-sign-in.md "Driving sign-in pages"): what the page is and,
  // with a.mark, what the marked element is. Reads attributes and labels only; never a field's value; acts on nothing.
  if (a.probe) {
    // the marked element, also inside an open shadow root or a same-origin frame (the snapshot gives those refs)
    const markSel = `[data-keystand-t="${String(a.mark || "").replace(/["\\]/g, "")}"]`;
    const deepFind = (r, depth) => {
      let hit = null;
      try { hit = r.querySelector(markSel); } catch (_) { return null; }
      if (hit || depth > 6) return hit;
      for (const x of r.querySelectorAll("*")) {
        let sub = x.shadowRoot || null;
        if (!sub && (x.tagName === "IFRAME" || x.tagName === "FRAME")) { try { sub = x.contentDocument; } catch (_) { sub = null; } }
        if (sub && (hit = deepFind(sub, depth + 1))) return hit;
      }
      return null;
    };
    const el = a.mark ? deepFind(document, 0) : null;
    let kind = null;
    if (el) {
      const tag = String(el.tagName || "").toLowerCase(), type = String(el.getAttribute("type") || "").toLowerCase();
      const attrs = [el.getAttribute("name"), el.getAttribute("id"), el.getAttribute("autocomplete"), el.getAttribute("placeholder"), el.getAttribute("aria-label")].join(" ").toLowerCase();
      const ac = String(el.getAttribute("autocomplete") || "").toLowerCase();
      // never label(el) on a field: it would read the value (a password)
      const own = tag === "input" || tag === "textarea" || tag === "select"
        ? lower(el.getAttribute("aria-label") || (el.closest("label") ? el.closest("label").innerText : ""))
        : lower(label(el));
      const TERMS_RE = /\b(terms( of (service|use))?|privacy (policy|notice|statement)|user agreement|eula|acceptable use policy)\b/;
      if (tag === "input" && type === "password") kind = "password";
      else if (el.closest(CAPTCHA_SEL) || tag === "iframe") kind = "captcha";
      else if (/^cc-/.test(ac) || el.closest('[data-stripe], [class*=stripe i], [class*=braintree i]')) kind = "payment";
      else if (tag === "input" && inGroup(el)) kind = "code"; // one box of a split code: the group is the code field
      else if ((tag === "input" && (type === "tel" || /^tel/.test(ac))) || /\b(phone|mobile|sms)\b/.test(attrs)) kind = "phone";
      else if (PASSKEY.test(own) || PASSKEY.test(attrs)) kind = "passkey";
      else if (tag === "input" && type === "checkbox") kind = TERMS_RE.test(own) || TERMS_RE.test(lower(el.parentElement ? el.parentElement.innerText : "")) ? "terms" : "checkbox";
      else if (tag === "input" && (type === "email" || /\b(email|username)\b/.test(ac) || /^(email|username|identifier)$/.test(String(el.getAttribute("name") || "").toLowerCase()))) kind = "email";
      else if (tag === "input" && codeFields.includes(el)) kind = "code";
      else if (tag === "input" || tag === "textarea" || tag === "select") kind = "field";
      else kind = ssoOf(el) ? "sso" : "control";
    }
    return { probe: true, stop: stopLine, signup: signupPage, ...(combined ? { combined: true } : {}), termsGate: termsUpdate && !vis("nav, aside, [role=navigation]").length, el: kind, ...(kind === "sso" ? { provider: ssoOf(el) } : {}) };
  }
  // A new account's plan picker (Kan's /onboarding/select-plan "Choose a plan": Solo "Free" already chosen, Team "$8/user/mo",
  // one Continue; robot five 2026-12-27). Only the heading or address said payment: no card field, no payment frame, nothing
  // to type. Right after this run's own sign-up (sign_up on), the ONE plan whose own words say free (or $0) and nothing paid,
  // trial or upgrade is chosen, then the one plain Continue/Next is pressed. A paid plan, a trial, a card, an "Upgrade" or
  // "Checkout" button is never pressed; two free plans, a selected paid plan or two ways on stop as before (the human's).
  if (stopLine === "payment" && (paySignal === "heading" || paySignal === "path")) {
    const fp = freePlanStep();
    if (fp) return fp;
  }
  function freePlanStep() {
    if (a.where !== "site" || a.signup !== true || !pol.sign_up) return null;
    if ((tried.onboard || 0) >= 4) return null;
    if (vis('input[type="password"], input[autocomplete^=cc-], iframe[src*="js.stripe.com"], iframe[src*=braintree i], iframe[src*="paypal.com"]').length) return null;
    const text = lower(document.body.innerText || "");
    if (/\b(card number|credit card|debit card|cvc|cvv|billing address|payment method)\b/.test(text)) return null;
    // nothing to type on a plan page (a filled or empty text field means it is a form of some other kind)
    if (vis("input, select, textarea").some((el) => !["hidden", "radio", "checkbox", "submit", "button"].includes(String(el.type || "").toLowerCase()) && !cookieBanner(el))) return null;
    const PAID = /(?:[$€£¥]\s?[1-9]|[1-9][\d.,]*\s?(?:usd|eur|gbp)\b|\bper (?:month|year|user|seat)\b|\/\s?(?:mo|month|yr|year|user|seat)\b|\b(?:trial|upgrade|pro|premium|team|teams|business|enterprise|paid|subscribe|checkout|buy|purchase)\b)/;
    const FREE = /\bfree\b|[$€£¥]\s?0(?![\d.,]*[1-9])/;
    // every shown text piece of a plan card, a space between pieces (a badge drawn in its own element: "Solo" "Free")
    const spaced = (el) => { const parts = []; const walk = (n) => { for (const c of n.childNodes || []) { if (c.nodeType === 3) parts.push(c.textContent); else if (c.nodeType === 1 && visible(c)) walk(c); } }; walk(el); return parts.join(" "); };
    const isOn = (el) => el.getAttribute("aria-pressed") === "true" || el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true"
      || el.checked === true || (el.getAttribute("data-state") || "") === "checked" || (el.getAttribute("data-headlessui-state") || "").split(" ").includes("checked");
    const opts = vis("button, [role=radio], [role=option], [role=tab], label, input[type=radio]").filter((el) => !chrome_(el) && !cookieBanner(el)
      && !(el.tagName === "INPUT" && el.closest("label")) && !el.closest("[role=radiogroup] [role=radio] *"))
      .map((el) => ({ el, words: lower(el.tagName === "INPUT" ? labelText(el) : spaced(el) || label(el)) }))
      .filter((o) => o.words.length >= 3 && o.words.length <= 400);
    const free = opts.filter((o) => FREE.test(o.words) && !PAID.test(o.words.replace(/[$€£¥]\s?0+(?:[.,]0+)?(?:\s?(?:\/|per)\s?\w+)?/g, " ")) && !disabled(o.el));
    // the plan cards: the free one and at least one priced one; a billing toggle (Monthly / Annual) is not a plan
    const priced = opts.filter((o) => PAID.test(o.words) && !FREE.test(o.words));
    if (free.length !== 1 || !priced.length) return null;
    if (priced.some((o) => isOn(o.el))) {
      // a paid plan shown as chosen: choose the free one instead (one press), never go on with the paid one
      if (isOn(free[0].el)) return null;
    }
    if (!isOn(free[0].el)) {
      click(free[0].el);
      return { route: "onboarding", outcome: "clicked", filled: 1, plan: "free" };
    }
    const GO = /^(continue|next|get started|continue (with|on) (the )?free( plan)?|start for free|choose free|select free|stay on free|go to (the )?(dashboard|app))$/i;
    const go = vis("button, input[type=submit], [role=button]").filter((b) => b.tagName !== "A" && !chrome_(b) && !cookieBanner(b) && GO.test(label(b)));
    if (go.length !== 1 || disabled(go[0])) return null;
    click(go[0]);
    return { route: "onboarding", outcome: "clicked", filled: 0, plan: "free" };
  }
  if (stopLine) return { ...stop("none", stopLine), ...(paySignal && stopLine === "payment" ? { signal: paySignal } : {}) };
  // Drive `fill <ref> {code}` (background.js, after loginTargetProblem said the marked element is a code field): the
  // emailed code into that field, or, when it is one box of a split code, one character per box of its group.
  if (a.fillCode != null) {
    const markSel = `[data-keystand-t="${String(a.mark || "").replace(/["\\]/g, "")}"]`;
    const el = all(markSel)[0] || null;
    if (!el || String(el.tagName).toUpperCase() !== "INPUT") return { filled: false, why: "no-field" };
    if (inGroup(el)) return fillGroup(codeGroup, String(a.fillCode)) ? { filled: true, boxes: codeGroup.length } : { filled: false, why: "group-not-filled" };
    if (!codeFields.includes(el)) return { filled: false, why: "not-a-code-field" };
    try { el.focus(); } catch (_) {}
    setValue(el, String(a.fillCode));
    return { filled: true, boxes: 1 };
  }
  const pw = vis('input[type="password"]');
  // Google's one-line consent: "To continue, Google will share your name, email address, language preference, and
  // profile picture with X." (on the chooser itself for a first sign-up)
  const shareM = bodyText.match(/will share your ([a-z ,]{3,120}?) with /);
  const shareItems = shareM ? shareM[1].split(/,|\band\b/).map((s) => norm(s)).filter(Boolean) : [];

  // Is a consent screen basic identity only? null if so, else the reason kind. Everything inside the page's main
  // content (not footers or menus) is scanned, emails removed first so an address can't trip the word list: any
  // broad word anywhere -> not basic. Then every listed permission must be a known basic-identity line; none
  // listed, or one we don't know -> unknown, which is never basic.
  //
  // Two narrow, provider-specific exceptions (parsed from the page's structure, never by loosening the word list):
  // - GitHub App authorize pages always show "Verify your GitHub identity (<user>)", "Know which resources you can
  //   access" and "Act on your behalf". Those three lines are set aside only when every line of the "Resources on
  //   your account" section (up to the page's buttons) is read-only email/profile, or there is no such section.
  // - Microsoft's "Maintain access to data you have given it access to" (offline_access) is set aside only when
  //   every other listed permission is basic identity (sign you in and read your profile, profile, email, openid).
  // Every other line still goes through the broad-word scan and the known-line check.
  const consentProblem = (withLists, provider) => {
    const leaves = []; // {el, t}: visible text in the main content, in document order (mixed-content text too)
    const push = (el, t) => { const s = lower(t).replace(/[.;:]+$/, ""); if (s) leaves.push({ el, t: s }); };
    const walk = (el) => {
      for (const c of el.children) {
        if (chrome_(c) || !visible(c)) continue;
        if (!c.children.length) { push(c, c.innerText); continue; }
        push(c, [...(c.childNodes || [])].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" "));
        walk(c);
      }
    };
    if (document.body) walk(document.body);
    let items = withLists ? vis("li, [role=listitem]").filter((li) => !chrome_(li)
      && !(li.querySelector("a") && lower(li.querySelector("a").innerText) === lower(li.innerText)))
      .map((li) => lower(li.innerText).replace(/[.;:]+$/, ""))
      .filter(Boolean) : [];
    let boiler = [];
    const GH_BOILER = [/^act on your behalf( learn more)?$/, /^verify your github identity \([a-z0-9][a-z0-9-]{0,38}\)$/, /^know which resources you can access$/];
    const MS_BOILER = [/^maintain access to data you have given it access to$/];
    if (provider === "github" && items.some((t) => GH_BOILER.some((re) => re.test(t)))) {
      const at = leaves.findIndex((l) => /^resources on your account$/.test(l.t));
      if (at >= 0) {
        const RES_OK = /^(email addresses|email address|profile)( \((read|read-only)\))?$|^(read|read-only|learn more)$/;
        for (const l of leaves.slice(at + 1)) {
          if (l.el.closest("button, [role=button], input[type=submit], input[type=button]")) break; // the page's buttons end the section
          if (!RES_OK.test(l.t)) return "consent-not-basic";
        }
      }
      boiler = GH_BOILER;
    }
    if (provider === "microsoft" && items.some((t) => MS_BOILER.some((re) => re.test(t)))) {
      const MS_ID = [/^sign you in( and read your profile)?$/, /^(view|read) your (basic )?profile$/, /^view your email address$/, /^openid$/, /^profile$/, /^email$/];
      const rest = items.filter((t) => !MS_BOILER.some((re) => re.test(t)));
      if (!rest.length || !rest.every((t) => MS_ID.some((re) => re.test(t)))) return "consent-not-basic";
      boiler = MS_BOILER;
    }
    const isBoiler = (t) => boiler.some((re) => re.test(t));
    const mainText = leaves.filter((l) => !isBoiler(l.t)).map((l) => l.t).join("\n").replace(EMAIL, " ");
    const BROAD = /\b(edit|create|delete|modify|manage|write|send|upload|download|full access|all (of )?your|on (your|their|its) behalf|behalf|act as|offline|maintain access|contacts?|calendars?|drive|gmail|mail|mailbox|photos?|youtube|files?|documents?|repos?|repositor(y|ies)|organi[sz]ations?|orgs?|teams?|workflows?|gists?|admin|billing|payments?|ssh|gpg|keys|tokens?|hooks?|notifications|projects?|packages?|codespaces?|deployments?|actions)\b/;
    if (BROAD.test(mainText)) return "consent-not-basic";
    const BASIC = [
      /^(your )?(full )?name( and profile (picture|photo))?$/,
      /^(your )?(primary )?(google account )?email address(es)?( \((read|read-only)\))?$/,
      /^(your )?profile (picture|photo)$/,
      /^(your )?language preference$/,
      /^see your personal info, including any personal info you('|’)ve made publicly available$/,
      /^see your primary google account email address$/,
      /^associate you with your personal info on google$/,
      /^(view|read) your (basic )?profile( info(rmation)?)?$/,
      /^view your email address(es)?$/,
      /^sign you in( and read your profile)?$/,
      /^verify your identity$/,
      /^(read-only access to )?(your )?public (profile|data)( information)?( \(read-only\))?$/,
      /^limited access to your public data$/,
      /^openid$/, /^profile$/, /^email$/,
      // Google's 2026 consent layout personalises the rows: the account's own display name or email as the
      // prefix ("<display name> name and profile picture", "<account email> email address"). The email prefix
      // must look like an address, and the broad-word scan above still rejects any verb-prefixed row
      // ("edit your name and profile picture" trips BROAD before the item check runs).
      /^[a-z0-9 .’'-]{1,60} name and profile (picture|photo)( \(private\))?$/,
      /^[a-z0-9._%+-]+@[a-z0-9.-]+ email address( \(private\))?$/,
    ];
    items = items.filter((t) => !isBoiler(t));
    items.push(...shareItems);
    if (!items.length) return boiler === GH_BOILER ? null : "consent-unknown"; // a GitHub App asking for nothing more
    if (!items.every((t) => t.length <= 120 && BASIC.some((re) => re.test(t)))) return "consent-unknown";
    return null;
  };

  // ---- the provider's own pages: the chooser click and the basic-identity consent, nothing else ----
  if (a.where === "provider") {
    if (!allow("sso")) return stop("none", "no-route");
    if (pw.length) return stop("chooser", "provider-password");
    const actions = vis(ctrlSel).filter((b) => !disabled(b) && !chrome_(b));
    const accept = actions.filter((b) => /^(continue|allow|accept|confirm|authorize( [\w .@-]{1,60})?)$/i.test(label(b)));
    const consentLike = /\b(wants (to )?access|wants additional access|will allow|would like to|is requesting|permissions requested|authorize |will share your|will be able to)\b/.test(bodyText)
      || heads.some((h) => /^authorize\b|\bwants (to )?access\b|^permissions requested\b|^sign in to\b/.test(h));
    const chooserLike = heads.some((h) => /^(choose|pick|select) an account\b/.test(h));
    // One real click on a verified control, for a provider page that ignored the scripted press (trusted_clicks =
    // chooser): return its centre only if that point really is the control.
    const trustedTarget = (el, route, extra) => {
      try { el.scrollIntoView({ block: "center" }); } catch (_) {}
      const r = el.getBoundingClientRect();
      const at = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      const hit = typeof document.elementFromPoint === "function" ? document.elementFromPoint(at.x, at.y) : null;
      if (!hit || !(el === hit || el.contains(hit)) || r.width < 4 || r.height < 4) return stop(route, "chooser-no-effect");
      return { route, outcome: "trusted", provider: a.provider, needTrusted: at, ...extra };
    };
    // "You're signing back in to <app>": a returning user's confirmation (consented before; no new access listed
    // and no share sentence). Only Continue, with sign_in; anything asking for access goes the consent way below.
    const signingBack = (heads.some((h) => /\b(you'?re|you are) signing back in to\b/.test(h))
      || /\b(you'?re|you are) signing back in to\b/.test(bodyText)) && !consentLike && !shareItems.length && !chooserLike;
    if (signingBack) {
      if (!pol.sign_in || !(a.providers || []).includes(a.provider)) return stop("consent", "policy");
      const cont = actions.filter((b) => /^continue$/i.test(label(b)));
      if (cont.length !== 1) return stop("consent", "no-accept-button");
      if (a.trustedAt) return trustedTarget(cont[0], "consent", { returning: true });
      press(cont[0]);
      return { route: "consent", outcome: "clicked", provider: a.provider, returning: true };
    }
    // "Sign in to <app>. Review <app>'s Privacy Policy and Terms of Service": shown to an existing account, e.g. after
    // the app changed its terms. No access is listed or shared. Anything that asks for access is a consent (below).
    const termsOnly = heads.some((h) => /^sign in to\b/.test(h)) && !chooserLike && !shareItems.length
      && /\breview\b.{0,120}\b(privacy policy|terms of service)\b/.test(bodyText)
      && !/\b(wants|will allow|would like|is requesting|permissions|will share|will be able|access)\b/.test(bodyText)
      && !vis("li, [role=listitem], input[type=checkbox]").some((el) => !chrome_(el));
    if (termsOnly) {
      if (!(pol.sign_in && pol.accept_terms) || !(a.providers || []).includes(a.provider)) return stop("consent", "policy");
      const cont = actions.filter((b) => /^continue$/i.test(label(b)));
      if (cont.length !== 1) return stop("consent", "no-accept-button");
      const link = all("a[href]").find((x) => /terms of service/i.test(x.innerText || ""));
      const extra = { returning: true, terms: true, termsUrl: link ? link.getAttribute("href") : null };
      if (a.trustedAt) return trustedTarget(cont[0], "consent", extra);
      press(cont[0]);
      return { route: "consent", outcome: "clicked", provider: a.provider, ...extra };
    }
    if (consentLike && !chooserLike) {
      if (!(pol.sign_up && pol.accept_terms)) return stop("consent", "policy");
      const why = consentProblem(true, a.provider);
      if (why && pol.consent !== "any") return stop("consent", why); // consent = any: broader screens too (recorded)
      if (accept.length !== 1) return stop("consent", "no-accept-button");
      if (a.trustedAt) return trustedTarget(accept[0], "consent", { broad: !!why });
      press(accept[0]);
      return { route: "consent", outcome: "clicked", provider: a.provider, broad: !!why };
    }
    // The account's display name, from the chooser row of the profile's own email (the line that isn't the email or a
    // status like "Signed out"): kept by the background for this run only, to fill a site's first-time name fields.
    const chooserName = (row) => {
      const lines = String(row.innerText || "").split("\n").map(norm).filter(Boolean)
        .filter((t) => !new RegExp(EMAIL.source).test(t) && !/^(signed out|signed in|use another account|remove|switch account)$/i.test(t));
      const n = lines.find((t) => /^[\p{L}][\p{L}\p{M}' .-]{0,58}$/u.test(t) && t.split(" ").length <= 5);
      return n || null;
    };
    // The account chooser: only the entry whose email is exactly the Chrome profile's.
    const profile = lower(a.profile);
    if (!profile) return stop("chooser", "no-profile");
    const emailsOf = (el) => {
      const attr = [el.getAttribute("data-identifier"), el.getAttribute("data-email")].filter(Boolean).map(lower);
      if (attr.length) return attr;
      return (norm(el.innerText).match(EMAIL) || []).map(lower);
    };
    const cands = vis("[data-identifier], [data-email], li, [role=link], [role=button], [role=option], button, a[href], div[tabindex]")
      .filter((el) => !chrome_(el) && emailsOf(el).length === 1);
    if (!cands.length) return stop(chooserLike ? "chooser" : "none", chooserLike ? "chooser-none" : "provider-unknown");
    const mine = cands.filter((el) => emailsOf(el)[0] === profile);
    // Nested elements of one entry (li > div[role=link] > div[data-email]) are the same account.
    const roots = mine.filter((el) => !mine.some((o) => o !== el && o.contains(el)));
    if (!roots.length) return stop("chooser", "chooser-none");
    if (roots.length > 1) return stop("chooser", "chooser-several");
    const group = mine.filter((el) => roots[0].contains(el));
    const target = group.find((el) => el.hasAttribute("data-identifier")) || group.find((el) => /^(link|button|option)$/.test(el.getAttribute("role") || ""))
      || group.find((el) => el.tagName === "BUTTON" || el.tagName === "A") || roots[0];
    if (!pol.sign_in || !(a.providers || []).includes(a.provider)) return stop("chooser", "policy");
    let broadShare = false;
    // A first sign-up shows Google's share sentence on the chooser itself: picking the account is the consent.
    if (shareItems.length) {
      if (!(pol.sign_up && pol.accept_terms)) return stop("consent", "policy");
      const why = consentProblem(false, a.provider);
      if (why && pol.consent !== "any") return stop("consent", why);
      if (why) broadShare = true;
    }
    // a.trustedAt (trusted_clicks = chooser, after a page press had no effect): don't click here; return the row's
    // centre for one real click from the background, and only if that point really is this row.
    if (a.trustedAt) {
      const tr = trustedTarget(target, "chooser", { consent: shareItems.length > 0, broad: broadShare });
      if (tr.outcome === "trusted") { const hit = document.elementFromPoint(tr.needTrusted.x, tr.needTrusted.y); if (!roots[0].contains(hit)) return stop("chooser", "chooser-no-effect"); }
      return tr;
    }
    press(target);
    return { route: "chooser", outcome: "clicked", provider: a.provider, consent: shareItems.length > 0, broad: broadShare, name: chooserName(roots[0]) };
  }

  // ---- the site's own pages ----
  // The site refuses to make the account at all ("We couldn't complete your sign-up. Sign-ups from this network aren't
  // allowed": OpenRouter from a cloud VM, 2026-12-15): nothing Keystand can do; stop at once with that reason.
  const REFUSED = /\b((couldn't|could not|unable to|can't|cannot) (complete|finish) (your |the )?(sign-?up|registration)|sign-?ups? (from this (network|location|region|country) )?(are|is) (not allowed|not available|blocked|disabled))\b/;
  if (a.where === "site" && REFUSED.test(bodyText)) return stop("sso", "signup-refused");
  // The site's sign-in page says the provider's account has no account here yet (Clerk: "The External Account was not
  // found."; others: "No account found", "Account does not exist"): with sign_up, follow the page's own sign-up link,
  // once (an <a> outside the page chrome, on the recipe's domains, whose words are only "Sign up"/"Create an
  // account"/"Register"). The sign-up page's own SSO button is then pressed like any sign-up's (recorded as a sign-up).
  // a.signupFallback (the loop asks only when signing in with the provider did not get the run in: a password form, no
  // route, no effect after its waits, or no link beside a no-account message): with sign_up, go to the site's sign-up
  // page once. Already on it: nothing is pressed now, and the next look presses its provider button. Otherwise the one
  // sign-up address the page links to on the recipe's domains. Having an account is better than none; whether the run
  // then signed up or signed in is recorded by the caller.
  if (a.where === "site" && a.signupFallback === true) {
    if (!(pol.sign_in && pol.sign_up)) return stop("sso", "policy");
    if (tried.signupLink) return stop("sso", "sso-no-effect");
    if (signupPage) return { route: "signup-link", outcome: "clicked", fallback: true };
    // A "Sign Up" that opens the site's own sign-up dialog on this page (Healthchecks.io, 2026-12-27: the nav link is
    // href="#" with data-target="#signup-modal"; the dialog asks only an email and sends a sign-in link). Only when the
    // control names its dialog (data-target, data-bs-target, aria-controls or href="#id"), that dialog is on this page,
    // hidden, and holds exactly one email box and no password field; every such control opens the same one dialog.
    // Nothing is typed here: the next look sees the open dialog (signupLayer below).
    {
      const SU = /^(sign ?up( (for )?free| now)?|create (an? |your )?(free )?(new )?account|register( now)?)$/i;
      const opens = vis("a, button, [role=button]").filter((x) => !disabled(x) && SU.test(label(x).trim())).map((x) => {
        const href = x.getAttribute("href") || "";
        const ref = x.getAttribute("data-target") || x.getAttribute("data-bs-target") || x.getAttribute("aria-controls")
          || (/^#[A-Za-z][\w-]*$/.test(href) ? href : "");
        const id = String(ref).replace(/^#/, "");
        if (!/^[A-Za-z][\w-]*$/.test(id)) return null;
        const t = document.getElementById(id);
        if (!t || visible(t) || t.contains(x)) return null;
        const boxes = [...t.querySelectorAll('input[type=email], input[name=email], input[autocomplete~=email]')];
        if (boxes.length !== 1 || t.querySelector('input[type="password"]')) return null;
        return { x, t };
      }).filter(Boolean);
      if (opens.length && new Set(opens.map((o) => o.t)).size === 1) {
        click((opens.find((o) => !chrome_(o.x)) || opens[0]).x);
        return { route: "signup-link", outcome: "clicked", fallback: true, dialog: true };
      }
    }
    // the whole question can be the link (LLM Gateway, 2026-12-20: "Don't have an account? Sign up" is one <a>)
    const words = /^((don['\u2019]t|do not) have an account\?? ?)?(sign ?up( (for )?free| now)?|create (an? |your )?(free )?(new )?account|register( now)?|get started( (for )?free)?|start (for )?free)$|^(don['\u2019]t|do not) have an account\??$/i;
    const to = (x) => {
      try {
        const u = new URL(x.getAttribute("href"), url);
        if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
        return (a.domains || []).some((d) => u.hostname === d || u.hostname.endsWith("." + d)) ? u : null;
      } catch (_) { return null; }
    };
    const all = vis("a[href]").filter((x) => words.test(label(x).trim()) && to(x));
    let c = all.filter((x) => /(^|[\/_-])(sign-?up|register|join)([\/_-]|$)/i.test(to(x).pathname));
    if (!c.length) c = all.filter((x) => !chrome_(x) && !/start/i.test(label(x)));
    const where = new Set(c.map((x) => to(x).origin + to(x).pathname));
    if (where.size !== 1) return stop("sso", where.size ? "links-several" : "no-link");
    click(c.find((x) => !chrome_(x)) || c[0]);
    return { route: "signup-link", outcome: "clicked", fallback: true };
  }
  const NO_ACCOUNT = /\b(external account was not found|no (account|user) (was )?found(?! (in|for|matching|on) )|(this |that |your )?account (does not|doesn't) exist|(couldn't|could not|can't|cannot) find (an |your |that )?account|no (user|account) (exists )?with th(is|at) email|(email|account|user) (is )?not (yet )?registered)\b/;
  // only after this run's own provider press came back here: a login page's standing "Not registered yet? Create an
  // account" invitation is not the site saying so (Hyperbolic, 2026-12-15: the Google button was never pressed)
  if (a.where === "site" && !signupPage && tried.sso && NO_ACCOUNT.test(bodyText)) {
    if (tried.signupLink) return stop("sso", "sso-no-effect");
    if (!pol.sign_up) return stop("sso", "policy");
    const ups = vis("a[href]").filter((x) => !chrome_(x) && /^(sign ?up|create (an |your )?account|register|get started)$/i.test(label(x)) && (() => {
      try {
        const u = new URL(x.getAttribute("href"), url);
        return u.protocol === "https:" && (a.domains || []).some((d) => u.hostname === d || u.hostname.endsWith("." + d));
      } catch (_) { return false; }
    })());
    if (ups.length !== 1) return stop("sso", ups.length ? "links-several" : "no-link");
    click(ups[0]);
    return { route: "signup-link", outcome: "clicked" };
  }
  // Or the site has already taken this run to its sign-up page to say so (Render: Google on /login comes back on
  // /register, "Google account does not exist. Please sign up."): there is no link to follow, and the same rule holds.
  // Nothing is pressed now; the next look presses this page's own provider button once, as a sign-up. Without it the
  // page's password form reads as a password wall.
  if (a.where === "site" && signupPage && tried.sso && !tried.signupLink && NO_ACCOUNT.test(bodyText)) {
    if (!pol.sign_up) return stop("sso", "policy");
    return { route: "signup-link", outcome: "clicked" };
  }
  const pwAttrs = (el) => [el.name, el.id, el.getAttribute("autocomplete"), el.placeholder, el.getAttribute("aria-label")].join(" ").toLowerCase();
  const pwSignup = pw.length > 1 || pw.some((el) => /new-password|confirm|repeat/.test(pwAttrs(el))) || signupPage;
  // (d, tried first) a password Chrome already filled: the account uses a password, so this beats SSO. Click its
  // form's sign-in button; the value is never read.
  if (allow("autofill") && pw.length && !pwSignup && autofilled(pw[0])) {
    if (tried.autofill) return stop("autofill", "needs-gesture"); // Chrome withheld the value from a synthetic click
    if (!pol.sign_in) return stop("autofill", "policy");
    const form = pw[0].closest("form") || document.body;
    const sub = vis("button, input[type=submit], [role=button]", form).filter((b) => !disabled(b) && /^(sign ?in|log ?in|login|continue|next|submit)\b/i.test(label(b)) && !/\bwith\b/i.test(label(b)));
    if (sub.length !== 1) return stop("autofill", "no-submit");
    click(sub[0]);
    return { route: "autofill", outcome: "clicked" };
  }
  if (ageGate) return ageGate();
  // A site's first-time questions right after a sign-up this run ("Let's get to know you better": Cohere's
  // /welcome/about-you, 2026-12-15). Only on a page that asks about you, only with sign_up
  // (an account that hasn't finished them): fill empty name fields with the provider account's display name (from its chooser, a.name) when known;
  // never tick a box (marketing consent), never pick a choice; Skip when offered, else the one Continue/Next. Any
  // other required field (role, company, phone, use case) is the human's.
  const ABOUT = /\b(get to know you|tell us (a bit |a little )?about (you|yourself)|about you|welcome to|let's get (you )?(started|set up)|set up your (profile|account)|complete your profile|what should we call you|finish creating your account|complete your (sign ?up|account|registration))\b/;
  const aboutUrl = /(^|\/)(welcome|onboarding|getting-started|about-you|profile-setup)(\/|$)/.test(path)
    // a sign-up's "finish creating your account" step after the provider (Clerk: Cartesia's /sign-in/create/continue
    // asks only a last name, Braintrust's /signup/continue; Windows run 2026-12-15)
    || /(^|\/)(sign-?up|sign-?in\/create|create)\/continue(\/|$)/.test(path);
  // (a page with a terms box is the terms route's; one with neither a name field nor a Skip button isn't this)
  const nameField = vis("input").some((el) => /\b(first|last|given|family|full)?[ _-]?name\b|firstname|lastname|surname/i.test([el.name, el.id, el.placeholder, el.getAttribute("aria-label")].join(" ")));
  const skipBtn = vis("button, [role=button], a[href]").some((b) => /^(skip|skip for now|skip this step|not now|maybe later)$/i.test(label(b)));
  // A new account's organization step whose fields the SITE already filled (Voyage /create-default-org names the
  // organization itself; 2026-12-15): press its one Create/Continue. Never typed in: an empty required field stops.
  const orgPage = /(^|\/)(create-(default-)?org(anization)?|organizations?\/(new|create))(\/|$)/.test(path)
    || heads.some((h) => /^create (a new |your )?(organization|org|workspace)\b/.test(h));
  // The same for a "please provide the following details" step between the provider and the new account (New Relic's
  // Azure B2C page: a display name and an account region, both already filled; 2026-12-17). Only right after this run's
  // provider press, and only when there is nothing left to type or pick.
  const detailsPage = tried.sso === true && a.signup === true
    && /\bplease (provide|confirm) the following (details|information)\b/.test(lower(document.body.innerText || ""));
  if (a.where === "site" && (orgPage || detailsPage) && !vis('input[type="password"]').length) {
    if (!pol.sign_up) return stop("onboarding", "policy");
    if ((tried.onboard || 0) >= 4) return stop("onboarding", "too-many-steps");
    const req = vis("input, select, textarea").filter((el) => !["hidden", "submit", "button"].includes(el.type)
      && (el.hasAttribute("required") || el.getAttribute("aria-required") === "true"));
    // no field marked required (Mixedbread's /onboarding "Create your organization": Name and URL slug, both filled by
    // the site, neither marked; 2026-12-15): then every visible text field must already hold a value
    const fields = req.length ? req : vis("input, textarea").filter((el) => !["hidden", "submit", "button", "checkbox", "radio"].includes(el.type) && !cookieBanner(el));
    if (!fields.length || fields.some((el) => ["checkbox", "radio"].includes(el.type) ? el.checked !== true : !norm(el.value))) return stop("onboarding", "signup-form");
    const go = vis("button, input[type=submit]").filter((b) => !chrome_(b) && !cookieBanner(b) && !disabled(b)
      && /^(create|create organization|create workspace|continue|next|get started|done)$/i.test(label(b)));
    if (go.length !== 1) return stop("onboarding", "no-submit");
    // "By clicking Continue you agree to the Terms", or a terms box: the press accepts them, so accept_terms too, recorded
    const agrees = boxes.some((el) => TERMS.test(labelOf(el)))
      || /\b(agree|accept)\b[^.]{0,140}\b(terms|privacy (policy|notice|statement)|user agreement|eula)\b/.test(lower(document.body.innerText || ""));
    if (agrees && !pol.accept_terms) return stop("terms", "policy");
    let termsUrl = null;
    if (agrees) { const l = all("a[href]").find((x) => /terms/i.test(x.innerText || "")); if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} } }
    click(go[0]);
    return { route: "onboarding", outcome: "clicked", filled: 0, ...(agrees ? { terms: true, termsUrl } : {}) };
  }
  // A first-time splash that asks nothing (no field, no box, no choice): its one start button (Google AI Studio's
  // /app/onboarding "Welcome to Google AI Studio ... Get started", Windows run 2026-12-15). It tells the site nothing;
  // the pages after it (terms, questions) meet their own rules. With sign_in (the account exists) or sign_up.
  if (a.where === "site" && aboutUrl && !termsUpdate
    && !vis("input, select, textarea, [role=radio], [role=checkbox], [role=combobox], [role=option]").some((el) => el.type !== "hidden" && !cookieBanner(el))) {
    const starts = vis("button, [role=button], a[href]").filter((b) => !chrome_(b) && !cookieBanner(b) && !disabled(b)
      && /^(get started|start|continue|next|let's go|go to (the )?(dashboard|app|studio))\b[^a-z]*$/i.test(label(b)));
    if (starts.length === 1) {
      if (!(pol.sign_in || pol.sign_up)) return stop("onboarding", "policy");
      if ((tried.onboard || 0) >= 4) return stop("onboarding", "too-many-steps");
      click(starts[0]);
      return { route: "onboarding", outcome: "clicked", filled: 0 };
    }
  }
  // The account's name words: its display name (its chooser row, a.name), else made from the profile email's prefix
  // ("jane.doe@…" -> "Jane Doe"): letters only, at most two words, each capitalised; a one-word display name takes the
  // prefix's second word as the last name, when it has one.
  const fromEmail = (e) => String(e || "").split("@")[0].split(/[^\p{L}]+/u).filter((w) => w.length > 1).slice(0, 2)
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
  const nameWords = () => {
    const parts = a.name ? norm(a.name).split(" ") : fromEmail(a.profile);
    if (parts.length < 2 && fromEmail(a.profile).length > 1) parts.push(fromEmail(a.profile)[1]);
    return parts;
  };
  // A username, handle or login name for the new account (Bitrise's /users/sign-up/finalize, 2026-12-20): not personal
  // data (CLAUDE.md "What a sign-up asks"), so it is made from the profile email's local part: its +tag cut, dots
  // dropped, lowercased, letters, digits, hyphen and underscore only ("Jane.Doe+x@…" -> "janedoe"). Under 3 characters,
  // over the field's maxlength, or outside its pattern: "" (the caller stops). Never another guess, never a number added.
  const userName = (el) => {
    let v = String(a.profile || "").split("@")[0].split("+")[0].toLowerCase().replace(/\./g, "").replace(/[^a-z0-9_-]/g, "");
    if (v.length < 3) return "";
    const max = parseInt(el.getAttribute("maxlength") || "", 10);
    if (max > 0 && v.length > max) return "";
    const pat = el.getAttribute("pattern");
    if (pat) {
      let ok = null;
      for (const f of ["v", "u", ""]) { try { ok = new RegExp(`^(?:${pat})$`, f).test(v); break; } catch (_) { /* next flag */ } }
      if (ok !== true) return "";
    }
    return v;
  };
  // A username the site says is taken (or a field the site marked invalid): the run stops (signup-form), never a second
  // name. Read beside the field (its own block, its aria-describedby) and on the page.
  const TAKEN = /\b(already (been )?(taken|in use|used|registered|exists)|is taken|(is )?not available|unavailable|already exists|in use by another|choose (a )?(different|another))\b/;
  const userTaken = (el) => {
    if (el.getAttribute("aria-invalid") === "true") return true;
    const near = [];
    for (const id of String(el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean)) {
      const n = document.getElementById(id);
      if (n) near.push(n.innerText || n.textContent || "");
    }
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 3; p = p.parentElement, i++) near.push(p.innerText || "");
    return TAKEN.test(lower(near.join(" "))) || /\b(user ?name|handle)\b[^.]{0,60}\b(taken|already|not available|unavailable|in use)\b/.test(bodyText);
  };
  // A sign-up's last form after the provider, with no terms box to tick (Loops' /register, 2026-12-20: "Signing up as
  // <email>", First Name and Company, one "Sign up" button, no password). Only on the site's own page, after this run's
  // provider press made a sign-up or with the profile's email shown on the page (the provider already said who we are),
  // on a page that says it is a sign-up (never a sign-in page), with no password and no empty email box to type into.
  // Every field is read by the sign-up rule set (consent.ts fieldAsks / hardStop; decided 2026-12-18, CLAUDE.md "What a
  // sign-up asks"): a name is made from the email; company, organization or team name "Independent"; role "Developer";
  // use case "Personal project"; how you heard "Search"; team size "1". A birth date, an address, a phone, LinkedIn or any
  // hard limit anywhere in the form stops (signup-form), and so does any other required field or choice. No box is ever
  // ticked (a marketing box stays off). Then the form's one sign-up submit (Sign up / Create account / Continue / Finish).
  {
    const signupWords = signupUrl || heads.some((h) => /\b(sign ?up|signing up|create (an |your )?account|register|complete your (profile|account|sign ?up|registration)|finish (signing up|creating your account|setting up your account)|set up your (profile|account))\b/.test(h))
      || /\bsigning up as\b/.test(bodyText);
    // (an address whose own sign-up step sits under the login pages, ClearML's /login/signup, is a sign-up by its URL)
    const signinOnly = (heads.some((h) => /^(sign ?in|log ?in|login|welcome back)\b/.test(h)) || (!signupUrl && /(^|\/)(log-?in|sign-?in)(\/|$)/.test(path)))
      && !heads.some((h) => /\b(sign ?up|signing up|create (an |your )?account|register)\b/.test(h)) && !/\bsigning up as\b/.test(bodyText);
    const asWho = !!a.profile && bodyText.includes(lower(a.profile));
    const postProvider = asWho || (tried.sso === true && a.signup === true);
    const ssoShown = vis(ctrlSel).some((b) => !chrome_(b) && ssoOf(b));
    // A new account's first-time questions right after this run's provider sign-up, on a welcome / onboarding address or
    // under an "about you" heading, with no Skip (Judgment Labs' /welcome, 2026-12-20: names already filled, "How did you
    // hear about us?" as a drawn menu, Continue greyed until it is answered). No sign-up words on such a page, so only
    // this run's own provider sign-up lets it in, and only when it asks a choice the about-you route below cannot answer.
    const firstTime = !signupWords && tried.sso === true && a.signup === true && !skipBtn
      && (aboutUrl || setupUrl || heads.some((h) => ABOUT.test(h)));
    if (a.where === "site" && !termsUpdate && (signupWords || firstTime) && !signinOnly && postProvider && (asWho || !ssoShown)
      && !pw.length && !termsBoxes.length && !codeFields.length && !codeGroup) {
      const C = consentRules;
      // one form control's own question: a select, a box, a drawn combobox (Angular Material's mat-select: ClearML)
      const CTRL = "input, select, textarea, [role=combobox], [role=radiogroup]";
      // a drawn control's value holder (Radix / shadcn select: an aria-hidden input or select beside its trigger button) is
      // the menu's, never a field of its own: never typed into, never counted
      const holder = (el) => !!el.closest('[aria-hidden="true"]');
      const own = (el) => {
        // and a label drawn beside the field with nothing tying it to it: the field's own block, when that holds only it
        const p = el.parentElement;
        const inP = p ? all(CTRL, p).filter((x) => !holder(x)) : [];
        if (p && !inP.includes(el)) inP.push(el);
        const block = p && p !== document.body && !p.matches("form") && inP.length === 1 ? p.innerText : "";
        return norm([el.getAttribute("name"), el.getAttribute("id"), el.getAttribute("placeholder"), el.getAttribute("aria-label"),
          el.getAttribute("autocomplete") ? `autocomplete=${el.getAttribute("autocomplete")}` : "", labelText(el),
          el.closest("label") ? el.closest("label").innerText : "", block].filter(Boolean).join(" . ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "));
      };
      const isReq = (el) => el.hasAttribute("required") || el.getAttribute("aria-required") === "true";
      const fields = vis("input, select, textarea").filter((el) => !["hidden", "submit", "button", "image", "reset", "checkbox", "radio"].includes(String(el.type || "").toLowerCase())
        && !cookieBanner(el) && !chrome_(el) && !el.closest("[role=search]") && !holder(el));
      const fixed = (el) => !!norm(el.value) || el.readOnly === true || el.hasAttribute("readonly") || disabled(el);
      const emailBox = (el) => el.type === "email" || /\bemail\b/i.test(own(el));
      // an empty email box to type into: a sign-up form before the provider, not this one
      if (!fields.some((el) => emailBox(el) && !fixed(el))) {
        const ANSWER = { "organization name": "Independent", company: "Independent", role: "Developer", survey: "Personal project", "how you heard": "Search", "team size": "1" };
        // the generic choice for each question, best first; a plain "Other" only last (it may open a box to type in)
        const PICK = {
          role: [/\bdeveloper\b/i, /\bengineer(ing)?\b/i, /\b(independent|individual|freelanc\w*|self[- ]employed|solo)\b/i, /^(other|others)$/i],
          "team size": [/^(just me|only me|myself|solo|1|individual)$|\b(just me|only me)\b/i, /^1\b/, /^(under|less than|fewer than|<)\s*\d/i],
          survey: [/\b(personal( project| use)?|hobby|side projects?|learning|basic research)\b/i, /\b(exploring|just looking|not sure|evaluating|research)\b/i, /^(other|others)$/i],
          "how you heard": [/\b(search( engine)?|google)\b/i, /\b(internet|web|online)\b/i, /^(other|others)$/i],
          company: [/\b(independent|individual|freelanc\w*|self[- ]employed|solo|personal)\b/i, /^(other|others|none)$/i],
        };
        PICK["organization name"] = PICK.company;
        const NEVER = /\b(news ?letter|marketing|promotional|contact me|sales (team|call)|demo|years old|18\+?|over 1[368]|enterprise|paid)\b/i;
        // a menu's own prompt ("Please select", "Choose…", "--") and an "Other, please specify" that wants words typed
        const PROMPT = /^(please )?(select|choose|pick)\b|^-+$|^none selected$/i;
        const TYPED = /\bother\b.{0,20}(specify|type|enter|describe|tell)|\bother\s*[:(]/i;
        const pickOf = (ask, opts) => {
          const ok = opts.filter((o) => !o.disabled && norm(o.text) && !PROMPT.test(norm(o.text)) && !NEVER.test(o.text) && !TYPED.test(o.text));
          for (const re of PICK[ask] || []) { const hit = ok.find((o) => re.test(norm(o.text))); if (hit) return hit; }
          if (["person name", "project name", "username"].includes(ask)) return null;
          // a question with no known generic choice: its first neutral one, "Other" / "None" only when nothing else is left
          return ok.find((o) => !/^(other|others|none)$/i.test(norm(o.text))) || ok[0] || null;
        };
        const words = nameWords();
        const plan = []; // [field, value] typed or picked; [choice] pressed
        let why = null, known = 0, asked = 0; // asked: known questions other than a name
        const blocked = (ask) => ["phone", "birthday", "address", "linkedin"].includes(ask);
        for (const el of fields) {
          const t = own(el), ty = String(el.type || "").toLowerCase();
          // (a field called just "Name" is the person's name, as on the first-time questions)
          const ask = C.fieldAsks([t]) || (t.split(" . ").every((x) => /^(your )?name$/i.test(x)) ? "person name" : null);
          const hard = C.hardStop({ kind: "field", label: t, type: ty });
          if (hard || ty === "date" || ty === "month" || blocked(ask)) { why = why || "signup-form"; continue; }
          if (emailBox(el)) continue; // the provider's email, shown and fixed
          if (!ask) { if (isReq(el) && !norm(el.value)) why = why || "signup-form"; continue; }
          known++;
          if (ask !== "person name" && ask !== "username") asked++;
          // a username we (or the site) put there that the site now says is taken: stop, never a second guess
          if (ask === "username" && norm(el.value) && userTaken(el)) { why = why || "signup-form"; continue; }
          if (norm(el.value)) continue;
          if (el.tagName === "SELECT") {
            const opts = [...(el.options || [])].filter((o) => norm(o.value));
            const hit = pickOf(ask, opts);
            if (hit) plan.push([el, hit.value]); else if (isReq(el)) why = why || "signup-form";
            continue;
          }
          const v = ask === "username" ? userName(el)
            : ask === "person name"
            ? (/\b(first|given)\b|firstname/i.test(t) ? words[0] : /\b(last|family|sur)\b|lastname|surname/i.test(t) ? words.slice(1).join(" ") : words.join(" "))
            : ask === "project name" ? "My project" : ANSWER[ask];
          if (v) plan.push([el, v]); else if (isReq(el) || ask === "username") why = why || "signup-form";
        }
        // A choice drawn as radio buttons (native ones by name, or a [role=radiogroup]): its question is the group's own
        // words (legend, aria-label, aria-labelledby, its name, the line above it), never an option's. A known question
        // gets its generic option pressed; an unknown one the form requires stops.
        const radioGroups = (() => {
          const groups = new Map();
          for (const r of vis("input[type=radio]").filter((x) => !cookieBanner(x) && !chrome_(x))) {
            const k = r.getAttribute("name") ? `n:${r.getAttribute("name")}` : r;
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(r);
          }
          const out = [...groups.values()].map((rs) => ({ radios: rs, box: rs[0].closest("fieldset, [role=radiogroup]") }));
          for (const g of vis("[role=radiogroup]").filter((x) => !cookieBanner(x) && !chrome_(x) && !all("input[type=radio]", x).length)) {
            out.push({ radios: vis("[role=radio]", g), box: g, drawn: true });
          }
          return out.filter((g) => g.radios.length);
        })();
        const ancestor = (els) => {
          let p = els[0].parentElement;
          while (p && !els.every((e) => p.contains(e))) p = p.parentElement;
          return p || document.body;
        };
        const optText = (r) => r.getAttribute("role") === "radio" ? label(r)
          : norm(labelText(r) || (r.closest("label") ? r.closest("label").innerText : "") || r.getAttribute("aria-label") || r.value || "");
        const isOn = (r) => r.checked === true || r.getAttribute("aria-checked") === "true";
        for (const g of radioGroups) {
          const box = g.box || ancestor(g.radios);
          const q = [];
          // (the words around the group count only when the block holds nothing but this choice)
          if (box !== document.body && all("input, select, textarea, [role=combobox], [role=radio]", box).length === g.radios.length) {
            const lg = box.matches("fieldset") ? all("legend", box)[0] : null;
            if (lg) q.push(lg.innerText);
            q.push(box.getAttribute("aria-label") || "");
            for (const id of String(box.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)) {
              const n = document.getElementById(id);
              if (n) q.push(n.innerText || n.textContent || "");
            }
            const prev = box.previousElementSibling;
            const ANY = "input, select, textarea, button, [role=combobox], [role=radio], [role=radiogroup], [role=button]";
            if (prev && !prev.matches(ANY) && !all(ANY, prev).length && norm(prev.innerText).length <= 200) q.push(prev.innerText);
            // a line of the group's own that holds no option (a <p> or <span> question above the choices)
            const opts = g.radios.map(optText);
            const line = [...box.children].find((c) => !all(ANY, c).length && !c.matches(`${ANY}, label, legend`)
              && norm(c.innerText) && !opts.includes(norm(c.innerText)));
            if (line && norm(line.innerText).length <= 200) q.push(line.innerText);
          }
          if (!g.drawn && g.radios[0].getAttribute("name")) q.push(g.radios[0].getAttribute("name").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "));
          const ask = C.fieldAsks([norm(q.filter(Boolean).join(" . "))]);
          const required = g.radios.some((r) => r.hasAttribute("required") || r.getAttribute("aria-required") === "true") || box.getAttribute("aria-required") === "true";
          if (blocked(ask)) { why = why || "signup-form"; continue; }
          if (!ask) { if (required && !g.radios.some(isOn)) why = why || "signup-form"; continue; }
          known++;
          if (ask !== "person name" && ask !== "username") asked++;
          if (g.radios.some(isOn)) continue;
          const hit = pickOf(ask, g.radios.map((r) => ({ text: optText(r), disabled: disabled(r), el: r })));
          if (hit) plan.push([hit.el]); else if (required) why = why || "signup-form";
        }
        // A drawn menu (role=combobox that is no input: Angular Material's mat-select, ClearML's /login/signup 2026-12-20;
        // a button that says it opens a list or menu, aria-haspopup: Radix / shadcn / Headless UI selects, Judgment Labs'
        // /welcome 2026-12-20; a plain button that shows only a menu prompt, "Select one", "Choose…"): its options exist
        // only once it is open, so it takes two looks: press it open, then press its generic option in the list it opened.
        // Its question is its own words, as for any field; an unknown one the form requires stops.
        const shownText = (el) => norm(plain(el) || "");
        const emptyMenu = (el) => { const s = shownText(el); return !s || el.hasAttribute("data-placeholder") || s === norm(el.getAttribute("placeholder") || el.getAttribute("aria-placeholder") || "") || PROMPT.test(s); };
        const MENU_PROMPT = /^(please )?(select|choose|pick)( one| an? (option|answer|value|item))?\s*(…|\.\.\.)?$|^(select|choose|pick)\b.{0,30}(…|\.\.\.)$/i;
        const drawnTrigger = (el) => el.getAttribute("role") === "combobox"
          || /^(listbox|menu|true)$/i.test(el.getAttribute("aria-haspopup") || "")
          || (el.tagName === "BUTTON" && MENU_PROMPT.test(shownText(el)));
        const menus = vis("[role=combobox], button, [role=button]").filter((el) => drawnTrigger(el) && !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)
          && !all("input, select, textarea", el).length && String(el.getAttribute("type") || "").toLowerCase() !== "submit"
          && !cookieBanner(el) && !chrome_(el) && !el.closest("[role=search]") && !holder(el));
        const todo = [];
        for (const el of menus) {
          const ask = C.fieldAsks([own(el)]);
          if (blocked(ask) || ask === "username" || ask === "person name") { if (blocked(ask) || emptyMenu(el)) why = why || "signup-form"; continue; }
          if (!ask) { if (isReq(el) && emptyMenu(el)) why = why || "signup-form"; continue; }
          known++; asked++;
          if (emptyMenu(el)) todo.push([el, ask]);
        }
        // a box the form requires is never ticked here
        if (!why && vis("input[type=checkbox][required], [role=checkbox][aria-required=true]")
          .some((el) => !cookieBanner(el) && el.checked !== true && el.getAttribute("aria-checked") !== "true")) why = "signup-form";
        // (only a form that asks at least one sign-up question is this one; anything else is left to the routes below. A
        // first-time page that asks only names is the about-you route's, below.)
        if (known && (!firstTime || asked)) {
          if (!pol.sign_up) return stop("onboarding", "policy");
          if (why) return stop("onboarding", why);
          // each drawn menu may take two looks (open, pick) on top of the usual steps
          if ((tried.onboard || 0) >= 4 + 2 * Math.min(menus.length, 6)) return stop("onboarding", "too-many-steps");
          const scope = ([...fields, ...menus].find((el) => el.closest("form")) || {}).closest?.("form") || document.body;
          const goIn = (root) => vis("button, input[type=submit], [role=button]", root).filter((b) => b.tagName !== "A" && !chrome_(b) && !cookieBanner(b) && !ssoOf(b)
            && !/\bwith\b/i.test(label(b)) && (C.signupSubmit(label(b)) || /^(continue|next|finish|done|submit|get started|let's go|save and continue)$/i.test(label(b))));
          let go = goIn(scope);
          if (!go.length && scope !== document.body) go = goIn(document.body);
          if (go.length !== 1) return stop("onboarding", "no-submit");
          if (!todo.length && disabled(go[0]) && !plan.length) return stop("onboarding", "no-submit");
          // "By signing up, you agree to our Terms": pressing it accepts them, so accept_terms too, and it is recorded
          // (checked before anything is typed, picked or opened)
          const agrees = /\b(agree|accept)\b[^.]{0,140}\b(terms|privacy (policy|notice|statement)|user agreement|eula)\b/.test(lower(document.body.innerText || ""));
          if (agrees && !pol.accept_terms) return stop("terms", "policy");
          if (todo.length) {
            // the menu that is open now and still unanswered: press its generic option in the list it opened
            // (a menu that says nothing of its state, no aria-expanded: the first such, when exactly one list is shown)
            const lists = vis("[role=listbox], [role=menu]").filter((x) => !cookieBanner(x) && !chrome_(x));
            const open = todo.find(([el]) => el.getAttribute("aria-expanded") === "true")
              || (lists.length === 1 ? todo.find(([el]) => !el.hasAttribute("aria-expanded")) : null);
            if (open) {
              const [el, ask] = open;
              const ids = `${el.getAttribute("aria-controls") || ""} ${el.getAttribute("aria-owns") || ""}`.split(/\s+/).filter(Boolean);
              const list = lists.find((x) => ids.includes(x.getAttribute("id") || "")) || (lists.length === 1 ? lists[0] : null);
              const opts = list ? vis("[role=option], [role=menuitem], [role=menuitemradio]", list).map((o) => ({ text: label(o), disabled: disabled(o), el: o })) : [];
              const hit = pickOf(ask, opts);
              if (!hit) return stop("onboarding", "signup-form");
              for (const [f, v] of plan) if (v !== undefined) setValue(f, v);
              click(hit.el);
              return { route: "onboarding", outcome: "clicked", filled: 1, picked: true };
            }
            for (const [f, v] of plan) if (v !== undefined) setValue(f, v);
            press(todo[0][0]);
            return { route: "onboarding", outcome: "clicked", filled: 0, opened: true };
          }
          let termsUrl = null;
          if (agrees) { const l = all("a[href]").find((x) => /terms/i.test(x.innerText || "")); if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} } }
          for (const [el, v] of plan) { if (v === undefined) click(el); else setValue(el, v); }
          click(go[0]);
          return { route: "onboarding", outcome: "clicked", filled: plan.length, ...(agrees ? { terms: true, termsUrl } : {}) };
        }
      }
    }
  }
  // (a login page that says "Welcome to <site>" over its provider buttons and offers Skip for guest use is not one: Z.ai)
  const providerBtn =vis("button, [role=button], a[href]").some((b) =>
    /^(continue|sign ?in|sign ?up|log ?in) with (google|github|microsoft)$/i.test(norm(label(b))));
  if (a.where === "site" && (aboutUrl || heads.some((h) => ABOUT.test(h))) && !vis('input[type="password"]').length
    && !providerBtn && (nameField || skipBtn) && !boxes.some((el) => TERMS.test(labelOf(el))) && !termsUpdate) {
    if (!pol.sign_up) return stop("onboarding", "policy");
    if ((tried.onboard || 0) >= 4) return stop("onboarding", "too-many-steps");
    const fieldText = (el) => lower([el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.getAttribute("autocomplete"),
      (el.id && all(`label[for="${el.id.replace(/"/g, "")}"]`)[0]?.innerText) || ""].join(" "));
    const isReq = (el) => el.hasAttribute("required") || el.getAttribute("aria-required") === "true";
    const fields = vis("input, select, textarea").filter((el) => !["hidden", "checkbox", "radio", "submit", "button"].includes(el.type) && !cookieBanner(el));
    const nameKind = (el) => { const t = fieldText(el); return /\b(first|given)\b|firstname|first_name/.test(t) ? "first" : /\b(last|family|sur)\b|lastname|last_name|surname/.test(t) ? "last" : /\b(full ?name|your name|name)\b|^name$/.test(t) ? "full" : null; };
    const other = fields.filter((el) => !nameKind(el) && !norm(el.value) && isReq(el));
    if (other.length || vis("input[type=radio][required], input[type=checkbox][required]").some((el) => !cookieBanner(el))) return stop("onboarding", "signup-form");
    // the account's display name (its chooser row), else one made from the profile email's prefix ("jane.doe@…" ->
    // "Jane Doe"): letters only, at most two words, each capitalised
    const fromEmail = (e) => String(e || "").split("@")[0].split(/[^\p{L}]+/u).filter((w) => w.length > 1).slice(0, 2)
      .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
    const parts = a.name ? norm(a.name).split(" ") : fromEmail(a.profile);
    // a one-word display name ("Jane"): the last name is the email prefix's second word, when it has one
    if (parts.length < 2 && fromEmail(a.profile).length > 1) parts.push(fromEmail(a.profile)[1]);
    let filled = 0;
    for (const el of fields) {
      const k = nameKind(el);
      if (!k || norm(el.value)) continue;
      const v = k === "first" ? parts[0] : k === "last" ? parts.slice(1).join(" ") : parts.join(" ");
      if (v) { setValue(el, v); filled++; } else if (isReq(el)) return stop("onboarding", "signup-form");
    }
    const btns = vis("button, input[type=submit], [role=button], a[href]").filter((b) => !chrome_(b) && !cookieBanner(b) && !disabled(b));
    const skip = btns.filter((b) => /^(skip|skip for now|skip this step|not now|maybe later|do (it|this) later|i'll do (it|this) later)$/i.test(label(b)));
    const next = btns.filter((b) => b.tagName !== "A" && /^(continue|next|get started|done|finish|save|submit|let's go|start)$/i.test(label(b)));
    const go = skip.length === 1 ? skip[0] : next.length === 1 ? next[0] : null;
    // Names just typed and the one way forward still disabled: the site's form enables it once it has taken the values
    // (React applies them after this look returns; the Playwright runner's click waits for an enabled button). Nothing
    // is pressed now; the caller looks again and the next look presses it. Only when something was filled THIS look.
    if (!go && filled > 0 && !skip.length) {
      const waiting = vis("button, input[type=submit], [role=button]").filter((b) => !chrome_(b) && !cookieBanner(b) && disabled(b)
        && /^(continue|next|get started|done|finish|save|submit|let's go|start)$/i.test(label(b)));
      if (waiting.length === 1 && !next.length) return { route: "onboarding", outcome: "filled", filled };
    }
    // A first-time chat drawn by a web component (Typebot's /onboarding, 2026-12-27: an embedded chat in an OPEN shadow
    // root whose first bubble is the terms with one "I agree" button; the page's Skip stays greyed until the terms are
    // accepted). Accepting the terms is allowed for a sign-up (sign_up + accept_terms, recorded like any terms press):
    // only when nothing else moves the page on (no enabled Skip or Continue), the one greyed control is Skip, every open
    // shadow root together shows exactly one enabled accept-the-terms button, the root that holds it names the terms or
    // the privacy policy, and that root asks nothing to type (no empty text box) and holds no password field. Nothing is
    // typed, no box is ticked, no other chat answer is given; the accept is pressed once (the press marks its root), and
    // the next look presses the Skip it wakes up. Closed shadow roots are never read.
    if (!go && !filled && !next.length && !skip.length) {
      const greyedSkip = vis("button, [role=button], a[href]").filter((b) => disabled(b) && /^(skip|skip for now|skip this step)( icon)?$/i.test(label(b)));
      const ACCEPT = /^(i agree|i accept|agree|accept|yes,? i agree|i agree to (the |all )?(terms( of (service|use))?|terms (and|&) conditions)( (and|&) (the )?privacy( policy)?)?|accept (the )?(terms( of (service|use))?|terms (and|&) conditions)( (and|&) (the )?privacy( policy)?)?)[ .!]*$/i;
      const roots = [];
      for (const host of deepAll("*")) if (host.shadowRoot) roots.push(host.shadowRoot);
      if (greyedSkip.length === 1 && roots.length) {
        const hits = [];
        for (const r of roots) {
          for (const b of r.querySelectorAll("button, [role=button]")) if (visible(b) && !disabled(b) && ACCEPT.test(label(b))) hits.push({ b, r });
        }
        if (hits.length === 1) {
          const { b, r } = hits[0];
          const host = r.host;
          const rootText = lower([...r.querySelectorAll("*")].filter((x) => !x.children.length).map((x) => x.textContent || "").join(" "));
          const namesTerms = /\b(terms( of (service|use))?|terms (and|&) conditions|privacy (policy|notice|statement))\b/.test(rootText);
          const asks = [...r.querySelectorAll("input, textarea")].some((el) => visible(el) && !["hidden", "button", "submit", "checkbox", "radio"].includes(String(el.type || "").toLowerCase()) && !norm(el.value));
          if (namesTerms && !asks && !r.querySelector('input[type="password"]')) {
            if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
            if (host && host.getAttribute("data-ks-chat-agreed") === "1") return stop("onboarding", "no-submit");
            let termsUrl = null;
            const l = [...r.querySelectorAll("a[href]")].find((x) => /\bterms\b/i.test(x.textContent || "")) || [...r.querySelectorAll("a[href]")].find((x) => /\bprivacy\b/i.test(x.textContent || ""));
            if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} }
            if (host) host.setAttribute("data-ks-chat-agreed", "1");
            click(b);
            return { route: "terms", outcome: "clicked", termsUrl, chat: true };
          }
        }
        // the chat draws its bubbles one by one: a few more looks (nothing pressed) before the greyed Skip is a stop
        if (!hits.length && typeof window !== "undefined") {
          window.__ksChatWait = (window.__ksChatWait || 0) + 1;
          if (window.__ksChatWait <= 6) return { route: "onboarding", outcome: "waiting" };
        }
      }
    }
    if (!go) return stop("onboarding", "no-submit");
    // "By continuing, you agree to our Terms": pressing Continue accepts them, so accept_terms too, and it is recorded
    const agrees = go !== skip[0] && /\bby (continuing|clicking|signing up|proceeding)\b[^.]{0,80}\bagree\b[^.]{0,80}\bterms\b/.test(lower(document.body.innerText || "")); // footer included
    if (agrees && !pol.accept_terms) return stop("terms", "policy");
    let termsUrl = null;
    if (agrees) { const l = all("a[href]").find((x) => /terms/i.test(x.innerText || "")); if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} } }
    click(go);
    return { route: "onboarding", outcome: "clicked", filled, ...(agrees ? { terms: true, termsUrl } : {}) };
  }
  // A new account's terms wall, drawn as one dialog over the product with a single agree button and no box to tick
  // (Mistral: "You must accept our Terms of Service and Privacy Policy to start using AI Studio", Railway: "... before
  // you can use Railway"; 2026-12-17). Accepting them: in a sign-up this run started with
  // sign_up + accept_terms, on an account that was already there (the terms came round again) with sign_in + accept_terms. The dialog's own words must demand the terms before use; anything to fill or tick in it,
  // anything about money or age, more than one such dialog or more than one agree button: not this.
  if (a.where === "site" && !termsUpdate) {
    const MUST = /\byou (must|need to) (accept|agree to)\b.{0,140}\b(terms( of (service|use))?|privacy policy)\b.{0,100}\b(before (you (can )?)?(use|using|continu|start)|to (start|continue|use|get started))/;
    // The wall is the dialog that says the terms are required before use, wherever other layers sit with it (Railway, 2026-12-18:
    // a cookie dialog, the terms dialog and a passing overlay). A cookie dialog is never it; a terms dialog inside a box
    // whose own class or id says "consent" is, when its words are not about cookies.
    const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
    const walls = vis(DLG).filter((d) => MUST.test(lower(d.innerText || "")) && (!cookieBanner(d) || !/\bcookies?\b/.test(lower(d.innerText || ""))));
    const inner = walls.filter((d) => !walls.some((o) => o !== d && d.contains(o)));
    // each inner wall must be the plain one: one agree button, nothing to fill or tick, nothing about money or age
    const plain = inner.map((d) => {
      const said = lower(d.innerText || "");
      const agree = vis("button, input[type=submit], [role=button]", d).filter((b) => b.tagName !== "A"
        && /^(accept|agree|i (agree|accept)|(accept|agree) (and|&) continue|accept (the )?terms)$/i.test(label(b)));
      const asks = vis("input, select, textarea, [role=checkbox], [role=switch], [role=radio]", d).filter((el) => el.type !== "hidden");
      if (agree.length === 1 && !asks.length && said.length < 1500 && !AGE.test(said) && !MARKETING.test(said)
        && !/\b(payment|credit card|debit card|billing|subscription|subscribe|per month|free trial)\b|[$€£]\s?\d/.test(said)) return { d, said, agree };
      return null;
    }).filter(Boolean);
    // one wall, or the same wall drawn twice: the topmost (the one its agree button's own point belongs to; else the last drawn)
    let wall = plain.length === 1 ? plain[0] : null;
    if (plain.length > 1 && plain.length === inner.length) {
      const top = plain.filter((w) => { try { const r = w.agree[0].getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!h && w.d.contains(h); } catch (_) { return false; } });
      wall = top.length === 1 ? top[0] : top.length ? top[top.length - 1] : plain[plain.length - 1];
    }
    if (wall) {
      const d = wall.d, agree = wall.agree;
      {
        // this run's own sign-up needs sign_up + accept_terms; an account that was already there (the site's terms came
        // round again, Railway) is the changed-terms case: sign_in + accept_terms, the same one button
        if (!(a.signup ? pol.sign_up && pol.accept_terms : pol.sign_in && pol.accept_terms)) return stop("terms", "policy");
        if (disabled(agree[0])) return stop("terms", "no-submit");
        const l = all("a[href]", d).find((x) => /terms/i.test(x.innerText || ""));
        let termsUrl = null;
        if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} }
        click(agree[0]);
        return { route: "terms", outcome: "clicked", termsUrl };
      }
    }
  }
  // Changed terms on an existing account: sign_in + accept_terms. Only terms boxes are ticked, never marketing ones.
  if (termsUpdate) {
    if (!(pol.sign_in && pol.accept_terms && (pol.sign_up || !createAgree))) return stop("terms", "policy");
    if (/\b(agree|consent) to receive\b/.test(bodyText)) return stop("terms", "signup-form");
    const empty = vis("input, select, textarea").filter((el) => !["hidden", "checkbox", "radio", "submit", "button"].includes(el.type)
      && (el.hasAttribute("required") || el.getAttribute("aria-required") === "true") && !norm(el.value));
    if (empty.length) return stop("terms", "signup-form");
    const textOf = (el) => lower((el.closest("label") || (el.id && all(`label[for="${el.id.replace(/"/g, "")}"]`)[0]) || el.parentElement || el).innerText);
    // A "footer"/contentinfo block that sits inside the page's main area, a form or a dialog is part of that form (Kimi puts
  // its terms box in a role=contentinfo block under the email form), not the page's footer.
  const formChrome = (el) => { const c = el.closest("footer, nav, header, [role=contentinfo], [role=navigation], [role=banner]"); return !!c && !c.parentElement?.closest("main, [role=main], form, dialog, [role=dialog]"); };
  const boxes = vis("input[type=checkbox]").filter((el) => !cookieBanner(el) && !formChrome(el));
    const mine = boxes.filter((el) => /\b(terms|privacy (policy|notice))\b/.test(textOf(el))
      && !/\b(newsletters?|marketing|promotion\w*|offers?|partners?|third[- ]part\w*|subscribe|emails? (me|about))\b/.test(textOf(el)));
    if (boxes.some((el) => el.hasAttribute("required") && !mine.includes(el))) return stop("terms", "signup-form");
    const link = all("a[href]").find((x) => !chrome_(x) && /terms/i.test(x.innerText || ""));
    let termsUrl = null;
    if (link) { try { termsUrl = new URL(link.getAttribute("href"), url).href; } catch (_) {} }
    for (const el of mine) if (el.checked !== true) click(el);
    if (disabled(acceptTerms[0])) return stop("terms", "no-submit");
    click(acceptTerms[0]);
    return { route: "terms", outcome: "clicked", termsUrl };
  }
  // The site's own "Create your account" confirmation after a provider press (Atlassian's /login/social/confirmation,
  // 2026-12-17): nothing to type, the agreement in a sentence, one button that makes the account. Only in a sign-up this run
  // started, with sign_up + accept_terms; a marketing box stays as it is, and a required box is the human's.
  if (a.where === "site" && a.signup && !termsUpdate
    && heads.some((h) => /^create (your|an) account$/.test(h))
    && /\b(agreement|terms of (service|use))\b/.test(bodyText)
    && !vis('input[type=password]').length
    && !vis('input[type=text], input[type=email], input:not([type])').some((el) => !el.value && !el.readOnly)
    && !boxes.some((el) => el.hasAttribute("required") && el.checked !== true)) {
    const go = vis("button, input[type=submit], [role=button]").filter((b) => b.tagName !== "A" && !chrome_(b) && !cookieBanner(b)
      && /^(sign up|continue|create (my |your )?account|agree and sign up)$/i.test(label(b)));
    if (go.length === 1 && !disabled(go[0]) && !ageGate) {
      if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
      if ((tried.terms || 0) >= 2) return stop("terms", "needs-gesture");
      const l = all("a[href]").find((x) => /agreement|terms/i.test(x.innerText || ""));
      let termsUrl = null;
      if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} }
      click(go[0]);
      return { route: "terms", outcome: "clicked", combined: true, termsUrl };
    }
  }
  // The provider was fine and the site says it has no account for it, with one button that starts one (Sentry's "We couldn't
  // find a Sentry account ... New Organization"). Only with sign_up; the form it opens is the next look's.
  if (a.where === "site" && !termsUpdate && /\bcould(n['\u2019]t| not) find an? [\w .-]{0,30}account\b/.test(bodyText)
    && !vis('input[type=password]').length) {
    const go = vis("button, input[type=submit], [role=button]").filter((b) => b.tagName !== "A" && !chrome_(b)
      && /^(new organization|create (a |an |new )?(account|organization))$/i.test(label(b)));
    if (go.length === 1 && !disabled(go[0])) {
      if (!pol.sign_up) return stop("sso", "policy");
      if ((tried.newAccount || 0) < 2) {
        click(go[0]);
        return { route: "sso", outcome: "clicked", newAccount: true };
      }
    }
  }
  // A new account's own terms step on the sign-up address: "I accept ... Terms" and one I Agree button, no box to tick
  // (Algolia's /signup/get_started, 2026-12-17). With sign_up + accept_terms; anything about age or mail is not this.
  if (a.where === "site" && !termsUpdate && /(^|\/)(sign[-_]?up|onboarding)(\/|$)/.test(path)
    && /\bi accept\b[^.]{0,140}\bterms\b/.test(bodyText)
    && !/\b(1[368]\b|years (old|of age)|consent to receive|marketing)\b/.test(bodyText)
    && !vis('input[type=password], input[type=checkbox], [role=checkbox]').length) {
    const go = vis("button, input[type=submit], [role=button]").filter((b) => b.tagName !== "A" && !chrome_(b) && !cookieBanner(b)
      && /^i (agree|accept)$/i.test(label(b)));
    if (go.length === 1 && !disabled(go[0])) {
      if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
      if ((tried.terms || 0) >= 2) return stop("terms", "needs-gesture");
      const l = all("a[href]").find((x) => /terms/i.test(x.innerText || ""));
      let termsUrl = null;
      if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} }
      click(go[0]);
      return { route: "terms", outcome: "clicked", combined: true, termsUrl };
    }
  }
  // A new account's last step after this run's provider press, with nothing to fill in: one "Create account" / "Finish"
  // button and the page's own "By continuing, you agree to the Terms of Service and Privacy Policy" (Neuralwatt's
  // /auth/oauth/finish "Finish creating your account", 2026-12-20, with an unticked marketing box). Pressing it makes the
  // account and accepts the terms: sign_up + accept_terms, the terms recorded. Only after this run's own provider press
  // made a sign-up, on a page that says it is a sign-up (its address or a heading). Never a box ticked (the marketing box stays off); a terms box is the terms route's. A
  // password, a code, a CAPTCHA, an empty field, a required box, or any field asking for a phone, birth date, address
  // or payment: not this route (the stops and the human have it).
  if (a.where === "site" && !termsUpdate && !pw.length && !codeFields.length && !codeGroup && !termsBoxes.length) {
    const ours = tried.sso === true && a.signup === true;
    const saysSignup = finishUrl || signupUrl || heads.some((h) => /\b(finish (creating|setting up) (your|the) account|finish (signing up|sign ?up)|create (an |your )?account|complete (your )?(sign ?up|registration|account))\b/.test(h));
    const SAYS = /\bby (continuing|clicking|signing up|creating (an |your )?account|proceeding|selecting|pressing)\b[^.]{0,80}\b(you )?(agree|accept|consent)\b[^.]{0,120}\b(terms|privacy (policy|notice|statement)|user agreement|eula)\b/;
    if (ours && saysSignup && SAYS.test(bodyText)) {
      const go = vis("button, input[type=submit], [role=button]").filter((b) => b.tagName !== "A" && !chrome_(b) && !cookieBanner(b)
        && /^(create (my |an |your )?(new )?account|finish( (sign ?up|signing up|creating (my |your )?account|registration))?|complete (your )?(sign ?up|registration|account))$/i.test(label(b)));
      const C = consentRules;
      const fields = vis("input, select, textarea").filter((el) => !["hidden", "submit", "button", "image", "reset", "checkbox", "radio"].includes(String(el.type || "").toLowerCase())
        && !cookieBanner(el) && !chrome_(el) && !el.closest("[role=search]") && !el.closest('[aria-hidden="true"]'));
      const ownWords = (el) => norm([el.getAttribute("name"), el.getAttribute("id"), el.getAttribute("placeholder"), el.getAttribute("aria-label"), el.getAttribute("autocomplete"), labelText(el)].filter(Boolean).join(" . ")).replace(/[_-]+/g, " ");
      const fieldStop = fields.some((el) => {
        const t = ownWords(el), ty = String(el.type || "").toLowerCase();
        const ask = C.fieldAsks([t]);
        if (C.hardStop({ kind: "field", label: t, type: ty }) || ty === "date" || ty === "month" || ["phone", "birthday", "address", "linkedin"].includes(ask)) return true;
        // a shown, already-filled field (the provider's email, a name the site filled) is fine; an empty one is a form
        return !(norm(el.value) || el.readOnly === true || el.hasAttribute("readonly") || disabled(el));
      });
      const reqBox = vis("input[type=checkbox], [role=checkbox]").some((el) => !cookieBanner(el)
        && (el.hasAttribute("required") || el.getAttribute("aria-required") === "true") && el.checked !== true && el.getAttribute("aria-checked") !== "true");
      const choice = vis("input[type=radio], [role=radio], [role=combobox], [role=radiogroup]").some((el) => !cookieBanner(el) && !chrome_(el));
      if (go.length === 1 && !fieldStop && !reqBox && !choice) {
        if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
        if (disabled(go[0])) return stop("terms", "no-submit");
        // pressed once: whatever the page does with it, never a second account press (the drivers count finish presses)
        if ((tried.terms || 0) >= 1) return stop("terms", "needs-gesture");
        const l = all("a[href]").find((x) => /\bterms\b/i.test(x.innerText || "")) || all("a[href]").find((x) => /\bprivacy\b/i.test(x.innerText || ""));
        let termsUrl = null;
        if (l) { try { termsUrl = new URL(l.getAttribute("href"), url).href; } catch (_) {} }
        click(go[0]);
        return { route: "terms", outcome: "clicked", termsUrl, finish: true };
      }
      if (go.length === 1 && (fieldStop || reqBox || choice) && pol.sign_up) return stop("terms", "signup-form");
    }
  }
  // (a) provider SSO. The name may also come first, then the verb: "GOOGLE LOGIN" (Tolgee, 1.1.9).
  if (ageGate) return ageGate();
  if (allow("sso") && !tried.sso && (a.providers || []).length) {
    for (const p of a.providers) {
      const name = p === "microsoft" ? "(microsoft|azure|outlook)" : p;
      const re = new RegExp(`^(((((continue|sign ?in|log ?in|login|sign ?up|signup|register|connect|authenticate|join) )?(with|using|via)|use) )?${name}( account)?|${name} (log ?in|login|sign ?in|signin|sign ?up|signup))$`, "i");
      const named0 = ssoCandidates().filter((b) => !chrome_(b) && (re.test(ssoLabel(b)) || (wordless(b) && ssoOf(b) === p)
        || (bareOk && bareCtl(b) && bareNames(b).some((t) => re.test(t)))) && (() => {
        if (b.tagName !== "A" || !b.hasAttribute("href")) return true;
        const href = b.getAttribute("href") || "";
        // a link whose address removes, disconnects or leaves is never a sign-in, whatever its picture says
        if (/(^|[\/?&=_.-])(delete|remove|revoke|disconnect|unlink|logout|log-?out|sign-?out|deauthori[sz]e|destroy)([\/?&=#_.-]|$)/i.test(href)) return false;
        if (href.startsWith("/") && !href.startsWith("//")) return true;
        if (PROVIDER_HOST.test(href)) return true;
        try { const h = new URL(href, url).hostname.toLowerCase(); return (a.domains || []).some((d) => h === d || h.endsWith("." + d)); } catch (_) { return false; }
      })());
      // nested matches of one control (a clickable wrapper round a button with the same words): the innermost; a
      // click on it reaches the wrapper's handler too
      const named = named0.filter((b) => !named0.some((o) => o !== b && b.contains(o)));
      // On a combined log-in / sign-up page with its terms box still unticked, the button may stay disabled until the
      // box is ticked.
      const unticked = ssoCombined ? combinedBoxes.filter((el) => el.checked !== true) : [];
      let hits = named.filter((b) => !disabled(b) || unticked.length);
      if (!hits.length) continue;
      // the same button twice, once on the page and once in the sign-in dialog drawn over it (Pollinations): the dialog's
      if (hits.length > 1) {
        const over = hits.filter((b) => b.closest("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]"));
        if (over.length === 1) hits = over;
      }
      if (hits.length > 1) return stop("sso", "sso-ambiguous");
      if (!pol.sign_in) return stop("sso", "policy");
      // A provider the recipe doesn't list may belong to an account made with a password: clicking it can create a
      // second account, so generic SSO counts as a sign-up.
      if ((signupPage || !(a.listed || []).includes(p)) && !pol.sign_up) return stop("sso", "policy");
      if (unticked.length) {
        // Tick the terms box first: accepting terms for what may be a sign-up, so sign_up + accept_terms (recorded in
        // the key's history). The provider button is pressed on the next look, once the page has taken the tick. Any
        // other required box in that block is a sign-up form; a tick that doesn't hold twice is the human's.
        if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
        const block = ssoBlock(combinedBoxes[0]);
        const others = block ? all("input[type=checkbox]", block).filter((el) => !combinedBoxes.includes(el) && el.hasAttribute("required") && el.checked !== true) : [];
        if (others.length) return stop("terms", "signup-form");
        if ((tried.terms || 0) >= 2) return stop("terms", "needs-gesture");
        for (const el of unticked) click(el);
        return { route: "terms", outcome: "clicked", termsUrl: termsLink(combinedBoxes), combined: true };
      }
      if (disabled(hits[0])) continue;
      click(hits[0]);
      return { route: "sso", outcome: "clicked", provider: p };
    }
  }
  // (c) an emailed code
  if (allow("email") && (codeFields.length || splitBoxes.length >= 4 || codeGroup)) {
    if (!pol.email_codes) return stop("email-code", "policy");
    // no sender named: background.js finds it after the send-code press (signInCodeSender), or stops
    if (!a.emailCode && !a.discover) return stop("email-code", "email-code-unconfigured");
    // the code field: one split-box group and no other code field, or exactly one code field and no stray boxes
    const singles = codeFields.filter((el) => !inGroup(el));
    const group = Array.isArray(codeGroup) && !singles.length ? codeGroup : null;
    if (!group && (codeGroup || singles.length !== 1 || splitBoxes.length >= 4)) return stop("email-code", "code-field-unknown");
    if (tried.code) {
      // The code went in. Rejected only by an error tied to the code field, or the same code screen still there after a
      // grace period; right after the press the old field may still be in the DOM while the site moves on.
      const form0 = (group ? group[0] : singles[0]).closest("form") || document.body;
      const invalid = [...(group || singles)].some((el) => el.getAttribute("aria-invalid") === "true");
      const msg = vis('[role=alert], [aria-live=assertive], [class*=error i], [class*=invalid i], [id*=error i]', form0).map((el) => lower(el.innerText)).join(" ");
      const bad = invalid || /\b(invalid|incorrect|wrong|expired|didn't match|did not match|doesn't match|does not match|not valid|try again)\b/.test(msg);
      if (bad) return stop("email-code", "code-rejected");
      if (!(typeof tried.codeMs === "number" && tried.codeMs >= 6000)) return { route: "email-code", outcome: "waiting" };
      return stop("email-code", "code-rejected");
    }
    if (!a.code) {
      // A form that shows its code box next to the email box (Kimi): no code has been asked for yet, so the
      // email step below sends one first; only after that does the run wait for the emailed code.
      const emailBox = vis('input[type=email], input[name=email], input[autocomplete~=email], input[autocomplete~=username]').filter((el) => !el.closest("[role=search]"));
      if (!(emailBox.length === 1 && !tried.email && !pw.length && a.profile)) return { route: "email-code", outcome: "need-code" };
    }
    if (a.code) {
    const first = group ? group[0] : singles[0];
    const form = first.closest("form") || document.body;
    if (group) {
      if (!fillGroup(group, String(a.code))) return stop("email-code", "code-field-unknown");
    } else setValue(first, String(a.code));
    const sub = vis("button, input[type=submit], [role=button]", form).filter((b) => !disabled(b) && /^(verify|continue|submit|sign ?in|log ?in|next|confirm|done)\b/i.test(label(b)) && !/\bwith\b/i.test(label(b)));
    if (sub.length === 1) click(sub[0]);
    return { route: "email-code", outcome: "filled" };
    }
  }
  // (c2) the site says it emailed a sign-in link: only with magic_links and the recipe's sender. Background reads it.
  const LINK_SENT = /\b(we('ve| have)? (just )?(sent|emailed) (you )?(an? )?(magic |sign[- ]?in |login |log[- ]?in |verification |confirmation |secure )?link|check your (email|inbox)\b[^.]{0,80}\blink|(magic|sign[- ]?in|login|log[- ]?in) link (has been |was )?(sent|emailed))\b/;
  // The sign-up dialog this run's own sign-up press opened (the fallback's dialog opener above: Healthchecks.io), drawn
  // over a login page that also has a password form. Only the dialog counts then: the password form behind it is not
  // on it and is never touched. Only when the dialog holds one email box, no password field, and never says "password"
  // (a lost-password dialog is not this). Its email box gets the profile's email and its one send-a-link/code button one
  // press; its "Please check your email!" beside "We will email you a magic log in link" is the link sent.
  const signupLayer = (() => {
    if (a.where !== "site" || !tried.signupLink || !a.signup) return null;
    const LAYER = "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true], .modal";
    const ls = vis(LAYER).filter((el) => !el.parentElement?.closest(LAYER) && (typeof getComputedStyle !== "function" || getComputedStyle(el).visibility !== "hidden"));
    if (ls.length !== 1) return null;
    const L = ls[0];
    const boxes = vis('input[type=email], input[name=email], input[autocomplete~=email]', L);
    if (boxes.length !== 1 || L.querySelector('input[type="password"]') || /\bpassword\b/.test(lower(L.innerText))) return null;
    return L;
  })();
  const pwHere = signupLayer ? [] : pw;
  const layerText = signupLayer ? lower(signupLayer.innerText) : "";
  const layerSent = !!signupLayer && tried.email === true && /\b(please )?check your (email|inbox)\b/.test(layerText)
    && /\b(magic|sign[- ]?in|log[- ]?in|login) link\b/.test(layerText);
  if (allow("email") && !pwHere.length && (LINK_SENT.test(bodyText) || layerSent)) {
    if (!pol.magic_links) return stop("magic-link", "policy");
    if (!a.emailCode) return stop("magic-link", "email-code-unconfigured");
    if (tried.link) return stop("magic-link", "link-rejected");
    return { route: "magic-link", outcome: "need-link" };
  }
  // The profile's email, to get a code or a sign-in link sent (when the recipe names the sender, or for a code with
  // email_codes on: background.js then finds the sender itself; never with a password field)
  if (allow("email") && !pwHere.length && (a.emailCode || (a.discover && pol.email_codes)) && !tried.email) {
    const em = vis('input[type=email], input[name=email], input[autocomplete~=email], input[autocomplete~=username]', signupLayer || undefined).filter((el) => !el.closest("[role=search]"));
    if (em.length === 1) {
      if (!pol.email_codes && !pol.magic_links) return stop("email-code", "policy");
      if ((signupPage || signupLayer) && !pol.sign_up) return stop("email-code", "policy");
      if (!a.profile) return stop("email-code", "no-profile");
      // (in the sign-up dialog, a box with no form of its own: the dialog is its form, and only a send-a-link/code button)
      const form = em[0].closest("form") || signupLayer || document.body;
      const sub = vis("button, input[type=submit], [role=button]", form).filter((b) => !disabled(b) && EMAIL_SUBMIT.test(label(b))
        && (!signupLayer || /\b(link|code)\b/i.test(label(b))));
      if (sub.length !== 1 && emailGate && emailGate.email === em[0]) {
        // Its send button waits for the terms box (Kimi): tick it first (sign_up + accept_terms, recorded in the key's
        // history); the email goes in and the button is pressed on the next look. Any other required box in that
        // block is a sign-up form; a tick that doesn't hold twice is the human's.
        if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
        const others = all("input[type=checkbox]", emailGate.block).filter((el) => !termsBoxes.includes(el) && el.hasAttribute("required") && el.checked !== true);
        if (others.length) return stop("terms", "signup-form");
        if ((tried.terms || 0) >= 2) return stop("terms", "needs-gesture");
        for (const el of emailGate.unticked) click(el);
        return { route: "terms", outcome: "clicked", termsUrl: termsLink(termsBoxes), combined: true };
      }
      if (sub.length !== 1) {
        // The send button wakes up only once the email is typed (Kimi, after its terms box is ticked): put the profile's
        // email in and press it on the next look. Only when exactly one send control is waiting and the box is still empty.
        const waiting = vis("button, input[type=submit], [role=button]", form).filter((b) => disabled(b) && EMAIL_SUBMIT.test(label(b)) && /\b(code|link)\b/i.test(label(b)));
        const unticked = vis("input[type=checkbox]").filter((el) => el.checked !== true && !cookieBanner(el) && !formChrome(el));
        if (sub.length === 0 && waiting.length === 1 && !unticked.length && !norm(em[0].value)) {
          setValue(em[0], String(a.profile));
          return { route: "email-code", outcome: "typed" };
        }
        return stop("email-code", "no-submit");
      }
      setValue(em[0], String(a.profile));
      click(sub[0]);
      // (the dialog's box keeps the email and its button stays: the caller marks the email sent, so it is pressed once)
      return { route: "email-code", outcome: "clicked", ...(signupLayer ? { layer: true } : {}) };
    }
  }
  // A password field nobody filled, or a sign-up form asking for a new password: the human's -
  // unless the page offers the email-code way out (Notion-style "Send me a login code"), which the
  // email_codes policy explicitly allows: click the fallback and the code flow takes over.
  if (pw.length) {
    const fb = vis("a, button, [role=button]").filter((b) => !disabled(b)
      && /send( me)?( a)?( (sign-?in|login|verification))? code|log ?in with (a )?(code|email|link)|email me a( (sign-?in|login))? code|magic (link|code)/i.test(label(b)));
    if (fb.length === 1 && pol.email_codes && !pwSignup) { click(fb[0]); return { route: "email-code", outcome: "clicked" }; }
    // Our own provider press came back to this page and the password form is all that is left: the press did nothing
    // (a popup flow, a blocked click), which is the truer reason than the form being in the way.
    if (tried.sso) return stop("sso", "sso-no-effect");
    return stop("autofill", pwSignup ? "password-signup" : "password-empty");
  }
  // (e) sign-up: the site's terms checkbox, only in a sign-up this run started (SSO or the emailed code)
  if (termsBoxes.length) {
    // a sign-up this run started, or a page whose URL says it is the sign-up step (where a provider's OAuth sends a
    // new account); sign_up + accept_terms still decide below
    // (a first-time address counts only when its form also asks the new account's name: account creation, not a bare
    // terms wall, which stays the human's unless this run signed up)
    const nameAsked = setupUrl && vis("input", termsBoxes[0].closest("form") || document.body).some((el) => ["text", ""].includes(el.type || "") && !norm(el.value)
      && /\b(full ?name|your name|first ?name|last ?name|name)\b/.test(lower([el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.id && (all(`label[for="${el.id.replace(/"/g, "")}"]`)[0] || {}).innerText].filter(Boolean).join(" "))));
    if (!a.signup && !signupUrl && !nameAsked && !signupFinish) return stop("terms", "terms-not-signup");
    if (!(pol.sign_up && pol.accept_terms)) return stop("terms", "policy");
    const form = termsBoxes[0].closest("form") || document.body;
    // A sign-up form that wants a password is a password account: never ours to create, and never read the field.
    if (form.querySelector("input[type=password]")) return stop("terms", "signup-form");
    // a hard limit anywhere in it (a phone, a card, a code; the sign-up rule set's hardStop): never typed, so it stops
    if (vis("input, textarea", form).some((el) => !["hidden", "checkbox", "radio", "submit", "button", "image", "reset"].includes(el.type)
      && consentRules.hardStop({ kind: "field", label: norm([el.name, el.id, el.placeholder, el.getAttribute("aria-label"), labelText(el)].filter(Boolean).join(" . ")), type: el.type }))) {
      return stop("terms", "signup-form");
    }
    // Its empty name fields: the provider account's display name (a.name), else one made from the profile email's
    // prefix, exactly as the first-time questions do. Nothing else is typed: any other required field stops below.
    {
      const ft = (el) => lower([el.name, el.id, el.placeholder, el.getAttribute("aria-label"), (el.id && all(`label[for="${el.id.replace(/"/g, "")}"]`)[0] || {}).innerText, el.closest("label") && el.closest("label").innerText].filter(Boolean).join(" "));
      const kindOf = (el) => { const t = ft(el); return /\b(first|given)\b|firstname|first_name/.test(t) ? "first" : /\b(last|family|sur)\b|lastname|last_name|surname/.test(t) ? "last" : /\b(full ?name|your name|name)\b|^name$/.test(t) ? "full" : null; };
      const words = a.name ? norm(a.name).split(" ") : String(a.profile || "").split("@")[0].split(/[^\p{L}]+/u).filter((x) => x.length > 1).slice(0, 2).map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase());
      const mail = String(a.profile || "").split("@")[0].split(/[^\p{L}]+/u).filter((x) => x.length > 1);
      if (words.length < 2 && mail.length > 1) words.push(mail[1][0].toUpperCase() + mail[1].slice(1).toLowerCase());
      // a username, handle or login name (Bitrise's /users/sign-up/finalize): made from the email's local part, never a
      // person name typed into it; one the site says is taken stops, and nothing is typed or ticked
      const isUser = (el) => consentRules.fieldAsks([norm([ft(el), el.getAttribute("autocomplete") ? `autocomplete=${el.getAttribute("autocomplete")}` : ""].join(" . ").replace(/[_-]+/g, " "))]) === "username";
      const users = vis("input", form).filter((el) => ["text", ""].includes(el.type || "") && isUser(el));
      if (users.some((el) => norm(el.value) && userTaken(el))) return stop("terms", "signup-form");
      const typed = [];
      for (const el of users.filter((el) => !norm(el.value))) {
        const v = userName(el);
        if (!v) return stop("terms", "signup-form");
        typed.push([el, v]);
      }
      for (const [el, v] of typed) setValue(el, v);
      for (const el of vis("input", form).filter((el) => ["text", ""].includes(el.type || "") && !norm(el.value) && !users.includes(el))) {
        const k = kindOf(el);
        const v = k === "first" ? words[0] : k === "last" ? words.slice(1).join(" ") : k === "full" ? words.join(" ") : "";
        if (v) setValue(el, v);
      }
    }
    const needed = vis("input, select, textarea", form).filter((el) => !["hidden", "checkbox", "radio", "submit", "button", "password"].includes(el.type)
      && (el.hasAttribute("required") || el.getAttribute("aria-required") === "true") && !norm(el.value));
    if (needed.length) return stop("terms", "signup-form");
    const sub = vis("button, input[type=submit], [role=button]", form).filter((b) => !disabled(b) || termsBoxes.length)
      .filter((b) => /^(continue|create( my| an)? account|sign ?up|get started|accept|agree|i agree|finish|submit|complete|next)\b/i.test(label(b)) && !/\bwith\b/i.test(label(b)));
    if (sub.length !== 1) return stop("terms", "no-submit");
    let termsUrl = null;
    // a drawn checkbox (Radix, Novita) is a role=checkbox button with its real input aria-hidden beside it: ticking the
    // input changes nothing the page reads, so the button is what is pressed, and the form is submitted on the next look
    let drew = false;
    for (const el of termsBoxes) {
      const drawn = el.getAttribute("aria-hidden") === "true" && el.parentElement
        ? vis("[role=checkbox]", el.parentElement).filter((x) => x.tagName !== "INPUT") : [];
      if (drawn.length === 1) {
        if (drawn[0].getAttribute("aria-checked") !== "true") { click(drawn[0]); drew = true; }
      } else if (el.checked !== true) click(el);
      const lab = (el.getAttribute("id") && all(`label[for="${el.getAttribute("id").replace(/"/g, "")}"]`)[0]) || el.closest("label") || el.parentElement;
      const link = lab ? all("a[href]", lab).find((x) => /terms/i.test(x.innerText || "")) || all("a[href]", lab)[0] : null;
      if (link && !termsUrl) { try { termsUrl = new URL(link.getAttribute("href"), url).href; } catch (_) {} }
    }
    if (!drew) click(sub[0]);
    return { route: "terms", outcome: "clicked", termsUrl };
  }
  // We clicked SSO and are back on a sign-in page with nothing to do: a popup flow, or the click did nothing.
  if (tried.sso) return stop("sso", "sso-no-effect");
  return stop("none", "no-route");
}

// An SSO button that opens the provider in a popup window (window.open; Jina, 2026-12-08). Chrome answers a page's
// window.open with null when its popup blocker stops it, and nothing else tells the extension. In the page's MAIN
// world, around one sign-in click only: count the page's window.open calls and how many came back null. Never the URL
// or any argument; the page's own window.open is put back by signInPopupWatch("off"). Self-contained.
function signInPopupWatch(mode) {
  const w = window;
  if (mode === "on") {
    if (!w.__ksPopupWatch) {
      const orig = w.open;
      const st = { calls: 0, blocked: 0, orig };
      w.open = function () {
        const r = orig.apply(this, arguments);
        st.calls++;
        if (!r) st.blocked++;
        return r;
      };
      w.__ksPopupWatch = st;
    } else {
      w.__ksPopupWatch.calls = 0;
      w.__ksPopupWatch.blocked = 0;
    }
    return { calls: 0, blocked: 0 };
  }
  const st = w.__ksPopupWatch;
  if (!st) return null;
  const out = { calls: st.calls, blocked: st.blocked };
  if (mode === "off") {
    try { w.open = st.orig; } catch (_) { /* the page froze it */ }
    try { delete w.__ksPopupWatch; } catch (_) { w.__ksPopupWatch = undefined; }
  }
  return out;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { signInPopupWatch, SIGNIN_PROVIDERS, SIGNIN_ROUTES, SIGNIN_REASONS, SIGNIN_DENY, signInPolicy, signInProviders, signInProvider,
    signInPasskeyPage, SIGNIN_PASSKEY_URL, SIGNIN_HINTS,
    signInWhere, signInEvent, signInWaitFacts, signInTermsUrl, signInPage, signInSenderMatches, signInMagicMessage, signInMagicPick,
    signInGmailNewest, signInGmailLinks, signInSenderDomain, signInSiteLabels, signInNamesSite, signInCodeSender,
    signInGmailRows, SIGNIN_FREEMAIL };
}

// Self-contained (serialised into the page): true while the page shows nothing a person could press or fill.
function signInNoControls() {
  return !Array.from(document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, iframe, [role=button], [role=link]'))
    .some((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== "hidden";
    });
}
