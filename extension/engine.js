// Keystand recipe engine: the functions that run inside the page, plus small pure helpers.
// Loaded by background.js with importScripts and by the Node tests with require.
//
// In-page functions (looksLikeLogin, doStep, readKey, describePage, listKeyRows, openDialogs,
// pageFingerprint, hasSelector, reauthHit) are serialised into the page with chrome.scripting.executeScript, so each
// must be self-contained: no references to anything outside its own body.
//
// Key pattern (same everywhere: recorder.js, scrub.js, src/core/scrub.ts): 24+ key characters with
// at least one letter and one digit. A "." may sit inside a key when 8+ key characters follow it,
// so z.ai's {32hex}.{secret} reads whole, while "...", sentence dots and "example.com" don't join.

const KEY_SOURCE =
  "(?=[A-Za-z0-9_\\-.]*\\d)(?=[A-Za-z0-9_\\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\\-]|\\.(?=[A-Za-z0-9_\\-]{8})){23,}";
const keyRegExp = (flags = "g") => new RegExp(KEY_SOURCE, flags);
// Key-like strings never reach the agent: refusal diagnostics and error text use the same mask as `look`
// (describePage). A page can carry secrets in surprising places (a project switcher button, a confirm dialog
// listing the row), and the refusal's "what I saw" is exactly where they would leak into the CLI.
const maskKeys = (s) =>
  String(s || "").replace(
    new RegExp(`(?:dp\\.(?:pt|st)\\.|snx_proj_)[A-Za-z0-9_.\\-]{22,}[A-Za-z0-9_\\-]|${KEY_SOURCE}`, "g"),
    (k) => `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`,
  );

// Does a pasted string look like this site's key? {ok} or {ok: false, why} (why never echoes the value).
// shortOk: the caller checked (KRI.shortKeyFits) that a strict site key regex vouches for this shorter-than-generic key.
function validateKey(key, prefix, shortOk) {
  const k = typeof key === "string" ? key.trim() : "";
  if (!k) return { ok: false, why: "empty" };
  if (k.length > 1024 || /\s/.test(k)) return { ok: false, why: "not a single key (spaces or too long)" };
  if (prefix && !k.startsWith(prefix)) return { ok: false, why: `should start with ${prefix}` };
  if (!new RegExp(`^(?:${KEY_SOURCE})$`).test(k) && shortOk !== true) {
    return { ok: false, why: "doesn't look like an API key" };
  }
  return { ok: true, key: k };
}

// Click, then wait for `present()`; re-click with backoff if it doesn't show up.
// A mints step is re-clicked only if *nothing* changed (fingerprint equal, no request started):
// minting twice is the worst failure, so any sign of life means stop and let a human finish.
async function clickUntil(
  { click, present, fingerprint, sleep, mints = false, tries = 4, waitMs = 1500, backoff = [500, 1000, 2000] },
) {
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
// It takes a login URL or a real sign-in form, never page text alone. A password field alone is not enough (a
// settings page with a "change password" form, e.g. Neon): a login-like URL, or a password field with a sign-in submit
// button, no change-password fields and no app navigation. Without a password field: "Continue with Google"-style
// buttons (or bare "Google"/"GitHub" ones next to an email field) under a sign-in heading or button. A visible
// "Sign out" control or app navigation means a signed-in app page (Fireworks, Voyage: a "GitHub" link plus docs text
// like "firectl signin" once made their keys pages look like login walls), unless the URL is a login URL.
function looksLikeLogin() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const label = (b) => norm(b.innerText || b.value || b.getAttribute("aria-label") || b.title);
  const url = String(location.href).toLowerCase();
  const loginUrl =
    /\/(log-?in|sign-?in|signin|auth|sso|session|oauth2?|authorize|realms)(?=[\/?#.]|$)|accounts\.google\.com/.test(
      url,
    );
  const ctrls = [...document.querySelectorAll("button, a, [role=button], [role=menuitem], input[type=submit]")].filter(
    visible,
  );
  const signedIn = ctrls.some((b) => /^(sign ?out|log ?out|logout|signout)\b/i.test(label(b)));
  const navLinks =
    [...document.querySelectorAll("nav a, [role=navigation] a, aside a, nav button, aside button")].filter(visible)
      .length;
  const appPage = !loginUrl && (signedIn || navLinks >= 4);
  // A page whose path IS a sign-in path (/signin, /sign-in, /login, /log-in, /auth; after a locale or an auth/account
  // folder at most; any query: Weaviate's /signin?next=...) is a login page even when its form isn't in the page's own
  // DOM (drawn in a same-origin frame, or not drawn yet), unless it shows a signed-in app (Sign out, app navigation).
  let loginPath = false;
  try {
    loginPath =
      /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?(?:\/(?:auth|account|accounts|u|users?|identity|id))?\/(?:log-?in|sign-?in|auth)\/?$/i
        .test(new URL(String(location.href)).pathname);
  } catch (_) { /* no URL */ }
  if (loginPath && !signedIn && navLinks < 4) return true;
  // A sign-in dialog over an app page (Jina: "Log in" opens a modal with "Continue with Google" and an email field).
  // An open, visible, non-cookie dialog that asks to sign in (its heading, label, a short line of its own text, a
  // sign-in button, or a provider button that itself says "Log in with ...") and offers a provider button, or an email
  // field with its own Continue / Sign in button. An "add integration" dialog with a "Connect GitHub" button doesn't ask
  // to sign in, so it isn't one. Since 2026-12-08 the dialog may also be a plain fixed overlay with no role at all, or
  // sit in an open shadow root; the provider control may be a div or span with a click handler; icon-font glyph names
  // inside a control ("login", "arrow_forward") are not part of its label.
  const SSO_D =
    /^((continue|sign ?in|log ?in|login|sign ?up) (with|using|via)|use) (google|github|gitlab|email|sso|microsoft|apple|azure|passkey)( account)?$/i;
  const ASK_D =
    /^(log ?in|sign ?in|login|sign ?up|create (an|your) account|welcome( back)?)\b|\b(log ?in|sign ?in|sign ?up) to\b/i;
  const NEXT_D =
    /^(continue|next|sign ?in|log ?in|login|continue with email|sign ?in with email|log ?in with email|send (code|link|magic link))$/i;
  const ICON =
    '[aria-hidden="true"], svg, .material-icons, .material-icons-outlined, .material-icons-round, .material-symbols-outlined, .material-symbols-rounded, .q-icon, i[class*=icon], i[class*="fa-"]';
  const plain = (el) => { // the control's own words, icon-font glyph names left out
    let icon = null;
    try {
      icon = el.querySelector(ICON);
    } catch (_) { /* old engine */ }
    if (!icon) return el.innerText;
    const parts = [];
    const walk = (n) => {
      for (const c of n.childNodes || []) {
        if (c.nodeType === 3) parts.push(c.textContent);
        // a display:contents wrapper has no box of its own but its words are shown (Supermemory: Continue with Google)
        else if (
          c.nodeType === 1 && !c.matches(ICON) &&
          (visible(c) || (typeof getComputedStyle === "function" && getComputedStyle(c).display === "contents"))
        ) walk(c);
      }
    };
    walk(el);
    return parts.join(" ");
  };
  const name = (b) => norm(b.getAttribute("aria-label") || plain(b) || b.value || b.title);
  // the light DOM and every open shadow root under it
  const deep = (sel, root) => {
    const out = [];
    const visit = (r, depth) => {
      try {
        out.push(...r.querySelectorAll(sel));
      } catch (_) {
        return;
      }
      if (depth > 6) return;
      for (const x of r.querySelectorAll("*")) if (x.shadowRoot) visit(x.shadowRoot, depth + 1);
    };
    visit(root || document, 0);
    return out;
  };
  const up = (el) => el.parentElement || (el.getRootNode && el.getRootNode() !== el && el.getRootNode().host) || null;
  const CTL_D = "button, a, [role=button], [role=link], input[type=submit], [onclick], [tabindex]:not([tabindex^='-'])";
  const DIALOG_SEL = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const cs = (el) => {
    try {
      return typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
    } catch (_) {
      return null;
    }
  };
  // the controls under root: real ones, and a div / span / li a script made clickable (where a pointer cursor starts)
  // whose short text names a provider or Continue (Vue/React click handlers leave no attribute behind)
  const ctls = (root) => {
    const real = deep(CTL_D, root);
    const soft = deep("div, span, li", root).filter((el) => {
      if (real.includes(el) || String(el.textContent || "").length > 80) return false;
      const t = name(el);
      if (!SSO_D.test(t) && !NEXT_D.test(t)) return false;
      const a = cs(el), p = el.parentElement ? cs(el.parentElement) : null;
      return !!a && a.cursor === "pointer" && !(p && p.cursor === "pointer") && !el.querySelector(CTL_D);
    });
    return [...real, ...soft];
  };
  // A plain overlay: the nearest position:fixed ancestor of a provider or Continue control, at least 200 x 120 and not
  // a page bar (header, nav, footer).
  const overlayOf = (el) => {
    for (let n = up(el), i = 0; n && n !== document.body && n !== document.documentElement && i < 25; n = up(n), i++) {
      const st = cs(n);
      if (!st || st.position !== "fixed") continue;
      if (n.closest && n.closest("header, nav, footer, [role=banner], [role=navigation], [role=contentinfo]")) {
        return null;
      }
      let r = null;
      try {
        r = n.getBoundingClientRect();
      } catch (_) {
        return null;
      }
      return r && r.width >= 200 && r.height >= 120 ? n : null;
    }
    return null;
  };
  const boxes = new Set(deep(DIALOG_SEL));
  // (a signed-in page's own overlays, with a visible Sign out, are never taken for one)
  for (const b of signedIn ? [] : ctls()) {
    if (!visible(b) || !(SSO_D.test(name(b)) || NEXT_D.test(name(b)))) continue;
    if (b.closest && b.closest(DIALOG_SEL)) continue;
    const o = overlayOf(b);
    if (o) boxes.add(o);
  }
  for (const d of boxes) {
    if (!visible(d) || /cookie|consent|tracking technologies/i.test(String(d.innerText || "").slice(0, 3000))) continue;
    const dc = ctls(d).filter(visible);
    const heads = deep("h1, h2, h3, h4, [role=heading], legend", d).filter(visible).map((h) => norm(h.innerText));
    const lines = deep("p, div, span, label", d).filter((x) => visible(x) && !(x.children || []).length)
      .map((x) => norm(x.innerText)).filter((t) => t && t.length <= 80);
    const asks = heads.some((t) => ASK_D.test(t)) || lines.some((t) => ASK_D.test(t)) ||
      ASK_D.test(norm(d.getAttribute("aria-label") || "")) ||
      dc.some((b) =>
        /^(sign ?in|log ?in|login|sign ?up)$/i.test(name(b)) ||
        /^(sign ?in|log ?in|login|sign ?up) (with|using|via) /i.test(name(b))
      );
    if (
      !asks ||
      deep('input[type="password"]', d).filter(visible).some((el) =>
        /new-password|\bnew\b|old|confirm|change/i.test([el.name, el.id, el.getAttribute("autocomplete")].join(" "))
      )
    ) continue;
    const em = deep(
      "input[type=email], input[autocomplete~=email], input[autocomplete~=username], input[name=email]",
      d,
    ).filter(visible);
    if (dc.some((b) => SSO_D.test(name(b))) || (em.length === 1 && dc.some((b) => NEXT_D.test(name(b))))) return true;
  }
  // A sign-in screen drawn in the page itself at an app URL (Groq's /keys when signed out, 2026-12-15: "Continue with
  // Google / GitHub / SSO / email" and a "Log In" link, no dialog, no password field, the app's nav links still shown):
  // two or more different provider buttons outside any dialog, nothing signed in, and a Log in / Sign in control or a
  // heading that asks to. One "Connect GitHub" button on a settings page is none of this.
  if (!signedIn) {
    const own = ctls().filter((b) => visible(b) && !(b.closest && b.closest(DIALOG_SEL)));
    const sso = new Set(own.map(name).filter((t) => SSO_D.test(t)).map((t) => t.toLowerCase()));
    const heads = deep("h1, h2, h3, [role=heading]").filter(visible).map((h) => norm(h.innerText));
    const asks = own.some((b) => /^(sign ?in|log ?in|login)$/i.test(name(b))) || heads.some((t) => ASK_D.test(t));
    if (sso.size >= 2 && asks) return true;
  }
  const pw = [...document.querySelectorAll('input[type="password"]')].filter(visible);
  if (pw.length) {
    if (loginUrl) return true;
    if (appPage) return false;
    // A sign-up form (console.deepgram.com with no account yet): "Create account" beside provider buttons or a "Log in"
    // link. Its new-password field would read as a change-password form below.
    const scopeEl = pw[0].closest("form") || document.body;
    const creates = [...scopeEl.querySelectorAll("button, input[type=submit], [role=button]")].filter(visible)
      .some((b) => /^(create( an| my| your)?( free)? account|sign ?up|register)\b/i.test(label(b)));
    const elsewhere =
      /^(((continue|sign ?in|log ?in|sign ?up) with )?(google|github|gitlab|microsoft)|log ?in|sign ?in|login)$/i;
    if (creates && !signedIn && ctrls.some((b) => elsewhere.test(label(b)))) return true;
    const attrs = (el) =>
      [el.name, el.id, el.getAttribute("autocomplete"), el.placeholder, el.getAttribute("aria-label")].join(" ")
        .toLowerCase();
    const changeForm = pw.length > 1 ||
      pw.some((el) => /new-password|\bnew\b|old|confirm|repeat|change|update/.test(attrs(el)));
    const scope = pw[0].closest("form") || document.body;
    const submit = /^(sign ?in|log ?in|login|continue|next|submit)\b/i;
    const signIn = [...scope.querySelectorAll("button, input[type=submit], [role=button]")].filter(visible)
      .some((b) => submit.test(label(b)));
    return signIn && !changeForm;
  }
  if (appPage) return false;
  const sso =
    /^(continue|sign in|log in|login|sign up) with (google|github|gitlab|email|sso|microsoft|apple|azure|passkey)$/i;
  const bare = /^(google|github|gitlab|microsoft)$/i;
  const prompt = /^(log ?in|sign ?in|login|sign ?up|create an account|welcome back)\b|\b(log ?in|sign ?in) to\b/i;
  const headings = [...document.querySelectorAll("h1, h2, h3, [role=heading], legend")].filter(visible).map((h) =>
    norm(h.innerText)
  );
  const signInPrompt = headings.some((t) => prompt.test(t)) ||
    ctrls.some((b) => /^(sign ?in|log ?in|login|sign ?up)$/i.test(label(b)));
  const email = [
    ...document.querySelectorAll(
      "input[type=email], input[autocomplete~=email], input[autocomplete~=username], input[name=email], input[name=identifier], input[name=username]",
    ),
  ].filter(visible);
  if (ctrls.some((b) => sso.test(label(b)))) return signInPrompt || email.length > 0;
  if (ctrls.some((b) => bare.test(label(b)))) return signInPrompt && email.length > 0;
  if (loginUrl && email.length > 0 && signInPrompt) return true;
  // An email-first sign-in inside a single-page app (NVIDIA, 2026-12-07): no login URL and no password field yet, just
  // one email field with its own Continue / Next button, and no app navigation (appPage returned above). A newsletter
  // box ("Subscribe") or a search field is not one.
  if (email.length === 1 && !email[0].closest("footer, [role=contentinfo], [role=search], nav, [role=navigation]")) {
    const NEXT = /^(continue|next|sign ?in|log ?in|login|continue with email|sign ?in with email|log ?in with email)$/i;
    let scope = email[0].closest("form");
    for (let n = email[0].parentElement, i = 0; !scope && n && i < 5; n = n.parentElement, i++) {
      if ([...n.querySelectorAll("button, input[type=submit], [role=button]")].some(visible)) scope = n;
    }
    if (
      scope &&
      [...scope.querySelectorAll("button, input[type=submit], [role=button]")].filter(visible).some((b) =>
        NEXT.test(label(b))
      )
    ) return true;
  }
  return false;
}

// Until the page stops adding elements (no element added for `quiet` ms) and is at least `minAge` ms old, at most
// `max` ms; resolves with the ms waited. A single-page app often draws its bars after the main content (a toolbar that waits for the user/auth
// fetch: Jina's /api-dashboard, 2026-12-08), so a snapshot taken at the first refs missed them. Reads nothing.
function domSettled(o) {
  const quiet = (o && o.quiet) || 400, max = (o && o.max) || 1500, minAge = (o && o.minAge) || 0;
  // a page loaded moments ago may still be fetching what its bars show: not before it is minAge ms old (or max)
  const age = () => {
    try {
      return performance.now();
    } catch (_) {
      return Infinity;
    }
  };
  return new Promise((resolve) => {
    const t0 = Date.now();
    let last = t0, mo = null;
    try {
      mo = new MutationObserver((recs) => {
        for (const r of recs) {
          for (const n of r.addedNodes || []) {
            if (n.nodeType === 1) {
              last = Date.now();
              return;
            }
          }
        }
      });
      mo.observe(document.documentElement || document, { childList: true, subtree: true });
    } catch (_) {
      resolve(0);
      return;
    }
    const tick = () => {
      const now = Date.now();
      if ((now - last >= quiet && age() >= minAge) || now - t0 >= max) {
        mo.disconnect();
        resolve(now - t0);
      } else setTimeout(tick, 100);
    };
    setTimeout(tick, 100);
  });
}

// A cheap picture of the page, to tell "the click did nothing" from "something happened".
function pageFingerprint() {
  const dialogs =
    document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]').length;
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
  try {
    return [...document.querySelectorAll(sel)].some(visible);
  } catch (_) {
    return false;
  }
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
  const KEY_RE =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  // Visible = has a box AND isn't skipped content: a control inside a closed <details> (content-visibility: hidden)
  // still reports an offsetWidth, so offsetWidth alone took such a hidden copy of the label over the real menu item
  // further down the page (click lab fuzz seeds 1376589562, 956886973, 956934487). checkVisibility() is false
  // there; it doesn't exist in very old Chromium or the unit tests' minidom, so it's only consulted when present.
  // The same goes for a control
  // in a zero-size wrapper that clips its overflow (width:0;height:0;overflow:hidden): the control keeps its own box,
  // but nothing of it is shown.
  // (A position:fixed element escapes its ancestors' clipping, so the walk stops there. Cached per call: one
  // getComputedStyle per ancestor however many controls share it.)
  const clipCache = new Map();
  const clipsToNothing = (p) => {
    if (clipCache.has(p)) return clipCache.get(p);
    const cs = getComputedStyle(p);
    let v = cs.position === "fixed" ? "stop" : "no";
    if (!(cs.overflowX === "visible" && cs.overflowY === "visible")) {
      const r = p.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) v = "yes";
    }
    clipCache.set(p, v);
    return v;
  };
  const clipped = (el) => {
    if (typeof getComputedStyle !== "function") return false;
    try {
      if (getComputedStyle(el).position === "fixed") return false;
      for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
        const v = clipsToNothing(p);
        if (v === "yes") return true;
        if (v === "stop") return false;
      }
    } catch (_) {}
    return false;
  };
  const visible = (el) =>
    !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) &&
    (typeof el.checkVisibility !== "function" || el.checkVisibility()) && !clipped(el);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const textOf = (el) => norm(el.innerText || el.value || el.getAttribute("aria-label") || el.title);
  // Shadow-aware selector: the light DOM's matches, then the matches inside every open shadow root (in one list,
  // so the label ranking below sees them all at once). Clerk-style components (verification modals, OTP inputs)
  // and web-component buttons mount in shadow DOM, where plain document.querySelectorAll finds nothing. (It used to
  // look in shadow roots only when the light DOM had no match at all: any other button on the page hid a labelled
  // button in a shadow root; click lab 2026-12-07.) Light-DOM matches come first, so a selector step that matched in
  // the light DOM before still takes the same element.
  // Same-origin frames too (an auth form in an iframe the snapshot shows with refs), after the page's own matches;
  // a frame of another origin has no readable document and is never entered.
  const deepQuery = (sel) => {
    const out = [];
    try {
      out.push(...document.querySelectorAll(sel));
    } catch (_) {
      return [];
    }
    const frames = [];
    const walk = (r) => {
      let all = [];
      try {
        all = r.querySelectorAll("*");
      } catch (_) {
        return;
      }
      for (const el of all) {
        if (el.shadowRoot) {
          try {
            out.push(...el.shadowRoot.querySelectorAll(sel));
          } catch (_) {}
          walk(el.shadowRoot);
        }
        if (el.tagName === "IFRAME" || el.tagName === "FRAME") frames.push(el);
      }
    };
    walk(document);
    for (let i = 0; i < frames.length && i < 20; i++) {
      let d = null;
      try {
        d = frames[i].contentDocument;
      } catch (_) {}
      if (!d || !d.documentElement) continue;
      try {
        out.push(...d.querySelectorAll(sel));
      } catch (_) {
        continue;
      }
      walk(d);
    }
    return out;
  };
  // Remember key-like strings already on the page so readKey can spot the new one.
  window.__ksBaseline = window.__ksBaseline || [];
  deepQuery("input, textarea").forEach((el) =>
    window.__ksBaseline.push(...(String(el.value || "").match(KEY_RE) || []))
  );
  document.querySelectorAll("code, pre, kbd, span, td, p").forEach((el) => {
    if (el.children.length <= 2) window.__ksBaseline.push(...(el.textContent.match(KEY_RE) || []));
  });

  // Cookie/consent banners: always decline (never accept), and never treat them as "the" dialog.
  const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
  const isConsent = (box) => !!box && CONSENT_TXT.test(box.innerText || "") && (box.innerText || "").length < 4000;
  const consentBox = (el) => {
    for (let n = el, i = 0; n && i < 10; n = n.parentElement, i++) {
      if (isConsent(n) && n.querySelectorAll("button, a, [role=button]").length <= 12) return n;
    }
    return null;
  };
  (function rejectCookies() {
    if (window.__ksConsentDone) return;
    const known = document.querySelector(
      "#onetrust-reject-all-handler, #CybotCookiebotDialogBodyButtonDecline, .cky-btn-reject, [data-cookiefirst-action=reject], .fc-cta-do-not-consent, [data-testid=uc-deny-all-button]",
    );
    const REJECT =
      /^(reject all( cookies)?|reject( cookies)?|reject (all )?(non-essential|optional)( cookies)?|decline( all)?( optional| non-essential)?( cookies)?|deny( all)?|refuse( all)?|(use )?(only|strictly)? ?necessary( cookies)?( only)?|only (essential|necessary|required)( cookies)?|(essential|required) (cookies )?only|necessary only|continue without accepting|disagree|i (do not|don't) agree)$/i;
    const btns = [...document.querySelectorAll("button, a, [role=button]")].filter(visible);
    let btn = known && visible(known)
      ? known
      : btns.find((b) => REJECT.test(norm(b.innerText || b.value || "")) && consentBox(b));
    // No decline button: close the banner with its own explicit close control (never "accept").
    if (!btn) {
      btn = btns.find((b) =>
        /^(close|dismiss|×|✕|x)$/i.test(norm(b.getAttribute("aria-label") || b.innerText || "")) && consentBox(b) &&
        !/accept|agree|allow|ok\b|got it/i.test(norm(b.innerText || ""))
      );
    }
    if (btn) {
      btn.click();
      window.__ksConsentDone = true;
    }
  })();

  // Promo / onboarding / "what's new" modals (Pinecone): a modal with an explicit close control, no form fields,
  // and none of this step's target in it. Only ever its close button is clicked; nothing inside it counts as a target.
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const closeOf = (box) =>
    [...box.querySelectorAll("button, [role=button], a")].filter(visible).find((b) =>
      /^(close|dismiss|close (modal|dialog|banner|popup)|×|✕|x|no,? thanks|skip|maybe later|not now)$/i.test(
        norm(b.getAttribute("aria-label") || b.innerText || b.title || ""),
      )
    );
  const PROMO_TXT =
    /\b(new|introducing|announc\w*|what'?s new|welcome|try|upgrade|tour|get started|webinar|launch\w*|discover|feature\w*|offer|free trial|onboarding|survey|feedback|tips?)\b/i;
  const promos = [];
  for (const box of [...document.querySelectorAll(DLG)].filter(visible)) {
    if (isConsent(box) || box.querySelector("input:not([type=hidden]), textarea, select, code, pre")) continue;
    if (!PROMO_TXT.test(box.innerText || "")) continue;
    let mine = false;
    try {
      mine = !!(step.selector && box.querySelector(step.selector));
    } catch (_) {}
    if (!mine && step.action === "click") {
      const want = (Array.isArray(step.text) ? step.text : step.text ? [step.text] : []).map(norm).filter(Boolean);
      mine = [...box.querySelectorAll("button, a, [role=button], [role=menuitem], [role=option]")].some((b) =>
        want.includes(textOf(b))
      );
    }
    const close = !mine && closeOf(box);
    if (close) promos.push([box, close]);
  }
  if (promos.length && !step.dryRun) { for (const [, close] of promos) close.click(); }
  const inPromo = (el) => promos.some(([box]) => box.contains(el));

  // Labels: one string, a list of alternatives, and/or an anchored case-insensitive regex.
  const alts = (Array.isArray(step.text) ? step.text : step.text ? [step.text] : []).map(norm).filter(Boolean);
  let re = null;
  try {
    re = step.textRe ? new RegExp(`^(?:${step.textRe})$`, "i") : null;
  } catch (_) {
    return { ok: false, why: "bad textRe" };
  }
  const labelled = alts.length > 0 || !!re;
  const rank1 = (t) => (alts.includes(t) ? 3 : re && re.test(t) ? 2 : alts.some((a) => t.includes(a)) ? 1 : 0);
  // step.attrs (the drive surface only): also match account pickers by data-identifier / data-email and aria-labels
  // containing the text (Google's account chooser shows the email split across nodes).
  const attrRank = (el) => {
    if (!step.attrs) return 0;
    let best = 0;
    for (const a of ["data-identifier", "data-email", "aria-label"]) {
      const t = norm(el.getAttribute(a));
      if (t) {
        best = Math.max(
          best,
          alts.includes(t) ? 3 : re && re.test(t) ? 2 : alts.some((x) => t.includes(x)) ? 1 : 0,
        );
      }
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
    try {
      const all = step.selector ? deepQuery(step.selector) : [];
      el = all.find((x) => visible(x) && x.options) || all[0] || null; // the first visible one, as Playwright
    } catch (_) {}
    if (!el || !visible(el) || !el.options) return { ok: false, why: el ? "not a visible select" : "not found" };
    const opts = [...el.options].filter((o) => !o.disabled);
    const want = (Array.isArray(step.option) ? step.option : step.option ? [step.option] : []).map(norm).filter(
      Boolean,
    );
    const exact = opts.filter((o) => want.includes(norm(o.text)));
    const part = opts.filter((o) => want.some((w) => norm(o.text).includes(w)));
    const opt = want.length ? choose(exact.length ? exact : part) : choose(opts);
    if (!opt) return { ok: false, why: "option not found" };
    if (step.dryRun) return { ok: true, found: norm(opt.text).slice(0, 40) };
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, opt.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    // selectApplied checks, a moment later, that the page kept it (a React-controlled select can revert).
    window.__ksPendingSelect = { el, value: opt.value, want: [norm(opt.text)] };
    return { ok: true, select: true };
  }
  if (step.selector && step.action === "click" && step.pick != null) {
    // selector + --pick = an explicit positional pick of the selector's Nth visible match. Works for
    // unlabeled icon controls (replicate's row dialog triggers: no aria-label, no text) where the
    // text tiers below would refuse.
    try {
      el = choose(deepQuery(step.selector).filter(visible));
    } catch (_) {}
  } else if (step.action === "click" && step.text && !step.selector) {
    // For dialogs that re-render (Radix/React Aria): if the text is found in multiple places,
    // prefer the one inside a [role=dialog]/[role=alertdialog] that appeared recently (post-mint).
    // This helps with Weaviate-style "Create API Key" dialogs where the dropdown re-renders.
    try {
      // Never a promo modal (only its close control is ever clicked) or a consent banner, and never for a click that
      // must match exactly one element (step.unique: delete/revoke-like drive clicks): those take the ranked path below.
      const dlg = document.querySelector('[role=dialog], [role=alertdialog], dialog[open], [aria-modal="true"]');
      if (
        dlg && visible(dlg) && !step.unique && !isConsent(dlg) &&
        !promos.some(([box]) => box === dlg || box.contains(dlg) || dlg.contains(box))
      ) {
        // the best label match only (exact over contains), as the ranked path: "Generate" never wins over a button
        // labelled exactly as the step says, and a nested match keeps its outermost control
        const cands = [...dlg.querySelectorAll("button, [role=button], [role=option], [role=menuitem]")].filter((b) =>
          visible(b) && rank(b) > 0
        );
        const top = Math.max(0, ...cands.map(rank));
        const tier = cands.filter((b) => rank(b) === top);
        const inDialog = tier.filter((b) => !tier.some((o) => o !== b && o.contains(b)));
        if (inDialog.length) el = choose(inDialog);
      }
    } catch (_) {}
  } else {
    // The Playwright runner's `find`: the first VISIBLE match, an open dialog's first (its roots are the open dialogs,
    // then the page). The first match in the document was taken whatever it was: a create form that keeps a hidden
    // copy of its name field (a closed dialog left mounted, a responsive duplicate, an earlier form still in the DOM)
    // answered "not visible" for 10 s and the run stopped with "Couldn't fill [name=...]" (Supadata's
    // [name="description"] with 3 dialogs open, Axiom's `form input[name='name']` on /settings/api-tokens/new;
    // extension spot check 2026-12-21) where Playwright filled the visible one. A labelled click keeps its rule: the
    // match must carry the label.
    try {
      if (step.selector) {
        const all = deepQuery(step.selector).filter((x) => !inPromo(x));
        const fits = (x) => !(step.action === "click" && labelled && !rank(x));
        const shown = all.filter((x) => fits(x) && visible(x));
        const inDlg = shown.filter((x) => {
          const d = x.closest && x.closest(DLG);
          return d && visible(d) && !isConsent(d);
        });
        el = inDlg[0] || shown[0] || all.find(fits) || null;
      }
    } catch (_) {}
    if (el && step.action === "click" && labelled && !rank(el)) el = null;
  }
  // step.strictSelector (drive `click --selector`): a selector that matches nothing (or nothing with the text) fails;
  // it never falls back to matching the text alone (that clicked an unrelated link, GoDaddy 2026-12-07).
  if (!el && step.strictSelector && step.selector && step.action === "click") {
    return {
      ok: false,
      why: labelled ? "the selector matched nothing with that text" : "the selector matched nothing",
      selectorMiss: true,
    };
  }
  if (!el && step.action === "click" && labelled) {
    const sel =
      "button, a, [role=button], [role=menuitem], [role=tab], [role=option], input[type=submit], label, summary" +
      (step.attrs ? ", [data-identifier], [data-email], [role=link]" : "");
    const all = deepQuery(sel).filter((c) => visible(c) && !inPromo(c));
    // A link that only names the action is not the control (CLAUDE.md): an <a href> that leaves the app (another
    // origin, or a docs/help path) labelled exactly "Create API key" tied with the real button and the first in the
    // page won (a nav link, or one before a portal menu item; click lab 2026-12-07). Real controls are tried first,
    // at every rank; such a link is chosen only when no other control matches the label at all (an SSO link to the
    // provider's sign-in page, a "Go to console" link on a marketing site).
    const DOCS_PATH =
      /^\/(?:[\w-]+\/)?(?:docs?|documentation|guides?|help|support|learn|reference|api-reference|kb|knowledge-?base|faq|tutorials?)(?:[\/.?#]|$)/i;
    const leavesApp = (c) => {
      if (c.tagName !== "A" || c.matches("[role=button], [role=menuitem], [role=tab], [role=option]")) return false;
      const h = (c.getAttribute("href") || "").trim();
      if (!h || h.startsWith("#") || /^javascript:/i.test(h)) return false;
      let u = null, here = null;
      try {
        here = new URL(location.href);
        u = new URL(h, document.baseURI || here);
      } catch (_) {
        return false;
      }
      if (!/^https?:$/.test(u.protocol)) return false;
      return u.origin !== here.origin || DOCS_PATH.test(u.pathname);
    };
    const controls = all.filter((c) => !leavesApp(c)), links = all.filter(leavesApp);
    // If a dialog is open, its buttons win (e.g. "Generate Key" on the page vs in the modal).
    const dialogOnly = (list) =>
      list.filter((c) => {
        const d = c.closest(DLG);
        return d && !isConsent(d);
      });
    for (const cands of [dialogOnly(controls), controls, dialogOnly(links), links]) {
      for (const r of [3, 2, 1]) {
        // nested matches (a span inside a matching button): keep the outermost
        const tier = cands.filter((c) => rank(c) === r);
        // step.unique (drive clicks on delete/revoke-like labels): more than one equally good match is a refusal,
        // never "the first one" (that is how a drive click can hit another key's row).
        const outer = tier.filter((c) => !tier.some((o) => o !== c && o.contains(c))); // a span inside a matching button
        if (outer.length > 1 && step.unique && step.pick == null) {
          return { ok: false, why: `${outer.length} elements match; use rowclick for a row's button`, ambiguous: true };
        }
        if (tier.length) {
          el = choose(tier);
          break;
        }
      }
      if (el) break;
    }
  }
  if (!el || !visible(el)) {
    return {
      ok: false,
      why: el ? "not visible" : "not found",
      consent: !!window.__ksConsentDone,
      seen: deepQuery("button").filter(visible).map((b) => maskKeys(textOf(b))).slice(0, 15),
    };
  }
  if (step.dryRun) return { ok: true, found: maskKeys((el.innerText || el.value || "").trim().slice(0, 40)) }; // canary: locate only
  if (step.action === "click") {
    // SSO popups ("Continue with Google") need the user activation a synthetic click doesn't carry: the
    // site's window.open is popup-blocked and the site says "Google didn't open". Drive clicks can ask for
    // same-tab navigation instead: the OAuth redirect chain works identically in this tab. Restored shortly
    // after, so the page keeps its normal behavior for everything else.
    if (step.sameTab) {
      const orig = window.open;
      window.open = (u) => {
        try {
          if (u) window.location.href = String(u);
        } catch (_) {}
        return null;
      };
      setTimeout(() => {
        try {
          window.open = orig;
        } catch (_) {}
      }, 5000);
    }
    el.scrollIntoView({ block: "center" });
    // Links that open a new tab would leave our work tab behind: open them here instead.
    const link = el.closest("a[target]");
    if (link && link.getAttribute("target") !== "_self") link.removeAttribute("target");
    // Revoke flows: answer a native confirm() OK only if its text contains step.autoConfirm.
    const seen = (window.__ksDialogs || []).length;
    if (step.autoConfirm != null) window.__ksAutoConfirm = step.autoConfirm;
    // What this click visibly opens (menus/popovers/dialogs): diagnostics for a press that opens and
    // instantly closes again (Base UI row menus toggle on click), and the guard for the plain branch below.
    const OPENABLE =
      '[role=menu], [role=listbox], [role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-dropdown, [data-radix-popper-content-wrapper]';
    const openNow = () => [...document.querySelectorAll(OPENABLE)].filter(visible).length;
    const openBefore = openNow();
    // The dialog the create click sits in: readKey/revealKey look there when the dialog shows the new key in place
    // (Firecrawl, Exa: the same dialog node turns into "here is your key", so no NEW dialog ever opens).
    // No dialog role (Firecrawl: a plain position:fixed overlay div): the nearest fixed ancestor below <body>.
    if (step.mints) {
      let box = el.closest('[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]');
      for (let p = el.parentElement; !box && p && p !== document.body; p = p.parentElement) {
        if (
          (() => {
            try {
              return getComputedStyle(p).position === "fixed";
            } catch (_) {
              return false;
            }
          })()
        ) box = p;
      }
      window.__ksMintBox = box || null;
    }
    // Popup triggers (Radix/Headless UI selects and menus) open on pointerdown and ignore a bare click().
    // Their options (role=option/menuitem) select on pointerup, so they get the same pointer sequence.
    const item = el.closest('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]');
    const trigger = item || el.closest('[aria-haspopup], [role="combobox"]') ||
      (el.matches("[aria-expanded]") ? el : null);
    // Real coordinates (the element's centre): Radix Select ignores the first pointerup after it opened unless the
    // pointer moved more than 10px from where the trigger was pressed. With every synthetic event at (0,0) the option's
    // pointerup was swallowed and the select silently kept its old value (Langfuse "No expiration").
    const at = (n) => {
      try {
        const r = n.getBoundingClientRect();
        return { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
      } catch (_) {
        return {};
      }
    };
    if (trigger && (item || trigger.getAttribute("aria-expanded") !== "true")) {
      // Menu items (an already-open row menu): dispatch like revokeStep does — every event at (0,0), no
      // leading pointermove. A pointer that "teleports" to the item's centre is one Radix menus ignore
      // (the item never saw the pointer approach), and the move reads as a drag-away (Fireworks "Delete").
      // Select options keep the real coordinates + pointermove: there the trigger was just pressed and
      // Radix Select needs the pointer to have travelled (Langfuse "No expiration").
      const o = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        button: 0,
        buttons: 1,
        ...(item && item.matches('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]')
          ? {}
          // Menu triggers (Base UI row menus, Anthropic console overflow): the dispatch shape that provably
          // opens them is the arming click's — every event at (0,0), no leading pointermove. A centre-
          // coordinate pointermove before the press reads as a pointer that teleports in, and Base UI
          // treats the press as a drag-away: the menu never opens. (Select/combobox triggers keep the
          // real coordinates: there the pointer travel is required — Langfuse.)
          : !item && trigger.matches("[aria-haspopup], button[aria-controls]")
          ? {}
          : at(trigger)),
      };
      const p = { pointerId: 1, pointerType: "mouse", isPrimary: true };
      if ("clientX" in o) trigger.dispatchEvent(new PointerEvent("pointermove", { ...o, ...p, buttons: 0 }));
      trigger.dispatchEvent(new PointerEvent("pointerdown", { ...o, ...p }));
      trigger.dispatchEvent(new MouseEvent("mousedown", o));
      trigger.dispatchEvent(new PointerEvent("pointerup", { ...o, ...p, buttons: 0 }));
      trigger.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 }));
      // Fall back to click() only if nothing happened (the menu stayed shut / the option is still on screen).
      if (item ? item.isConnected && visible(item) : trigger.getAttribute("aria-expanded") !== "true") el.click();
      if (!item) window.__ksLastTrigger = trigger;
    } else {
      // Plain controls still get the full sequence: a real click is pointerdown → mousedown → pointerup →
      // mouseup → click, and some menus (Fireworks row menus: plain buttons in a portal, no role=menuitem)
      // select on pointerdown and ignore a bare click().
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1, ...at(el) };
      const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const p = { pointerId: 1, pointerType: "mouse", isPrimary: true };
      // A press can itself open the control (Base UI row menus — Anthropic console overflow — open on
      // pointerdown, and their click handler toggles): if the pointer sequence visibly opened a menu,
      // listbox, or dialog, the trailing click() would close it again. The arming click in listKeyRows
      // avoids this via the trigger's aria-expanded; controls without that attribute get the same guard
      // by counting what opened.
      // The pointer arrives first, as a real one does (over/enter, then move): a hover-trigger dropdown (Ant Design's
      // default, Kimi console's row "Actions", 2026-12-08) opens on mouseenter and ignores the press.
      el.dispatchEvent(new P("pointerover", { ...o, ...p, buttons: 0 }));
      el.dispatchEvent(new P("pointerenter", { ...o, ...p, buttons: 0, bubbles: false }));
      el.dispatchEvent(new MouseEvent("mouseover", { ...o, buttons: 0 }));
      el.dispatchEvent(new MouseEvent("mouseenter", { ...o, buttons: 0, bubbles: false }));
      el.dispatchEvent(new P("pointermove", { ...o, ...p, buttons: 0 }));
      el.dispatchEvent(new P("pointerdown", { ...o, ...p }));
      el.dispatchEvent(new MouseEvent("mousedown", o));
      el.dispatchEvent(new P("pointerup", { ...o, ...p, buttons: 0 }));
      el.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 }));
      if (el.isConnected && visible(el) && openNow() <= openBefore) el.click();
    }
    // An option of a custom select (Radix/shadcn: the list is in a portal outside the dialog): remember which trigger
    // must show it, for selectApplied. The trigger is the element that controls the list, else the last one opened.
    let pending = null;
    if (item && item.matches('[role="option"]')) {
      const list = item.closest('[role="listbox"]');
      let trig = null;
      if (list && list.id) {
        trig = [...document.querySelectorAll("[aria-controls], [aria-owns]")].find((t) =>
          t !== list && !list.contains(t) &&
          [t.getAttribute("aria-controls"), t.getAttribute("aria-owns")].join(" ").split(/\s+/).includes(list.id)
        ) || null;
      }
      const last = window.__ksLastTrigger;
      if (
        !trig && last && last.isConnected &&
        last.matches('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="true"], [aria-haspopup="menu"]')
      ) trig = last;
      if (trig) {
        const want = [textOf(item), ...alts].filter(Boolean);
        pending = { trig, want, triggerId: trig.id || null };
      }
    }
    window.__ksPendingSelect = pending;
    if (step.autoConfirm != null) window.__ksAutoConfirm = null;
    // (self-contained mask: module globals don't survive inPage serialization)
    const KM =
      /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
    const mk = (s) => String(s || "").replace(KM, "[KEY]");
    const hitDesc = `${el.tagName.toLowerCase()}${
      el.getAttribute("aria-label")
        ? `[${mk(el.getAttribute("aria-label"))}]`
        : `[${mk((el.innerText || "").trim().slice(0, 30))}]`
    }`;
    return {
      ok: true,
      dialogs: (window.__ksDialogs || []).slice(seen),
      opened: Math.max(0, openNow() - openBefore),
      hit: hitDesc,
      ...(pending ? { select: true } : {}),
    };
  } else {
    // {date} = today, {date+N} = N days from today (an expiry date field).
    const value = String(step.value || "").replace(
      /\{date(?:\+(\d{1,4}))?\}/g,
      (_, n) => new Date(Date.now() + (n ? Number(n) : 0) * 86400000).toISOString().slice(0, 10),
    );
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set;
    setter.call(el, value); // works with React-controlled inputs
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    // Angular-style forms keep their own state from typing events; a value set alone can leave the
    // control "empty" internally and the submit then no-ops on a required field. execCommand's
    // insertText runs the browser's full input pipeline (maptiler's create form).
    try {
      el.focus();
      if (el.select) el.select();
      document.execCommand("insertText", false, value);
    } catch (_) { /* deprecated or unavailable: the native path above already ran */ }
  }
  return { ok: true };
}

// Engine 8, the checkPerms step: tick exactly the permission checkboxes whose visible label is one of a.want (the
// job's perms, already checked against the recipe's permsAllowed by the background: KR6.permsToTick), untick every
// other ticked box labelled with an allowed perm, and report a wanted label with no checkbox. Only boxes labelled
// with an allowed perm are ever clicked. a.scope narrows the search to one element (the permission list); there a
// ticked box with any other label is a refusal (the key wouldn't have exactly the perms asked for). One pass:
// {ok, done}, done = nothing needed changing; the background calls again until done. Labels match whole, after
// whitespace folding and lower-casing. Self-contained (serialised into the page); errors carry no page text.
function checkPerms(a) {
  a = a || {};
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const visible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const want = [...new Set((Array.isArray(a.want) ? a.want : []).map(norm).filter(Boolean))];
  const allowed = new Set((Array.isArray(a.allowed) ? a.allowed : []).map(norm).filter(Boolean));
  if (!want.length || want.some((w) => !allowed.has(w))) {
    return { ok: false, refused: true, why: "requested permissions aren't in the recipe's permsAllowed" };
  }
  let root = document;
  if (a.scope) {
    let hits = [];
    try {
      hits = [...document.querySelectorAll(a.scope)].filter(visible);
    } catch (_) {
      return { ok: false, why: "bad scope selector" };
    }
    if (hits.length !== 1) {
      return {
        ok: false,
        why: hits.length ? `the scope matches ${hits.length} elements` : "the permission list isn't on the page",
      };
    }
    root = hits[0];
  }
  const safeId = (id) => typeof id === "string" && /^[\w:.-]{1,100}$/.test(id);
  const textOf = (n) => norm(n && (n.innerText || n.textContent));
  const labelEl = (box) => {
    const id = box.getAttribute("id");
    if (safeId(id)) {
      const l = document.querySelector(`label[for="${id}"]`);
      if (l) return l;
    }
    return box.closest("label");
  };
  const labelOf = (box) => {
    const by = box.getAttribute("aria-labelledby");
    if (by) {
      const t = norm(
        by.split(/\s+/).filter(safeId).map((id) => textOf(document.querySelector(`[id="${id}"]`))).join(" "),
      );
      if (t) return t;
    }
    const l = labelEl(box);
    if (l && textOf(l)) return textOf(l);
    if (box.getAttribute("aria-label")) return norm(box.getAttribute("aria-label"));
    return box.getAttribute("role") === "checkbox" ? textOf(box) : "";
  };
  const native = (b) => b.tagName === "INPUT";
  const isOn = (b) => (native(b) ? !!b.checked : b.getAttribute("aria-checked") === "true");
  const isOff = (
    b,
  ) => (native(b) ? b.disabled || b.hasAttribute("disabled") : b.getAttribute("aria-disabled") === "true");
  // Styled checkboxes often hide the native input and show its label: either being visible counts.
  const boxes = [...root.querySelectorAll("input[type=checkbox], [role=checkbox]")]
    .filter((b) => b.getAttribute("aria-hidden") !== "true" && (visible(b) || visible(labelEl(b))));
  const byLabel = new Map();
  const others = [];
  for (const b of boxes) {
    const t = labelOf(b);
    if (allowed.has(t)) {
      if (!byLabel.has(t)) byLabel.set(t, []);
      byLabel.get(t).push(b);
    } else others.push(b);
  }
  const missing = want.filter((w) => !byLabel.has(w));
  if (missing.length) return { ok: false, missing, why: `no checkbox labelled ${missing.join(", ")}` };
  const plan = [];
  for (const [t, list] of byLabel) {
    const vis = list.filter(visible);
    const b = list.length === 1 ? list[0] : vis.length === 1 ? vis[0] : null;
    if (!b) return { ok: false, why: `${list.length} checkboxes are labelled ${t}` };
    if (isOn(b) === want.includes(t)) continue;
    if (isOff(b)) return { ok: false, why: `the ${t} checkbox is disabled` };
    plan.push(b);
  }
  if (!plan.length && a.scope && others.some(isOn)) {
    return { ok: false, why: "a checkbox not in permsAllowed is ticked in the permission list" };
  }
  for (const b of plan) {
    try {
      b.scrollIntoView({ block: "center" });
    } catch (_) {}
    b.click(); // native: toggles and fires click/input/change (React listens to click); role=checkbox: its click handler
  }
  return { ok: true, done: plan.length === 0, changed: plan.length };
}

// Magic-link logins (Anthropic's console email, and most "click the link we sent you" flows): the link
// can't be clicked synthetically — mail apps gate their link handlers on isTrusted and open through a
// window.open reference captured at page load, so neither a synthetic click nor a click-time sameTab
// patch reaches it. Instead the background reads the href and navigates the tab to it itself; the
// link's redirect chain then signs the profile in like any other page load. One match only: a refusal
// lists what was seen (masked), never picks "the first one".
function findLink(step) {
  // self-contained: inPage serializes the function alone, so no module globals here
  const KEY_RE =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const textOf = (el) => norm(el.innerText || el.getAttribute("aria-label") || el.title);
  const maskKeys = (s) =>
    String(s || "").replace(KEY_RE, (k) => `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`);
  const want = norm(step.text);
  if (!want) return { ok: false, why: "no text given" };
  const links = [...document.querySelectorAll("a[href]")].filter(visible);
  const label = (a) => textOf(a) || norm(a.textContent);
  const hits = links.filter((a) => label(a) === want || label(a).includes(want));
  if (!hits.length) return { ok: false, why: "not found", seen: links.slice(0, 15).map((a) => maskKeys(label(a))) };
  if (hits.length > 1) {
    return {
      ok: false,
      why: `${hits.length} links match`,
      seen: hits.slice(0, 15).map((a) => maskKeys(label(a))),
    };
  }
  const href = hits[0].href || hits[0].getAttribute("href"); // the property resolves relative hrefs; the attribute is minidom's only channel
  if (!href || !/^https?:/i.test(href)) {
    return { ok: false, why: "link is not an http(s) URL", seen: [maskKeys(String(href || "(empty)"))] };
  }
  return { ok: true, href };
}

// Did the last select step stick? (doStep left window.__ksPendingSelect.) A custom select's trigger must show the
// chosen option's label; a native <select> must still hold the value. {ok} | {ok: false, why}. Called by
// background.js a moment after the click (React re-renders asynchronously), before anything else runs, so a key is
// never minted with the wrong expiry or role.
function selectApplied() {
  const p = window.__ksPendingSelect;
  if (!p) return { ok: true, none: true };
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (p.el) {
    if (!p.el.isConnected) return { ok: false, why: "the select left the page" };
    if (String(p.el.value) !== String(p.value)) {
      return { ok: false, why: `the select went back to another value, not "${p.want[0]}"` };
    }
    window.__ksPendingSelect = null;
    return { ok: true };
  }
  let t = p.trig;
  if ((!t || !t.isConnected) && p.triggerId) t = document.getElementById(p.triggerId);
  if (!t || !t.isConnected) return { ok: false, why: "the select's trigger left the page" };
  const shown = norm(t.innerText || t.value || t.textContent);
  if ((p.want || []).some((w) => w && shown.includes(w))) {
    window.__ksPendingSelect = null;
    return { ok: true };
  }
  return {
    ok: false,
    why: `the select shows "${maskKeys(shown.slice(0, 40))}", not "${maskKeys((p.want || [""])[0])}"`,
  };
}

// step.from === "response": take what net-hook.js captured for this run (step.nonce), then fall back to the page.
// Only a key that appeared AFTER the mint counts: anything in step.baseline (every key-like string on the page just
// before the mint click, kept by background.js so it survives a reload) or window.__ksBaseline is ignored.
// The key must fit the format: step.prefix, and every regex given (step.regex from the recipe, step.keyRegex from the
// pattern catalog) as a full match. Where it looks, in order (markPreMint must have run before the mint):
//   1. step.selector; 2. the dialog the mint opened (a new dialog, else the dialog the mint button was in), with the
//   portals tied to it by aria ids (a tooltip or copy popover rendered outside the dialog node); 3. the new key row
//   (window.__ksNewRow, marked by listKeyRows newRow after the mint; first when step.rowScope); 4. elements that appeared
//   after the mint; 5. the clipboard since the mint; 6. the whole page.
// Inside each place: input values, attribute values (aria-label, data-*, title: "Copy sk-...", a copy button's
// data-clipboard-text), each element's own text and short elements' whole text (a key split over spans), and open
// shadow roots.
// A key WITHOUT a prefix is read only when a regex gives its format, only from places 1-3 (and the clipboard after a
// reveal that was a Copy click), and only when exactly one distinct string there fits: never "the longest string"
// and never the page at large (Algolia: a 32-hex string elsewhere on the page was once taken for the new key).
// Multi-value readKey: when a recipe has two readKey steps (one with role:"id", one with
// role:"secret"), the engine stores each part separately on the window so the caller can
// combine them. The step's `role` field determines which slot the value goes into.
function readKey(step) {
  const role = typeof step.role === "string" && step.role ? step.role : "secret";
  const KEY_RE =
    /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const prefix = typeof step.prefix === "string" ? step.prefix : "";
  const rxs = [];
  for (const src of [step.regex, step.keyRegex]) {
    if (typeof src !== "string" || !src) continue;
    try {
      rxs.push(new RegExp(`^(?:${src})$`));
    } catch (_) {
      return null;
    }
  }
  // never the key's own name: the label this run gave it, or any keystand-made default label (WeatherAPI shows the
  // label in the new row, and "keystand-proj-2026-12-15" is key-shaped to the generic rule; 2026-12-15)
  const label = typeof step.label === "string" ? step.label : "";
  const ownLabel = (k) =>
    /^keystand-/i.test(k) || /^ks[-_](?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{4}(?:[-_]|$)/i.test(k) ||
    (!!label && (k === label || (label.length >= 8 && (k.includes(label) || label.includes(k)))));
  // engine 20: a two-part key's id part (read first, src/core/parts_page.ts) is never also its secret
  const exclude = Array.isArray(step.exclude) ? step.exclude.filter((x) => typeof x === "string" && x) : [];
  const fits = (k) => (!prefix || k.startsWith(prefix)) && rxs.every((r) => r.test(k)) && !ownLabel(k) && !exclude.includes(k);
  // Extractors beyond the generic KEY_RE: the pattern itself when attached (exact shape — HF's
  // fine-grained tokens carry underscores and may carry NO digits at all, which KEY_RE's digit
  // lookahead never extracts; learned live 2026-12-06), else a prefix-anchored loose scan when
  // no pattern is attached. Only used for FINDING; fits() still validates every candidate.
  const scanRe = [];
  for (const src of [step.regex, step.keyRegex]) {
    if (typeof src !== "string" || !src) continue;
    try {
      scanRe.push(new RegExp(src, "g"));
    } catch (_) {}
  }
  if (!scanRe.length && prefix) {
    try {
      scanRe.push(new RegExp(prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[A-Za-z0-9_\\-.]{23,}", "g"));
    } catch (_) {}
  }
  // Engine 11, short keys: background sets step.shortKeyMin (KRI.shortKeyRegexMin) only when the job's keyRegex is
  // strict (anchored, bounded, 16+ characters). Then a regex match under the generic shape counts only as a WHOLE token
  // (no key character right before or after it: never a 20-character window of a longer string). Without it, nothing
  // changes (and keyProblem refuses such a match after the run anyway).
  const shortMin = Number.isInteger(step.shortKeyMin) && step.shortKeyMin >= 16 && step.shortKeyMin <= 1024
    ? step.shortKeyMin
    : 0;
  const GENERIC_FULL = new RegExp(`^(?:${KEY_RE.source})$`);
  const TOK = /[A-Za-z0-9_~+/=-]/;
  const wholeToken = (t, i, m) => {
    const b = i > 0 ? t[i - 1] : "", a = t[i + m.length] || "", a2 = t[i + m.length + 1] || "";
    return !(b && (TOK.test(b) || b === ".")) && !(a && (TOK.test(a) || (a === "." && TOK.test(a2))));
  };
  const extract = (s) => {
    const t = String(s == null ? "" : s);
    const out = [];
    for (const sr of scanRe) {
      if (!shortMin) {
        for (const m of t.match(sr) || []) out.push(m);
        continue;
      }
      for (const mm of t.matchAll(sr)) {
        const m = mm[0];
        if (!m) continue;
        if (GENERIC_FULL.test(m) || (m.length >= shortMin && wholeToken(t, mm.index, m))) out.push(m);
      }
    }
    for (const m of t.match(KEY_RE) || []) {
      out.push(m);
      const i = prefix ? m.indexOf(prefix) : -1; // "Secret keysk-lf-..." (a label run into the key)
      if (i > 0 && new RegExp(`^(?:${KEY_RE.source})$`).test(m.slice(i))) out.push(m.slice(i));
    }
    return out;
  };
  if (step.from === "response" && typeof window.__ksNetTake === "function") {
    const k = window.__ksNetTake(step.nonce);
    if (k && fits(k)) return k;
  }
  // the reveal came and went before we looked (background armKeyWatch): one distinct key seen in that element, or none
  const seenKey = window.__ksKeyWatch;
  if (seenKey && prefix && step.selector && seenKey.nonce === step.nonce && Date.now() < seenKey.until) {
    let there = true;
    try {
      there = !!document.querySelector(step.selector);
    } catch (_) {}
    if (!there) {
      const ks = [...new Set(seenKey.vals.flatMap((v) => extract(v)).filter(fits))];
      const whole = ks.filter((k) => !ks.some((o) => o !== k && o.includes(k)));
      if (whole.length === 1) return whole[0];
    }
  }
  const strict = !prefix; // no prefix: only the mint's dialog/row, and only one distinct candidate there (see pick)
  // every element under root, including inside open shadow roots (root itself first)
  const deepAll = (root) => {
    const out = [];
    const walk = (r) => {
      let all = [];
      try {
        all = r.querySelectorAll("*");
      } catch (_) {
        return;
      }
      for (const el of all) {
        out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    if (root && root.nodeType === 1) out.push(root);
    if (root && root.shadowRoot) walk(root.shadowRoot);
    if (root) walk(root);
    return out;
  };
  const SKIP_ATTR = /^(class|style|href|src|srcset|d|points|viewbox|transform|xmlns(:\w+)?|on\w+)$/i;
  // A short element's whole text: a key split over inline spans joins up, but a button or block next to the key is
  // kept apart ("fc-...Show API key" must not read as one string).
  const SEP =
    /^(BUTTON|A|INPUT|SELECT|TEXTAREA|LABEL|SVG|IMG|BR|HR|DIV|P|PRE|CODE|LI|UL|OL|TD|TH|TR|TABLE|H[1-6]|SECTION|HEADER|FOOTER|DT|DD)$/i;
  const joined = (el) => {
    let s = "";
    for (const n of el.childNodes || []) {
      if (n.nodeType === 3) s += n.textContent;
      else if (n.nodeType === 1 && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(n.tagName)) {
        s += SEP.test(n.tagName) ? ` ${joined(n)} ` : joined(n);
      }
    }
    return s;
  };
  // A sign-in password field is never read (CLAUDE.md: a password is never typed, read or stored): a password-type
  // input Chrome filled (:autofill) or that asks for a password (autocomplete current-/new-password). A key shown in
  // a password-type display (readonly, autocomplete off) is still read below.
  const credential = (el) => {
    if (String(el.type || "").toLowerCase() !== "password") return false;
    if (/password/i.test(String(el.getAttribute("autocomplete") || ""))) return true;
    for (const sel of [":autofill", ":-webkit-autofill"]) {
      try {
        if (el.matches(sel)) return true;
      } catch (_) {}
    }
    return false;
  };
  const collect = (root) => {
    const out = [];
    const add = (s) => {
      s = String(s == null ? "" : s);
      if (s.length < (shortMin ? Math.min(20, shortMin) : 20)) return;
      for (const m of extract(s)) out.push(m);
    };
    for (const el of deepAll(root)) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
      if (el.tagName === "INPUT" && credential(el)) continue;
      // read INPUT/TEXTAREA values including disabled, readonly and password-type inputs:
      // API keys shown once in a disabled textbox (Qdrant) or a readonly display (Upstash) are
      // still the secret, and a password-type input in a "key created" dialog is the key too.
      if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
        add(el.value);
        // also read title/aria-label attributes on key display elements (masked with dots)
        if (el.type === "password" || el.disabled || el.readOnly) {
          add(el.title || "");
          add(el.getAttribute("aria-label") || "");
          add(el.getAttribute("data-key") || "");
          add(el.getAttribute("value") || "");
        }
      }
      for (const at of el.attributes || []) if (!SKIP_ATTR.test(at.name)) add(at.value);
      let own = "";
      for (const n of el.childNodes || []) if (n.nodeType === 3) own += n.textContent;
      add(own);
      if ((el.textContent || "").length <= 400) add(joined(el));
    }
    return out;
  };
  // step.pageBaseline === false: the drive readkey after `click --mint` compares only with step.baseline (the page
  // right before the mint click); window.__ksBaseline is re-taken by every drive step and would hide a revealed key
  const base = new Set([
    ...(step.pageBaseline === false && Array.isArray(step.baseline) ? [] : window.__ksBaseline || []),
    ...(Array.isArray(step.baseline) ? step.baseline : []),
  ]);
  const AMBIGUOUS = {};
  const pick = (list) => {
    const c = [...new Set(list)].filter((k) => !base.has(k) && fits(k));
    if (!c.length) return null;
    if (strict) return c.length === 1 ? c[0] : AMBIGUOUS;
    return c.sort((a, b) => b.length - a.length)[0];
  };
  const done = (k) => (k === AMBIGUOUS ? null : k);
  // Engine 10, click.capturePrompt: the text of the one window.prompt() the flagged click opened on the recipe's own
  // domains (a copy-to-clipboard fallback, Comet), taken by background.js from the dialog event and handed back here.
  const prompted = (Array.isArray(step.prompted) ? step.prompted : []).filter((t) => typeof t === "string");
  // Engine 10, readKey.existing: the site keeps exactly one key per user and the recipe only shows it, so the key was
  // on the page before the "mint" (reveal) click and the before-mint baseline would hide it. Read only the one element
  // readKey.selector names (exactly one match) and the captured prompt; nothing else on the page, never the clipboard;
  // exactly one distinct key-shaped string that fits the prefix and regex, else nothing.
  if (step.existing === true) {
    const cands = [];
    if (step.selector) {
      let els = [];
      try {
        els = document.querySelectorAll(step.selector);
      } catch (_) {
        return null;
      }
      if (els.length !== 1) return null;
      cands.push(...collect(els[0]));
    }
    for (const t of prompted) cands.push(...extract(t));
    const c = [...new Set(cands)].filter(fits);
    return c.length === 1 ? c[0] : null;
  }
  if (prompted.length) {
    const k = pick(prompted.flatMap(extract));
    if (k) return done(k);
  }
  if (step.selector) {
    try {
      const el = document.querySelector(step.selector);
      const k = el && pick(collect(el));
      if (k) return done(k);
    } catch (_) {}
  }
  const pre = window.__ksPreMint || null;
  const preEls = window.__ksPreEls || null;
  const fromDialog = () => {
    if (!pre) return null;
    const all = deepAll(document);
    const dlgs = all.filter((d) => {
      try {
        return d.matches(DLG);
      } catch (_) {
        return false;
      }
    });
    const fresh = dlgs.filter((d) => visible(d) && !pre.includes(d) && !pre.some((p) => p.contains(d)));
    let boxes = fresh.filter((d) => !fresh.some((o) => o !== d && o.contains(d)));
    const mb = window.__ksMintBox;
    if (!boxes.length && mb && mb.isConnected && visible(mb)) boxes = [mb];
    if (!boxes.length && preEls) { // a role-less overlay (as revealKey): the one new visible position:fixed element
      const fx = all.filter((el) =>
        !preEls.has(el) && visible(el) && (() => {
          try {
            return getComputedStyle(el).position === "fixed";
          } catch (_) {
            return false;
          }
        })()
      );
      const top = fx.filter((el) => !fx.some((o) => o !== el && o.contains(el)));
      if (top.length === 1) boxes = top;
    }
    if (!boxes.length) return null;
    // portals tied to the dialog: what it points to (aria-controls/owns/describedby/details), and NEW elements that
    // point back into it (aria-labelledby/describedby/controls naming an id inside it)
    const byId = new Map();
    for (const el of all) if (el.id && !byId.has(el.id)) byId.set(el.id, el);
    const scope = [...boxes];
    const inScope = (el) => scope.some((s) => s === el || s.contains(el));
    const ids = new Set();
    for (const b of boxes) {
      for (const el of deepAll(b)) {
        if (el.id) ids.add(el.id);
        for (const a of ["aria-controls", "aria-owns", "aria-describedby", "aria-details"]) {
          for (const id of String(el.getAttribute(a) || "").split(/\s+/)) {
            const t = id && byId.get(id);
            if (t && !inScope(t) && !pre.some((p) => p.contains(t))) scope.push(t);
          }
        }
      }
    }
    if (preEls && ids.size) {
      for (const el of all) {
        if (preEls.has(el) || inScope(el)) continue;
        if (
          ["aria-labelledby", "aria-describedby", "aria-controls"].some((a) =>
            String(el.getAttribute(a) || "").split(/\s+/).some((id) => ids.has(id))
          )
        ) scope.push(el);
      }
    }
    return pick(scope.flatMap(collect));
  };
  const fromRow = () => {
    const row = window.__ksNewRow;
    return row && row.isConnected ? pick(collect(row)) : null;
  };
  // The elements that showed a masked value right before a reveal click after the mint (KR6.markMasked): a key now in
  // one of them replaced the mask, so it appeared after the mint (Hyperbolic's eye button). Only those elements.
  const fromUnmasked = () => {
    const mk = Array.isArray(window.__ksMaskedEls) ? window.__ksMaskedEls.filter((el) => el && el.isConnected) : [];
    return mk.length ? pick(mk.flatMap(collect)) : null;
  };
  // When revealKey clicked a Copy button (window.__ksRevealCopy), check the clipboard capture
  // first: a row's DOM may hold multiple key-like ids (AMBIGUOUS, which done() turns into null)
  // while the Copy button put the exact single secret into window.__keystandClip.
  if (window.__ksRevealCopy) {
    const clip = (window.__keystandClip || []).slice(window.__ksClipMark || 0);
    const k = pick(clip.flatMap(extract));
    if (k && k !== AMBIGUOUS) return done(k);
  }
  const order = step.rowScope ? [fromRow, fromDialog, fromUnmasked] : [fromDialog, fromRow, fromUnmasked];
  for (const f of order) {
    const k = f();
    // several candidates in a scope (often an attribute beside the key): the page rule below decides, which sees a
    // superset of that scope's shown text, so it can never pick where the scope's own shown text was ambiguous
    if (k === AMBIGUOUS && strict) continue;
    if (k) return done(k);
  }
  if (!strict && preEls) {
    const fresh = deepAll(document.body).filter((el) => !preEls.has(el));
    const tops = fresh.filter((el) => !el.parentElement || preEls.has(el.parentElement));
    const k = pick(tops.flatMap(collect));
    if (k) return done(k);
  }
  if (!strict || window.__ksRevealCopy) {
    const clip = (window.__keystandClip || []).slice(window.__ksClipMark || 0);
    const k = pick(clip.flatMap(extract));
    if (k) return done(k);
  }
  if (strict) {
    // No prefix and nothing certain in the mint's dialog, row or unmasked element: the Playwright runner's rule for the
    // same recipe (src/playwright/run.ts candidates, 2026-12-21: Shadeform's key read there, "no key appeared" here).
    // Only what a person is shown, page-wide: field values (never type=hidden, never a sign-in password) and text nodes
    // (never script/style/noscript/template), no attributes; new since the mint click (the pre-mint baseline), not
    // masked, a string wholly inside another is not a second key; exactly one, else nothing.
    if (!pre || !Array.isArray(step.baseline)) return null;
    const vals = [];
    for (const el of deepAll(document.body)) {
      if (/^(INPUT|TEXTAREA)$/.test(el.tagName) && String(el.type || "").toLowerCase() !== "hidden" && !credential(el)) {
        vals.push(String(el.value || ""));
      }
    }
    try {
      const w = document.createTreeWalker(document.body, 4 /* NodeFilter.SHOW_TEXT */);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const pe = n.parentElement;
        if (pe && pe.closest && pe.closest("script, style, noscript, template")) continue;
        vals.push(String(n.nodeValue || ""));
      }
    } catch (_) {}
    const c = [...new Set(vals.flatMap(extract))].filter((k) => !base.has(k) && fits(k) && !k.includes("..."));
    const uniq = c.filter((k) => !c.some((o) => o !== k && o.includes(k)));
    if (uniq.length === 1) return uniq[0];
    if (uniq.length < 2) return null;
    // Several new values (a key beside its id or a client id): the Playwright runner's next rule
    // (src/playwright/pick_key.ts pickShown over readShown, mirrored here: an in-page function is self-contained). Values
    // inside an open dialog beat values outside it; else exactly one the page calls a token or key (not an id or
    // name), else exactly one it calls a secret. Anything else stays nothing. (Shadeform's create dialog: read by
    // Playwright, "no key appeared" in the extension with the one-candidate rule alone; spot check 2026-12-21.)
    const short = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 60);
    const inDlg = (e) => !!(e && e.closest && e.closest(DLG));
    const before = (e, self) => {
      let el = e;
      for (let up = 0; el && up < 4; up++, el = el.parentElement) {
        for (let p = el.previousElementSibling; p; p = p.previousElementSibling) {
          const t = short(p.innerText != null ? p.innerText : p.textContent);
          if (t && t.length <= 40 && !self.includes(t)) return t;
        }
      }
      return "";
    };
    const shown = [];
    for (const f of document.querySelectorAll("input:not([type=hidden]),textarea")) {
      const v = String(f.value || "");
      if (v.length < 20 || credential(f)) continue;
      const by = String(f.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && document.getElementById(id))
        .map((n) => (n ? n.textContent : "")).join(" ");
      const said = short(f.getAttribute("aria-label")) || short(by) || short(f.labels && f.labels[0] && f.labels[0].textContent) ||
        before(f, v) || short(f.getAttribute("name")) || short(f.getAttribute("placeholder"));
      shown.push({ text: v, said, dialog: inDlg(f) });
    }
    try {
      const w2 = document.createTreeWalker(document.body, 4);
      for (let n = w2.nextNode(); n; n = w2.nextNode()) {
        const p = n.parentElement, v = String(n.nodeValue || "");
        if (v.length < 20 || !p || p.closest("script, style, noscript, template")) continue;
        shown.push({ text: v, said: short(p.getAttribute("aria-label")) || before(p, v), dialog: inDlg(p) });
      }
    } catch (_) {}
    const at = (k) => shown.filter((s) => s.text.includes(k));
    const saidOf = (k) => {
      const places = at(k).filter((s) => s.said).sort((x, y) => x.text.length - y.text.length);
      return places.length ? places[0].said : "";
    };
    const inside = uniq.filter((k) => at(k).some((s) => s.dialog));
    const pool = inside.length && inside.length < uniq.length ? inside : uniq;
    if (pool.length === 1) return pool[0];
    const SAYS_KEY = /\b(token|api[ -]?key|key)\b/i, SAYS_SECRET = /\bsecret\b/i;
    const SAYS_ID = /\b(id|identifier|name|user|e-?mail|org(ani[sz]ation)?|project|workspace|account)\b/i;
    const named = pool.filter((k) => !SAYS_ID.test(saidOf(k)));
    const keys = named.filter((k) => SAYS_KEY.test(saidOf(k)));
    if (keys.length === 1) return keys[0];
    if (keys.length) return null;
    const secrets = named.filter((k) => SAYS_SECRET.test(saidOf(k)));
    return secrets.length === 1 ? secrets[0] : null;
  }
  return done(pick(collect(document.body)));
}

// The "before" picture, taken just before the mint click: every key-like string on the page now (inputs, text,
// attributes, open shadow roots, the clipboard log), which background.js keeps for the run and hands to readKey as
// step.baseline. It also remembers which dialogs were already open (window.__ksPreMint) and every element that exists
// (window.__ksPreEls), so the dialog and elements the mint makes are known. a = { prefix } (the readKey prefix).
function markPreMint(a) {
  const KEY_RE =
    /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const prefix = a && typeof a.prefix === "string" ? a.prefix : "";
  const els = [];
  const walk = (r) => {
    let all = [];
    try {
      all = r.querySelectorAll("*");
    } catch (_) {
      return;
    }
    for (const el of all) {
      els.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  window.__ksPreMint = els.filter((d) => {
    try {
      return d.matches(DLG);
    } catch (_) {
      return false;
    }
  });
  window.__ksPreEls = new WeakSet(els);
  // Elements hidden before the mint: some sites pre-render the created-key dialog and just un-hide it,
  // so no element is "new" after the mint (AssemblyAI). revealKey's un-hide fallback needs this.
  const hiddenNow = (el) => {
    try {
      return el.checkVisibility ? !el.checkVisibility() : getComputedStyle(el).display === "none";
    } catch (_) {
      return false;
    }
  };
  window.__ksPreHidden = new WeakSet(els.filter(hiddenNow));
  window.__ksMintBox = null;
  window.__ksNewRow = null;
  window.__ksMaskedEls = null;
  window.__ksRevealCopy = false;
  window.__ksClipMark = (window.__keystandClip || []).length;
  // from here (the create click) a page's copy stays out of the OS clipboard for 3 minutes (clipboard-hook.js)
  try {
    if (typeof window.__ksClipHold === "function") window.__ksClipHold(180000);
  } catch (_) {}
  const all = [];
  // Prefix-anchored scan alongside KEY_RE: a token with no digit anywhere (HF fine-grained) is
  // invisible to KEY_RE's digit lookahead, and a baseline that misses it can't mark it "seen".
  const PFX_SCAN = prefix
    ? new RegExp(prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[A-Za-z0-9_\\-.]{23,}", "g")
    : null;
  // Engine 11, short keys (a.shortKeyMin from KRI.shortKeyRegexMin of the job's keyRegex): every match of that regex is
  // in the picture too (a 20-character key already on the page is not new), windows of longer strings included.
  let SHORT_SCAN = null;
  if (a && Number.isInteger(a.shortKeyMin) && a.shortKeyMin >= 16 && typeof a.keyRegex === "string" && a.keyRegex) {
    try {
      SHORT_SCAN = new RegExp(a.keyRegex, "g");
    } catch (_) {
      SHORT_SCAN = null;
    }
  }
  const add = (s) => {
    const t = String(s == null ? "" : s);
    for (const m of t.match(KEY_RE) || []) {
      all.push(m);
      const i = prefix ? m.indexOf(prefix) : -1;
      if (i > 0) all.push(m.slice(i));
    }
    if (PFX_SCAN) { for (const m of t.match(PFX_SCAN) || []) all.push(m); }
    if (SHORT_SCAN) { for (const m of t.match(SHORT_SCAN) || []) if (m) all.push(m); }
  };
  add(document.body.innerText);
  const credential = (el) => { // a sign-in password field: never read (as readKey)
    if (String(el.type || "").toLowerCase() !== "password") return false;
    if (/password/i.test(String(el.getAttribute("autocomplete") || ""))) return true;
    for (const sel of [":autofill", ":-webkit-autofill"]) {
      try {
        if (el.matches(sel)) return true;
      } catch (_) {}
    }
    return false;
  };
  for (const el of els) {
    if (el.tagName === "INPUT" && credential(el)) continue;
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) add(el.value);
    for (const at of el.attributes || []) if (at.value && at.value.length >= 20) add(at.value);
    let own = "";
    for (const n of el.childNodes || []) if (n.nodeType === 3) own += n.textContent;
    add(own);
    const t = el.textContent || "";
    if (t.length <= 400) add(el.innerText != null ? el.innerText : t);
  }
  (window.__keystandClip || []).forEach((t) => add(t));
  return [...new Set(all)].slice(0, 4000);
}

// readKey.reveal: after the mint, click "Show" / "Reveal" / an eye icon (or a Copy button when the clipboard hook is
// installed, so the copied key is read from window.__keystandClip) INSIDE the dialog the mint opened, and nowhere else.
// That dialog is the one new dialog, else the dialog the mint button was in (the same node can turn into the "your new
// key" view), plus portals tied to it by aria ids. {text} matches the control's text, aria-label, title or
// aria-labelledby text (icon-only buttons); {selector} is evaluated inside that dialog only. Exactly one control (or identical non-copy show twins).
// {scope: "row"}: no dialog; the control is looked for inside the one new key row only (window.__ksNewRow, marked by
// listKeyRows newRow after the mint; Webshare's per-row eye icon). No marked row = refuse.
function revealKey(r) {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const pre = window.__ksPreMint;
  if (!pre) return { ok: false, why: "no mint mark" };
  const DLG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const deepAll = (root) => {
    const out = [];
    const walk = (x) => {
      let all = [];
      try {
        all = x.querySelectorAll("*");
      } catch (_) {
        return;
      }
      for (const el of all) {
        out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    if (root && root.nodeType === 1) out.push(root);
    if (root) walk(root);
    return out;
  };
  const all = deepAll(document);
  const byId = new Map();
  for (const el of all) if (el.id && !byId.has(el.id)) byId.set(el.id, el);
  const where = r.scope === "row" ? "the new key row" : "the dialog";
  let scope;
  if (r.scope === "row") {
    const row = window.__ksNewRow;
    if (!row || !row.isConnected || !visible(row)) return { ok: false, why: "no unique new key row" };
    scope = [row];
  } else {
    const dlgs = all.filter((d) => {
      try {
        return d.matches(DLG);
      } catch (_) {
        return false;
      }
    });
    const fresh = dlgs.filter((d) => visible(d) && !pre.includes(d) && !pre.some((p) => p.contains(d)));
    let top = fresh.filter((d) => !fresh.some((o) => o !== d && o.contains(d)));
    if (top.length > 1) return { ok: false, why: `${top.length} new dialogs` };
    const mb = window.__ksMintBox;
    if (!top.length && mb && mb.isConnected && visible(mb)) top = [mb];
    if (!top.length) {
      // A dialog without dialog roles (Firecrawl: a plain position:fixed overlay div): the ONE visible fixed
      // element that appeared after the mint, outermost only.
      const preEls = window.__ksPreEls;
      const fx = preEls
        ? all.filter((el) =>
          !preEls.has(el) && visible(el) && (() => {
            try {
              return getComputedStyle(el).position === "fixed";
            } catch (_) {
              return false;
            }
          })()
        )
        : [];
      top = fx.filter((el) => !fx.some((o) => o !== el && o.contains(el)));
      if (top.length > 1) return { ok: false, why: `${top.length} new overlays` };
    }
    if (!top.length) {
      // A pre-rendered modal the site merely un-hides (AssemblyAI): no element is new, so the one
      // container that was hidden before the mint and is visible now is the dialog. Outermost only.
      const ph = window.__ksPreHidden;
      if (ph) {
        const was = all.filter((el) => ph.has(el) && visible(el));
        top = was.filter((el) => !was.some((o) => o !== el && o.contains(el)));
        if (top.length > 1) {
          return {
            ok: false,
            why: `${top.length} containers un-hid after the mint (pre-rendered dialog is ambiguous)`,
          };
        }
      }
    }
    if (!top.length) {
      // An in-flow success toast (ARIA live region; not an overlay, hosts no labeled copy control):
      // the ONE new visible element that announces itself. Outermost only.
      const pe0 = window.__ksPreEls;
      const TOAST =
        "[role=status], [role=alert], [aria-live], [data-slot=alert], [data-testid*=toast i], [class*=toast i]";
      const ts = pe0
        ? all.filter((el) =>
          !pe0.has(el) && visible(el) && (() => {
            try {
              return el.matches(TOAST);
            } catch (_) {
              return false;
            }
          })()
        )
        : [];
      top = ts.filter((el) => !ts.some((o) => o !== el && o.contains(el)));
      if (top.length > 1) return { ok: false, why: `${top.length} new status/toast regions` };
    }
    if (!top.length) {
      // Still nothing: maybe a new non-overlay container that hosts a copy control (what reveal clicks).
      const pe = window.__ksPreEls;
      const hostsCopy = (el) => {
        try {
          return deepAll(el).some((c) => {
            try {
              return c.matches("button, [role=button], a, [aria-label], [title]") &&
                /copy/i.test((c.innerText || "") + " " + [...c.attributes].map((at) => at.value).join(" "));
            } catch (_) {
              return false;
            }
          });
        } catch (_) {
          return false;
        }
      };
      const cp = pe ? all.filter((el) => !pe.has(el) && visible(el) && hostsCopy(el)) : [];
      top = cp.filter((el) => !cp.some((o) => o !== el && o.contains(el)));
      if (top.length > 1) return { ok: false, why: `${top.length} new copy-hosting containers` };
    }
    if (!top.length) {
      // Name what actually appeared so one run fixes the recipe or the engine.
      const pe = window.__ksPreEls;
      const desc = (el) =>
        `<${el.tagName.toLowerCase()}${
          [...el.attributes].slice(0, 3).map((at) =>
            ` ${at.name}=${
              String(at.value || "").replace(
                /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g,
                "[KEY]",
              )
            }`
          ).join("")
        }>`;
      const fresh = pe ? all.filter((el) => !pe.has(el) && visible(el)) : [];
      const roots = fresh.filter((el) => !fresh.some((o) => o !== el && o.contains(el)));
      const inv = roots.slice(0, 8).map(desc).join(" ");
      return {
        ok: false,
        why: `no new dialog after the mint${
          inv
            ? `; new visible elements: ${inv}`
            : "; nothing new is visible (hidden containers may have un-hid without this engine)"
        }`,
      };
    }
    const box = top[0];
    scope = [box];
    const ids = new Set();
    for (const el of deepAll(box)) {
      if (el.id) ids.add(el.id);
      for (const a of ["aria-controls", "aria-owns", "aria-describedby", "aria-details"]) {
        for (const id of String(el.getAttribute(a) || "").split(/\s+/)) {
          const t = id && byId.get(id);
          if (t && !scope.some((s) => s.contains(t)) && !pre.some((p) => p.contains(t))) scope.push(t);
        }
      }
    }
    const preEls = window.__ksPreEls;
    if (preEls && ids.size) {
      for (const el of all) {
        if (preEls.has(el) || scope.some((s) => s.contains(el))) continue;
        if (
          ["aria-labelledby", "aria-describedby", "aria-controls"].some((a) =>
            String(el.getAttribute(a) || "").split(/\s+/).some((id) => ids.has(id))
          )
        ) scope.push(el);
      }
    }
  }
  const inScope = scope.flatMap(deepAll).filter((el, i, arr) => arr.indexOf(el) === i);
  const labels = (b) => {
    const out = [b.innerText, b.getAttribute("aria-label"), b.title, b.getAttribute("data-tooltip")];
    for (const id of String(b.getAttribute("aria-labelledby") || "").split(/\s+/)) {
      const t = id && byId.get(id);
      if (t) out.push(t.textContent);
    }
    for (const s of b.querySelectorAll ? b.querySelectorAll(".sr-only, .visually-hidden, title") : []) {
      out.push(s.textContent);
    }
    return out.map(norm).filter(Boolean);
  };
  let els = [];
  let maskPick = false; // a click-to-copy control picked by its masked-value label (no "copy" in any label)
  // The inventory scan always runs: a refusal must name what the scope holds even when the recipe
  // matched by selector (the 2026-12-06 AssemblyAI loop - "2 reveal controls; it has: no controls").
  const cands = inScope.filter((el) => {
    try {
      return el.matches("button, [role=button], a, [aria-label], [title], [data-slot], [data-testid]") && visible(el);
    } catch (_) {
      return false;
    }
  });
  if (r.selector) {
    try {
      els = inScope.filter((el) => el.matches(r.selector) && visible(el));
    } catch (_) {
      return { ok: false, why: "bad reveal selector" };
    }
    if (els.length > 1) { // one control labeled with the masked value itself = click-to-copy (AssemblyAI's row);
      const MASK_LBL = /^[^\s]{1,14}(?:\.{2,}|…|•{2,})[^\s]{1,14}$/; // pick it among transient siblings
      const masked = els.filter((b) => labels(b).some((l) => MASK_LBL.test(l)));
      if (masked.length === 1) {
        els = masked;
        maskPick = true;
      }
    } else if (els.length === 1) {
      const MASK_LBL = /^[^\s]{1,14}(?:\.{2,}|…|•{2,})[^\s]{1,14}$/;
      if (labels(els[0]).some((l) => MASK_LBL.test(l))) maskPick = true; // the masked value IS the button
    }
  } else {
    const alts = (Array.isArray(r.text) ? r.text : [r.text]).map(norm).filter(Boolean);
    els = cands.filter((b) => labels(b).some((l) => alts.includes(l)));
    if (!els.length) els = cands.filter((b) => labels(b).some((l) => alts.some((x) => l.includes(x))));
    els = els.filter((b) => !els.some((o) => o !== b && o.contains(b)));
  }
  // Several controls with one and the same label, none a copy (Langfuse: a "Show key" by the key and another by its
  // .env snippet): showing is harmless inside our own scope, so each is clicked. Anything else: exactly one.
  const sig = (b) => labels(b).join("|");
  const isCopy = els.some((b) => labels(b).some((l) => /copy/.test(l)));
  const twins = els.length > 1 && !isCopy && els.every((b) => sig(b) === sig(els[0]));
  if (els.length !== 1 && !twins) { // name what the scope actually holds so the recipe is fixable from one run
    // a control labelled with the key itself (a publishable key shown in its row) is never named: key-like text is hidden
    const safeLbl = (t) => (/[A-Za-z0-9_-]{20,}/.test(t) ? "(key-like text)" : t);
    const inv = cands.slice(0, 8).map((b) => `"${safeLbl(labels(b)[0] || "(unlabeled)")}"<${b.tagName.toLowerCase()}>`)
      .join(" ");
    return { ok: false, why: `${els.length} reveal controls in ${where}; it has: ${inv || "no controls"}` };
  }
  if (isCopy && !Array.isArray(window.__keystandClip)) return { ok: false, why: "copy button but no clipboard hook" };
  for (const el of els) {
    if (typeof el.click === "function") el.click(); // an <svg> eye icon has no click()
    else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  }
  window.__ksRevealCopy = isCopy || maskPick; // a masked-value button writes the clipboard too: readKey must read it
  return { ok: true, copy: isCopy };
}

// IN-PAGE: forget this page's run state — baseline keys, pre-mint snapshots, a pending select check.
// For recovering a hand-driven page: doStep re-baselines on every step, so steps taken after the mint
// can swallow the new key into "already seen" and readKey then refuses it as not new.
function clearRunState() {
  const gone = [];
  for (
    const k of [
      "__ksBaseline",
      "__ksPreMint",
      "__ksPreEls",
      "__ksMintBox",
      "__ksMaskedEls",
      "__ksPendingSelect",
      "__ksRevealCopy",
    ]
  ) {
    if (k in window) {
      delete window[k];
      gone.push(k);
    }
  }
  return { cleared: gone };
}

// Describes what's on screen, with key-like strings masked so a key never reaches the agent.
// opts.maskRegex: the session site's own key regex (full match; src/core/patterns.ts siteKeyMasker): a whole token
// matching it is masked too, however short (MapTiler's 20 characters are under the generic 24).
function describePage(opts) {
  const KEY_RE =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  let SITE_RE = null;
  const mr = opts && typeof opts.maskRegex === "string" && opts.maskRegex.length <= 1200 ? opts.maskRegex : "";
  if (mr) {
    try {
      SITE_RE = new RegExp(`(?<![A-Za-z0-9_\\-])(?:${mr})(?![A-Za-z0-9_\\-])`, "g");
    } catch (_) {
      SITE_RE = null;
    }
  }
  // A Cloudflare account id is public (src/core/patterns.ts publicCfAccountId): kept right after
  // dash.cloudflare.com/, and on dash.cloudflare.com when labelled "Account ID"; every other key-like string is masked.
  const cfDash = location.hostname === "dash.cloudflare.com";
  const mask = (s) => {
    const t = String(s || "");
    const m = t.replace(KEY_RE, (k, off) => {
      const keep = /^[0-9a-f]{32}$/.test(k) && (t.slice(Math.max(0, off - 20), off) === "dash.cloudflare.com/" ||
        (cfDash && /account id[^\w\n]{0,4}\n?[ \t]*$/i.test(t.slice(Math.max(0, off - 40), off))));
      return keep ? k : `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`;
    });
    return SITE_RE
      ? m.replace(SITE_RE, (k) => `[KEY-LIKE ${(k.match(/^[A-Za-z]+[_\-]/) || [""])[0]}… ${k.length} chars]`)
      : m;
  };
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const label = (el) =>
    (el.innerText || el.value || el.getAttribute("aria-label") || el.title || "").replace(/\s+/g, " ").trim().slice(
      0,
      80,
    );
  // Tag + disabled state, so a dead click is diagnosable from look alone (a disabled control still looks clickable).
  const tag = (el) =>
    el.tagName.toLowerCase().replace(/^(\w*)$/, "<$1>") +
    (el.getAttribute("role") ? `[${el.getAttribute("role")}]` : "");
  const dead = (el) => {
    try {
      return el.disabled || el.getAttribute("aria-disabled") === "true" ||
        el.closest("[aria-disabled=true], [data-disabled=true]") != null;
    } catch (_) {
      return false;
    }
  };
  const clickables = [
    ...new Set(
      [...document.querySelectorAll(
        "button, a, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=tab], input[type=submit], summary, .ant-dropdown-menu-item, [data-radix-collection-item], [class*=dropdown-menu-item], [class*=dropdown-item], [class*=dropdown-option]",
      )]
        .filter(visible).map((el) => (dead(el) ? `${label(el)} ${tag(el)} DISABLED` : `${label(el)} ${tag(el)}`))
        .filter((l) => l.replace(/<\w+>(\[\w+\])?/, "").trim()),
    ),
  ].slice(0, 120).map(mask);
  const inputs = [...document.querySelectorAll("input:not([type=hidden]), textarea, select")].filter(visible).map((
    el,
  ) => ({
    type: el.type || el.tagName.toLowerCase(),
    name: el.name || "",
    placeholder: el.placeholder || "",
    label: el.labels && el.labels[0] ? el.labels[0].innerText.trim() : el.getAttribute("aria-label") || "",
    id: el.id || "",
  }));
  // Form diagnostics: what would actually submit, and what gates it (disabled attr vs aria-disabled,
  // CSRF token present). Self-contained + masked: inPage serialization means no module globals here.
  const forms = [...document.querySelectorAll("form")].filter(visible).map((f) => ({
    action: f.getAttribute("action") || "",
    method: (f.method || "get").toUpperCase(),
    buttons: [...f.querySelectorAll("button, input[type=submit]")].map((b) => ({
      label: mask(label(b)),
      type: b.getAttribute("type") || "submit",
      disabled: !!b.disabled,
      ariaDisabled: b.getAttribute("aria-disabled") || "",
      name: b.name || "",
    })),
    hiddenFields: [...f.querySelectorAll("input[type=hidden]")].map((h) => h.name).slice(0, 12),
  })).slice(0, 6);
  // Clipboard-hook state, masked: did the page get hooked, and what has it tried to copy? Values are
  // described by shape only (prefix + length + charset) — never the content (HF's token modal
  // delivers the key ONLY through a copy path, so this tells a dead capture apart from an un-armed hook).
  let clip = null;
  try {
    const shape = (s) => {
      const t = String(s == null ? "" : s);
      const m = t.match(/^[A-Za-z][A-Za-z0-9_\-]{1,7}_/);
      const pre = m ? m[0] : t.slice(0, 2);
      return `${pre}… (len ${t.length}, ${
        /^[A-Za-z0-9]+$/.test(t) ? "alnum" : /^[A-Za-z0-9_\-]+$/.test(t) ? "alnum+dash/under" : "mixed"
      })`;
    };
    clip = {
      hooked: !!window.__keystandHooked,
      entries: (window.__keystandClip || []).map(shape).slice(0, 8),
      writeWrapped: (() => {
        try {
          return String(navigator.clipboard.write).includes("origWrite");
        } catch (_) {
          return false;
        }
      })(),
      writeTextWrapped: (() => {
        try {
          return String(navigator.clipboard.writeText).includes("remember");
        } catch (_) {
          return false;
        }
      })(),
    };
  } catch (_) {}
  // Roleless overlays (menus, confirm popovers) the dialog selectors can't see: sites keep building
  // class-only dropdowns (replicate .r8-dialog, HF's Token actions menu — learned live 2026-12-06).
  // Described by shape only, so a recipe/engine fix can name the right handle from one run.
  let overlays = null;
  try {
    const pos = (el) => {
      try {
        return getComputedStyle(el).position;
      } catch (_) {
        return "static";
      }
    };
    const floating = [...document.querySelectorAll("div, section, [role], ul, nav")]
      .filter((el) => {
        try {
          return visible(el) && (pos(el) === "fixed" || pos(el) === "absolute");
        } catch (_) {
          return false;
        }
      })
      .filter((el) => { // topmost floating: no ANCESTOR that is itself floating (the portal root, not its children)
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          if (pos(p) === "fixed" || pos(p) === "absolute") return false;
        }
        return true;
      })
      .filter((el) => el.offsetWidth + el.offsetHeight > 20 && [...el.querySelectorAll("*")].length < 400)
      .sort((a, b) => (b.offsetWidth * b.offsetHeight) - (a.offsetWidth * a.offsetHeight))
      .slice(0, 6);
    overlays = floating.map((el) => ({
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      class: (el.className && typeof el.className === "string" ? el.className : "").slice(0, 90) || null,
      role: el.getAttribute("role"),
      dataState: el.getAttribute("data-state"),
      parentChain: (() => {
        const c = [];
        for (let p = el.parentElement; p && p !== document.body && c.length < 3; p = p.parentElement) {
          c.push(`<${p.tagName.toLowerCase()}${p.id ? "#" + p.id : ""}>`);
        }
        return c;
      })(),
      buttons: [...el.querySelectorAll("button, [role=button], a")].filter((b) => visible(b)).map((b) => mask(label(b)))
        .slice(0, 8),
    }));
  } catch (_) {}
  return {
    url: location.href,
    title: document.title,
    clickables,
    inputs,
    forms,
    clip,
    overlays,
    text: mask(document.body.innerText).slice(0, 4000),
  };
}

// Finds each key row on a "your API keys" list: the site's masked display (e.g. virlo_tkn_03uM••••),
// the row's text, and any internal key ID the page carries (data-* attributes, links, React keys).
// Pages that show no masked key at all (e.g. "name (d3f)") fall back to table/grid rows
// (tbody tr, [role=row]) with display null; those rows can only be picked by click.rowText.
// The visible "you have no keys" messages on the page. A revoke of the only row is proven by one of these that was not
// there before the press: zero rows alone is also what a spinner or a list that failed to draw looks like.
function emptyListMessages() {
  // the whole line: "No API keys could be loaded" is a failure, not an empty list
  const RE =
    /^(?:no (?:[\w-]+ ){0,3}(?:api |access )?(?:keys?|tokens?|credentials?)(?: (?:yet|found|to display|created|exist))?|you (?:don['’]t|do not) have any (?:[\w-]+ ){0,3}(?:keys?|tokens?)(?: yet)?|you have no (?:[\w-]+ ){0,3}(?:keys?|tokens?)(?: yet)?)[.!]?$/i;
  const out = new Set();
  for (const el of document.body ? document.body.querySelectorAll("*") : []) {
    if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) continue;
    const t = (el.innerText || "").replace(/\s+/g, " ").trim();
    if (t.length < 200 && RE.test(t) && !/loading|…|\.\.\./i.test(t)) out.add(t);
  }
  return [...out];
}

async function listKeyRows(opts) {
  // A word ending in "..." / "…" ("Search everything...", "Checking status…") is UI text, not a mask:
  // a dotted mask needs 2+ shown characters after the dots ("sk-...WxYz"); bullets may end the display.
  // "•••••••• Key ending in W12x" (Tavily) is a mask too; its display is kept as "••••••••W12x".
  const MASK_RE =
    /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}(?:\.{3}|…)?[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;
  const KEY_RE =
    /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
  const masks = (s) =>
    (String(s || "").match(MASK_RE) || []).map((m) => m.replace(/\s*(?:key\s+)?ending\s+in\s*/i, ""));
  // opts.keyRe: the site's own key regex (full match; src/core/patterns.ts siteKeyMasker): a whole token of that shape
  // is replaced by [KEY] in every text this function returns (MapTiler shows its 20-character key in plain text in
  // the row, under the generic 24+ rule). Ids that are UUIDs have hyphens inside, so they are never cut.
  let SITE_RE = null;
  const kr = opts && typeof opts.keyRe === "string" && opts.keyRe.length <= 1200 ? opts.keyRe : "";
  if (kr) {
    try {
      SITE_RE = new RegExp(`(?<![A-Za-z0-9_\\-])(?:${kr})(?![A-Za-z0-9_\\-])`, "g");
    } catch (_) {
      SITE_RE = null;
    }
  }
  const siteMask = (s) => (SITE_RE ? String(s).replace(SITE_RE, "[KEY]") : String(s));
  const siteKeyed = (s) => SITE_RE !== null && siteMask(s) !== String(s);
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  // Hover-gated row controls (replicate's token rows conjure a delete icon on hover): React delegates
  // mouseover at the root, so synthetic over/move events fire its onMouseEnter and render the controls
  // before we scan. Row first, then children — mimicking the cursor moving inward. Sync: the caller
  // sleeps once for all rows, not once per row.
  const hoverRow = (el) => {
    const o = { bubbles: true, cancelable: true, composed: true, view: window, buttons: 0 };
    const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    for (const t of [el, ...el.querySelectorAll("*")].slice(0, 40)) {
      t.dispatchEvent(new P("pointerover", { ...o, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      t.dispatchEvent(new MouseEvent("mouseover", o));
      t.dispatchEvent(new P("pointermove", { ...o, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      t.dispatchEvent(new MouseEvent("mousemove", o));
    }
  };
  // opts.pageOnly (a run's "before"/"after" pictures, and newRow): the page's own list only, never what an open
  // dialog shows (the create dialog's masked key, a presets table inside it): those are not key rows.
  const pageOnly = !!(opts && (opts.pageOnly || opts.newRow));
  const DIALOG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const inDialog = (el) => pageOnly && !!el.closest(DIALOG);
  // Smallest visible elements whose text contains exactly one masked key
  // (the prefix and the dots are often in separate text nodes).
  const hits = [...document.body.querySelectorAll("*")].filter((el) =>
    el.offsetParent !== null && masks(el.innerText).length === 1 &&
    ![...el.children].some((c) => masks(c.innerText).length) && !inDialog(el)
  );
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
    // ...nor into an ancestor that holds the page's own navigation (a lone key shown as a card has no row element to stop
    // at: AgentMail's climb took the sidebar and its Sign out button along, so the row had two matching buttons).
    const chrome = (el) =>
      !!el.querySelector("nav, aside, header, footer, [role=navigation], [role=banner], [data-sidebar]");
    while (
      !row.matches("tr, [role=row], li") && row.parentElement && row.parentElement !== document.body &&
      masks(row.parentElement.innerText).length === 1 && !chrome(row.parentElement)
    ) row = row.parentElement;
    if (!found.some(([r]) => r === row)) found.push([row, hit]);
  }
  if (!found.length) {
    // No masked keys: generic table/grid rows. Header rows and empty rows are skipped; when rows
    // nest (a [role=row] inside a tr), the innermost wins.
    // Empty-state rows ("No tokens yet", a single cell spanning the table) are not key rows (Sentry).
    const EMPTY =
      /^(no\b.{0,60}\b(yet|found|results?|available|to (show|display))\b|nothing (here|to show|yet)|empty|no data|no (api )?(keys?|tokens?|items?|records?|rows?)\b)/i;
    const emptyRow = (el) => {
      const cells = [...el.children].filter(visible);
      const span = cells.length === 1 &&
        (Number(cells[0].getAttribute("colspan")) > 1 || cells[0].getAttribute("aria-colspan"));
      const t = (el.innerText || "").replace(/\s+/g, " ").trim();
      return !!span || (EMPTY.test(t) && t.length < 200 && !el.querySelector("button, [role=button], a[href]"));
    };
    const cands = [...document.body.querySelectorAll("tbody > tr, [role=row]")].filter((el) =>
      visible(el) && !el.querySelector("th, [role=columnheader]") && (el.innerText || "").trim() && !emptyRow(el) &&
      !inDialog(el)
    );
    for (const el of cands) if (!cands.some((o) => o !== el && el.contains(o))) found.push([el, null]);
  }
  // A list built from plain divs (GlitchTip's gt-list-row, Honeycomb's key cards) has no row element and, when the rows
  // show no mask, no row at all here: the revoke said "Key list didn't load" with our row on the page (extension spot
  // check 2026-12-21; Playwright passed both). The Playwright runner's rule (src/playwright/revoke.ts readRows), mirrored:
  // the row is the nearest box around one of the recipe's row buttons (rowButton / rowButtonSelector) that says anything
  // besides the button and holds that one button; when our key's name is one box further out, on the same line as the
  // button (or the button's aria-label is "Delete <our name>"), that wider box, if it still holds one button. Only while
  // no table or grid row is shown, never inside a dialog. A box around two such buttons is the list, never a row.
  const rowBox = opts && (opts.rowBox ||
    (opts.click && { button: [].concat(opts.click.text || [])[0], selector: opts.click.selector, ours: opts.click.name }) ||
    (opts.finder && { button: opts.finder.button, selector: opts.finder.selector, ours: opts.finder.name }));
  if (
    !found.length && rowBox && (rowBox.button || rowBox.selector) &&
    ![...document.querySelectorAll("tbody > tr, [role=row]")].some(visible)
  ) {
    const button = String(rowBox.button || "").toLowerCase();
    const ours = String(rowBox.ours || "").replace(/\s+/g, "");
    let picked = [];
    if (rowBox.selector) {
      try {
        picked = [...document.querySelectorAll(rowBox.selector)];
      } catch (_) {}
    } else if (button) {
      picked = [...document.querySelectorAll("button, [role=button]")].filter((b) =>
        `${b.getAttribute("aria-label") || ""} ${b.innerText || ""}`.toLowerCase().includes(button)
      );
    }
    const shown = picked.filter((b) => visible(b) && !b.closest("[role=dialog], [role=alertdialog], dialog"));
    const btns = shown.filter((b) =>
      b.tagName === "BUTTON" || b.getAttribute("role") !== "button" || !shown.some((o) => o !== b && b.contains(o))
    );
    const bare = (e) => String(e.innerText || "").replace(/\s+/g, "");
    const one = (e) => btns.filter((x) => e.contains(x)).length === 1;
    const plain = (t) => String(t || "").replace(/["'“”‘’`\s]/g, "");
    const verbs = ["delete", "revoke", "remove"].flatMap((v) =>
      ["", "key", "apikey", "token", "apitoken", "accesstoken"].map((k) => v + k)
    );
    const boxes = [];
    for (const b of btns) {
      let el = b.parentElement;
      while (el && el !== document.body && bare(el) === bare(b)) el = el.parentElement;
      if (!el || el === document.body || !one(el)) continue;
      if (ours && !bare(el).includes(ours)) {
        let wide = el;
        while (wide && wide !== document.body && !bare(wide).includes(ours)) wide = wide.parentElement;
        if (wide && wide !== document.body && one(wide)) {
          const named = [...wide.querySelectorAll("*")].filter((e) =>
            visible(e) && bare(e).includes(ours) && ![...e.children].some((c) => bare(c).includes(ours))
          );
          const r = b.getBoundingClientRect();
          const says = verbs.some((v) => plain(b.getAttribute("aria-label")).toLowerCase() === v + plain(ours).toLowerCase());
          if (
            named.length === 1 &&
            (says || named[0].getBoundingClientRect().top < r.bottom && named[0].getBoundingClientRect().bottom > r.top)
          ) el = wide;
        }
      }
      if (!boxes.includes(el) && !inDialog(el)) boxes.push(el);
    }
    for (const el of boxes) if (!boxes.some((o) => o !== el && el.contains(o))) found.push([el, null]);
  }
  // A responsive table can hide its masked-key column below a window width (Groq: `hidden lg:table-cell`, under 1024px):
  // the cell is still the site's own display of the key, only not drawn. When the row shows no mask, the row's one
  // hidden cell that holds exactly one mask is its display (the same display a wide window shows). Never from more
  // than one, never a cell that is shown.
  const hiddenMask = (row) => {
    const ms = new Set();
    for (const c of row.querySelectorAll("td, th, [role=cell], [role=gridcell]")) {
      if (visible(c) || c.querySelector("th, [role=columnheader]")) continue;
      for (const m of masks(c.textContent)) ms.add(m);
    }
    return ms.size === 1 ? [...ms][0] : null;
  };
  // innerText puts nothing between a name and an inline badge drawn right after it ("ks-test-ab12" + an icon + "Read Only"
  // on Upstash reads "ks-test-ab12Read Only", and then the name is not there whole). They are two words only when the
  // page draws them apart: same line, a visible gap between the last letter of the one and the first of the other.
  // (The same rule is in src/playwright/revoke.ts readRows: in-page functions are self-contained.)
  const rowWords = (el) => {
    let text = el.innerText;
    try {
      for (const badge of el.querySelectorAll("*")) {
        const prev = badge.previousSibling;
        if (!prev || prev.nodeType !== 3 || badge.offsetParent === null) continue;
        if (!/^inline(-|$)/.test(getComputedStyle(badge).display)) continue;
        const before = prev.textContent || "";
        const said = badge.innerText || "";
        if (!/\S$/.test(before) || !/^\S/.test(said)) continue;
        const walk = document.createTreeWalker(badge, NodeFilter.SHOW_TEXT);
        let first = walk.nextNode();
        while (first && !first.textContent) first = walk.nextNode();
        if (!first) continue;
        const glyph = (n, i) => {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          return r.getBoundingClientRect();
        };
        const a = glyph(prev, before.length - 1), b = glyph(first, 0);
        if (!(a.top < b.bottom && b.top < a.bottom && b.left - a.right >= 3)) continue;
        const word = before.match(/\S+$/)[0];
        const glued = text.split(word + said);
        if (glued.length === 2) text = glued.join(word + " " + said);
      }
    } catch (_) {}
    return text;
  };
  const rows = [];
  if (found.length) {
    for (const [row] of found) hoverRow(row); // conjure hover-gated controls on every row at once
    await new Promise((r) => setTimeout(r, 400)); // one beat for JS-rendered controls to appear
  }
  for (const [row, hit] of found) {
    const ids = new Set();
    [row, ...row.querySelectorAll("*")].forEach((el) => {
      for (const at of el.attributes) {
        if (
          /^(data-|id$|value$|href$|aria-controls$)/.test(at.name) && !/^data-[\w-]*tooltip/.test(at.name) &&
          /[A-Za-z0-9]{6,}/.test(at.value) && !/^(radix|headlessui|:r)/.test(at.value) &&
          !/_r_[0-9a-z]+_|:r[0-9a-z]+:/.test(at.value)
        ) ids.add(`${at.name}=${at.value}`);
      }
    });
    const rk = reactKey(row) || (hit && reactKey(hit));
    if (rk) ids.add(`reactKey=${rk}`);
    // A UUID in one of the row's own link paths (MapTiler: /account/keys/<uuid>/revoke) is the site's key id, though the
    // whole attribute value isn't id-shaped. Added after every other id (the first usable one still wins), kept apart
    // so the 12-id cap below never drops it; path segments only, never a query or fragment.
    const hrefIds = new Set();
    for (const an of row.querySelectorAll("a[href]")) {
      let u = null;
      try {
        u = new URL(an.getAttribute("href"), location.href);
      } catch (_) {
        continue;
      }
      if (u.origin !== location.origin) continue;
      for (const seg of u.pathname.split("/")) {
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) hrefIds.add(`hrefId=${seg}`);
      }
    }
    rows.push({
      el: row,
      display: hit ? masks(hit.innerText)[0] : hiddenMask(row),
      text: siteMask(rowWords(row).replace(KEY_RE, (k) => (/^[a-z0-9]+(?:[-\/][a-z0-9]+){2,}$/.test(k) ? k : "[KEY]")))
        .replace(/\s+/g, " ").trim().slice(0, 240),
      // Internal IDs that look like UUIDs are kept (they're anchors, not secrets).
      // Anything else key-like is replaced by a description of its shape.
      ids: [...[...ids].slice(0, Math.max(0, 12 - hrefIds.size)), ...hrefIds].map((x) =>
        siteMask(
          x.replace(KEY_RE, (k) =>
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)
              ? k
              : `[KEY-LIKE ${k.length} chars, starts ${k.slice(0, 4)}…]`),
        )
      ),
      // Row buttons with no visible label (icon-only controls, Anthropic/Voyage): their aria-label / title,
      // masked like everything else. This is what a recipe's revoke.rowButton has to match.
      buttons: [...row.querySelectorAll("button, [role=button], [aria-controls]")].filter(visible).slice(0, 8).map((
        b,
      ) =>
        siteMask(
          String(b.getAttribute("aria-label") || b.title || b.innerText || "").replace(KEY_RE, (k) =>
            `[KEY-LIKE ${k.length} chars]`),
        )
          .replace(/\s+/g, " ").trim().slice(0, 60)
      ).filter((s) => s),
      // Controls present in the row but not visible (hover-gated rows). Tells a failed revoke whether a
      // hover pass (synthetic pointerover) can conjure the control or it simply doesn't exist unhovered.
      hiddenButtons: [...row.querySelectorAll("button, [role=button], [aria-controls], a, [onclick]")].filter((b) =>
        !visible(b)
      ).slice(0, 8).map((b) =>
        siteMask(
          String(b.getAttribute("aria-label") || b.title || b.innerText || "").replace(KEY_RE, (k) =>
            `[KEY-LIKE ${k.length} chars]`),
        )
          .replace(/\s+/g, " ").trim().slice(0, 60)
      ).filter((s) => s),
    });
  }
  // The site's own key id shown only as text (Cartesia's shortened internal id): tokens of the row's text that look
  // like an id (6-40 characters, letters and at least two digits, no mask bullets, not a date or a duration) and
  // that no other row shows. Kept apart from `ids` (attribute ids): the helper decides whether one may pin the row
  // (never our own label, never any piece of the key), and a revoke by it also needs our key's name in the row.
  const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_\-]*(?:…|\.{3})?[A-Za-z0-9_\-]*$/;
  const tokensOf = (t) =>
    [...new Set(String(t || "").split(/[\s()\[\],;:|"'<>]+/).map((x) => x.replace(/[.]+$/, "")))]
      .filter((x) =>
        x.length >= 6 && x.length <= 40 && TOKEN.test(x) && /[A-Za-z]/.test(x) && (x.match(/\d/g) || []).length >= 2 &&
        !/^\d{4}-\d{2}/.test(x) && !/^\d+(?:[a-z]{1,4})$/i.test(x) && !/\[KEY/.test(x)
      );
  for (const r of rows) r.textIds = tokensOf(r.text);
  for (const r of rows) {
    r.textIds = r.textIds.filter((x) => rows.filter((o) => o.text.includes(x)).length === 1).slice(0, 4);
  }
  // ---- the simple row finder (docs/revoke-simple.md): src/core/rowfind.ts, mirrored. Pure: strings in, a decision out.
  // tests/deno/rowfind_ext_test.ts runs this block and the core on the same vectors.
  const RF = (() => {
    /* ks-rowfind:begin */
    const ORDER = ["id", "name-whole", "name-cut", "name-rand", "name", "mask", "new-row", "only-row"];
    const UNIQUE = ["id", "name-rand"];
    const WEIGHT = {
      id: 1,
      "name-whole": 0.6,
      "name-cut": 0.45,
      "name-rand": 0.5,
      name: 0.3,
      mask: 0.4,
      "new-row": 0.2,
      "only-row": 0.15,
    };
    // clear only by the id or our name in exactly one row; the mask agrees, never decides alone (2026-12-20)
    const CLEAR = ["id", "name-whole", "name-cut", "name-rand"];
    const STILL_OURS = ["id", "name-whole", "name-cut", "name-rand", "mask"];
    const norm = (s) =>
      String(s ?? "").normalize("NFKC").replace(/[\p{Cf}]/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
    const squash = (s) => norm(s).replace(/\s+/g, "");
    const NAME_CHAR = /[\p{L}\p{N}\p{M}\p{Pd}_]/u;
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wholeIn = (piece, name) => {
      const t = norm(piece), n = norm(name);
      if (!n) return false;
      for (let i = t.indexOf(n); i >= 0; i = t.indexOf(n, i + 1)) {
        const b = t[i - 1] ?? "", a = t[i + n.length] ?? "";
        if (b && NAME_CHAR.test(b)) continue;
        if (a && NAME_CHAR.test(a)) continue;
        if (/^[.:/@+~][\p{L}\p{N}]/u.test(t.slice(i + n.length, i + n.length + 2))) continue;
        return true;
      }
      return false;
    };
    const cutIn = (piece, name) => {
      const n = norm(name), t = norm(piece);
      if (n.length < 8) return false;
      for (const m of t.matchAll(/([^\s…]{8,}?)(?:…|\.{2,})/gu)) {
        if (n.startsWith(m[1]) && m[1].length < n.length) return true;
      }
      return false;
    };
    const randPart = (name) => {
      const m = /^ks([-_])([a-z0-9]{4})(?:[-_]|$)/.exec(norm(name));
      return m && /[a-z]/.test(m[2]) && /\d/.test(m[2]) ? `ks${m[1]}${m[2]}` : null;
    };
    const randIn = (piece, part) => {
      const m = /^ks[-_]([a-z0-9]{4})$/.exec(part);
      if (!m) return false;
      return new RegExp(`(?<![a-z0-9])ks(?:([-_. ])${m[1]}(?![a-z0-9])|${m[1]})`, "g").test(norm(piece));
    };
    const maskFits = (row, display) => {
      const d = squash(display);
      if (d.length < 5) return false;
      if (row.display && squash(row.display) === d) return true;
      if (row.display) {
        const r = squash(row.display);
        const m = /^(.*?[•*·●]{3,})(?:\.{3}|…)(.+)$/u.exec(r);
        if (m && (d === m[1] || d === "..." + m[2] || d === "…" + m[2])) return true;
      }
      return row.pieces.some((p) => squash(p).includes(d));
    };
    const toolsFor = (rows, k) => {
      const out = new Map();
      const name = norm(k.name ?? "");
      const id = String(k.siteKeyId ?? "").trim();
      const rand = k.name ? randPart(k.name) : null;
      for (const r of rows) {
        const t = [];
        if (
          id.length >= 6 && r.pieces.some((p) => new RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}($|[^A-Za-z0-9_-])`).test(p))
        ) {
          t.push("id");
        }
        if (rand && r.pieces.some((p) => randIn(p, rand))) t.push("name-rand");
        if (name) {
          const whole = r.pieces.some((p) => wholeIn(p, name));
          const cut = r.pieces.some((p) => cutIn(p, name));
          const any = whole || cut || r.pieces.some((p) => squash(p).includes(squash(name)));
          if (whole) t.push("name-whole");
          if (cut) t.push("name-cut");
          if (any) t.push("name");
        }
        if (k.display && maskFits(r, k.display)) t.push("mask");
        if (k.position && k.position.count === rows.length && k.position.index === r.index) t.push("new-row");
        if (rows.length === 1) t.push("only-row");
        out.set(r.index, ORDER.filter((x) => t.includes(x)));
      }
      return out;
    };
    const scoreOf = (tools) => Math.min(1, Math.round(tools.reduce((s, t) => s + WEIGHT[t], 0) * 100) / 100);
    // the only row left that is not ours (2026-12-21): no id, name or mask of ours on the one row is "none", never a pick
    const IDENTITY = ["id", "name-whole", "name-cut", "name-rand", "name", "mask"];
    const hasEvidence = (k) =>
      !!norm(k.name ?? "") || String(k.siteKeyId ?? "").trim().length >= 6 || squash(k.display ?? "").length >= 5;
    const decide = (rows, k) => {
      const tools = toolsFor(rows, k);
      if (rows.length === 1 && hasEvidence(k) && !tools.get(rows[0].index).some((x) => IDENTITY.includes(x))) {
        return { action: "none" };
      }
      const pick = (index, by) => {
        const t = tools.get(index) ?? [];
        return { index, tools: t, score: scoreOf(t), by };
      };
      const isClear = (p) =>
        p.tools.some((x) => CLEAR.includes(x) && rows.filter((r) => tools.get(r.index).includes(x)).length === 1);
      for (const tool of ORDER) {
        const hits = rows.filter((r) => tools.get(r.index).includes(tool));
        if (!hits.length) continue;
        if (hits.length === 1) {
          const p = pick(hits[0].index, tool);
          return { action: "pick", pick: p, clear: isClear(p) };
        }
        if (UNIQUE.includes(tool)) return { action: "tie", candidates: hits.map((r) => pick(r.index, tool)) };
        const ranked = hits.map((r) => pick(r.index, tool)).sort((a, b) => b.score - a.score);
        const best = ranked.filter((p) => p.tools.length === ranked[0].tools.length && p.score === ranked[0].score);
        if (best.length === 1) return { action: "pick", pick: best[0], clear: isClear(best[0]) };
        return { action: "tie", candidates: best };
      }
      return { action: "none" };
    };
    const stillOurs = (rows, k) => {
      const tools = toolsFor(rows, k);
      return rows.some((r) => tools.get(r.index).some((t) => STILL_OURS.includes(t)));
    };
    /* ks-rowfind:end */
    return { decide, stillOurs, toolsFor, STILL_OURS };
  })();
  // What one row holds, each string on its own (as src/playwright/revoke_row.ts evidence): its text, every text node, and
  // the labels, titles, values, data attributes and link targets of the elements in it. Read here; only tool names and a
  // score ever leave the page.
  const COLUMNS_RE =
    /^(?:(?:name|key|token|secret|api key|created(?: at| by| on)?|expires(?: at| on)?|expiration|last used(?: at)?|status|scopes?|permissions?|actions?|description|type|owner|id)(?:\s+|$))+$/i;
  const evidenceOf = (r) => {
    const row = r.el;
    const head = !!row.closest("thead") || !!row.querySelector("[role=columnheader], th[scope=col]") ||
      row.getAttribute("role") === "columnheader" || COLUMNS_RE.test(String(r.text || "").trim());
    const out = new Set();
    const add = (s) => {
      const t = String(s ?? "").replace(/\s+/g, " ").trim();
      if (t && t.length <= 400) out.add(t);
    };
    add(r.text);
    add(row.innerText);
    add(row.textContent);
    const w = document.createTreeWalker(row, 4); // NodeFilter.SHOW_TEXT
    for (let t = w.nextNode(); t; t = w.nextNode()) add(t.textContent);
    for (const el of [row, ...row.querySelectorAll("*")]) {
      for (const at of el.attributes) {
        if (
          /^(aria-label|title|alt|value|href|id|name|data-.*)$/i.test(at.name) &&
          !/^data-(?:ks-|radix|state|slot|orientation)/.test(at.name)
        ) {
          add(at.value);
        }
      }
      if (el.dataset && el.dataset.tooltip) add(el.dataset.tooltip);
    }
    return { head, pieces: [...out] };
  };
  // the data rows only (a heading drawn as a row is never a key's), as the finder reads them: index = place in `data`
  const finderRows = () => {
    const data = [], ev = [];
    for (const r of rows) {
      const e = evidenceOf(r);
      if (e.head) continue;
      ev.push({ index: data.length, pieces: e.pieces, display: r.display || null });
      data.push(r);
    }
    return { data, ev };
  };
  const finderKnown = (w) => ({
    siteKeyId: w.siteKeyId || null,
    name: w.name || w.rowText || null,
    display: w.display || w.expectDisplay || null,
    position: w.position && typeof w.position === "object" ? w.position : null,
  });
  // A row words cut short, anything key-like replaced: for a report, never a key.
  const wordsOf = (s) =>
    String(s ?? "").replace(/[A-Za-z0-9_\-.]{24,}/g, "[KEY]").replace(/\s+/g, " ").trim().slice(0, 80);
  // opts.finder (no click): is our row (or one that still looks like it) on the list, and is a keys list drawn?
  // The proof after a delete and the "already gone" look. `button`: the recipe's row control label, to tell a drawn list.
  if (opts && opts.finder && typeof opts.finder === "object") {
    const { data, ev } = finderRows();
    const present = RF.stillOurs(ev, finderKnown(opts.finder));
    const btn = String(opts.finder.button || "").replace(/\s+/g, " ").trim().toLowerCase();
    const sel = typeof opts.finder.selector === "string" ? opts.finder.selector : "";
    const drawn = data.filter((r) => {
      if (sel) {
        try {
          return !!r.el.querySelector(sel);
        } catch (_) {
          return false;
        }
      }
      return !!btn && [...(r.buttons || []), ...(r.hiddenButtons || [])].some((b) => b.toLowerCase().includes(btn));
    }).length;
    const ours = data.filter((_, i) =>
      RF.toolsFor(ev, finderKnown(opts.finder)).get(i).some((t) => RF.STILL_OURS.includes(t))
    );
    // revoke.goneStatus (engine 14; src/playwright/revoke.ts rowSaysGone, mirrored): a site that keeps a revoked key's row.
    // Only OUR one row seen ended is proof: one shown innermost element whose whole text is the status word, and the row
    // nowhere says Active. Our row missing from a look proves nothing on such a site (background.js simpleGone).
    let ended = false;
    const status = typeof opts.finder.goneStatus === "string" ? opts.finder.goneStatus.trim().toLowerCase() : "";
    if (status && present && ours.length === 1 && ours[0].el) {
      const row = ours[0].el;
      const says = [...row.querySelectorAll("*")].filter((e) =>
        !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length) &&
        String(e.textContent || "").trim().toLowerCase() === status
      ).filter((e, _i, all) => !all.some((x) => x !== e && e.contains(x)));
      ended = says.length === 1 && !/\bactive\b/i.test(String(row.innerText != null ? row.innerText : row.textContent || ""));
    }
    return { rows: data.length, present, drawn, ours: ours.map((r) => r.text), ended, masked: data.some((r) => /\[KEY/.test(r.text)) };
  }
  if (opts && opts.newRow) {
    // After a mint: mark the ONE row that isn't in the pre-mint list (opts.newRow.before, background.js's "before"
    // rows) as window.__ksNewRow, for revealKey {scope: "row"} and
    // readKey's rowScope. More than one new row is narrowed by our label; still not exactly one = refuse.
    // Only an id carried by this one row identifies it (as background.js newRowsOf).
    const prev = Array.isArray(opts.newRow.before) ? opts.newRow.before : [];
    const own = (r) =>
      r.ids.filter((i) => !i.includes("[KEY-LIKE") && rows.filter((o) => o.ids.includes(i)).length === 1);
    // relative times tick between two looks ("2 minutes ago"): not a new row (background.js rowStable, same rule)
    const VOL =
      /\b(?:just now|right now|(?:about |almost |over |less than )?(?:a few|an?|one|\d+)\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|mos|months?|y|yrs?|years?)\s+ago)\b/gi;
    const stable = (t) => String(t || "").replace(VOL, "~");
    const same = (p, r) =>
      own(r).some((i) => (p.ids || []).includes(i)) || (p.display === r.display && stable(p.text) === stable(r.text)) ||
      (r.textIds || []).some((t) => (p.textIds || []).includes(t));
    let fresh = rows.filter((r) => !prev.some((p) => same(p, r)));
    fresh = fresh.filter((r) => !fresh.some((o) => o !== r && r.el.contains(o.el)));
    const label = String(opts.newRow.label || "").replace(/\s+/g, "");
    if (fresh.length > 1 && label) fresh = fresh.filter((r) => r.text.replace(/\s+/g, "").includes(label));
    window.__ksNewRow = fresh.length === 1 ? fresh[0].el : null;
    if (fresh.length !== 1) return { ok: false, why: `${fresh.length} new rows` };
    return { ok: true, display: fresh[0].display, text: fresh[0].text };
  }
  if (opts && opts.click) {
    // Click a button inside ONE specific row, found by (in this order) the site's own key ID, the
    // exact masked display, or rowText (our label + a few key characters, e.g. "agent-1(d3f)",
    // compared without whitespace). Refuse if that doesn't pick exactly one row. Never by position.
    const want = opts.click;
    // want.simple (2026-12-18, docs/revoke-simple.md): the row is chosen by the simple finder (src/core/rowfind.ts), not by one
    // identity that must match exactly one row. Everything after the row is chosen is unchanged.
    const simple = want.simple === true;
    const squash = (x) => String(x || "").replace(/\s+/g, "");
    // Same rule as the helper's site_id(): skip UI-state/styling/analytics attributes and key-like values.
    const NOISE =
      /^(?:data-(?:state|color|variant|size|theme|side|align|orientation|disabled|selected|checked|highlighted|active|open|statsig[\w-]*|testid|test-id|test|cy|qa|e2e[\w-]*|component|source[\w-]*|element|sentry[\w-]*|part|scope|slot|index|[\w-]*tooltip[\w-]*|tracking[\w-]*|analytics[\w-]*|radix[\w-]*)|aria-[\w-]+|class|style|role|type|tabindex)=/i;
    const idOf = (r) => {
      for (const i of r.ids) {
        if (i.includes("[KEY-LIKE") || NOISE.test(i)) continue;
        let v = i.includes("=") ? i.split("=").slice(1).join("=") : i;
        if (i.startsWith("reactKey=") && v.includes(":")) v = v.slice(v.lastIndexOf(":") + 1);
        // Component names ("TableRow", "ApiKeyName") and source file names describe the markup, not a key.
        // digits alone aren't an id, except a 6+ digit React row key: a database id (Webshare)
        if (
          /^[\w:.\-]{6,}$/.test(v) && (!/^\d+$/.test(v) || i.startsWith("reactKey=")) && !/^[A-Z][A-Za-z]+$/.test(v) &&
          !/\.(t|j)sx?$/.test(v)
        ) return v;
      }
      return "";
    };
    // A display kept before "<head>****...<tail>" was read as one mask is one of its halves. A half can fit another
    // key's row too, so as the row's identity it counts only with our key's name, whole, in that row.
    const oldForm = (shown, kept) => {
      const m = /^([A-Za-z0-9_\-]*[•*·●]{3,})(?:\.{3}|…)([A-Za-z0-9_\-]+)$/.exec(String(shown || ""));
      return !!m && (kept === m[1] || kept === "..." + m[2] || kept === "…" + m[2]);
    };
    const wholeName = (text, name) =>
      !!name && new RegExp(
        `(^|[^A-Za-z0-9_\\-])${String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_\\-]|$)`,
      ).test(String(text || ""));
    const by = want.siteKeyId
      ? "siteKeyId"
      : want.display
      ? "display"
      : want.rowText
      ? "rowText"
      : want.textId
      ? "textId"
      : null;
    if (!by && !simple) return { clicked: false, reason: "no row identity" };
    // textId (the site's key id shown only as text) never pins a row alone: our key's name must be in that row too
    if (by === "textId" && !want.name) return { clicked: false, reason: "a text id needs the key's name" };
    const matches = rows.filter((
      r,
    ) => (by === "siteKeyId" ? idOf(r) === want.siteKeyId : by === "display"
      ? r.display === want.display ||
        (oldForm(r.display, want.display) && wholeName(r.el.innerText || r.text, want.name))
      : by === "textId"
      ? (r.textIds || []).includes(want.textId)
      : squash(r.text).includes(squash(want.rowText)))
    );
    if (!simple && matches.length !== 1) return { clicked: false, reason: `${matches.length} rows match` };
    let row = matches[0];
    // A "row" that holds or sits inside another row is not one key's row (an over-wide climb).
    if (!simple && rows.some((r) => r !== row && (r.el.contains(row.el) || row.el.contains(r.el)))) {
      return { clicked: false, reason: "that row overlaps another row" };
    }
    // Every other identity the ledger knows must agree BEFORE anything is clicked (Cohere: a shared component
    // attribute once pinned the only row left, which was another key's).
    if (
      !simple && want.expectDisplay && row.display !== want.expectDisplay && !oldForm(row.display, want.expectDisplay)
    ) {
      return { clicked: false, reason: "the matched row shows a different masked key" };
    }
    if (!simple && want.expectRowText && !squash(row.text).includes(squash(want.expectRowText))) {
      return { clicked: false, reason: "the matched row doesn't show our row text" };
    }
    if (
      !simple && by === "siteKeyId" &&
      rows.filter((r) => r.ids.some((x) => x.endsWith("=" + want.siteKeyId))).length !== 1
    ) {
      return { clicked: false, reason: "the site key ID isn't unique to one row" };
    }
    // The key's name on the site: if another row shows it and ours doesn't, we're on the wrong row.
    const leafName = (el) => {
      for (const n of el.querySelectorAll("*")) {
        if (n.children.length || n.closest("button, [role=button], a")) continue;
        const t = (n.textContent || "").replace(/\s+/g, " ").trim();
        if (
          t.length >= 2 && t.length <= 80 && !masks(t).length && !(t.match(KEY_RE) || []).length && !siteKeyed(t) &&
          /[A-Za-z]/.test(t)
        ) return t;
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
    // Is our name whole, as text? Letters and digits of any script, marks, any dash, `_` and invisible format
    // characters continue a name, as do `.:/@+~` before a letter or digit and a truncating ellipsis. One occurrence
    // inside a longer name refuses the text. Only for deciding that a row IS our key's, never that our key is gone.
    const nameWhole = (text, name) => {
      const t = String(text || "");
      const NAME_CHAR = /[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]/u;
      let seen = false;
      for (let i = t.indexOf(name); i >= 0; i = t.indexOf(name, i + 1)) {
        const before = [...t.slice(Math.max(0, i - 4), i)];
        const after = t.slice(i + name.length, i + name.length + 4);
        const b = before[before.length - 1] || "";
        if (b && NAME_CHAR.test(b)) return false;
        if (/[.:/@+~]/.test(b) && /[\p{L}\p{N}]/u.test(before[before.length - 2] || "")) return false;
        const a = [...after][0] || "";
        if (a && NAME_CHAR.test(a)) return false;
        if (/^(?:[.:/@+~]+[\p{L}\p{N}]|…|\.\.)/u.test(after)) return false;
        seen = true;
      }
      return seen;
    };
    // ...and as the row DRAWS it. innerText says nothing of that: two flex children that touch read as two words. A
    // letter, digit, dash or `_` drawn against the name on the same line, a dash, `_` or `.` drawn after a gap, or an
    // invisible format character next to it, makes it part of a longer name. No drawn copy, or an error, is not whole.
    const drawnWhole = (el, name) => {
      try {
        let text = "";
        const at = [];
        const w = document.createTreeWalker(el, 4); // NodeFilter.SHOW_TEXT
        for (let t = w.nextNode(); t; t = w.nextNode()) {
          const v = t.textContent || "";
          for (let i = 0; i < v.length; i++) at.push([t, i]);
          text += v;
        }
        const box = (i) => {
          const r = document.createRange();
          r.setStart(at[i][0], at[i][1]);
          r.setEnd(at[i][0], at[i][1] + 1);
          return Array.from(r.getClientRects()).find((x) => x.width > 0 && x.height > 0) || null;
        };
        const joins = (i, step, edge) => {
          for (let j = i; j >= 0 && j < text.length; j += step) {
            const c = text[j];
            if (/\p{Cf}/u.test(c)) return true;
            const b = box(j);
            if (!b) continue; // collapsed or hidden: not drawn, look further
            if (/\s/.test(c)) return false;
            if (!(b.top < edge.bottom && edge.top < b.bottom)) return false; // another line
            if ((step > 0 ? b.left - edge.right : edge.left - b.right) >= 3) return /[\p{Pd}_.]/u.test(c);
            if (/[.:/@+~…]/.test(c)) { // ".bak" continues a name; a full stop after it doesn't
              const k = j + step, nb = k >= 0 && k < text.length ? box(k) : null;
              return c === "…" ||
                (!!nb && /[\p{L}\p{N}.]/u.test(text[k]) && nb.top < b.bottom && b.top < nb.bottom &&
                  (step > 0 ? nb.left - b.right : b.left - nb.right) < 3);
            }
            return /[\p{L}\p{N}\p{M}\p{Pd}_]/u.test(c);
          }
          return false;
        };
        let seen = false;
        for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
          const first = box(i), last = box(i + name.length - 1);
          if (!first || !last) continue; // a copy of the name that is not drawn
          if (joins(i - 1, -1, first) || joins(i + name.length, 1, last)) return false;
          seen = true;
        }
        return seen;
      } catch (_) {
        return false;
      }
    };
    const showsOurs = (r) =>
      has(r.el.innerText || r.text, want.name) && nameWhole(r.el.innerText || r.text, want.name) &&
      drawnWhole(r.el, want.name);
    const LONGER = { clicked: false, reason: "the matched row shows a longer name than our key's" };
    // row text is a substring match: once ours is gone, "name" is found in "name-2". Our name must be there whole, as
    // text and as drawn. So must it where the row text we expect holds our name, and where only half a mask matched.
    if (!simple && want.name && !showsOurs(row)) {
      const named = (t) => !!t && squash(t).includes(squash(want.name));
      if (
        (by === "rowText" && named(want.rowText)) || named(want.expectRowText) ||
        (by === "display" && row.display !== want.display)
      ) return LONGER;
    }
    // (our row by the strict rule, the other rows by the loose one: both ways can only refuse more)
    if (
      !simple && want.name && !showsOurs(row) &&
      rows.some((r) => r !== row && has(r.el.innerText || r.text, want.name))
    ) {
      return { clicked: false, reason: "another row shows our key's name" };
    }
    if (
      !simple && by === "textId" &&
      (!showsOurs(row) ||
        rows.some((r) => r !== row && has(r.el.innerText || r.text, want.name)))
    ) {
      return { clicked: false, reason: "the row with that id doesn't show our key's name (alone)" };
    }
    // ---- the simple finder (docs/revoke-simple.md): the tools in order, the first that points at one row wins; ties are
    // listed; an unsure best row asks once (want.sure answers it); nothing found on a drawn list = already gone.
    let foundBy = null;
    {
      const { data, ev } = finderRows();
      const dec = RF.decide(ev, finderKnown(want));
      const wordsAt = (i) => wordsOf(data[i] ? data[i].text : "");
      if (dec.action === "none") {
        const btn = String(Array.isArray(want.text) ? want.text[0] : want.text || "").replace(/\s+/g, " ").trim()
          .toLowerCase();
        const drawn = data.filter((r) =>
          want.selector
            ? (() => {
              try {
                return !!r.el.querySelector(want.selector);
              } catch (_) {
                return false;
              }
            })()
            : !!btn && [...(r.buttons || []), ...(r.hiddenButtons || [])].some((b) => b.toLowerCase().includes(btn))
        ).length;
        return {
          clicked: false,
          none: true,
          rows: data.length,
          drawn,
          masked: data.some((r) => /\[KEY/.test(r.text)),
          reason: "no row looks like our key",
        };
      }
      if (dec.action === "tie") {
        return {
          clicked: false,
          tie: true,
          candidates: dec.candidates.map((c) => wordsAt(c.index)),
          reason: "several rows match equally well",
        };
      }
      const rep = { tools: dec.pick.tools, by: dec.pick.by, score: dec.pick.score, clear: dec.clear };
      if (!dec.clear && want.sure !== true) {
        return {
          clicked: false,
          ask: true,
          found: { ...rep, confirmed: "none" },
          reason: "the best row is a low-probability match",
        };
      }
      row = data[dec.pick.index];
      foundBy = dec.pick.by;
      row.found = { ...rep, confirmed: dec.clear ? "none" : "flag" };
    }
    // want.dry (the Playwright revoke): every check above has passed; mark that one row and click nothing.
    if (want.dry) {
      for (const old of document.querySelectorAll("[data-ks-pinned]")) old.removeAttribute("data-ks-pinned");
      row.el.setAttribute("data-ks-pinned", "");
      // want.tagRows (a multi-page or panel revoke, src/core/revoke_hops.ts): every row read is marked data-ks-row=<n>, as
      // the Playwright runner's readRows does, so the panel finder and the "about our key" check know the other rows.
      // Their words (key-like text already masked) come back for that check alone, in memory.
      if (want.tagRows) {
        for (const old of document.querySelectorAll("[data-ks-row]")) old.removeAttribute("data-ks-row");
        rows.forEach((x, i) => x.el.setAttribute("data-ks-row", String(i)));
        return {
          clicked: false,
          pinned: true,
          n: rows.indexOf(row),
          rows: rows.map((x, i) => ({ n: i, text: x.text, display: x.display || null })),
          by: simple ? foundBy : by,
          display: row.display,
          ...(simple ? { found: row.found } : {}),
        };
      }
      return {
        clicked: false,
        pinned: true,
        by: simple ? foundBy : by,
        display: row.display,
        ...(simple ? { found: row.found } : {}),
      };
    }
    const norm = (x) => (x || "").replace(/\s+/g, " ").trim().toLowerCase();
    const alts = (Array.isArray(want.text) ? want.text : [want.text]).map(norm).filter(Boolean);
    const label = (b) => norm(b.innerText || b.getAttribute("aria-label") || b.title);
    const fits = (b) => alts.includes(label(b)) || alts.some((a) => label(b).includes(a));
    // Row-scoped query that also sees open shadow roots inside the row (Clerk/Voyage mount row
    // controls behind them; the plain query finds nothing). Self-contained: runs injected.
    const deepAll = (root, sel) => {
      let out = [];
      try {
        out = [...root.querySelectorAll(sel)];
      } catch (_) {
        return [];
      }
      const walk = (r) => {
        let all = [];
        try {
          all = r.querySelectorAll("*");
        } catch (_) {
          return;
        }
        for (const el of all) {
          if (el.shadowRoot) {
            try {
              out.push(...el.shadowRoot.querySelectorAll(sel));
            } catch (_) {}
            walk(el.shadowRoot);
          }
        }
      };
      walk(root);
      return out;
    };
    let btn = null;
    // Compact element description for refusal messages; attribute values are masked like row ids.
    const desc = (el) =>
      `<${el.tagName.toLowerCase()}${
        [...el.attributes].slice(0, 4).map((a) => ` ${a.name}=${(a.value || "").replace(KEY_RE, "[KEY]")}`).join("")
      }>`;
    // Hover-gated controls (replicate's trash icon) must be conjured before any scan below: one hover
    // pass + beat, then both branches search a settled row.
    hoverRow(row.el);
    await new Promise((r) => setTimeout(r, 400));
    // the row we chose must still be on the page (a list that redrew is not pressed blind)
    if (simple && !row.el.isConnected) {
      return { clicked: false, reason: "the list changed before the click; nothing was pressed" };
    }
    if (want.selector) {
      // An icon-only control (no text, no aria-label): a CSS selector evaluated inside this row only.
      const els = deepAll(row.el, want.selector);
      if (!els.length) {
        // Say what the row actually has, so the recipe can be fixed from one run (see voyage's trigger).
        const cand = deepAll(row.el, "button, [role=button], [aria-haspopup], [aria-expanded]");
        return {
          clicked: false,
          reason: `bad rowButtonSelector (0 matched); the row has: ${cand.map(desc).join(" ") || "no controls"}`,
        };
      }
      if (els.length !== 1) {
        return {
          clicked: false,
          reason: `${els.length} match rowButtonSelector in that row: ${els.slice(0, 4).map(desc).join(" ")}`,
        };
      }
      if (alts.length && !fits(els[0])) {
        return { clicked: false, reason: "rowButtonSelector element doesn't carry the rowButton label" };
      }
      btn = els[0];
    } else {
      if (!alts.length) return { clicked: false, reason: "no rowButton label" };
      // [aria-haspopup]: some rows' overflow trigger is a plain element with a menu aria-label but no
      // button role (Anthropic 2026 console: <div aria-haspopup="menu" aria-label="More actions for <name>">).
      // [onclick]: icon controls that are bare clickable elements (replicate's hover trash).
      const btns = deepAll(row.el, "button, a, [role=button], [aria-haspopup], [onclick]");
      let tier = btns.filter((b) => alts.includes(label(b)));
      if (!tier.length) tier = btns.filter((b) => alts.some((a) => label(b).includes(a)));
      // Icon-only buttons whose innerText is an icon-font glyph (Anthropic's "" overflow): the glyph
      // shadows the aria-label in label(), so match on the aria-label/title when text found nothing.
      if (!tier.length) {
        const al = (b) => norm(b.getAttribute("aria-label") || b.title);
        tier = btns.filter((b) =>
          alts.some((x) => {
            const l = al(b);
            return l && (alts.includes(l) || l.includes(x));
          })
        );
      }
      tier = tier.filter((b) => !tier.some((o) => o !== b && o.contains(b)));
      // A responsive page draws the same control twice, one copy at zero size for the other layout (AgentMail's Delete):
      // a copy nobody can see is not a second choice. Still exactly one of the drawn ones, or nothing is clicked.
      if (tier.length > 1) {
        const drawn = tier.filter(visible);
        if (drawn.length === 1) tier = drawn;
      }
      if (tier.length > 1) return { clicked: false, reason: `${tier.length} matching buttons in that row` };
      btn = tier[0] || null;
    }
    if (!btn) return { clicked: false, reason: "no matching button in that row" };
    if (want.pageLink) {
      // revoke.mode "page" (engine 12): the row's control is a link to a page with one confirm button. Nothing is
      // clicked here: the link's OWN href (never one we build) goes back to the caller, which checks the recipe's
      // domains (background.js: onDomain), opens it and runs revokePage there. https only, no credentials, no fragment
      // (the path is what names the key), and the control must be an <a> of that one row.
      if (!btn.matches("a[href]") || !row.el.contains(btn)) {
        return { clicked: false, reason: "the row's control is not a link" };
      }
      let u = null;
      try {
        u = new URL(btn.getAttribute("href"), location.href);
      } catch (_) {
        u = null;
      }
      if (!u || u.protocol !== "https:" || u.username || u.password) {
        return { clicked: false, reason: "the row's link isn't a plain https address" };
      }
      return {
        clicked: true,
        pageLink: u.origin + u.pathname + u.search,
        by,
        ...(simple ? { found: row.found } : {}),
        display: row.display,
        rowText: by === "rowText" ? want.rowText : null,
        rowId: idOf(row) || null,
        rowName: leafName(row.el),
        others: rows.filter((r) => r !== row).map((r) => ({ display: r.display, name: leafName(r.el) })),
      };
    }
    // Context for revokeStep: our row, its name and display, every other row's name/display, the dialogs and
    // menus already open (so the confirmation this click opens is told apart from anything stale).
    // (the menu containers UI kits draw: kept the same as revokeStep's MENU_SEL)
    const DSEL =
      '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-popconfirm, .ant-popover, .ant-modal-confirm, [role=menu], [role=listbox], .r8-dialog, ' +
      "[data-radix-popper-content-wrapper], .ant-dropdown, [class*=dropdown-menu], [class*=DropdownMenu], [class*=dropdown__menu], [class*=dropdown-content]";
    window.__ksRevoke = {
      row: row.el,
      trigger: btn,
      display: row.display,
      name: want.name || leafName(row.el),
      rowName: leafName(row.el),
      others: rows.filter((r) => r !== row).map((r) => ({ display: r.display, name: leafName(r.el) })),
      // Pre-click dialogs/menus WITH their visibility: replicate pre-renders every row's confirm dialog
      // hidden and UNHIDES the same node on click — a pre-existing node isn't stale if it was hidden
      // before our click (that's the one that opened).
      pre: [...document.querySelectorAll(DSEL)].map((d) => ({ d, was: !!visible(d) })),
      // <body>'s own children before the click: a kit that renders its menu into a portal it appends to <body> (Ant
      // Design, Arco, Kimi's console) opens a NEW one, or shows one it had hidden (revokeStep's portal scope)
      preBody: document.body ? [...document.body.children].map((d) => ({ d, was: !!visible(d) })) : [],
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
      // The pointer arrives first (over/enter), as a real one does: a hover-trigger row menu (Ant Design's default;
      // Kimi's "Actions", 2026-12-08) opens on mouseenter and ignores the click.
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 0 };
      const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const p = { pointerId: 1, pointerType: "mouse", isPrimary: true };
      btn.dispatchEvent(new P("pointerover", { ...o, ...p }));
      btn.dispatchEvent(new P("pointerenter", { ...o, ...p, bubbles: false }));
      btn.dispatchEvent(new MouseEvent("mouseover", o));
      btn.dispatchEvent(new MouseEvent("mouseenter", { ...o, bubbles: false }));
      btn.click();
      // A row MENU (the recipe has a menuItem) that neither the hover nor the click opened: the press a mouse makes,
      // once (kits that open on pointerdown/mousedown and have no aria-haspopup). Never for a plain row button: that
      // one acts on its click, and a second gesture could act twice.
      if (want.menu) {
        const menuOpen = () =>
          [...document.querySelectorAll(DSEL)].some((d) =>
            visible(d) && !window.__ksRevoke.pre.some((x) => x.d === d && x.was)
          ) ||
          (document.body ? [...document.body.children] : []).some((d) =>
            visible(d) && !window.__ksRevoke.preBody.some((x) => x.d === d && x.was)
          );
        await new Promise((r) => setTimeout(r, 400));
        if (!menuOpen() && btn.isConnected) {
          btn.dispatchEvent(new P("pointerdown", { ...o, ...p, buttons: 1 }));
          btn.dispatchEvent(new MouseEvent("mousedown", { ...o, buttons: 1 }));
          btn.dispatchEvent(new P("pointerup", { ...o, ...p }));
          btn.dispatchEvent(new MouseEvent("mouseup", o));
        }
      }
    }
    // Did the trigger's dialog actually open? Diagnoses a confirm step that finds nothing: expanded=false
    // means the synthetic click never opened it (trust-gated library); expanded=true means it opened but
    // the confirm step couldn't see it (stale ctx.pre filter, portal role mismatch, …).
    await new Promise((r) => setTimeout(r, 400));
    const openBoxes = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .r8-dialog';
    window.__ksAutoConfirm = null;
    return {
      clicked: true,
      by,
      ...(simple ? { found: row.found } : {}),
      display: row.display,
      rowText: by === "rowText" ? want.rowText : null,
      armed: {
        expanded: trig ? trig.getAttribute("aria-expanded") : null,
        open: [...document.querySelectorAll(openBoxes)].filter(visible).length,
        openAll: document.querySelectorAll(openBoxes).length,
      },
      hooked: !!window.__ksDialogs,
      dialogs: (window.__ksDialogs || []).slice(seen),
    };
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
async function revokeStep(a) {
  try { // self-contained wrapper (no module refs inside): an error in the page must
    // come back as data — executeScript can lose a thrown error's message in transit (HF live, 2026-12-06).
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const norm = (x) => (x || "").replace(/\s+/g, " ").trim().toLowerCase();
    const MASK_RE =
      /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}(?:\.{3}|…)?[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;
    const KEY_RE =
      /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
    const masks = (x) =>
      (String(x || "").match(MASK_RE) || []).map((m) => m.replace(/\s*(?:key\s+)?ending\s+in\s*/i, ""));
    const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
    const ctx = window.__ksRevoke;
    if (!ctx || !ctx.pre) return { ok: false, refuse: true, why: "no row was clicked first" };
    // Each step is pressed once (CLAUDE.md "pressed once, never retried"): a step that already pressed is never pressed
    // again, whatever the caller does (security review 2026-12-21 H1). The background stops calling too.
    ctx.pressed = ctx.pressed || {};
    if (ctx.pressed[a.kind]) return { ok: true, again: true, dialogs: [] };
    const alts = (Array.isArray(a.text) ? a.text : [a.text]).map(norm).filter(Boolean);
    if (!alts.length) return { ok: false, refuse: true, why: "no label" };
    const label = (b) => norm(b.innerText || b.value || b.getAttribute("aria-label") || b.title);
    // a control whose own words revoke more than one key ("Revoke all", "Delete all tokens") is never pressed: the
    // pattern is patterns.ts revokesMany's, passed in (this function runs alone in the page), as Playwright's pressRevokesMany
    let BULK = null;
    try { BULK = typeof a.bulk === "string" && a.bulk ? new RegExp(a.bulk, "iu") : null; } catch (_) { BULK = null; }
    const many = (b) => {
      if (!BULK) return false;
      const ws = [b.innerText, b.value, b.getAttribute && b.getAttribute("aria-label"), b.title];
      return ws.some((w) => w && BULK.test(String(w).normalize("NFKC").replace(/\s+/g, " ").trim()));
    };
    // The one trusted click's point (security review 2026-12-21 H2), as the sign-in click's trustedTarget: scrolled into
    // view, a real size, and the element at that point is the control or inside it. Anything else: no point at all.
    const trustPoint = (el) => {
      try { el.scrollIntoView({ block: "center", inline: "center" }); } catch (_) {}
      try {
        const r = el.getBoundingClientRect();
        if (!r || r.width < 4 || r.height < 4) return null;
        const at = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        const hit = typeof document.elementFromPoint === "function" ? document.elementFromPoint(at.x, at.y) : null;
        if (!hit || !(hit === el || el.contains(hit))) return null;
        for (const o of document.querySelectorAll("[data-ks-trust]")) o.removeAttribute("data-ks-trust");
        el.setAttribute("data-ks-trust", "1"); // the background looks again at this point, from the isolated world
        return at;
      } catch (_) {
        return null;
      }
    };
    const best = (cands) => {
      let t = cands.filter((b) => alts.includes(label(b)));
      if (!t.length) t = cands.filter((b) => alts.some((x) => label(b).includes(x)));
      return t.filter((b) => !t.some((o) => o !== b && o.contains(b)));
    };
    // .r8-dialog: replicate's dialog carries no dialog role at all — class-only (learned live 2026-12-06).
    const BOX =
      '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-popconfirm, .ant-popover, .ant-modal-confirm, .r8-dialog';
    const fresh = (sel) => {
      const was = new Map((ctx.pre || []).filter((x) => x.d && x.d.isConnected).map((x) => [x.d, x.was]));
      const open = [...document.querySelectorAll(sel)].filter((d) => {
        if (!visible(d) || CONSENT_TXT.test(d.innerText || "")) return false;
        const p = was.get(d);
        return p === undefined ? true : !p; // new node, or a pre-existing node hidden before our click
      });
      return open.filter((d) => !open.some((o) => o !== d && o.contains(d)));
    };
    // opened (the menu step only): what counts as "this click opened something". Default (the confirm click, unchanged):
    // any fresh dialog/menu, i.e. one that wasn't open before the row click.
    const click = async (el, opened) => {
      const seen = (window.__ksDialogs || []).length;
      if (a.autoConfirm != null) window.__ksAutoConfirm = a.autoConfirm;
      ctx.pressed[a.kind] = true; // from here on this step never presses again
      const item = el.closest('[role="menuitem"], [role="option"], [role="menuitemradio"], [role="menuitemcheckbox"]');
      const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1 };
      const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const p = { pointerId: 1, pointerType: "mouse", isPrimary: true };
      const at = (() => {
        try {
          const r = el.getBoundingClientRect();
          return { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
        } catch (_) {
          return {};
        }
      })();
      const settle = (ms) => new Promise((r) => setTimeout(r, ms));
      const effected = () =>
        !el.isConnected || !visible(el) ||
        (window.__ksDialogs || []).length > seen ||
        (opened ? opened() : !!fresh(BOX + ", [role=menu], [role=listbox]").length);
      const done = (extra) => {
        window.__ksAutoConfirm = null;
        return { ok: true, dialogs: (window.__ksDialogs || []).slice(seen), ...(extra || {}) };
      };
      if (a.kind !== "menu") {
        // The confirm: ONE press, the events a real mouse makes (pointer and mouse down/up, then the click), and never
        // another, scripted or trusted (security review 2026-12-21 H1: a confirm that stays enabled while its request
        // is in flight looked "not effected" and was pressed again, then trusted-clicked). Whether it worked is the
        // gone-check's to say, not a guess here.
        el.dispatchEvent(new P("pointermove", { ...o, ...at, ...p, buttons: 0 }));
        el.dispatchEvent(new P("pointerdown", { ...o, ...at, ...p }));
        el.dispatchEvent(new MouseEvent("mousedown", { ...o, ...at }));
        el.dispatchEvent(new P("pointerup", { ...o, ...at, ...p, buttons: 0 }));
        el.dispatchEvent(new MouseEvent("mouseup", { ...o, ...at, buttons: 0 }));
        el.click();
        await settle(350);
        return done(effected() ? null : { uncertain: true });
      }
      // The menu item: in-menu treatment is decided by ESCALATION, not by role, and the next gesture comes only when
      // the previous one visibly did nothing (the menu still open, nothing opened, the row unchanged): 1) bare
      // click() — HF acts on it while a synthetic pointer sequence closes its menu without acting (live 2026-12-06);
      // 2) the pointer sequence — Radix/Headless kits gate on real pointerdown/up and ignore bare clicks. A gesture
      // the page ignored pressed nothing.
      el.click();
      await settle(350);
      if (effected()) return done();
      if (item) {
        // In-menu items: every event at (0,0), no leading pointermove — a pointer that "teleports" to the
        // item's centre is one Radix menus ignore, and the move reads as a drag-away (Fireworks "Delete").
        item.dispatchEvent(new P("pointerdown", { ...o, ...p }));
        item.dispatchEvent(new MouseEvent("mousedown", o));
        item.dispatchEvent(new P("pointerup", { ...o, buttons: 0, ...p }));
        item.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 }));
      } else {
        el.dispatchEvent(new P("pointermove", { ...o, ...at, ...p, buttons: 0 }));
        el.dispatchEvent(new P("pointerdown", { ...o, ...at, ...p }));
        el.dispatchEvent(new MouseEvent("mousedown", { ...o, ...at }));
        el.dispatchEvent(new P("pointerup", { ...o, ...at, ...p, buttons: 0 }));
        el.dispatchEvent(new MouseEvent("mouseup", { ...o, ...at, buttons: 0 }));
      }
      await settle(350);
      if (effected()) return done();
      // Every synthetic gesture was a no-op: some kits gate on isTrusted (HF's Token actions menu, live 2026-12-06).
      // Hand back a VERIFIED point for the background's one trusted click (CDP input), and nothing after it: the
      // background never calls this step again. A point that is not this item (covered, off screen, too small): refused.
      window.__ksAutoConfirm = null;
      const c2 = trustPoint(el);
      return c2
        ? { ok: false, needTrusted: c2, why: "found the target but no synthetic gesture had an effect" }
        : { ok: false, refuse: true, code: "trusted-click-covered", why: "the menu item is not what is under its own point (trusted-click-covered); it was not clicked again" };
    };
    // A dialog that shows a key that is not ours (another row's name or mask, a key not ours, a quoted name not ours)
    // is never pressed in: the confirm step and the menu step (a menu item inside a dialog) both ask this first.
    const notOurs = (box) => {
      const text = String(box.innerText || "");
      const has = (hay, needle) => {
        if (!needle) return false;
        for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
          const b = hay[i - 1] || " ", c = hay[i + needle.length] || " ";
          if (!/[A-Za-z0-9_\-]/.test(b) && !/[A-Za-z0-9_\-]/.test(c)) return true;
        }
        return false;
      };
      const nameWhole = (t, name) => { // as listKeyRows' nameWhole: "ours.bak" doesn't name "ours"
        for (let i = t.indexOf(name); i >= 0; i = t.indexOf(name, i + 1)) {
          const b = t.slice(Math.max(0, i - 4), i), rest = t.slice(i + name.length, i + name.length + 4);
          if (/(?:[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]|[\p{L}\p{N}][.:/@+~])$/u.test(b)) return false;
          if (/^(?:[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]|[.:/@+~]+[\p{L}\p{N}]|…|\.\.)/u.test(rest)) return false;
        }
        return true;
      };
      const ourNames = [a.name, ctx.name, ctx.rowName].filter(Boolean);
      const shownMasks = masks(text);
      const shownKeys = text.match(KEY_RE) || [];
      const tail = (m) => String(m || "").replace(/^.*[•*·●.…]/, "");
      const oursMask = (m) =>
        !!ctx.display && (m === ctx.display || (tail(m).length >= 3 && tail(m) === tail(ctx.display)));
      for (const o of ctx.others || []) {
        const otherName = o.name && !ourNames.some((n) => n === o.name || has(n, o.name)) && has(text, o.name);
        const otherMask = o.display && o.display !== ctx.display &&
          shownMasks.some((m) =>
            m === o.display || (tail(m).length >= 3 && tail(m) === tail(o.display) && !oursMask(m))
          );
        if (otherName || otherMask) return { ok: false, refuse: true, why: "the confirm dialog names another key" };
      }
      const namesOurs = ourNames.some((n) => has(text, n) && nameWhole(text, n)) || shownMasks.some(oursMask);
      if ((shownMasks.length || shownKeys.length) && !namesOurs) {
        return { ok: false, refuse: true, why: "the confirm dialog shows a key that isn't ours" };
      }
      // a quoted or emphasised name-like token (keystand-x-1, prod_key) that isn't ours
      const emph = [...box.querySelectorAll("strong, b, code, em, kbd, q")].map((e) => (e.textContent || "").trim());
      const quoted = [...text.matchAll(/["“'‘]([^"”'’\n]{2,80})["”'’]/g)].map((m) => m[1].trim());
      const nameLike = [...emph, ...quoted].filter((t) =>
        /^[\w.@-]{2,80}$/.test(t) && /[-_\d]/.test(t) && !masks(t).length
      );
      if (nameLike.length && !namesOurs && !nameLike.some((t) => ourNames.includes(t))) {
        return { ok: false, refuse: true, why: "the confirm dialog names a key that isn't ours" };
      }
          return null;
    };
    const ITEMS = "[role=menuitem], [role=option], [role=menuitemradio], button, a, [role=button], li";
    // Inside a menu the row button opened (never in the row itself): the items UI kits draw without a control role too
    // (Ant Design li.ant-dropdown-menu-item, Radix [data-radix-collection-item], a roleless div.x-dropdown-menu-item).
    const MENU_ITEMS = ITEMS +
      ", .ant-dropdown-menu-item, [data-radix-collection-item], [class*=menu-item], [class*=menuitem], [class*=MenuItem], " +
      "[class*=dropdown-item], [class*=dropdown-option], [class*=menu-option], [tabindex], div, span";
    // The menu containers UI kits draw (kept the same as listKeyRows' DSEL)
    const MENU_SEL =
      "[role=menu], [role=listbox], [data-radix-popper-content-wrapper], .ant-dropdown, [class*=dropdown-menu], [class*=DropdownMenu], " +
      "[class*=dropdown__menu], [class*=dropdown-content]";
    if (a.kind === "menu") {
      let scopes = [];
      const id = ctx.trigger && ctx.trigger.getAttribute && ctx.trigger.getAttribute("aria-controls");
      if (id) {
        const m = document.querySelector(`[id="${id.replace(/"/g, "")}"]`);
        if (m && visible(m)) scopes = [m];
      }
      // (an item whose class merely contains "dropdown-menu", e.g. x-dropdown-menu-item, is not a menu of its own)
      if (!scopes.length) {
        scopes = fresh(MENU_SEL + ", " + BOX).filter((d) =>
          !/(menu|dropdown)[-_]*(item|option)/i.test(String(d.className || ""))
        );
      }
      // A portal the click appended to <body> (or showed again): the newest open menu, when it has no role or kit class
      // we know (Kimi's console, 2026-12-08). Only one that holds the item's label counts; two of them is a refusal.
      if (!scopes.length && Array.isArray(ctx.preBody) && document.body) {
        const was = new Map(ctx.preBody.filter((x) => x.d && x.d.isConnected).map((x) => [x.d, x.was]));
        scopes = [...document.body.children].filter((d) => {
          if (!visible(d) || was.get(d) === true || CONSENT_TXT.test(d.innerText || "")) return false;
          if (/^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE)$/i.test(d.tagName)) return false;
          return best([...d.querySelectorAll(MENU_ITEMS)].filter(visible)).length > 0;
        });
      }
      const inRow = !scopes.length && ctx.row.isConnected;
      if (inRow) scopes = [ctx.row];
      if (scopes.length > 1) return { ok: false, refuse: true, why: `${scopes.length} menus opened` };
      if (!scopes.length) return { ok: false, why: "no menu opened" };
      const t = best([...scopes[0].querySelectorAll(inRow ? ITEMS : MENU_ITEMS)].filter(visible));
      if (t.length > 1) return { ok: false, refuse: true, why: `${t.length} menu items match` };
      if (!t.length) return { ok: false, why: "menu item not found" };
      if (many(t[0])) return { ok: false, refuse: true, why: "the menu item revokes more than one key; it was not pressed" };
      // a menu item found inside a dialog (the row button opened a dialog, not a menu) is pressed only under the
      // confirm's own check: the dialog must not name another key (security review 2026-12-21 H1)
      const inBox = (() => { try { return scopes[0] !== ctx.row && (scopes[0].matches(BOX) || !!scopes[0].closest(BOX)); } catch (_) { return false; } })();
      if (inBox) {
        const no = notOurs(scopes[0]);
        if (no) return no;
      }
      // The item's effect is judged against what was open BEFORE the item click: the menu the row button opened is
      // itself "fresh", so counting it made a no-op first click look like it worked, and an item that acts only on
      // pointerup never got the pointer sequence (the revoke then failed safely; click lab 2026-12-07). Effect = the
      // item went away (base check), a native dialog, a dialog/menu that wasn't open before this click, the menu
      // closed, or the row went away or changed. This decides escalation of the MENU ITEM only; the confirm click
      // below keeps its own rules (pressed once, inside the one dialog that opened).
      const scope = scopes[0];
      const MENUS = BOX + ", [role=menu], [role=listbox]";
      const openBefore = new Set(fresh(MENUS));
      const rowBefore = ctx.row.isConnected ? String(ctx.row.innerText || "") : null;
      const opened = () =>
        fresh(MENUS).some((d) => !openBefore.has(d)) ||
        (scope !== ctx.row && (!scope.isConnected || !visible(scope))) ||
        (rowBefore != null && (!ctx.row.isConnected || String(ctx.row.innerText || "") !== rowBefore));
      const r = await click(t[0], opened);
      ctx.pre = (ctx.pre || []).filter((x) => x.d.isConnected); // the menu closes; whatever opens next is the confirmation
      for (const d of fresh("[role=menu], [role=listbox], [data-radix-popper-content-wrapper], .ant-dropdown")) {
        ctx.pre.push({ d, was: true });
      }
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
      const no = notOurs(box);
      if (no) return no;
    }
    if (a.typeValue != null) {
      const fields = [...box.querySelectorAll("input:not([type]), input[type=text], input[type=search], textarea")]
        .filter((el) => visible(el) && !el.disabled);
      if (fields.length !== 1) {
        return { ok: false, refuse: fields.length > 1, why: `${fields.length} text fields in the confirm dialog` };
      }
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
    const t = best(
      [...box.querySelectorAll("button, [role=button], input[type=submit], a")].filter((b) =>
        visible(b) && b !== ctx.trigger && !b.contains(ctx.trigger)
      ),
    );
    if (t.length > 1) return { ok: false, refuse: true, why: `${t.length} confirm buttons match` };
    if (!t.length) { // name the dialog's actual buttons so the recipe can be fixed from one run
      // maskKeys is module-scope; this function runs ALONE in the page MAIN world. Referencing it here threw
      // ReferenceError inside the page and the injection lost its result entirely (HF live, 2026-12-06) —
      // so this branch carries its own local masker.
      const mk = (s) => String(s || "").replace(/[A-Za-z0-9_\-]{16,}/g, (k) => k.slice(0, 4) + "…");
      const all = [...box.querySelectorAll("button, [role=button], input[type=submit], a")].filter((b) =>
        visible(b) && b !== ctx.trigger && !b.contains(ctx.trigger)
      );
      return {
        ok: false,
        why: `confirm button not found in the dialog; it has: ${
          all.map((b) => `"${mk(norm(label(b))) || "(unlabeled)"}"`).join(", ") || "no buttons"
        }`,
      };
    }
    if (t[0].disabled || t[0].hasAttribute("disabled") || t[0].getAttribute("aria-disabled") === "true") {
      return { ok: false, why: "confirm button disabled" };
    }
    if (many(t[0])) return { ok: false, refuse: true, why: "the confirm button revokes more than one key; nothing was confirmed" };
    return await click(t[0]);
  } catch (e) {
    return { ok: false, why: "threw-in-page: " + (e && e.message ? e.message : String(e)) };
  }
}

// revoke.mode "page" (engine 12): the confirm page a row's own link opened (listKeyRows click.pageLink). ONE attempt per
// call; the caller never calls it again after a call that clicked. a = { text (the confirm button's label or labels),
// pageText? (anchored regex: some short block of the page must match it in full), name?, rowName?, display?, others?,
// siteKeyId? (the address must carry it), keyRe? (the site's key regex), autoConfirm? }.
// Order: what the page is (pageText), whose key it is (the address carries the site key id, or the page shows our
// name or masked display; never another row's), the ONE confirm button, then one press (never a second, never trusted).
// Returns { ok: true, clicked: true, uncertain? } | { ok: false, refuse: true, why } (nothing was clicked, never retry) |
//   { ok: false, why } (nothing was clicked: the page isn't ready yet).
// Self-contained (serialised into the page); never returns page text, only fixed reasons.
async function revokePage(a) {
  try {
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const norm = (x) => (x || "").replace(/\s+/g, " ").trim().toLowerCase();
    const MASK_RE =
      /[•*·●]{3,}\s*(?:key\s+)?ending\s+in\s*[A-Za-z0-9_\-]{3,8}|[A-Za-z0-9_\-]{2,}(?:[•*·●]{3,}(?:\.{3}|…)?[A-Za-z0-9_\-]{0,8}|(?:\.{3,}|…)[A-Za-z0-9_\-]{2,8})|(?:[•*·●]{3,}|\.{3,}|…)[A-Za-z0-9_\-]{3,8}/gi;
    const KEY_RE =
      /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
    const masks = (x) =>
      (String(x || "").match(MASK_RE) || []).map((m) => m.replace(/\s*(?:key\s+)?ending\s+in\s*/i, ""));
    const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
    const settle = (ms) => new Promise((r) => setTimeout(r, ms));
    let SITE_RE = null;
    if (typeof a.keyRe === "string" && a.keyRe && a.keyRe.length <= 1200) {
      try {
        SITE_RE = new RegExp(`(?<![A-Za-z0-9_\\-])(?:${a.keyRe})(?![A-Za-z0-9_\\-])`, "g");
      } catch (_) {
        SITE_RE = null;
      }
    }
    const refuse = (why) => ({ ok: false, refuse: true, why });
    const alts = (Array.isArray(a.text) ? a.text : [a.text]).map(norm).filter(Boolean);
    if (!alts.length) return refuse("no confirm label");
    const body = document.body;
    if (!body) return { ok: false, why: "the page has no body yet" };
    const text = String(body.innerText || "");
    if (!text.trim()) return { ok: false, why: "the page is still empty" };
    const has = (hay, needle) => { // whole-token, case-sensitive
      if (!needle) return false;
      for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
        const b = hay[i - 1] || " ", c = hay[i + needle.length] || " ";
        if (!/[A-Za-z0-9_\-]/.test(b) && !/[A-Za-z0-9_\-]/.test(c)) return true;
      }
      return false;
    };
    // 1. what the page is: some short visible block says what the recipe expects, in full (anchored, like textRe)
    if (a.pageText) {
      let re = null;
      try {
        re = new RegExp(`^(?:${a.pageText})$`, "i");
      } catch (_) {
        return refuse("bad confirmPageText");
      }
      const hit = [...body.querySelectorAll("*")].slice(0, 3000).some((el) => {
        if (!visible(el)) return false;
        const t = String(el.innerText || "").replace(/\s+/g, " ").trim();
        return t.length > 0 && t.length <= 300 && re.test(t);
      });
      if (!hit) return { ok: false, why: "the page doesn't say what the recipe expects yet" };
    }
    // 2. whose key it is. The address must carry the site key id when that is the row identity; else the page must show
    // our name or our masked display. Another row's name or mask, or several different keys, refuse.
    const ourNames = [a.name, a.rowName].filter((n) => typeof n === "string" && n);
    const tail = (m) => String(m || "").replace(/^.*[•*·●.…]/, "");
    const shownMasks = masks(text);
    const oursMask = (m) => !!a.display && (m === a.display || (tail(m).length >= 3 && tail(m) === tail(a.display)));
    if (a.siteKeyId && !String(location.href).includes(String(a.siteKeyId))) {
      return refuse("the confirm page isn't this key's (its address lacks the key id)");
    }
    const posId = !!a.siteKeyId;
    const nameWhole = (t, name) => { // as listKeyRows' nameWhole: "ours.bak" doesn't name "ours"
      for (let i = t.indexOf(name); i >= 0; i = t.indexOf(name, i + 1)) {
        const b = t.slice(Math.max(0, i - 4), i), rest = t.slice(i + name.length, i + name.length + 4);
        if (/(?:[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]|[\p{L}\p{N}][.:/@+~])$/u.test(b)) return false;
        if (/^(?:[\p{L}\p{N}\p{M}\p{Cf}\p{Pd}_]|[.:/@+~]+[\p{L}\p{N}]|…|\.\.)/u.test(rest)) return false;
      }
      return true;
    };
    const posName = ourNames.some((n) => has(text, n) && nameWhole(text, n));
    const posDisplay = shownMasks.some(oursMask);
    if (!posId && !posName && !posDisplay) return refuse("the confirm page doesn't show our key");
    for (const o of a.others || []) {
      const otherName = o && o.name && !ourNames.some((n) => n === o.name || has(n, o.name)) && has(text, o.name);
      const otherMask = o && o.display && o.display !== a.display &&
        shownMasks.some((m) => m === o.display || (tail(m).length >= 3 && tail(m) === tail(o.display) && !oursMask(m)));
      if (otherName || otherMask) return refuse("the confirm page names another key");
    }
    const strange = shownMasks.filter((m) => !oursMask(m));
    const longKeys = new Set(
      (text.match(KEY_RE) || []).filter((k) =>
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)
      ),
    );
    const siteKeys = new Set(SITE_RE ? (text.match(SITE_RE) || []) : []);
    if (!posName && !posDisplay && strange.length) return refuse("the confirm page shows a key that isn't ours");
    if (siteKeys.size > 1 || longKeys.size > 1) return refuse("the confirm page shows more than one key");
    // 3. the ONE confirm control: a button (never a link), not in the page's header/nav/footer, not in a cookie banner
    const cands = [...body.querySelectorAll("button, input[type=submit], input[type=button], [role=button]")].filter(
      (b) => {
        if (!visible(b) || b.closest("nav, header, footer, [role=navigation], [role=banner]")) return false;
        const box = b.closest("[role=dialog], [role=alertdialog], dialog");
        return !(box && CONSENT_TXT.test(box.innerText || ""));
      },
    );
    const lab = (b) => norm(b.innerText || b.value || b.getAttribute("aria-label") || b.title);
    let t = cands.filter((b) => alts.includes(lab(b)));
    if (!t.length) t = cands.filter((b) => alts.some((x) => lab(b).includes(x)));
    t = t.filter((b) => !t.some((o) => o !== b && o.contains(b)));
    if (t.length > 1) return refuse(`${t.length} confirm buttons match`);
    if (!t.length) {
      const mk = (x) => String(x || "").replace(/[A-Za-z0-9_\-]{16,}/g, (k) => k.slice(0, 4) + "…");
      return {
        ok: false,
        why: `confirm button not found; the page has: ${
          cands.slice(0, 6).map((b) => `"${mk(lab(b)) || "(unlabeled)"}"`).join(", ") || "no buttons"
        }`,
      };
    }
    const btn = t[0];
    if (btn.disabled || btn.hasAttribute("disabled") || btn.getAttribute("aria-disabled") === "true") {
      return { ok: false, why: "confirm button disabled" };
    }
    // the button belongs to ONE form or dialog; a second form on the page that also holds a matching button is ambiguity
    const scope = btn.closest("form, [role=dialog], [role=alertdialog], dialog");
    if (scope) {
      const more = [...body.querySelectorAll("form, [role=dialog], [role=alertdialog], dialog")].filter((f) =>
        f !== scope && visible(f) && !f.contains(scope) && !scope.contains(f) &&
        [...f.querySelectorAll("button, input[type=submit], [role=button]")].some((b) =>
          visible(b) && alts.includes(lab(b))
        )
      );
      if (more.length) return refuse("more than one form has that button");
    }
    // 4. one press
    const before = { url: location.href, text: text.replace(/\s+/g, ""), seen: (window.__ksDialogs || []).length };
    if (a.autoConfirm != null) window.__ksAutoConfirm = a.autoConfirm;
    const effected = () =>
      !btn.isConnected || !visible(btn) || location.href !== before.url ||
      String(document.body ? document.body.innerText : "").replace(/\s+/g, "") !== before.text ||
      (window.__ksDialogs || []).length > before.seen;
    const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: 1 };
    const P = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    const p = { pointerId: 1, pointerType: "mouse", isPrimary: true };
    const at = (() => {
      try {
        const r = btn.getBoundingClientRect();
        return { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
      } catch (_) {
        return {};
      }
    })();
    // ONE press, the events a real mouse makes, then the click; never another, scripted or trusted (security review
    // 2026-12-21 H1). Whether it worked is the gone-check's to say.
    btn.dispatchEvent(new P("pointermove", { ...o, ...at, ...p, buttons: 0 }));
    btn.dispatchEvent(new P("pointerdown", { ...o, ...at, ...p }));
    btn.dispatchEvent(new MouseEvent("mousedown", { ...o, ...at }));
    btn.dispatchEvent(new P("pointerup", { ...o, ...at, ...p, buttons: 0 }));
    btn.dispatchEvent(new MouseEvent("mouseup", { ...o, ...at, buttons: 0 }));
    btn.click();
    await settle(500);
    const took = effected();
    return took ? { ok: true, clicked: true } : { ok: true, clicked: true, uncertain: true };
  } catch (e) {
    return { ok: false, why: "threw-in-page: " + (e && e.message ? e.message : String(e)) };
  }
}

// How many dialogs/confirm popovers are open and visible (modal, alertdialog, Ant Design popconfirm).
// Revoke uses it to notice a confirmation that the recipe doesn't know how to answer.
function openDialogs() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const sel =
    '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-popconfirm, .ant-modal-confirm';
  const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
  return [...document.querySelectorAll(sel)].filter((el) => visible(el) && !CONSENT_TXT.test(el.innerText || ""))
    .length;
}

// What is open right now that a click could have opened (menus, popovers, dialogs, and <body>'s own visible children,
// where UI kits put their portals): the drive click keeps the work tab shown when this grew, because many menus close
// as soon as the window loses focus (the human's tab coming back would close the menu the agent just opened). Counts
// only; self-contained (serialised into the page).
function openPopups() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const sel =
    '[role=menu], [role=listbox], [role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open], .ant-dropdown, [data-radix-popper-content-wrapper]';
  return {
    open: [...document.querySelectorAll(sel)].filter(visible).length,
    kids: document.body ? [...document.body.children].filter(visible).length : 0,
  };
}

// What layers are on the page right now, as counts and yes/no only (no page text, no URLs): a failed step's report, so
// "the control wasn't found" says whether a dialog, a cookie/consent banner, a full-screen overlay or a frame was in the
// way. Self-contained (serialised into the page); reads, never clicks. The Playwright runner and the extension use this
// one function (docs/browser-backend.md "Layers").
// --- which page is this? One classifier for the extension and the Playwright runner. -------------------------------
// urlSays: what the address alone says (background.js urlKind). "provider" (Google/GitHub/Microsoft sign-in), "login"
// (the site's own sign-in / sign-up / OAuth callback, or a separate auth host), "terms", "setup" (a new account's
// first-time pages), else "app". A sign-in word beats a first-time word (/welcome/login is a sign-in). The auth-host rule
// never applies to the recipe's own start or keys page host. Checked against tests/fixtures/page-kinds.json.
// A site's first-time pages count by a path SEGMENT anywhere in the path (/app/onboarding: ElevenLabs, AI Studio).
const SETUP_PATH =
  /(^|\/)(onboarding|welcome|getting-started|about-you|profile-setup|survey|registration|signup-questions|sign-up-questions)(\/|$)/;
const LOGIN_PATH =
  /(^|\/)(login|log-in|signin|sign-in|sign_in|signup|sign-up|sign_up|register|authenticate|sso-callback|protect-check|oauth|users\/sign_in|u\/login|__\/auth)(\/|$)/;
const TERMS_PATH = /(^|\/)(accept-tos|accept-terms|terms\/accept)(\/|$)/;
const AUTH_HOST = /^(auth|accounts?|login|sso|signin)\.|\.auth0\.com$/;
function urlSays(url, recipe = null) {
  let u;
  try {
    u = new URL(url);
  } catch (_) {
    return "app";
  }
  const host = u.hostname.toLowerCase(), path = u.pathname.toLowerCase();
  const provider = typeof signInProvider === "function" ? signInProvider(url) : u.protocol === "https:" &&
    (host === "accounts.google.com" || host === "login.microsoftonline.com" || host === "login.live.com" ||
      (host === "github.com" && (path === "/login" || path.startsWith("/login/oauth/authorize"))));
  if (provider) return "provider";
  if (LOGIN_PATH.test(path)) return "login";
  if (TERMS_PATH.test(path)) return "terms";
  if (SETUP_PATH.test(path)) return "setup";
  const own = [recipe && recipe.startUrl, recipe && recipe.keysPage].some((x) => {
    try {
      return new URL(x).hostname.toLowerCase() === host;
    } catch (_) {
      return false;
    }
  });
  if (!own && AUTH_HOST.test(host)) return "login";
  return "app";
}

// pageKindOf: the address gives a first answer, the screen (describeLayers' answer, or null when it could not be read)
// confirms or overrules it. -> provider | login | terms | onboarding | missing-field | verify-email | two-factor |
// paywall | blocked | bot-check | keys | app
function pageKindOf(url, recipe, screen) {
  const u = urlSays(url, recipe);
  const byUrl = u === "setup" ? "onboarding" : u;
  if (u === "provider" || !screen) return byUrl; // Google is Google whatever it draws
  const s = screen.page;
  // an address can't see these, and they are what stops a run
  if (["bot-check", "verify-email", "two-factor", "paywall", "blocked", "terms", "missing-field"].includes(s)) return s;
  if (s === "onboarding") return u === "login" ? "login" : "onboarding"; // "Welcome to Acme" over an email box is a sign-in
  if (s === "keys") return "keys";
  if (s === "login") return u === "app" && screen.appNav && !screen.password ? "app" : "login"; // an integration's "Continue with GitHub"
  // the screen says nothing in particular: the address stands, unless the app itself is plainly drawn
  if (screen.appNav && !screen.fields) return "app";
  return byUrl;
}

// The classifier on the page itself, for a runner that injects this whole file (Playwright): describeLayers' answer
// with `page` replaced by pageKindOf's, plus `url`, what the address alone said.
function classifyPage(recipe) {
  let screen = null;
  try {
    screen = describeLayers();
  } catch (_) { /* unreadable: the address decides */ }
  return {
    ...(screen || {}),
    page: pageKindOf(location.href, recipe || null, screen),
    url: urlSays(location.href, recipe || null),
  };
}

function describeLayers() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const DIALOG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const BANNER = /cookie|consent|gdpr|onetrust|cookiebot|truste|didomi|osano|cc-window|privacy-banner/i;
  const CONSENT_TXT = /cookie|consent|privacy (preferences|choices)|tracking technologies/i;
  const vw = innerWidth, vh = innerHeight;
  const cover = (el) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) *
      Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0)) / Math.max(1, vw * vh);
  };
  const dialogs = [...document.querySelectorAll(DIALOG)].filter(visible);
  const consentDialogs = dialogs.filter((d) => CONSENT_TXT.test(d.innerText || ""));
  const attr = (el) =>
    `${el.id || ""} ${typeof el.className === "string" ? el.className : ""} ${el.getAttribute("aria-label") || ""}`;
  let banners = 0, overlays = 0;
  for (const el of [...document.body.querySelectorAll("*")].slice(0, 4000)) {
    if (!visible(el)) continue;
    const pos = getComputedStyle(el).position;
    if (pos !== "fixed" && pos !== "sticky" && pos !== "absolute") continue;
    if (el.closest(DIALOG)) continue;
    if (BANNER.test(attr(el))) {
      banners++;
      continue;
    }
    if (pos === "fixed" && cover(el) >= 0.6 && !el.querySelector("iframe")) overlays++;
  }
  const frames = [...document.querySelectorAll("iframe")].filter(visible);
  const offFrames = frames.filter((f) => {
    try {
      return new URL(f.src, location.href).origin !== location.origin;
    } catch (_) {
      return false;
    }
  });
  const lock = (el) => !!el && getComputedStyle(el).overflow === "hidden";
  // Which page this is, from what is on screen, as ONE fixed word (never the text it was read from). An address can't
  // see a dialog over the keys page, which is what most first-time failures are. Order matters: what blocks comes first.
  const pageWord = () => {
    const shown = (sel, root = document) => [...root.querySelectorAll(sel)].filter(visible);
    const txt = (els) => els.map((e) => e.innerText || "").join(" ").replace(/\s+/g, " ").slice(0, 4000).toLowerCase();
    const open = dialogs.filter((d) => !consentDialogs.includes(d));
    const inChrome = (e) =>
      !!e.closest("nav, aside, footer, [role=navigation], [role=contentinfo]") ||
      consentDialogs.some((d) => d.contains(e));
    const heads = txt(shown("h1, h2, h3, [role=heading]").filter((e) => !inChrome(e)));
    const dlg = txt(open);
    const main = txt(shown("h1, h2, h3, [role=heading], p, label, button").filter((e) => !inChrome(e)));
    const fields = shown("input:not([type=hidden]), select, textarea").filter((e) => !inChrome(e));
    const has = (sel) => shown(sel).length > 0;
    if (/verify (that )?you are (a )?human|checking your browser|are you a robot/.test(main)) return "bot-check";
    if (
      /check your (email|inbox)|verify your email|confirm your email|we (just )?sent (you )?a(n)? (link|email|code)/
        .test(main)
    ) return "verify-email";
    if (/two[- ]factor|2-step verification|authenticator app|authentication code/.test(main) && fields.length) {
      return "two-factor";
    }
    if (
      has("input[autocomplete^='cc-']") ||
      /add (a )?(payment method|credit card|card)\b|enter your card/.test(heads + " " + dlg)
    ) return "paywall";
    if (
      /waitlist|wait list|request access|not available in your (country|region)|account (has been |is )?(suspended|disabled)/
        .test(heads + " " + dlg)
    ) return "blocked";
    if (
      /(accept|agree to)\b.{0,80}(terms|privacy policy)|(terms|privacy policy).{0,80}\b(accept|agree)/.test(
        dlg || heads,
      )
    ) return "terms";
    if (
      /(fill in|complete) (the )?(missing|remaining)|missing (fields|details|information)|complete your (profile|details)/
        .test(main) && fields.length
    ) return "missing-field";
    const signButtons = /(continue|sign in|log in|sign up) with (google|github|microsoft)/.test(
      txt(shown("button, [role=button], a")),
    );
    if (has("input[type=password]:not([autocomplete=new-password])") && /sign in|log in|continue/.test(main)) {
      return "login";
    }
    if (signButtons && !open.length) return "login";
    if (
      /welcome to |get(ting)? started|create (your|an?) (first )?(organi[sz]ation|workspace|team|project|inbox)|(select|choose) (a |your )?(region|organi[sz]ation|workspace|team)|default region|what kind of work|how (do|will) you (plan to |want to )?use|step \d+ of \d+|tell us about/
        .test(dlg + " " + heads + " " + (/step \d+ of \d+/.test(main) ? "step 1 of 2" : ""))
    ) return "onboarding";
    if (/\b(api keys?|access tokens?|api tokens?|secret keys?|personal access tokens?)\b/.test(heads)) return "keys";
    return "unknown";
  };
  // for pageKindOf: is the app itself drawn (its own navigation), and is there a form to fill in outside it?
  const appNav = [...document.querySelectorAll("nav, aside, [role=navigation]")].some((n) =>
    visible(n) && n.querySelector("a, button") && !n.closest(DIALOG)
  );
  const formFields = [...document.querySelectorAll("input:not([type=hidden]), select, textarea")].filter((e) =>
    visible(e) && !e.closest("nav, aside, footer")
  );
  let pageIs = "unknown";
  try {
    pageIs = pageWord();
  } catch (_) { /* a page that can't be read is unknown */ }
  return {
    page: pageIs,
    appNav,
    fields: formFields.length,
    password: formFields.some((e) => e.type === "password"),
    dialogs: dialogs.length - consentDialogs.length,
    modal: dialogs.some((d) => d.getAttribute("aria-modal") === "true" || d.matches("dialog[open]")),
    banners: banners + consentDialogs.length,
    overlays,
    frames: frames.length,
    offFrames: offFrames.length,
    scrollLock: lock(document.body) || lock(document.documentElement),
  };
}

// Cloudflare account ids on dash.cloudflare.com (`get cloudflare --creator` when the token creator can't list accounts):
// the account in the URL path and the account switcher's links. In-page, self-contained; reads hrefs and short link
// text only, clicks nothing. cfAccountsFrom (background side) validates.
function cfAccountLinks() {
  const ID = /^\/([0-9a-f]{32})(?:\/|$)/;
  const m = location.pathname.match(ID);
  const links = [];
  for (const a of document.querySelectorAll("a[href]")) {
    let p = "";
    try {
      const u = new URL(a.getAttribute("href"), location.href);
      if (u.hostname === location.hostname) p = u.pathname;
    } catch (_) {
      continue;
    }
    const hit = p.match(ID);
    if (hit) {
      links.push({
        id: hit[1],
        text: String(a.innerText || a.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 120),
      });
    }
    if (links.length >= 200) break;
  }
  return { host: location.hostname, current: m ? m[1] : null, links };
}

// [{id, name}] from cfAccountLinks' answer: ids exactly 32 lowercase hex (the current account first), names only when
// short, one line and not key-like (else ""). At most 50.
function cfAccountsFrom(raw) {
  const HEX = /^[0-9a-f]{32}$/;
  const KEYISH = new RegExp(KEY_SOURCE);
  if (!raw || raw.host !== "dash.cloudflare.com") return [];
  const out = new Map();
  const add = (id, name) => {
    if (typeof id !== "string" || !HEX.test(id) || out.size >= 50) return;
    const n = typeof name === "string" && name.length <= 100 && !KEYISH.test(name) && !name.includes("@") ? name : "";
    if (!out.has(id)) out.set(id, n);
    else if (!out.get(id) && n) out.set(id, n);
  };
  if (raw.current) add(raw.current, "");
  for (const l of Array.isArray(raw.links) ? raw.links : []) add(l && l.id, l && l.text);
  return [...out].map(([id, name]) => ({ id, name }));
}

// Weaker than looksLikeLogin, for one question only: a recipe step at or before the create click found nothing to act
// on (Groq's signed-out /keys, 2026-12-15, before the engine knew that screen). Does the page look signed out: a
// visible Log in / Sign in / Sign up control or a "Continue with <provider>" button, and no Sign out control? Then the
// run stops as a sign-in (the human's step), not "the site changed; re-learn it". Never decides a login page by itself.
function signInSignals() {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const label = (b) => norm(b.getAttribute("aria-label") || b.innerText || b.value || b.title);
  const ctrls = [...document.querySelectorAll("button, a, [role=button], input[type=submit]")].filter(visible);
  if (ctrls.some((b) => /^(sign ?out|log ?out|logout|signout)\b/i.test(label(b)))) return false;
  return ctrls.some((b) => {
    const t = label(b);
    return /^(log ?in|sign ?in|login|signin|sign ?up|create (an |your )?account)$/i.test(t) ||
      /^(continue|sign ?in|log ?in|sign ?up) (with|using|via) (google|github|gitlab|microsoft|apple|email|sso)\b|^use (google|github|gitlab|microsoft|apple|sso)( account)?$/i.test(
        t,
      );
  });
}

// revoke.openVia (engine 16 list form, docs/extension-parity.md): the one shown element whose whole text is `o.text`
// (whitespace squashed; the innermost, first in the page), as the Playwright runner's getByText(text, { exact: true })
// .first(). `o.look`: only say whether it is shown. Otherwise press it once. Navigation only: background.js refused any
// delete-like, replacing or bulk wording (KR6.openViaProblem) before the tab opened. Self-contained (runs in the page).
function pressLinkText(o) {
  const want = String((o && o.text) || "").replace(/\s+/g, " ").trim();
  if (!want || !document.body) return { shown: false };
  const shown = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const textOf = (e) => String(e.innerText != null ? e.innerText : e.textContent || "").replace(/\s+/g, " ").trim();
  const all = [...document.body.querySelectorAll("*")].filter((e) =>
    !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(e.tagName) && textOf(e) === want && shown(e)
  );
  const inner = all.filter((e) => !all.some((x) => x !== e && e.contains(x)));
  const el = inner[0];
  if (!el) return { shown: false };
  if (o.look) return { shown: true };
  el.scrollIntoView && el.scrollIntoView({ block: "center" });
  el.click();
  return { shown: true, clicked: true };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    pressLinkText,
    KEY_SOURCE,
    keyRegExp,
    validateKey,
    clickUntil,
    looksLikeLogin,
    signInSignals,
    domSettled,
    pageFingerprint,
    hasSelector,
    reauthHit,
    doStep,
    checkPerms,
    readKey,
    markPreMint,
    revealKey,
    describePage,
    listKeyRows,
    revokeStep,
    revokePage,
    openDialogs,
    openPopups,
    describeLayers,
    findLink,
    cfAccountLinks,
    cfAccountsFrom,
  };
}
