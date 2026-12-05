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
function looksLikeLogin() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return true;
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
    const REJECT = /^(reject all( cookies)?|reject( cookies)?|decline( all)?( cookies)?|deny( all)?|refuse all|(use )?(only|strictly)? ?necessary( cookies)?( only)?|only (essential|necessary)( cookies)?|essential (cookies )?only|necessary only)$/i;
    const btn = known && visible(known) ? known : [...document.querySelectorAll("button, a, [role=button]")].filter(visible).find((b) => REJECT.test(norm(b.innerText || b.value || "")) && consentBox(b));
    if (btn) { btn.click(); window.__ksConsentDone = true; }
  })();

  // Labels: one string, a list of alternatives, and/or an anchored case-insensitive regex.
  const alts = (Array.isArray(step.text) ? step.text : step.text ? [step.text] : []).map(norm).filter(Boolean);
  let re = null;
  try { re = step.textRe ? new RegExp(`^(?:${step.textRe})$`, "i") : null; } catch (_) { return { ok: false, why: "bad textRe" }; }
  const labelled = alts.length > 0 || !!re;
  const rank = (el) => { const t = textOf(el); return alts.includes(t) ? 3 : re && re.test(t) ? 2 : alts.some((a) => t.includes(a)) ? 1 : 0; };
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
    try { el = step.selector ? document.querySelector(step.selector) : null; } catch (_) {}
    if (el && step.action === "click" && labelled && !rank(el)) el = null;
  }
  if (!el && step.action === "click" && labelled) {
    const all = [...document.querySelectorAll("button, a, [role=button], [role=menuitem], [role=tab], [role=option], input[type=submit], label")].filter(visible);
    // If a dialog is open, its buttons win (e.g. "Generate Key" on the page vs in the modal).
    const inDialog = all.filter((c) => { const d = c.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]'); return d && !isConsent(d); });
    for (const cands of [inDialog, all]) {
      for (const r of [3, 2, 1]) {
        const tier = cands.filter((c) => rank(c) === r);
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
function readKey(step) {
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  if (step.from === "response" && typeof window.__ksNetTake === "function") {
    const k = window.__ksNetTake(step.nonce);
    if (k) return k;
  }
  const base = new Set(window.__ksBaseline || []);
  const pick = (list) => {
    list = list.filter((k) => !base.has(k)); // only keys that appeared after our clicks
    if (step.prefix) {
      const p = list.filter((k) => k.startsWith(step.prefix)).sort((a, b) => b.length - a.length)[0];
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
  const clip = pick((window.__keyrackClip || []).flatMap((t) => t.match(KEY_RE) || []));
  if (clip) return clip;
  const all = [];
  document.querySelectorAll("input, textarea").forEach((el) => all.push(...(String(el.value || "").match(KEY_RE) || [])));
  document.querySelectorAll("code, pre, kbd, span, td, p").forEach((el) => {
    if (el.children.length <= 2) all.push(...(el.textContent.match(KEY_RE) || []));
  });
  return pick(all);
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
    const cands = [...document.body.querySelectorAll("tbody > tr, [role=row]")].filter((el) =>
      visible(el) && !el.querySelector("th, [role=columnheader]") && (el.innerText || "").trim());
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
    const NOISE = /^(?:data-(?:state|color|variant|size|theme|side|align|orientation|disabled|selected|checked|highlighted|active|open|statsig[\w-]*|testid|tracking[\w-]*|analytics[\w-]*|radix[\w-]*|slot|index|[\w-]*tooltip[\w-]*)|aria-[\w-]+|class|style|role|type|tabindex)=/i;
    const idOf = (r) => {
      for (const i of r.ids) {
        if (i.includes("[KEY-LIKE") || NOISE.test(i)) continue;
        let v = i.includes("=") ? i.split("=").slice(1).join("=") : i;
        if (i.startsWith("reactKey=") && v.includes(":")) v = v.slice(v.lastIndexOf(":") + 1);
        if (/^[\w:.\-]{6,}$/.test(v) && !/^\d+$/.test(v)) return v;
      }
      return "";
    };
    const by = want.siteKeyId ? "siteKeyId" : want.display ? "display" : want.rowText ? "rowText" : null;
    if (!by) return { clicked: false, reason: "no row identity" };
    const matches = rows.filter((r) => (by === "siteKeyId" ? idOf(r) === want.siteKeyId
      : by === "display" ? r.display === want.display : squash(r.text).includes(squash(want.rowText))));
    if (matches.length !== 1) return { clicked: false, reason: `${matches.length} rows match` };
    const norm = (x) => (x || "").replace(/\s+/g, " ").trim().toLowerCase();
    const alts = (Array.isArray(want.text) ? want.text : [want.text]).map(norm).filter(Boolean);
    const label = (b) => norm(b.innerText || b.getAttribute("aria-label") || b.title);
    const fits = (b) => alts.includes(label(b)) || alts.some((a) => label(b).includes(a));
    let btn = null;
    if (want.selector) {
      // An icon-only control (no text, no aria-label): a CSS selector evaluated inside this row only.
      let els;
      try { els = [...matches[0].el.querySelectorAll(want.selector)]; } catch (_) { return { clicked: false, reason: "bad rowButtonSelector" }; }
      if (els.length !== 1) return { clicked: false, reason: `${els.length} elements match rowButtonSelector in that row` };
      if (alts.length && !fits(els[0])) return { clicked: false, reason: "rowButtonSelector element doesn't carry the rowButton label" };
      btn = els[0];
    } else {
      if (!alts.length) return { clicked: false, reason: "no rowButton label" };
      const btns = [...matches[0].el.querySelectorAll("button, a, [role=button]")];
      btn = btns.find((b) => alts.includes(label(b))) || btns.find((b) => alts.some((a) => label(b).includes(a)));
    }
    if (!btn) return { clicked: false, reason: "no matching button in that row" };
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
    return { clicked: true, by, display: matches[0].display, rowText: by === "rowText" ? want.rowText : null,
      hooked: !!window.__ksDialogs, dialogs: (window.__ksDialogs || []).slice(seen) };
  }
  return rows.map(({ el, ...r }) => r);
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
    doStep, readKey, describePage, listKeyRows, openDialogs };
}
