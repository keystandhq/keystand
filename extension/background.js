// KeyGal background: records recipes (learn mode), replays them (run mode),
// and takes jobs from the local helper so agents can ask for keys.

importScripts("feed.js"); // FEED_URL, TRUSTED_KEYS, verifyBundle, refreshFeed, loadBundled, officialRecipe

const SERVER = "http://127.0.0.1:8799";
// Recipe engine version. Keep in step with ENGINE in the keygal script. Bump when the
// engine learns a new action or field; the helper refuses jobs that need a newer engine.
const ENGINE = 2;
const HDR = { "X-KeyGal": "1", "Content-Type": "application/json" };
const DEFAULT_LOGIN = ["/login", "/signin", "/sign-in", "/signup", "/sign-up", "/auth", "accounts.google.com"];

// ---------- storage helpers ----------
const get = async (k) => (await chrome.storage.local.get(k))[k];
const set = (k, v) => chrome.storage.local.set({ [k]: v });

// Where a recipe comes from (the same order as the helper): your own, learned in this browser
// -> the helper's pick (your ~/.keygal recipes, the repo in dev mode, its verified feed)
// -> this extension's verified feed copy or bundled snapshot, whichever is newer.
// Jobs from the helper carry their recipe, so this is only used for popup runs.
let bundledCache;
async function bundledFeed() {
  if (bundledCache === undefined) bundledCache = await loadBundled();
  return bundledCache;
}
async function resolveRecipe(site) {
  const local = ((await get("recipes")) || {})[site];
  if (local) return { recipe: local, meta: { source: "user" } };
  try {
    const r = await fetch(`${SERVER}/recipes/${encodeURIComponent(site)}`, { headers: HDR });
    if (r.ok) return { recipe: await r.json(), meta: { source: "helper" } };
  } catch (_) {}
  const feed = await get("feed");
  return officialRecipe(site, { feed: feed && feed.bundle, bundled: await bundledFeed(), engine: ENGINE });
}
async function getRecipe(site) {
  const r = await resolveRecipe(site);
  return r ? r.recipe : null;
}
async function refreshFeedNow() {
  const st = await refreshFeed({ storage: { get, set } });
  if (!st.ok && st.status !== "disabled") console.warn("KeyGal feed:", st.status, st.error || "");
  return st;
}

// Which Google account is this Chrome profile signed in as? ("" if not signed in to Chrome.)
// This is the *profile*, not the website account; the ledger keeps them separate.
async function profileEmail() {
  try {
    const info = await chrome.identity.getProfileUserInfo({ accountStatus: "ANY" });
    return info.email || null;
  } catch (_) { return null; }
}

// Runs in the page: which account is this? (first email shown on the page)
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
  // 3) An email shown on the page, or hidden in an avatar's title/aria-label/alt.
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
  await set("recipes", all);
  try {
    const r = await fetch(`${SERVER}/recipes/${encodeURIComponent(recipe.site)}`, { method: "POST", headers: HDR, body: JSON.stringify(recipe) });
    if (r.status === 400) return { warning: `Saved here, but the helper refused it: ${(await r.json()).error}` };
  } catch (_) {}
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
function onDomain(url, domains) {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && !u.port && domains.some((d) => h === d || h.endsWith("." + d));
  } catch (_) { return false; }
}

// Errors from a recipe run carry a fixed kind, the step index and the action, never page text,
// so they can go into a "report broken recipe" issue as they are.
class RunError extends Error {
  constructor(kind, message, info = {}) {
    super(message);
    this.kind = kind;
    this.step = info.step ?? null;
    this.action = info.action ?? null;
  }
}
const errorInfo = (e) => ({ kind: (e && e.kind) || "unknown", step: e && e.step != null ? e.step : null, action: (e && e.action) || null });

// Shape a recipe taught in this browser so it passes the helper's lint: no recorder-only
// fields, the mint click marked, domains from the start URL, honest metadata.
function tidyRecipe(recipe, learnedBy) {
  const steps = recipe.steps.map(({ url, via, dryRun, ...s }) => {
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
async function startRecording(tab) {
  await set("rec", { tabId: tab.id, startUrl: tab.url, steps: [], key: null });
  await set("recording", true);
  chrome.action.setBadgeText({ text: "REC" });
  chrome.action.setBadgeBackgroundColor({ color: "#d33" });
  return { ok: true };
}

async function stopRecording({ site, envVar }) {
  const rec = await get("rec");
  await set("recording", false);
  chrome.action.setBadgeText({ text: "" });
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

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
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
    if (msg.type === "start-recording") return reply(await startRecording(msg.tab));
    if (msg.type === "stop-recording") return reply(await stopRecording(msg));
    if (msg.type === "status") {
      return reply({ recording: !!(await get("recording")), rec: await get("rec"), recipes: (await get("recipes")) || {}, server: await serverUp() });
    }
    if (msg.type === "delete-recipe") {
      const all = (await get("recipes")) || {};
      delete all[msg.site];
      await set("recipes", all);
      return reply({ ok: true });
    }
    if (msg.type === "run") {
      const res = await resolveRecipe(msg.site);
      try { return reply({ ok: true, key: (await runRecipe(msg.site, { recipe: res && res.recipe })).key }); }
      catch (e) {
        const info = errorInfo(e);
        let retryable = false;
        if (res && ["feed", "bundled"].includes(res.meta.source)) {
          // An official recipe failed: maybe it was fixed since. Offer a retry only if the feed
          // changed and the run stopped before the mint click (never risk minting twice).
          const st = await refreshFeedNow();
          const mint = res.recipe.steps.findIndex((s) => s.mints);
          retryable = st.status === "updated" && info.step != null && mint >= 0 && info.step < mint;
        }
        return reply({ ok: false, error: String(e.message || e), errorInfo: info, recipeMeta: res && res.meta, retryable, engine: ENGINE });
      }
    }
  })();
  return true;
});

// ---------- run mode ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitLoaded(tabId, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === "complete") return t;
    await sleep(250);
  }
  return chrome.tabs.get(tabId);
}

// Pages only the human should get past: sign-up questionnaires, age/terms confirmation.
const HUMAN_ONLY = ["/onboarding", "/welcome", "/getting-started", "/verify-email", "/accept-terms"];
const onLoginPage = (url, recipe) => [...(recipe.loginPatterns || DEFAULT_LOGIN), ...HUMAN_ONLY].some((p) => url.includes(p));

// Some sites show a login wall without a login-looking URL (Groq /keys, Anthropic, Exa, Deepgram).
// Runs in the page; must be self-contained.
function looksLikeLogin() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return true;
  const sso = /^(continue|sign in|log in|login) with (google|github|email|sso|microsoft|apple|azure)$|^(google|github)$/i;
  const btns = [...document.querySelectorAll("button, a, [role=button]")].filter(visible).map((b) => (b.innerText || "").trim());
  return btns.some((t) => sso.test(t)) && /log ?in|sign ?in|create an account|sign up/i.test(document.body.innerText || "");
}
async function isLoginPage(tabId, recipe) {
  const t = await chrome.tabs.get(tabId);
  if (onLoginPage(t.url, recipe)) return true;
  return !!(await inPage(tabId, looksLikeLogin).catch(() => false));
}

// The one place a human is needed: logging in. We pause and wait for them.
async function waitForHumanLogin(tabId, recipe) {
  chrome.action.setBadgeText({ text: "LOGIN" });
  chrome.action.setBadgeBackgroundColor({ color: "#e80" });
  await chrome.tabs.update(tabId, { active: true });
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < 5 * 60 * 1000) {
      await sleep(1500);
      const t = await chrome.tabs.get(tabId);
      if (t.status === "complete" && !(await isLoginPage(tabId, recipe))) return;
    }
    throw new RunError("needs-login", "Timed out waiting for you to log in");
  } finally {
    chrome.action.setBadgeText({ text: "" });
  }
}

async function inPage(tabId, func, arg) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args: [arg ?? null] });
  if (res && res.error) throw new Error(String(res.error.message || res.error));
  return res && res.result;
}

// Where is the tab, relative to the recipe's domains? "ok", "login" (a login/SSO page: exempt) or "off".
async function domainState(tabId, recipe) {
  const t = await chrome.tabs.get(tabId);
  if (onDomain(t.url, recipeDomains(recipe))) return "ok";
  return (await isLoginPage(tabId, recipe)) ? "login" : "off";
}

async function runRecipe(site, opts = {}) {
  const recipe = opts.recipe || await getRecipe(site);
  if (!recipe) throw new RunError("no-recipe", `No recipe for "${site}". Open the site and use Learn in the KeyGal popup.`);
  const domains = recipeDomains(recipe);
  if (!onDomain(recipe.startUrl, domains)) throw new RunError("off-domain", "The recipe's start page isn't on its own domains", { step: -1, action: "start" });
  const tab = await chrome.tabs.create({ url: recipe.startUrl, active: true });
  let t = await waitLoaded(tab.id);
  await sleep(1200); // SPA login walls render after load
  if (await isLoginPage(tab.id, recipe)) {
    await waitForHumanLogin(tab.id, recipe);
    await chrome.tabs.update(tab.id, { url: recipe.startUrl });
    await sleep(300);
    await waitLoaded(tab.id);
  }
  let found = null, account = null, before = null;
  for (let i = 0; i < recipe.steps.length; i++) {
    let step = recipe.steps[i];
    const where = { step: i, action: step.action };
    if (step.value && opts.label) step = { ...step, value: step.value.replace("{label}", opts.label) };
    if (found && step.action !== "click") continue; // after the key: only tidy-up clicks
    if (step.action === "goto") {
      if (!onDomain(step.url, domains)) throw new RunError("off-domain", `Step ${i} would leave the recipe's domains`, where);
      await chrome.tabs.update(tab.id, { url: step.url });
      await sleep(300);
      await waitLoaded(tab.id);
    } else if (step.action === "click" || step.action === "fill") {
      const ds = await domainState(tab.id, recipe);
      if (ds === "login") throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
      if (ds === "off") {
        if (found) break; // we already have the key; skip the tidy-up rather than click off-site
        throw new RunError("off-domain", `The page left the recipe's domains before step ${i}; stopped`, where);
      }
      if (!before && !found) { // first non-empty key list we see = the "before" picture
        const rows = await inPage(tab.id, listKeyRows).catch(() => null);
        if (rows && rows.length) before = rows;
      }
      const r = await retry(() => inPage(tab.id, doStep, step), 10000);
      if (!r && found) break; // tidy-up click failed; we still have the key
      if (!r) throw new RunError("step-failed", `Couldn't ${step.action} "${step.text || step.selector}" (step ${i}). The site may have changed; re-learn it.`, where);
      await sleep(700);
      await waitLoaded(tab.id);
      t = await chrome.tabs.get(tab.id);
      if (onLoginPage(t.url, recipe)) throw new RunError("needs-login", "Got sent to a login page mid-flow", where);
    } else if (step.action === "readKey") {
      const key = await retry(() => inPage(tab.id, readKey, step), 15000);
      if (!key) throw new RunError("no-key", "Flow ran but no key appeared", where);
      found = key;
      if (!(recipe.account && recipe.account.page)) account = await inPage(tab.id, pageAccount, recipe.account || null).catch(() => null);
    }
  }
  if (!found) throw new RunError("bad-recipe", "Recipe has no readKey step");
  // "After" picture: the row that wasn't there before is the key we just made.
  const sameRow = (x, y) => (x.ids[0] && x.ids[0] === y.ids[0]) || (x.display === y.display && x.text === y.text);
  const prev = before || [];
  const after = await retry(async () => {
    const r = await inPage(tab.id, listKeyRows).catch(() => null);
    return r && r.length > prev.length ? { ok: true, r } : null;
  }, 8000);
  const newRows = after ? after.r.filter((r) => !prev.some((p) => sameRow(p, r))) : [];
  if (!account) account = await readAccount(tab.id, recipe).catch(() => null);
  return { key: found, account, newRows, sawBefore: !!before };
}

// Which account is signed in. recipe.account may name a page that shows it ({page}) or a whoami endpoint ({url, field}).
async function readAccount(tabId, recipe) {
  const spec = recipe.account || null;
  if (spec && spec.page) {
    await chrome.tabs.update(tabId, { url: spec.page });
    await sleep(400);
    await waitLoaded(tabId);
    const r = await retry(async () => { const a = await inPage(tabId, pageAccount, null); return a ? { ok: true, a } : null; }, 6000);
    return r ? r.a : null;
  }
  return inPage(tabId, pageAccount, spec).catch(() => null);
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

// ---- these two run inside the page (MAIN world); they must be self-contained ----
function doStep(step) {
  const KEY_RE = /(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_\-]{23,}/g;
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const textOf = (el) => norm(el.innerText || el.value || el.getAttribute("aria-label") || el.title);
  // Remember key-like strings already on the page so readKey can spot the new one.
  window.__ksBaseline = window.__ksBaseline || [];
  document.querySelectorAll("input, textarea").forEach((el) => window.__ksBaseline.push(...(el.value.match(KEY_RE) || [])));
  document.querySelectorAll("code, pre, kbd, span, td, p").forEach((el) => {
    if (el.children.length <= 2) window.__ksBaseline.push(...(el.textContent.match(KEY_RE) || []));
  });

  // Cookie/consent banners: always decline (never accept), and never treat them as "the" dialog.
  const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
  const isConsent = (box) => !!box && CONSENT_TXT.test(box.innerText || "") && (box.innerText || "").length < 4000;
  const consentBox = (el) => { for (let n = el, i = 0; n && i < 10; n = n.parentElement, i++) if (isConsent(n) && n.querySelectorAll("button, a, [role=button]").length <= 12) return n; return null; };
  (function rejectCookies() {
    if (window.__ksConsentDone) return;
    const known = document.querySelector("#onetrust-reject-all-handler, #CybotCookiebotDialogBodyButtonDecline, .cky-btn-reject, [data-cookiefirst-action=reject], .fc-cta-do-not-consent, [data-testid=uc-deny-all-button]");
    const REJECT = /^(reject all( cookies)?|reject( cookies)?|decline( all)?( cookies)?|deny( all)?|refuse all|(use )?(only|strictly)? ?necessary( cookies)?( only)?|only (essential|necessary)( cookies)?|essential (cookies )?only|necessary only)$/i;
    const btn = known && visible(known) ? known : [...document.querySelectorAll("button, a, [role=button]")].filter(visible).find((b) => REJECT.test(norm(b.innerText || b.value || "")) && consentBox(b));
    if (btn) { btn.click(); window.__ksConsentDone = true; }
  })();

  let el = null;
  try { el = step.selector ? document.querySelector(step.selector) : null; } catch (_) {}
  if (el && step.action === "click" && step.text && !textOf(el).includes(norm(step.text))) el = null;
  if (!el && step.action === "click" && step.text) {
    const want = norm(step.text);
    const all = [...document.querySelectorAll("button, a, [role=button], [role=menuitem], [role=tab], [role=option], input[type=submit], label")].filter(visible);
    // If a dialog is open, its buttons win (e.g. "Generate Key" on the page vs in the modal).
    const inDialog = all.filter((c) => { const d = c.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]'); return d && !isConsent(d); });
    for (const cands of [inDialog, all]) {
      el = cands.find((c) => textOf(c) === want) || cands.find((c) => textOf(c).includes(want));
      if (el) break;
    }
  }
  if (!el || !visible(el)) return { ok: false, why: el ? "not visible" : "not found", consent: !!window.__ksConsentDone, seen: [...document.querySelectorAll("button")].filter(visible).map((b) => textOf(b)).slice(0, 15) };
  if (step.dryRun) return { ok: true, found: (el.innerText || el.value || "").trim().slice(0, 40) }; // canary: locate only
  if (step.action === "click") {
    el.scrollIntoView({ block: "center" });
    // Links that open a new tab would leave our work tab behind: open them here instead.
    const link = el.closest("a[target]");
    if (link && link.target !== "_self") link.removeAttribute("target");
    // Revoke flows: answer a native confirm() OK only if its text contains step.autoConfirm.
    const seen = (window.__ksDialogs || []).length;
    if (step.autoConfirm != null) window.__ksAutoConfirm = step.autoConfirm;
    el.click();
    if (step.autoConfirm != null) window.__ksAutoConfirm = null;
    return { ok: true, dialogs: (window.__ksDialogs || []).slice(seen) };
  } else {
    const value = String(step.value || "").replace("{date}", new Date().toISOString().slice(0, 10));
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, value); // works with React-controlled inputs
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { ok: true };
}

function readKey(step) {
  const KEY_RE = /(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_\-]{23,}/g;
  const base = new Set(window.__ksBaseline || []);
  const pick = (list) => {
    list = list.filter((k) => !base.has(k)); // only keys that appeared after our clicks
    if (step.prefix) {
      const p = list.find((k) => k.startsWith(step.prefix));
      if (p) return p;
    }
    return list.sort((a, b) => b.length - a.length)[0] || null;
  };
  if (step.selector) {
    try {
      const el = document.querySelector(step.selector);
      const k = el && pick(String(el.value || el.textContent).match(KEY_RE) || []);
      if (k) return k;
    } catch (_) {}
  }
  const clip = pick((window.__keygalClip || []).flatMap((t) => t.match(KEY_RE) || []));
  if (clip) return clip;
  const all = [];
  document.querySelectorAll("input, textarea").forEach((el) => all.push(...(el.value.match(KEY_RE) || [])));
  document.querySelectorAll("code, pre, kbd, span, td, p").forEach((el) => {
    if (el.children.length <= 2) all.push(...(el.textContent.match(KEY_RE) || []));
  });
  return pick(all);
}

// ---------- drive mode: an agent explores a site step by step ----------
// The agent is the brain (look → decide → click); the extension is the hands.
// Every successful action is recorded so it can be saved as a recipe.

async function workTab() {
  const id = await get("workTabId");
  if (id != null) {
    try { return await chrome.tabs.get(id); } catch (_) {}
  }
  const t = await chrome.tabs.create({ url: "about:blank", active: true });
  await set("workTabId", t.id);
  return t;
}

async function drive() { return (await get("drive")) || { startUrl: null, steps: [] }; }

// Runs in the page. Describes what's on screen, with key-like strings masked
// so a key never reaches the agent.
function describePage() {
  const KEY_RE = /(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_\-]{23,}/g;
  const mask = (s) => String(s || "").replace(KEY_RE, (k) => `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`);
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const label = (el) => (el.innerText || el.value || el.getAttribute("aria-label") || el.title || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const clickables = [...new Set([...document.querySelectorAll("button, a, [role=button], [role=menuitem], [role=tab], input[type=submit]")]
    .filter(visible).map(label).filter(Boolean))].slice(0, 120).map(mask);
  const inputs = [...document.querySelectorAll("input:not([type=hidden]), textarea, select")].filter(visible).map((el) => ({
    type: el.type || el.tagName.toLowerCase(),
    name: el.name || "", placeholder: el.placeholder || "",
    label: (el.labels && el.labels[0] ? el.labels[0].innerText.trim() : el.getAttribute("aria-label") || ""),
    id: el.id || "",
  }));
  return { url: location.href, title: document.title, clickables, inputs, text: mask(document.body.innerText).slice(0, 4000) };
}

// Runs in the page. Finds each key row on a "your API keys" list: the site's
// masked display (e.g. virlo_tkn_03uM••••), the row's text, and any internal
// key ID the page carries (data-* attributes, links, React list keys).
function listKeyRows(opts) {
  const MASK_RE = /[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{0,8}|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/g;
  const KEY_RE = /(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_\-]{23,}/g;
  const masks = (s) => (String(s || "").match(MASK_RE) || []);
  // Smallest visible elements whose text contains exactly one masked key
  // (the prefix and the dots are often in separate text nodes).
  const hits = [...document.body.querySelectorAll("*")].filter((el) =>
    el.offsetParent !== null && masks(el.innerText).length === 1 &&
    ![...el.children].some((c) => masks(c.innerText).length));
  const reactKey = (el) => {
    const f = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    for (let fib = f && el[f], i = 0; fib && i < 12; fib = fib.return, i++) {
      if (fib.key && !/^\d{1,3}$/.test(fib.key)) return String(fib.key);
    }
    return null;
  };
  const rows = [];
  for (const hit of hits) {
    let row = hit;
    while (row.parentElement && row.parentElement !== document.body && masks(row.parentElement.innerText).length === 1) row = row.parentElement;
    if (rows.some((r) => r.el === row)) continue;
    const ids = new Set();
    [row, ...row.querySelectorAll("*")].forEach((el) => {
      for (const at of el.attributes) {
        if (/^(data-|id$|value$|href$|aria-controls$)/.test(at.name) && /[A-Za-z0-9]{6,}/.test(at.value) && !/^(radix|headlessui|:r)/.test(at.value)) ids.add(`${at.name}=${at.value}`);
      }
    });
    const rk = reactKey(row) || reactKey(hit);
    if (rk) ids.add(`reactKey=${rk}`);
    rows.push({
      el: row,
      display: masks(hit.innerText)[0],
      text: row.innerText.replace(KEY_RE, (k) => (/^[a-z0-9]+(?:[-\/][a-z0-9]+){2,}$/.test(k) ? k : "[KEY]")).replace(/\s+/g, " ").trim().slice(0, 240),
      // Internal IDs that look like UUIDs are kept (they're anchors, not secrets).
      // Anything else key-like is replaced by a description of its shape.
      ids: [...ids].map((x) => x.replace(KEY_RE, (k) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k) ? k
          : `[KEY-LIKE ${k.length} chars, starts ${k.slice(0, 4)}…]`)).slice(0, 12),
    });
  }
  if (opts && opts.click) {
    // Click a button inside ONE specific row, found by the site's own key ID
    // (or exact masked display). Refuse if that doesn't pick exactly one row.
    const want = opts.click;
    const idOf = (r) => (r.ids.find((i) => !i.includes("[KEY-LIKE")) || "").split("=").slice(1).join("=");
    const matches = rows.filter((r) => (want.siteKeyId ? idOf(r) === want.siteKeyId : r.display === want.display));
    if (matches.length !== 1) return { clicked: false, reason: `${matches.length} rows match` };
    const norm = (x) => (x || "").replace(/\s+/g, " ").trim().toLowerCase();
    const btn = [...matches[0].el.querySelectorAll("button, a, [role=button]")].find((b) =>
      norm(b.innerText || b.getAttribute("aria-label") || b.title).includes(norm(want.text)));
    if (!btn) return { clicked: false, reason: `no "${want.text}" button in that row` };
    if (want.autoConfirm != null) window.__ksAutoConfirm = want.autoConfirm;
    const seen = (window.__ksDialogs || []).length;
    btn.click();
    window.__ksAutoConfirm = null;
    return { clicked: true, display: matches[0].display, hooked: !!window.__ksDialogs, dialogs: (window.__ksDialogs || []).slice(seen) };
  }
  return rows.map(({ el, ...r }) => r);
}

async function handleJob(job) {
  const a = job.args || {};
  switch (job.cmd || "get") {
    case "get": {
      // The helper sends the recipe it resolved, so both sides run the same one.
      const recipe = a.recipe || await getRecipe(job.site || a.site);
      const { key, account, newRows, sawBefore } = await runRecipe(job.site || a.site, { label: a.label, recipe });
      return { key, account, profile: await profileEmail(), newRows, sawBefore, envVar: recipe && recipe.envVar };
    }
    case "info": {
      const tabs = await chrome.tabs.query({});
      const hosts = [...new Set(tabs.map((t) => { try { return new URL(t.url).hostname; } catch (_) { return null; } }).filter(Boolean))];
      return { data: { extensionId: chrome.runtime.id, profile: await profileEmail(), userAgent: navigator.userAgent, tabCount: tabs.length, openSites: hosts } };
    }
    case "open": {
      const t = await workTab();
      await chrome.tabs.update(t.id, { url: a.url, active: true });
      await sleep(400);
      const loaded = await waitLoaded(t.id);
      const d = await drive();
      if (a.fresh || !d.startUrl) { d.startUrl = a.url; d.steps = []; }
      else d.steps.push({ action: "goto", url: a.url });
      await set("drive", d);
      return { data: { url: loaded.url, title: loaded.title, recordingFrom: d.startUrl } };
    }
    case "look": {
      const t = await workTab();
      return { data: await inPage(t.id, describePage) };
    }
    case "screenshot": {
      const t = await workTab();
      await chrome.tabs.update(t.id, { active: true });
      await chrome.windows.update(t.windowId, { focused: true });
      await sleep(300);
      return { data: { png: await chrome.tabs.captureVisibleTab(t.windowId, { format: "png" }) } };
    }
    case "rowclick": {
      const t = await workTab();
      const r = await inPage(t.id, listKeyRows, { click: { siteKeyId: a.siteKeyId, display: a.display, text: a.text, autoConfirm: a.autoConfirm } });
      if (!r || !r.clicked) throw new Error(`Row click refused: ${(r && r.reason) || "page error"}`);
      await sleep(800);
      return { data: r };
    }
    case "revoke": {
      // a = { url, siteKeyId, rowButton, menuItem?, confirmButton? (old name: confirm), nativeConfirm?, domains? }
      const where = { action: "revoke" };
      if (a.domains && !onDomain(a.url, a.domains)) throw new RunError("off-domain", "The keys page isn't on the recipe's domains", where);
      const t = await workTab();
      await chrome.tabs.update(t.id, { url: a.url, active: true });
      await sleep(400);
      await waitLoaded(t.id);
      const ready = await retry(async () => { const r = await inPage(t.id, listKeyRows); return r && r.length ? { ok: true } : null; }, 8000);
      if (!ready) throw new RunError("step-failed", "Key list didn't load", where);
      const r = await inPage(t.id, listKeyRows, { click: { siteKeyId: a.siteKeyId, text: a.rowButton, autoConfirm: a.nativeConfirm } });
      if (!r || !r.clicked) throw new RunError("revoke-refused", `Refused to revoke: ${(r && r.reason) || "page error"}`, where);
      const dialogs = [...(r.dialogs || [])];
      await sleep(800);
      const confirmText = a.confirmButton || a.confirm;
      for (const [text, what] of [[a.menuItem, "menu item"], [confirmText, "confirmation"]]) {
        if (!text) continue;
        const c = await retry(() => inPage(t.id, doStep, { action: "click", text, autoConfirm: a.nativeConfirm || null }), 8000);
        if (!c) throw new RunError("step-failed", `Couldn't find the "${text}" ${what}`, where);
        dialogs.push(...(c.dialogs || []));
        await sleep(800);
      }
      if (a.nativeConfirm && !dialogs.some((d) => d.type === "confirm" && d.msg.toLowerCase().includes(a.nativeConfirm.toLowerCase()))) {
        throw new RunError("confirm-mismatch", `Expected a confirm popup mentioning "${a.nativeConfirm}"; didn't see one`, where);
      }
      // Proof: the row with that ID is gone (or no longer active).
      const gone = await retry(async () => {
        const rows = await inPage(t.id, listKeyRows);
        const still = (rows || []).find((x) => x.ids.some((i) => i.endsWith("=" + a.siteKeyId)));
        return !still || /revoked|inactive/i.test(still.text) ? { ok: true } : null;
      }, 10000);
      return { data: { revoked: !!gone, display: r.display } };
    }
    case "canary": {
      // Replay a recipe up to (not including) the step that creates a key, then back out.
      // Proves every step still works without minting anything.
      const recipe = a.recipe;
      const t = await workTab();
      const report = { site: recipe.site, steps: [], status: "ok" };
      if (!onDomain(recipe.startUrl, recipeDomains(recipe))) return { data: { ...report, status: "broken", reason: "off-domain start page" } };
      await chrome.tabs.update(t.id, { url: recipe.startUrl, active: true });
      await sleep(400);
      let tab = await waitLoaded(t.id);
      await sleep(1200); // SPA login walls render after load
      if (await isLoginPage(t.id, recipe)) return { data: { ...report, status: "needs-login", at: (await chrome.tabs.get(t.id)).url } };
      const mintAt = recipe.steps.findIndex((s) => s.mints);
      if (mintAt < 0) return { data: { ...report, status: "broken", reason: "recipe has no step marked mints:true" } };
      for (let i = 0; i <= mintAt; i++) {
        let step = recipe.steps[i];
        if (step.value) step = { ...step, value: step.value.replace("{label}", "keygal-canary") };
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
        const rows = await retry(async () => { const r = await inPage(t.id, listKeyRows); return r && r.length ? { ok: true, r } : null; }, 6000);
        report.keyRows = rows ? rows.r.length : 0;
      }
      report.account = await readAccount(t.id, recipe).catch(() => null);
      return { data: report };
    }
    case "rows": {
      const t = await workTab();
      if (a.url) {
        await chrome.tabs.update(t.id, { url: a.url, active: true });
        await sleep(400);
        await waitLoaded(t.id);
      }
      // lists often render after load; wait for rows to appear
      const rows = await retry(async () => { const r = await inPage(t.id, listKeyRows); return r && r.length ? { ok: true, r } : null; }, 8000);
      return { data: rows ? rows.r : [] };
    }
    case "click":
    case "fill": {
      const t = await workTab();
      const step = job.cmd === "click"
        ? { action: "click", text: a.text, selector: a.selector || null }
        : { action: "fill", selector: a.selector, value: a.value, label: a.selector };
      retry.lastError = null;
      const r = await retry(() => inPage(t.id, doStep, step), 8000);
      if (!r) throw new Error(`Couldn't ${job.cmd} "${a.text || a.selector}"` + (retry.lastError ? ` (page error: ${retry.lastError})` : ""));
      await sleep(800);
      const loaded = await waitLoaded(t.id);
      const d = await drive();
      d.steps.push(step);
      await set("drive", d);
      return { data: { url: loaded.url, title: loaded.title } };
    }
    case "readkey": {
      const t = await workTab();
      const step = { action: "readKey", prefix: a.prefix || "", selector: a.selector || null };
      const key = await retry(() => inPage(t.id, readKey, step), 10000);
      if (!key) throw new Error("No new key found on the page");
      const account = await inPage(t.id, pageAccount).catch(() => null);
      const d = await drive();
      d.steps.push(step);
      await set("drive", d);
      return { key, account, profile: await profileEmail() };
    }
    case "save": {
      const d = await drive();
      if (!d.startUrl || !d.steps.some((s) => s.action === "readKey")) throw new Error("Nothing to save: open a page, click through, and readkey first");
      const recipe = tidyRecipe({
        site: a.site, startUrl: d.startUrl, loginPatterns: DEFAULT_LOGIN, steps: d.steps,
        envVar: a.envVar || `${a.site.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`,
      }, "agent");
      const saved = await saveRecipe(recipe);
      await chrome.storage.local.remove("drive");
      return { data: { saved: recipe.site, steps: recipe.steps.length, ...(saved.warning ? { warning: saved.warning } : {}) } };
    }
    case "reload": // picks up code changes without a trip to chrome://extensions
      stopping = true;
      setTimeout(() => chrome.runtime.reload(), 300);
      return { data: { reloading: true } };
    default:
      throw new Error(`Unknown command ${job.cmd}`);
  }
}

// ---------- agent jobs from the local helper ----------
async function serverUp() {
  try { return (await fetch(`${SERVER}/health`, { headers: HDR })).ok; } catch (_) { return false; }
}

let polling = false;
let stopping = false;
async function pollLoop() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      let job;
      try {
        const me = await profileEmail(); // tells the helper which Chrome profile this KeyGal lives in
        const r = await fetch(`${SERVER}/next`, { headers: { ...HDR, "X-KeyGal-Profile": me || "unknown", "X-KeyGal-Engine": String(ENGINE) } }); // long-poll
        if (r.status === 204) continue;
        if (r.status !== 200) { await sleep(5000); continue; }
        job = await r.json();
        if (stopping) break; // about to reload: don't ack, so the helper requeues it
        await fetch(`${SERVER}/ack`, { method: "POST", headers: HDR, body: JSON.stringify({ id: job.id }) });
      } catch (_) {
        break; // helper not running; the alarm retries every 30s
      }
      let body;
      try { body = { id: job.id, ...(await handleJob(job)) }; }
      catch (e) { body = { id: job.id, error: String(e.message || e), errorInfo: errorInfo(e) }; }
      await fetch(`${SERVER}/result`, { method: "POST", headers: HDR, body: JSON.stringify(body) }).catch(() => {});
    }
  } finally {
    polling = false;
  }
}

chrome.alarms.create("poll", { periodInMinutes: 0.5 });
chrome.alarms.create("feed", { periodInMinutes: 60 });
chrome.alarms.onAlarm.addListener((a) => a.name === "poll" && pollLoop());
chrome.alarms.onAlarm.addListener((a) => a.name === "feed" && refreshFeedNow());
chrome.runtime.onStartup.addListener(pollLoop);
chrome.runtime.onInstalled.addListener(pollLoop);
chrome.runtime.onStartup.addListener(refreshFeedNow);
chrome.runtime.onInstalled.addListener(refreshFeedNow);
pollLoop();
