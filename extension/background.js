// Keystand background: records recipes (learn mode), replays them (run mode),
// and takes jobs from the local helper so agents can ask for keys.

importScripts("bundled.js"); // TRUSTED_KEYS, verifyBundle, loadBundled, officialRecipe: the snapshot in this package (no network)
importScripts("engine.js"); // in-page functions (doStep, readKey, listKeyRows, ...), validateKey, clickUntil
importScripts("probe.js"); // sensitiveHost, matchesLogin, classifyProbe (the profile scan)
importScripts("snapshot.js"); // snapshotPage: the agent's ref tree, keys masked (built from src/extension/snapshot.ts)
importScripts("replay.js"); // KR6: recipe v2 replay + the hardened drive surface (built from src/extension/replay.ts)
importScripts("signin.js"); // agent sign-in and sign-up before waiting for the human (docs/agent-sign-in.md)
importScripts("trace.js"); // a run's page kinds and timings for the CLI's anonymous usage event (docs/telemetry.md)
importScripts("injection.js"); // KRI: prompt-injection checks (built from src/core/injection.ts; docs/research/prompt-injection.md)
importScripts("update.js"); // the update card and the toolbar's update fact (pure; versions come from the helper and Chrome)

const NEXT = "http://127.0.0.1:8798"; // the helper (keystand serve): paired, hardened drive surface
// Recipe engine version. Keep in step with ENGINE in src/core/resolve.ts. Bump when the
// engine learns a new action or field; the helper refuses jobs that need a newer engine.
// 5: the "probe" job (keystand profiles scan). 6: recipe format v2 replayed natively (selector alternatives,
// keystand.* custom steps), snapshot refs, and the paired keystand helper on 8798. 7: revoke.confirmType (typed confirmations) and
// readKey.reveal (click "Show" inside the created-key dialog); revokes scoped to the dialog the row button opened.
// 8: permsAllowed + the checkPerms step (permission checkboxes from the get job's perms; applyPerms).
// 9: readKey.reveal (row scope), revoke.nativeConfirm through CDP, check.bodyType/headers.
// 10: click.capturePrompt (the mint click's window.prompt text on the recipe's domains is the key; armPromptCapture)
// and readKey.existing (a site's one existing key, read from one element; engine.js readKey).
// 11: short keys (under the generic 24+ shape, MapTiler's 20) when the job's keyRegex is strict (KRI.shortKeyRegexMin):
// readKey scans whole tokens of that shape (step.shortKeyMin) and KRI.keyProblem accepts them.
// 12: revoke.mode "page" (a row's own link opens a page with one confirm button: engine.js listKeyRows click.pageLink,
// revokePage) and the site key id in a row link's path (hrefId); the site's own key shape is masked in the rows
// listKeyRows returns (keyRe, bound per tab by bindKeyRe); a one-key site's row is recorded for a readKey.existing run.
// 13: step.optional (a first-time setup step before the mint: run when its control is there, skipped when it isn't).
// 14: revoke.expire, inlineConfirm, overlayConfirm, rowOpen/after (a revoke through several pages) are known and REFUSED here:
// only the Playwright runner implements them. goneStatus runs here (finder mode `ended`, src/playwright/revoke.ts rowSaysGone).
// 15: revoke.method auto, revoke.emailConfirm, keyParts (the helper answers the method-auto and emailConfirm revokes on
// this path before any job; keyParts runs in the helper's get flow).
// 16: revoke.openVia as a list and revoke.panel (the helper refuses a panel revoke on this path before any job).
// 17: what this extension runs of engines 14 and 16 (docs/extension-parity.md): revoke.goneStatus and revoke.openVia, a link
// or a list. No recipe field needs 17; the helper sends such a revoke to an extension only at 17 (EXT_REVOKE_PARITY_ENGINE).
// 18: revoke.inlineConfirm, overlayConfirm and expire (the helper proves the expiry), checks shared with Playwright.
// 19: revoke.rowOpen + after, revoke.panel (a revoke through several pages or a panel) and revoke.method "auto"; the reading, checks, picks and
// panel finder shared with Playwright (src/core/revoke_hops.ts, revoke_auto_pick.ts, row_controls_page.ts). No recipe field needs 19.
// 20: the get side (docs/extension-parity.md): a two-part key (keyParts: id and secret, read by src/core/parts_page.ts as
// the Playwright runner reads them), a regenerate-only site's rotation (its nativeConfirm answered on the mint click
// only), check.vars (src/core/checkvars.ts), chat widgets closed before a press. The helper sends such a get to an
// extension only at 20 (EXT_GET_PARITY_ENGINE).
// 21: revoke.emailConfirm (the one confirmation a site emails to finish a delete we pressed, read by the get side's strict
// Gmail row rules; src/core/revoke_email_page.ts) and the list-response proof (net-hook.js summarises the site's own
// keys-list answers in memory: src/core/listtrace.ts). The helper sends an emailConfirm revoke only at 21
// (EXT_EMAIL_CONFIRM_ENGINE); the list-response proof needs no gate (an older extension proves by the list as before).
const ENGINE = 21;
// Both header spellings are sent for one release so old helpers (X-Keyrack*) and new ones (X-Keystand*) both accept us.
const HDR = { "X-Keystand": "1", "X-Keyrack": "1", "Content-Type": "application/json" };
const DEFAULT_LOGIN = ["/login", "/signin", "/sign-in", "/signup", "/sign-up", "/auth", "accounts.google.com"];

// ---------- storage helpers ----------
const get = async (k) => (await chrome.storage.local.get(k))[k];
const set = (k, v) => chrome.storage.local.set({ [k]: v });

// Where a recipe comes from (the same order as the helper): your own, learned in this browser
// -> the local helper's pick (your ~/.keystand recipes, the repo in dev mode, the signed feed it pulled and verified)
// -> the verified snapshot bundled in this extension package.
// This extension never fetches recipes or the feed from the network itself: newer official recipes arrive only
// from the helper on 127.0.0.1. Jobs from the helper carry their recipe, so this is only used for popup runs.
let bundledCache;
async function bundledFeed() {
  if (bundledCache === undefined) bundledCache = await loadBundled();
  return bundledCache;
}
async function resolveRecipe(site) {
  const local = ((await get("recipes")) || {})[site];
  if (local) return { recipe: local, meta: { source: "user" } };
  const token = await get("nextToken"); // the paired helper only (an unpaired caller gets 401)
  if (token) {
    try {
      const r = await fetch(`${NEXT}/recipes/${encodeURIComponent(site)}?engine=${ENGINE}`, { headers: { ...HDR, "X-Keystand-Token": token, "X-Keyrack-Token": token } });
      if (r.ok) return { recipe: await r.json(), meta: { source: "helper" } };
      // the helper's signed block list switched this site off: no run, not even from the bundled snapshot
      if (r.status === 403 && ((await r.json().catch(() => ({}))) || {}).kind === "blocked") return null;
    } catch (_) {}
  }
  return officialRecipe(site, { bundled: await bundledFeed(), engine: ENGINE });
}
async function getRecipe(site) {
  const r = await resolveRecipe(site);
  return r ? r.recipe : null;
}

// Which Google account is this Chrome profile signed in as? ("" if not signed in to Chrome.)
// This is the *profile*, not the website account; the ledger keeps them separate.
async function profileEmail() {
  try {
    const info = await chrome.identity.getProfileUserInfo({ accountStatus: "ANY" });
    return info.email || null;
  } catch (_) { return null; }
}

// Runs in the page: which account is this? The recipe's own "who am I" endpoint, else the site's auth SDK (Clerk,
// Firebase). An address merely SHOWN on the page (a support@ footer, a teammate) is read only when the recipe points at
// the page that shows the account (`account.page`, passed here as {page}): a real run recorded a site's support address
// as the account (2026-12-21). With nothing here, the caller uses the Chrome profile's own signed-in identity.
function pageAccount(spec) {
  const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/;
  // 1) The site's own "who am I" endpoint, called with the user's session (same origin). Only the named field is kept.
  if (spec && spec.url) {
    return fetch(spec.url, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j) return null;
        const v = String(spec.field || "email").split(".").reduce((o, k) => (o == null ? o : o[k]), j);
        return typeof v === "string" && v.length < 200 ? v : null;
      })
      .catch(() => null);
  }
  // 2) Common auth SDKs keep the signed-in user in the page: Clerk (OpenRouter, ...), Firebase (ElevenLabs, ...).
  try {
    const c = window.Clerk && window.Clerk.user;
    const ce = c && c.primaryEmailAddress && c.primaryEmailAddress.emailAddress;
    if (ce) return ce;
  } catch (_) {}
  const viaFirebase = () => new Promise((res) => {
    try {
      const rq = indexedDB.open("firebaseLocalStorageDb");
      rq.onerror = () => res(null);
      rq.onsuccess = () => {
        try {
          const db = rq.result;
          if (!db.objectStoreNames.contains("firebaseLocalStorage")) return res(null);
          const all = db.transaction("firebaseLocalStorage").objectStore("firebaseLocalStorage").getAll();
          all.onsuccess = () => res((all.result || []).map((r) => r && r.value && r.value.email).find(Boolean) || null);
          all.onerror = () => res(null);
        } catch (_) { res(null); }
      };
    } catch (_) { res(null); }
  });
  // 3) only on the recipe's account page: an email shown there, or hidden in an avatar's title/aria-label/alt.
  if (!(spec && spec.page)) return viaFirebase();
  const m = document.body.innerText.match(EMAIL);
  if (m) return m[0];
  for (const el of document.querySelectorAll("[title], [aria-label], img[alt], [data-email]")) {
    const v = [el.getAttribute("title"), el.getAttribute("aria-label"), el.getAttribute("alt"), el.getAttribute("data-email")].join(" ");
    const mm = v.match(EMAIL);
    if (mm) return mm[0];
  }
  return viaFirebase();
}

async function saveRecipe(recipe) {
  const all = (await get("recipes")) || {};
  all[recipe.site] = recipe;
  await set("recipes", all); // in this browser only: the helper takes recipes from `keystand learn`, not from here
  return {};
}

// ---------- domains: a recipe only acts on its own sites ----------
function baseDomain(host) {
  const p = String(host || "").toLowerCase().split(".");
  const n = p.length >= 3 && p[p.length - 1].length === 2 && ["co", "com", "net", "org", "ac", "gov", "edu"].includes(p[p.length - 2]) ? 3 : 2;
  return p.slice(-n).join(".");
}
function recipeDomains(recipe) {
  if (recipe && recipe.domains && recipe.domains.length) return recipe.domains;
  try { return [baseDomain(new URL(recipe.startUrl).hostname)]; } catch (_) { return []; }
}
// Roots where anyone can get a subdomain: a domain entry that is (under) one of these matches only that exact host.
// Kept in step with MULTI_TENANT in src/core/pyurl.ts (tests/deno/ceiling_test.ts compares them).
const MULTI_TENANT = ["atlassian.net", "fal.run", "railway.app", "weaviate.cloud", "amazonaws.com", "appspot.com", "azurewebsites.net", "cloudfront.net", "deno.dev", "firebaseapp.com", "fly.dev", "herokuapp.com", "hf.space", "modal.run", "netlify.app", "ngrok-free.app", "ngrok.io", "onrender.com", "pages.dev", "repl.co", "replit.app", "supabase.co", "vercel.app", "web.app", "workers.dev"];
const multiTenant = (d) => MULTI_TENANT.some((m) => d === m || d.endsWith("." + m));
function onDomain(url, domains) {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      domains.some((d) => typeof d === "string" && (h === d || (h.endsWith("." + d) && !multiTenant(d))));
  } catch (_) { return false; }
}

// ---------- consent and on-demand content scripts (docs/store-listing.md) ----------
// The one consent, to automation, on welcome.html step 2 ("I agree"): signing in, signing up and reading emailed
// codes to sign up. Until the person agrees to this version the extension takes no helper jobs, doesn't pair (or
// even look for the helper), handles no key, drives no page and never opens Gmail. What automation may do after that
// is the CLI's `keystand settings` (sign_in, sign_up, email_codes, magic_links...): the real switches. Once paired,
// the record {version, at, termsVersion} is also sent to the helper (POST /consent), which keeps it in ~/.keystand.
// "automation-2" (2026-12-12) is the same consent plus one line: while a key run or revoke is going, Chrome shows
// its "started debugging this browser" bar, because Keystand watches the work tab for native prompts (alerts,
// confirms, "Leave site?") so a run never hangs. Everyone who agreed to "automation-1" or the older "disclosure-1"
// plus the Gmail switch sees the page once more. Bump CONSENT_VERSION only when the disclosure materially changes
// (see CLAUDE.md).
// "automation-3" (2026-12-17) adds the statement "You are 18 or older": only with it may a sign-up's "I am 18 or over"
// control be pressed for the person (the helper's job policy carries age_confirmed).
// "automation-4" (2026-12-21, decided by the maintainer) says plainly that Keystand reads a sign-in code or link, or the
// one confirmation a site emails to finish a delete it pressed, from the Gmail tab, used once in memory and never
// stored (docs/store-listing.md). Every earlier version no longer counts: everyone agrees once more on the setup page.
const CONSENT_VERSION = "automation-4";
const CONSENT_VERSIONS = ["automation-4"]; // every version that still counts as the consent
async function consented() {
  const c = await get("consent");
  if (c && CONSENT_VERSIONS.includes(c.version)) return true;
  return false;
}
// An agreement to an older text is kept (never deleted) but no longer counts: the setup page and the popup say it needs
// renewing, and a job says so in its refusal.
async function consentRenew() {
  const c = await get("consent");
  return !!(c && typeof c.version === "string" && !CONSENT_VERSIONS.includes(c.version));
}
async function needConsent() {
  if (!(await consented())) {
    throw new RunError("needs-consent", (await consentRenew())
      ? "Keystand's agreement changed (it now says it reads a sign-in code or link from Gmail): agree again on the Keystand setup page (click the Keystand icon); nothing was done"
      : "The Keystand extension is waiting for you to agree to automation (click the Keystand icon); nothing was done");
  }
}

// ---------- the toolbar: the state at a glance (icon + badge + tooltip) ----------
// consent: not agreed yet · setup: no helper answers (install or start keystand) · pair: keystand runs but this browser
// isn't paired · ready · working: a key run is going · you: a human step (sign in, approve, finish by hand) · error: the
// last run stopped (until the popup dismisses it or another run starts) · rec: learn mode · incompatible: this extension
// and the CLI don't match (one must be updated) · update: a newer CLI or extension is released (or Chrome downloaded
// one). Icons: tools/make_icons.mjs.
const TOOLBAR = {
  consent: { icon: "off", badge: "!", color: "#2f5bea", title: "Keystand: agree to automation to start" },
  setup: { icon: "off", badge: "SET", color: "#5a6683", title: "Keystand: not running. Install it, or run: keystand start" },
  pair: { icon: "", badge: "PAIR", color: "#2f5bea", title: "Keystand: pair this browser (keystand pair <code>)" },
  ready: { icon: "", badge: "", color: "#2f5bea", title: "Keystand: ready" },
  working: { icon: "", badge: "RUN", color: "#15803d", title: "Keystand: getting a key" },
  you: { icon: "attn", badge: "YOU", color: "#b45309", title: "Keystand: needs you" },
  error: { icon: "error", badge: "ERR", color: "#c2410c", title: "Keystand: the last run stopped" },
  rec: { icon: "", badge: "REC", color: "#c2410c", title: "Keystand: learning this site" },
  incompatible: { icon: "attn", badge: "OLD", color: "#b45309", title: "Keystand: update needed (open Keystand to see which)" },
  update: { icon: "", badge: "UPD", color: "#2f5bea", title: "Keystand: an update is available" },
};
// What the toolbar knows: next = keystand (8798) answered (null: not
// looked yet); runs = key runs going; human = the badge word of a human wait; error = the last run's {kind, site, at};
// jobs = helper jobs being handled (any command); versions = the helper's last /ext/version answer (null: unknown).
const look = { next: null, runs: 0, human: null, error: null, stop: false, jobs: 0, versions: null, versionsAt: 0, wantReload: false };
// Pure: the one state the toolbar shows. A human step beats a run, a run beats setup/pair, setup beats "update needed",
// which beats an old error (the popup shows one card: the update, with a line that the last run stopped too), and that
// beats "update available", which only ever replaces "ready".
function toolbarState(f) {
  if (!f.consent) return { state: "consent" };
  if (f.recording) return { state: "rec" };
  if (f.human || f.approvals || f.manual) return { state: "you", badge: f.human || (f.approvals ? "OK?" : "KEY") };
  if (f.runs) return { state: "working" };
  if (f.next === false) return { state: "setup" };
  if (f.next && !f.paired) return { state: "pair" };
  if (f.update === "incompatible") return { state: "incompatible" };
  if (f.error) return { state: "error" };
  if (f.update === "update") return { state: "update" };
  return { state: "ready" };
}
async function toolbarFacts() {
  const manual = Object.values((await get("manual")) || {}).filter((v) => Date.now() - v.at < 30 * 60 * 1000).length;
  return { consent: await consented(), recording: !!(await get("recording")), human: look.human, approvals: approvals.size,
    manual, runs: look.runs, next: look.next, paired: !!(await get("nextToken")), error: look.error,
    update: updateFact(look.versions, await get("extUpdate"), extVersion()) };
}
const iconPaths = (v) => Object.fromEntries([16, 32].map((n) => [n, `icons/icon${v ? "-" + v : ""}-${n}.png`]));
async function paint() {
  try {
    const { state, badge } = toolbarState(await toolbarFacts());
    const t = TOOLBAR[state];
    chrome.action.setBadgeText({ text: badge ?? t.badge });
    chrome.action.setBadgeBackgroundColor({ color: t.color });
    if (chrome.action.setIcon) Promise.resolve(chrome.action.setIcon({ path: iconPaths(t.icon) })).catch(() => {});
    if (chrome.action.setTitle) chrome.action.setTitle({ title: badge && state === "you" ? `${t.title} (${badge})` : t.title });
    return state;
  } catch (_) { return null; }
}
// A key run (popup or helper job) shows "working" while it goes; a failure is the "error" state until dismissed.
async function asRun(site, fn) {
  look.runs++;
  look.error = null;
  paint();
  try { return await fn(); }
  catch (e) {
    const kind = (e && e.kind) || "unknown";
    if (kind !== "stopped") look.error = { kind, site: site ? String(site).slice(0, 64) : null, at: Date.now(), ...(kind === "native-prompt" ? { prompt: errorInfo(e).prompt } : {}) };
    throw e;
  } finally {
    look.runs = Math.max(0, look.runs - 1); // an abandoned run's late finally must not go below zero
    if (!look.runs) look.stop = false;
    paint();
    if (!look.runs && look.wantReload) setTimeout(maybeReload, 1000); // after a popup run's answer reached the popup
  }
}
// The popup's Stop: the next step boundary of every key run throws "stopped" (a run past its create click then
// becomes "finish by hand", as any failure there does; nothing is retried).
function checkStop(where = {}) {
  if (look.stop && look.runs) throw new RunError("stopped", "Stopped from the Keystand popup", where);
}

// The sites Keystand works on: a recipe's own domains, as match patterns (https only, the domain and its subdomains).
function domainOrigins(domains) {
  const out = [];
  for (const d of domains || []) {
    const h = String(d || "").toLowerCase().replace(/^\*?\.+/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h)) continue;
    out.push(`https://${h}/*`, `https://*.${h}/*`);
  }
  return [...new Set(out)];
}

// net-hook.js and clipboard-hook.js must run at document_start in the page's own world, before the page's scripts
// (they wrap fetch/XHR, the clipboard and confirm()), so they can't be injected after the page loaded. They are not
// manifest content scripts on every page: they are registered on demand, only for the domains of the recipes and
// drive sessions Keystand has run in this browser (hookSites, called right before a run opens its tab), never on
// Gmail, other Google account pages or the sign-in providers (HOOK_EXCLUDE). recorder.js (learn mode) is injected
// into the recording tab only (startRecording).
const HOOKS_ID = "ks-hooks";
const HOOK_EXCLUDE = ["https://mail.google.com/*", "https://accounts.google.com/*", "https://calendar.google.com/*",
  "https://login.microsoftonline.com/*", "https://login.live.com/*", "https://github.com/login*"];
let hooksQueue = Promise.resolve();
function hookSites(origins) {
  const run = async () => {
    if (!chrome.scripting || !chrome.scripting.registerContentScripts) return;
    try {
      const add = (origins || []).filter((o) => /^https:\/\/[^/]+\/\*$/.test(o) && !HOOK_EXCLUDE.includes(o));
      const known = (await get("hookOrigins")) || [];
      const matches = [...new Set([...known, ...add])].sort().slice(-400);
      if (matches.length !== known.length || matches.some((m, i) => m !== known[i])) await set("hookOrigins", matches);
      const have = await chrome.scripting.getRegisteredContentScripts({ ids: [HOOKS_ID] });
      if (have.length === 1 && JSON.stringify([...(have[0].matches || [])].sort()) === JSON.stringify(matches)) return;
      if (have.length) await chrome.scripting.unregisterContentScripts({ ids: [HOOKS_ID] });
      if (!matches.length) return;
      await chrome.scripting.registerContentScripts([
        { id: HOOKS_ID, matches, excludeMatches: HOOK_EXCLUDE, js: ["clipboard-hook.js", "net-hook.js"], runAt: "document_start", world: "MAIN", persistAcrossSessions: true },
      ]);
    } catch (e) {
      console.warn("Keystand: content scripts:", String((e && e.message) || e));
    }
  };
  return (hooksQueue = hooksQueue.then(run, run));
}

// Errors from a recipe run carry a fixed kind, the step index and the action, never page text,
// so they can go into a "report broken recipe" issue as they are.
class RunError extends Error {
  constructor(kind, message, info = {}) {
    super(message);
    this.kind = kind;
    this.step = info.step ?? null;
    this.action = info.action ?? null;
    this.found = info.found ?? null; // the simple finder's report (tool names, a score): never a key
    this.candidates = info.candidates ?? null; // a tie: each row's own words, cut short and key-masked
    this.why = typeof info.why === "string" ? info.why : null; // method auto: one code of AUTO_SENTENCE (src/core/revoke_why.ts)
    this.method = info.method === "auto" ? "auto" : null;
  }
}
// describeLayers' answer cut to its fixed shape: small counts and yes/no only (it reaches the CLI's JSON)
const layersInfo = (r, url = "", recipe = null) => {
  if (!r || typeof r !== "object") return null;
  const n = (v) => (Number.isInteger(v) && v >= 0 ? Math.min(v, 99) : 0);
  const kind = pageKindOf(url, recipe, r); // the address and the screen together (engine.js)
  const page = ["provider", "login", "terms", "onboarding", "missing-field", "verify-email", "two-factor", "paywall", "blocked", "bot-check", "keys"].find((p) => p === kind);
  return { ...(page ? { page } : {}), dialogs: n(r.dialogs), modal: r.modal === true, banners: n(r.banners), overlays: n(r.overlays), frames: n(r.frames), offFrames: n(r.offFrames), scrollLock: r.scrollLock === true };
};
const errorInfo = (e) => ({ kind: (e && e.kind) || "unknown", step: e && e.step != null ? e.step : null, action: (e && e.action) || null,
  ...(e && e.kind === "native-prompt" ? { prompt: NATIVE_PROMPTS.includes(e.prompt) ? e.prompt : "unresponsive" } : {}),
  ...(e && e.layers ? { layers: e.layers } : {}),
  ...(e && e.found ? { found: e.found } : {}),
  ...(e && Array.isArray(e.candidates) ? { candidates: e.candidates } : {}),
  ...(e && typeof e.why === "string" && /^[a-z-]{2,40}$/.test(e.why) ? { why: e.why } : {}),
  ...(e && e.method === "auto" ? { method: "auto" } : {}) });

// Shape a recipe taught in this browser so it passes the helper's lint: no recorder-only
// fields, the mint click marked, domains from the start URL, honest metadata.
function tidyRecipe(recipe, learnedBy) {
  const steps = recipe.steps.map(({ at, via, dryRun, ...s }) => { // `at`: where a drive step happened (not a recipe field)
    if (s.action !== "goto") delete s.url; // a goto keeps its url (it used to be stripped with the rest)
    if (s.action === "fill") {
      delete s.label;
      const v = String(s.value || "");
      if (v.length > 64 || v.includes("@") || v.includes("://")) s.value = "{label}";
    }
    return s;
  });
  const ri = steps.findIndex((s) => s.action === "readKey");
  if (ri > 0 && !steps.some((s) => s.mints)) {
    for (let i = ri - 1; i >= 0; i--) if (steps[i].action === "click") { steps[i].mints = true; break; }
  }
  const today = new Date().toISOString().slice(0, 10);
  return {
    ...recipe, steps,
    domains: recipe.domains || recipeDomains(recipe),
    learnedBy: recipe.learnedBy || learnedBy,
    learnedAt: recipe.learnedAt || today,
    verified: recipe.verified || { level: "minted", at: today }, // saved only after a real key was read
  };
}

// ---------- learn mode ----------
// Learn mode needs recorder.js (and clipboard-hook.js, to see a Copy button's key) in the recording tab only: injected
// now, and again after each navigation of that tab while recording (tabs.onUpdated below).
// learnClipOn tells clipboard-hook.js (MAIN world) to post a copied key's prefix (never the key) for recorder.js.
function learnClipOn() { window.__ksLearnClip = true; }
async function injectRecorder(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", files: ["clipboard-hook.js"] }).catch(() => {});
  await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: learnClipOn }).catch(() => {});
  await chrome.scripting.executeScript({ target: { tabId }, files: ["recorder.js"] }).catch(() => {});
}
async function startRecording(tab) {
  await needConsent();
  let host = null;
  try { const u = new URL(tab.url); if (u.protocol === "https:") host = u.hostname; } catch (_) {}
  if (!host) return { ok: false, error: "Open the site's dashboard (an https page) in this tab first, then press Learn." };
  await hookSites(domainOrigins([baseDomain(host)]));
  await set("rec", { tabId: tab.id, startUrl: tab.url, steps: [], key: null });
  await set("recording", true);
  await injectRecorder(tab.id);
  await paint();
  return { ok: true };
}

async function stopRecording({ site, envVar }) {
  const rec = await get("rec");
  await set("recording", false);
  paint();
  if (!rec) return { ok: false, error: "Not recording" };
  if (!rec.key) return { ok: false, error: "No API key was seen while recording. Try again and make sure the key shows on screen or you click Copy." };
  const host = new URL(rec.startUrl).hostname;
  const recipe = tidyRecipe({
    site: site || host.replace(/^(www|dev|app|dashboard|console)\./, "").split(".")[0],
    envVar: envVar || null,
    startUrl: rec.startUrl,
    loginPatterns: DEFAULT_LOGIN,
    steps: [...rec.steps, { action: "readKey", selector: rec.key.selector || null, prefix: rec.key.prefix || "" }],
  }, "human");
  recipe.envVar = recipe.envVar || `${recipe.site.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`;
  const saved = await saveRecipe(recipe);
  await chrome.storage.local.remove("rec");
  return { ok: true, recipe, warning: saved.warning };
}

// What only the popup (an extension page with no tab) may ask: start a run, paste a key, change recipes or learn
// mode. A content script in a page (recorder.js; or a compromised renderer speaking for it) has sender.tab set by
// Chrome and gets {ok: false}; it may only report learn steps for its own recording tab (rec-step / rec-key).
const POPUP_ONLY = new Set(["run", "manual-submit", "manual-dismiss", "delete-recipe", "start-recording", "stop-recording", "dismiss-error", "approval-answer", "stop-runs", "ext-update"]);
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg !== "object" || (POPUP_ONLY.has(msg.type) && (!sender || sender.tab || (sender.id && sender.id !== chrome.runtime.id)))) {
    reply({ ok: false });
    return false;
  }
  (async () => {
    if (msg.type === "rec-step" || msg.type === "rec-key") {
      const rec = await get("rec");
      if (!rec || (sender.tab && sender.tab.id !== rec.tabId)) return reply({});
      if (msg.type === "rec-step") {
        const last = rec.steps[rec.steps.length - 1];
        const same = last && last.action === msg.step.action && last.selector === msg.step.selector;
        if (same && msg.step.action === "fill") last.value = msg.step.value;
        else if (!same) rec.steps.push(msg.step);
      } else if (!rec.key || msg.via === "dom") {
        rec.key = { via: msg.via, selector: msg.selector, prefix: msg.prefix };
      }
      await set("rec", rec);
      return reply({});
    }
    if (msg.type === "approvals") return reply({ items: [...approvals.values()].map((x) => x.card) });
    if (msg.type === "approval-answer") {
      // only the popup (an extension page, no tab) can answer: content scripts and web pages can't approve
      if (sender.tab || (sender.id && sender.id !== chrome.runtime.id)) return reply({ ok: false });
      const x = approvals.get(String(msg.id));
      if (x) x.finish(msg.approved === true, msg.approved === true ? "approved" : "denied");
      return reply({ ok: !!x });
    }
    if (msg.type === "start-recording") return reply(await startRecording(msg.tab).catch((e) => ({ ok: false, error: String(e.message || e) })));
    if (msg.type === "stop-recording") return reply(await stopRecording(msg));
    if (msg.type === "status") {
      // Before consent the helper isn't even looked for (welcome.html step 2 comes first).
      const consent = await consented();
      if (consent) {
        look.next = await nextUp();
        if (look.next && !(await get("nextToken")) && !pollingNext) pollNextLoop(); // make the pair code now
      }
      const np = await get("nextPair");
      const paired = !!(await get("nextToken"));
      const state = await paint();
      return reply({ state, consent, consentRenew: !consent && (await consentRenew()), recording: !!(await get("recording")), rec: await get("rec"), recipes: (await get("recipes")) || {},
        nextServer: look.next === true, paired, nextPairCode: np && !paired ? np.code : null,
        human: look.human, error: look.error, runs: look.runs, stopping: look.stop,
        autonomy: consent && paired && look.next ? await nextAutonomy() : null,
        setup: consent && paired && look.next ? cleanSetup(await nextSettings()) : null,
        tour: consent && paired && look.next ? cleanTour(await nextSettings()) : null,
        update: await updateStatus(consent && paired && look.next) });
    }
    if (msg.type === "tour-audio") {
      if (sender.tab || (sender.id && sender.id !== chrome.runtime.id)) return reply({ ok: false }); // our own pages only
      return reply(await tourAudio());
    }
    if (msg.type === "ext-update") {
      if (sender.tab || (sender.id && sender.id !== chrome.runtime.id)) return reply({ ok: false }); // the popup only
      return reply(await extUpdateNow());
    }
    if (msg.type === "stop-runs") {
      if (sender.tab) return reply({ ok: false }); // the popup only
      look.stop = look.runs > 0;
      return reply({ ok: look.stop });
    }
    if (msg.type === "dismiss-error") {
      look.error = null;
      return reply({ state: await paint() });
    }
    if (msg.type === "delete-recipe") {
      const all = (await get("recipes")) || {};
      delete all[msg.site];
      await set("recipes", all);
      return reply({ ok: true });
    }
    if (msg.type === "manual-list") return reply({ items: await manualItems(), cookies: await cookiesGranted() });
    if (msg.type === "manual-dismiss") return reply(await dropManual(msg.site));
    if (msg.type === "manual-submit") {
      if (!(await consented())) return reply({ ok: false, error: "Agree to what Keystand does first (the welcome page); nothing was saved." });
      return reply(await submitManual(msg.site, msg.key));
    }
    if (msg.type === "run") {
      // The popup no longer makes keys itself (security review 2026-12-21 M1): a popup run wrote no pending ledger row,
      // used no store and handed the key to the popup, which put it in the OS clipboard. A key is made only by
      // `keystand get` through the helper (pending row first, then the stores). Nothing is run here.
      return reply({ ok: false, error: `Run \`keystand get ${String(msg.site || "").replace(/[^\w.-]/g, "").slice(0, 60)}\` in a terminal: the helper makes the key and saves it to your stores.` });
    }
  })();
  return true;
});

// ---------- finish by hand ----------
// After a run failed at/after the mint click, the popup offers a paste box for that site. The token
// (from a helper job) lets the helper deliver the pasted key exactly where `keystand get` would have.
// Stored: site, token, dashboard URL, prefix hint. Never the key.
async function manualItems() {
  const items = (await get("manual")) || {};
  const fresh = Object.fromEntries(Object.entries(items).filter(([, v]) => Date.now() - v.at < 30 * 60 * 1000));
  if (Object.keys(fresh).length !== Object.keys(items).length) await set("manual", fresh);
  return fresh;
}
async function saveManual(site, recipe, token, kind, keyRegex) {
  const items = await manualItems();
  const read = recipe && KR6.isV2Recipe(recipe) ? KR6.readOpV2(recipe) : ((recipe && recipe.steps) || []).find((s) => s.action === "readKey") || {};
  const url = (recipe && (recipe.keysPage || recipe.startUrl)) || null;
  // kind "add": `keystand add <site> --browser` asked for this box (no run failed); else a run stopped after the mint.
  // keyRegex: the job's, kept only when strict (KRI.shortKeyRegexMin), so the paste box takes a short key (MapTiler).
  const shortRe = typeof keyRegex === "string" && (KRI.shortKeyRegexMin(keyRegex) || /dp\\\.|snx_proj_/.test(keyRegex)) ? keyRegex : null;
  items[site] = { site, token, url: url && onDomain(url, recipeDomains(recipe)) ? url : null, prefix: read.prefix || "", at: Date.now(), ...(kind === "add" ? { kind } : {}), ...(shortRe ? { keyRegex: shortRe } : {}) };
  await set("manual", items);
  paint();
}
async function dropManual(site) {
  const items = await manualItems();
  delete items[site];
  await set("manual", items);
  paint();
  return { ok: true };
}
async function submitManual(site, key) {
  const item = (await manualItems())[site];
  if (!item) return { ok: false, error: "Nothing to finish for this site (it may have expired)." };
  const v = validateKey(key, item.prefix, item.keyRegex && KRI.shortKeyFits(String(key || "").trim(), item.keyRegex));
  if (!v.ok) return { ok: false, error: `That doesn't look right: ${v.why}.` };
  // The paste goes to keystand (8798) with the job's single-use token and the pairing token.
  if (!item.token) return { ok: false, error: `This box has no keystand job behind it: run \`keystand add ${site} --browser\` to put the key in. Nothing was saved.` };
  const nextTok = await get("nextToken");
  if (!nextTok) return { ok: false, error: "The extension isn't paired with keystand any more. Nothing was saved." };
  let r, body;
  try {
    r = await fetch(`${NEXT}/manual`, { method: "POST", headers: { ...HDR, "X-Keystand-Token": nextTok, "X-Keyrack-Token": nextTok }, body: JSON.stringify({ site, token: item.token, key: v.key }) });
    body = await r.json().catch(() => ({}));
  } catch (_) {
    return { ok: false, error: "Keystand isn't running (keystand start). Nothing was saved." };
  }
  if (!r.ok) return { ok: false, error: body.error || `helper said ${r.status}` };
  await dropManual(site);
  return { ok: true, summary: body.summary || "Saved." };
}
async function cookiesGranted() {
  try { return await chrome.permissions.contains({ permissions: ["cookies"] }); } catch (_) { return false; }
}

// ---------- run mode ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitLoaded(tabId, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === "complete") {
      // An SPA (React/Vue/Next) can report "complete" while its initial data fetch is still pending
      // (LangSmith, Axiom): the page shows only a progressbar or empty shell. Give SPAs a settle
      // period, and if the body is still empty, one reload often fixes the hang.
      await sleep(1000); // let the SPA hydrate
      const has = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => {
          const b = document.body;
          if (!b) return false;
          const text = b.innerText || "";
          return text.trim().length > 5 || b.querySelectorAll("button, input, [role=button]").length > 2;
        },
      }).catch(() => [{ result: true }]); // if the check itself fails, assume loaded
      if (has && has[0] && has[0].result) return t;
      // page is "complete" but looks empty: one reload after 8s of emptiness
      if (Date.now() - t0 > 8000 && !reloadedTabs.has(tabId)) {
        reloadedTabs.add(tabId);
        await chrome.tabs.reload(tabId).catch(() => {});
        await sleep(2000);
        continue; // re-wait after reload
      }
      return t; // give up waiting, let the caller handle a slow page
    }
    await sleep(250);
  }
  return chrome.tabs.get(tabId);
}

// Until the tab leaves `url` (or starts loading another page), at most `timeout` ms. Returns whether it moved.
async function waitUrlChange(tabId, url, timeout = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    await sleep(250);
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return false;
    if (t.url !== url || (t.pendingUrl && t.pendingUrl !== url)) return true;
  }
  return false;
}

// Pages only the human should get past: sign-up questionnaires, age/terms confirmation.
// ONBOARDING: where a site lands a fresh sign-in; the sign-in itself is done there (trySignIn), and the run's next
// navigation to its start page decides whether the site really insists on it (then it is the human's).
const ONBOARDING = ["/onboarding", "/welcome", "/getting-started"];
const HUMAN_ONLY = [...ONBOARDING, "/verify-email", "/accept-terms"];
const onLoginPage = (url, recipe, onboarding = true) => {
  if ([...(recipe.loginPatterns || DEFAULT_LOGIN), ...HUMAN_ONLY].some((p) => (onboarding || !ONBOARDING.includes(p)) && url.includes(p))) return true;
  const k = urlKind(url, recipe); // the shared classifier (below) catches what a recipe's own list missed
  return k === "login" || k === "terms" || (onboarding && k === "setup");
};

// recipe.loginCookie: is the site's session cookie there? Presence only: the cookie objects never
// leave this function and the value is never read, logged or sent. Needs the optional "cookies"
// permission (granted from the popup); without it this returns null and URL/DOM checks decide.
async function sessionCookiePresent(recipe) {
  if (!recipe.loginCookie || !chrome.cookies) return null;
  try {
    if (!(await chrome.permissions.contains({ permissions: ["cookies"] }))) return null;
    for (const domain of recipeDomains(recipe)) {
      const found = await chrome.cookies.getAll({ domain, name: recipe.loginCookie });
      if (found.length) return true;
    }
    return false;
  } catch (_) { return null; }
}

async function isLoginPage(tabId, recipe, onboarding = true) {
  const t = await chrome.tabs.get(tabId);
  if (onLoginPage(t.url, recipe, onboarding)) return true;
  if ((await sessionCookiePresent(recipe)) === false) return true;
  if (await inPage(tabId, looksLikeLogin).catch(() => false)) return true;
  // A full-page "we updated our terms, accept to continue" gate counts too (signin.js handles it, else the human).
  const p = recipeDomains(recipe).length && signInWhere(t.url, recipeDomains(recipe)) === "site"
    ? await inSignIn(tabId, { where: "site", probe: true }).catch(() => null) : null;
  return !!(p && p.termsGate);
}

// The provider account's display name seen on its chooser during a run, by the run's tab: memory only, dropped when
// the tab closes; used only to fill a site's first-time name fields (signInPage "onboarding").
const runAccountName = new Map();
// A sign-up this run started (a provider press, a sign-up link, an emailed code sent), by the run's tab, for 15 minutes:
// the sign-in routine runs once per pass of signInBeforeSteps, and a new account's terms or first-time page often comes
// up in the NEXT pass (the start page reopened after the provider). Before, that pass began with "no sign-up this run"
// and refused the terms box (Fireworks, Anthropic: "terms-not-signup", Windows run 2026-12-15). Memory only.
const runSignup = new Map();
const signupThisRun = (tabId) => { const at = runSignup.get(tabId); return !!at && Date.now() - at < 15 * 60 * 1000; };
if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener((id) => { runAccountName.delete(id); runSignup.delete(id); });
// A site's first-time questions by their address (the same words pastSetupQuestions reads).
const onboardingAddress = (url) => { try { return /(^|\/)(welcome|onboarding|getting-started|about-you|profile-setup|survey)(\/|$)/.test(new URL(url).pathname.toLowerCase()); } catch (_) { return false; } };
// What an address alone says the page is. The rules live in engine.js (urlSays), where the one classifier that also
// reads the screen (pageKindOf) uses them too, in this extension and in the Playwright runner.
const urlKind = (url, recipe = null) => urlSays(url, recipe);
const setupPage = (url) => { try { return SETUP_PATH.test(new URL(url).pathname.toLowerCase()); } catch (_) { return false; } };

// A human is needed (log in, or confirm the password again): show the tab, badge, wait.
async function waitForHuman(tabId, badge, done, kind, message) {
  look.human = String(badge || "YOU");
  await paint();
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab && tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    const t0 = Date.now();
    try {
      // 4 minutes: the helper gives a run 6 (seconds: 360), so the human-facing reason arrives before its own timeout
      let last = null;
      while (Date.now() - t0 < 4 * 60 * 1000) {
        await sleep(1500);
        checkStop();
        const t = await chrome.tabs.get(tabId);
        last = t.url;
        if (t.status === "complete" && await done()) return;
      }
      throw new RunError(kind, typeof message === "function" ? await message(last) : message);
    } finally {
      traceAdd(traceAt(tabId), "humanMs", Date.now() - t0);
    }
  } finally {
    look.human = null;
    paint();
  }
}
// While it waits, a provider popup the person's own press opens from the run's tab (Chrome lets a real press open
// it) is adopted, once per popup, and the sign-in routine runs in it under the job's policy (docs/agent-sign-in.md
// "Popup sign-in"). No policy, or sign_in and sign_up both off: nothing is adopted, the person finishes.
const waitForHumanLogin = (tabId, recipe, policy = null, log = null) => {
  const tried = new Set();
  const pol = signInPolicy(policy);
  let resumed = false;
  return waitForHuman(tabId, "LOGIN", async () => {
    if (!(await isLoginPage(tabId, recipe))) return true;
    if (!log || !(pol.sign_in || pol.sign_up) || !pol.sso_providers.length) return false;
    // This run's own provider press, judged to have done nothing, did navigate after all, only later than the routine
    // looked (Segmind, extension run 2026-12-21: stopped sso-no-effect, then the run's tab sat on Google's account
    // chooser for 4 minutes with nothing pressed; the Playwright runner went on to the chooser). The provider pages it
    // reached are the routine's, as if the navigation had been quick: once, in the run's own tab, under the same rules
    // (only the chooser row that is exactly the profile's account, basic-identity consent; a passkey stops).
    if (!resumed) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      const lastStop = [...log].reverse().find((e) => e && e.event === "signin" && e.outcome === "stopped");
      if (t && lastStop && lastStop.reason === "sso-no-effect" && signInWhere(t.url, recipeDomains(recipe)) === "provider"
        && signInProvider(t.url) && pol.sso_providers.includes(signInProvider(t.url))) {
        resumed = true;
        if (await trySignIn(tabId, recipe, policy, log)) return true;
        return !(await isLoginPage(tabId, recipe).catch(() => true));
      }
    }
    const open = await providerPopupOf(tabId, recipeDomains(recipe), tried);
    if (!open) return false;
    tried.add(open.id);
    if (await trySignIn(tabId, recipe, policy, log, "popup")) return true;
    return !(await isLoginPage(tabId, recipe).catch(() => true));
  }, "needs-login", async (url) => {
    // A site's own welcome / onboarding questions after a sign-up (Cohere's /welcome/about-you) are the human's to answer.
    let path = "";
    try { path = new URL(url).pathname; } catch (_) { /* no URL */ }
    const lastStop = [...(log || [])].reverse().find((e) => e && e.event === "signin" && e.outcome === "stopped");
    if (lastStop && lastStop.reason === "captcha") return `${recipe.site} showed a CAPTCHA in the open Chrome tab (Keystand never solves one): solve it and finish signing in there, then run the same command again`;
    // a page with no sign-in controls at all (no password, email or provider button) is asking something else: a new
    // account's question (Anthropic's /create "How will you use the Claude API? Individual / Organization", which the
    // recipe's loginPatterns list), not a sign-in
    // (never on a provider's page: Google's "Sign in to <site>" confirm has no email box either; Cartesia, 2026-12-15)
    if (urlKind(url, recipe) === "provider") return `${recipe.site}'s sign-in stopped on the provider's page (Google, GitHub or Microsoft) in the open Chrome tab: finish it there, then run the same command again`;
    const noSignIn = (await inPage(tabId, signInSignals).catch(() => true)) === false;
    if (ONBOARDING.some((p) => path.startsWith(p)) || setupPage(url) || noSignIn) return `${recipe.site} is asking sign-up questions in the open Chrome tab: answer them, then run the same command again`;
    return `waited 4 minutes for a sign-in to ${recipe.site} in the open Chrome tab: sign in there, then run the same command again`;
  });
};

// ---------- agent sign-in (docs/agent-sign-in.md; extension/signin.js) ----------
// In the ISOLATED world: the page's own scripts can't patch the DOM methods signInPage calls.
async function inSignIn(tabId, arg, func = signInPage) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func, args: [arg ?? null] });
  if (res && res.error) throw new Error("page-error");
  return res && res.result;
}

// Gmail is read only in the slot of the profile's own account (security review 2026-12-21 M7, as tools/pw_gmail.ts
// findAccount): the slot's account button names an address, and it must be the Chrome profile's. /u/0 in a Chrome
// signed in to several Google accounts may be someone else's mailbox. Moves the tab to the search of the slot that is
// the profile's and returns that slot, else null (nothing is searched: no profile address, a signed-out slot, no match).
async function gmailOwnSlot(tabId, searchFor) {
  const want = String((await profileEmail()) || "").trim().toLowerCase();
  if (!want) return null;
  for (let u = 0; u < 4; u++) {
    if (u) await chrome.tabs.update(tabId, { url: `https://mail.google.com/mail/u/${u}/#inbox` }).catch(() => {});
    let seen = null;
    for (let i = 0; i < 10 && !seen; i++) {
      await sleep(700);
      seen = await inGmail(tabId, KR6.gmailAccount).catch(() => null);
    }
    if (seen === want) {
      await chrome.tabs.update(tabId, { url: searchFor(u) }).catch(() => {});
      return u;
    }
    if (!seen) return null;
  }
  return null;
}
// a Gmail tab opened on the profile's own slot's inbox first (nothing searched before the slot is known), then its search
async function gmailOwnTab(searchFor) {
  const tab = await chrome.tabs.create({ url: "https://mail.google.com/mail/u/0/#inbox", active: false });
  const u = await gmailOwnSlot(tab.id, searchFor).catch(() => null);
  return { tab, u };
}

// The opened newest message of a magic-link read, judged as tools/pw_gmail.ts magicLinkReader's judge: its sender read
// and the recipe's (an unread sender fails CLOSED), on the recipe's own domains, its own date not older than the request,
// then exactly one https link on the recipe's domains. A link only an opaque click-tracker carries is never followed.
function magicLinkJudge(msg, from, domains, floor) {
  if (!msg) return { reason: "no-link" };
  const who = typeof msg.who === "string" ? msg.who : "";
  if (!who || !codeFitsRecipe(who, domains) || !KR6.senderMatches(who, from)) return { reason: "wrong-sender" };
  if (typeof msg.at !== "number" || !Number.isFinite(msg.at) || msg.at < floor) return { reason: "message-stale" };
  if (!Array.isArray(msg.links) || !msg.links.length) return { reason: "no-link" };
  const pick = signInMagicPick(msg.links, domains);
  if (pick && pick.url && pick.tracked) return { reason: "link-off-domain" };
  if (!pick || !pick.url) return { reason: String((pick && pick.reason) || "no-link") };
  try {
    const u = new URL(pick.url);
    if (u.protocol !== "https:" || u.username || u.password || u.port || !onDomain(u.href, domains)) return { reason: "link-off-domain" };
  } catch (_) {
    return { reason: "link-off-domain" };
  }
  return { url: pick.url };
}

// Magic links (policy magic_links): the newest message from the recipe's sender in the profile's own Gmail, read as
// strictly as an emailed code (security review 2026-12-21 H4; the same KR6.pickGmailRow as gmailFetch and the Playwright
// runner): only dated rows, none older than the request (`after`, epoch ms), every participant the recipe's sender on
// its own domains; then the one conversation opened and its newest message judged (magicLinkJudge). The person's
// magic_links setting and the consent decide first (H3): without both, Gmail is not opened. Nothing in Gmail is clicked
// but that one row. Returns {url} or {reason} (fixed words); the link and the message are never logged or stored.
async function signInMagicLinkFetch(emailCode, domains, o = {}) {
  if (!(await consented())) return { reason: "policy" }; // no Gmail before the person agreed to automation
  if (!(o.policy && o.policy.magic_links === true)) return { reason: "policy" }; // the person's own switch (magic_links)
  const after = Number(o.after);
  if (!Number.isFinite(after) || after <= 0) return { reason: "no-start" };
  const from = String((emailCode && emailCode.from) || "").trim().toLowerCase();
  if (!from) return { reason: "no-sender" };
  const since = Math.min(60, Math.max(1, Number(emailCode.since) || 10));
  const floor = Math.floor(after / 60000) * 60000; // Gmail's dates are whole minutes
  const searchFor = (u) => KR6.gmailSearchUrl({ from, sinceMinutes: since, u });
  const { tab, u } = await gmailOwnTab(searchFor);
  try {
    if (u == null) return { reason: "wrong-account" };
    // Still on Gmail? A tab that hasn't committed its first URL yet (empty, about:blank) counts as yes for now.
    const onGmail = async () => {
      const t = await chrome.tabs.get(tab.id).catch(() => null);
      return !!(t && (!t.url || t.url === "about:blank" || /^https:\/\/mail\.google\.com\//.test(t.url)));
    };
    let last = "no-email";
    const looked = new Set();
    for (const deadline = Date.now() + 25000; Date.now() < deadline;) {
      await sleep(1200);
      if (!(await onGmail())) return { reason: "gmail-signed-out" };
      const res = await inGmail(tab.id, KR6.gmailSearchRows).catch(() => null);
      if (res && res.signedIn === false && !(res.rows || []).length) {
        // Gmail signed out: put the sign-in page in front of the human instead of failing silently.
        try {
          await chrome.windows.update(tab.windowId, { focused: true, state: "normal" });
          await chrome.tabs.update(tab.id, { active: true });
        } catch (_) {}
        return { reason: "gmail-signed-out" };
      }
      const rows = (res && res.rows) || [];
      const pick = KR6.pickGmailRow(rows, { from, sinceMinutes: since, after });
      if (pick < 0) continue;
      const row = rows[pick];
      const people = Array.isArray(row.emails) && row.emails.length ? row.emails : [row.email];
      if (!people.every((e) => codeFitsRecipe(e, domains))) return { reason: "wrong-sender" }; // a sign-in link only from the site itself
      const key = `${row.thread}|${row.at}`;
      if (looked.has(key)) continue;
      // the row that passed, by its thread id (or that sender's row), never "the first row"
      if (!(await inGmail(tab.id, KR6.gmailOpenRow, { thread: row.thread || "", email: row.email }).catch(() => false))) continue;
      let msg = null;
      for (let i = 0; i < 6 && !(msg && Array.isArray(msg.links) && msg.links.length); i++) {
        await sleep(900);
        if (!(await onGmail())) return { reason: "gmail-signed-out" };
        msg = await inGmail(tab.id, KR6.gmailOpenedMessage).catch(() => null);
      }
      const got = magicLinkJudge(msg, from, domains, floor);
      if (got.url) return got;
      if (got.reason !== "no-link") return got;
      looked.add(key);
      last = "no-link";
      await chrome.tabs.update(tab.id, { url: searchFor(u) }).catch(() => {});
    }
    return { reason: last };
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

// The emailed code when no sender is named (docs/agent-sign-in.md "Finding the code's sender"): the profile's own
// Gmail search page in a background tab (in:inbox, never Spam or Trash; after: the send-code press), its result rows
// read again until a message that names the site arrives (about a minute, the search reloaded now and then), then
// signInCodeSender decides: {code, sender (a domain)} or {reason}. No message is opened and nothing in Gmail is
// clicked; the rows never leave this function (never logged, posted or returned), only the code and the domain.
async function signInCodeDiscover(site, domains, sentAt, runTab) {
  if (!(await consented())) return { reason: "policy" }; // no Gmail before the person agreed to automation
  const after = Math.floor(sentAt / 1000) - 5; // a few seconds of clock skew; the row dates are checked again
  const q = encodeURIComponent(`in:inbox -in:spam -in:trash after:${after}`).replace(/%20/g, "+").replace(/%3A/gi, ":");
  const tab = await chrome.tabs.create({ url: `https://mail.google.com/mail/u/0/#search/${q}`, active: false });
  try {
    let last = { reason: "no-code" };
    for (let i = 0; i < 40; i++) {
      await sleep(1500);
      const t = await chrome.tabs.get(tab.id).catch(() => null);
      if (!t) return { reason: "no-code" };
      if (t.url && t.url !== "about:blank" && !/^https:\/\/mail\.google\.com\//.test(t.url)) return { reason: "gmail-signed-out" };
      const res = await inSignIn(tab.id, null, signInGmailRows).catch(() => null);
      if (res && res.signedIn === false && !(res.rows || []).length) return { reason: "gmail-signed-out" };
      last = signInCodeSender((res && res.rows) || [], { site, domains, sentAt, now: Date.now() });
      if (last.code || last.reason !== "no-code" || last.final) return last;
      if (i % 8 === 7) await chrome.tabs.reload(tab.id).catch(() => {}); // Gmail's search list doesn't always refresh itself
    }
    return last;
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
    if (runTab != null) chrome.tabs.update(runTab, { active: true }).catch(() => {});
  }
}

// ---- SSO in a popup window (Jina, 2026-12-08; docs/agent-sign-in.md "Popup sign-in", docs/tabs.md) ----
// The site's provider button calls window.open: the provider's chooser comes up in a popup window, the site's tab
// stays where it is (often a login modal over an app page) and picks up the sign-in when the popup closes. While a
// sign-in click is watched, a tab the run's tab opens (chrome.tabs.onCreated, openerTabId) is noted here: the run's
// tab id -> [{id, windowId}]. Only trySignIn acts in such a popup, with the provider routine; drive commands never
// reach it (they resolve their tab by session id, and a provider page gets no raw drive action anyway).
const popupWatch = new Map();
// An OAuth callback page in a popup: the site closes it itself once it has the sign-in (never driven).
const popupCallback = (u) => { try { return /(^|\/)(sso-callback|callback|oauth2?\/callback|__\/auth\/handler)(\/|$)/i.test(new URL(u).pathname); } catch (_) { return false; } };
const blankUrl = (u) => !u || u === "about:blank";
// After a provider press on the site's page: a popup ({popup}), a navigation of the tab itself ({nav}), Chrome's popup
// blocker answering window.open with null and no fallback navigation ({blocked}), or nothing within 5 s ({none}).
async function ssoAfterClick(tabId, url) {
  let blockedAt = 0;
  for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
    const list = popupWatch.get(tabId) || [];
    if (list.length) return { popup: list[0] };
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return { gone: true };
    // a single-page app may also push a new URL as it opens the popup: a popup within 1.5 s more still counts
    if ((t.pendingUrl && t.pendingUrl !== url) || t.url !== url) {
      for (const until = Date.now() + 1500; Date.now() < until;) {
        await sleep(250);
        const l = popupWatch.get(tabId) || [];
        if (l.length) return { popup: l[0] };
      }
      return { nav: true };
    }
    if (!blockedAt) {
      const w = await inPage(tabId, signInPopupWatch, "peek").catch(() => null);
      if (w && w.blocked > 0) blockedAt = Date.now();
    } else if (Date.now() - blockedAt > 1500) return { blocked: true };
    await sleep(250);
  }
  return blockedAt ? { blocked: true } : { none: true };
}
// The popup's first page may be about:blank (the site sets its location after window.open): wait for a real URL.
async function popupSettled(id, timeout = 8000) {
  let t = null;
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    t = await chrome.tabs.get(id).catch(() => null);
    if (!t || !blankUrl(t.url) || (t.pendingUrl && !blankUrl(t.pendingUrl))) break;
    await sleep(250);
  }
  if (t && blankUrl(t.url)) await waitUrlChange(id, t.url, 4000);
  return chrome.tabs.get(id).catch(() => null);
}

// ---- A CAPTCHA after a send / submit press (Kimi, 2026-12-08; docs/agent-sign-in.md "A CAPTCHA after a press") ----
// A site may draw its CAPTCHA (often a slider in a modal appended to the page) only once the send-code button is
// pressed. The page is scanned again for a few seconds after every such press and once more before any wait for
// mail; a CAPTCHA shown stops the run (captcha, the human's). The site is then held for CAPTCHA_HOLD_MS: the next
// sign-in on it never presses send again. Still shown: captcha again. Gone (the human solved it): the routine goes on
// from that press (its code is the one to wait for). A successful sign-in or the hold's expiry ends it.
const CAPTCHA_HOLD_MS = 15 * 60 * 1000;
const captchaHolds = new Map(); // site -> {sentAt, at}: memory, mirrored to chrome.storage.session (a worker restart)
async function captchaHoldGet(site) {
  if (!site) return null;
  let h = captchaHolds.get(site) || null;
  if (!h) {
    try { const st = await chrome.storage.session.get("signinCaptchaHold"); h = (st && st.signinCaptchaHold && st.signinCaptchaHold[site]) || null; } catch (_) { h = null; }
  }
  if (!h || !Number.isFinite(h.at) || !(Date.now() - h.at < CAPTCHA_HOLD_MS)) return null;
  return h;
}
async function captchaHoldPut(site, h) {
  if (!site) return;
  if (h) captchaHolds.set(site, h); else captchaHolds.delete(site);
  try {
    const st = await chrome.storage.session.get("signinCaptchaHold");
    const all = { ...((st && st.signinCaptchaHold) || {}) };
    if (h) all[site] = h; else delete all[site];
    await chrome.storage.session.set({ signinCaptchaHold: all });
  } catch (_) { /* older Chrome: memory only */ }
}
// Is a CAPTCHA shown in the tab? Looks `polls` more times, 500 ms apart, for one that is still being drawn. Fixed answer
// only (signInPage's probe: its stop line); a page that can't be read (mid-navigation) is looked at again.
async function captchaAfterPress(tabId, where, polls) {
  for (let i = 0; ; i++) {
    const p = await inSignIn(tabId, { probe: true, where }).catch(() => null);
    if (p && p.stop === "captcha") return true;
    if (i >= polls) return false;
    await sleep(500);
  }
}

// A provider popup that is already open from the run's tab: the person pressed the site's provider button themselves
// (Chrome lets their press open it), or it came up before the routine looked. Only a tab whose openerTabId is the
// run's tab and whose URL is a provider's own sign-in page (signInProvider); never a tab another tab opened, never a
// non-provider host. `skip`: popups already tried (a stop inside one leaves it to the person).
async function providerPopupOf(tabId, domains, skip = null) {
  const all = await chrome.tabs.query({}).catch(() => []);
  for (const t of all || []) {
    if (!t || t.id === tabId || t.openerTabId !== tabId || (skip && skip.has(t.id))) continue;
    const u = !blankUrl(t.url) ? t.url : t.pendingUrl;
    if (u && signInWhere(u, domains) === "provider" && signInProvider(u)) return t;
    // the site's OWN sign-in window (its auth host or login path, on the recipe's domains), not an OAuth callback
    if (u && signInWhere(u, domains) === "site" && urlKind(u) === "login" && !popupCallback(u)) return t;
  }
  return null;
}

// ---- the site's pop-ups, allowed for one provider press (policy sso_popups; docs/agent-sign-in.md) ----
// Keystand's press is a scripted click without a user gesture, so Chrome's popup blocker stops the provider window a
// site opens with window.open. With sso_popups = on (a human at a terminal), the routine allows pop-ups for the
// site's exact https origin (chrome.contentSettings.popups, regular profile) only for the step in which it may press
// a provider button, and takes the rule away again as soon as that press has opened its popup, been blocked or done
// nothing (and in trySignIn's finally). Only ever one rule at a time: restoring is chrome.contentSettings.popups.clear,
// which removes every pop-up rule this extension set (exactly that one), so the person's own setting and Chrome's
// default come back unchanged. When the origin already allowed pop-ups nothing is set or cleared. A rule left by a
// worker that stopped mid-press (crash, update, browser closed) is recorded first in storage and cleared when the
// worker starts again. Never a provider's host (Google, GitHub, Microsoft), a mail/calendar/bank host, a host off the
// recipe's domains, http, a port or credentials in the URL.
const POPUP_RULE_KEY = "popupRule";
const POPUP_RULE_MAX_MS = 20000; // a rule never outlives this, whatever the routine is doing
const PROVIDER_HOST = /(^|\.)(google\.com|github\.com|microsoftonline\.com|live\.com|microsoft\.com)$/i;
let popupRule = null; // {pattern, host, at} while our rule is set
let popupRuleTimer = null;
function popupHost(url, domains) {
  let u;
  try { u = new URL(url); } catch (_) { return null; }
  const h = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.port || u.username || u.password || !/^[a-z0-9.-]{1,253}$/.test(h)) return null;
  if (signInWhere(url, domains) !== "site" || signInProvider(url) || PROVIDER_HOST.test(h) || sensitiveHost(url)) return null;
  return h;
}
const popupRulesApi = () => (chrome.contentSettings && chrome.contentSettings.popups) || null;
// Set our rule for this page's origin, if the policy and the URL allow it. Returns {host, rule} when a rule was
// set (restoreSitePopups(rule) takes it away), {host, rule: null} when the origin already allowed pop-ups, else null.
async function allowSitePopups(url, domains, pol) {
  if (!pol || pol.sso_popups !== "on") return null;
  const cs = popupRulesApi();
  if (!cs) return null;
  await popupRuleBoot;
  if (popupRule) return null; // another run's press holds the one rule: this press goes without
  const host = popupHost(url, domains);
  if (!host) return null;
  const prev = await cs.get({ primaryUrl: `https://${host}/`, incognito: false }).catch(() => null);
  if (!prev) return null;
  if (prev.setting === "allow") return { host, rule: null };
  const rule = { pattern: `https://${host}/*`, host, at: Date.now() };
  popupRule = rule;
  try {
    await chrome.storage.local.set({ [POPUP_RULE_KEY]: rule }); // recorded before it exists: a crash after set() is undone
    await cs.set({ primaryPattern: rule.pattern, setting: "allow", scope: "regular" });
  } catch (_) {
    await restoreSitePopups(rule);
    return null;
  }
  popupRuleTimer = setTimeout(() => { restoreSitePopups(rule).catch(() => {}); }, POPUP_RULE_MAX_MS);
  return { host, rule };
}
// rule: the one this caller set (nothing to do once it is gone); none: whatever is recorded (the worker's start).
async function restoreSitePopups(rule = null) {
  if (rule && popupRule !== rule) return;
  if (popupRuleTimer) { clearTimeout(popupRuleTimer); popupRuleTimer = null; }
  popupRule = null;
  const cs = popupRulesApi();
  if (cs) await cs.clear({ scope: "regular" }).catch(() => {});
  await chrome.storage.local.remove(POPUP_RULE_KEY).catch(() => {});
}
// A worker (re)start: a rule a stopped worker left behind is taken away before any new press may set one.
const popupRuleBoot = (async () => {
  try {
    const got = await chrome.storage.local.get(POPUP_RULE_KEY);
    if (got && got[POPUP_RULE_KEY]) await restoreSitePopups();
  } catch (_) { /* no storage here */ }
})();

// A run landed on a login page: try the routes the job's policy allows, one page at a time, until the tab is on
// the recipe's domains and no longer a login page (true) or something is the human's (false, after logging why).
// `log` collects run events (fixed kinds only: signInEvent). Never clicks off the recipe's domains except the
// provider's chooser and basic-identity consent (signInPage), never types a password, never retries a stop.
async function trySignIn(tabId, recipe, policy, log, only = null) {
  const pol = { ...signInPolicy(policy) };
  if (!(await consented())) { pol.email_codes = false; pol.magic_links = false; } // no Gmail before the consent
  const domains = recipeDomains(recipe);
  const cfg = (recipe && recipe.signIn) || {};
  const providers = signInProviders(recipe, pol);
  const profile = await profileEmail();
  let accountName = runAccountName.get(tabId) || null;
  const tried = { sso: false, newAccount: 0, signupLink: false, settle: 0, onboard: 0, autofill: false, email: false, code: false, link: false, terms: 0, provUrl: null, provSame: 0 };
  let code = null, signup = signupThisRun(tabId), route = null, sentAt = 0; // sentAt: when this run pressed the site's send-code button
  let lastRoute = null; // the route of the last step that acted (an onboarding press keeps the routine on the same address)
  // the run's trace (traced jobs only: extension/trace.js): route, stop reason, page kinds, mail time
  const tr = traceAt(tabId);
  traceLogin(tr);
  let prov = null; // the provider this run signed in with, for the trace's route word
  const say = (r, outcome, reason, signal, wait) => {
    if (tr) {
      const rt = traceRouteOf(r, prov);
      if (rt && (outcome === "ok" || !tr.route || tr.route === "none")) tr.route = rt;
      if (outcome === "stopped" && reason) tr.stop = reason;
    }
    log.push(signInEvent("signin", { route: r, outcome, reason, signal, wait }));
  };
  if (!pol.sign_in && !pol.sign_up) { say("none", "stopped", "policy"); return false; }
  // This run already reached a passkey / Touch ID page: the human finishes it. Never press the chooser (or anything
  // else) again in this run, also not in a provider popup adopted while the human signs in.
  if (log.some((e) => e && e.event === "signin" && e.reason === "passkey")) return false;
  const site = recipe && recipe.site;
  // A CAPTCHA came up after this site's last send press: never press send again (see captchaAfterPress).
  const hold = await captchaHoldGet(site);
  // only = "popup": nothing is pressed on the site's page, so the hold has nothing to stop (it still ends on success)
  if (hold && only !== "popup") {
    await waitLoaded(tabId).catch(() => null);
    const t0 = await chrome.tabs.get(tabId).catch(() => null);
    const w0 = t0 ? signInWhere(t0.url, domains) : null;
    log.push({ event: "send-held", at: new Date().toISOString(), line: "signin: send not pressed again (a CAPTCHA followed the last press)" });
    if (w0 && await captchaAfterPress(tabId, w0, 0)) { say("email-code", "stopped", "captcha"); return false; }
    tried.email = true; signup = true; sentAt = hold.sentAt;
  }
  const signedIn = () => { traceSignedIn(tr); if (hold) captchaHoldPut(site, null); };
  // a CAPTCHA after a press: stop; after a send press (an emailed code or link) the site is held too
  const captchaStop = async (r) => {
    tracePage(tr, "captcha");
    if (r !== "sso" && sentAt) await captchaHoldPut(site, { sentAt, at: Date.now() });
    say(r, "stopped", "captcha");
    return false;
  };
  // cur: the tab the routine works in: the run's own tab, or the provider's popup window while one is open
  let cur = tabId, popup = null;
  const ssoOk = only !== "email" && only !== "autofill";
  let ownRule = null; // the pop-up rule this run set (sso_popups), taken away at the latest in the finally
  try {
  for (let n = 0; n < 12; n++) {
    // A provider popup the run's tab already has open (the person's own press on the provider button): adopted and
    // driven like one our press opened (same provider routine, same policy and stop lines).
    if (!popup && ssoOk) {
      const open = await providerPopupOf(tabId, domains);
      if (open) {
        noteTab(tabId, "popup-adopted");
        popup = { id: open.id };
        cur = open.id;
        tried.sso = true;
        signup = true;
        route = route || "sso";
      }
    }
    if (popup) {
      let pt = await popupSettled(popup.id);
      // Back on the site in the popup (its OAuth callback): the site closes it once it has the sign-in. Wait for that,
      // or for a further hop to the provider.
      // (the site's own sign-in page in the popup, not its callback, is driven like the run's tab, below)
      if (pt && signInWhere(pt.url, domains) === "site" && !(urlKind(pt.url, recipe) === "login" && !popupCallback(pt.url))) {
        for (const deadline = Date.now() + 10000; pt && Date.now() < deadline && signInWhere(pt.url, domains) === "site";) {
          await sleep(400);
          pt = await chrome.tabs.get(popup.id).catch(() => null);
        }
        if (pt && signInWhere(pt.url, domains) === "site") { cur = tabId; popup = null; continue; } // left open: the run's tab decides
      }
      if (!pt) {
        // Closed: by the site once it had the sign-in, or by the person. The run's tab tells which.
        noteTab(tabId, "popup-closed");
        cur = tabId;
        popup = null;
        for (const deadline = Date.now() + 10000; Date.now() < deadline;) {
          await sleep(700);
          const st = await chrome.tabs.get(tabId).catch(() => null);
          if (!st) { say(route || "sso", "stopped", "page-error"); return false; }
          if (st.status === "complete" && signInWhere(st.url, domains) === "site" && !(await isLoginPage(tabId, recipe, false).catch(() => true))) { signedIn(); say(route || "sso", "ok"); return true; }
        }
        say("sso", "stopped", "popup-closed");
        return false;
      }
    }
    await waitLoaded(cur).catch(() => null);
    await sleep(n ? 1500 : 300);
    const t = await chrome.tabs.get(cur).catch(() => null);
    if (!t && popup) continue; // the popup closed meanwhile: handled at the top
    if (!t) { say(route || "none", "stopped", "page-error"); return false; }
    // A provider's passkey / WebAuthn / Touch ID page (Google's /v3/signin/challenge/pk, GitHub's
    // /sessions/two-factor/webauthn, Microsoft FIDO): stop now, before anything is looked at or pressed.
    if (signInPasskeyPage(t.url)) { say("none", "stopped", "passkey"); return false; }
    const where = signInWhere(t.url, domains);
    // After the profile's email went in, the next page asks for a code or says a link was sent, whatever its URL.
    const awaitingEmail = tried.email && !tried.code && !tried.link;
    // A site's first-time questions can be several screens on ONE address (Cohere's /welcome/about-you: the names, a
    // role, then Skip; Muse recording 2026-12-16). After this routine answered one, the same address is not "signed in"
    // yet: look again (at most the onboarding cap); a look that finds nothing to do there ends as before.
    tried.onboardMore = !popup && where === "site" && lastRoute === "onboarding" && (tried.onboard || 0) < 4 && onboardingAddress(t.url);
    if (!popup && where === "site" && route && !awaitingEmail && !tried.onboardMore && !(await isLoginPage(tabId, recipe, false))) {
      // Not yet: a site's OAuth callback may show the app for a moment and then go back to its sign-in page (Clerk's
      // /sso-callback with "The External Account was not found": Cartesia, Braintrust, 2026-12-15). Signed in only
      // when the address has settled and it still isn't a sign-in page; else look again.
      await settleUrl(tabId, 8000);
      if (!(await isLoginPage(tabId, recipe, false).catch(() => true))) { signedIn(); say(route, "ok"); return true; }
      continue;
    }
    // only = "popup" (an open popup adopted while the person signs in): nothing is pressed on the site's own page
    if (only === "popup" && !popup) { if (route) say("sso", "stopped", "popup-closed"); return false; }
    if (!where) { tracePage(tr, "off-domain"); say(route || "none", "stopped", "off-domain"); return false; }
    const provider = where === "provider" ? signInProvider(t.url) : null;
    if (provider) prov = provider;
    const listed = Array.isArray(cfg.sso) ? cfg.sso.filter((x) => SIGNIN_PROVIDERS.includes(x)) : [];
    // The account chooser ignored a page press (Google acts only on real input): with trusted_clicks = chooser, one
    // real click on the same verified row; without it, or if that did nothing either, stop instead of looping.
    // A provider page still there after our click (same URL): one real click with trusted_clicks = chooser, then stop.
    const onChooser = where === "provider" && tried.provSame > 0 && t.url === tried.provUrl;
    if (onChooser && (tried.provSame >= 2 || pol.trusted_clicks !== "chooser")) { say("chooser", "stopped", "chooser-no-effect"); return false; }
    // A cookie/consent banner over the site's sign-in or sign-up page (Novita's covered the terms step): declined or
    // closed, never accepted; one that ignores its own buttons is hidden from view.
    if (where === "site") {
      const ban = await declineBanners(cur);
      if (ban && ban.found) tracePage(tr, "cookie-banner");
    }
    // two booleans about the page (sign-up? code boxes?) for the trace's page kind; traced runs only
    const hint = tr && where === "site" ? await inSignIn(cur, null, signInPageHints).catch(() => null) : null;
    // On the site's page, a provider press may open the provider in a popup: watch for one (and for Chrome blocking it).
    const watching = !popup && where === "site";
    if (watching) {
      popupWatch.set(tabId, []);
      await inPage(tabId, signInPopupWatch, "on").catch(() => null);
    }
    // The site's pop-ups, for this one step (policy sso_popups): a provider press may open its window.
    const allowed = watching && ssoOk && !tried.sso && providers.length ? await allowSitePopups(t.url, domains, pol).catch(() => null) : null;
    if (allowed && allowed.rule) ownRule = allowed.rule;
    const r = await inSignIn(cur, { where, provider, profile, providers, listed, domains, signup, code, name: accountName, tried: { ...tried, codeMs: tried.codeAt ? Date.now() - tried.codeAt : null }, only: only === "popup" ? "sso" : only,
      emailCode: !!(cfg.emailCode && cfg.emailCode.from), discover: pol.email_codes === true, trustedAt: onChooser,
      policy: { sign_in: pol.sign_in, sign_up: pol.sign_up, accept_terms: pol.accept_terms, email_codes: pol.email_codes,
        magic_links: pol.magic_links, consent: pol.consent } }).catch(() => null);
    if (tr) { tr.steps++; tracePage(tr, tracePageOf(where, r, hint || {})); }
    if (!r) { say(route || "none", "stopped", "page-error"); return false; }
    if (r.provider) prov = r.provider;
    if (watching && r.route === "sso" && r.outcome === "clicked") {
      const after = await ssoAfterClick(tabId, t.url);
      if (ownRule) await restoreSitePopups(ownRule); // the popup is open (or blocked, or never came): rule gone
      if (after.popup) {
        noteTab(tabId, "popup-opened");
        popup = { id: after.popup.id };
        cur = popup.id;
      } else if (after.blocked) {
        noteTab(tabId, "popup-blocked");
        log.push({ event: "signin-step", step: n + 1, where, route: "sso", outcome: "clicked", at: new Date().toISOString() });
        say("sso", "stopped", "popup-blocked");
        return false;
      } else if (!after.nav && !after.gone && await captchaAfterPress(tabId, where, 10)) { // ~5 s: DeepSeek's hCaptcha took ~3 s
        return captchaStop("sso"); // the provider press brought up a CAPTCHA on the site's page instead
      }
    }
    if (ownRule) await restoreSitePopups(ownRule); // no provider press this step
    if (watching) {
      popupWatch.delete(tabId);
      await inPage(tabId, signInPopupWatch, "off").catch(() => null);
    }
    // the look again on a first-time address found nothing more to do there: signed in, as before that look (nothing
    // else is tried on it: no sign-up link, no waiting for controls). A real reason (a CAPTCHA, a plan, a phone, a
    // question that is the human's) stops as any stop does.
    if (r.outcome === "stopped" && tried.onboardMore && /^(no-route|no-submit)$/.test(r.reason || "") && !(await isLoginPage(tabId, recipe, false).catch(() => true))) { signedIn(); say(route || "onboarding", "ok"); return true; }
    // Back from the provider, the site may still be on its callback page and move on by itself (OpenRouter / Clerk's
    // /sso-callback goes to the sign-in page with "The External Account was not found." a moment later): if the page
    // moves within a few seconds, look again (at most twice) instead of stopping.
    if (r.outcome === "stopped" && r.reason === "sso-no-effect" && (tried.settle || 0) < 2 && await waitUrlChange(cur, t.url, 8000)) {
      tried.settle = (tried.settle || 0) + 1;
      continue;
    }
    // A login page that has not drawn yet has nothing to press (supermemory's button comes ~2 s after the first look):
    // while the page shows no control at all, look again for up to 8 s. After that, or with any control up, no-route.
    if (r.outcome === "stopped" && r.reason === "no-route" && where === "site" && !route
      && (tried.blankAt == null || Date.now() - tried.blankAt < 8000)
      && (await inSignIn(cur, null, signInNoControls).catch(() => null)) === true) {
      if (tried.blankAt == null) tried.blankAt = Date.now();
      n--;
      await sleep(500);
      continue;
    }
    // A login form whose provider buttons come a moment after it (Auth0 Lock on Zilliz, ~2 s) reads as a password form
    // with nothing filled in: look again for up to 8 s before calling it that. Nothing is pressed.
    if (r.outcome === "stopped" && /^password-(empty|signup)$/.test(r.reason || "") && where === "site" && !route && ssoOk && !tried.sso
      && (tried.formAt == null || Date.now() - tried.formAt < 8000)) {
      if (tried.formAt == null) tried.formAt = Date.now();
      n--;
      await sleep(500);
      continue;
    }
    // Any stop on the site's page: a CAPTCHA that came up meanwhile is the real reason (DeepSeek's Google press brought
    // up an hCaptcha; the routine then fell to the password form and said "password-empty", 2026-12-15).
    if (r.outcome === "stopped" && where === "site" && r.reason !== "captcha" && await captchaAfterPress(cur, where, 0)) return captchaStop(r.route);
    // Signing in did not get us in: with sign_up, the site's own sign-up page gets one try (signInPage decides where).
    if (r.outcome === "stopped" && where === "site" && !popup && ssoOk && only !== "popup" && !tried.signupLink && pol.sign_in && pol.sign_up
      && /^(password-empty|password-signup|sso-no-effect|no-route|no-link)$/.test(r.reason || "")) {
      const f = await inSignIn(cur, { where, provider, profile, providers, listed, domains, signup, tried: { ...tried }, only, signupFallback: true,
        policy: { sign_in: pol.sign_in, sign_up: pol.sign_up, accept_terms: pol.accept_terms, consent: pol.consent } }).catch(() => null);
      if (f && f.route === "signup-link" && f.outcome === "clicked") {
        tried.signupLink = true; tried.sso = false; signup = true;
        await waitUrlChange(cur, t.url, 4000);
        continue;
      }
    }
    if (r.outcome === "stopped") { say(r.route, "stopped", r.reason, r.signal); return false; }
    lastRoute = r.route;
    // One trace line per step (fixed codes only), so a run that loops shows what it did on each page.
    { const rt = SIGNIN_ROUTES.includes(r.route) ? r.route : "none", oc = /^(clicked|filled|need-code|need-link|trusted)$/.test(r.outcome) ? r.outcome : "other";
      // On a provider's page, its path too (e.g. /v3/signin/accountchooser): no query, no page text.
      const pg = (() => { try { const u = new URL(t.url); return where === "provider" && /^\/[a-z0-9/_-]{0,80}$/i.test(u.pathname) ? u.pathname : null; } catch (_) { return null; } })();
      log.push({ event: "signin-step", step: n + 1, where, route: rt, outcome: oc, ...(pg ? { page: pg } : {}), at: new Date().toISOString() }); }
    // a terms tick on a combined log-in / sign-up page comes before the provider button: the run's route is the next
    route = route || (r.route === "terms" && r.combined ? null : r.route);
    if (where === "provider" && (r.route === "chooser" || r.route === "consent")) {
      if (t.url === tried.provUrl) { tried.provSame++; if (tr) tr.retries++; } else { tried.provUrl = t.url; tried.provSame = 1; }
    }
    if ((r.route === "chooser" || r.route === "consent") && r.outcome === "trusted" && r.needTrusted) {
      // the one real click lands only on the provider page that was just checked (same tab, same URL): never on a
      // page the tab moved to in between, and never on the site's own pages (CLAUDE.md: trusted input)
      const now = await chrome.tabs.get(cur).catch(() => null);
      if (!now || now.url !== t.url || where !== "provider" || !signInProvider(now.url)) { say(r.route, "stopped", "chooser-no-effect"); return false; }
      await trustedClick(cur, r.needTrusted);
      if (dbgAttached.has(cur) && !guards.has(cur)) { await chrome.debugger.detach({ tabId: cur }).catch(() => {}); dbgAttached.delete(cur); }
    }
    // A press on the provider's chooser or consent navigates, but not always within the loop's 1.5 s (Google's often
    // takes longer): wait for the URL to change before the next look, so a slow navigation isn't judged "no effect".
    if (where === "provider" && (r.route === "chooser" || r.route === "consent") && (r.outcome === "clicked" || r.outcome === "trusted")) {
      await waitUrlChange(cur, t.url, 8000); // in a popup the press may close the window instead: that ends the wait too
    }
    if (r.outcome === "need-code") {
      // never wait for mail behind a CAPTCHA: the code isn't sent until the human solves it
      if (await captchaAfterPress(cur, where, 2)) return captchaStop("email-code");
      const waitFrom = Date.now();
      const facts = (mail) => ({ pressed: !!sentAt, captcha: "not-seen", seconds: Math.round((Date.now() - waitFrom) / 1000), mail });
      const from = cfg.emailCode && cfg.emailCode.from;
      const out = from ? await gmailFetch({ from, since: cfg.emailCode.since || 10, want: "code", domains, after: sentAt || waitFrom - 60000, policy: pol }, {}, tabId).catch(() => null) : null;
      traceAdd(tr, "mailMs", Date.now() - waitFrom);
      if (out && out.code) { code = out.code; continue; }
      // No sender named, or the named one showed no code: find it, only among messages after this run's own
      // send-code press (none pressed: nothing to bound the search by, so stop).
      if (!sentAt || !pol.email_codes) { say("email-code", "stopped", "no-code", null, facts(from ? "none" : "not-searched")); return false; }
      const d0 = Date.now();
      let d = await signInCodeDiscover(recipe.site, domains, sentAt, tabId).catch(() => ({ reason: "no-code" }));
      traceAdd(tr, "mailMs", Date.now() - d0);
      if (d && d.code && !codeFitsPage(d.sender, (await chrome.tabs.get(cur).catch(() => null))?.url)) d = { reason: "no-code", final: true };
      if (!d || !d.code) {
        const why = (d && d.reason) || "no-code";
        say("email-code", "stopped", why, null, why === "no-code" ? facts(d && d.final ? "no-code-in-message" : "none") : null);
        return false;
      }
      const ev = signInEvent("sender", { domain: d.sender });
      if (ev && !log.some((e) => e.event === "code sender")) log.push(ev);
      code = d.code;
      continue;
    }
    if (r.outcome === "need-link") { // signInPage checked policy magic_links and the recipe's sender
      if (await captchaAfterPress(cur, where, 2)) return captchaStop("magic-link");
      const m0 = Date.now();
      const m = await signInMagicLinkFetch(cfg.emailCode, domains, { policy: pol, after: sentAt || Date.now() - 60000 }).catch(() => ({ reason: "page-error" }));
      traceAdd(tr, "mailMs", Date.now() - m0);
      chrome.tabs.update(tabId, { active: true }).catch(() => {});
      if (!m || !m.url) { say("magic-link", "stopped", (m && m.reason) || "no-link"); return false; }
      tried.link = true;
      route = "magic-link";
      leavingTab(tabId);
      await chrome.tabs.update(tabId, { url: m.url, active: true }); // the run's own tab, never a new one
      await sleep(300);
      await waitLoaded(tabId);
      // It may redirect within the site; landing anywhere off its domains (other than a provider page) stops.
      let landed = null;
      for (const deadline = Date.now() + 10000; Date.now() < deadline && !landed;) {
        const t = await chrome.tabs.get(tabId).catch(() => null);
        if (t && t.status === "complete" && signInWhere(t.url, domains)) landed = t;
        else await sleep(500);
      }
      if (!landed) { say("magic-link", "stopped", "off-domain"); return false; }
      continue;
    }
    if (r.route === "sso") { tried.sso = true; signup = true; }
    if (r.newAccount === true) tried.newAccount++;
    // the provider account's display name from its chooser row: memory only, this run only, for first-time name fields
    if (r.route === "chooser" && typeof r.name === "string") { accountName = r.name.slice(0, 60); runAccountName.set(tabId, accountName); }
    // names typed, the way forward not yet enabled (signInPage): the next look presses it (that look has nothing left to
    // type, so a button that stays disabled stops it: no-submit)
    if (r.route === "onboarding" && r.outcome === "filled") continue;
    if (r.route === "onboarding" && r.outcome === "clicked") {
      tried.onboard = (tried.onboard || 0) + 1;
      if (!log.some((e) => e.event === "signin" && e.route === "onboarding")) log.push(signInEvent("signin", { route: "onboarding", outcome: "ok" }));
    }
    // The site said this provider account has no account yet and we followed its sign-up link: the sign-up page's own
    // provider button may be pressed once more (a sign-up, policy sign_up checked in signInPage).
    if (r.route === "signup-link" && r.outcome === "clicked") { tried.signupLink = true; tried.sso = false; signup = true; }
    if (r.route === "terms" && (r.combined || r.finish)) tried.terms++;
    if (r.route === "autofill") tried.autofill = true;
    if (r.route === "email-code" && r.outcome === "clicked") {
      tried.email = true; signup = true; sentAt = Date.now();
      // The send press may bring up a CAPTCHA (drawn a moment later): look for ~3 s before anything else happens.
      if (await captchaAfterPress(cur, where, 6)) return captchaStop("email-code");
    }
    if (r.route === "email-code" && r.outcome === "filled") {
      tried.code = true; tried.codeAt = Date.now(); code = null;
      // the site takes the code and moves on: give it a moment before the old code screen is looked at again
      await waitUrlChange(cur, t.url, 6000).catch(() => false);
    }
    if ((r.route === "consent" || r.consent) && !r.returning && !log.some((e) => String(e.event).startsWith("consent accepted"))) {
      log.push(signInEvent("consent", { site: recipe.site, provider: r.provider, broad: r.broad === true }));
    }
    if ((r.route === "terms" || r.terms) && !log.some((e) => e.event === "terms accepted")) log.push(signInEvent("terms", { site: recipe.site, url: r.termsUrl, domains }));
  }
  say(route || "none", "stopped", "too-many-steps");
  return false;
  } finally {
    if (signup && !runSignup.has(tabId)) runSignup.set(tabId, Date.now());
    if (ownRule) await restoreSitePopups(ownRule).catch(() => {});
    if (popupWatch.has(tabId)) {
      popupWatch.delete(tabId);
      await inPage(tabId, signInPopupWatch, "off").catch(() => null);
    }
  }
}

// A signed-out SPA redirects to its login page some seconds after load (Exa's dashboard to auth.exa.ai took longer than
// the 1.2 s wait, so step 0 ran on the dashboard; 2026-12-15): wait, at most `max` ms, until the address has stayed the
// same for 1.5 s.
async function settleUrl(tabId, max = 5000) {
  const t0 = Date.now();
  let last = await chrome.tabs.get(tabId).then((t) => t.url).catch(() => "");
  let since = Date.now();
  while (Date.now() - t0 < max && Date.now() - since < 1500) {
    await sleep(300);
    const u = await chrome.tabs.get(tabId).then((t) => t.url).catch(() => last);
    if (u !== last) { last = u; since = Date.now(); await waitLoaded(tabId).catch(() => {}); }
  }
}

// A signed-out app that showed itself first and went to its sign-in page only later (Clerk on Cartesia: /keys, then
// /sign-in some seconds after load; Windows run 2026-12-15): a step at or before the mint found nothing, no step has
// acted yet, and the page is now a sign-in page. Sign in as before the steps and run them again from the start, once.
// Nothing was made (no step acted), so running the steps again is safe.
async function lateSignIn(tabId, recipe, opts, tr, st, i, mintAt, found) {
  if (st.late || st.acted || found || !(mintAt < 0 || i <= mintAt)) return false;
  // the redirect can come seconds after the click failed (grok.com draws its dashboard first): look for about 10 s
  let login = false;
  for (let n = 0; n < 7 && !login; n++) {
    if (n) await sleep(1500);
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return false;
    login = onLoginPage(t.url, recipe) || await isLoginPage(tabId, recipe).catch(() => false);
  }
  if (!login) return false;
  st.late = true;
  noteTab(tabId, "late-signin");
  await signInBeforeSteps(tabId, recipe, opts, tr);
  return true;
}

// Before the run's first step (nothing made yet): while the start page is a sign-in page, sign in (or wait for the
// human) and open the start page again. A second pass covers a site whose sign-in lands on another sign-in (a console
// subdomain asking again) or on an onboarding page the start page still redirects to; before, the steps then ran on
// that page and failed. At most two passes; after that the steps run (and stop) as before.
async function signInBeforeSteps(tabId, recipe, opts, tr) {
  await settleUrl(tabId);
  for (let pass = 0; pass < 2 && await isLoginPage(tabId, recipe); pass++) {
    tracePage(tr, "login");
    await signInOrWait(tabId, recipe, opts);
    leavingTab(tabId);
    await chrome.tabs.update(tabId, { url: recipe.startUrl });
    await sleep(300);
    await waitLoaded(tabId);
    await sleep(1200); // SPA login walls render after load
    await settleUrl(tabId); // and a signed-out SPA may redirect to its sign-in some seconds later
  }
}

// The run's first login page: sign in if the policy allows it, else (or when that stops) wait for the human.
async function signInOrWait(tabId, recipe, opts) {
  const log = opts.signinLog || (opts.signinLog = []);
  if (!(await trySignIn(tabId, recipe, opts.policy, log))) {
    // A site that refused to make the account (a network block) won't change while we wait: stop now, and say so.
    const last = [...log].reverse().find((e) => e && e.event === "signin" && e.outcome === "stopped");
    if (last && last.reason === "signup-refused") {
      throw new RunError("needs-login", `${recipe.site} refused to make an account from this network (a VPN, proxy or cloud network is often blocked): make the account yourself from another network, then run the same command again`);
    }
    if (await pastSetupQuestions(tabId, recipe)) return;
    await waitForHumanLogin(tabId, recipe, opts.policy, log);
    traceSignedIn(traceAt(tabId)); // the person (or the adopted popup) finished it
  }
}

// A new account is often dropped on the site's welcome questions, and often they are not a gate (Postman: the keys
// page opens with none answered). Before asking the human, open the start page once; nothing on the questions is
// answered or pressed. A site that sends us back to them is the human's as before.
async function pastSetupQuestions(tabId, recipe) {
  const url = await chrome.tabs.get(tabId).then((t) => t.url || "").catch(() => "");
  let path = "";
  try { path = new URL(url).pathname.toLowerCase(); } catch (_) { return false; }
  if (!onDomain(url, recipeDomains(recipe)) || !/(^|\/)(welcome|onboarding|getting-started|about-you|profile-setup|survey)(\/|$)/.test(path)) return false;
  // Some send you back until their own Skip is pressed (Tavily): the recipe's leading optional Skip steps, and only those
  for (const step of Array.isArray(recipe.steps) ? recipe.steps : []) {
    if (step.action !== "click" || step.optional !== true || step.mints) break;
    if (![].concat(step.text || []).every((t) => /^(skip( setup| for now| anyway)?|not now|maybe later)$/i.test(String(t))) || !step.text) break;
    await inPage(tabId, doStep, step).catch(() => null);
    await sleep(1500);
  }
  leavingTab(tabId);
  await chrome.tabs.update(tabId, { url: recipe.startUrl });
  await sleep(300);
  await waitLoaded(tabId);
  await sleep(2500);
  await settleUrl(tabId);
  return !(await isLoginPage(tabId, recipe).catch(() => true));
}

// recipe.reauthPatterns: a "confirm your password" (sudo mode) screen is a human step too.
async function waitIfReauth(tabId, recipe, where) {
  if (!(recipe.reauthPatterns || []).length) return;
  const hit = await inPage(tabId, reauthHit, recipe.reauthPatterns).catch(() => null);
  if (!hit) return;
  tracePage(traceAt(tabId), "reauth");
  await waitForHuman(tabId, "AUTH", async () => !(await inPage(tabId, reauthHit, recipe.reauthPatterns).catch(() => null)),
    "needs-reauth", "Timed out waiting for you to confirm your password");
  await waitLoaded(tabId);
  if (where && await isLoginPage(tabId, recipe)) throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
}

// The site's own key regex a job tab runs with (the helper's keyRegexFor; engine 12): listKeyRows masks a whole token of
// that shape in the rows it returns, so a key shown in plain text under the generic 24+ shape never leaves the page.
const tabKeyRe = new Map();
function bindKeyRe(tabId, re) {
  if (typeof re === "string" && re && re.length <= 1200) tabKeyRe.set(tabId, re); else tabKeyRe.delete(tabId);
}
async function inPage(tabId, func, arg) {
  refuseIfStuck(tabId); // a run a native prompt stopped never acts in its tab again
  if (func === listKeyRows && tabKeyRe.has(tabId)) arg = { ...(arg || {}), keyRe: tabKeyRe.get(tabId) };
  const [res] = await withDeadline(chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args: [arg ?? null] }), INPAGE_MS, "the page");
  if (res && res.error) throw new Error(String(res.error.message || res.error));
  // the key has been read: what the page's Copy button gave clipboard-hook.js must not stay where page scripts can read it
  if (func === readKey && res && res.result) {
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: () => { if (Array.isArray(window.__keystandClip)) window.__keystandClip.length = 0; } }).catch(() => {});
  }
  return res && res.result;
}

// Tabs this session attached the debugger to (trusted-input escalation; detached in each job's finally).
const dbgAttached = new Set();
// A real mouse click through chrome.debugger (CDP Input): the events are trusted at the same level as the
// user's own clicks. The last tier of revoke click escalation — some kits (HF's Token actions menu, live
// 2026-12-06) ignore every synthetic gesture because they gate on isTrusted. Attach can fail when DevTools
// owns the tab; then the ordinary synthetic retry loop just continues.
// The trusted click's point, looked at again just before the events from the ISOLATED world (page script can't patch
// what this sees): the element there must be the one control engine.js revokeStep tagged (data-ks-trust) or inside it,
// and that control at least 4 px each way (security review 2026-12-21 H2; the sign-in click's own check is signin.js
// trustedTarget).
function trustProbe(at) {
  try {
    const tagged = document.querySelectorAll("[data-ks-trust]");
    if (tagged.length !== 1 || !at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return false;
    const el = tagged[0];
    const r = el.getBoundingClientRect();
    if (!r || r.width < 4 || r.height < 4) return false;
    if (at.x < r.left || at.x > r.left + r.width || at.y < r.top || at.y > r.top + r.height) return false;
    const hit = typeof document.elementFromPoint === "function" ? document.elementFromPoint(at.x, at.y) : null;
    return !!hit && (hit === el || el.contains(hit));
  } catch (_) {
    return false;
  }
}
async function trustedPointOk(tabId, at) {
  refuseIfStuck(tabId);
  const [res] = await withDeadline(chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: trustProbe, args: [at] }), INPAGE_MS, "the page")
    .catch(() => [null]);
  return !!(res && res.result === true);
}
async function trustedClick(tabId, at) {
  refuseIfStuck(tabId);
  try {
    if (!dbgAttached.has(tabId)) {
      await withDeadline(chrome.debugger.attach({ tabId }, "1.3"), DEBUGGER_MS, "the browser debugger");
      dbgAttached.add(tabId);
    }
    // Enable Page domain so javascriptDialogOpening events are delivered to our onEvent listener
    await chrome.debugger.sendCommand({ tabId }, "Page.enable", {}).catch(() => {});
    await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, buttons: 0, pointerType: "mouse" });
    await sleep(60);
    await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
    await sleep(60);
    await dbgSend(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
  } catch (e) {
    if (!guards.has(tabId)) dbgAttached.delete(tabId); // a guard keeps its own attachment
  }
}

// ---------- native prompts (docs/native-prompts.md) ----------
// Browser UI that is not page DOM. A JavaScript dialog (alert/confirm/prompt) and a beforeunload "Leave site?" are
// tab-modal: while one is up the page's main thread is blocked, so every chrome.scripting call into the tab hangs and
// a run used to wait forever. Chrome reports a dialog to a debugger only if it was attached (with Page.enable) BEFORE
// the dialog opened: one opened earlier is never replayed, and Page.enable itself then hangs (lab, 2026-12-12). So:
//   1. nativeGuard(): every get/revoke job tab gets chrome.debugger attached with Page.enable right after the tab is
//      made, detached in the run's finally. A dialog is answered by nativeAnswer(): Cancel unless the recipe expects
//      that confirm and its text matches; a beforeunload is answered Leave only while Keystand itself is navigating or
//      closing that tab (leavingTab), else Stay. An unexpected confirm/prompt (Cancelled) stops the run.
//   2. A watchdog probes the tab every 2 s. Three probes in a row that get no answer: the debugger is detached (Chrome
//      ignores the next step while one is attached) and the tab is switched away and back, which makes Chrome's
//      TabModalDialogManager close the dialog as Cancel (kTabHidden; an alert as OK). Either way the run stops with
//      kind "native-prompt" and the prompt's kind (never page text), and the helper answers needs_human.
//   3. Nothing more is run in a tab a guard gave up on (stuckTabs): an abandoned run can't go on clicking later.
//   4. HTTP auth (a 401 with WWW-Authenticate): the guard's Fetch interception, documents only, sees the challenge;
//      it is cancelled (no credentials, ever) and the run stops (http-auth). A tab stuck on Chrome's own error page
//      (a certificate interstitial, a network error) for three probes stops it too (error-page): a certificate error
//      is reported, never bypassed.
const NATIVE_PROMPTS = ["alert", "confirm", "prompt", "beforeunload", "file-chooser", "http-auth", "error-page", "dialog", "unresponsive"];
// timings (an object so the unit tests can shorten them): probe every 2 s, a probe waits 2.5 s, 3 silent probes stop the run (8 while loading)
const GUARD_T = { every: 2000, probe: 2500, strikes: 3, strikesLoading: 8, leave: 15000 };
const guards = new Map(); // tabId -> the run's guard (nativeGuard)
const stuckTabs = new Set(); // tabs a guard stopped a run in
const leaving = new Map(); // tabId -> until (ms): Keystand is navigating or closing this tab itself
const nativeDialogTabs = new Map(); // tabId -> {text} the confirm text a recipe (or drive click) expects next
function leavingTab(tabId) { leaving.set(tabId, Date.now() + GUARD_T.leave); }

// Pure: how to answer one JavaScript dialog. o = {expect: {text} | null, leaving: bool}. Never accepts blindly: a
// confirm is accepted only when an expected text (not "ok"/"true") is in its message; alert has only OK (answered
// as Cancel, which closes it the same way); a prompt is never filled. stop: the run must stop (the human's).
function nativeAnswer(type, message, o = {}) {
  if (type === "beforeunload") return { accept: !!o.leaving, stop: !o.leaving, kind: "beforeunload" };
  if (type === "alert") return { accept: false, stop: false, kind: "alert" };
  const want = o.expect && typeof o.expect.text === "string" ? o.expect.text.trim().toLowerCase() : "";
  if (type === "confirm" && want.length >= 3 && !/^(ok|true|yes)$/.test(want) && String(message || "").toLowerCase().includes(want)) {
    return { accept: true, stop: false, kind: "confirm", matched: true };
  }
  return { accept: false, stop: !o.expect, kind: type === "prompt" ? "prompt" : "confirm" };
}

// Remember the confirm text the next native dialog on this tab may be accepted for (the recipe's nativeConfirm).
// Anything else, or no text, is dismissed.
function expectNativeDialog(tabId, text) {
  if (typeof text === "string" && text.trim()) nativeDialogTabs.set(tabId, { text: text.slice(0, 200) });
  else nativeDialogTabs.delete(tabId);
}

if (chrome.debugger && chrome.debugger.onEvent) chrome.debugger.onEvent.addListener(async (source, method, params) => {
  const tabId = source && source.tabId;
  if (tabId === undefined) return;
  const g = guards.get(tabId) || null;
  if (method === "Page.javascriptDialogOpening") {
    const p = params || {};
    // Engine 10, click.capturePrompt: the one prompt() the armed mint click opened, from a frame on the recipe's own
    // domains, is the copy fallback carrying the key (copy-to-clipboard's window.prompt(msg, text)). Its default text
    // is kept in the guard (never logged, never posted anywhere but the run's readKey) and the prompt is cancelled.
    const cap = g && g.capture;
    if (cap && cap.armed && p.type === "prompt" && onDomain(String(p.url || ""), cap.domains)) {
      cap.armed = false;
      cap.value = typeof p.defaultPrompt === "string" ? p.defaultPrompt.slice(0, 4096) : "";
      await chrome.debugger.sendCommand({ tabId }, "Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
      g.note({ kind: "prompt", accept: false, stop: false });
      return;
    }
    const until = leaving.get(tabId) || 0;
    const ans = nativeAnswer(String(p.type || ""), p.message, { expect: nativeDialogTabs.get(tabId) || null, leaving: until > Date.now() });
    if (p.type !== "beforeunload") nativeDialogTabs.delete(tabId);
    await chrome.debugger.sendCommand({ tabId }, "Page.handleJavaScriptDialog", { accept: ans.accept }).catch(() => {});
    if (g) g.note(ans);
    return;
  }
  // An <input type=file> or showOpenFilePicker: never answered with a file (Page.setInterceptFileChooserDialog keeps
  // the OS picker from opening at all); the run stops, the page's request stays unanswered.
  if (method === "Page.fileChooserOpened" && g) g.note({ kind: "file-chooser", stop: true });
  // Fetch is enabled for documents only, to see HTTP auth challenges: every paused request goes on untouched; a
  // challenge is cancelled (CancelAuth: the 401 page shows), never answered with credentials.
  if (method === "Fetch.requestPaused") {
    await chrome.debugger.sendCommand({ tabId }, "Fetch.continueRequest", { requestId: params.requestId }).catch(() => {});
  } else if (method === "Fetch.authRequired") {
    await chrome.debugger.sendCommand({ tabId }, "Fetch.continueWithAuth", { requestId: params.requestId, authChallengeResponse: { response: "CancelAuth" } }).catch(() => {});
    if (g) g.note({ kind: "http-auth", stop: true });
  }
});
if (chrome.debugger && chrome.debugger.onDetach) chrome.debugger.onDetach.addListener((source) => {
  const g = source && guards.get(source.tabId);
  if (g) g.attached = false;
  if (source) dbgAttached.delete(source.tabId);
});

// Make a guard for one run's tab. g.failed rejects with RunError("native-prompt") when the run must stop; g.release()
// stops the watchdog and detaches (the run's finally). attach: false = watchdog only (the debugger is busy).
function nativeGuard(tabId, o = {}) {
  let reject = null;
  const failed = new Promise((_, rej) => { reject = rej; });
  failed.catch(() => {}); // observed by the run's race; never an unhandled rejection
  const g = {
    tabId, attached: false, capture: null, seen: [], stopped: null, strikes: 0, probing: false, timer: null, failed,
    note(ans) {
      if (ans.kind && NATIVE_PROMPTS.includes(ans.kind)) g.seen.push({ kind: ans.kind, accepted: !!ans.accept, matched: !!ans.matched });
      if (ans.stop) g.stop(ans.kind);
    },
    stop(kind) {
      if (g.stopped) return;
      g.stopped = NATIVE_PROMPTS.includes(kind) ? kind : "unresponsive";
      stuckTabs.add(tabId);
      const e = new RunError("native-prompt", `A browser prompt (${g.stopped}) stopped the run; Keystand answered nothing but Cancel. Finish in Chrome or run the command again.`, o.where || {});
      e.prompt = g.stopped;
      reject(e);
    },
    async release() {
      g.capture = null; // a captured key never outlives the run
      if (g.timer) clearInterval(g.timer);
      g.timer = null;
      if (guards.get(tabId) === g) guards.delete(tabId);
      if (g.attached && !o.keepAttached) {
        await chrome.debugger.detach({ tabId }).catch(() => {});
        dbgAttached.delete(tabId);
      }
      g.attached = false;
    },
  };
  guards.set(tabId, g);
  stuckTabs.delete(tabId);
  return g;
}

// Attach the guard's debugger: Page.enable (JS dialogs) and the file-chooser interception. Fails soft (DevTools or
// another debugger already on the tab): the watchdog still covers the tab.
async function guardAttach(g) {
  try {
    if (!dbgAttached.has(g.tabId)) {
      await withTimeout(chrome.debugger.attach({ tabId: g.tabId }, "1.3"), 3000);
      dbgAttached.add(g.tabId);
    }
    g.attached = true;
    await withTimeout(chrome.debugger.sendCommand({ tabId: g.tabId }, "Page.enable", {}), 3000);
    await withTimeout(chrome.debugger.sendCommand({ tabId: g.tabId }, "Page.setInterceptFileChooserDialog", { enabled: true }), 3000).catch(() => {});
    await withTimeout(chrome.debugger.sendCommand({ tabId: g.tabId }, "Fetch.enable", { handleAuthRequests: true,
      patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }] }), 3000).catch(() => {});
    return true;
  } catch (_) {
    return false; // Page.enable hangs when a dialog is already up: the watchdog's escape handles that tab
  }
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

// One watchdog probe: does the tab still run a script? "ok" | "hang" | "error-page" (Chrome's own error page or
// interstitial) | "gone" (closed, navigating, anything else).
async function tabAnswers(tabId, ms = GUARD_T.probe) {
  return withTimeout(chrome.scripting.executeScript({ target: { tabId }, func: () => 1 }), ms).then(() => "ok", (e) => {
    const m = String(e && e.message);
    return m === "timeout" ? "hang" : /error page/i.test(m) ? "error-page" : "gone";
  });
}

// The watchdog's escape for a tab that stopped answering: detach (Chrome leaves a dialog alone while a debugger is
// attached), show another tab of the same window for a moment, come back. TabModalDialogManager closes a JS dialog
// whose tab is hidden (a confirm/prompt as Cancel, an alert as OK); nothing is clicked or typed.
async function nativeEscape(tabId) {
  if (dbgAttached.has(tabId)) { await chrome.debugger.detach({ tabId }).catch(() => {}); dbgAttached.delete(tabId); }
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) return "gone";
  let other = (await chrome.tabs.query({ windowId: t.windowId }).catch(() => [])).find((x) => x.id !== tabId && !x.discarded);
  let temp = null;
  if (!other) temp = other = await chrome.tabs.create({ windowId: t.windowId, url: "about:blank", active: false }).catch(() => null);
  if (!other) return "hang";
  await chrome.tabs.update(other.id, { active: true }).catch(() => {});
  await sleep(400);
  await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  if (temp) await chrome.tabs.remove(temp.id).catch(() => {});
  await sleep(300);
  return tabAnswers(tabId);
}

// Start the guard's watchdog. Three probes in a row with no answer: escape, then stop the run with the prompt's kind.
function guardWatch(g) {
  if (typeof setInterval !== "function") return; // a service worker always has it; some unit-test sandboxes don't
  g.timer = setInterval(async () => {
    if (g.probing || g.stopped || !g.timer) return;
    g.probing = true;
    try {
      const r = await tabAnswers(g.tabId);
      g.strikes = r === "hang" ? g.strikes + 1 : 0;
      g.errorPages = r === "error-page" ? (g.errorPages || 0) + 1 : 0;
      if (g.errorPages >= GUARD_T.strikes) return g.stop("error-page");
      // a slow server keeps a loading tab from answering too: give a page that is still loading longer
      const tab = g.strikes >= GUARD_T.strikes ? await chrome.tabs.get(g.tabId).catch(() => null) : null;
      const limit = tab && tab.status === "loading" ? GUARD_T.strikesLoading : GUARD_T.strikes;
      if (g.strikes >= limit) {
        g.attached = false;
        const after = await nativeEscape(g.tabId);
        // A hang a tab switch cured was a JS dialog Chrome closed; one it didn't is a page blocking its own thread, a
        // beforeunload box (a switch never closes one) or browser UI nothing here can reach.
        g.stop(after === "ok" ? "dialog" : "unresponsive");
      }
    } finally { g.probing = false; }
  }, GUARD_T.every);
}

// A run's tab: guard it (attach, watchdog). Returns the guard; the caller races its work against g.failed and calls
// g.release() in finally.
async function guardTab(tabId, o = {}) {
  const g = nativeGuard(tabId, o);
  await guardAttach(g);
  guardWatch(g);
  return g;
}

// Engine 10, click.capturePrompt: arm the run's guard to take the text of the next window.prompt() on the recipe's
// domains, for the one mint click only (disarmed after it, armed again never). Needs the guard's debugger: a tab whose
// guard could not attach gets nothing (the prompt then stops the run, as any prompt). Returns the capture box.
function armPromptCapture(tabId, domains) {
  const g = guards.get(tabId);
  if (!g || !g.attached) return null;
  g.capture = { armed: true, domains: [...domains], value: null };
  return g.capture;
}
function disarmPromptCapture(cap) { if (cap) cap.armed = false; }
// The captured text as readKey's `prompted` list (empty when nothing was captured); dropped from the guard once read.
function takePromptCapture(tabId) {
  const g = guards.get(tabId);
  const v = g && g.capture && typeof g.capture.value === "string" && g.capture.value ? g.capture.value : null;
  return v ? [v] : [];
}

// Run fn against a guarded tab: whichever ends first, the work or the guard's stop.
function guarded(g, p) { return Promise.race([p, g.failed]); }
function refuseIfStuck(tabId) {
  if (stuckTabs.has(tabId)) throw new RunError("native-prompt", "This tab was left after a browser prompt; nothing more runs in it");
}

// Where is the tab, relative to the recipe's domains? "ok", "login" (a login/SSO page: exempt) or "off".
async function domainState(tabId, recipe) {
  const t = await chrome.tabs.get(tabId);
  if (onDomain(t.url, recipeDomains(recipe))) return "ok";
  return (await isLoginPage(tabId, recipe)) ? "login" : "off";
}

// Runs in the page (MAIN world): arm net-hook.js's list-response trace for a revoke the user asked for (see net-hook.js:
// summaries of the site's own keys-list answers, in memory, never a body), and read its verdict.
function netTraceArm(a) {
  if (typeof window.__ksNetTrace !== "function") return false;
  return window.__ksNetTrace(a.nonce, a.cfg);
}
function netTraceLook(a) {
  if (typeof window.__ksNetTraceLook !== "function") return null;
  return window.__ksNetTraceLook(a.nonce, !!a.reset);
}

// Runs in the page: arm/disarm net-hook.js for this run (see net-hook.js).
function armNetHook(a) {
  if (typeof window.__ksNetArm !== "function") return false;
  return a.disarm ? window.__ksNetDisarm(a.nonce) : window.__ksNetArm(a.nonce, a.urlPrefix, a.prefix, a.ttl);
}

// Did a failed run stop at or after the click that creates the key? Then a key may exist on the
// site, so it must never be retried automatically: the human can finish by hand instead.
const mintIndex = (recipe) => (KR6.isV2Recipe(recipe) ? KR6.mintIndexV2(recipe)
  : recipe && recipe.steps ? recipe.steps.findIndex((s) => s.mints) : -1);
// From the mint click until the run ends, nothing may capture the screen (the debug screenshot refuses).
const runState = { active: 0, pastMint: 0 };
const pastMint = (recipe, info) => { const m = mintIndex(recipe); return m >= 0 && info && info.step != null && info.step >= m; };

// Engine 8, the checkPerms step (always before the mint): set the permission checkboxes to exactly the job's perms
// (else the recipe's default perms), every one from the recipe's permsAllowed (KR6.permsToTick), with the in-page
// checkPerms pass repeated until nothing needs changing. Any failure stops the run before the create click.
async function applyPerms(tabId, recipe, scope, requested, where, mintAt) {
  if (mintAt >= 0 && where.step > mintAt) throw new RunError("bad-recipe", `Step ${where.step} sets permissions after the create click`, where);
  const want = KR6.permsToTick(recipe, requested);
  if (!want.ok) throw new RunError("perms-refused", `Step ${where.step}: ${want.why}; nothing was ticked`, where);
  const ds = await domainState(tabId, recipe);
  if (ds === "login") throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
  if (ds === "off") throw new RunError("off-domain", `The page left the recipe's domains before step ${where.step}; stopped`, where);
  const arg = { scope: scope || null, want: want.perms, allowed: recipe.permsAllowed };
  const t0 = Date.now();
  let r = null, passes = 0;
  while (Date.now() - t0 < 12000) {
    r = await inPage(tabId, checkPerms, arg).catch(() => ({ ok: false, why: "the page didn't answer" }));
    if (r && r.ok && r.done) return { ok: true, perms: want.perms };
    if (r && r.refused) break;
    if (r && r.ok && ++passes > 4) { r = { ok: false, why: "the page didn't keep the ticks" }; break; }
    await sleep(r && r.ok ? 400 : 600);
  }
  throw new RunError(r && r.missing ? "perms-missing" : "perms-failed",
    `Couldn't set the permission checkboxes (step ${where.step}: ${(r && r.why) || "no answer"}); stopped before the create click`, where);
}

// Failures that leave the human nothing to do in the run's tab: it is closed at once. Every other failure keeps it
// (sign-in, a prompt, anything at or after the create click, where the key may be on screen only once), and so does
// any run that went through a sign-in, since the site may now be asking the human something (onboarding questions).
const NOTHING_TO_DO = new Set(["step-failed", "bad-recipe", "page-timeout", "expect-missing", "fill-refused"]);
function closesFailedTab(kind, mintSeen, signedIn) { return !mintSeen && !signedIn && NOTHING_TO_DO.has(kind); }

async function runRecipe(site, opts = {}) {
  const recipe = opts.recipe || await getRecipe(site);
  if (!recipe) throw new RunError("no-recipe", `No recipe for "${site}". Open the site and use Learn in the Keystand popup.`);
  await needConsent();
  await hookSites(domainOrigins(recipeDomains(recipe)));
  runState.active++;
  let mintSeen = false;
  // The run's tab is guarded against native prompts (runRecipeV1/V2 call opts.guard.on(tabId) right after making
  // it): a prompt Keystand can't safely answer, or a tab that stops answering, ends the run with "native-prompt".
  const box = { g: null, rej: null, tabId: null, done: false };
  const stopped = new Promise((_, rej) => { box.rej = rej; });
  stopped.catch(() => {});
  opts.guard = { on: async (tabId) => { box.tabId = tabId; box.g = await guardTab(tabId); box.g.failed.catch((e) => box.rej(e)); } };
  try {
    const onMint = () => { if (!mintSeen) { mintSeen = true; runState.pastMint++; } };
    return await Promise.race([KR6.isV2Recipe(recipe) ? runRecipeV2(site, recipe, opts, onMint) : runRecipeV1(site, recipe, opts, onMint), stopped]);
  } catch (e) {
    // stopped at or after the create click: a key may exist, so it is "finish by hand", never retried
    if (e && e.kind === "native-prompt" && e.step == null && mintSeen) e.step = mintIndex(recipe);
    box.done = closesFailedTab(e && e.kind, mintSeen, !!(opts.signinLog && opts.signinLog.length));
    throw e;
  } finally {
    if (box.g) await box.g.release();
    if (box.done && box.tabId != null) {
      jobTabs.delete(box.tabId);
      leavingTab(box.tabId);
      await chrome.tabs.remove(box.tabId).catch(() => {});
    }
    runState.active--;
    if (mintSeen) runState.pastMint--;
  }
}

// readKey with a selector and a prefix: watch that element from just before the create click, because a site's own
// reveal can be gone again within milliseconds (Postman closes the dialog for a new account's first key). Keeps only
// values with the recipe's prefix, in the page, for 3 minutes; readKey uses them only when the element is gone.
function armKeyWatch(a) {
  const w = { nonce: a.nonce, until: Date.now() + 180000, vals: [] };
  const look = () => {
    if (Date.now() > w.until || w.vals.length > 20) return obs.disconnect();
    let els = [];
    try { els = document.querySelectorAll(a.selector); } catch (_) { return; }
    for (const el of els) {
      if (el.type === "password") continue;
      const v = String(el.value || el.textContent || "").trim();
      if (v.startsWith(a.prefix) && v.length < 4000 && !w.vals.includes(v)) w.vals.push(v);
    }
  };
  const obs = new MutationObserver(look);
  obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  Object.defineProperty(window, "__ksKeyWatch", { value: w, configurable: true });
  return true;
}
const keyWatchable = (read) => read && typeof read.selector === "string" && read.selector && typeof read.prefix === "string" && read.prefix && !read.existing;

// ---------- ENGINE 20: a two-part key (keyParts: an id and a secret, docs/two-part-keys.md) ----------
// The same page reading and the same decisions as the Playwright runner (src/core/parts_page.ts, bundled as KR6.*): the
// id part is read first by the recipe's own words for it (never a value already on the page before the create click,
// unless the recipe says shownBefore), then the one new key-like string left is the secret; a base64 secret counts
// whole, its pieces do not. Both values go to the helper once, in the run's result; nothing here logs them.
async function partsBefore(tabId, parts) {
  if (!parts || parts.id.shownBefore) return null;
  return KR6.idTokensOf(await inPage(tabId, KR6.idTokensPage).catch(() => ""));
}
async function readIdPartIn(tabId, parts, idsBefore) {
  const got = await inPage(tabId, KR6.idPartPage, { selector: parts.id.selector || "", near: parts.id.near || "" }).catch(() => null);
  return KR6.pickIdPart(got, parts.id, idsBefore || null);
}
async function readTwoPart(tabId, parts, rk, idsBefore, where) {
  let idPart = null, key = null;
  for (const t0 = Date.now(); !key && Date.now() - t0 < 15000;) {
    if (!idPart) {
      idPart = await readIdPartIn(tabId, parts, idsBefore);
      if (!idPart && Date.now() - t0 < 10000) { await sleep(400); continue; }
    }
    const one = await inPage(tabId, readKey, { ...rk, exclude: idPart ? [idPart] : [] }).catch(() => null);
    const wholes = rk.from === "response" ? [] : KR6.wholeSecretsOf(await inPage(tabId, KR6.wholeChunksPage).catch(() => []), rk.baseline || []);
    key = KR6.pickTwoPartSecret([typeof one === "string" ? one : null, ...wholes], idPart);
    if (!key) await sleep(400);
  }
  if (!key) return { key: null, idPart: null };
  // the secret is in hand: its id must be too, or the pair is no key. Nothing is pressed again.
  for (const t1 = Date.now(); !idPart && Date.now() - t1 < 8000;) {
    idPart = await readIdPartIn(tabId, parts, idsBefore);
    if (!idPart) await sleep(400);
  }
  if (!KR6.partsPairOk(key, idPart)) throw new RunError("key-rejected", "The new key's id part was not found beside it (a two-part key needs both); nothing was stored", where);
  return { key, idPart };
}

// ENGINE 20: a regenerate-only one-key site's rotation (createRecipe in src/helper/sitekeys.ts marks it `regenerating`): the
// recipe's regenerate.nativeConfirm is the one native confirm answered OK, on the mint click only, as the Playwright runner
// (src/playwright/plan.ts nativeConfirm). Every other prompt is still Cancelled. Never for a get that is not the rotation.
function regenerateNative(recipe) {
  const rg = recipe && recipe.regenerate;
  return recipe && recipe.regenerating === true && recipe.oneKey === true && rg && typeof rg.nativeConfirm === "string" && rg.nativeConfirm.trim().length >= 4 ? rg.nativeConfirm : null;
}
// ENGINE 20: check.vars (an Algolia application id, a Supabase project ref): read from the page the mint left, after the
// last step, by the same words and rules as the Playwright runner (src/core/checkvars.ts, KR6.readCheckVars). Names of
// fields, never the key; the helper keeps only the vars the recipe declares (cleanCheckVars).
async function readCheckVarsIn(tabId, recipe) {
  const decl = KR6.checkVarsFromRecipe(recipe && recipe.check && recipe.check.vars);
  if (!decl) return null;
  const text = await inPage(tabId, () => (document.body ? document.body.innerText : "") || "").catch(() => "");
  const url = await chrome.tabs.get(tabId).then((x) => String(x.url || "")).catch(() => "");
  return KR6.readCheckVars(String(text || ""), decl, url);
}
async function armedMint(tabId, text, press) {
  if (!text) return await press();
  expectNativeDialog(tabId, text);
  try { return await press(); } finally { expectNativeDialog(tabId, null); }
}

async function runRecipeV1(site, recipe, opts, onMint) {
  const domains = recipeDomains(recipe);
  if (!onDomain(recipe.startUrl, domains)) throw new RunError("off-domain", "The recipe's start page isn't on its own domains", { step: -1, action: "start" });
  const tab = await chrome.tabs.create({ url: recipe.startUrl, active: true });
  if (opts.guard) await opts.guard.on(tab.id); // native prompts (docs/native-prompts.md)
  await trackJobTab(tab.id);
  bindKeyRe(tab.id, opts.keyRegex);
  // Mint reveals render on SPA timers, and Chrome throttles timers in unfocused windows: a reveal that
  // never renders reads as "no key appeared" even though the key was minted (Anthropic, Deepgram).
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  jobTabs.add(tab.id); // a drive session never adopts this tab (workTab)
  const tr = opts.trace || null;
  traceBind(tr, tab.id);
  let t = await waitLoaded(tab.id);
  await sleep(1200); // SPA login walls render after load
  await signInBeforeSteps(tab.id, recipe, opts, tr);
  const mintAt = mintIndex(recipe);
  const read = recipe.steps.find((s) => s.action === "readKey") || {};
  const fromResponse = read.from === "response" && onDomain(read.urlPrefix, domains);
  const nonce = crypto.randomUUID().replace(/-/g, "");
  let found = null, account = null, preMint = null, fp0 = null, mintPage = null;
  const parts = KR6.keyPartsOf(recipe); // engine 20: a two-part key (null for every other recipe)
  let idPart = null, idsBefore = null;
  const befores = new Map(); // page -> the key list seen there before the mint
  const late = { late: false, acted: false }; // lateSignIn's state for this run
  for (let i = 0; i < recipe.steps.length; i++) {
    let step = recipe.steps[i];
    const where = { step: i, action: step.action };
    if (!found) checkStop(where); // the popup's Stop, never once the key is in hand
    if (tr) tr.steps++;
    if (step.value && opts.label) step = { ...step, value: step.value.replace("{label}", opts.label) };
    if (found && step.action !== "click") continue; // after the key: only tidy-up clicks
    if (step.action === "goto") {
      if (!onDomain(step.url, domains)) throw new RunError("off-domain", `Step ${i} would leave the recipe's domains`, where);
      refuseIfStuck(tab.id);
      leavingTab(tab.id);
      await chrome.tabs.update(tab.id, { url: step.url });
      await sleep(300);
      await waitLoaded(tab.id);
    } else if (step.action === "checkPerms") {
      await waitIfReauth(tab.id, recipe, where);
      await applyPerms(tab.id, recipe, step.scope, opts.perms, where, mintAt);
      await sleep(300);
    } else if (step.action === "click" || step.action === "fill" || step.action === "select") {
      if (!found) await waitIfReauth(tab.id, recipe, where);
      const ds = await domainState(tab.id, recipe);
      if (ds === "login") throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
      if (ds === "off") {
        if (found) break; // we already have the key; skip the tidy-up rather than click off-site
        throw new RunError("off-domain", `The page left the recipe's domains before step ${i}; stopped`, where);
      }
      if (!found && (mintAt < 0 || i <= mintAt)) { // the "before" pictures: per page, the latest key list seen up to the mint (noteBefore); an empty list counts (first key on the account)
        const page = await noteBefore(tab.id, befores, i === mintAt);
        if (i === mintAt) mintPage = page;
      }
      if (i === mintAt && fromResponse) {
        await inPage(tab.id, armNetHook, { nonce, urlPrefix: read.urlPrefix, prefix: read.prefix || "", ttl: 180000 }).catch(() => false);
      }
      if (i === mintAt && !fromResponse && keyWatchable(read)) await inPage(tab.id, armKeyWatch, { nonce, selector: read.selector, prefix: read.prefix }).catch(() => false);
      if (i === mintAt) {
        tracePage(tr, "keys-page");
        // The "before" picture for readKey (every key-like string now on the page; kept here so a reload can't
        // lose it) and for the no-effect check.
        preMint = await inPage(tab.id, markPreMint, { prefix: read.prefix || "", keyRegex: opts.keyRegex || null, shortKeyMin: KRI.shortKeyRegexMin(opts.keyRegex) || 0 }).catch(() => null);
        fp0 = await inPage(tab.id, pageFingerprint).catch(() => null);
        idsBefore = await partsBefore(tab.id, parts);
        onMint();
      }
      let r;
      // engine 10: the mint click's copy-fallback prompt carries the key (armed for this one click only)
      const cap = i === mintAt && step.capturePrompt === true ? armPromptCapture(tab.id, domains) : null;
      // doStep answers {ok:false} only before it clicks; no answer at all (the page threw, navigated or froze) may
      // come after the click: for the mint that is never followed by another click (mintClickOnce)
      const once = () => inPage(tab.id, doStep, step).then((x) => x || { ok: false, uncertain: true }, () => ({ ok: false, uncertain: true }));
      const press = () => (i === mintAt ? armedMint(tab.id, regenerateNative(recipe), () => mintClickOnce(once, where)).finally(() => disarmPromptCapture(cap)) : retry(() => inPage(tab.id, doStep, step), optionalStep(step, i, mintAt, found) ? OPTIONAL_WAIT_MS : 10000));
      if (step.action === "click" && step.expect && !found) {
        // Click until the dialog (or field) it should open appears; see clickUntil for the mint rule.
        const out = await clickUntil({
          click: press,
          present: () => inPage(tab.id, hasSelector, step.expect).catch(() => false),
          fingerprint: () => inPage(tab.id, pageFingerprint).catch(() => null),
          sleep, mints: i === mintAt,
        });
        if (tr && out.clicks > 1) tr.retries += out.clicks - 1;
        if (!out.ok && out.clicks) throw new RunError("expect-missing", `Clicked "${[].concat(step.text || step.selector)[0]}" (step ${i}) but what it should open never appeared`, where);
        r = out.ok ? out.result : null;
        if (r && i === mintAt) tracePage(tr, "create-dialog");
      } else {
        r = await press();
      }
      if (!r && found) break; // tidy-up click failed; we still have the key
      if (!r && optionalStep(step, i, mintAt, found)) { noteTab(tab.id, "optional-skipped"); continue; } // engine 13: setup already done
      if (!r && await lateSignIn(tab.id, recipe, opts, tr, late, i, mintAt, found)) { i = -1; continue; }
      if (!r) throw await stepFailed(tab.id, recipe, i, mintAt, `${step.action} "${[].concat(step.text || step.selector || step.textRe)[0]}"`, where);
      late.acted = true;
      await sleep(700);
      await waitLoaded(tab.id);
      t = await chrome.tabs.get(tab.id);
      if (onLoginPage(t.url, recipe)) throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
      if (i === mintAt && fp0 && !(cap && cap.value)) { // a captured prompt is the click's effect
        // A create click that changed nothing (no dialog, no new row, no request, same page) made no key:
        // stop here instead of reading whatever key-like string the page already showed (Algolia).
        let changed = false;
        for (let n = 0; n < 8 && !changed; n++) {
          const fp1 = await inPage(tab.id, pageFingerprint).catch(() => null);
          changed = !fp1 || JSON.stringify(fp1) !== JSON.stringify(fp0);
          if (!changed) await sleep(500);
        }
        if (!changed) throw new RunError("mint-no-effect", `The create click (step ${i}) changed nothing on the page: no dialog, no new row, no request`, where);
      }
      if (!found) await waitIfReauth(tab.id, recipe, where);
    } else if (step.action === "readKey") {
      const rowScope = !!(step.reveal && step.reveal.scope === "row");
      if (rowScope) {
        // No per-key dialog (Webshare): the key is in its own new table row. Mark the one row that wasn't in the
        // "before" list (listKeyRows newRow); revealKey and readKey then look inside that row only.
        const nr = await retry(async () => {
          const t = await chrome.tabs.get(tab.id).catch(() => null);
          const prev = beforeFor(befores, listPageOf(t && t.url), mintPage);
          const x = await inPage(tab.id, listKeyRows, { newRow: { before: prev || [], label: opts.label || "" } }).catch(() => null);
          return x && x.ok ? x : null;
        }, 8000);
        if (!nr) throw new RunError("reveal-failed", "Couldn't find exactly one new key row after the mint", where);
      }
      if (step.reveal) {
        // Only now (after the mint) and only inside the dialog the mint opened, or the new row (revealKey).
        let lastRv = null; // keep the engine's refusal reason (it names the dialog's controls) across retries
        const rv = await retry(async () => {
          const x = await inPage(tab.id, revealKey, step.reveal).catch(() => null);
          if (x && x.ok) return x;
          lastRv = x;
          return null;
        }, 8000);
        if (!rv) throw new RunError("reveal-failed", `Couldn't click the reveal control in the new key's ${rowScope ? "row" : "dialog"}${lastRv && lastRv.why ? `: ${lastRv.why}` : ""}`, where);
        await sleep(600);
      }
      const rk = { ...step, label: typeof opts.label === "string" ? opts.label : "", from: fromResponse ? "response" : "dom", nonce, baseline: preMint || [], keyRegex: opts.keyRegex || null, shortKeyMin: KRI.shortKeyRegexMin(opts.keyRegex) || 0, rowScope, prompted: takePromptCapture(tab.id) };
      delete rk.reveal;
      let key;
      if (parts) ({ key, idPart } = await readTwoPart(tab.id, parts, rk, idsBefore, where));
      else key = await retry(() => inPage(tab.id, readKey, rk), 15000);
      if (fromResponse) await inPage(tab.id, armNetHook, { nonce, disarm: true }).catch(() => {});
      if (!key) {
        throw await noKeyError(tab.id, where);
      }
      found = key;
      tracePage(tr, "key-revealed");
      if (!(recipe.account && recipe.account.page)) account = await inPage(tab.id, pageAccount, recipe.account || null).catch(() => null);
    }
  }
  if (!found) throw new RunError("bad-recipe", "Recipe has no readKey step");
  const checkVars = await readCheckVarsIn(tab.id, recipe);
  // before the "after" picture may open keysPage: is our new key's row on the page the run ended on?
  const rehearsal = await rehearseRow(tab.id, opts.label, domains);
  // "After" picture: the row that wasn't there before (on the same page) is the key we just made.
  const after = await afterRowsOrList(tab.id, befores, mintPage, recipe, domains);
  const newRows = after ? (existingKeyRun(recipe) ? existingRowOf(after.rows) : newRowsOf(after.prev, after.rows)) : [];
  // The page the new row was seen on (a keys list under per-account ids, /<org>/<project>/api/keys): the helper
  // keeps it with the row (on the recipe's domains, no query) so a revoke opens the same list.
  const listUrl = after ? await chrome.tabs.get(tab.id).then((x) => x.url).catch(() => null) : null;
  if (!account) account = await readAccount(tab.id, recipe).catch(() => null);
  if (!account) account = await profileEmail(); // the Chrome profile's own signed-in identity, never a page's address
  // Every masked display on the page afterwards (not secrets: the site shows them), so the helper can
  // tell whether our row's display is unique when the site has no non-key-like row ID.
  const rowDisplays = after ? after.rows.map((r) => r.display).filter(Boolean) : [];
  // Tab hygiene (native): a successful run closes its own job tab — the recipe's tidy-up step already
  // dismissed the reveal and the key is stored. A failed run keeps the tab: the CLI's "finish by hand"
  // message points the human at it.
  jobTabs.delete(tab.id);
  leavingTab(tab.id);
  await chrome.tabs.remove(tab.id).catch(() => {});
  return { key: found, ...(idPart ? { idPart } : {}), ...(checkVars ? { checkVars } : {}), account, newRows, sawBefore: !!after, rowDisplays, listUrl, ...(rehearsal ? { rehearsal } : {}), signin: opts.signinLog || [] };
}

// ---------- ENGINE 6: recipe format v2 ----------
// A targeting step = KR6.v2Locate in the extension's ISOLATED world (selector alternatives in order; aria/ by the
// accessible name and role that snapshotPage computes) marks the element, then the v1 doStep acts on the mark in
// the page (MAIN world), so cookie banners, native confirms and the key baseline work exactly as in v1.
async function inIsolated(tabId, func, arg) {
  const [has] = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: () => typeof snapshotPage === "function" });
  if (!(has && has.result)) await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", files: ["snapshot.js"] });
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func, args: [arg ?? null] });
  if (res && res.error) throw new Error(String(res.error.message || res.error));
  return res && res.result;
}
// readKey found nothing after the mint: the error that reaches the agent is a fixed sentence and the tab's host only
// (CLAUDE.md: run errors carry a fixed kind, step index and action, never page text). What the page showed (masked by
// describePage) goes to this service worker's own console for a human debugging in chrome://extensions, never into
// the error, a job result or the helper. Nothing the page sets (window globals) is read.
async function noKeyError(tabId, where) {
  const now = await chrome.tabs.get(tabId).catch(() => null);
  const host = (now && KR6.hostOf(now.url)) || null;
  try {
    const page = await inPage(tabId, describePage);
    console.debug("Keystand (local only): no key appeared; the page showed (masked):", page);
  } catch (_) { /* the tab is gone */ }
  return new RunError("no-key", `Flow ran but no key appeared after the create click${host ? ` (the tab was on ${host})` : ""}`, where);
}
const newMark = () => "k" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);

async function actV2(tabId, op, label, extra = {}) {
  const mark = newMark();
  const loc = await inIsolated(tabId, KR6.v2Locate, KR6.locateArgs(op, mark));
  if (!loc || !loc.ok) return loc && loc.why === "bad textRe" ? { why: "bad textRe" } : null;
  try {
    if (op.action === "hover") return await inPage(tabId, KR6.pageEvent, { kind: "hover", mark });
    // no answer from doStep (it threw, or the page navigated or froze): it may have clicked (mintClickOnce)
    return (await inPage(tabId, doStep, KR6.doStepFor(op, mark, label, extra)).catch(() => null)) || { ok: false, uncertain: true };
  } finally {
    inPage(tabId, KR6.clearMark, mark).catch(() => {});
  }
}

// ---- the keystand.gmailCode step (email verification codes and confirmation links; see replay.ts) ----
// Reads the profile's own inbox for the newest matching message. want "code" -> returns the extracted
// code; want "link" -> opens the confirmation link (https, only on the hosts the recipe allows) in the
// run's own tab and returns it. Either way it never types anything and never returns a message body.
// The Gmail tab's in-page reads run in the extension's ISOLATED world: the same DOM, but none of the page's own
// script globals (a wrapped prototype or a planted function can't see or change what Keystand reads there).
async function inGmail(tabId, func, arg) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func, args: [arg ?? null] });
  if (res && res.error) throw new Error(String(res.error.message || res.error));
  return res && res.result;
}

// A code found without a named sender is typed only into a page on the sender's own domain: otherwise a page could
// have another service email a code and collect it.
function codeFitsPage(sender, pageUrl) {
  try {
    const h = new URL(pageUrl).hostname;
    if (MULTI_TENANT.some((m) => h.endsWith("." + m))) return false; // anyone's page on a shared platform
    return !!sender && baseDomain(h) === baseDomain(String(sender).split("@").pop());
  } catch (_) { return false; }
}

// A recipe names its sender, but a recipe is not a reason to read another service's code: the message must come from
// one of the recipe's own domains.
function codeFitsRecipe(email, domains) {
  const d = String(email || "").toLowerCase().split("@").pop();
  return !!d && (domains || []).some((x) => baseDomain(x) === baseDomain(d));
}

// The open conversation is checked again before anything in it is read: its newest message must be from the sender.
// An unread sender fails CLOSED (security review 2026-12-21 M7): false = not yet (nothing is read this time).
async function refuseOtherSender(tabId, from, where) {
  const who = await inGmail(tabId, KR6.gmailOpenedSender).catch(() => null);
  if (!who) return false;
  if (!from || !KR6.senderMatches(who, from)) {
    throw new RunError("no-email", "The opened message is from someone else; nothing was read", where);
  }
  return true;
}

async function gmailFetch(op, where = {}, intoTab = null) {
  await needConsent();
  // the person's own switches decide, not the consent alone (security review 2026-12-21 H3; the Playwright runner builds
  // its reader only when policy.email_codes is on): a code needs email_codes, a link needs magic_links. No policy = off.
  const pol = op && op.policy && typeof op.policy === "object" ? op.policy : {};
  if (op.want === "link" ? pol.magic_links !== true : pol.email_codes !== true) {
    throw new RunError("mail-closed", `Your settings keep mail closed (${op.want === "link" ? "magic_links" : "email_codes"}): nothing was read`, where);
  }
  const { tab, u } = await gmailOwnTab((n) => KR6.gmailSearchUrl({ from: op.from, sinceMinutes: op.since, u: n }));
  try {
    if (u == null) throw new RunError("needs-login", "Gmail here is not this Chrome profile's own account (or is signed out): nothing was read", where);
    const deadline = Date.now() + Math.min(Number(op.timeout) || 25000, 60000);
    let res = null;
    while (Date.now() < deadline) {
      await sleep(1200);
      const t = await chrome.tabs.get(tab.id).catch(() => null);
      if (!t) break;
      if (/accounts\.google\.(com|co\.[a-z]{2})/.test(t.url || "")) {
        throw new RunError("needs-login", `This Chrome profile isn't signed in to Gmail${op.u ? ` (account ${op.u})` : ""}: sign in once, by hand`, where);
      }
      res = await inGmail(tab.id, KR6.gmailSearchRows).catch(() => null);
      if (res && res.rows && res.rows.length) break;
    }
    if (res && res.signedIn === false) {
      throw new RunError("needs-login", "Gmail is showing a sign-in page: this profile isn't signed in", where);
    }
    const rows = (res && res.rows) || [];
    const from = String(op.from || "").toLowerCase();
    // counts only: the search page's title and text never go into an error (it names the account and the mail)
    const seen = res ? `${rows.length} row(s) in the search` : "the search page never produced a row list";
    if (!rows.length) {
      throw new RunError("no-email", `No message in the inbox${op.from ? ` from "${op.from}"` : ""} in the last ${op.since || 15} min (${seen})`, where);
    }
    // the newest row from the sender, inside the window (never an older one, never anyone else's)
    // as strict as the Playwright runner (tests/deno/mail_drift_test.ts): dated rows only, none older than the request
    // (op.after), every participant the sender, and two matching senders are ambiguous
    const pick = KR6.pickGmailRow(rows, { from, sinceMinutes: op.since, after: typeof op.after === "number" ? op.after : null });
    if (pick < 0) {
      throw new RunError("no-email", `No message${op.from ? ` from "${op.from}"` : ""} in the last ${op.since || 15} min among ${rows.length} recent row(s)`, where);
    }
    const row = rows[pick];
    if (op.want !== "link" && op.domains && row.email && !codeFitsRecipe(row.email, op.domains)) {
      throw new RunError("no-email", "The message is from a domain that isn't this site's; nothing was read", where);
    }
    if (op.want === "link") { // confirmation link: open the conversation, choose from the real hrefs
      const hosts = Array.isArray(op.hosts) && op.hosts.length ? op.hosts : null;
      const clicked = await inGmail(tab.id, KR6.gmailOpenRow, { thread: row.thread, email: row.email }).catch(() => false);
      if (!clicked && !(row.thread && await inGmail(tab.id, KR6.gmailOpenThread, row.thread).catch(() => false))) {
        throw new RunError("no-email", "The sign-in message moved before it could be opened; nothing was read", where);
      }
      let hrefs = null;
      for (let i = 0; i < 6 && !hrefs; i++) {
        await sleep(900);
        if (!(await refuseOtherSender(tab.id, from, where))) continue;
        const ls = await inGmail(tab.id, KR6.gmailLinks).catch(() => null);
        if (ls && ls.length) hrefs = ls;
      }
      const link = KR6.pickGmailLink(hrefs || [], hosts);
      if (!link) {
        throw new RunError("no-link", hosts
          ? `The message${row.email ? ` from ${row.email}` : ""} has no link on the allowed hosts (${hosts.join(", ")})`
          : "The message has no confirmation-looking link", where);
      }
      if (intoTab == null) throw new RunError("refused", "an emailed link is opened only inside a recipe run", where);
      await chrome.tabs.update(intoTab, { url: link, active: true });
      await sleep(300);
      await waitLoaded(intoTab);
      return { link, from: row.email || null };
    }
    let code = KR6.extractGmailCode(row.text);
    if (!code) { // not in the list preview: open THAT conversation and read its newest message's body
      // The body text stays in this function: only the extracted code leaves it (never logged, never returned).
      await inGmail(tab.id, KR6.gmailOpenRow, { thread: row.thread, email: row.email }).catch(() => {});
      let expanded = false;
      for (let i = 0; i < 10 && !code; i++) {
        await sleep(900);
        const t = await chrome.tabs.get(tab.id).catch(() => null);
        if (!t || !/^https:\/\/mail\.google\.com\//.test(t.url || "")) break; // left Gmail: read nothing more
        // the body is read only once the newest message's sender is read and is the sender (fails closed); an unread
        // sender still lets the steps below open or expand that message (they read nothing)
        const body = (await refuseOtherSender(tab.id, from, where)) ? await inGmail(tab.id, KR6.gmailBodyText).catch(() => null) : null;
        if (body) { code = KR6.extractGmailCode(body); continue; } // no code yet: it may still be loading
        // The row click didn't open it: the same conversation by its thread id (no click at all).
        if (i === 2 && row.thread) await inGmail(tab.id, KR6.gmailOpenThread, row.thread).catch(() => {});
        // Open, but its newest message is collapsed: expand that one message, once.
        if (i >= 3 && !expanded) expanded = !!(await inGmail(tab.id, KR6.gmailExpandNewest).catch(() => false));
      }
    }
    return { code: code || null, from: row.email || null };
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
    if (intoTab != null && op.want !== "link") chrome.tabs.update(intoTab, { active: true }).catch(() => {});
  }
}

// ---- revoke.emailConfirm (engine 21; decided 2026-12-19, docs/invariants.md "Revoke: emailed confirmation") ----
// After our one delete press, the one confirmation the site emails to finish it, read as narrowly as a sign-in code and
// with the same strict row rules as the get side (KR6.pickGmailRow: dated rows only, none older than the press, every
// participant the recipe's sender, two senders = nothing): only mail from spec.from (on the recipe's domains), newer than
// the press, matching spec.subjectRe when it names one. A code comes back for the caller to type into the dialog our
// press opened; a link only when it is the one https link on the recipe's domains (KR6.revokeLinkOk). Each is used once,
// in memory, and never logged, returned further or put in a reason (reasons are fixed words). The person's settings
// decide: email_codes for a code, magic_links for a link (mail.codes / mail.links from the helper), and the consent.
async function revokeMailFetch(spec, domains, pressedAt, mail) {
  const kind = spec.kind;
  if (!(await consented())) return { reason: "mail-closed" };
  if (kind === "code" ? !(mail && mail.codes === true) : !(mail && mail.links === true)) return { reason: "mail-closed" };
  if (!Number.isFinite(pressedAt) || pressedAt <= 0) return { reason: "no-start" };
  const from = String(spec.from || "").toLowerCase();
  const since = KR6.EMAIL_CONFIRM_SINCE_MIN;
  const { tab, u } = await gmailOwnTab((n) => KR6.gmailSearchUrl({ from, sinceMinutes: since, u: n }));
  try {
    if (u == null) return { reason: "wrong-account" };
    const onGmail = async () => {
      const t = await chrome.tabs.get(tab.id).catch(() => null);
      return !!(t && (!t.url || t.url === "about:blank" || /^https:\/\/mail\.google\.com\//.test(t.url)));
    };
    const looked = new Set();
    let last = "no-email";
    // the bounded wait: about two minutes, the search reloaded now and then (Gmail's list doesn't always refresh itself)
    for (let i = 0; i < 80; i++) {
      await sleep(1500);
      if (!(await onGmail())) return { reason: "gmail-signed-out" };
      if (i % 10 === 9) { await chrome.tabs.reload(tab.id).catch(() => {}); continue; }
      const res = await inGmail(tab.id, KR6.gmailSearchRows).catch(() => null);
      if (res && res.signedIn === false && !(res.rows || []).length) return { reason: "gmail-signed-out" };
      const all = (res && res.rows) || [];
      // a named subject: only rows that carry it count (tools/pw_gmail.ts does the same)
      const rows = spec.subjectRe ? all.filter((r) => KR6.subjectOk(spec.subjectRe, r.subject)) : all;
      const pick = KR6.pickGmailRow(rows, { from, sinceMinutes: since, after: pressedAt });
      if (pick < 0) continue;
      const row = rows[pick];
      if (!codeFitsRecipe(row.email, domains)) return { reason: "wrong-sender" };
      const key = `${row.thread}|${row.at}`;
      if (looked.has(key)) continue;
      if (kind === "code") {
        let code = KR6.extractGmailCode(row.text);
        if (!code) {
          await inGmail(tab.id, KR6.gmailOpenRow, { thread: row.thread, email: row.email }).catch(() => {});
          for (let k = 0; k < 8 && !code; k++) {
            await sleep(900);
            if (!(await onGmail())) return { reason: "gmail-signed-out" };
            const who = await inGmail(tab.id, KR6.gmailOpenedSender).catch(() => null);
            if (!who) continue; // an unread sender: nothing read yet (fails closed)
            if (!KR6.senderMatches(who, from)) return { reason: "wrong-sender" };
            const body = await inGmail(tab.id, KR6.gmailBodyText).catch(() => null);
            if (body) code = KR6.extractGmailCode(body);
          }
        }
        if (code && /^[A-Za-z0-9]{4,10}$/.test(code)) return { code };
        looked.add(key);
        last = "no-code";
        await chrome.tabs.update(tab.id, { url: KR6.gmailSearchUrl({ from, sinceMinutes: since, u }) }).catch(() => {});
        continue;
      }
      // a link: open that one conversation, take its links, and accept exactly one on the recipe's domains
      const opened = await inGmail(tab.id, KR6.gmailOpenRow, { thread: row.thread, email: row.email }).catch(() => false);
      if (!opened) continue;
      let links = null;
      for (let k = 0; k < 6 && !(links && links.length); k++) {
        await sleep(900);
        if (!(await onGmail())) return { reason: "gmail-signed-out" };
        const who = await inGmail(tab.id, KR6.gmailOpenedSender).catch(() => null);
        if (!who) continue; // an unread sender: nothing read yet (fails closed)
        if (!KR6.senderMatches(who, from)) return { reason: "wrong-sender" };
        const r = await inSignIn(tab.id, null, signInGmailLinks).catch(() => null);
        if (Array.isArray(r) && r.length) links = r;
      }
      if (!links) { looked.add(key); last = "no-link"; await chrome.tabs.update(tab.id, { url: KR6.gmailSearchUrl({ from, sinceMinutes: since, u }) }).catch(() => {}); continue; }
      const got = signInMagicPick(links, domains);
      if (got && got.url && KR6.revokeLinkOk(got.url, domains)) return { url: got.url };
      return { reason: got && got.url ? "link-off-domain" : String((got && got.reason) || "no-link") };
    }
    return { reason: last };
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

async function runRecipeV2(site, recipe, opts, onMint) {
  const domains = recipeDomains(recipe);
  if (!onDomain(recipe.startUrl, domains)) throw new RunError("off-domain", "The recipe's start page isn't on its own domains", { step: -1, action: "start" });
  const tab = await chrome.tabs.create({ url: recipe.startUrl, active: true });
  if (opts.guard) await opts.guard.on(tab.id); // native prompts (docs/native-prompts.md)
  await trackJobTab(tab.id);
  bindKeyRe(tab.id, opts.keyRegex);
  // See runRecipeV1: a throttled (unfocused) window stalls the mint reveal's SPA timers.
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  const tr = opts.trace || null;
  traceBind(tr, tab.id);
  await waitLoaded(tab.id);
  await sleep(1200);
  await signInBeforeSteps(tab.id, recipe, opts, tr);
  const mintAt = KR6.mintIndexV2(recipe);
  const read = KR6.readOpV2(recipe);
  const fromResponse = read.from === "response" && onDomain(read.urlPrefix, domains);
  const nonce = crypto.randomUUID().replace(/-/g, "");
  let found = null, account = null, preMint = null, code = null, mintPage = null;
  let mailAfter = Date.now(); // emailed codes and links: mail must be newer than this (moves on after each read)
  const parts = KR6.keyPartsOf(recipe); // engine 20: a two-part key (null for every other recipe)
  let idPart = null, idsBefore = null;
  const befores = new Map(); // page -> the key list seen there before the mint
  const late = { late: false, acted: false }; // lateSignIn's state for this run
  for (let i = 0; i < recipe.steps.length; i++) {
    let op = KR6.stepOp(recipe.steps[i]);
    const where = { step: i, action: op.type || "?" };
    if (!found) checkStop(where); // the popup's Stop, never once the key is in hand
    if (tr) tr.steps++;
    if (op.kind === "refuse") throw new RunError("bad-recipe", `Step ${i} (${op.type}) isn't something Keystand runs`, where);
    if (found && !(op.kind === "act" && op.action === "click")) continue; // after the key: only tidy-up clicks
    if (op.kind === "skip") continue;
    if (op.kind === "gmailCode") { // fetch the emailed code (typed later via {code}) or open the emailed link
      if (!String(op.from || "").trim()) throw new RunError("bad-recipe", "This recipe reads an email without naming who sends it; nothing was read", where);
      // mail newer than the run's start, then than the last code read; the person's settings decide (email_codes, magic_links)
      let gop = { ...op, domains, after: mailAfter, policy: signInPolicy(opts.policy) };
      if (op.want === "link") { // an emailed link is opened only on the recipe's own domains
        const hosts = op.hosts && op.hosts.length ? op.hosts.filter((h) => domains.some((d) => h === d || (String(h).endsWith("." + d) && !multiTenant(d)))) : domains;
        if (!hosts.length) throw new RunError("off-domain", "This recipe would open an emailed link off its own domains; nothing was read", where);
        gop = { ...gop, hosts };
      }
      const g0 = Date.now();
      const out = await gmailFetch(gop, where, tab.id);
      mailAfter = g0; // a later code step wants mail newer than this one's request (as the Playwright runner)
      traceAdd(tr, "mailMs", Date.now() - g0);
      if (op.want === "link") { // the link may bounce through a mailer before it lands on the site
        const ok = await retry(async () => {
          const t = await chrome.tabs.get(tab.id).catch(() => null);
          return t && onDomain(t.url, domains) ? { ok: true } : null;
        }, 10000);
        if (!ok) {
          const t = await chrome.tabs.get(tab.id).catch(() => null);
          throw new RunError("off-domain", `The emailed link left us on ${(t && KR6.hostOf(t.url)) || "an unexpected page"}; the recipe's hosts may need it`, where);
        }
      } else if (!out.code) {
        throw new RunError("no-code", `Found the message${out.from ? ` from ${out.from}` : ""} but no verification code in it`, where);
      }
      if (out.code) code = out.code;
      continue;
    }
    if (op.kind === "goto") {
      if (!onDomain(op.url, domains)) throw new RunError("off-domain", `Step ${i} would leave the recipe's domains`, where);
      refuseIfStuck(tab.id);
      leavingTab(tab.id);
      await chrome.tabs.update(tab.id, { url: op.url });
      await sleep(300);
      await waitLoaded(tab.id);
    } else if (op.kind === "checkPerms") {
      await waitIfReauth(tab.id, recipe, where);
      await applyPerms(tab.id, recipe, op.scope, opts.perms, where, mintAt);
      await sleep(300);
    } else if (op.kind === "wait") {
      const ok = await retry(async () => { const r = await inIsolated(tab.id, KR6.v2Locate, { selectors: op.selectors, mark: newMark() }); return r && r.ok ? r : null; }, Math.min(op.timeout || 10000, 30000));
      if (!ok) throw new RunError("step-failed", `Step ${i}: what it waits for never appeared`, where);
    } else if (op.kind === "key") {
      await inPage(tab.id, KR6.pageEvent, { kind: "key", key: op.key, type: op.type }).catch(() => null);
    } else if (op.kind === "act") {
      if (!found) await waitIfReauth(tab.id, recipe, where);
      const ds = await domainState(tab.id, recipe);
      if (ds === "login") throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
      if (ds === "off") {
        if (found) break;
        throw new RunError("off-domain", `The page left the recipe's domains before step ${i}; stopped`, where);
      }
      if (!found && (mintAt < 0 || i <= mintAt)) { // the "before" pictures: per page, the latest key list seen up to the mint (noteBefore); an empty list counts (first key on the account)
        const page = await noteBefore(tab.id, befores, i === mintAt);
        if (i === mintAt) mintPage = page;
      }
      if (i === mintAt && fromResponse) {
        await inPage(tab.id, armNetHook, { nonce, urlPrefix: read.urlPrefix, prefix: read.prefix || "", ttl: 180000 }).catch(() => false);
      }
      if (i === mintAt && !fromResponse && keyWatchable(read)) await inPage(tab.id, armKeyWatch, { nonce, selector: read.selector, prefix: read.prefix }).catch(() => false);
      if (i === mintAt) {
        tracePage(tr, "keys-page");
        preMint = await inPage(tab.id, markPreMint, { prefix: read.prefix || "", keyRegex: opts.keyRegex || null, shortKeyMin: KRI.shortKeyRegexMin(opts.keyRegex) || 0 }).catch(() => null); // as runRecipe
        idsBefore = await partsBefore(tab.id, parts);
        onMint();
      }
      if (op.kind === "act" && typeof op.value === "string" && op.value.includes("{code}")) {
        if (!code) throw new RunError("no-code", `Step ${i} types {code} but no keystand.gmailCode step ran before it`, where);
        op = { ...op, value: KR6.substituteCode(op.value, code) };
      }
      const act = () => actV2(tab.id, op, opts.label != null ? opts.label : null);
      const cap = i === mintAt && op.capturePrompt === true ? armPromptCapture(tab.id, domains) : null; // as runRecipeV1
      const press = () => (i === mintAt ? armedMint(tab.id, regenerateNative(recipe), () => mintClickOnce(act, where)).finally(() => disarmPromptCapture(cap)) : retry(act, optionalStep(op, i, mintAt, found) ? OPTIONAL_WAIT_MS : 10000)); // as runRecipeV1
      let r;
      if (op.action === "click" && op.expect && !found) {
        const out = await clickUntil({
          click: press,
          present: () => inPage(tab.id, hasSelector, op.expect).catch(() => false),
          fingerprint: () => inPage(tab.id, pageFingerprint).catch(() => null),
          sleep, mints: i === mintAt,
        });
        if (tr && out.clicks > 1) tr.retries += out.clicks - 1;
        if (!out.ok && out.clicks) throw new RunError("expect-missing", `Clicked "${op.label}" (step ${i}) but what it should open never appeared`, where);
        r = out.ok ? out.result : null;
        if (r && i === mintAt) tracePage(tr, "create-dialog");
      } else {
        r = await press();
      }
      if (!r && found) break;
      if (!r && optionalStep(op, i, mintAt, found)) { noteTab(tab.id, "optional-skipped"); continue; } // engine 13, as runRecipeV1
      if (!r && await lateSignIn(tab.id, recipe, opts, tr, late, i, mintAt, found)) { i = -1; continue; }
      if (!r) throw await stepFailed(tab.id, recipe, i, mintAt, `${op.action} "${op.label}"`, where);
      late.acted = true;
      await sleep(700);
      await waitLoaded(tab.id);
      const t = await chrome.tabs.get(tab.id);
      if (onLoginPage(t.url, recipe)) throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
      if (!found) await waitIfReauth(tab.id, recipe, where);
    } else if (op.kind === "readKey") {
      // readKey.reveal (engine 7), as runRecipeV1: the new row first (scope "row"), then the show/copy control, only
      // now (after the mint) and only inside the dialog the mint opened or that row
      const rowScope = !!(op.reveal && op.reveal.scope === "row");
      if (rowScope) {
        const nr = await retry(async () => {
          const t = await chrome.tabs.get(tab.id).catch(() => null);
          const prev = beforeFor(befores, listPageOf(t && t.url), mintPage);
          const x = await inPage(tab.id, listKeyRows, { newRow: { before: prev || [], label: opts.label || "" } }).catch(() => null);
          return x && x.ok ? x : null;
        }, 8000);
        if (!nr) throw new RunError("reveal-failed", "Couldn't find exactly one new key row after the mint", where);
      }
      if (op.reveal) {
        let lastRv = null;
        const rv = await retry(async () => {
          const x = await inPage(tab.id, revealKey, op.reveal).catch(() => null);
          if (x && x.ok) return x;
          lastRv = x;
          return null;
        }, 8000);
        if (!rv) throw new RunError("reveal-failed", `Couldn't click the reveal control in the new key's ${rowScope ? "row" : "dialog"}${lastRv && lastRv.why ? `: ${lastRv.why}` : ""}`, where);
        await sleep(600);
      }
      const rk = { action: "readKey", prefix: op.prefix, selector: op.selector, from: fromResponse ? "response" : "dom", nonce, baseline: preMint || [], keyRegex: opts.keyRegex || null, shortKeyMin: KRI.shortKeyRegexMin(opts.keyRegex) || 0, rowScope, existing: op.existing === true, prompted: takePromptCapture(tab.id) };
      let key;
      if (parts) ({ key, idPart } = await readTwoPart(tab.id, parts, rk, idsBefore, where));
      else key = await retry(() => inPage(tab.id, readKey, rk), 15000);
      if (fromResponse) await inPage(tab.id, armNetHook, { nonce, disarm: true }).catch(() => {});
      if (!key) {
        throw await noKeyError(tab.id, where);
      }
      // §5.7: the candidate must be key-shaped, carry the recipe's prefix and match the brief's format (opts.keyRegex)
      // a two-part key's secret may be base64 (Mux): for such a recipe only, that shape is a key too (as the helper)
      const bad0 = KRI.keyProblem(key, { prefix: op.prefix || null, regex: opts.keyRegex || null });
      const bad = bad0 && parts && KR6.base64SecretOk(key) ? null : bad0;
      if (bad) throw new RunError("key-rejected", `The key read after the mint was refused (${bad}); nothing was stored`, where);
      found = key;
      tracePage(tr, "key-revealed");
      if (!(recipe.account && recipe.account.page)) account = await inPage(tab.id, pageAccount, recipe.account || null).catch(() => null);
    }
  }
  if (!found) throw new RunError("bad-recipe", "Recipe has no keystand.readKey step");
  const checkVars = await readCheckVarsIn(tab.id, recipe);
  // before the "after" picture may open keysPage: is our new key's row on the page the run ended on?
  const rehearsal = await rehearseRow(tab.id, opts.label, domains);
  // "After" picture: the row that wasn't there before (on the same page) is the key we just made.
  const after = await afterRowsOrList(tab.id, befores, mintPage, recipe, domains);
  const newRows = after ? (existingKeyRun(recipe) ? existingRowOf(after.rows) : newRowsOf(after.prev, after.rows)) : [];
  // The page the new row was seen on (a keys list under per-account ids, /<org>/<project>/api/keys): the helper
  // keeps it with the row (on the recipe's domains, no query) so a revoke opens the same list.
  const listUrl = after ? await chrome.tabs.get(tab.id).then((x) => x.url).catch(() => null) : null;
  if (!account) account = await readAccount(tab.id, recipe).catch(() => null);
  if (!account) account = await profileEmail(); // the Chrome profile's own signed-in identity, never a page's address
  const rowDisplays = after ? after.rows.map((r) => r.display).filter(Boolean) : [];
  // Tab hygiene (native): a successful run closes its own job tab — the recipe's tidy-up step already
  // dismissed the reveal and the key is stored. A failed run keeps the tab: the CLI's "finish by hand"
  // message points the human at it.
  jobTabs.delete(tab.id);
  leavingTab(tab.id);
  await chrome.tabs.remove(tab.id).catch(() => {});
  return { key: found, ...(idPart ? { idPart } : {}), ...(checkVars ? { checkVars } : {}), account, newRows, sawBefore: !!after, rowDisplays, listUrl, ...(rehearsal ? { rehearsal } : {}), signin: opts.signinLog || [] };
}

// Canary for v2 (keystand recipe test): replay up to, not including, the mint click (located, not clicked).
async function canaryV2(tabId, recipe, o = {}) {
  const report = { site: recipe.site, format: "v2", steps: [], status: "ok" };
  const domains = recipeDomains(recipe);
  if (!onDomain(recipe.startUrl, domains)) return { ...report, status: "broken", reason: "off-domain start page" };
  await chrome.tabs.update(tabId, { url: recipe.startUrl, active: true });
  await sleep(400);
  await waitLoaded(tabId);
  await sleep(1200);
  if (await isLoginPage(tabId, recipe)) return { ...report, status: "needs-login" };
  const mintAt = KR6.mintIndexV2(recipe);
  if (mintAt < 0) return { ...report, status: "broken", reason: "recipe has no keystand.mint step" };
  for (let i = 0; i <= mintAt; i++) {
    const op = KR6.stepOp(recipe.steps[i]);
    if (op.kind === "refuse") { report.status = "broken"; report.failedAt = i; report.reason = `unsupported step ${op.type}`; break; }
    if (op.kind === "skip" || op.kind === "key") continue;
    const ds = op.kind === "goto" ? (onDomain(op.url, domains) ? "ok" : "off") : await domainState(tabId, recipe);
    if (ds === "login") { report.status = "needs-login"; break; }
    if (ds === "off") { report.status = "broken"; report.failedAt = i; report.reason = "off-domain"; break; }
    if (op.kind === "goto") {
      await chrome.tabs.update(tabId, { url: op.url });
      await sleep(300);
      await waitLoaded(tabId);
      report.steps.push({ i, type: op.type, ok: true });
      continue;
    }
    if (op.kind === "checkPerms") { // ticks the default perms (harmless: nothing is created before the mint)
      const ok = await applyPerms(tabId, recipe, op.scope, null, { step: i, action: op.type }, mintAt).catch(() => null);
      report.steps.push({ i, type: op.type, ok: !!ok });
      if (!ok) { report.status = "broken"; report.failedAt = i; break; }
      continue;
    }
    if (op.kind !== "act") continue;
    const dry = i === mintAt;
    const r = dry
      ? await retry(async () => { const l = await inIsolated(tabId, KR6.v2Locate, KR6.locateArgs(op, newMark())); return l && l.ok ? l : null; }, 10000)
      : await retry(() => actV2(tabId, op, "keystand-canary"), 10000);
    report.steps.push({ i, type: op.type, target: op.label, ok: !!r, ...(r && r.alt != null ? { alt: r.alt } : {}), ...(dry ? { mints: true, clicked: false } : {}) });
    if (!r) {
      if (await isLoginPage(tabId, recipe)) { report.status = "needs-login"; break; }
      if (o.heal && KR6.healable(i, mintAt, op)) {
        // Phase 3 heal: every selector of step i failed. Stop BEFORE it (nothing clicked; never past the mint) and
        // hand back a fresh masked snapshot; the agent picks the element by ref (keystand heal apply <ref>).
        report.steps.pop();
        const [snap] = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: snapshotPage, args: [{ showValues: [] }] });
        return { ...report, status: "heal", step: i, action: op.type, mint: i === mintAt, snapshot: snap && snap.result ? { ...snap.result, hidden: await hiddenProbe(tabId) } : null };
      }
      report.status = "broken"; report.failedAt = i; break;
    }
    if (!dry) { await sleep(700); await waitLoaded(tabId); }
  }
  let cleanup = "left page";
  for (const text of ["Cancel", "Close"]) {
    const c = await inPage(tabId, doStep, { action: "click", text }).catch(() => null);
    if (c && c.ok) { cleanup = `clicked ${text}`; break; }
  }
  report.cleanup = cleanup;
  if (recipe.keysPage) {
    await chrome.tabs.update(tabId, { url: recipe.keysPage });
    await sleep(400);
    await waitLoaded(tabId);
    const rows = await stableRows(tabId, 8000);
    report.keyRows = rows ? rows.length : 0;
  }
  return report;
}

// Which account is signed in. recipe.account may name a page that shows it ({page}) or a whoami endpoint ({url, field}).
async function readAccount(tabId, recipe) {
  const spec = recipe.account || null;
  if (spec && spec.page) {
    await chrome.tabs.update(tabId, { url: spec.page });
    await sleep(400);
    await waitLoaded(tabId);
    const r = await retry(async () => { const a = await inPage(tabId, pageAccount, { page: spec.page }); return a ? { ok: true, a } : null; }, 6000);
    return r ? r.a : null;
  }
  return inPage(tabId, pageAccount, spec).catch(() => null);
}

// Profile scan: is this Chrome profile signed in to the recipe's site, and as whom? Creates nothing and
// clicks nothing. Cookie first (presence only, no tab), else one background tab on the keys page.
// The tab is always closed, and the whole check stops after `timeout` ms.
async function probeSite(recipe, timeout = 30000) {
  const domains = recipeDomains(recipe);
  const url = recipe.keysPage || recipe.startUrl;
  if (!url || !onDomain(url, domains)) return { state: "unknown", why: "off-domain" };
  if (sensitiveHost(url)) return { state: "unknown", why: "sensitive-host" };
  const patterns = recipe.loginPatterns || DEFAULT_LOGIN;
  let tabId = null, cancelled = false, timer;
  const work = async () => {
    const cookie = await sessionCookiePresent(recipe);
    const needTab = cookie === null || (cookie === true && !!recipe.account);
    let sig = { cookie, decisive: !!recipe.keysPage };
    if (cookie !== false && needTab) {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;
      if (cancelled) return null;
      await waitLoaded(tab.id, 15000);
      await sleep(1200); // SPA login walls render after load
      const t = await chrome.tabs.get(tab.id);
      const urlLogin = matchesLogin(t.url, patterns);
      const onSite = onDomain(t.url, domains);
      const domLogin = !urlLogin && onSite ? !!(await inPage(tab.id, looksLikeLogin).catch(() => false)) : false;
      const blank = !urlLogin && onSite ? !(await inPage(tab.id, () => ((document.body && document.body.innerText) || "").trim().length).catch(() => 1)) : false;
      sig = { ...sig, urlLogin, onSite, domLogin, blank };
    }
    const state = classifyProbe(sig);
    let account = null;
    if (state === "signed-in" && recipe.account && tabId != null && !cancelled) {
      account = await readAccount(tabId, recipe).catch(() => null);
      if (typeof account !== "string" || account.length > 200) account = null;
    }
    return { state, account, how: cookie !== null ? "cookie" : "page" };
  };
  try {
    const out = await Promise.race([work(), new Promise((res) => { timer = setTimeout(() => res(null), timeout); })]);
    return out || { state: "unknown", why: "timeout" };
  } finally {
    cancelled = true;
    clearTimeout(timer);
    if (tabId != null) chrome.tabs.remove(tabId).catch(() => {});
  }
}

// Key tables often render row by row after load. Wait until the list is non-empty and its size
// hasn't changed for a moment, so "exactly one row matches" isn't judged on a half-drawn table.
async function stableRows(tabId, timeout, opts) {
  const t0 = Date.now();
  let last = null, same = 0, firstSeen = 0;
  while (Date.now() - t0 < timeout) {
    const r = await inPage(tabId, listKeyRows, opts).catch(() => null);
    const n = r && r.length ? r.length : 0;
    if (n && !firstSeen) firstSeen = Date.now();
    // Tables often paint a first row (or a skeleton) before the rest: need the count steady for ~2 s
    // and at least 2.5 s since the first row appeared.
    if (n && last === n) { if (++same >= 4 && Date.now() - firstSeen >= 2500) return r; } else same = 0;
    last = n;
    await sleep(500);
  }
  return last ? await inPage(tabId, listKeyRows, opts).catch(() => null) : null;
}

// Drive rowclick: a button in the one row the id names. The id is first an attribute id (the site key ID); when no row
// carries it that way and the agent gave the key's name, the same id shown as text (a row's textIds, Cartesia/fal)
// pins the row instead, under listKeyRows' textId rules: exactly one row shows it, and our name is in that row and in
// no other. Nothing is clicked unless exactly one row matches.
async function rowClickJob(tabId, w) {
  const { name, ...rest } = w;
  const nm = typeof name === "string" && name.trim() ? name : null;
  const r = await inPage(tabId, listKeyRows, { click: { ...rest, ...(nm ? { name: nm } : {}) } });
  if (r && r.clicked) return r;
  if (!(rest.siteKeyId && r && r.reason === "0 rows match")) return r;
  if (!nm) return { ...r, reason: "0 rows carry that id; if the row shows it as text, give the key's name (--name)" };
  const { siteKeyId, display, rowText, ...more } = rest;
  return inPage(tabId, listKeyRows, { click: { ...more, textId: siteKeyId, name: nm } });
}

// The rows of `cur` (listKeyRows) that aren't in `prev`. Only an id carried by one row of `cur` identifies it: an id
// on several rows (Webshare: data-testid=paginated-list-table-row on every row) says nothing about which row it is.
// A row's text with what changes on its own between two looks taken out (relative times: "Created 2 minutes ago",
// "Last used just now"), so an old row whose clock ticked isn't taken for a new one (2026-12-08: every old row looked
// new, so no row could be pinned). Same rule as listKeyRows' newRow (engine.js).
const ROW_VOLATILE = /\b(?:just now|right now|(?:about |almost |over |less than )?(?:a few|an?|one|\d+)\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|mos|months?|y|yrs?|years?)\s+ago)\b/gi;
const rowStable = (t) => String(t || "").replace(ROW_VOLATILE, "~");
// Engine 13, step.optional: a new account's first-time setup step (its "create an organization" or project page), run
// when its control is there and skipped when it isn't (an account that already did it). Only before the mint and never
// the mint itself (lint refuses both; checked again here), so a skip can never stand in for, or repeat, a create click.
const OPTIONAL_WAIT_MS = 5000;
function optionalStep(step, i, mintAt, found) {
  return !!step && step.optional === true && step.mints !== true && !found && mintAt >= 0 && i < mintAt;
}

function newRowsOf(prev, cur) {
  const own = (y) => (y.ids || []).filter((i) => !i.includes("[KEY-LIKE") && !/^reactKey=\d+(?:_|$)/.test(i) && !/^(?:data-(?:state|color|variant|size|theme|side|align|orientation|disabled|selected|checked|highlighted|active|open|testid|test-id|test|cy|qa|component|element|part|scope|slot|index)|aria-[\p{L}\p{N}_-]+|class|style|role|type|tabindex)=/iu.test(i) && cur.filter((o) => (o.ids || []).includes(i)).length === 1);
  const same = (x, y) => own(y).some((i) => (x.ids || []).includes(i)) || (x.display === y.display && rowStable(x.text) === rowStable(y.text))
    // the site's own id shown as text (tokens only one row shows: listKeyRows textIds) is the same row's
    || (y.textIds || []).some((t) => (x.textIds || []).includes(t));
  return cur.filter((y) => !prev.some((x) => same(x, y)));
}

// readKey.existing (engine 10): the run read a key that was already there, so no row is new. When the page lists exactly one
// row (a one-key site), that row is the key's own (the key came out of an element of the keys list): the helper records it
// as that key's row (siteRecord, by the site's key id) so a revoke can find it later. More or fewer rows: none.
function existingKeyRun(recipe) {
  const st = (recipe && Array.isArray(recipe.steps)) ? recipe.steps : [];
  return st.some((s) => s && ((s.action === "readKey" && s.existing === true) ||
    (s.type === "customStep" && /readKey$/.test(String(s.name || "")) && s.parameters && s.parameters.existing === true)));
}
function existingRowOf(rows) { return Array.isArray(rows) && rows.length === 1 ? rows : []; }

// The page a key list was seen on: origin and path (and a "#/route" for hash-routed apps), no query, no trailing
// slash. A "before" list counts only for the same page as the "after" list (a multi-page flow: an overview page's
// usage table is not the keys list).
function listPageOf(url) {
  try {
    const u = new URL(String(url));
    const hash = u.hash.startsWith("#/") ? u.hash.split("?")[0] : "";
    return u.origin + (u.pathname.replace(/\/+$/, "") || "/") + hash;
  } catch (_) { return String(url || ""); }
}

// The "before" pictures of a run: for each page, the latest key list seen there up to the mint (never rows inside an
// open dialog: listKeyRows pageOnly). At the mint step the list gets a moment to finish drawing: an empty one waits
// up to 2.5 s for a single-page app to draw rows, a non-empty one until its count holds still.
async function noteBefore(tabId, befores, atMint) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  const page = listPageOf(t && t.url);
  let rows = await inPage(tabId, listKeyRows, { pageOnly: true }).catch(() => null);
  if (!Array.isArray(rows)) return page;
  if (atMint) {
    const t0 = Date.now();
    while (Date.now() - t0 < 2500) {
      await sleep(500);
      const r = await inPage(tabId, listKeyRows, { pageOnly: true }).catch(() => null);
      if (!Array.isArray(r)) break;
      const steady = rows.length > 0 && r.length === rows.length;
      rows = r;
      if (steady) break;
    }
  }
  if (rows.length || !befores.has(page)) befores.set(page, rows);
  return page;
}

// The "before" list for the page the "after" list is on: the same page, else (the app moved to a sub-path of the
// page the mint ran on, /keys -> /keys/abc) the mint page's. null when no list was seen there (nothing is pinned).
function beforeFor(befores, page, mintPage) {
  if (befores.has(page)) return befores.get(page);
  if (mintPage && befores.has(mintPage) && (page.startsWith(mintPage + "/") || mintPage.startsWith(page + "/"))) return befores.get(mintPage);
  return null;
}

// The after picture where the run ended, or else on the keys list: a site that creates on a page of its own
// (Axiom's /settings/api-tokens/new, Airtable's /create/tokens/new; Windows run 2026-12-15) ends the run on that page
// or the new token's own page, where no "before" list was seen, so no row was pinned and every revoke needed `match`.
// Then the recipe's keysPage opens in the same tab (on its domains; the key is already in hand, nothing is clicked)
// and the new row is looked for there, with time for a slow list to draw.
async function afterRowsOrList(tabId, befores, mintPage, recipe, domains) {
  const here = await afterRows(tabId, befores, mintPage);
  if (here || !recipe || typeof recipe.keysPage !== "string" || !onDomain(recipe.keysPage, domains)) return here;
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t || listPageOf(t.url) === listPageOf(recipe.keysPage)) return here;
  refuseIfStuck(tabId);
  leavingTab(tabId);
  await chrome.tabs.update(tabId, { url: recipe.keysPage }).catch(() => null);
  await sleep(300);
  await waitLoaded(tabId).catch(() => null);
  const now = await chrome.tabs.get(tabId).catch(() => null);
  if (!now || !onDomain(now.url, domains) || onLoginPage(now.url, recipe)) return null;
  return afterRows(tabId, befores, mintPage, 15000);
}

// The Playwright runner's rehearsal after a mint (src/playwright/run.ts rehearse, the same in-page finder
// src/playwright/row_finder_page.ts, bundled as KR6.findKeyRowInPage): is the row of the key just made, by its name, on
// the page the run ended on? {found, url} for the helper, which keeps the url as the list a revoke opens
// (sitekeys.ts listUrlOf: https, the recipe's domains, no query). Clicks nothing; looked at three times, 800 ms apart.
// Honeycomb's list is three clicks from its keysPage (the site's front door, which sends a team to an onboarding
// picker): without this the extension's revoke opened keysPage and said "Key list didn't load" (spot check 2026-12-21).
async function rehearseRow(tabId, label, domains) {
  if (typeof label !== "string" || label.length < 4 || !KR6.findKeyRowInPage) return null;
  let url = "";
  for (let i = 0; i < 3; i++) {
    url = await chrome.tabs.get(tabId).then((t) => String(t.url || "")).catch(() => "");
    if (!onDomain(url, domains)) return null;
    const r = await inPage(tabId, KR6.findKeyRowInPage, [label, {}]).catch(() => null);
    if (r && r.ok) return { found: true, url };
    if (i < 2) await sleep(800);
  }
  return { found: false, url };
}

// The "after" picture: the key list once a row that wasn't in the "before" list is on it and the list's size holds
// still. A list that grew, or one new row in a list of the same size (a capped or paged list that dropped its oldest
// row). {rows, prev, page} or null.
async function afterRows(tabId, befores, mintPage, timeout = 8000) {
  let prev = null, page = null;
  const got = await retry(async () => {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    page = listPageOf(t && t.url);
    prev = beforeFor(befores, page, mintPage);
    if (!prev) return null;
    const r = await inPage(tabId, listKeyRows, { pageOnly: true }).catch(() => null);
    if (!Array.isArray(r)) return null;
    const fresh = newRowsOf(prev, r);
    if (!fresh.length || !(r.length > prev.length || fresh.length === 1)) return null;
    await sleep(600);
    const r2 = await inPage(tabId, listKeyRows, { pageOnly: true }).catch(() => null);
    return Array.isArray(r2) && r2.length === r.length ? { ok: true, r: r2 } : null;
  }, timeout);
  return got ? { rows: got.r, prev, page } : null;
}

// While learning: how a revoke could find the one new row again (CLAUDE.md "Revoke"), as a fixed word for the helper:
// "site-key-id" (an id attribute only this row carries, the helper's siteId rule), "display" (a masked key), "text-id"
// (the site's id shown as text, no 5 characters of the key in it; a revoke also needs our name in the row) or null
// (only a name or a date: a name alone never pins a revoke). Never a value.
function rowPinKind(rows, all, key) {
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const r = rows[0];
  const NOISE = /^(?:data-(?:state|color|variant|size|theme|side|align|orientation|disabled|selected|checked|highlighted|active|open|statsig[\w-]*|testid|test-id|test|cy|qa|e2e[\w-]*|component|source[\w-]*|element|sentry[\w-]*|part|scope|slot|index|[\w-]*tooltip[\w-]*|tracking[\w-]*|analytics[\w-]*|radix[\w-]*)|aria-[\w-]+|class|style|role|type|tabindex)=/i;
  const attr = (r.ids || []).some((i) => {
    if (i.includes("[KEY-LIKE") || NOISE.test(i)) return false;
    const v = i.includes("=") ? i.slice(i.indexOf("=") + 1) : i;
    return /^[\w:.\-]{6,}$/.test(v) && !/^\d+$/.test(v) && !/^[A-Z][A-Za-z]+$/.test(v) && !/\.(t|j)sx?$/.test(v)
      && (all || []).filter((o) => (o.ids || []).includes(i)).length === 1;
  });
  if (attr) return "site-key-id";
  if (r.display) return "display";
  const k = String(key || "");
  const ofKey = (t) => t.split(/…|\.{2,}/).some((p) => { for (let i = 0; i + 5 <= p.length; i++) if (k.includes(p.slice(i, i + 5))) return true; return false; });
  if ((r.textIds || []).some((t) => k && !ofKey(t))) return "text-id";
  return null;
}

// The create click (CLAUDE.md: never click a mints step twice unless nothing at all happened). Looked for again while
// the control isn't there (doStep answers {ok:false} only before it clicks), but an answer that never came back
// ({uncertain}: the page threw, navigated or froze after the click) is final: the key may exist, so the run stops
// there (past the mint: finish by hand) instead of clicking again. null (the v2 locator found nothing yet, before
// any click) is looked for again.
// A recipe step found nothing to act on (nothing was clicked: doStep and mintClickOnce answer null only then). At or
// before the create click, a page that shows sign-in controls and no Sign out is a sign-in the human finishes, not a
// changed site (no "re-learn it", no heal): kind needs-login, without the step, so the helper never reads it as a run
// that got past the create click. Anything else is step-failed, as before.
async function stepFailed(tabId, recipe, i, mintAt, what, where) {
  // A new account sent to the site's sign-up questions (Cohere /welcome/about-you, Tavily /onboarding/intent) after
  // the start page: the step isn't there because the questions come first. Their questions (role, use case) are the
  // human's; say so instead of "re-learn it" (found on Windows with fresh accounts, 2026-12-15).
  if (mintAt < 0 || i <= mintAt) {
    const url = await chrome.tabs.get(tabId).then((t) => t.url || "").catch(() => "");
    let path = "";
    try { path = new URL(url).pathname.toLowerCase(); } catch (_) {}
    if (onDomain(url, recipeDomains(recipe)) && /(^|\/)(welcome|onboarding|getting-started|about-you|profile-setup|survey|registration)(\/|$)/.test(path)) {
      return new RunError("needs-login", `${recipe.site} is asking sign-up questions in the open Chrome tab (a new account): answer them, then run the same command again`, { action: where.action });
    }
  }
  if ((mintAt < 0 || i <= mintAt) && await inPage(tabId, signInSignals).catch(() => false)) {
    return new RunError("needs-login", `Not signed in to ${recipe.site}: its page shows sign-in buttons where step ${i} (${what}) should be, or Keystand didn't recognise its sign-in page. Sign in to ${recipe.site} in the open Chrome tab, then run the same command again`, { action: where.action });
  }
  const err = new RunError("step-failed", `Couldn't ${what} (step ${i}). The site may have changed; re-learn it.`, where);
  // what was in the way (a dialog, a consent banner, an overlay, a frame): counts only, no page text (describeLayers)
  const at = (await chrome.tabs.get(tabId).catch(() => null)) || {};
  err.layers = layersInfo(await inPage(tabId, describeLayers).catch(() => null), at.url || "", recipe);
  return err;
}

async function mintClickOnce(fn, where, timeout = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const r = await fn().catch(() => ({ ok: false, uncertain: true }));
    if (r && r.ok) return r;
    if (r && r.uncertain) throw new RunError("mint-uncertain", `The create click (step ${where.step}) got no answer from the page; a key may have been made, so it was not clicked again`, where);
    await sleep(500);
  }
  return null;
}

async function retry(fn, timeout) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const r = await fn();
      if (r && (r.ok || typeof r === "string")) return r;
      if (r && r.why) retry.lastError = JSON.stringify(r);
    } catch (e) { retry.lastError = String(e && e.message || e); }
    await sleep(500);
  }
  return null;
}



// A tab a get/revoke job is using (jobTabs) is never adopted as a drive session's work tab, and jobs never run in a
// work tab.
const jobTabs = new Set();

// ---- Tab hygiene (docs/tabs.md §6) --------------------------------------------------------------------------
// Tabs Keystand opens must not pile up in the human's browser (2026-12-11: a recipe-collection run left dozens of
// work tabs and failed-run tabs open; Chrome grew to 11 GB and the Mac swapped). Three rules:
//   1. `session end` (or the session expiring) closes the session's work tab and the sign-in popups it opened.
//   2. A failed get/mint run keeps its tab so the human can finish by hand, but only for JOB_KEEP_MS, and at most
//      MAX_KEPT_JOBS of them at once (oldest go first).
//   3. A work tab nobody has used for WORK_IDLE_MS goes (the helper's sessions idle out at 30 min), so even a
//      crashed agent or a dead helper can't strand one.
// A tab the human is looking at (active in the focused window) is spared for up to an hour. Never pinned tabs.
// Tab ids restart with the browser, so the bookkeeping is wiped at browser start (otherwise a stored id could name
// an unrelated tab of the human's).
const JOB_KEEP_MS = 10 * 60e3; // a failed run's tab stays this long for the human to finish by hand
const DISCARD_AFTER_MS = 3 * 60e3; // ...but its memory goes after this: chrome.tabs.discard keeps the tab, drops the renderer
const WORK_IDLE_MS = 20 * 60e3; // an unused drive work tab
const MAX_KEPT_JOBS = 2;
const MAX_OWNED_TABS = 4; // hard cap on tabs Keystand owns at once (work tabs + failed-run tabs); the oldest idle one makes room
const WATCHED_GRACE_MS = 60 * 60e3;
const workAtKey = (sid) => `workAt:${sid || ""}`;
const touchWork = (sid) => chrome.storage.local.set({ [workAtKey(sid)]: Date.now() }).catch(() => {});
async function trackJobTab(tabId) { // a get/mint run's tab: if the run fails the tab stays, until the reaper takes it
  claimTab(tabId);
  try {
    const l = (await get("tabLedger")) || {};
    l[String(tabId)] = { at: Date.now() };
    await set("tabLedger", l);
  } catch (_) { /* bookkeeping only */ }
  await enforceBudget(tabId);
}
async function closeWorkTab(sid) { // the session's work tab and the popups it opened; returns how many tabs closed
  const id = await get(workKey(sid));
  let n = 0;
  if (id != null) {
    for (const t of await chrome.tabs.query({}).catch(() => [])) {
      if (t.openerTabId === id && t.id !== id && !t.pinned) { await chrome.tabs.remove(t.id).then(() => n++).catch(() => {}); }
    }
    await chrome.tabs.remove(id).then(() => n++).catch(() => {});
  }
  await chrome.storage.local.remove([workKey(sid), workAtKey(sid)]).catch(() => {});
  return n;
}
async function ownedTabs() { // every tab Keystand opened and still tracks: failed-run tabs (ledger) and drive work tabs
  const out = [];
  const ledger = (await get("tabLedger")) || {};
  for (const [k, v] of Object.entries(ledger)) out.push({ id: Number(k), at: Number(v && v.at) || 0, kind: "job" });
  const all = await chrome.storage.local.get(null).catch(() => ({}));
  for (const [k, v] of Object.entries(all || {})) {
    if (typeof v !== "number" || !(k === "nextTabId" || k.startsWith("nextTab:"))) continue;
    const sid = k === "nextTabId" ? null : k.slice(8);
    out.push({ id: v, at: Number(all[workAtKey(sid)]) || 0, kind: "work", sid });
  }
  return out;
}
async function enforceBudget(keepId) { // called when Keystand opens a tab: over MAX_OWNED_TABS, the oldest idle owned tab is closed first
  try {
    const live = new Map();
    for (const t of await chrome.tabs.query({}).catch(() => [])) live.set(t.id, t);
    const win = await chrome.windows.getLastFocused().catch(() => null);
    const owned = (await ownedTabs()).filter((x) => live.has(x.id));
    let n = owned.length;
    owned.sort((x, y) => x.at - y.at); // oldest first
    for (const x of owned) {
      if (n <= MAX_OWNED_TABS) break;
      const t = live.get(x.id);
      if (x.id === keepId || t.pinned || jobTabs.has(x.id)) continue;
      if (t.active && win && win.focused && t.windowId === win.id) continue; // the human is looking at it
      if (x.kind === "work") { await closeWorkTab(x.sid); n--; continue; }
      await chrome.tabs.remove(x.id).catch(() => {});
      const l = (await get("tabLedger")) || {};
      delete l[String(x.id)];
      await set("tabLedger", l);
      n--;
    }
  } catch (_) { /* hygiene must never break a run */ }
}
let reaping = false;
async function reapTabs() {
  if (reaping) return { closed: 0 };
  reaping = true;
  let closed = 0;
  try {
    const now = Date.now();
    const live = new Map();
    for (const t of await chrome.tabs.query({}).catch(() => [])) live.set(t.id, t);
    const win = await chrome.windows.getLastFocused().catch(() => null);
    const watched = (t) => !!(t && t.active && win && win.focused && t.windowId === win.id);
    // 2. failed-run tabs
    const ledger = (await get("tabLedger")) || {};
    let dirty = false;
    const kept = [];
    for (const [k, v] of Object.entries(ledger)) {
      const t = live.get(Number(k));
      if (!t) { delete ledger[k]; dirty = true; continue; } // the run closed it (success) or the human did
      kept.push({ id: Number(k), t, age: now - (Number(v && v.at) || 0) });
    }
    kept.sort((x, y) => y.age - x.age); // oldest first
    let n = kept.length;
    for (const x of kept) {
      const over = n > MAX_KEPT_JOBS && x.age > 2 * 60e3;
      if (x.t.pinned || !(x.age > JOB_KEEP_MS || over)) {
        // still within its keep window: free the renderer's memory once it has sat a few minutes unwatched. The tab stays
        // for the human (it reloads when clicked), it just stops costing RAM and CPU.
        if (x.age > DISCARD_AFTER_MS && !x.t.discarded && !x.t.active && !x.t.pinned && chrome.tabs.discard) {
          await chrome.tabs.discard(x.id).catch(() => {});
        }
        continue;
      }
      if (watched(x.t) && x.age < WATCHED_GRACE_MS) continue;
      await chrome.tabs.remove(x.id).then(() => { closed++; n--; delete ledger[String(x.id)]; dirty = true; }).catch(() => {});
    }
    if (dirty) await set("tabLedger", ledger);
    // 3. idle work tabs
    const all = await chrome.storage.local.get(null).catch(() => ({}));
    for (const [k, v] of Object.entries(all || {})) {
      if (typeof v !== "number" || !(k === "nextTabId" || k.startsWith("nextTab:"))) continue;
      const sid = k === "nextTabId" ? null : k.slice(8);
      const at = all[workAtKey(sid)];
      if (typeof at !== "number") { await touchWork(sid); continue; } // age unknown: the clock starts now
      const t = live.get(v);
      if (!t) { await chrome.storage.local.remove([k, workAtKey(sid)]).catch(() => {}); continue; }
      if (now - at <= WORK_IDLE_MS || t.pinned) continue;
      if (watched(t) && now - at < WATCHED_GRACE_MS) continue;
      closed += await closeWorkTab(sid);
    }
  } catch (_) { /* never let hygiene break the poll loop */ } finally { reaping = false; }
  return { closed };
}
async function forgetTabState() { // browser start: tab ids are new, so every stored one is stale
  const all = await chrome.storage.local.get(null).catch(() => ({}));
  const dead = Object.keys(all || {}).filter((k) => k === "nextTabId" || k.startsWith("nextTab:") || k.startsWith("workAt:") || k === "tabLedger");
  if (dead.length) await chrome.storage.local.remove(dead).catch(() => {});
}
let revokeBusy = false;



async function handleJob(job, opt = {}) {
  const a = job.args || {};
  switch (job.cmd || "get") {
    case "get": {
      // The helper sends the recipe it resolved, so both sides run the same one.
      const recipe = a.recipe || await getRecipe(job.site || a.site);
      try {
        // a.policy: the effective sign-in settings the helper sent (`keystand settings`); none -> signInPolicy denies
        const { key, idPart, checkVars, account, newRows, sawBefore, rowDisplays, listUrl, signin } = await runRecipe(job.site || a.site, { label: a.label, recipe, keyRegex: typeof a.keyRegex === "string" ? a.keyRegex : null, policy: a.policy || null, perms: Array.isArray(a.perms) ? a.perms : null, trace: opt.trace || null });
        // idPart: a two-part key's id (engine 20), handed to the helper beside the key, once; the helper stores both
        return { key, ...(idPart ? { idPart } : {}), ...(checkVars ? { checkVars } : {}), account, profile: await profileEmail(), newRows, sawBefore, rowDisplays, ...(listUrl ? { listUrl } : {}), signin, envVar: recipe && recipe.envVar };
      } catch (e) {
        // At or after the mint click a key may exist: offer "finish by hand" in the popup.
        if (a.manual && a.manual.token && pastMint(recipe, errorInfo(e))) await saveManual(job.site || a.site, recipe, a.manual.token, undefined, a.keyRegex);
        throw e;
      }
    }
    case "revoke": {
      // a = { url, siteKeyId? | display? | rowText?, rowButton?, rowButtonSelector?, menuItem?,
      //       confirmButton? (old name: confirm), confirmValue? (revoke.confirmType, filled by the helper),
      //       nativeConfirm?, domains?, expectDisplay?, expectRowText?, name? (the key's name on the site) }
      // Row identity, in order: the site's key ID, else its masked display, else rowText (our label plus a
      // few key characters). Exactly one row must match (listKeyRows), never a position or name alone, and every
      // other identity the ledger has (expectDisplay, expectRowText, name) must agree before the row is clicked.
      // The menu item and the confirm button are looked for only in what that click opened (revokeStep); a confirm
      // dialog that names another key is refused. A refusal is final: nothing here retries a revoke.
      const where = { action: "revoke" };
      // engine 14: confirms and proofs this extension does not implement. Refused before a tab opens, never guessed at.
      // goneStatus (engine 14) and openVia, one link or a list (engine 16), run here (docs/extension-parity.md).
      // engine 21: revoke.emailConfirm (a delete the site finishes by an emailed link or code) runs here too, by the same
      // rules as src/playwright/revoke_email.ts; a spec that is not well formed is refused before any tab opens
      const emailCfg = a.emailConfirm != null && a.emailConfirm !== false ? KR6.cleanEmailConfirm(a.emailConfirm, a.domains || []) : null;
      if (a.emailConfirm != null && a.emailConfirm !== false && (!emailCfg || a.expire)) throw new RunError("revoke-refused", "Refused to revoke: the recipe's revoke.emailConfirm is not well formed; nothing was pressed", where);
      // revoke.openVia: the link (or up to 3, pressed in order) that opens the key list from keysPage. Read and refused
      // exactly as the Playwright runner does (src/core/recipe/open_via.ts): navigation wording only, before any tab opens.
      const openVia = KR6.openViaSteps(a.openVia);
      if (openVia === null || KR6.openViaProblem(a.openVia) !== null) throw new RunError("revoke-refused", "Refused to revoke: the recipe's revoke.openVia is not well formed; nothing was pressed", where);
      if (a.goneStatus !== undefined && a.goneStatus !== null && !(typeof a.goneStatus === "string" && /^(revoked|deleted|disabled)$/i.test(a.goneStatus))) throw new RunError("revoke-refused", "Refused to revoke: the recipe's revoke.goneStatus is not well formed; nothing was pressed", where);
      const goneStatus = typeof a.goneStatus === "string" ? a.goneStatus : null;
      if (goneStatus && a.simple !== true) throw new RunError("revoke-refused", "Refused to revoke: revoke.goneStatus needs the simple finder (a newer helper); nothing was clicked", where);
      // engine 18 (docs/extension-parity.md): a confirm drawn in our row (inlineConfirm), Deepgram's overlay
      // (overlayConfirm) and an expiry (expire), with the Playwright runner's own in-page checks (src/core/revoke_page.ts).
      const inline = !!a.inlineConfirm, overlay = a.overlayConfirm != null, expire = a.expire != null && a.expire !== false;
      const layered = inline || overlay || expire;
      if (layered) {
        const confirmNames = [].concat(a.confirmButton || a.confirm || []).filter((x) => typeof x === "string" && x);
        const bad = a.simple !== true || !a.name ? "it needs the simple finder and our key's name"
          : [inline, overlay, expire].filter(Boolean).length > 1 ? "inlineConfirm, overlayConfirm and expire go alone"
          : a.mode != null ? "it does not go with mode" : (inline || overlay) && a.confirmType ? "it does not go with confirmType"
          : inline && !confirmNames.length ? "inlineConfirm needs a confirmButton"
          : overlay && !KR6.overlayAllowed(String(job.site || a.site || ""), Array.isArray(a.domains) ? a.domains : [], a) ? "an overlay confirm is Deepgram's alone"
          : expire && !(a.expire && typeof a.expire.option === "string" && a.expire.option && confirmNames.length && !a.menuItem && !a.nativeConfirm) ? "revoke.expire needs an option and a confirmButton, and no menu or native confirm"
          : null;
        if (bad) throw new RunError("revoke-refused", `Refused to revoke: ${bad}; nothing was pressed`, where);
      }
      // engine 19 (docs/extension-parity.md): a revoke through several pages or a panel (revoke.rowOpen + after, panel),
      // read and refused by the Playwright runner's own rules and judged by its own page checks (src/core/revoke_hops.ts)
      const mp = KR6.multiPageOf(a);
      if (mp.problem) throw new RunError("revoke-refused", `Refused to revoke: ${mp.problem}`, where);
      const multi = !!mp.ro;
      if (multi) {
        const bad = a.simple !== true || !a.name ? "it needs the simple finder and our key's name"
          : emailCfg ? "an emailed confirmation after several pages runs only through Playwright (keystand pair playwright)"
          : [mp.ro, ...mp.hops].some((h) => h.name) ? "a control found by its icon name (name) runs only through Playwright (keystand pair playwright)"
          : a.nativeConfirm ? "it does not go with nativeConfirm"
          : layered ? "it does not go with a confirm layer" : null;
        if (bad) throw new RunError("revoke-refused", `Refused to revoke: ${bad}; nothing was pressed`, where);
      }
      // engine 19: revoke.method "auto" (src/playwright/revoke_auto.ts): the recipe names no control; the engine picks the
      // one delete (else menu, else unnamed) control in our row with the shared picks (src/core/revoke_auto_pick.ts) and the
      // shared in-page readers (src/core/row_controls_page.ts). Every stop says one code of AUTO_SENTENCE.
      const auto = a.method != null && a.method !== false;
      const autoStop = (kind, why) => new RunError(kind, `${kind === "revoke-refused" ? "Refused to revoke" : "Not deleted"}: ${KR6.AUTO_SENTENCE[why] || KR6.AUTO_SENTENCE.other}`, { ...where, why, method: "auto" });
      if (auto) {
        const named = KR6.NAMED_METHOD_FIELDS.filter((f) => a[f] !== undefined && a[f] !== null && a[f] !== false);
        if (a.method !== "auto" || named.length || a.simple !== true || !(a.name || a.siteKeyId || a.display)) throw autoStop("revoke-refused", "refused");
      }
      // the row control the finder looks for in a row: the recipe's rowButton, or for a multi-page revoke its rowOpen
      const rowCtlText = multi ? (mp.ro.text || null) : a.rowButton;
      const rowCtlSel = multi ? (mp.ro.selector || null) : a.rowButtonSelector;
      if (a.domains && !onDomain(a.url, a.domains)) throw new RunError("off-domain", "The keys page isn't on the recipe's domains", where);
      // textId: the site's key id shown only as text; never alone (listKeyRows also needs our key's name in that one row)
      // simple (docs/revoke-simple.md): the helper sends what the ledger knows (name, id, mask); the finder picks the row
      const simple = a.simple === true;
      const ident = simple ? (a.name || a.siteKeyId || a.display ? {} : null) : a.siteKeyId ? { siteKeyId: a.siteKeyId } : a.display ? { display: a.display } : a.rowText ? { rowText: a.rowText } : a.textId && a.name ? { textId: a.textId } : null;
      if (!ident) throw new RunError("revoke-refused", "Refused to revoke: no row identity", where);
      // fail closed: a revoke acts only on the recipe's own domains, so a job that names none acts nowhere
      if (!Array.isArray(a.domains) || !a.domains.length || !onDomain(a.url, a.domains)) throw new RunError("off-domain", "The keys page isn't on the recipe's domains", where);
      if (revokeBusy) throw new RunError("revoke-busy", "Another revoke is running in this browser; this one was not started", where);
      await needConsent();
      await hookSites(domainOrigins(recipeDomains({ domains: a.domains, startUrl: a.url })));
      if (revokeBusy) throw new RunError("revoke-busy", "Another revoke is running in this browser; this one was not started", where);
      const revokeToken = {}; // the flag is owned: an abandoned revoke's late finally must not free a newer revoke's flag
      revokeBusy = revokeToken;
      let t = null, g = null;
      let confirmUncertain = null;
      try {
        // Its own tab: never a drive session's work tab (another agent could navigate it mid-revoke).
        t = await chrome.tabs.create({ url: a.url, active: true });
        jobTabs.add(t.id);
        await trackJobTab(t.id); // ledger + this job's tab list: a failed or abandoned revoke's tab is reaped like any run's
        bindKeyRe(t.id, a.keyRegex);
        // Native prompts (docs/native-prompts.md): a native confirm is accepted only when it names a.nativeConfirm;
        // anything else is Cancelled and stops the revoke (never retried).
        g = await guardTab(t.id);
        expectNativeDialog(t.id, a.nativeConfirm || null);
        // engine 21, the list-response proof (CLAUDE.md "Revoke", docs/revoke-simple.md; src/core/listtrace.ts in
        // net-hook.js): armed in every document of this tab that shows the list, as early as the page lets us, so the
        // keys list's own JSON answer is summarised in memory. "ours" = the site lists our key (wait for its row; never
        // gone); "absent" = a keys-list answer without ours (gone, by list-response); "unseen" = nothing read (decides
        // nothing). The verdict is read with a nonce; nothing of the answers is kept.
        const traceNonce = simple && (a.name || a.siteKeyId) ? crypto.randomUUID().replace(/-/g, "") : null;
        const traceArm = async () => {
          if (!traceNonce) return false;
          const arg = { nonce: traceNonce, cfg: { hosts: a.domains, label: a.name || "", siteKeyId: a.siteKeyId || "", ttl: 300000 } };
          const once = () => chrome.scripting.executeScript({ target: { tabId: t.id }, world: "MAIN", injectImmediately: true, func: netTraceArm, args: [arg] })
            .then((x) => !!(x && x[0] && x[0].result === true), () => false);
          for (const t0 = Date.now(); Date.now() - t0 < 5000;) {
            if (await once()) return true;
            const x = await chrome.tabs.get(t.id).catch(() => null);
            if (!x || x.status === "complete") return await once();
            await new Promise((res) => setTimeout(res, 30));
          }
          return false;
        };
        const traceLook = async (reset = false) => {
          if (!traceNonce) return "unseen";
          const x = await inPage(t.id, netTraceLook, { nonce: traceNonce, reset }).catch(() => null);
          return x && (x.verdict === "ours" || x.verdict === "absent") ? x.verdict : "unseen";
        };
        await traceArm();
        return await guarded(g, (async () => {
        const tr = opt.trace || null;
        traceBind(tr, t.id);
        await sleep(400);
        await waitLoaded(t.id);
        // Before every click (the row button, the menu item, the confirm, a trusted click) the tab must still be on
        // the recipe's domains: a redirect elsewhere (a hostile page, a sign-in page) gets nothing clicked.
        const tabUrl = async () => { const x = await chrome.tabs.get(t.id).catch(() => null); return x ? String(x.url || "") : ""; };
        const onSite = async () => {
          if (!onDomain(await tabUrl(), a.domains)) throw new RunError("off-domain", "The revoke's tab left the recipe's domains; nothing more was clicked", where);
        };
        await onSite();
        // revoke.openVia (src/playwright/open_via.ts pressOpenVia, mirrored): each link waited for (the first up to `first`
        // seconds: a single-page app draws it late), passed over when it never draws, pressed at most once, and the tab
        // checked on the recipe's domains after every press. Nothing here is a delete.
        const pressOpenVia = async (first, settle) => {
          for (let i = 0; i < openVia.length; i++) {
            const look = () => inPage(t.id, pressLinkText, { text: openVia[i], look: true }).then((x) => !!(x && x.shown)).catch(() => false);
            const secs = i === 0 ? first : 10;
            for (let s = 0; s < secs && !(await look()); s++) await sleep(1000);
            if (i === 0 && first > 8) await sleep(1500);
            if (!(await look())) continue;
            await onSite();
            await inPage(t.id, pressLinkText, { text: openVia[i] }).catch(() => null);
            await sleep(settle);
            await waitLoaded(t.id).catch(() => {});
            if (!onDomain(await tabUrl(), a.domains)) throw new RunError("off-domain", "The key list link sent us off the recipe's domains; nothing more was clicked", where);
          }
        };
        if (openVia.length) await pressOpenVia(12, 2500);
        // the address our row is on, which openVia may have led to (it can carry a team's id): the proof loads this again
        const listUrl = openVia.length ? (await tabUrl()) || a.url : a.url;
        // 20 s: a keys list on a slow app (Deepgram's, Airtable's: Windows run 2026-12-15) drew its first row after ~8 s
        // and the revoke gave up; waiting clicks nothing.
        // a list of plain divs is read by the boxes around the recipe's row control, as Playwright's readRows (rowBox)
        const rowBoxArg = { rowBox: { button: [].concat(rowCtlText || [])[0] || "", selector: rowCtlSel || "", ours: a.name || "" } };
        const ready = await stableRows(t.id, 20000, rowBoxArg);
        // An empty list that says so in words ("No API keys") is a list with nothing of ours on it: already gone (twice, a
        // beat apart). A list that drew nothing is not that.
        const goneAnswer = async (why, by = "finder") => {
          leavingTab(t.id);
          await chrome.tabs.remove(t.id).catch(() => {});
          return { data: { revoked: false, alreadyGone: true, by, display: null, rowText: null, why } };
        };
        // the list's own answer decides first (as Playwright's revoke_auto.ts / revoke.ts): a keys-list answer without ours,
        // with no row of ours drawn, is gone; ours in it is a row that is late, waited for below
        const LIST_GONE = "the keys list's own answer does not list our key";
        if (!ready && simple && (await traceLook()) === "absent" && onDomain(await tabUrl(), a.domains) && !(await inPage(t.id, looksLikeLogin).catch(() => true))) {
          return await goneAnswer(LIST_GONE, "list-response");
        }
        if (!ready && simple) {
          const said = async () => { const m = await inPage(t.id, emptyListMessages).catch(() => null); return Array.isArray(m) && m.length > 0; };
          if (await said()) { await sleep(1500); if (await said() && onDomain(await tabUrl(), a.domains) && !(await inPage(t.id, looksLikeLogin).catch(() => true))) return await goneAnswer("the keys list is empty"); }
        }
        if (!ready) throw new RunError("step-failed", "Key list didn't load", where);
        await onSite();
        tracePage(tr, "keys-page");
        if (tr) tr.steps++;
        const dialogsBefore = await inPage(t.id, openDialogs).catch(() => 0);
        // revoke.emailConfirm: the dialogs already open are marked, so the code goes only into the one our press opens;
        // mail older than this moment (just before our press) is never read
        if (emailCfg) await inPage(t.id, KR6.markDialogsPage, "data-ks-dialog-before").catch(() => {});
        const pressedAt = Date.now();
        // after our one delete press and its confirm, before the proof: the emailed link opened once, or the code typed
        // into the dialog our press opened and its one button pressed once. Anything not exactly as expected is pending:
        // the delete was pressed and is not proven, nothing is retried, the stores are kept (the helper's check settles it)
        const emailPending = (why) => {
          leavingTab(t.id);
          return { data: { revoked: false, unverified: true, emailPending: true, why: "email-confirm-pending", reason: `email-confirm-pending: ${why}. The delete was pressed once and is not finished; nothing was retried`, by: (r && r.by) || "finder", display: (r && r.display) || null, rowText: (r && r.rowText) || null } };
        };
        const finishByEmail = async () => {
          if (!emailCfg) return null;
          if (emailCfg.kind === "code") {
            let look = null;
            for (let i = 0; i < 10; i++) {
              look = await inPage(t.id, KR6.emailCodePage, ["data-ks-dialog-before", emailCfg.button, "", "look"]).catch(() => null);
              if (look && look.fields === 1) break;
              await sleep(1000);
            }
            if (!look || look.fields !== 1) return emailPending("no single field asks for the emailed code");
            if (await inPage(t.id, KR6.captchaOnPage, { sel: KR6.CAPTCHA_SEL, words: true }).catch(() => true)) return emailPending("a CAPTCHA is shown");
          }
          const got = await revokeMailFetch(emailCfg, a.domains, pressedAt, a.mail || null).catch(() => ({ reason: "no-email" }));
          if (emailCfg.kind === "code") {
            if (!got.code) return emailPending(got.reason === "mail-closed" ? "the site emailed a code and your settings keep mail closed (email_codes)" : "no confirmation code arrived in time");
            if (!onDomain(await tabUrl(), a.domains)) return emailPending("the tab left the recipe's domains");
            const x = await inPage(t.id, KR6.emailCodePage, ["data-ks-dialog-before", emailCfg.button, got.code, "fill"]).catch(() => null);
            got.code = null;
            if (!x || x.fields !== 1) return emailPending("the code field is no longer there");
            if (x.buttons !== 1) return emailPending("the dialog has no single button to send the code with");
            if (!x.ok) return emailPending("the code could not be entered");
            await sleep(1500);
            return null;
          }
          if (!got.url) {
            return emailPending(got.reason === "mail-closed" ? "the site emailed a confirmation link and your settings keep mail closed (magic_links)"
              : /^(link-off-domain|link-not-https|links-several|link-rejected)$/.test(String(got.reason)) ? "the emailed link is not one https link on the site's own domains, so it was not opened"
              : "no confirmation email arrived in time");
          }
          if (!KR6.revokeLinkOk(got.url, a.domains)) return emailPending("the emailed link is not one https link on the site's own domains, so it was not opened");
          leavingTab(t.id);
          await chrome.tabs.update(t.id, { url: got.url }).catch(() => {});
          got.url = null;
          await sleep(500);
          await waitLoaded(t.id).catch(() => {});
          await sleep(1500);
          if (!onDomain(await tabUrl(), a.domains)) return emailPending("the emailed link led off the recipe's domains; nothing more was pressed");
          if (emailCfg.button) {
            let n = 0;
            for (let i = 0; i < 10; i++) {
              n = ((await inPage(t.id, KR6.pageButtonPage, [emailCfg.button, "look"]).catch(() => null)) || {}).buttons || 0;
              if (n === 1) break;
              await sleep(1000);
            }
            if (n !== 1) return emailPending("the page the link opened has no single button of the recipe's name");
            const x = await inPage(t.id, KR6.pageButtonPage, [emailCfg.button, "press"]).catch(() => null);
            if (!x || !x.ok) return emailPending("the button on the page the link opened could not be pressed");
            await sleep(1500);
            if (!onDomain(await tabUrl(), a.domains)) return emailPending("the confirm led off the recipe's domains");
          }
          // back to the keys list: the proof (the reloaded list, then the helper's check) decides, never the press
          await chrome.tabs.update(t.id, { url: listUrl }).catch(() => {});
          await traceArm();
          await sleep(500);
          await waitLoaded(t.id).catch(() => {});
          await onSite();
          if (openVia.length) await pressOpenVia(8, 1500);
          await stableRows(t.id, 10000).catch(() => {});
          return null;
        };
        // revoke.mode "page" (engine 12): the row's control is a link to a page with one confirm button. The row is found
        // by exactly the same rules; instead of a click, its own href comes back, and the page behind it is checked
        // (revokePage) before its one button is pressed. Never constructed, never retried.
        const pageMode = a.mode === "page";
        const confirmText = a.confirmButton || a.confirm;
        if (pageMode && (!confirmText || a.menuItem || a.nativeConfirm)) throw new RunError("revoke-refused", "Refused to revoke: a page-mode revoke needs a confirmButton and no menu or native confirm", where);
        // What the list shows before anything is pressed: the proof afterwards is judged against it.
        const rowsBefore = await inPage(t.id, listKeyRows, rowBoxArg).catch(() => null);
        const emptyBefore = await inPage(t.id, emptyListMessages).catch(() => null);
        const known = simple ? { siteKeyId: a.siteKeyId || null, display: a.display || null, name: a.name || null } : null;
        const finderArg = simple ? { finder: { ...known, button: [].concat(rowCtlText || [])[0] || "", selector: rowCtlSel || "", goneStatus } } : null;
        const clickArg = { click: { ...ident, ...(simple ? { ...known, simple: true, sure: a.sure === true, position: a.position || null } : {}), text: rowCtlText, selector: rowCtlSel, autoConfirm: a.nativeConfirm, menu: !!a.menuItem, pageLink: pageMode,
          expectDisplay: a.expectDisplay || null, expectRowText: a.expectRowText || null, name: a.name || null } };
        // the site's list answer holds our key but no row of ours is drawn yet: wait for it (up to 25 s; nothing pressed)
        let preLv = "unseen"; // what the list's own answers said before our press (the r.none branch reads it)
        if (simple) {
          let lv = await traceLook();
          for (let w = 0; lv === "ours" && w < 25; w++) {
            const f = await inPage(t.id, listKeyRows, finderArg).catch(() => null);
            if (f && f.present) break;
            await sleep(1000);
            lv = await traceLook();
          }
          preLv = lv;
          // from here on only answers after our press count (the proof)
          await traceLook(true);
        }
        // a confirm layer (engine 18): our row is chosen first without a press (the finder's dry run marks it), then held
        // (pinInlinePage: every control already drawn is noted, so only what our press opens counts) and the dialogs
        // already open are marked; only then is the row's control pressed, once.
        let r = null;
        if (layered) {
          const d = await inPage(t.id, listKeyRows, { click: { ...clickArg.click, dry: true } });
          if (d && d.pinned) {
            await inPage(t.id, KR6.pinInlinePage, "[data-ks-pinned]");
            await inPage(t.id, KR6.markDialogsPage, "data-ks-dialog-before");
            if (overlay && (await inPage(t.id, KR6.overlayConfirmPage, [KR6.OVERLAY_CONFIRM.sentence, KR6.OVERLAY_CONFIRM.button, a.name]) || {}).open) {
              throw new RunError("revoke-refused", "Refused to revoke: the confirm was already open before our press; nothing was pressed", where);
            }
            await onSite();
            r = await inPage(t.id, listKeyRows, clickArg);
            // the control pressed must be in the row we held: else stop (the row control was pressed once)
            if (r && r.clicked && !(await inPage(t.id, () => !!(window.__ksRevoke && window.__ksRevoke.row && window.__ksRevoke.row.hasAttribute("data-ks-pin"))).catch(() => false))) {
              throw new RunError("revoke-refused", "Refused to revoke: the pressed row is not the row we held; nothing was confirmed (the row control was pressed once)", where);
            }
          } else r = d;
        } else if (multi || auto) {
          // a multi-page revoke: our row is chosen without a press (the finder's dry run), every row read is marked
          // data-ks-row=<n> as Playwright's readRows does; the row's rowOpen control is pressed below (revokeMulti)
          const d = await inPage(t.id, listKeyRows, { click: { ...clickArg.click, dry: true, tagRows: true } });
          r = d && d.pinned && Number.isInteger(d.n) && Array.isArray(d.rows) ? { ...d, clicked: true } : d;
        } else r = await inPage(t.id, listKeyRows, clickArg);
        if (simple && r && !r.clicked && r.none) {
          // no row looks like our key: gone, if this is the keys list and it is drawn (a row with the recipe's control, or the
          // list says it is empty), twice a beat apart. A masked row, or a list that did not draw, proves nothing.
          if (r.masked) throw new RunError("revoke-refused", "Refused to revoke: a row's words were masked; nothing was pressed", where);
          // the list-response tracer (since engine 21): what the site's own list answer said decides first
          const lv1 = await traceLook();
          const lv0 = lv1 === "unseen" ? preLv : lv1;
          if (lv0 === "ours") throw new RunError("match-none", "Not deleted: the key is on the site's list but its row did not draw; nothing was pressed", where);
          if (lv0 === "absent" && onDomain(await tabUrl(), a.domains) && !(await inPage(t.id, looksLikeLogin).catch(() => true))) return await goneAnswer(LIST_GONE, "list-response");
          const drawn = async () => {
            const f = await inPage(t.id, listKeyRows, finderArg).catch(() => null);
            const m = await inPage(t.id, emptyListMessages).catch(() => null);
            return !!f && !f.present && ((f.rows > 0 && f.drawn > 0) || (Array.isArray(m) && m.length > 0));
          };
          await onSite();
          if (r.drawn > 0 && await drawn() && (await sleep(1500), await drawn()) && onDomain(await tabUrl(), a.domains)) return await goneAnswer("no row on the loaded keys list looks like our key");
          throw new RunError("match-none", "Not deleted: no row looks like our key, and the keys list did not load", where);
        }
        // one are-you-sure for a low-probability best row, a tie listed; nothing was pressed (docs/revoke-simple.md)
        if (simple && r && !r.clicked && (r.ask || r.tie)) throw new RunError(r.ask ? "confirm-match" : "match-tie", `Not deleted: ${r.reason || "the row is not certain"}`, { ...where, found: r.found || null, candidates: r.tie ? r.candidates : null });
        if (!r || !r.clicked) throw new RunError("revoke-refused", `Refused to revoke: ${(r && r.reason) || "page error"}`, where);
        const dialogs = [...(r.dialogs || [])];
        const sameList = (u) => { try { const x = new URL(u), y = new URL(listUrl); return x.origin === y.origin && x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, ""); } catch (_) { return false; } };
        if (pageMode) {
          if (!r.pageLink || !onDomain(r.pageLink, a.domains)) throw new RunError("revoke-refused", "Refused to revoke: the row's link is off the recipe's domains", where);
          leavingTab(t.id);
          await chrome.tabs.update(t.id, { url: r.pageLink });
          await sleep(400);
          await waitLoaded(t.id);
          await onSite();
          if (await inPage(t.id, looksLikeLogin).catch(() => false)) throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
          if (tr) tr.steps++;
          const arg = { text: confirmText, pageText: a.confirmPageText || null, name: a.name || null, rowName: r.rowName || null, display: r.display || null,
            others: Array.isArray(r.others) ? r.others : [], siteKeyId: ident.siteKeyId || null, keyRe: typeof a.keyRegex === "string" ? a.keyRegex : null };
          let pressed = false, lastWhy = null;
          for (const t0 = Date.now(); Date.now() - t0 < 8000 && !pressed;) {
            await onSite();
            // one call that may click: a thrown error or a lost answer after it (the page navigated) is uncertain, never repeated.
            // Race against a 5s real-time timer (not sleep(), which unit tests clamp to 25ms): in Chrome MV3, when an
            // async executeScript func submits a traditional <form> mid-call (MapTiler's revoke page), Chrome can tear
            // down the page without resolving executeScript.
            let lostTimer;
            let res = await Promise.race([
              inPage(t.id, revokePage, arg).catch(() => ({ lost: true })),
              new Promise((r) => { lostTimer = setTimeout(() => r({ lost: true }), 5000); }),
            ]).finally(() => clearTimeout(lostTimer));
            if (!res) res = { lost: true }; // the page went away mid-call (the press submitted a form): uncertain, never repeated
            if (res && res.refuse) throw new RunError("revoke-refused", `Refused to revoke: ${res.why}`, where);
            if (res && res.lost) { confirmUncertain = "The confirm page answered nothing after the press"; pressed = true; break; }
            if (res && res.ok && res.clicked) { if (res.uncertain) confirmUncertain = "The confirm page showed no effect after its one press"; pressed = true; break; }
            lastWhy = res && res.why ? String(res.why) : "the page answered nothing";
            await sleep(500);
          }
          if (!pressed) {
            console.debug("keystand: revoke page detail (human-only)", maskKeys(JSON.stringify({ lastWhy })));
            throw new RunError("step-failed", `Couldn't find the "${[].concat(confirmText)[0]}" confirmation on the revoke page`, where);
          }
          if (tr) { tr.steps++; tracePage(tr, "revoke-dialog"); }
          // the press submits; let the site's own redirect finish, then go back to the list: the only place that shows the row gone
          for (const t0 = Date.now(); Date.now() - t0 < 8000;) { const u = await tabUrl(); if (u && u !== r.pageLink) break; await sleep(400); }
          await waitLoaded(t.id).catch(() => {});
          await sleep(800);
          await onSite();
          leavingTab(t.id);
          await chrome.tabs.update(t.id, { url: listUrl });
          await traceArm();
          await sleep(400);
          await waitLoaded(t.id).catch(() => {});
          await sleep(1200);
          await onSite();
          if (openVia.length) await pressOpenVia(8, 1500);
        }
        // revoke.rowOpen + after (+ panel), src/playwright/revoke.ts revokeMulti mirrored with the shared checks
        // (src/core/revoke_hops.ts): our row's one rowOpen control pressed once; then for each `after` click in order, the
        // page (or the dialog over it, or with revoke.panel the one panel our press opened) must be about our key and no
        // other, and the click's one control must be there; each pressed once, nothing retried. The list proves it after.
        if (auto) {
          // our row was pinned by the finder's dry run (every row marked data-ks-row=<n>, as Playwright's readRows does)
          const opts = { label: String(a.name || ""), words: null };
          const strong = [a.name, a.name ? KR6.randPart(a.name) : null, a.siteKeyId].filter((x) => typeof x === "string" && x.length >= 4);
          const oursA = strong.length ? strong : [String(r.display || a.display || "")].filter((x) => x.length >= 5);
          const rowSel = `[data-ks-row="${r.n}"]`;
          // the row's controls, after a pointer pass over the row (a control drawn only on hover); a hover is not a press
          const readRow = async () => {
            await inPage(t.id, (sel) => { const e = document.querySelector(sel); if (!e) return false; for (const k of ["pointerover", "pointerenter", "mouseover", "mouseenter", "mousemove"]) e.dispatchEvent(new MouseEvent(k, { bubbles: true })); return true; }, rowSel).catch(() => false);
            await sleep(300);
            return (await inPage(t.id, KR6.listControls, { scope: rowSel, attr: "data-ks-ctl" }).catch(() => null)) || [];
          };
          const first = KR6.pickRowControl(await readRow(), opts);
          if ("stop" in first) throw autoStop("step-failed", first.stop);
          // the last look before the press: the same row, the same pick
          const again = await inPage(t.id, listKeyRows, { click: { ...clickArg.click, dry: true, tagRows: true } }).catch(() => null);
          if (!again || !again.pinned || again.n !== r.n) throw autoStop("step-failed", "row-not-pinned");
          const pick = KR6.pickRowControl(await readRow(), opts);
          if ("stop" in pick || pick.tier !== first.tier || pick.pick !== first.pick) throw autoStop("step-failed", "row-not-pinned");
          let presses = 0;
          const pressSel = async (sel) => {
            await onSite();
            const ok = await inPage(t.id, (q) => { const e = document.querySelectorAll(q); if (e.length !== 1) return false; e[0].click(); return true; }, sel).catch(() => false);
            presses++;
            return ok;
          };
          const settle = async () => {
            let prev = "", lay = null;
            for (let i = 0; i < 14; i++) {
              await sleep(400);
              lay = await inPage(t.id, KR6.openedLayer, { ours: oursA }).catch(() => null);
              if (!lay) continue;
              const sig = `${lay.open}|${lay.gone}|${lay.text.length}|${lay.fields}`;
              if ((lay.open || lay.gone) && sig === prev) break;
              prev = sig;
            }
            return lay || { open: false, gone: false, dialog: false, menu: false, inRow: false, text: "", emphasised: [], fields: 0, placeholder: null, boxes: [], otherKey: null };
          };
          const escape = async () => {
            await inPage(t.id, () => { const t0 = document.activeElement || document.body; for (const k of ["keydown", "keyup"]) t0.dispatchEvent(new KeyboardEvent(k, { key: "Escape", code: "Escape", bubbles: true })); return true; }).catch(() => {});
            await sleep(300);
          };
          const notADelete = async (why) => { await escape(); throw autoStop("step-failed", why); };
          const layerControls = async () => (await inPage(t.id, KR6.listControls, { scope: "[data-ks-lay-root]", attr: "data-ks-lay", items: true }).catch(() => null)) || [];
          if (!(await inPage(t.id, KR6.markBefore, r.n).catch(() => false))) throw autoStop("step-failed", "row-not-pinned");
          // the one row control, pressed once (a native prompt it opens is answered by the guard: OK only for the
          // recipe's nativeConfirm words, else Cancel and the run stops)
          if (!(await pressSel(`${rowSel} [data-ks-ctl="${pick.pick}"]`))) throw autoStop("step-failed", "other");
          let lay = await settle();
          if (!onDomain(await tabUrl(), a.domains)) throw autoStop("revoke-refused", "off-domain");
          let about = pick.tier === "delete";
          if (!about) {
            if (!lay.open) await notADelete(pick.tier === "menu" ? "menu-item-not-found" : "opener-not-found");
            const items = await layerControls();
            const kinds = items.map((c) => KR6.classify(c, opts).kind);
            const dialogish = lay.dialog || lay.fields > 0 || lay.boxes.length > 0 || kinds.includes("cancel");
            if (dialogish) {
              if (!KR6.saysDelete(lay.text, opts) && !kinds.includes("delete")) await notADelete(pick.tier === "menu" ? "menu-item-not-found" : "opener-not-found");
              about = true;
            } else {
              const item = KR6.pickMenuItem(items, opts);
              if ("stop" in item) await notADelete(item.stop === "menu-item-not-found" && pick.tier === "opener" ? "opener-not-found" : item.stop);
              if (!(await inPage(t.id, KR6.markBefore, r.n).catch(() => false))) throw autoStop("step-failed", "row-not-pinned");
              if (!(await pressSel(`[data-ks-lay="${item.pick}"]`))) throw autoStop("step-failed", "other");
              about = true;
              lay = await settle();
              if (!onDomain(await tabUrl(), a.domains)) throw autoStop("revoke-refused", "off-domain");
            }
          }
          // the confirm, in what opened
          if (lay.open) {
            if (lay.otherKey) { await escape(); throw autoStop("revoke-refused", "another-keys-row"); }
            let btns = await layerControls();
            let cp = KR6.pickConfirm(btns, { ...opts, aboutDelete: about });
            const isConfirm = lay.dialog || lay.fields > 0 || btns.some((c) => KR6.classify(c, opts).kind === "cancel");
            if ("stop" in cp && (isConfirm || cp.stop === "two-confirms")) { await escape(); throw autoStop("step-failed", cp.stop); }
            if ("pick" in cp) {
              if (lay.fields > 1) await notADelete("confirm-not-found");
              if (lay.fields === 1 && (cp.disabled || /\b(type|typing|enter)\b/i.test(lay.text))) {
                // typed only into the one field of the layer our press opened: our key's name, or the word it quotes
                const word = KR6.typedWord(lay, a.name || "", a.confirmValue != null ? String(a.confirmValue) : null);
                if (!word) await notADelete("confirm-not-found");
                await onSite();
                await inPage(t.id, (w) => {
                  const f = document.querySelector("[data-ks-lay-field]");
                  if (!f) return false;
                  if (typeof f.focus === "function") f.focus();
                  // the native value setter, so a framework's own input tracking sees the change
                  const C = typeof HTMLTextAreaElement !== "undefined" && f instanceof HTMLTextAreaElement ? HTMLTextAreaElement : typeof HTMLInputElement !== "undefined" ? HTMLInputElement : null;
                  const set = C && f instanceof C ? Object.getOwnPropertyDescriptor(C.prototype, "value") : null;
                  if (set && set.set) set.set.call(f, w); else f.value = w;
                  f.dispatchEvent(new Event("input", { bubbles: true }));
                  f.dispatchEvent(new Event("change", { bubbles: true }));
                  return true;
                }, word).catch(() => false);
                await sleep(300);
              }
              const open = lay.boxes.filter((b) => !b.checked);
              if (open.length === 1 && KR6.isUnderstandBox(open[0].label)) {
                await onSite();
                await inPage(t.id, (i) => { const b = document.querySelector(`[data-ks-lay-box="${i}"]`); if (b) b.click(); return !!b; }, open[0].i).catch(() => false);
                await sleep(300);
              }
              btns = await layerControls();
              cp = KR6.pickConfirm(btns, { ...opts, aboutDelete: about });
              if ("stop" in cp || cp.disabled) { await escape(); throw autoStop("step-failed", "stop" in cp ? cp.stop : "confirm-not-found"); }
              await inPage(t.id, KR6.markBefore, r.n).catch(() => false);
              if (!(await pressSel(`[data-ks-lay="${cp.pick}"]`))) throw autoStop("step-failed", "other");
              await settle();
              if (!onDomain(await tabUrl(), a.domains)) throw autoStop("revoke-refused", "off-domain");
            }
          }
          if (opt.trace) opt.trace.steps += presses;
          const ep = await finishByEmail();
          if (ep) return ep;
          // the keys list proves it, loaded again the way the revoke reached it (its address, then openVia)
          await sleep(1200);
          leavingTab(t.id);
          await chrome.tabs.update(t.id, { url: listUrl }).catch(() => {});
          await traceArm();
          await sleep(500);
          await waitLoaded(t.id).catch(() => {});
          await onSite();
          if (openVia.length) await pressOpenVia(8, 1500);
          await stableRows(t.id, 10000, rowBoxArg).catch(() => {});
        }
        if (multi) {
          let pressed = 0;
          const said = () => pressed ? ` (${pressed} click${pressed === 1 ? "" : "s"} made so far; none more)` : "; nothing was pressed";
          const refuseM = (why) => new RunError("revoke-refused", `Refused to revoke: ${why}${said()}`, where);
          const off = async () => !onDomain(await tabUrl(), a.domains) || await inPage(t.id, looksLikeLogin).catch(() => true);
          const rowM = r.rows.find((x) => x.n === r.n);
          if (!rowM) throw refuseM("our key's row could not be held");
          const HOP = "data-ks-hop";
          const pressHop = async () => {
            await onSite();
            await inPage(t.id, (m) => { const e = document.querySelector(`[${m}]`); if (e) e.click(); return !!e; }, HOP).catch(() => null);
            pressed++;
          };
          const ctl = await inPage(t.id, KR6.hopControlPage, { scope: `[data-ks-row="${r.n}"]`, h: mp.ro, tag: HOP, loose: true }).catch(() => null);
          if (!ctl || ctl.n !== 1) throw refuseM(`${ctl ? ctl.n : 0} controls match the recipe's rowOpen in the row, not one`);
          if (KR6.revokesMany(ctl.label)) throw refuseM("the row control revokes more than one key");
          // revoke.panel: everything drawn before the press is marked, so the panel the press draws is known as ours
          if (mp.panel && !(await inPage(t.id, KR6.markPanelBefore, r.n).catch(() => false))) throw refuseM("our key's row left the page before the press");
          await inPage(t.id, KR6.markDialogsPage, "data-ks-dialog-before").catch(() => {});
          await pressHop();
          await sleep(1500);
          await waitLoaded(t.id).catch(() => {});
          const DLG = "[role=dialog], [role=alertdialog], dialog[open]";
          const judge = async () => {
            const w = (await inPage(t.id, KR6.pageWordsPage, DLG).catch(() => null)) || { body: "", dialog: "" };
            if (!mp.panel) return KR6.judgeHopPage(w, null, rowM, r.rows, a.name);
            const p = (await inPage(t.id, KR6.findPanel, { n: r.n, ours: [a.name, rowM.display || ""].filter(Boolean) }).catch(() => null)) || { count: 0, how: null, text: "" };
            return KR6.judgeHopPage(w, p, rowM, r.rows, a.name);
          };
          for (let i = 0; i < mp.hops.length; i++) {
            if (await off()) throw refuseM("the key's page left the recipe's domains or signed out");
            let seen = await judge();
            // a page that draws its words late: looked at again for a few seconds, nothing pressed meanwhile
            for (let w = 0; seen.why && w < 6; w++) { await sleep(700); seen = await judge(); }
            if (seen.why) throw refuseM(seen.why);
            const c = await inPage(t.id, KR6.hopControlPage, { scope: seen.scope, h: mp.hops[i], tag: HOP, tabs: seen.scope === "[data-ks-panel]" }).catch(() => null);
            if (!c || c.n !== 1) throw new RunError("step-failed", c && c.n ? `${c.n} controls match step ${i + 1} on the key's page, not one${said()}` : `no control for step ${i + 1} on the key's page${said()}`, where);
            if (KR6.revokesMany(c.label)) throw refuseM(`step ${i + 1} revokes more than one key`);
            await pressHop();
            if (opt.trace) opt.trace.steps++;
            await sleep(1200);
            await waitLoaded(t.id).catch(() => {});
          }
          if (await off()) throw refuseM("the revoke's page left the recipe's domains or signed out; nothing was confirmed");
          // the keys list proves it: reached again the way the revoke reached it (its address, then openVia)
          leavingTab(t.id);
          await chrome.tabs.update(t.id, { url: listUrl }).catch(() => {});
          await traceArm();
          await sleep(500);
          await waitLoaded(t.id).catch(() => {});
          await onSite();
          if (openVia.length) await pressOpenVia(8, 1500);
          await stableRows(t.id, 10000, rowBoxArg).catch(() => {});
        }
        await sleep(800);
        // one press inside what our press opened, chosen by an in-page check of revoke_page.ts that tags it (`mark`):
        // never a control that names more than one key. Pressed once; a page that answers nothing is not pressed again.
        const pressTagged = async (mark) => {
          const info = await inPage(t.id, (m) => { const e = document.querySelectorAll(`[${m}]`); return e.length === 1 ? { label: String(e[0].innerText || e[0].getAttribute("aria-label") || e[0].value || "") } : null; }, mark).catch(() => null);
          if (!info || KR6.revokesMany(info.label)) throw new RunError("revoke-refused", "Refused to revoke: the confirm button could not be told apart; nothing was confirmed (the row control was pressed once)", where);
          await onSite();
          await inPage(t.id, (m) => { const e = document.querySelector(`[${m}]`); if (e) e.click(); return !!e; }, mark).catch(() => null);
        };
        const layer = async () => {
          const pressed = "nothing was confirmed (the row control was pressed once)";
          if (expire) {
            // the one new dialog names our key: open its one dropdown, then the option the recipe names (each once)
            for (const step of ["open", "pick"]) {
              let x = null;
              for (let w = 0; w < 20; w++) {
                await onSite();
                x = await inPage(t.id, KR6.expirePage, ["data-ks-dialog-before", a.name, a.expire.option, step]).catch(() => null);
                if (x && (x.ok || !x.wait)) break;
                await sleep(500);
              }
              if (!x || !x.ok) throw new RunError(x && !x.wait && /does not name/.test(x.why) ? "revoke-refused" : "step-failed", `${x ? x.why : "the expiry dialog did not open"}; ${pressed}`, where);
              await sleep(400);
            }
            return;
          }
          if (overlay) {
            let f = null;
            for (let w = 0; w < 11; w++) {
              f = await inPage(t.id, KR6.overlayConfirmPage, [KR6.OVERLAY_CONFIRM.sentence, KR6.OVERLAY_CONFIRM.button, a.name]).catch(() => null);
              if (f && f.open) break;
              await sleep(500);
            }
            if (!f || !f.ok) throw new RunError("revoke-refused", `Refused to revoke: ${(f && f.why) || "the confirm did not open"}; ${pressed}`, where);
            await pressTagged("data-ks-overlay");
            return;
          }
          if (inline) {
            const names = [].concat(confirmText || []);
            let f = null;
            for (let w = 0; w < 11; w++) {
              f = await inPage(t.id, KR6.inlineConfirmPage, [names, a.name, r.display || ""]).catch(() => null);
              if (f && f.inRow !== 0) break;
              await sleep(500);
            }
            if (!f || !f.ours) throw new RunError("revoke-refused", `Refused to revoke: our key's row is no longer the row we pressed; ${pressed}`, where);
            if (f.inRow > 1) throw new RunError("revoke-refused", `Refused to revoke: ${f.inRow} confirm buttons appeared in our row, not one; ${pressed}`, where);
            if (f.inRow !== 1) throw new RunError("step-failed", `No confirm button appeared in our key's row${f.outside ? ` (${f.outside} appeared outside it, not pressed)` : ""}; ${pressed}`, where);
            await pressTagged("data-ks-inline");
          }
        };
        for (const [kind, text, what] of pageMode ? [] : [["menu", a.menuItem, "menu item"], ["layer", layered, "layer"], ["confirm", (inline || overlay) ? null : confirmText, "confirmation"]]) {
          if (!text) continue;
          if (kind === "layer") { await layer(); if (opt.trace) opt.trace.steps++; await sleep(800); continue; }
          let c = null, last = null;
          for (const t0 = Date.now(); Date.now() - t0 < 8000;) {
            await onSite();
            last = await inPage(t.id, revokeStep, { kind, text, name: a.name || null, autoConfirm: a.nativeConfirm || null, bulk: KR6.BULK_RE_SOURCE,
              typeValue: kind === "confirm" && a.confirmValue != null ? String(a.confirmValue) : null })
              .then(async (v) => {
                if (v != null) return v;
                const probe = await inPage(t.id, () => ({ hasCtx: !!window.__ksRevoke, pre: (window.__ksRevoke || {}).pre ? window.__ksRevoke.pre.length : -1, url: location.href, dialogs: typeof openDialogs === "function" ? "fn-present" : "fn-absent" })).catch((e) => ({ probeFailed: String(e && e.message || e) }));
                return { ok: false, why: "the page returned nothing for this step [probe: " + JSON.stringify(probe) + "]" };
              })
              .catch((e) => ({ ok: false, why: "threw: " + (e && e.message ? e.message : String(e)) }));
            if (last && last.needTrusted) {
              // the one trusted click of this step (security review 2026-12-21 H1, H2): only on the point the page
              // checked, looked at again from the isolated world just before the events, and never followed by another
              // press of this step (the loop ends here, whatever the click did)
              await onSite();
              if (!(await trustedPointOk(t.id, last.needTrusted))) {
                throw new RunError("revoke-refused", `Refused to revoke: the ${what} is not what is under its own point (trusted-click-covered); it was not clicked again`, where);
              }
              await trustedClick(t.id, last.needTrusted);
              c = { ok: true, trusted: true, dialogs: [] };
              break;
            }
            if (last && last.ok) {
              c = last;
              if (kind === "confirm" && last.uncertain) confirmUncertain = `The "${[].concat(text)[0]}" confirmation showed no effect after its one press`;
              break;
            }
            if (last && last.refuse) throw new RunError("revoke-refused", `Refused to revoke: ${last.why}`, where);
            await sleep(500);
          }
          if (!c) {
            // The error (it reaches the CLI's JSON and reports) names only the recipe's own label. What the page showed
            // (dialog buttons, element descriptions) goes to this service worker's console only, for a human
            // debugging in chrome://extensions, key-like text masked; never into the result.
            const msg = `Couldn't find the "${[].concat(text)[0]}" ${what}`;
            console.debug("keystand: revoke step detail (human-only)", maskKeys(JSON.stringify({ last, armed: r.armed || null })));
            if (kind !== "confirm") throw new RunError("step-failed", msg, where);
            // HF live 2026-12-06: the confirm click CAN land while the page tears down with it — the result
            // never comes back and this fires although the token was deleted. Don't trust it either way:
            // fall through to the gone-check, which is the only real proof.
            confirmUncertain = msg;
          }
          if (c) dialogs.push(...(c.dialogs || []));
          if (c && opt.trace) { opt.trace.steps++; if (kind === "confirm") tracePage(opt.trace, "revoke-dialog"); }
          await sleep(800);
        }
        if (expire) {
          // the expiry is set; the helper, which holds the key, proves it (2xx before the press, 401 after: core/expire.ts).
          // A confirm that did not answer is no expiry: an error, never pressed again.
          if (confirmUncertain) throw new RunError("step-failed", confirmUncertain + " (the expiry was not confirmed)", where);
          leavingTab(t.id);
          await chrome.tabs.remove(t.id).catch(() => {});
          return { data: { revoked: false, expireSet: true, by: r.by, display: r.display, rowText: r.rowText, ...(r.found ? { found: { ...r.found, confirmed: r.found.clear ? "none" : a.sure === true ? "flag" : "none" } } : {}) } };
        }
        const guardConfirmed = g.seen.some((d) => d.kind === "confirm" && d.matched); // the native one, answered by the guard
        if (a.nativeConfirm && !guardConfirmed && !dialogs.some((d) => d.type === "confirm" && d.msg.toLowerCase().includes(a.nativeConfirm.toLowerCase()))) {
          throw new RunError("confirm-mismatch", `Expected a confirm popup mentioning "${a.nativeConfirm}"; didn't see one`, where);
        }
        // A confirmation the recipe can't answer: say so instead of waiting for a row that won't go.
        const unhandled = async () => !confirmText && (await inPage(t.id, openDialogs).catch(() => 0)) > dialogsBefore;
        const UNHANDLED = "A confirm dialog appeared after the row button; the recipe has no confirmButton (nothing was confirmed)";
        if (await unhandled()) throw new RunError("confirm-unhandled", UNHANDLED, where);
        // Proof: the row with that identity is gone (or no longer active). Empty-state rows are not rows (listKeyRows).
        const squash = (x) => String(x || "").replace(/\s+/g, "");
        const ours = (x) => (ident.siteKeyId ? x.ids.some((i) => i.endsWith("=" + ident.siteKeyId))
          // or a row that still shows it in full, where the ledger kept only one half of the mask: that is not "gone"
          : ident.display ? (x.display === ident.display || (/[•*·●]{3,}(?:\.{3}|…)./.test(x.display || "") && (x.display.startsWith(ident.display) || x.display.endsWith(ident.display))))
          : ident.textId ? ((x.textIds || []).includes(ident.textId) || squash(x.text).includes(ident.textId))
          : squash(x.text).includes(squash(ident.rowText)));
        // A list that is cached client-side (fal) keeps showing a deleted row: after a few seconds reload the page
        // once (read-only) and look again. The row must be absent from a fresh load.
        // Only a keys list on the recipe's domains proves anything: an empty page elsewhere, or a sign-in page the
        // site sent us to, has no rows either and must never read as "revoked" (the stores would be cleaned next).
        const goneCheck = () => retry(async () => {
          if (!onDomain(await tabUrl(), a.domains) || await inPage(t.id, looksLikeLogin).catch(() => true)) return null;
          // page mode: only the keys list itself proves a row gone (the confirm page, a result page or an error page has no rows either)
          if (pageMode && !sameList(await tabUrl())) return null;
          const rows = await inPage(t.id, listKeyRows, rowBoxArg);
          if (!Array.isArray(rows)) return null;
          const still = rows.filter(ours);
          if (still.length) return still.every((x) => /revoked|inactive|disabled|deleted/i.test(x.text)) ? { ok: true } : null;
          // No row of ours. After a lost confirm, or on a list that had other rows, that alone proves nothing (the list
          // may not have drawn, or failed to load): one of the other rows must be back, or, for the only row, a new empty-list message.
          const others = Array.isArray(rowsBefore) ? rowsBefore.filter((x) => !ours(x)) : [];
          if (others.length) return rows.some((x) => others.some((o) => (o.display ? x.display === o.display : !!o.text && x.text === o.text))) ? { ok: true } : null;
          const empty = await inPage(t.id, emptyListMessages);
          return Array.isArray(emptyBefore) && Array.isArray(empty) && empty.some((m) => !emptyBefore.includes(m)) ? { ok: true } : null;
        }, 5000);
        // simple: our row (id, name whole or cut, mask; a longer name beside it is not ours) is off a list that is drawn
        // (other rows with the recipe's control, or an empty-list message). A list that never comes back is "unverified".
        const simpleGone = () => retry(async () => {
          if (!onDomain(await tabUrl(), a.domains) || await inPage(t.id, looksLikeLogin).catch(() => true)) return null;
          if (pageMode && !sameList(await tabUrl())) return null;
          const f = await inPage(t.id, listKeyRows, finderArg).catch(() => null);
          if (!f || typeof f !== "object") return null;
          // goneStatus: only our one row seen ended proves it (the site keeps the row); a look without it proves nothing
          if (goneStatus) return f.present && f.ended ? { ok: true } : null;
          if (f.present) return f.ours.length && f.ours.every((x) => /revoked|inactive|disabled|deleted/i.test(x)) ? { ok: true } : null;
          // the list-response proof: an answer after our press that still lists our key = not gone yet (waited for); a
          // keys-list answer after our press without it = gone (matchedBy list-response)
          const lv = await traceLook();
          if (lv === "ours") return null;
          if (lv === "absent") return { ok: true, by: "list-response" };
          if (f.rows > 0 && f.drawn > 0) return { ok: true };
          // method auto names no row control, so "drawn" is the Playwright runner's rule (revoke_auto.ts back()): a row of
          // our list that was there before the press, and is not ours, is drawn again
          if (auto && f.rows > 0 && Array.isArray(rowsBefore)) {
            const mine = (x) => !!a.name && squash(x.text).toLowerCase().includes(squash(a.name).toLowerCase());
            const others = rowsBefore.filter((x) => !mine(x) && x.text);
            const now = await inPage(t.id, listKeyRows, rowBoxArg).catch(() => null);
            if (others.length && Array.isArray(now) && now.some((x) => others.some((o) => o.text === x.text))) return { ok: true };
          }
          const m = await inPage(t.id, emptyListMessages).catch(() => null);
          return Array.isArray(m) && m.length > 0 ? { ok: true } : null;
        }, 5000);
        if (!auto) {
          const ep = await finishByEmail();
          if (ep) return ep;
        }
        const proof = simple ? simpleGone : goneCheck;
        let gone = await proof();
        if (!gone) {
          leavingTab(t.id);
          // with openVia, the list is reached again the same way (Playwright's reachList): its address, then the links
          if (openVia.length) await chrome.tabs.update(t.id, { url: listUrl }).catch(() => {});
          else await chrome.tabs.reload(t.id).catch(() => {});
          await traceArm();
          await sleep(500);
          await waitLoaded(t.id).catch(() => {});
          if (openVia.length) { await onSite(); await pressOpenVia(8, 1500); }
          await stableRows(t.id, 10000, rowBoxArg).catch(() => {});
          gone = await proof();
        }
        if (!gone && confirmUncertain) throw new RunError("step-failed", confirmUncertain + " — and the keys list doesn't prove the row is gone", where);
        if (!gone && await unhandled()) throw new RunError("confirm-unhandled", UNHANDLED, where);
        // Tab hygiene: a successful revoke closes its own tab (the row is gone, copies are cleaned);
        // a refusal keeps it — the human may want to see the dialog the recipe wouldn't answer.
        leavingTab(t.id);
        await chrome.tabs.remove(t.id).catch(() => {});
        return { data: { revoked: !!gone, ...(simple && !gone ? { unverified: true } : {}), by: r.by, display: r.display, rowText: r.rowText, confirmLost: !!confirmUncertain, ...(r.found ? { found: { ...r.found, confirmed: r.found.clear ? "none" : a.sure === true ? "flag" : "none" } } : {}) } };
        })());
      } finally {
        if (revokeBusy === revokeToken) revokeBusy = false;
        if (g) await g.release();
        if (t) {
          nativeDialogTabs.delete(t.id);
          tabKeyRe.delete(t.id);
          jobTabs.delete(t.id);
          if (dbgAttached.has(t.id)) { await chrome.debugger.detach({ tabId: t.id }).catch(() => {}); dbgAttached.delete(t.id); }
        }
      }
    }
    case "canary": {
      // Replay a recipe up to (not including) the step that creates a key, then back out.
      // Proves every step still works without minting anything.
      const recipe = a.recipe;
      const t = opt.tab;
      if (!t) throw new Error("canary needs its tab");
      const report = { site: recipe.site, steps: [], status: "ok" };
      if (!onDomain(recipe.startUrl, recipeDomains(recipe))) return { data: { ...report, status: "broken", reason: "off-domain start page" } };
      await hookSites(domainOrigins(recipeDomains(recipe)));
      await chrome.tabs.update(t.id, { url: recipe.startUrl, active: true });
      await sleep(400);
      let tab = await waitLoaded(t.id);
      await sleep(1200); // SPA login walls render after load
      if (await isLoginPage(t.id, recipe)) return { data: { ...report, status: "needs-login", at: (await chrome.tabs.get(t.id)).url } };
      const mintAt = recipe.steps.findIndex((s) => s.mints);
      if (mintAt < 0) return { data: { ...report, status: "broken", reason: "recipe has no step marked mints:true" } };
      for (let i = 0; i <= mintAt; i++) {
        let step = recipe.steps[i];
        if (step.value) step = { ...step, value: step.value.replace("{label}", "keystand-canary") };
        const ds = step.action === "goto" ? (onDomain(step.url, recipeDomains(recipe)) ? "ok" : "off") : await domainState(t.id, recipe);
        if (ds === "login") { report.status = "needs-login"; report.at = (await chrome.tabs.get(t.id)).url; break; }
        if (ds === "off") { report.status = "broken"; report.failedAt = i; report.reason = "off-domain"; break; }
        if (step.action === "goto") {
          await chrome.tabs.update(t.id, { url: step.url });
          await sleep(300);
          await waitLoaded(t.id);
          report.steps.push({ i, action: "goto", ok: true });
          continue;
        }
        if (step.action === "checkPerms") { // ticks the default perms (harmless: nothing is created before the mint)
          const ok = await applyPerms(t.id, recipe, step.scope, null, { step: i, action: "checkPerms" }, mintAt).catch(() => null);
          report.steps.push({ i, action: "checkPerms", ok: !!ok });
          if (!ok) { report.status = "broken"; report.failedAt = i; break; }
          continue;
        }
        const dry = i === mintAt;
        const r = await retry(() => inPage(t.id, doStep, { ...step, dryRun: dry }), 10000);
        report.steps.push({ i, action: step.action, text: step.text || step.selector, ok: !!r, ...(dry ? { mints: true, clicked: false } : {}) });
        if (!r) {
          if (await isLoginPage(t.id, recipe)) { report.status = "needs-login"; report.at = (await chrome.tabs.get(t.id)).url; break; }
          report.status = "broken"; report.failedAt = i; break;
        }
        if (!dry) {
          await sleep(700);
          tab = await waitLoaded(t.id);
          if (onLoginPage(tab.url, recipe)) { report.status = "needs-login"; report.at = tab.url; break; }
        }
      }
      // Back out of any open dialog without creating anything.
      let cleanup = "left page";
      for (const text of ["Cancel", "Close"]) {
        const c = await inPage(t.id, doStep, { action: "click", text }).catch(() => null);
        if (c && c.ok) { cleanup = `clicked ${text}`; break; }
      }
      report.cleanup = cleanup;
      if (recipe.keysPage) {
        await chrome.tabs.update(t.id, { url: recipe.keysPage });
        await sleep(400);
        await waitLoaded(t.id);
        const rows = await stableRows(t.id, 8000);
        report.keyRows = rows ? rows.length : 0;
      }
      report.account = await readAccount(t.id, recipe).catch(() => null);
      return { data: report };
    }
    case "manual": { // `keystand add <site> --browser`: a paste box in the popup for this site (8798 only)
      // The human pastes the key there; it goes popup -> background -> POST /manual with this job's single-use token,
      // never through the CLI or the agent. Nothing is read from any page.
      if (!opt.next || !a.manual || typeof a.manual.token !== "string" || !a.manual.token) throw new Error("manual needs a token from keystand");
      await saveManual(job.site || a.site, a.recipe || null, a.manual.token, "add", a.keyRegex);
      let opened = false;
      try { await chrome.action.openPopup(); opened = true; } catch (_) { /* no focused window: the badge says KEY */ }
      return { data: { opened } };
    }
    default:
      throw new Error(`Unknown command ${job.cmd}`);
  }
}

// ---------- agent jobs from the local helper ----------
// Is keystand's helper (8798) running? Any answer counts (it may refuse an unpaired caller); only no answer is "down".
async function nextUp() {
  try { await fetch(`${NEXT}/health`, { headers: HDR }); return true; } catch (_) { return false; }
}

// The jobs that are a key run on a site (toolbar "working", the popup's Stop); drive commands are too quick to show.
const RUN_CMDS = new Set(["get", "revoke", "canary", "learn-mint", "webmcp-mint"]);
const asJob = (job, fn) => (RUN_CMDS.has(job.cmd) ? asRun(job.site || (job.args && job.args.site), fn) : fn());

// ---------- Job supervision (docs/job-supervision.md) ----------
// The poll loop runs ONE job at a time, inside the loop. A job that never ends (a page call Chrome never answers, e.g.
// an executeScript whose page navigated mid-call) would silence the whole extension: no polling, no reload, and the
// helper showing "busy" forever (2026-12-15: a MapTiler revoke held it for 35 minutes). So every job runs under a
// supervisor: whichever ends first, the job or an abort. An abort comes from
//   1. the helper, over the keepalive socket, the moment its caller stops waiting or it sees the job is stuck, and
//   2. this backstop deadline: the helper's own wait for the job plus a grace (a helper too old to send its wait gets
//      a generous fixed backstop per command).
// An aborted run is abandoned the way a native-prompt run is: its tabs go into stuckTabs (nothing more runs there),
// the debugger is detached and the run counters reset. Its tabs stay open (they are the human's evidence; the tab
// hygiene rules reap them), and the loop goes straight back to polling.
const JOB_GRACE_MS = 60e3;
const JOB_BACKSTOP_MS = { get: 12 * 60e3, revoke: 6 * 60e3, signin: 8 * 60e3, "learn-mint": 6 * 60e3, "webmcp-mint": 6 * 60e3 };
const JOB_BACKSTOP_DEFAULT_MS = 4 * 60e3;
let currentJob = null; // the job being run: { id, cmd, site, at, tabs, aborted, abort(kind, why) }
let lastLoopAt = Date.now(); // the poll loop's last turn: part of the pulse, proof the loop itself is alive
const claimTab = (tabId) => { if (currentJob) currentJob.tabs.add(tabId); }; // a tab this job opened

function abandonJob(ctl) {
  for (const id of ctl.tabs) { stuckTabs.add(id); jobTabs.delete(id); }
  for (const id of [...dbgAttached]) {
    dbgAttached.delete(id);
    try { chrome.debugger.detach({ tabId: id }).catch(() => {}); } catch (_) { /* gone with its tab */ }
  }
  revokeBusy = false;
  look.runs = 0; look.stop = false; runState.active = 0; runState.pastMint = 0;
  paint();
}
function superviseJob(job, work) {
  const base = Number(job.deadlineMs) > 0 ? Number(job.deadlineMs) : (JOB_BACKSTOP_MS[job.cmd] || JOB_BACKSTOP_DEFAULT_MS);
  const budget = base + JOB_GRACE_MS;
  const ctl = { id: String(job.id), cmd: String(job.cmd), site: (job.site || (job.args && job.args.site) || null), at: Date.now(), tabs: new Set(), aborted: null };
  let timer;
  const failed = new Promise((_, reject) => {
    ctl.abort = (kind, why) => {
      if (ctl.aborted) return false;
      ctl.aborted = { kind, why };
      abandonJob(ctl);
      reject(new RunError(kind, why, { action: ctl.cmd }));
      return true;
    };
    timer = setTimeout(() => ctl.abort("job-timeout",
      `${ctl.cmd} gave up after ${Math.round(budget / 1000)} s without finishing; if it already acted on the site, check there`), budget);
  });
  currentJob = ctl;
  pulseNow();
  const run = work();
  run.catch(() => {}); // a late answer from an abandoned job is dropped, never an unhandled rejection
  return Promise.race([run, failed]).finally(() => {
    clearTimeout(timer);
    if (currentJob === ctl) currentJob = null;
    lastLoopAt = Date.now();
    pulseNow();
  });
}
function abortCurrentJob(id, kind, why) { // id null = whatever is running
  if (!currentJob || (id && currentJob.id !== id)) return false;
  return currentJob.abort(kind, why);
}

// The pulse (docs/job-supervision.md): what the keepalive socket reports, so the helper knows the truth instead of
// guessing from silence: the job being run (id, command, site, start) or null, and how long since the loop last turned.
const pulseState = () => ({ t: "ka", j: currentJob ? { id: currentJob.id, c: currentJob.cmd.slice(0, 24), s: String(currentJob.site || "").slice(0, 40), at: currentJob.at } : null, lp: Math.max(0, Date.now() - lastLoopAt) });
function pulseNow() { try { if (kaSocket && kaSocket.readyState === 1) kaSocket.send(JSON.stringify(pulseState())); } catch (_) { /* best effort */ } }
// What the helper may say on the socket besides its pings: abort one job, reload the extension. Neither carries work or
// secrets, and both only take capability away. They run in the service worker's own event loop, so they land even when
// the job loop is stuck. Every helper message is answered with the pulse.
function onKeepaliveMessage(ev) {
  let m = null;
  try { m = JSON.parse(String(ev.data)); } catch (_) { /* a ping is JSON too; anything else is ignored */ }
  if (m && m.t === "abort") abortCurrentJob(typeof m.job === "string" ? m.job : null, "job-aborted", String(m.why || "the helper cancelled it").slice(0, 160));
  else if (m && m.t === "reload") setTimeout(() => chrome.runtime.reload(), 300);
  pulseNow();
}
// A call to Chrome that can hang (a page script, the debugger) gets a deadline, so a hang is an ordinary error INSIDE the
// job (its finally blocks run) instead of a wait forever. Generous: these calls normally answer in well under a second.
const INPAGE_MS = 90e3, DEBUGGER_MS = 30e3;
const NEXT_POLL_FETCH_MS = 60e3, NEXT_ANSWER_FETCH_MS = 15e3; // the helper's long-poll waits pollSeconds (25 by default)
function withDeadline(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new RunError("page-timeout", `${what} did not answer within ${Math.round(ms / 1000)} s`)), ms); })])
    .finally(() => clearTimeout(t));
}
const dbgSend = (tabId, method, params) => withDeadline(chrome.debugger.sendCommand({ tabId }, method, params), DEBUGGER_MS, "the browser debugger");

const doneJobs = new Set();
const reloadedTabs = new Set(); // job ids this SW has started (per SW lifetime): the helper's 5s requeue monitor can
// race an ack that lands just after it fires, delivering the same job twice; the second take must not run again.
let stopping = false;

// ---------- keystand (the Deno helper on 8798): pairing + the hardened, session-bound drive surface ----------
// Pairing: this extension makes a 6-digit code and a random token, registers both with the helper
// (POST /pair/request; the helper keeps only the token's hash), and shows the code (badge PAIR, popup). The human
// runs `keystand pair <code>`; from then on every /next, /ack and /result carries the token, and the helper
// answers 401 to anything without it. handleNextJob only knows the commands below (no screenshot for agents, no open
// of any URL, never every tab of the profile), and its tab commands see only the session's domains.
const hexToken = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
const extVersion = () => { try { return chrome.runtime.getManifest().version; } catch (_) { return "?"; } };

async function pairNext() {
  let p = await get("nextPair");
  if (!p || Date.now() - p.at > 10 * 60 * 1000) {
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    p = { code, token: hexToken(32), at: Date.now() };
    await set("nextPair", p);
  }
  let r;
  try {
    r = await fetch(`${NEXT}/pair/request`, {
      method: "POST", headers: HDR,
      body: JSON.stringify({ code: p.code, token: p.token, profile: (await profileEmail()) || "unknown", engine: ENGINE, version: extVersion() }),
    });
  } catch (e) {
    look.next = false;
    await paint();
    throw e;
  }
  look.next = true;
  const body = await r.json().catch(() => ({}));
  if (r.ok && body.paired) {
    await set("nextToken", p.token);
    await chrome.storage.local.remove("nextPair");
    await paint();
    return true;
  }
  await paint(); // "PAIR" until `keystand pair <code>`
  return false;
}

// ---------- work tabs: ownership, sensors and focus (docs/tabs.md) ----------
// Every drive command finds its tab by the session id the helper sends (session.id), never "the active tab": the
// default session keeps nextTabId, a named one nextTab:<id>. Only `open` makes a tab.
const WORK_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
function workOwner(a) {
  const id = a && a.session && a.session.id;
  return typeof id === "string" && WORK_ID_RE.test(id) ? id : null;
}
const workKey = (sid) => (sid ? `nextTab:${sid}` : "nextTabId");
async function workTabIds() { // tabId -> owner ("" = the default session) for every work tab this profile knows
  const all = await chrome.storage.local.get(null).catch(() => ({}));
  const out = new Map();
  for (const [k, v] of Object.entries(all || {})) {
    if (typeof v !== "number") continue;
    if (k === "nextTabId") out.set(v, "");
    else if (k.startsWith("nextTab:")) out.set(v, k.slice(8));
  }
  return out;
}
async function nextTab(sid = null, create = true) {
  const id = await get(workKey(sid));
  if (id != null) {
    let t = null;
    try { t = await chrome.tabs.get(id); } catch (_) { /* closed */ }
    if (t && t.id === id) {
      if (jobTabs.has(t.id)) throw new RunError("wrong-tab", "The session's tab is being used by a get/revoke job; nothing was done");
      const owner = (await workTabIds()).get(t.id);
      if (owner != null && owner !== (sid || "")) throw new RunError("wrong-tab", "The session's tab belongs to another session; nothing was done");
      await touchWork(sid);
      return t;
    }
    if (t) { await touchWork(sid); return t; } // a test double that answers any id
    await chrome.storage.local.remove(workKey(sid)).catch(() => {});
    if (!create) throw new RunError("tab-closed", "The session's tab was closed: keystand open <url> starts a new one");
  } else if (!create) {
    throw new RunError("tab-closed", "The session has no tab yet: keystand open <url> starts one");
  }
  let t;
  try {
    t = await chrome.tabs.create({ url: "about:blank", active: true });
  } catch (_) { // no browser window open (the last tab was closed): a window of its own
    const w = await chrome.windows.create({ url: "about:blank", focused: true });
    t = w.tabs[0];
  }
  await set(workKey(sid), t.id);
  await touchWork(sid);
  await enforceBudget(t.id);
  return t;
}

// Sensors: what happened to each work tab since the last answer (fixed event names only, never titles or URLs).
const tabEvents = new Map();
const selfSwitch = new Map(); // tabId we just made active again for the human (restoreShown) -> until when
function noteTab(tabId, ev) {
  tracePage(traceAt(tabId), ev); // popup-opened / -blocked / -adopted / -closed are page kinds too (others are ignored)
  const l = tabEvents.get(tabId) || [];
  if (l[l.length - 1] !== ev) l.push(ev);
  tabEvents.delete(tabId);
  tabEvents.set(tabId, l.slice(-8));
  while (tabEvents.size > 64) tabEvents.delete(tabEvents.keys().next().value); // closed tabs' logs don't pile up
}
function watchTabs() {
  const on = (o, f) => { try { if (o && o.addListener) o.addListener(f); } catch (_) { /* no such event here */ } };
  const T = chrome.tabs || {};
  on(T.onActivated, async ({ tabId, windowId }) => {
    const own = selfSwitch.get(tabId);
    selfSwitch.delete(tabId);
    if (own > Date.now()) return; // restoreShown giving the human their tab back, not the human switching
    const work = await workTabIds();
    for (const [id] of work) {
      if (id === tabId) continue;
      const t = await chrome.tabs.get(id).catch(() => null);
      if (t && t.windowId === windowId) noteTab(id, work.has(tabId) ? "other-session" : "switched-away");
    }
  });
  on(T.onRemoved, async (tabId) => { tabKeyRe.delete(tabId); if ((await workTabIds()).has(tabId)) noteTab(tabId, "closed"); });
  // a sign-in popup (window.open) from a run tab whose provider press trySignIn is watching
  on(T.onCreated, (tab) => {
    const w = tab && tab.openerTabId != null ? popupWatch.get(tab.openerTabId) : null;
    if (w) w.push({ id: tab.id, windowId: tab.windowId });
  });
  on(T.onReplaced, async (added, removed) => { // prerender / instant pages: the same page under a new id
    const all = await chrome.storage.local.get(null).catch(() => ({}));
    for (const [k, v] of Object.entries(all || {})) {
      if (v === removed && (k === "nextTabId" || k.startsWith("nextTab:"))) { await set(k, added); noteTab(added, "replaced"); }
    }
  });
  on(T.onAttached, async (tabId) => { if ((await workTabIds()).has(tabId)) noteTab(tabId, "moved-window"); });
  on(T.onUpdated, async (tabId, ch) => {
    if (!ch || (ch.discarded !== true && ch.frozen !== true)) return;
    if ((await workTabIds()).has(tabId)) noteTab(tabId, ch.discarded ? "discarded" : "frozen");
  });
}
watchTabs();

// In the page: is it drawn? (ISOLATED world; reads two document properties)
function pageVisibility() {
  return { visibility: String(document.visibilityState || "unknown"), focused: !!(document.hasFocus && document.hasFocus()) };
}
const pageVis = (tabId) => chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: pageVisibility })
  .then((r) => (r && r[0] && r[0].result) || null).catch(() => null);
async function tabReport(tabId, sid) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) return { session: sid || "default", closed: true, events: tabEvents.get(tabId) || [] };
  const w = await chrome.windows.get(t.windowId).catch(() => null);
  const v = /^https:/.test(String(t.url || "")) ? await pageVis(tabId) : null;
  const host = KR6.hostOf(String(t.url || ""));
  return {
    session: sid || "default", active: !!t.active, window: w ? { focused: !!w.focused, state: String(w.state || "normal") } : null,
    visibility: (v && v.visibility) || "unknown", focused: !!(v && v.focused), discarded: !!t.discarded, frozen: !!t.frozen,
    loading: t.status === "loading", ...(host && /^[a-z0-9.-]{1,253}$/.test(host) ? { host } : {}), events: tabEvents.get(tabId) || [],
  };
}
// The `tab` block of a drive answer. Its events are reported once.
async function tabBlock(tabId, sid) {
  const r = await tabReport(tabId, sid).catch(() => null);
  tabEvents.delete(tabId);
  return r ? { tab: r } : {};
}

// Focus policy (docs/tabs.md §3): a click, fill, mint or key read needs the page drawn (a hidden tab never runs
// requestAnimationFrame, so frame-loop fade-ins stay at opacity 0). Show it with the least disturbance: make it the
// active tab of its own window (and un-minimise that window); only if it is still hidden, focus that window. Returns
// what was changed, for restoreShown; throws tab-hidden (nothing done) when it can't be shown in time.
async function ensureShown(tabId, timeout = 3000) {
  const vis = async () => { const v = await pageVis(tabId); return (v && v.visibility) || "unknown"; };
  const t0 = Date.now();
  const waitVisible = async (ms) => {
    while (Date.now() - t0 < ms) {
      if ((await vis()) !== "hidden") return true;
      await sleep(100);
    }
    return (await vis()) !== "hidden";
  };
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) throw new RunError("tab-closed", "The session's tab was closed: keystand open <url> starts a new one");
  if (t.discarded) throw new RunError("tab-discarded", "Chrome discarded the session's tab to save memory: keystand open <url> again");
  if ((await vis()) !== "hidden") return null;
  const sw = { tabId, windowId: t.windowId, prevTab: null, prevWindow: null, minimized: false };
  if (!t.active) {
    const [cur] = await chrome.tabs.query({ active: true, windowId: t.windowId }).catch(() => []);
    if (cur && cur.id !== tabId) sw.prevTab = cur.id;
    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  }
  const w = await chrome.windows.get(t.windowId).catch(() => null);
  if (w && w.state === "minimized") {
    sw.minimized = true;
    await chrome.windows.update(w.id, { state: "normal" }).catch(() => {});
  }
  let ok = await waitVisible(Math.min(1500, timeout));
  if (!ok && w && !w.focused) { // covered by another window: bring this one forward (the only way it gets drawn)
    const fw = (await chrome.windows.getAll().catch(() => [])).find((x) => x.focused);
    sw.prevWindow = fw && fw.id !== w.id ? fw.id : null;
    await chrome.windows.update(w.id, { focused: true }).catch(() => {});
    ok = await waitVisible(timeout);
  }
  if (!ok) {
    await restoreShown(sw);
    throw new RunError("tab-hidden", "The session's tab could not be shown (Chrome isn't drawing it); nothing was done: bring its window forward and try again");
  }
  noteTab(tabId, "shown");
  return sw;
}
// After the action: give the human back the tab (and window) they had, unless they have moved on themselves.
async function restoreShown(sw) {
  if (!sw) return;
  try {
    const t = await chrome.tabs.get(sw.tabId).catch(() => null);
    if (sw.prevTab != null && t && t.active && t.windowId === sw.windowId) {
      selfSwitch.set(sw.prevTab, Date.now() + 1500);
      await chrome.tabs.update(sw.prevTab, { active: true }).catch(() => {});
      noteTab(sw.tabId, "restored");
    }
    if (sw.prevWindow != null) {
      const w = await chrome.windows.get(sw.windowId).catch(() => null);
      if (w && w.focused) await chrome.windows.update(sw.prevWindow, { focused: true }).catch(() => {});
    }
    if (sw.minimized) await chrome.windows.update(sw.windowId, { state: "minimized" }).catch(() => {});
  } catch (_) { /* best effort */ }
}

// Is the session's tab on the site? "ok" | "login" (a sign-in page off the site: loginGate) | "off".
async function sessionState(tab, session) {
  const st = KR6.tabState(tab.url, session, false);
  if (st !== "off") return st;
  if (!String(tab.url || "").startsWith("https:")) return "off";
  if (KR6.sensitiveHost(tab.url) && !KR6.loginOnlyHost(tab.url)) return "off";
  const looks = await inPage(tab.id, looksLikeLogin).catch(() => false);
  return KR6.tabState(tab.url, session, !!looks);
}
const LOGIN_WAIT = { status: "login", message: "The tab is on a sign-in page: run `keystand signin` (what the profile's policy allows), or the human signs in; snapshot again when it is back on the site.", next: "keystand signin" };
// The tab left the session's domains (a redirect, usually): say where to, by host only (the helper words the message).
function offTab(tab) {
  const host = KR6.hostOf(String((tab && tab.url) || ""));
  return { status: "off", ...(host && /^[a-z0-9.-]{1,253}$/.test(host) ? { host } : {}) };
}

// A control shown only on hover (opacity 0 / visibility hidden until its row is hovered, or fading in): hover it,
// wait for the transition and look again; if the page's own CSS reveals it on :hover (which a synthetic event can't
// trigger), it counts as visible. Anything else stays hidden (decoys). tg: refTarget's answer for this mark.
// First the page settles (docs/tabs.md §4): the tab is drawn (ensureShown ran), so a fade-in runs; wait for its
// animations, then look again a few times (a frame-loop fade, framer-motion style, has no Animation object).
async function revealIfHidden(tabId, a, mark, tg) {
  const fading = (x) => !!x && x.ok && x.visible === false && /^(opacity:0|visibility:hidden)$/.test(String(x.hiddenReason || ""));
  if (!fading(tg)) return tg;
  const look = () => inIsolated(tabId, KR6.refTarget, { ref: a.ref, epoch: a.epoch || null, mark, fill: false }).catch(() => null);
  await inIsolated(tabId, KR6.settleTarget, { mark, max: 2000 }).catch(() => null);
  for (let i = 0; i < 9; i++) {
    const seen = await look();
    if (!seen || !seen.ok) return tg;
    if (seen.visible !== false) return { ...seen, revealedBy: "settled" };
    if (!fading(seen)) return seen;
    await sleep(150);
  }
  return revealIfHover(tabId, a, mark, tg);
}
// "Couldn't click e12" says why in a fixed word, never page text (doStep's own reason can quote labels).
function stepWhyKind(r) {
  const w = String((r && r.why) || "");
  if (!r) return "page-error";
  if (r.ambiguous || /elements match/.test(w)) return "ambiguous";
  if (r.selectorMiss || /^not found|matched nothing/.test(w)) return "not-found";
  if (/^not visible|not a visible/.test(w)) return "not-visible";
  if (/disabled/.test(w)) return "disabled";
  if (/no synthetic gesture|no effect/.test(w)) return "no-effect";
  if (/option not found|select (left|went|shows)/.test(w)) return "option-not-set";
  if (/^(no-field|group-not-filled|not-a-code-field|code-field-unknown)$/.test(w)) return "code-field";
  if (/^threw|Cannot access|Frame|No tab|tab was closed/i.test(w)) return "page-error";
  return "unknown";
}
async function revealIfHover(tabId, a, mark, tg) {
  if (!tg || !tg.ok || tg.visible !== false || !/^(opacity:0|visibility:hidden)$/.test(String(tg.hiddenReason || ""))) return tg;
  const h = await inIsolated(tabId, KR6.hoverReveal, { mark }).catch(() => null);
  if (!h || !h.ok) return tg;
  const again = await inIsolated(tabId, KR6.refTarget, { ref: a.ref, epoch: a.epoch || null, mark, fill: false }).catch(() => null);
  if (!again || !again.ok) return tg;
  if (again.visible !== false) return { ...again, revealedBy: "hover" };
  if (!/^(opacity:0|visibility:hidden)$/.test(String(again.hiddenReason || ""))) return again;
  const css = await inIsolated(tabId, KR6.hoverRuleReveals, { mark }).catch(() => null);
  return css && css.ok ? { ...again, visible: true, hiddenReason: null, revealedBy: "hover-css" } : again;
}

// Cookie / consent banners on a sign-in page: declined or closed, never accepted (KR6.declineConsent, in every frame).
async function declineBanners(tabId) {
  try {
    const out = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: "ISOLATED", func: KR6.declineConsent, args: [{ hide: true }] });
    return out.reduce((s, r) => ({ found: s.found + ((r && r.result && r.result.found) || 0), gone: s.gone + ((r && r.result && r.result.gone) || 0), hidden: s.hidden + ((r && r.result && r.result.hidden) || 0) }), { found: 0, gone: 0, hidden: 0 });
  } catch (_) {
    return null;
  }
}

// ---- drive on sign-in pages (docs/agent-sign-in.md "Driving sign-in pages") ----
// Login pages are not a categorical block: on the site's own domains, snapshot/look/click/fill work when the job's
// policy (computed by the helper for this profile, like a get job's; none = deny) allows sign_in, or sign_up on a
// sign-up page. Never: a page with a stop line (CAPTCHA, phone, passkey, payment, authenticator), a password field
// (never filled, never read), a CAPTCHA/phone/payment/passkey control, any fill but {email} into an email field or
// {code} into a code field. Provider pages (Google, GitHub, Microsoft) and sign-in pages off the site's domains get
// no raw drive action at all: only `keystand signin` acts on a provider page, exactly as a get job's sign-in does.
const SIGNIN_FILLS = ["{email}", "{code}"];
const signinView = (gate) => ({ page: gate.ok.page, policy: polView(gate.ok.pol), next: "keystand signin",
  note: "a sign-in page: `keystand signin` runs the policy-gated routine; click/fill here only as the policy allows (never a password); nothing done here is recorded into a recipe" });
const polView = (p) => ({ sign_in: p.sign_in, sign_up: p.sign_up, accept_terms: p.accept_terms, email_codes: p.email_codes, magic_links: p.magic_links, sso_providers: p.sso_providers, consent: p.consent, trusted_clicks: p.trusted_clicks });
function loginRefusal(why, o = {}) {
  const pol = signInPolicy(o.policy);
  const base = { status: "login", where: o.where || "site", policy: polView(pol) };
  if (why === "provider") {
    return { ...base, where: "provider", provider: o.provider, next: "keystand signin",
      message: `The tab is on ${o.provider}'s sign-in page: raw drive actions are off-limits there. Run \`keystand signin\`: it picks this Chrome profile's own account in the chooser and accepts a basic-identity consent, only as the policy allows (sign_in${o.provider !== "unknown" ? `, sso_providers has ${o.provider}: ${pol.sso_providers.includes(o.provider) ? "yes" : "no"}` : ""}).` };
  }
  if (why === "off-site") {
    return { ...base, where: "off-site", next: null,
      message: "The tab is on a sign-in page off the site's domains (not a known provider): the human signs in there; snapshot again when it is back on the site." };
  }
  if (why === "stop") {
    return { ...base, stop: o.stop, next: null,
      message: `The sign-in page shows a stop line (${o.stop}): CAPTCHAs, phone/SMS, passkeys, authenticator codes and payment are the human's. Snapshot again when the tab is back on the site.` };
  }
  const page = o.signup ? "sign-up" : "sign-in", need = o.signup ? "sign_up" : "sign_in";
  return { ...base, page, need, next: null,
    message: `The tab is on a ${page} page and this Chrome profile's policy has ${need} off, so the agent may not act here. The human signs in, or allows it at a terminal: keystand settings set ${need} on [--profile EMAIL].` };
}
// Is the on-site tab a sign-in page? The session recipe's loginPatterns, else the login detector (CLAUDE.md).
async function siteLoginPage(t, s) {
  const pats = Array.isArray(s.loginPatterns) ? s.loginPatterns : [];
  if (pats.some((p) => typeof p === "string" && p && String(t.url || "").includes(p))) return true;
  return !!(await inPage(t.id, looksLikeLogin).catch(() => false));
}
// The page-level gate: {refuse: data} or {ok: {page, signup, pol}}. `force`: treat the page as a sign-in page
// ({email}/{code} fills: a "check your email for a code" page may not look like a login form).
async function loginGate(t, st, a, force = false) {
  const pol = signInPolicy(a.policy);
  const provider = signInProvider(t.url) || (KR6.loginOnlyHost(t.url) ? "unknown" : null);
  if (provider) return { refuse: loginRefusal("provider", { provider, policy: a.policy }) };
  if (st === "login") return { refuse: loginRefusal("off-site", { policy: a.policy }) };
  if (!force && !(await siteLoginPage(t, a.session))) return null;
  const p = await inSignIn(t.id, { where: "site", probe: true }).catch(() => null);
  if (!p || !p.probe) return { refuse: { ...loginRefusal("stop", { stop: "page-error", policy: a.policy }) } };
  if (p.stop) return { refuse: loginRefusal("stop", { stop: p.stop, policy: a.policy }) };
  if (!pol[p.signup ? "sign_up" : "sign_in"]) return { refuse: loginRefusal("policy", { signup: p.signup, policy: a.policy }) };
  return { ok: { page: p.signup ? "sign-up" : "sign-in", signup: !!p.signup, combined: !!p.combined, pol } };
}
// The element-level check for a click/fill on a sign-in page (the target is marked). null = allowed, else why not.
async function loginTargetProblem(t, a, gate, mark, cmd) {
  const p = await inSignIn(t.id, { where: "site", probe: true, mark }).catch(() => null);
  if (!p || !p.probe || !p.el) return "couldn't inspect the element";
  if (p.stop) return `the page shows a stop line (${p.stop})`;
  const el = p.el, pol = gate.pol;
  if (el === "password") return "never a password field (the agent never types, reads or clicks one)";
  if (["captcha", "phone", "payment", "passkey"].includes(el)) return `${el} controls are the human's`;
  if (cmd === "fill") {
    if (a.raw === "{email}") {
      if (el !== "email") return "{email} goes only into an email field";
      if (!pol.email_codes && !pol.magic_links) return "the policy has email_codes and magic_links off";
      return null;
    }
    if (a.raw === "{code}") {
      if (el !== "code") return "{code} goes only into a code field";
      if (!pol.email_codes) return "the policy has email_codes off";
      return null;
    }
    return "on a sign-in page fill types only {email} (this profile's email, into an email field) or {code} (the emailed code, into a code field)";
  }
  // a sign-up page, or one page for both logging in and signing up (its terms box beside the provider buttons)
  if (el === "terms" && !(pol.sign_up && pol.accept_terms && (gate.signup || p.combined))) return "a terms checkbox needs a sign-up (or combined log-in / sign-up) page with sign_up and accept_terms on";
  if (el === "sso") {
    if (!pol.sso_providers.includes(p.provider)) return `sso_providers doesn't include ${p.provider}`;
    const listed = a.session && a.session.signIn && Array.isArray(a.session.signIn.sso) ? a.session.signIn.sso : [];
    // a provider the recipe doesn't list may create a second account: generic SSO counts as a sign-up (as in get jobs)
    if (!listed.includes(p.provider) && !pol.sign_up) return `the recipe doesn't list ${p.provider} SSO (signIn.sso), so it counts as a sign-up and sign_up is off`;
  }
  return null;
}

async function sessionTab(a, need = "ok") {
  const s = a.session;
  if (!s || !Array.isArray(s.domains) || !s.domains.length) throw new RunError("no-session", "Drive commands need a session (keystand session start <site>)");
  const sid = workOwner(a);
  const t = await nextTab(sid, false); // this session's own tab; tab-closed / wrong-tab otherwise (docs/tabs.md)
  if (t.discarded) throw new RunError("tab-discarded", "Chrome discarded the session's tab to save memory: keystand open <url> again");
  const st = await sessionState(t, s);
  if (st === "off") throw new RunError("tab-navigated-away", `The tab is not on ${s.site}'s domains; refused (open a page of the site first)`);
  return { t, st, s, sid };
}

// check.headers (a few literal, non-secret headers an API requires, e.g. X-Runway-Version), only when every one passes
// the recipe lint's rule (src/core/recipe/lint_v1.ts checkHeadersProblems); otherwise none are sent.
function checkExtraHeaders(chk) {
  const h = chk && chk.headers;
  if (!h || typeof h !== "object" || Array.isArray(h)) return {};
  const names = Object.keys(h);
  const auth = String(chk.header || "Authorization").toLowerCase();
  const RESERVED = /^(authorization|proxy-.*|cookie|set-cookie|host|content-length|content-type|transfer-encoding|connection|user-agent|origin|referer|sec-.*|x-forwarded-.*|x-real-ip|forwarded|te|upgrade|keep-alive|expect)$/i;
  const ok = names.length <= 4 && names.every((n) => /^[A-Za-z][A-Za-z0-9-]{1,40}$/.test(n) && !RESERVED.test(n) && n.toLowerCase() !== auth
    && typeof h[n] === "string" && /^[A-Za-z0-9 ._:\/=,;+-]{1,100}$/.test(h[n]));
  return ok ? Object.fromEntries(names.map((n) => [n, h[n]])) : {};
}
async function checkInExtension(recipe, key) {
  // A recipe whose check host isn't baked into the helper: the extension (host access to the recipe's own
  // domains) calls it. The key is never sent back. Only the domains the job names (the helper narrows them to the one
  // host its domain ceiling allowed), never the start page's domain as a fallback.
  const chk = recipe && recipe.check;
  const doms = Array.isArray(recipe && recipe.domains) ? recipe.domains : [];
  if (!chk || !doms.length || !onDomain(chk.url, doms)) return { valid: null, why: "no check on the recipe's domains" };
  const method = chk.method || "GET";
  if (!["GET", "POST"].includes(method)) return { valid: null, why: "unsupported method" };
  const headers = { ...checkExtraHeaders(chk), [chk.header || "Authorization"]: String(chk.value || "Bearer {key}").replace("{key}", key) };
  let body;
  if (method === "POST" && chk.body != null) { body = String(chk.body).replace("{key}", key); headers["Content-Type"] = "application/json"; }
  try {
    const r = await fetch(chk.url, { method, headers, body, credentials: "omit", redirect: "error" });
    return { valid: r.status >= 200 && r.status < 300 ? true : [401, 403].includes(r.status) ? false : null, status: r.status };
  } catch (_) {
    return { valid: null, why: "network" };
  }
}

// docs/research/prompt-injection.md §5.1: text on the page a human can't see (hidden, off-screen, sr-only, comments,
// shadow roots...), for the helper's sanitizer; it is never shown to the agent as is.
async function hiddenProbe(tabId) {
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: KRI.hiddenTextProbe, args: [{}] });
    return r && r.result && Array.isArray(r.result.hidden) ? r.result.hidden : [];
  } catch (_) {
    return [];
  }
}
// §5.4: what the learn-time check needs about a target: the snapshot ref (role, accessible name, from the helper) and
// what refTarget saw (attributes, never the value; visibility; the visible text of a non-field)
function learnElement(ref, tg) {
  const field = ["input", "select", "textarea"].includes(tg.tag);
  return {
    role: (ref && ref.role) || null, name: (ref && ref.name) || null, text: field ? null : tg.text || null,
    visible: tg.visible !== false, hiddenReason: tg.hiddenReason || null, disabled: !!tg.disabled,
    inputType: tg.inputType || null, placeholder: tg.placeholder || null, autocomplete: tg.autocomplete || null,
    nameAttr: tg.name || null, id: tg.id || null,
  };
}

async function handleNextJob(job, trace = null) {
  const a = job.args || {};
  switch (job.cmd) {
    case "info": // only what the agent needs: no tabs, no hosts, no user agent
      return { data: { profile: await profileEmail(), version: extVersion(), engine: ENGINE } };
    case "tab": { // `keystand session status`: this session's tab, from the sensors (docs/tabs.md §1); changes nothing
      const sid = workOwner(a);
      const id = await get(workKey(sid));
      if (id == null) return { data: { tab: { session: sid || "default", none: true, events: [] } } };
      return { data: await tabBlock(id, sid) };
    }
    case "open": {
      const why = KR6.driveOpenProblem(a.url, a.session);
      if (why) throw new RunError("open-refused", `open refused: ${why}`);
      await needConsent();
      await hookSites(domainOrigins(a.session.domains));
      const sid = workOwner(a);
      const t = await nextTab(sid, true); // only open makes a session's tab
      await chrome.tabs.update(t.id, { url: a.url, active: true });
      await sleep(400);
      const loaded = await waitLoaded(t.id);
      const st = await sessionState(loaded, a.session);
      const tb = await tabBlock(t.id, sid);
      return { data: st === "ok" ? { status: "ok", url: loaded.url, title: loaded.title, ...tb } : st === "login" ? { ...LOGIN_WAIT, ...tb } : { ...offTab(loaded), ...tb } };
    }
    case "snapshot": {
      const { t, st } = await sessionTab(a);
      const gate = await loginGate(t, st, a);
      if (gate && gate.refuse) return { data: gate.refuse };
      const show = Array.isArray(a.showValues) ? a.showValues.map(String).filter((v) => !KR6.fillProblem(v)).slice(0, 16) : [];
      // A single-page app may still be drawing its shell (Ideogram after sign-in): an answer with no ref at all is
      // taken again a few times while the page loads or settles, then given as it is.
      // And one still adding elements (a toolbar drawn after the main content), or loaded under 2 s ago, gets up to 2.5 s.
      let res = null;
      await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "ISOLATED", func: domSettled, args: [{ quiet: 400, minAge: 2000, max: 2500 }] }).catch(() => null);
      for (let i = 0; i < 6; i++) {
        if (i) { await sleep(700); await waitLoaded(t.id).catch(() => {}); }
        [res] = await chrome.scripting.executeScript({ target: { tabId: t.id }, world: "ISOLATED", func: snapshotPage, args: [{ showValues: show, ...(typeof a.maskRegex === "string" && a.maskRegex ? { maskRegex: a.maskRegex } : {}) }] });
        if (res && res.error) throw new Error(String(res.error.message || res.error));
        if (res && res.result && Object.keys(res.result.refs || {}).length) break;
      }
      const webmcp = a.webmcp === true ? await inPage(t.id, KR6.webmcpScan).catch(() => null) : null;
      return { data: { status: "ok", ...(res && res.result), ...(webmcp ? { webmcp } : {}), hidden: await hiddenProbe(t.id), ...(gate ? { signin: signinView(gate) } : {}), ...(await tabBlock(t.id, workOwner(a))) } };
    }
    case "look": {
      const { t, st } = await sessionTab(a);
      const gate = await loginGate(t, st, a);
      if (gate && gate.refuse) return { data: gate.refuse };
      return { data: { status: "ok", ...(await inPage(t.id, describePage, typeof a.maskRegex === "string" && a.maskRegex ? { maskRegex: a.maskRegex } : null)), hidden: await hiddenProbe(t.id), ...(gate ? { signin: signinView(gate) } : {}), ...(await tabBlock(t.id, workOwner(a))) } };
    }
    case "clear": { // forget in-page run state (baseline keys, pre-mint snapshots): for recovering a
      // hand-driven page where doStep scans after the mint swallowed the new key into "already seen"
      const { t, st } = await sessionTab(a);
      if (st === "login") return { data: LOGIN_WAIT };
      return { data: { status: "ok", cleared: await inPage(t.id, clearRunState) } };
    }
    case "click":
    case "fill": {
      const { t, st, sid } = await sessionTab(a);
      const signinFill = job.cmd === "fill" && SIGNIN_FILLS.includes(a.raw);
      const gate = await loginGate(t, st, a, signinFill);
      if (gate && gate.refuse) return { data: gate.refuse };
      if (gate && job.cmd === "click" && a.mint) throw new RunError("signin-refused", `click ${a.ref} --mint refused: the tab is on a ${gate.ok.page} page`);
      let value = null;
      if (job.cmd === "fill" && !signinFill) {
        if (gate) throw new RunError("signin-refused", `fill ${a.ref} refused on a ${gate.ok.page} page: only {email} (into an email field) or {code} (into a code field)`);
        const why = KR6.fillProblem(a.raw);
        if (why) throw new RunError("fill-refused", `fill refused: ${why}`);
        value = KR6.renderFill(a.raw, String(a.label || "keystand"));
      }
      // the page must be drawn before anything is judged or done (docs/tabs.md §3); the human's tab comes back after
      let shown = await ensureShown(t.id);
      try {
        const mark = newMark();
        let tg = await inIsolated(t.id, KR6.refTarget, { ref: a.ref, epoch: a.epoch || null, mark, fill: job.cmd === "fill" });
        if (!tg || !tg.ok) throw new RunError(tg && tg.why === "stale-ref" ? "stale-ref" : "ref-failed", `${job.cmd} ${a.ref}: ${(tg && tg.why) || "page error"}${tg && tg.why === "stale-ref" ? " (snapshot again)" : ""}`);
        // The mint gate (CLAUDE.md): a plain click on what looks like a create-key control is refused before anything
        // happens; some sites mint on the first click (Hyperbolic). The create click is `click <ref> --mint` (or, while
        // learning, `learn mint <ref>`), which a human approves.
        if (job.cmd === "click" && !a.mint && !gate) {
          const ri = a.learn || a.refInfo || {};
          const why = KR6.mintLikeClick({ role: ri.role || null, name: ri.name || null, text: tg.text, ariaLabel: tg.ariaLabel, tag: tg.tag,
            href: tg.href, opener: tg.opener, keysPage: tg.keysPage, keyDialog: tg.keyDialog });
          if (why) {
            inPage(t.id, KR6.clearMark, mark).catch(() => {});
            throw new RunError("needs-mint", KR6.mintGateMessage(String(a.ref), why, !!a.learn));
          }
        }
        // a target at opacity 0 / visibility hidden: let the page settle (fade-ins), hover it, read its :hover rules; a
        // decoy stays hidden (docs/tabs.md §4). For every click and fill, learning or not.
        if (tg.visible === false) tg = await revealIfHidden(t.id, a, mark, tg);
        // §5.4, every drive click and fill (learning or not; on a sign-in page the sign-in gate decides, below): no
        // destructive/risky click (a key row's delete button is `rowclick`, which pins the row and asks the human), no
        // fill into an email/URL/webhook/member field, nothing a human can't see; refused BEFORE acting
        if (!signinFill && (a.learn || !gate)) {
          const purpose = job.cmd === "click" ? (a.mint && !a.learn ? "mint" : "click") : tg.type === "select" ? "select" : "fill";
          const v = KRI.learnStepProblem(purpose, learnElement(a.learn || a.refInfo, tg), { value: job.cmd === "fill" ? String(a.raw) : undefined, domains: a.session.domains });
          if (v.block) {
            inPage(t.id, KR6.clearMark, mark).catch(() => {});
            const rowclick = !a.learn && /destructive/.test(v.block) ? "; a delete/revoke button in a key row is clicked with `keystand rowclick <site key id> <button text>`" : "";
            throw new RunError(a.learn ? "learn-refused" : "drive-refused", `${job.cmd} ${a.ref} refused: ${v.block}${rowclick}`);
          }
        }
        // Before clicking, if this click may open a native JS dialog (confirm/alert), attach so the dialog is seen
        // and answered (docs/native-prompts.md): Cancel, unless the drive command's nativeConfirm (else the recipe's
        // revoke.nativeConfirm) is text that the confirm's message contains. "OK" alone no longer accepts anything.
        if (job.cmd === "click") {
          const nc = a.nativeConfirm || (a.recipe && a.recipe.revoke && a.recipe.revoke.nativeConfirm);
          const destructive = /^(delete|revoke|remove|confirm|ok|yes)/i.test(
            String((tg && (tg.text || tg.ariaLabel || tg.title)) || "")
          );
          // Always prepare for a native dialog when clicking destructive controls (delete/revoke/remove)
          // or when the recipe explicitly declares nativeConfirm. If no dialog opens, the expectation
          // just expires harmlessly. This prevents the page freeze that kills the SW.
          if (nc || destructive) {
            try {
              if (!dbgAttached.has(t.id)) {
                await chrome.debugger.attach({ tabId: t.id }, "1.3");
                dbgAttached.add(t.id);
              }
              await chrome.debugger.sendCommand({ tabId: t.id }, "Page.enable", {}).catch(() => {});
            } catch (_) { /* may already be attached */ }
            expectNativeDialog(t.id, typeof nc === "string" ? nc : null);
          }
        }
        if (gate) {
          const no = await loginTargetProblem(t, a, gate.ok, mark, job.cmd);
          if (no) {
            inPage(t.id, KR6.clearMark, mark).catch(() => {});
            throw new RunError("signin-refused", `${job.cmd} ${a.ref} refused on a ${gate.ok.page} page: ${no}`);
          }
          if (signinFill) { // the value is the profile's email or the emailed code: rendered here, never returned
            const s = a.session, ec = (s.signIn && s.signIn.emailCode) || {};
            if (a.raw === "{email}") value = await profileEmail();
            else if (!ec.from) {
              inPage(t.id, KR6.clearMark, mark).catch(() => {});
              throw new RunError("signin-refused", `fill ${a.ref} {code} refused: no sender (the recipe's signIn.emailCode.from); use keystand signin --route email (it presses send-code itself and finds the sender), or --email-from SENDER`);
            } else {
              const out = await gmailFetch({ from: ec.from, since: ec.since || 10, want: "code", domains: s.domains || [], policy: signInPolicy(a.policy) }, {}, t.id).catch(() => null);
              value = out && out.code ? String(out.code) : null;
            }
            if (!value) {
              inPage(t.id, KR6.clearMark, mark).catch(() => {});
              throw new RunError("signin-refused", `fill ${a.ref} ${a.raw} refused: ${a.raw === "{email}" ? "this Chrome profile has no email" : "no emailed code found"}`);
            }
          }
        } else if (signinFill) {
          throw new RunError("fill-refused", `fill refused: ${a.raw} is only for a sign-in page`);
        }
        // a --mint click marks the dialog it sits in (mints): a key the same dialog then shows (masked until its eye
        // button is pressed, Hyperbolic) is read there by readkey
        const step = job.cmd === "click" ? { action: "click", selector: `[data-keystand-t="${mark}"]`, ...(a.mint ? { mints: true } : {}) }
          : tg.type === "select" ? { action: "select", selector: `[data-keystand-t="${mark}"]`, option: value }
          : { action: "fill", selector: `[data-keystand-t="${mark}"]`, value };
        // click --mint (the human approved it in the popup): the "before" picture is taken right before this click and
        // kept for readkey, so later drive clicks (a "Show key" button) can't swallow the new key into "already seen"
        const mint = job.cmd === "click" && a.mint ? a.mint : null;
        if (mint) {
          const baseline = (await inPage(t.id, markPreMint, { prefix: String(mint.prefix || ""), keyRegex: mint.keyRegex || null, shortKeyMin: KRI.shortKeyRegexMin(mint.keyRegex) || 0 }).catch(() => null)) || [];
          nextMints.set(a.session.site, { baseline, at: Date.now(), tabId: t.id });
          runState.pastMint++;
        } else if (job.cmd === "click") {
          // a click after this session's approved mint (an eye / "Show" button): note which elements show a masked
          // value now, so readkey can take the key that replaces the mask there (KR6.markMasked)
          const pm = nextMints.get(a.session.site);
          if (pm && pm.tabId === t.id && Date.now() - pm.at < 30 * 60 * 1000) await inPage(t.id, KR6.markMasked).catch(() => 0);
        }
        // what is open before a plain click (menus, popovers, <body>'s portals): if the click opened one, the tab stays
        // shown afterwards (below)
        const popsBefore = job.cmd === "click" && shown ? await inPage(t.id, openPopups).catch(() => null) : null;
        let r;
        try {
          if (signinFill && a.raw === "{code}") {
            // the emailed code into the code field; one box of a split code (Zilliz) gets the whole group filled, one
            // character per box (signInPage fillCode), never the whole code in the first box
            const f = await inSignIn(t.id, { where: "site", fillCode: value, mark }).catch(() => null);
            r = f && f.filled ? { ok: true } : { ok: false, why: (f && f.why) || "code-field-unknown" };
          } else {
            r = await inPage(t.id, doStep, step).catch((e) => ({ ok: false, why: String(e && e.message || e) }));
          }
        } finally {
          if (mint) runState.pastMint--;
        }
        inPage(t.id, KR6.clearMark, mark).catch(() => {});
        if (!r || !r.ok) throw new RunError("step-failed", `Couldn't ${job.cmd} ${a.ref} (${stepWhyKind(r)})`);
        await sleep(800);
        const loaded = await waitLoaded(t.id);
        const st2 = await sessionState(loaded, a.session);
        const target = a.learn ? { target: learnElement(a.learn, tg) } : {};
        // A click that opened a menu or popover (a row's "Actions"): the work tab stays shown. Many menus close when the
        // window loses focus, so bringing the human's tab back would close it before the agent's next snapshot or click
        // (Kimi console, 2026-12-08: the row menu's items never showed).
        if (popsBefore) {
          const popsAfter = await inPage(t.id, openPopups).catch(() => null);
          if (popsAfter && (popsAfter.open > popsBefore.open || popsAfter.kids > popsBefore.kids)) { noteTab(t.id, "shown"); shown = null; }
        }
        await restoreShown(shown);
        shown = null;
        const tb = await tabBlock(t.id, sid);
        if (gate) return { data: st2 === "ok" ? { status: "ok", url: loaded.url, title: loaded.title, signin: signinView(gate), ...tb } : st2 === "login" ? { ...LOGIN_WAIT, ...tb } : { ...offTab(loaded), ...tb } };
        return { data: st2 === "ok" ? { status: "ok", url: loaded.url, title: loaded.title, ...(value != null ? { typed: value, field: tg.type === "select" ? "select" : "text" } : {}), ...target, ...tb } : st2 === "login" ? { ...LOGIN_WAIT, ...tb } : { ...offTab(loaded), ...tb } };
      } finally {
        await restoreShown(shown);
      }
    }
    case "signin": {
      // `keystand signin [--route sso|email|autofill|auto]`: the get job's policy-gated sign-in routine (trySignIn) on
      // the session's tab, with the policy the helper computed for this profile (none = deny). Fixed events only.
      const { t, st, sid } = await sessionTab(a);
      const s = a.session;
      const recipe = { site: s.site, domains: s.domains, loginPatterns: Array.isArray(s.loginPatterns) ? s.loginPatterns : [], ...(s.signIn ? { signIn: s.signIn } : {}) };
      const shown = await ensureShown(t.id); // sign-in pages and dialogs render and fade in like any other (docs/tabs.md)
      try {
        // a magic-link session (--route email --email-from <sender>) is exactly for pages like the site's
        // "we sent you a link" (no password field, no login-shaped URL): trySignIn's LINK_SENT branch handles
        // them, so the login-page heuristic must not block the armed flow (docs/agent-sign-in.md)
        const armedMagic = !!(a.route === "email" && s.signIn && s.signIn.emailCode && s.signIn.emailCode.from);
        let login = false;
        if (st === "ok" && !armedMagic) {
          // a single-page app may still be drawing its sign-in form or dialog (fal on a first call): look a few times
          for (let i = 0; i < 4 && !login; i++) {
            if (i) await sleep(700);
            login = await isLoginPage(t.id, recipe);
          }
          if (!login) return { data: { status: "ok", events: [], note: "not on a sign-in page: nothing to do", ...(await tabBlock(t.id, sid)) } };
        }
        const only = ["sso", "email", "autofill"].includes(a.route) ? a.route : "auto";
        const log = [];
        traceBind(trace, t.id);
        tracePage(trace, "login");
        const askedAt = Date.now() - 60000; // the link must be newer than this sign-in (a minute's slack, as the code path)
        let ok = await trySignIn(t.id, recipe, a.policy, log, only);
        // need-link: signInPage checked policy magic_links and this session's named sender (--email-from); the
        // emailed sign-in link is read from the profile's own Gmail and opened in this session's tab - the same
        // flow the get job's runSignin uses (docs/agent-sign-in.md, drive edition)
        let m = null;
        // only with the person's magic_links on (security review 2026-12-21 H3: the consent alone is not enough), and
        // never after a stop that is the human's (a CAPTCHA, a passkey, a policy stop): no mail is read for those
        const humanStop = log.some((e) => e && e.outcome === "stopped" && /captcha|passkey|policy|password|phone|sms|authenticator/i.test(String(e.reason || "")));
        if (!ok && armedMagic && signInPolicy(a.policy).magic_links === true && !humanStop) {
          // the email takes a few seconds to land: poll like the job's runSignin loop
          for (let i = 0; i < 6 && !(m && m.url); i++) {
            if (i) await sleep(5000);
            m = await signInMagicLinkFetch(s.signIn.emailCode, s.domains, { policy: signInPolicy(a.policy), after: askedAt }).catch(() => ({ reason: "page-error" }));
          }
          if (m && m.url) {
            await chrome.tabs.update(t.id, { url: m.url, active: true }); // the session's own tab, never a new one
            // ESP trackers redirect through their own domain: the run continues only once the tab
            // has landed back on the recipe's domains (the same landing check runSignin enforces)
            let landed = false;
            for (let i = 0; i < 10 && !landed; i++) {
              await sleep(1500);
              const host = await inSignIn(t.id, null, () => String((location.host || "")).toLowerCase()).catch(() => "");
              landed = (s.domains || []).some((d) => host === d || (host.endsWith("." + d) && !multiTenant(d)));
            }
            if (!landed) return { data: { status: "stopped", route: "magic-link", events: log, ...(await tabBlock(t.id, sid)) } };
            // where the link landed is never returned (security review 2026-12-21 M7: a path such as /auth/confirm/<token>,
            // or a query or fragment, can carry a one-time token): only that it landed on the site
            log.push({ event: "signin", route: "magic-link", outcome: "stopped", reason: "landed-on-site" });
            await waitLoaded(t.id);
            ok = await trySignIn(t.id, recipe, a.policy, log, only); // act on the post-link page (onboarding and such)
          }
        }
        // the tab block carries the popup sensors (popup-opened / popup-closed / popup-blocked; docs/tabs.md)
        return { data: { status: ok ? "ok" : "stopped", route: only, events: log, ...(await tabBlock(t.id, sid)) } };
      } finally {
        await restoreShown(shown);
      }
    }
    case "rows": {
      const { t, st } = await sessionTab(a);
      if (st === "login") return { data: LOGIN_WAIT };
      return { data: (await stableRows(t.id, 10000)) || [] };
    }
    case "readkey": {
      // the key that appeared AFTER this session's approved mint click: compared with the picture taken right before
      // that click (not window.__ksBaseline, which every later drive step re-baselines); the key goes to the helper,
      // which delivers it to the stores and never back to the agent. One mint click, one key.
      const { t, st } = await sessionTab(a);
      if (st === "login") return { data: LOGIN_WAIT };
      const m = nextMints.get(a.session.site);
      if (!m || Date.now() - m.at > 30 * 60 * 1000) throw new RunError("no-mint", "readkey: no create click to compare with (click <ref> --mint first)");
      const step = { action: "readKey", prefix: a.prefix || "", selector: null, baseline: m.baseline, pageBaseline: false, ...(a.keyRegex ? { keyRegex: a.keyRegex, shortKeyMin: KRI.shortKeyRegexMin(a.keyRegex) || 0 } : {}) };
      const shown = await ensureShown(t.id); // a key dialog that fades in needs the page drawn (docs/tabs.md §3)
      let key;
      try {
        key = await retry(() => inPage(t.id, readKey, step), 10000);
      } finally {
        await restoreShown(shown);
      }
      if (!key) throw new RunError("no-key", "No new key found on the page (only a key that appeared after the create click counts)");
      const bad = KRI.keyProblem(key, { prefix: a.prefix || null, regex: a.keyRegex || null });
      if (bad) throw new RunError("key-refused", `That value isn't a key of this site's format (${bad})`);
      nextMints.delete(a.session.site);
      const account = await inPage(t.id, pageAccount).catch(() => null);
      return { key, account, profile: await profileEmail() };
    }
    case "rowclick": {
      // a button inside exactly one key row, by the site's own key id (listKeyRows refuses ambiguity); the helper
      // asked the human first for delete/revoke-like text
      const { t, st } = await sessionTab(a);
      if (st === "login") return { data: LOGIN_WAIT };
      const r = await rowClickJob(t.id, { siteKeyId: a.siteKeyId, text: a.text, autoConfirm: a.autoConfirm, name: a.name });
      if (!r || !r.clicked) throw new RunError("rowclick-refused", `Row click refused: ${(r && r.reason) || "page error"}`);
      await sleep(800);
      const loaded = await waitLoaded(t.id);
      const st2 = await sessionState(loaded, a.session);
      return { data: st2 === "ok" ? { status: "ok", url: loaded.url, ...r } : st2 === "login" ? LOGIN_WAIT : offTab(loaded) };
    }
    case "openlink": {
      // a link's own URL (magic-link sign-ins): only on the session's domains, never a sensitive or sign-in-only host
      const { t, st } = await sessionTab(a);
      if (st === "login") return { data: LOGIN_WAIT };
      const found = await inPage(t.id, findLink, { text: a.text }).catch(() => null);
      if (!found || !found.ok) throw new RunError("no-link", `Couldn't open link "${a.text}": ${found ? found.why : "page error"}`);
      const why = KR6.driveOpenProblem(found.href, a.session);
      if (why) throw new RunError("open-refused", `openlink refused: ${why}`);
      await chrome.tabs.update(t.id, { url: found.href, active: true });
      await sleep(400);
      const loaded = await waitLoaded(t.id);
      const st2 = await sessionState(loaded, a.session);
      return { data: st2 === "ok" ? { status: "ok", url: loaded.url, title: loaded.title } : st2 === "login" ? LOGIN_WAIT : offTab(loaded) };
    }
    case "endsession": { // `keystand session end`: the session's work tab goes with it (docs/tabs.md §6)
      const sid = workOwner(a);
      return { data: { closed: await closeWorkTab(sid) } };
    }
    case "tabs":
    case "closetabs":
    case "tidytabs": {
      // only tabs on the session's domains are listed or closed; the work tab always stays
      const s = a.session;
      if (!s || !Array.isArray(s.domains) || !s.domains.length) throw new RunError("no-session", "Drive commands need a session (keystand session start <site>)");
      const keep = await nextTab(workOwner(a)); // this session's work tab always stays
      const mine = [];
      for (const tab of await chrome.tabs.query({})) {
        let u = null;
        try { u = new URL(tab.url || ""); } catch (_) { continue; }
        if (u.protocol !== "https:" || !onDomain(tab.url, s.domains)) continue;
        mine.push({ tab, host: u.hostname.toLowerCase(), path: u.pathname.slice(0, 40) });
      }
      if (job.cmd === "tabs") {
        return { data: { count: mine.length, tabs: mine.map((x) => ({ id: x.tab.id, host: x.host, path: x.path, title: (x.tab.title || "").slice(0, 60), active: !!x.tab.active, work: x.tab.id === keep.id })) } };
      }
      const closed = [];
      if (job.cmd === "closetabs") {
        const hosts = (Array.isArray(a.hosts) ? a.hosts : []).map((h) => String(h).toLowerCase()).filter((h) => onDomain(`https://${h}/`, s.domains));
        if (!hosts.length) throw new RunError("closetabs-refused", "closetabs: only hosts on the session's domains");
        for (const x of mine) {
          if (x.tab.id === keep.id || !hosts.some((h) => x.host === h || x.host.endsWith("." + h))) continue;
          await chrome.tabs.remove(x.tab.id).then(() => closed.push(x.host)).catch(() => {});
        }
        return { data: { closed, kept: keep.id } };
      }
      const seen = new Map(); // tidytabs: one tab per host (the work tab, else the active one)
      for (const x of [...mine].sort((p, q) => (q.tab.id === keep.id) - (p.tab.id === keep.id) || !!q.tab.active - !!p.tab.active)) {
        if (!seen.has(x.host)) { seen.set(x.host, x.tab); continue; }
        if (x.tab.id === keep.id) continue;
        await chrome.tabs.remove(x.tab.id).then(() => closed.push(x.host)).catch(() => {});
      }
      return { data: { closed, remaining: seen.size } };
    }
    case "reload": // picks up code changes without a trip to chrome://extensions
      stopping = true;
      setTimeout(() => chrome.runtime.reload(), 300);
      return { data: { reloading: true } };
    case "canary": {
      const recipe = a.recipe;
      const t = await nextTab();
      if (KR6.isV2Recipe(recipe)) {
        await hookSites(domainOrigins(recipeDomains(recipe)));
        return { data: await canaryV2(t.id, recipe, { heal: a.heal === true }) };
      }
      return handleJob({ ...job, cmd: "canary" }, { tab: t });
    }
    case "probe":
      if (!a.recipe) throw new Error("probe needs a recipe");
      return { data: await probeSite(a.recipe, Math.min(Number(a.timeout) || 30000, 60000)) };
    case "check":
      return { data: await checkInExtension(a.recipe, String(a.key || "")) };
    case "debug-screenshot": {
      // Human-only (keystand debug screenshot asks on a TTY; never reachable over MCP). Key-like text is
      // covered first, and nothing is captured from a mint click until that run has ended.
      if (runState.pastMint) throw new RunError("refused", "A key is being made right now: no screenshots until the run ends");
      const t = await nextTab();
      await chrome.tabs.update(t.id, { active: true });
      await chrome.windows.update(t.windowId, { focused: true });
      await sleep(300);
      const m = await inPage(t.id, KR6.keyOverlay, {});
      if (!m || !m.ok) throw new RunError("refused", "Couldn't cover key-like text on this page; no screenshot");
      try {
        await sleep(150);
        if (runState.pastMint) throw new RunError("refused", "A key is being made right now: no screenshots until the run ends");
        return { data: { png: await chrome.tabs.captureVisibleTab(t.windowId, { format: "png" }), masked: m.masked } };
      } finally {
        await inPage(t.id, KR6.keyOverlay, { remove: true }).catch(() => {});
      }
    }
    // ---- Phase 3: popup approvals, learning mints, the held test key, WebMCP ----
    case "approve":
      return { data: await askApproval(a) };
    case "learn-mint": {
      const { t, st, sid } = await sessionTab(a);
      if (st === "login") return { data: LOGIN_WAIT };
      // drawn from before the click until the key is read (docs/tabs.md §3); the human's tab comes back after
      let shown = await ensureShown(t.id);
      try {
        const before = (await inPage(t.id, listKeyRows).catch(() => null)) || [];
        const mark = newMark();
        let tg = await inIsolated(t.id, KR6.refTarget, { ref: a.ref, epoch: a.epoch || null, mark, fill: false });
        if (!tg || !tg.ok) throw new RunError(tg && tg.why === "stale-ref" ? "stale-ref" : "ref-failed", `mint ${a.ref}: ${(tg && tg.why) || "page error"}`);
        tg = await revealIfHidden(t.id, a, mark, tg); // a create button fading in, or shown only on hover (Hyperbolic)
        const v = KRI.learnStepProblem("mint", learnElement(a.target, tg), { domains: a.session.domains });
        if (v.block) {
          inPage(t.id, KR6.clearMark, mark).catch(() => {});
          throw new RunError("learn-refused", `mint ${a.ref} refused: ${v.block}`);
        }
        // the "before" picture, right before the click (as `click --mint`): every key-like string on the page, the
        // dialogs already open and every element, so readKey takes only a key that appeared after this click and the
        // dialog the click opened (or the dialog it sits in: mints) is where it looks
        const baseline = (await inPage(t.id, markPreMint, { prefix: String(a.prefix || ""), keyRegex: a.keyRegex || null, shortKeyMin: KRI.shortKeyRegexMin(a.keyRegex) || 0 }).catch(() => null)) || [];
        runState.pastMint++;
        try {
          const r = await inPage(t.id, doStep, { action: "click", selector: `[data-keystand-t="${mark}"]`, mints: true }).catch((e) => ({ ok: false, why: String(e && e.message || e) }));
          inPage(t.id, KR6.clearMark, mark).catch(() => {});
          if (!r || !r.ok) throw new RunError("step-failed", `Couldn't click ${a.ref} (${stepWhyKind(r)})`);
          await sleep(800);
          await waitLoaded(t.id);
          const key = await retry(() => inPage(t.id, readKey, { action: "readKey", prefix: a.prefix || "", selector: null, from: "dom", baseline, pageBaseline: false }), 15000);
          const after = (await inPage(t.id, listKeyRows).catch(() => null)) || [];
          const fresh = newRowsOf(before, after);
          const newRows = fresh.map((x) => x.display).filter(Boolean).slice(0, 5);
          const rowsGrew = after.length > before.length;
          // §5.7: a decoy (wrong shape, prefix or brief format) is not the key
          const bad = key ? KRI.keyProblem(key, { prefix: a.prefix || null, regex: a.keyRegex || null }) : null;
          const good = key && !bad ? key : null;
          if (good) heldKeys.set(a.session.site, { key: good, at: Date.now(), rows: newRows });
          // What the click did, judged by its result: no key read, no key-like text that wasn't there before, no new
          // row, and a create form appeared (a new dialog or form with a text field, empty or prefilled, and no "key
          // created" wording; or the old check: an open dialog with an empty name field). Then it only opened the
          // form; the helper records a plain click and the mint is the form's own button.
          const am = (await inPage(t.id, KR6.mintAftermath, { baseline }).catch(() => null)) || { newKeyLike: 1, formOpened: false };
          const nothingMade = !key && !newRows.length && !rowsGrew && !am.newKeyLike;
          const opened = nothingMade && (am.formOpened || !!(await inPage(t.id, KR6.createFormOpen).catch(() => false)));
          await restoreShown(shown);
          shown = null;
          const tb = await tabBlock(t.id, sid);
          // the key stays here (memory only, for the live test); the helper gets its shape, never the value
          return { data: { status: "ok", keyFound: !!good, ...(opened ? { opened: true } : {}), ...(nothingMade ? { nothingMade: true } : {}), ...(good ? { rowPin: rowPinKind(fresh, after, good) } : {}), ...(bad ? { keyRejected: bad } : {}), keyLength: good ? good.length : null, prefixOk: good ? (!a.prefix || good.startsWith(a.prefix)) : null, foundIn: good ? "dom" : null, newRows, ...tb } };
        } finally {
          runState.pastMint--;
        }
      } finally {
        await restoreShown(shown);
      }
    }
    case "learn-check": {
      const held = heldKey(a.site);
      if (!held) return { data: { held: false, valid: null, why: "no test key held" } };
      const c = await checkInExtension(a.recipe, held.key);
      return { data: { held: true, valid: c.valid, why: c.why || null, status: c.status || null, rows: held.rows } };
    }
    case "learn-drop":
      return { data: { dropped: heldKeys.delete(String(a.site)) } };
    case "learn-take": {
      // `learn test` couldn't revoke the test key on the site: the helper that asked (127.0.0.1, paired) tracks it in
      // the ledger and the recovery store, as readkey's key goes to the stores. The key leaves memory here; it is never
      // shown to the agent.
      const held = heldKey(a.site);
      if (!held) return { data: { held: false } };
      heldKeys.delete(String(a.site));
      return { key: held.key, data: { held: true, rows: held.rows } };
    }
    case "webmcp-mint": {
      const { t, st } = await sessionTab(a);
      if (st === "login") return { data: LOGIN_WAIT };
      // §5.8: only a create-key tool webmcpToolProblem allows, checked on a fresh scan; webmcpCall refuses if it changed
      const scan = await inPage(t.id, KR6.webmcpScan).catch(() => null);
      const vet = KR6.webmcpVet(scan, KR6.hostOf(t.url), KRI.webmcpToolProblem);
      const at = scan && Array.isArray(scan.tools) ? scan.tools.findIndex((x) => x.name === String(a.tool || "") && x.source === "imperative") : -1;
      const raw = at >= 0 ? scan.tools[at] : null;
      if (!raw || !vet.tools[at].allow) return { data: { status: "refused", why: raw ? vet.tools[at].why : "no such tool on this page", ...(raw ? { shown: vet.tools[at].shown } : {}) } };
      runState.pastMint++;
      try {
        const r = await inPage(t.id, KR6.webmcpCall, { tool: raw.name, label: String(a.label || "keystand"), expect: { description: raw.description, params: raw.params || [] } }).catch((e) => ({ ok: false, why: String(e && e.message || e) }));
        const bad = r && r.ok ? KRI.keyProblem(r.key, { prefix: a.prefix || null, regex: a.keyRegex || null }) : null;
        if (!r || !r.ok || bad || !validateKey(r.key).ok) return { data: { status: "failed", why: bad ? `the tool's key was refused (${bad})` : (r && r.why) || "no valid key in the tool's answer" } };
        heldKeys.set(a.session.site, { key: r.key, at: Date.now(), rows: [] });
        return { data: { status: "ok", keyFound: true, keyLength: r.key.length, via: "webmcp" } };
      } finally {
        runState.pastMint--;
      }
    }
    // ---- Phase 4: keystand mints, revokes and discovers (same code paths as the Python helper's jobs) ----
    case "gmailcode": // removed: a code is never handed to a caller, whichever helper asks; it is only typed on a sign-in page
      throw new RunError("refused", "Keystand doesn't hand emailed codes to callers: use keystand signin --route email");
    case "get": // finish by hand pastes back to 8798 with the job's token
      return handleJob(job, { next: true, trace });
    case "revoke":
      return handleJob(job, { trace });
    case "manual": // `keystand add <site> --browser`: the popup's paste box for this site (single-use token)
      return handleJob(job, { next: true });
    case "cfaccounts": {
      // `get cloudflare --creator` / `get cloudflare` when the token creator can't list accounts: the account id(s) from
      // dash.cloudflare.com's URL path and account switcher, in this profile's own background tab (closed after).
      // Public ids only; the answer goes to the helper, never through a snapshot. Clicks and types nothing.
      const recipe = a.recipe || {};
      const url = "https://dash.cloudflare.com/";
      if (!onDomain(url, recipeDomains(recipe))) throw new RunError("off-domain", "dash.cloudflare.com isn't on the recipe's domains");
      const tab = await chrome.tabs.create({ url, active: false });
      try {
        await waitLoaded(tab.id, 15000);
        const t0 = Date.now();
        let best = [];
        while (Date.now() - t0 < Math.min(Number(a.timeout) || 20000, 45000)) {
          await sleep(1000);
          const cur = await chrome.tabs.get(tab.id);
          if (await isLoginPage(tab.id, recipe)) return { data: { status: "needs-login" } };
          if (!onDomain(cur.url, recipeDomains(recipe))) return { data: { status: "off" } };
          const raw = await inPage(tab.id, cfAccountLinks).catch(() => null);
          const accts = cfAccountsFrom(raw);
          if (accts.length > best.length) best = accts;
          if (best.length && raw && (raw.current || raw.links.length > 1)) break; // the dashboard has settled
        }
        return { data: { status: best.length ? "ok" : "none", accounts: best } };
      } finally {
        chrome.tabs.remove(tab.id).catch(() => {});
      }
    }
    case "keyrows": {
      // discover: read the keys page's rows (masked displays, ids, text) and the account. Clicks nothing.
      const recipe = a.recipe || {};
      if (!a.url || !onDomain(a.url, recipeDomains(recipe))) throw new RunError("off-domain", "The keys page isn't on the recipe's domains");
      const t = await nextTab();
      await chrome.tabs.update(t.id, { url: a.url, active: true });
      await sleep(400);
      await waitLoaded(t.id);
      await sleep(1200);
      if (await isLoginPage(t.id, recipe)) return { data: { status: "needs-login" } };
      const ds = await domainState(t.id, recipe);
      if (ds !== "ok") return { data: { status: ds === "login" ? "needs-login" : "off" } };
      // the site's own key shape is masked in the rows (engine 12; only this read, the work tab keeps no binding after)
      bindKeyRe(t.id, a.keyRegex);
      let rows = null;
      try { rows = await stableRows(t.id, 10000); } finally { tabKeyRe.delete(t.id); }
      const account = await readAccount(t.id, recipe).catch(() => null);
      return { data: { status: "ok", complete: Array.isArray(rows), rows: rows || [], account } };
    }
default:
      throw new Error(`Unknown command ${job.cmd}`);
  }
}

// The "before" picture of each session's approved drive mint click (`click <ref> --mint`), for readkey: memory only,
// one per site, dropped after the key is read (or after 30 minutes).
const nextMints = new Map();

// Keys made while learning (learn-mint / webmcp-mint) are held here, in memory only, for the live test (check, then
// revoke); never written to storage. Sent to the helper only by learn-take, when learn test could not revoke the key
// (the helper then tracks it in the ledger and the recovery store). Gone after 30 minutes.
const heldKeys = new Map();
function heldKey(site) {
  const h = heldKeys.get(String(site));
  if (h && Date.now() - h.at > 30 * 60 * 1000) { heldKeys.delete(String(site)); return null; }
  return h || null;
}

// Popup approvals (lifecycle decision 2): the helper parks an "approve" job; the popup shows an Approve / Deny card;
// only a click there answers. No answer before the timeout = denied. Pending cards live in memory and in
// chrome.storage.session (so a popup opened later can show them), never in local storage.
const approvals = new Map();
async function saveApprovals() {
  const list = [...approvals.values()].map((x) => x.card);
  try { await chrome.storage.session.set({ approvals: list }); } catch (_) { /* older Chrome: memory only */ }
  paint(); // "OK?" while an approval waits
}
function askApproval(a) {
  const id = String(a.id || crypto.randomUUID());
  const seconds = Math.min(Math.max(Number(a.seconds) || 120, 5), 600);
  const card = { id, kind: String(a.kind || "?"), site: a.site ? String(a.site) : null, title: String(a.title || "").slice(0, 300), detail: String(a.detail || "").slice(0, 400), until: Date.now() + seconds * 1000 };
  return new Promise((resolve) => {
    const finish = (approved, why) => {
      if (!approvals.has(id)) return;
      clearTimeout(timer); clearInterval(keep);
      approvals.delete(id);
      saveApprovals();
      resolve({ approved, why });
    };
    const timer = setTimeout(() => finish(false, "timeout"), seconds * 1000);
    const keep = setInterval(() => { chrome.storage.local.get("nextToken").catch(() => {}); }, 15000); // keep the worker awake
    approvals.set(id, { card, finish });
    saveApprovals();
  });
}

// Consecutive 401s from /next (see pollNextLoop): one stray 401 must not cost the pairing.
const unpaired = { since: 0, count: 0 };

// The consent record for the helper (POST /consent, paired): the version, when it was agreed and the Terms version.
// The helper adds the Chrome profile from the pairing. Sent once per agreement; a failure is retried on the next loop.
async function recordConsent(auth) {
  const c = await get("consent");
  if (!c || !(await consented())) return false;
  const mark = `${c.version}|${c.at}`;
  if ((await get("consentSent")) === mark) return true;
  try {
    const r = await fetch(`${NEXT}/consent`, { method: "POST", headers: auth,
      body: JSON.stringify({ version: c.version, at: c.at, termsVersion: c.termsVersion || null }) });
    if (!r.ok) return false;
    await set("consentSent", mark);
    return true;
  } catch (_) { return false; }
}
// The popup's read-only autonomy line: "full" | "ask" | "custom" from the helper (the CLI's settings), or null.
async function nextSettings() {
  const token = await get("nextToken");
  if (!token) return null;
  try {
    const r = await fetch(`${NEXT}/ext/settings`, { headers: { ...HDR, "X-Keystand-Token": token, "X-Keyrack-Token": token } });
    return r.ok ? await r.json() : null;
  } catch (_) { return null; }
}
// The setup page's read of what `keystand setup` decided: sign_up on or off, the autonomy word, and the date of the
// terminal's yes (date only). Anything else from the answer is dropped.
function cleanSetup(s) {
  if (!s || typeof s !== "object") return null;
  return {
    signUp: typeof s.signUp === "boolean" ? s.signUp : null,
    autonomy: ["full", "ask", "custom"].includes(s.autonomy) ? s.autonomy : null,
    terminalAgreedAt: typeof s.terminalAgreedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.terminalAgreedAt)
      ? s.terminalAgreedAt
      : null,
  };
}
async function nextAutonomy() {
  const a = ((await nextSettings()) || {}).autonomy;
  return ["full", "ask", "custom"].includes(a) ? a : null;
}
// The first-run tour (docs/cli.md) as the setup page and the popup show it: the helper's record of it (state, stage, site;
// no secrets), how many active keys Keystand tracks, and what the tour produced (a weather line, or that audio is ready).
// Reads only; the CLI makes the key and the demo call.
const TOUR_STATES = ["not-started", "in-progress", "done"];
function cleanTour(s) {
  const t = s && s.tour && typeof s.tour === "object" ? s.tour : null;
  if (!t || !TOUR_STATES.includes(t.state)) return null;
  const r = s.tourResult && typeof s.tourResult === "object" ? s.tourResult : null;
  const keys = Number.isInteger(s.keys) && s.keys >= 0 ? s.keys : 0;
  return {
    state: t.state, stage: typeof t.stage === "string" ? t.stage.slice(0, 20) : null,
    site: t.site === "deepgram" || t.site === "weatherapi" ? t.site : null, keys,
    firstTime: t.state !== "done" && keys === 0,
    result: r && r.kind === "weather" && typeof r.line === "string" ? { kind: "weather", line: r.line.slice(0, 300) }
      : r && r.kind === "audio" && r.audio === true ? { kind: "audio" } : null,
  };
}
// The tour's mp3 for the setup page's Play button: one GET to the helper (extension origin + pairing), base64 back.
async function tourAudio() {
  const token = await get("nextToken");
  if (!token) return { ok: false };
  try {
    const r = await fetch(`${NEXT}/ext/tour/audio`, { headers: { ...HDR, "X-Keystand-Token": token, "X-Keyrack-Token": token } });
    if (!r.ok) return { ok: false };
    const j = await r.json();
    return j && j.type === "audio/mpeg" && typeof j.audio === "string" ? { ok: true, audio: j.audio } : { ok: false };
  } catch (_) { return { ok: false }; }
}

// ---------- updates (extension/update.js has the card and the fact) ----------
// What is released comes from the paired helper (GET /ext/version: its own version, the signed feed's latest
// versions, the CLI's update command for how it was installed; our manifest version and engine go in the headers) and
// from Chrome (onUpdateAvailable: the store copy downloaded a newer version). Nothing is fetched from anywhere else.
// The extension never asks the helper to download or run anything; the CLI is updated by the person running the
// command the card shows. The extension reloads itself only when the person pressed "Update now", and never while a
// run, a helper job, an approval or learn mode is going (a run past its create click must not be cut off).
async function nextVersions(maxAgeMs = 30 * 60 * 1000) {
  const token = await get("nextToken");
  if (!token) return look.versions;
  if (Date.now() - look.versionsAt < maxAgeMs) return look.versions;
  look.versionsAt = Date.now();
  try {
    const r = await fetch(`${NEXT}/ext/version`, { headers: { ...HDR, "X-Keystand-Token": token, "X-Keyrack-Token": token,
      "X-Keystand-Engine": String(ENGINE), "X-Keystand-Version": extVersion() } });
    const before = JSON.stringify(look.versions);
    look.versions = r.ok ? await r.json().catch(() => null) : null; // an older helper has no such route: unknown
    if (JSON.stringify(look.versions) !== before) paint();
  } catch (_) {}
  return look.versions;
}
// Why the extension can't restart right now (null: it can).
async function reloadBlocked() {
  if (look.runs > 0 || look.jobs > 0) return "busy";
  if (approvals.size > 0 || (await get("recording"))) return "busy";
  return null;
}
async function updateStatus(helperUp) {
  const manifest = chrome.runtime.getManifest();
  return { versions: helperUp ? await nextVersions(60 * 1000) : look.versions, storeUpdate: (await get("extUpdate")) || null,
    current: manifest.version, packed: !!manifest.update_url, busy: !!(await reloadBlocked()) };
}
// Restart into the downloaded version, only when the person asked for it and nothing is going.
async function maybeReload() {
  if (!look.wantReload || (await reloadBlocked())) return false;
  look.wantReload = false;
  chrome.runtime.reload();
  return true;
}
// The popup's "Update now". A developer copy (no update_url: loaded unpacked) can't be updated by Chrome: the card shows
// git pull + keystand reload instead. A store copy: restart if Chrome already downloaded the update, else ask Chrome to
// check now (it downloads, then onUpdateAvailable restarts us once idle).
async function extUpdateNow() {
  if (!chrome.runtime.getManifest().update_url) return { ok: false, reason: "unpacked" };
  if (await reloadBlocked()) return { ok: false, reason: "busy" };
  look.wantReload = true;
  const pending = await get("extUpdate");
  if (pending && updNewer(pending.version, extVersion())) {
    setTimeout(maybeReload, 300); // let the popup get this answer first
    return { ok: true, status: "restarting" };
  }
  let res;
  try { res = await chrome.runtime.requestUpdateCheck(); } catch (_) { look.wantReload = false; return { ok: false, reason: "check-failed" }; }
  const status = res && typeof res === "object" ? res.status : res;
  if (status === "update_available") return { ok: true, status: "downloading" };
  look.wantReload = false;
  return { ok: true, status: status === "throttled" ? "throttled" : "no_update" };
}
if (chrome.runtime.onUpdateAvailable) {
  chrome.runtime.onUpdateAvailable.addListener(async (d) => {
    const version = String((d && d.version) || "").slice(0, 48);
    await set("extUpdate", { version, at: Date.now() });
    paint();
    maybeReload();
  });
}

// Keepalive socket to the helper (GET /ws, 127.0.0.1 only). Chrome 116+ does not stop a service worker that has sent
// or received a WebSocket message in the last 30 s; without it the worker is stopped after 30 s idle and the helper
// sees no extension until the next alarm. The socket carries NO jobs, results or keys: its first message is our
// pairing token, after that our pulse (what the job loop is doing, see pulseState) and the helper's pings and two
// control messages (abort a job, reload), see onKeepaliveMessage. Jobs stay on /next, /ack and /result.
let kaSocket = null, kaTimer = null;
function ensureKeepalive(token) {
  if (kaSocket && kaSocket.readyState <= 1) return; // connecting or open
  try {
    const ws = new WebSocket(`${NEXT.replace(/^http/, "ws")}/ws`);
    kaSocket = ws;
    ws.onopen = () => {
      try { ws.send(JSON.stringify({ t: "hello", token })); } catch (_) {}
      clearInterval(kaTimer);
      kaTimer = setInterval(pulseNow, 20000);
    };
    ws.onmessage = onKeepaliveMessage; // the helper's ping, "ready" or a control message: receiving also resets Chrome's idle timer
    const gone = () => { if (kaSocket === ws) { kaSocket = null; clearInterval(kaTimer); } };
    ws.onclose = gone;
    ws.onerror = gone;
  } catch (_) { kaSocket = null; }
}

let pollingNext = false;
async function pollNextLoop() {
  if (pollingNext) return;
  pollingNext = true;
  try {
    for (;;) {
      lastLoopAt = Date.now();
      if (!(await consented())) { await consentBadge(); break; } // no pairing and no jobs before the person agreed
      const token = await get("nextToken");
      if (!token) {
        let ok;
        try { ok = await pairNext(); } catch (_) { break; } // keystand isn't running; the alarm retries
        if (!ok) { await sleep(3000); continue; }
        continue;
      }
      const auth = { ...HDR, "X-Keystand-Token": token, "X-Keyrack-Token": token };
      ensureKeepalive(token); // idempotent: reopens the keepalive socket after a helper restart
      await recordConsent(auth); // once per agreement: the helper keeps a local record (~/.keystand/consents.json)
      await nextVersions(); // the update facts, at most every 30 minutes (the toolbar's "update" states)
      let job;
      try {
        const me = await profileEmail();
        const r = await fetch(`${NEXT}/next`, { headers: { ...auth, "X-Keystand-Profile": me || "unknown", "X-Keyrack-Profile": me || "unknown", "X-Keystand-Engine": String(ENGINE), "X-Keyrack-Engine": String(ENGINE), "X-Keystand-Version": extVersion(), "X-Keyrack-Version": extVersion() }, signal: AbortSignal.timeout(NEXT_POLL_FETCH_MS) });
        if (r.status === 204) continue;
        if (look.next !== true) { look.next = true; paint(); }
        if (r.status === 401) {
          // A helper that is restarting, being upgraded or briefly a different build can answer 401. Forgetting the
          // pairing on one answer made people pair again after restarts. Drop the token only after 4+ 401s over 30+ s.
          const now = Date.now();
          if (!unpaired.since) unpaired.since = now;
          unpaired.count++;
          if (unpaired.count >= 4 && now - unpaired.since >= 30000) {
            unpaired.since = 0; unpaired.count = 0;
            await chrome.storage.local.remove(["nextToken", "consentSent"]); // really unpaired: pair again
          } else {
            await sleep(5000);
          }
          continue;
        }
        unpaired.since = 0; unpaired.count = 0;
        if (r.status !== 200) { await sleep(5000); continue; }
        job = await r.json();
        if (stopping) break;
        await fetch(`${NEXT}/ack`, { method: "POST", headers: auth, body: JSON.stringify({ id: job.id }), signal: AbortSignal.timeout(NEXT_ANSWER_FETCH_MS) });
        if (doneJobs.has(job.id)) continue; // requeue race: a job re-delivered after the 5s monitor raced its ack must not run twice
        doneJobs.add(job.id);
        if (doneJobs.size > 200) doneJobs.clear(); // per-SW-lifetime memory; ids are unique per job
      } catch (_) {
        // Helper down: stop the loop - never spin - but retry fast via a one-shot alarm (the 30s "poll"
        // alarm stays the backstop). Before this, a single connection error left the extension dark for the full 30s
        // and jobs sat unacked (the helper requeues them, the CLI shows a fast empty stop).
        if (look.next !== false) { look.next = false; paint(); }
        try { chrome.alarms.create("poll", { when: Date.now() + 1500 }); } catch (_) {}
        break;
      }
      let body;
      // get, revoke and signin carry a trace (extension/trace.js) for the CLI's anonymous usage event: fixed words,
      // milliseconds and counts only; the helper and the CLI check every value again
      const trace = ["get", "revoke", "signin"].includes(job.cmd) ? traceNew() : null;
      look.jobs++; // no self-restart (Update now) while any helper job is being handled
      try { body = { id: job.id, ...(await superviseJob(job, () => asJob(job, () => handleNextJob(job, trace)))) }; }
      catch (e) { body = { id: job.id, error: String(e.message || e), errorInfo: errorInfo(e) }; }
      finally { look.jobs--; }
      if (trace) body.trace = traceOut(trace);
      await fetch(`${NEXT}/result`, { method: "POST", headers: auth, body: JSON.stringify(body), signal: AbortSignal.timeout(NEXT_ANSWER_FETCH_MS) }).catch(() => {});
      if (look.wantReload) await maybeReload(); // "Update now" waited for this job (its result is sent first)
    }
  } finally {
    pollingNext = false;
  }
}

// Not agreed yet (a fresh install, or a new consent version after an update): the toolbar shows "!" and the popup
// links the setup page. Agreeing there starts the loops at once; pairing, recording and the human's steps repaint too.
const consentBadge = () => paint();
if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== "local") return;
    if (c.recording || c.manual || c.nextToken) paint();
    if (!c.consent) return;
    consented().then((ok) => {
      paint();
      if (!ok) return;
      pollNextLoop();
    });
  });
}
if (chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener(async (tabId, info) => {
    if (info.status !== "complete") return;
    const rec = (await get("recording")) ? await get("rec") : null;
    if (rec && rec.tabId === tabId) await injectRecorder(tabId);
  });
}

chrome.alarms.create("poll", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "poll") { pollNextLoop(); reapTabs(); } });
chrome.runtime.onInstalled.addListener(async (details) => {
  // Earlier versions kept a copy of the recipe feed they fetched themselves; this one never fetches it.
  await chrome.storage.local.remove(["feed", "feedLastVersion"]).catch(() => {});
  if (details.reason === "update") await chrome.storage.local.remove("extUpdate").catch(() => {}); // it is installed now
  await hookSites([]); // restore the on-demand content scripts for the sites already used
  if (details.reason === "install" || !(await consented())) chrome.tabs.create({ url: "welcome.html" });
});
chrome.runtime.onStartup.addListener(() => { forgetTabState().finally(pollNextLoop); });
chrome.runtime.onInstalled.addListener(pollNextLoop);
pollNextLoop();
paint();
