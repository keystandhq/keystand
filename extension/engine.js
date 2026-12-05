// Keyrack recipe engine: the functions that run inside the page, plus small pure helpers.
// Loaded by background.js with importScripts and by the Node tests with require.
//
// In-page functions (looksLikeLogin, doStep, readKey, describePage, listKeyRows, openDialogs,
// pageFingerprint, hasSelector, reauthHit) are serialised into the page with chrome.scripting.executeScript, so each
// must be self-contained: no references to anything outside its own body.
//
// Key pattern (same everywhere: recorder.js, scrub.js, the keyrack script): 24+ key characters with
// at least one letter and one digit. A "." may sit inside a key when 8+ key characters follow it,
// so z.ai's {32hex}.{secret} reads whole, while "...", sentence dots and "example.com" don't join.

const KEY_SOURCE = "(?=[A-Za-z0-9_\\-.]*\\d)(?=[A-Za-z0-9_\\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\\-]|\\.(?=[A-Za-z0-9_\\-]{8})){23,}";
const keyRegExp = (flags = "g") => new RegExp(KEY_SOURCE, flags);

// Does a pasted string look like this site's key? {ok} or {ok: false, why} (why never echoes the value).
function validateKey(key, prefix) {
  const k = typeof key === "string" ? key.trim() : "";
  if (!k) return { ok: false, why: "empty" };
  if (k.length > 1024 || /\s/.test(k)) return { ok: false, why: "not a single key (spaces or too long)" };
  if (prefix && !k.startsWith(prefix)) return { ok: false, why: `should start with ${prefix}` };
  if (!new RegExp(`^(?:${KEY_SOURCE})$`).test(k)) return { ok: false, why: "doesn't look like an API key" };
  return { ok: true, key: k };
}

// Click, then wait for `present()`; re-click with backoff if it doesn't show up.
// A mints step is re-clicked only if *nothing* changed (fingerprint equal, no request started):
// minting twice is the worst failure, so any sign of life means stop and let a human finish.
async function clickUntil({ click, present, fingerprint, sleep, mints = false, tries = 4, waitMs = 1500, backoff = [500, 1000, 2000] }) {
  const waitFor = async () => {
    for (let t = 0; t < waitMs; t += 250) {
      if (await present()) return true;
      await sleep(250);
    }
    return !!(await present());
  };
  let clicks = 0, last = null;
  for (let n = 0; n < tries; n++) {
    const fp = mints ? await fingerprint() : null;
    if (mints && (!fp || fp.net < 0)) tries = 1; // can't prove a re-click is safe: click once only
    last = await click();
    if (!last) return { ok: false, reason: clicks ? "click-failed" : "not-found", clicks };
    clicks++;
    if (await waitFor()) return { ok: true, clicks, result: last };
    if (mints) {
      const fp2 = await fingerprint();
      if (!fp2 || JSON.stringify(fp) !== JSON.stringify(fp2)) return { ok: false, reason: "changed", clicks };
    }
    if (n < tries - 1) await sleep(backoff[Math.min(n, backoff.length - 1)]);
  }
  return { ok: false, reason: "never-appeared", clicks };
}

// ---------------- in-page functions (self-contained) ----------------

// Some sites show a login wall without a login-looking URL (Groq /keys, Anthropic, Exa, Deepgram).
// A password field alone is not enough (a settings page with a "change password" form, e.g. Neon): it takes a
// login-like URL, or a password field with a sign-in submit button, no change-password fields and no app navigation.
function looksLikeLogin() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const pw = [...document.querySelectorAll('input[type="password"]')].filter(visible);
  if (pw.length) {
    const url = String(location.href).toLowerCase();
    if (/\/(log-?in|sign-?in|signin|auth|sso|session|oauth2?|authorize|realms)(?=[\/?#.]|$)|accounts\.google\.com/.test(url)) return true;
    const attrs = (el) => [el.name, el.id, el.getAttribute("autocomplete"), el.placeholder, el.getAttribute("aria-label")].join(" ").toLowerCase();
    const changeForm = pw.length > 1 || pw.some((el) => /new-password|\bnew\b|old|confirm|repeat|change|update/.test(attrs(el)));
    const navLinks = [...document.querySelectorAll("nav a, [role=navigation] a, aside a, nav button, aside button")].filter(visible).length;
    const scope = pw[0].closest("form") || document.body;
    const submit = /^(sign ?in|log ?in|login|continue|next|submit)\b/i;
    const signIn = [...scope.querySelectorAll("button, input[type=submit], [role=button]")].filter(visible)
      .some((b) => submit.test((b.innerText || b.value || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim()));
    return signIn && !changeForm && navLinks < 4;
  }
  const sso = /^(continue|sign in|log in|login) with (google|github|email|sso|microsoft|apple|azure)$|^(google|github)$/i;
  const btns = [...document.querySelectorAll("button, a, [role=button]")].filter(visible).map((b) => (b.innerText || "").trim());
  return btns.some((t) => sso.test(t)) && /log ?in|sign ?in|create an account|sign up/i.test(document.body.innerText || "");
}

// A cheap picture of the page, to tell "the click did nothing" from "something happened".
function pageFingerprint() {
  const dialogs = document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]').length;
  return {
    url: location.href,
    nodes: document.getElementsByTagName("*").length,
    text: (document.body.innerText || "").length,
    dialogs,
    net: typeof window.__ksNetCount === "function" ? window.__ksNetCount() : -1,
  };
}

function hasSelector(sel) {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  try { return [...document.querySelectorAll(sel)].some(visible); } catch (_) { return false; }
}

// Which re-auth ("sudo mode") pattern is on screen, if any: URL substring or visible text.
function reauthHit(patterns) {
  const url = String(location.href).toLowerCase();
  const text = String(document.body.innerText || "").toLowerCase();
  for (const p of patterns || []) {
    const q = String(p).toLowerCase();
    if (q && (url.includes(q) || text.includes(q))) return p;
  }
  return null;
}

function doStep(step) {
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const textOf = (el) => norm(el.innerText || el.value || el.getAttribute("aria-label") || el.title);
  // Remember key-like strings already on the page so readKey can spot the new one.
  window.__ksBaseline = window.__ksBaseline || [];
  document.querySelectorAll("input, textarea").forEach((el) => window.__ksBaseline.push(...(String(el.value || "").match(KEY_RE) || [])));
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
    const REJECT = /^(reject all( cookies)?|reject( cookies)?|reject (all )?(non-essential|optional)( cookies)?|decline( all)?( optional| non-essential)?( cookies)?|deny( all)?|refuse( all)?|(use )?(only|strictly)? ?necessary( cookies)?( only)?|only (essential|necessary|required)( cookies)?|(essential|required) (cookies )?only|necessary only|continue without accepting|disagree|i (do not|don't) agree)$/i;
    const btns = [...document.querySelectorAll("button, a, [role=button]")].filter(visible);
    let btn = known && visible(known) ? known : btns.find((b) => REJECT.test(norm(b.innerText || b.value || "")) && consentBox(b));
    // No decline button: close the banner with its own explicit close control (never "accept").
    if (!btn) btn = btns.find((b) => /^(close|dismiss|×|✕|x)$/i.test(norm(b.getAttribute("aria-label") || b.innerText || "")) && consentBox(b)
      && !/accept|agree|allow|ok\b|got it/i.test(norm(b.innerText || "")));
    if (btn) { btn.click(); window.__ksConsentDone = true; }
  })();

  // Promo / onboarding / "what's new" modals (Pinecone): a modal with an explicit close control, no form fields,
  // and none of this step's target in it. Only ever its close button is clicked; nothing inside it counts as a target.
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const closeOf = (box) => [...box.querySelectorAll("button, [role=button], a")].filter(visible).find((b) =>
    /^(close|dismiss|close (modal|dialog|banner|popup)|×|✕|x|no,? thanks|skip|maybe later|not now)$/i.test(norm(b.getAttribute("aria-label") || b.innerText || b.title || "")));
  const PROMO_TXT = /\b(new|introducing|announc\w*|what'?s new|welcome|try|upgrade|tour|get started|webinar|launch\w*|discover|feature\w*|offer|free trial|onboarding|survey|feedback|tips?)\b/i;
  const promos = [];
  for (const box of [...document.querySelectorAll(DLG)].filter(visible)) {
    if (isConsent(box) || box.querySelector("input:not([type=hidden]), textarea, select, code, pre")) continue;
    if (!PROMO_TXT.test(box.innerText || "")) continue;
    let mine = false;
    try { mine = !!(step.selector && box.querySelector(step.selector)); } catch (_) {}
    if (!mine && step.action === "click") {
      const want = (Array.isArray(step.text) ? step.text : step.text ? [step.text] : []).map(norm).filter(Boolean);
      mine = [...box.querySelectorAll("button, a, [role=button], [role=menuitem], [role=option]")].some((b) => want.includes(textOf(b)));
    }
    const close = !mine && closeOf(box);
    if (close) promos.push([box, close]);
  }
  if (promos.length && !step.dryRun) for (const [, close] of promos) close.click();
  const inPromo = (el) => promos.some(([box]) => box.contains(el));

  // Labels: one string, a list of alternatives, and/or an anchored case-insensitive regex.
  const alts = (Array.isArray(step.text) ? step.text : step.text ? [step.text] : []).map(norm).filter(Boolean);
  let re = null;
  try { re = step.textRe ? new RegExp(`^(?:${step.textRe})$`, "i") : null; } catch (_) { return { ok: false, why: "bad textRe" }; }
  const labelled = alts.length > 0 || !!re;
  const rank1 = (t) => (alts.includes(t) ? 3 : re && re.test(t) ? 2 : alts.some((a) => t.includes(a)) ? 1 : 0);
  // step.attrs (the drive surface only): also match account pickers by data-identifier / data-email and aria-labels
  // containing the text (Google's account chooser shows the email split across nodes).
  const attrRank = (el) => {
    if (!step.attrs) return 0;
    let best = 0;
    for (const a of ["data-identifier", "data-email", "aria-label"]) {
      const t = norm(el.getAttribute(a));
      if (t) best = Math.max(best, alts.includes(t) ? 3 : re && re.test(t) ? 2 : alts.some((x) => t.includes(x)) ? 1 : 0);
    }
    return best;
  };
  const rank = (el) => Math.max(rank1(textOf(el)), attrRank(el));
  // pick: "first" (default) | "last" | index into the candidates that matched best.
  const choose = (list) => {
    if (!list.length) return null;
    const p = step.pick == null ? "first" : step.pick;
    if (p === "last") return list[list.length - 1];
    if (Number.isInteger(p)) return list[p] || null;
    return list[0];
  };

  let el = null;
  if (step.action === "select") {
    try { el = step.selector ? document.querySelector(step.selector) : null; } catch (_) {}
    if (!el || !visible(el) || !el.options) return { ok: false, why: el ? "not a visible select" : "not found" };
    const opts = [...el.options].filter((o) => !o.disabled);
    const want = (Array.isArray(step.option) ? step.option : step.option ? [step.option] : []).map(norm).filter(Boolean);
    const exact = opts.filter((o) => want.includes(norm(o.text)));
    const part = opts.filter((o) => want.some((w) => norm(o.text).includes(w)));
    const opt = want.length ? choose(exact.length ? exact : part) : choose(opts);
    if (!opt) return { ok: false, why: "option not found" };
    if (step.dryRun) return { ok: true, found: norm(opt.text).slice(0, 40) };
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, opt.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }
  if (step.selector && step.action === "click" && step.pick != null && !labelled) {
    try { el = choose([...document.querySelectorAll(step.selector)].filter(visible)); } catch (_) {}
  } else {
    try { el = step.selector ? [...document.querySelectorAll(step.selector)].find((x) => !inPromo(x)) || null : null; } catch (_) {}
    if (el && step.action === "click" && labelled && !rank(el)) el = null;
  }
  if (!el && step.action === "click" && labelled) {
    const sel = "button, a, [role=button], [role=menuitem], [role=tab], [role=option], input[type=submit], label" + (step.attrs ? ", [data-identifier], [data-email], [role=link]" : "");
    const all = [...document.querySelectorAll(sel)].filter((c) => visible(c) && !inPromo(c));
    // If a dialog is open, its buttons win (e.g. "Generate Key" on the page vs in the modal).
    const inDialog = all.filter((c) => { const d = c.closest(DLG); return d && !isConsent(d); });
    for (const cands of [inDialog, all]) {
      for (const r of [3, 2, 1]) {
        // nested matches (a span inside a matching button): keep the outermost
        const tier = cands.filter((c) => rank(c) === r);
        // step.unique (drive clicks on delete/revoke-like labels): more than one equally good match is a refusal,
        // never "the first one" (that is how a drive click can hit another key's row).
        const outer = tier.filter((c) => !tier.some((o) => o !== c && o.contains(c))); // a span inside a matching button
        if (outer.length > 1 && step.unique && step.pick == null) return { ok: false, why: `${outer.length} elements match; use rowclick for a row's button`, ambiguous: true };
        if (tier.length) { el = choose(tier); break; }
      }
      if (el) break;
    }
  }
  if (!el || !visible(el)) return { ok: false, why: el ? "not visible" : "not found", consent: !!window.__ksConsentDone, seen: [...document.querySelectorAll("button")].filter(visible).map((b) => textOf(b)).slice(0, 15) };
  if (step.dryRun) return { ok: true, found: (el.innerText || el.value || "").trim().slice(0, 40) }; // canary: locate only
  if (step.action === "click") {
    el.scrollIntoView({ block: "center" });
    // Links that open a new tab would leave our work tab behind: open them here instead.
    const link = el.closest("a[target]");
    if (link && link.getAttribute("target") !== "_self") link.removeAttribute("target");
    // Revoke flows: answer a native confirm() OK only if its text contains step.autoConfirm.
    const seen = (window.__ksDialogs || []).length;
    if (step.autoConfirm != null) window.__ksAutoConfirm = step.autoConfirm;
    // Popup triggers (Radix/Headless UI selects and menus) open on pointerdown and ignore a bare click().
    // Their options (role=option/menuitem) select on pointerup, so they get the same pointer sequence.
    const item = el.closest('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]');
    const trigger = item || el.closest('[aria-haspopup], [role="combobox"]') || (el.matches("[aria-expanded]") ? el : null);
    if (trigger && (item || trigger.getAttribute("aria-expanded") !== "true")) {
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1 };
      trigger.dispatchEvent(new PointerEvent("pointerdown", { ...o, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      trigger.dispatchEvent(new MouseEvent("mousedown", o));
      trigger.dispatchEvent(new PointerEvent("pointerup", { ...o, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      trigger.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 }));
      // Fall back to click() only if nothing happened (the menu stayed shut / the option is still on screen).
      if (item ? item.isConnected && visible(item) : trigger.getAttribute("aria-expanded") !== "true") el.click();
    } else {
      el.click();
    }
    if (step.autoConfirm != null) window.__ksAutoConfirm = null;
    return { ok: true, dialogs: (window.__ksDialogs || []).slice(seen) };
  } else {
    // {date} = today, {date+N} = N days from today (an expiry date field).
    const value = String(step.value || "").replace(/\{date(?:\+(\d{1,4}))?\}/g, (_, n) =>
      new Date(Date.now() + (n ? Number(n) : 0) * 86400000).toISOString().slice(0, 10));
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, value); // works with React-controlled inputs
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return { ok: true };
}

// step.from === "response": take what net-hook.js captured for this run (step.nonce), then fall
// back to the page and the clipboard like a DOM read.
// Only a key that appeared after the mint counts: anything in step.baseline (every key-like string on the page
// just before the mint click, kept by background.js so it survives a reload) or window.__ksBaseline is ignored.
// With a prefix (or step.keyRegex, full-match) a key must have it: never "the longest other string".
// Keys inside the dialog that opened after the mint (markPreMint) are preferred.
function readKey(step) {
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  let rx = null;
  try { rx = step.keyRegex ? new RegExp(`^(?:${step.keyRegex})$`) : null; } catch (_) { rx = null; }
  const fits = (k) => (!step.prefix || k.startsWith(step.prefix)) && (!rx || rx.test(k));
  if (step.from === "response" && typeof window.__ksNetTake === "function") {
    const k = window.__ksNetTake(step.nonce);
    if (k && fits(k)) return k;
  }
  const base = new Set([...(window.__ksBaseline || []), ...(Array.isArray(step.baseline) ? step.baseline : [])]);
  const pick = (list) => list.filter((k) => !base.has(k) && fits(k)).sort((a, b) => b.length - a.length)[0] || null;
  const scan = (root) => {
    const all = [];
    root.querySelectorAll("input, textarea").forEach((el) => all.push(...(String(el.value || "").match(KEY_RE) || [])));
    root.querySelectorAll("code, pre, kbd, span, td, p").forEach((el) => {
      if (el.children.length <= 2) all.push(...(el.textContent.match(KEY_RE) || []));
    });
    return all;
  };
  if (step.selector) {
    try {
      const el = document.querySelector(step.selector);
      const k = el && pick(String(el.value || el.textContent).match(KEY_RE) || []);
      if (k) return k;
    } catch (_) {}
  }
  const pre = window.__ksPreMint || null;
  if (pre) {
    const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
    for (const d of [...document.querySelectorAll(DLG)].filter((d) => !pre.includes(d))) {
      const k = pick(scan(d));
      if (k) return k;
    }
  }
  const clip = pick((window.__keyrackClip || []).flatMap((t) => t.match(KEY_RE) || []));
  if (clip) return clip;
  return pick(scan(document));
}

// Every key-like string on the page right now (inputs, text, the clipboard log): the "before" picture taken just
// before the mint click. background.js keeps it for the run and hands it to readKey as step.baseline.
// It also remembers which dialogs were already open (window.__ksPreMint), so the dialog the mint opens is known.
function markPreMint() {
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  window.__ksPreMint = [...document.querySelectorAll(DLG)];
  const all = [];
  document.querySelectorAll("input, textarea").forEach((el) => all.push(...(String(el.value || "").match(KEY_RE) || [])));
  all.push(...(String(document.body.innerText || "").match(KEY_RE) || []));
  document.querySelectorAll("*").forEach((el) => {
    for (const at of el.attributes || []) if (at.value && at.value.length >= 24) all.push(...(at.value.match(KEY_RE) || []));
  });
  (window.__keyrackClip || []).forEach((t) => all.push(...(String(t).match(KEY_RE) || [])));
  return [...new Set(all)].slice(0, 2000);
}

// readKey.reveal: after the mint, click "Show" / "Reveal" / an eye icon (or a Copy button when the clipboard hook
// is installed, so the copied key is read from window.__keyrackClip) INSIDE the dialog the mint opened, and nowhere
// else. {text} matches the control's text or aria-label; {selector} is evaluated inside that dialog only.
function revealKey(r) {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const pre = window.__ksPreMint;
  if (!pre) return { ok: false, why: "no mint mark" };
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const fresh = [...document.querySelectorAll(DLG)].filter((d) => visible(d) && !pre.includes(d) && !pre.some((p) => p.contains(d)));
  const top = fresh.filter((d) => !fresh.some((o) => o !== d && o.contains(d)));
  if (top.length !== 1) return { ok: false, why: top.length ? `${top.length} new dialogs` : "no new dialog after the mint" };
  const box = top[0];
  let els = [];
  if (r.selector) {
    try { els = [...box.querySelectorAll(r.selector)].filter(visible); } catch (_) { return { ok: false, why: "bad reveal selector" }; }
  } else {
    const alts = (Array.isArray(r.text) ? r.text : [r.text]).map(norm).filter(Boolean);
    const label = (b) => norm(b.innerText || b.getAttribute("aria-label") || b.title);
    const cands = [...box.querySelectorAll("button, [role=button], a, [aria-label], [title]")].filter(visible);
    els = cands.filter((b) => alts.includes(label(b)));
    if (!els.length) els = cands.filter((b) => alts.some((a) => label(b).includes(a)));
    els = els.filter((b) => !els.some((o) => o !== b && o.contains(b)));
  }
  if (els.length !== 1) return { ok: false, why: `${els.length} reveal controls in the dialog` };
  const el = els[0];
  const isCopy = /copy/.test(norm(el.innerText || el.getAttribute("aria-label") || el.title || ""));
  if (isCopy && !Array.isArray(window.__keyrackClip)) return { ok: false, why: "copy button but no clipboard hook" };
  el.click();
  return { ok: true, copy: isCopy };
}

// Describes what's on screen, with key-like strings masked so a key never reaches the agent.
function describePage() {
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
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

// Finds each key row on a "your API keys" list: the site's masked display (e.g. virlo_tkn_03uM••••),
// the row's text, and any internal key ID the page carries (data-* attributes, links, React keys).
// Pages that show no masked key at all (e.g. "name (d3f)") fall back to table/grid rows
// (tbody tr, [role=row]) with display null; those rows can only be picked by click.rowText.
function listKeyRows(opts) {
  // A word ending in "..." / "…" ("Search everything...", "Checking status…") is UI text, not a mask:
  // a dotted mask needs 2+ shown characters after the dots ("sk-...xxxx"); bullets may end the display.
  // "•••••••• Key ending in L87x" (Tavily) is a mask too; its display is kept as "••••••••xxxx".
  const MASK_RE = /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const masks = (s) => (String(s || "").match(MASK_RE) || []).map((m) => m.replace(/\s*(?:key\s+)?ending\s+in\s*/i, ""));
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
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
  const found = []; // [rowElement, hitElement or null]
  for (const hit of hits) {
    let row = hit;
    // Climb to the widest ancestor holding only this mask, but never past a table/list row: with one
    // key on the page the climb would otherwise swallow the whole page (and its nav links' ids).
    while (!row.matches("tr, [role=row], li") && row.parentElement && row.parentElement !== document.body && masks(row.parentElement.innerText).length === 1) row = row.parentElement;
    if (!found.some(([r]) => r === row)) found.push([row, hit]);
  }
  if (!found.length) {
    // No masked keys: generic table/grid rows. Header rows and empty rows are skipped; when rows
    // nest (a [role=row] inside a tr), the innermost wins.
    // Empty-state rows ("No tokens yet", a single cell spanning the table) are not key rows (Sentry).
    const EMPTY = /^(no\b.{0,60}\b(yet|found|results?|available|to (show|display))\b|nothing (here|to show|yet)|empty|no data|no (api )?(keys?|tokens?|items?|records?|rows?)\b)/i;
    const emptyRow = (el) => {
      const cells = [...el.children].filter(visible);
      const span = cells.length === 1 && (Number(cells[0].getAttribute("colspan")) > 1 || cells[0].getAttribute("aria-colspan"));
      const t = (el.innerText || "").replace(/\s+/g, " ").trim();
      return !!span || (EMPTY.test(t) && t.length < 200 && !el.querySelector("button, [role=button], a[href]"));
    };
    const cands = [...document.body.querySelectorAll("tbody > tr, [role=row]")].filter((el) =>
      visible(el) && !el.querySelector("th, [role=columnheader]") && (el.innerText || "").trim() && !emptyRow(el));
    for (const el of cands) if (!cands.some((o) => o !== el && el.contains(o))) found.push([el, null]);
  }
  const rows = [];
  for (const [row, hit] of found) {
    const ids = new Set();
    [row, ...row.querySelectorAll("*")].forEach((el) => {
      for (const at of el.attributes) {
        if (/^(data-|id$|value$|href$|aria-controls$)/.test(at.name) && !/^data-[\w-]*tooltip/.test(at.name) && /[A-Za-z0-9]{6,}/.test(at.value) && !/^(radix|headlessui|:r)/.test(at.value) && !/_r_[0-9a-z]+_|:r[0-9a-z]+:/.test(at.value)) ids.add(`${at.name}=${at.value}`);
      }
    });
    const rk = reactKey(row) || (hit && reactKey(hit));
    if (rk) ids.add(`reactKey=${rk}`);
    rows.push({
      el: row,
      display: hit ? masks(hit.innerText)[0] : null,
      text: row.innerText.replace(KEY_RE, (k) => (/^[a-z0-9]+(?:[-\/][a-z0-9]+){2,}$/.test(k) ? k : "[KEY]")).replace(/\s+/g, " ").trim().slice(0, 240),
      // Internal IDs that look like UUIDs are kept (they're anchors, not secrets).
      // Anything else key-like is replaced by a description of its shape.
      ids: [...ids].map((x) => x.replace(KEY_RE, (k) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k) ? k
          : `[KEY-LIKE ${k.length} chars, starts ${k.slice(0, 4)}…]`)).slice(0, 12),
    });
  }
  if (opts && opts.click) {
    // Click a button inside ONE specific row, found by (in this order) the site's own key ID, the
    // exact masked display, or rowText (our label + a few key characters, e.g. "agent-1(d3f)",
    // compared without whitespace). Refuse if that doesn't pick exactly one row. Never by position.
    const want = opts.click;
    const squash = (x) => String(x || "").replace(/\s+/g, "");
    // Same rule as the helper's site_id(): skip UI-state/styling/analytics attributes and key-like values.
    const NOISE = /^(?:data-(?:state|color|variant|size|theme|side|align|orientation|disabled|selected|checked|highlighted|active|open|statsig[\w-]*|testid|test-id|test|cy|qa|e2e[\w-]*|component|source[\w-]*|element|sentry[\w-]*|part|scope|slot|index|[\w-]*tooltip[\w-]*|tracking[\w-]*|analytics[\w-]*|radix[\w-]*)|aria-[\w-]+|class|style|role|type|tabindex)=/i;
    const idOf = (r) => {
      for (const i of r.ids) {
        if (i.includes("[KEY-LIKE") || NOISE.test(i)) continue;
        let v = i.includes("=") ? i.split("=").slice(1).join("=") : i;
        if (i.startsWith("reactKey=") && v.includes(":")) v = v.slice(v.lastIndexOf(":") + 1);
        // Component names ("TableRow", "ApiKeyName") and source file names describe the markup, not a key.
        if (/^[\w:.\-]{6,}$/.test(v) && !/^\d+$/.test(v) && !/^[A-Z][A-Za-z]+$/.test(v) && !/\.(t|j)sx?$/.test(v)) return v;
      }
      return "";
    };
    const by = want.siteKeyId ? "siteKeyId" : want.display ? "display" : want.rowText ? "rowText" : null;
    if (!by) return { clicked: false, reason: "no row identity" };
    const matches = rows.filter((r) => (by === "siteKeyId" ? idOf(r) === want.siteKeyId
      : by === "display" ? r.display === want.display : squash(r.text).includes(squash(want.rowText))));
    if (matches.length !== 1) return { clicked: false, reason: `${matches.length} rows match` };
    const row = matches[0];
    // A "row" that holds or sits inside another row is not one key's row (an over-wide climb).
    if (rows.some((r) => r !== row && (r.el.contains(row.el) || row.el.contains(r.el)))) return { clicked: false, reason: "that row overlaps another row" };
    // Every other identity the ledger knows must agree BEFORE anything is clicked (Cohere: a shared component
    // attribute once pinned the only row left, which was another key's).
    if (want.expectDisplay && row.display !== want.expectDisplay) return { clicked: false, reason: "the matched row shows a different masked key" };
    if (want.expectRowText && !squash(row.text).includes(squash(want.expectRowText))) return { clicked: false, reason: "the matched row doesn't show our row text" };
    if (by === "siteKeyId" && rows.filter((r) => r.ids.some((x) => x.endsWith("=" + want.siteKeyId))).length !== 1) return { clicked: false, reason: "the site key ID isn't unique to one row" };
    // The key's name on the site: if another row shows it and ours doesn't, we're on the wrong row.
    const leafName = (el) => {
      for (const n of el.querySelectorAll("*")) {
        if (n.children.length || n.closest("button, [role=button], a")) continue;
        const t = (n.textContent || "").replace(/\s+/g, " ").trim();
        if (t.length >= 2 && t.length <= 80 && !masks(t).length && !(t.match(KEY_RE) || []).length && /[A-Za-z]/.test(t)) return t;
      }
      return null;
    };
    const has = (hay, needle) => { // whole-token, case-sensitive
      if (!needle) return false;
      const i = String(hay || "").indexOf(needle);
      if (i < 0) return false;
      const b = hay[i - 1] || " ", a = hay[i + needle.length] || " ";
      return !/[A-Za-z0-9_\-]/.test(b) && !/[A-Za-z0-9_\-]/.test(a) ? true : has(hay.slice(i + 1), needle);
    };
    if (want.name && !has(row.el.innerText || row.text, want.name) && rows.some((r) => r !== row && has(r.el.innerText || r.text, want.name))) {
      return { clicked: false, reason: "another row shows our key's name" };
    }
    const norm = (x) => (x || "").replace(/\s+/g, " ").trim().toLowerCase();
    const alts = (Array.isArray(want.text) ? want.text : [want.text]).map(norm).filter(Boolean);
    const label = (b) => norm(b.innerText || b.getAttribute("aria-label") || b.title);
    const fits = (b) => alts.includes(label(b)) || alts.some((a) => label(b).includes(a));
    let btn = null;
    if (want.selector) {
      // An icon-only control (no text, no aria-label): a CSS selector evaluated inside this row only.
      let els;
      try { els = [...row.el.querySelectorAll(want.selector)]; } catch (_) { return { clicked: false, reason: "bad rowButtonSelector" }; }
      if (els.length !== 1) return { clicked: false, reason: `${els.length} elements match rowButtonSelector in that row` };
      if (alts.length && !fits(els[0])) return { clicked: false, reason: "rowButtonSelector element doesn't carry the rowButton label" };
      btn = els[0];
    } else {
      if (!alts.length) return { clicked: false, reason: "no rowButton label" };
      const btns = [...row.el.querySelectorAll("button, a, [role=button]")];
      let tier = btns.filter((b) => alts.includes(label(b)));
      if (!tier.length) tier = btns.filter((b) => alts.some((a) => label(b).includes(a)));
      tier = tier.filter((b) => !tier.some((o) => o !== b && o.contains(b)));
      if (tier.length > 1) return { clicked: false, reason: `${tier.length} matching buttons in that row` };
      btn = tier[0] || null;
    }
    if (!btn) return { clicked: false, reason: "no matching button in that row" };
    // Context for revokeStep: our row, its name and display, every other row's name/display, the dialogs and
    // menus already open (so the confirmation this click opens is told apart from anything stale).
    const DSEL = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-popconfirm, .ant-popover, .ant-modal-confirm, [role=menu], [role=listbox]';
    window.__ksRevoke = {
      row: row.el, trigger: btn, display: row.display, name: want.name || leafName(row.el), rowName: leafName(row.el),
      others: rows.filter((r) => r !== row).map((r) => ({ display: r.display, name: leafName(r.el) })),
      pre: [...document.querySelectorAll(DSEL)],
    };
    if (want.autoConfirm != null) window.__ksAutoConfirm = want.autoConfirm;
    const seen = (window.__ksDialogs || []).length;
    // A row menu trigger (Radix/Headless UI) opens on pointerdown and ignores a bare click(): same
    // pointer sequence as doStep, then click() only if the menu stayed shut. (Self-contained: runs injected.)
    const trig = btn.closest('[aria-haspopup], [role="combobox"]') || (btn.matches("[aria-expanded]") ? btn : null);
    if (trig && trig.getAttribute("aria-expanded") !== "true") {
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1 };
      const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      trig.dispatchEvent(new P("pointerdown", { ...o, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      trig.dispatchEvent(new MouseEvent("mousedown", o));
      trig.dispatchEvent(new P("pointerup", { ...o, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      trig.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 }));
      if (trig.getAttribute("aria-expanded") !== "true") btn.click();
    } else {
      btn.click();
    }
    window.__ksAutoConfirm = null;
    return { clicked: true, by, display: row.display, rowText: by === "rowText" ? want.rowText : null,
      hooked: !!window.__ksDialogs, dialogs: (window.__ksDialogs || []).slice(seen) };
  }
  return rows.map(({ el, ...r }) => r);
}

// The steps of a revoke after the row button, kept to what that button opened (listKeyRows click left the context
// in window.__ksRevoke). a = { kind: "menu" | "confirm", text, name?, typeValue?, autoConfirm? }.
//  - menu: the menu item must be inside the menu the row button controls (aria-controls), else inside a menu or
//    popover that opened after the click, else inside our row; exactly one best match.
//  - confirm: exactly one dialog that opened after the row click (else our row itself, for inline confirms). If the
//    dialog shows a key name or a (masked) key, it must be ours, and it must not show another row's name or display;
//    otherwise refuse. a.typeValue is typed into the dialog's one text field (revoke.confirmType). The confirm
//    button is looked for inside that dialog only, never on the page behind it (Sentry: "Revoke" on the page).
// Returns {ok} | {ok: false, why, refuse?}: refuse = never retry, nothing was clicked.
function revokeStep(a) {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (x) => (x || "").replace(/\s+/g, " ").trim().toLowerCase();
  const MASK_RE = /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const masks = (x) => (String(x || "").match(MASK_RE) || []).map((m) => m.replace(/\s*(?:key\s+)?ending\s+in\s*/i, ""));
  const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
  const ctx = window.__ksRevoke;
  if (!ctx || !ctx.pre) return { ok: false, refuse: true, why: "no row was clicked first" };
  const alts = (Array.isArray(a.text) ? a.text : [a.text]).map(norm).filter(Boolean);
  if (!alts.length) return { ok: false, refuse: true, why: "no label" };
  const label = (b) => norm(b.innerText || b.value || b.getAttribute("aria-label") || b.title);
  const best = (cands) => {
    let t = cands.filter((b) => alts.includes(label(b)));
    if (!t.length) t = cands.filter((b) => alts.some((x) => label(b).includes(x)));
    return t.filter((b) => !t.some((o) => o !== b && o.contains(b)));
  };
  const BOX = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-popconfirm, .ant-popover, .ant-modal-confirm';
  const fresh = (sel) => {
    const open = [...document.querySelectorAll(sel)].filter((d) => visible(d) && !CONSENT_TXT.test(d.innerText || "") && !ctx.pre.includes(d));
    return open.filter((d) => !open.some((o) => o !== d && o.contains(d)));
  };
  const click = (el) => {
    const seen = (window.__ksDialogs || []).length;
    if (a.autoConfirm != null) window.__ksAutoConfirm = a.autoConfirm;
    const item = el.closest('[role="menuitem"], [role="option"], [role="menuitemradio"], [role="menuitemcheckbox"]');
    if (item) {
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1 };
      const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      item.dispatchEvent(new P("pointerdown", { ...o, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      item.dispatchEvent(new MouseEvent("mousedown", o));
      item.dispatchEvent(new P("pointerup", { ...o, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      item.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 }));
      if (item.isConnected && visible(item)) el.click();
    } else el.click();
    window.__ksAutoConfirm = null;
    return { ok: true, dialogs: (window.__ksDialogs || []).slice(seen) };
  };
  const ITEMS = "[role=menuitem], [role=option], [role=menuitemradio], button, a, [role=button], li";
  if (a.kind === "menu") {
    let scopes = [];
    const id = ctx.trigger && ctx.trigger.getAttribute && ctx.trigger.getAttribute("aria-controls");
    if (id) { const m = document.querySelector(`[id="${id.replace(/"/g, "")}"]`); if (m && visible(m)) scopes = [m]; }
    if (!scopes.length) scopes = fresh("[role=menu], [role=listbox], [data-radix-popper-content-wrapper], .ant-dropdown, " + BOX);
    if (!scopes.length && ctx.row.isConnected) scopes = [ctx.row];
    if (scopes.length > 1) return { ok: false, refuse: true, why: `${scopes.length} menus opened` };
    if (!scopes.length) return { ok: false, why: "no menu opened" };
    const t = best([...scopes[0].querySelectorAll(ITEMS)].filter(visible));
    if (t.length > 1) return { ok: false, refuse: true, why: `${t.length} menu items match` };
    if (!t.length) return { ok: false, why: "menu item not found" };
    const r = click(t[0]);
    ctx.pre = ctx.pre.filter((d) => d.isConnected); // the menu closes; whatever opens next is the confirmation
    for (const d of fresh("[role=menu], [role=listbox], [data-radix-popper-content-wrapper], .ant-dropdown")) ctx.pre.push(d);
    return r;
  }
  // confirm
  let boxes = fresh(BOX);
  if (!boxes.length) {
    if (!ctx.row.isConnected) return { ok: false, why: "no confirm dialog" };
    boxes = [ctx.row]; // an inline "Are you sure? Confirm" inside the row
  }
  if (boxes.length > 1) return { ok: false, refuse: true, why: `${boxes.length} dialogs opened` };
  const box = boxes[0];
  if (box !== ctx.row) {
    const text = String(box.innerText || "");
    const has = (hay, needle) => {
      if (!needle) return false;
      for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
        const b = hay[i - 1] || " ", c = hay[i + needle.length] || " ";
        if (!/[A-Za-z0-9_\-]/.test(b) && !/[A-Za-z0-9_\-]/.test(c)) return true;
      }
      return false;
    };
    const ourNames = [a.name, ctx.name, ctx.rowName].filter(Boolean);
    const shownMasks = masks(text);
    const shownKeys = text.match(KEY_RE) || [];
    const tail = (m) => String(m || "").replace(/^.*[•*·●.…]/, "");
    const oursMask = (m) => !!ctx.display && (m === ctx.display || (tail(m).length >= 3 && tail(m) === tail(ctx.display)));
    for (const o of ctx.others || []) {
      const otherName = o.name && !ourNames.some((n) => n === o.name || has(n, o.name)) && has(text, o.name);
      const otherMask = o.display && o.display !== ctx.display && shownMasks.some((m) => m === o.display || (tail(m).length >= 3 && tail(m) === tail(o.display) && !oursMask(m)));
      if (otherName || otherMask) return { ok: false, refuse: true, why: "the confirm dialog names another key" };
    }
    const namesOurs = ourNames.some((n) => has(text, n)) || shownMasks.some(oursMask);
    if ((shownMasks.length || shownKeys.length) && !namesOurs) return { ok: false, refuse: true, why: "the confirm dialog shows a key that isn't ours" };
    // a quoted or emphasised name-like token (keyrack-x-1, prod_key) that isn't ours
    const emph = [...box.querySelectorAll("strong, b, code, em, kbd, q")].map((e) => (e.textContent || "").trim());
    const quoted = [...text.matchAll(/["“'‘]([^"”'’\n]{2,80})["”'’]/g)].map((m) => m[1].trim());
    const nameLike = [...emph, ...quoted].filter((t) => /^[\w.@-]{2,80}$/.test(t) && /[-_\d]/.test(t) && !masks(t).length);
    if (nameLike.length && !namesOurs && !nameLike.some((t) => ourNames.includes(t))) return { ok: false, refuse: true, why: "the confirm dialog names a key that isn't ours" };
  }
  if (a.typeValue != null) {
    const fields = [...box.querySelectorAll("input:not([type]), input[type=text], input[type=search], textarea")].filter((el) => visible(el) && !el.disabled);
    if (fields.length !== 1) return { ok: false, refuse: fields.length > 1, why: `${fields.length} text fields in the confirm dialog` };
    const f = fields[0];
    if (f.value !== String(a.typeValue)) {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), "value").set;
      setter.call(f, String(a.typeValue));
      f.dispatchEvent(new Event("input", { bubbles: true }));
      f.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: false, why: "typed the confirmation; clicking next time" }; // let the page enable its button
    }
  }
  // never the row button again (an inline confirm in the row, or a dialog label equal to the row button's)
  const t = best([...box.querySelectorAll("button, [role=button], input[type=submit], a")].filter((b) => visible(b) && b !== ctx.trigger && !b.contains(ctx.trigger)));
  if (t.length > 1) return { ok: false, refuse: true, why: `${t.length} confirm buttons match` };
  if (!t.length) return { ok: false, why: "confirm button not found in the dialog" };
  if (t[0].disabled || t[0].hasAttribute("disabled") || t[0].getAttribute("aria-disabled") === "true") return { ok: false, why: "confirm button disabled" };
  return click(t[0]);
}

// How many dialogs/confirm popovers are open and visible (modal, alertdialog, Ant Design popconfirm).
// Revoke uses it to notice a confirmation that the recipe doesn't know how to answer.
function openDialogs() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const sel = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-popconfirm, .ant-modal-confirm';
  const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
  return [...document.querySelectorAll(sel)].filter((el) => visible(el) && !CONSENT_TXT.test(el.innerText || "")).length;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { KEY_SOURCE, keyRegExp, validateKey, clickUntil, looksLikeLogin, pageFingerprint, hasSelector, reauthHit,
    doStep, readKey, markPreMint, revealKey, describePage, listKeyRows, revokeStep, openDialogs };
}
