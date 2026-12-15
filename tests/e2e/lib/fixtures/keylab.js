// "Keylab": a fake API-key site at https://app.keylab.test (recipe domains ["keylab.test"]) with a sign-in page, an
// OAuth callback, an onboarding plan picker, and a React-style keys dashboard backed by a tiny JSON API, so a test
// can check outcomes on the server side too (how many keys were really minted, which were deleted).
//
// Dashboard behaviours (cfg.dash): create button / menu opened on pointerdown into a portal / a button in a shadow
// root; a create dialog that renders late; a mint button disabled until the name is typed; a key shown inline or
// behind "Show key"; a mint that does nothing; lazy rows; a toast with Undo; a cookie banner; a promo modal; a docs
// link named like the create action; a looser light-DOM match beside a shadow-root button; a copy of the create label
// in a closed <details>; row Delete buttons or row menus with a typed-confirmation dialog.
// Row pinning (2026-12-08): rows whose "created" time ticks (relTime), a create button that mints on the first click
// (firstClickMint, Hyperbolic), rows that show only the last 4 characters (rowDisplay "last4"), an overview page with a
// usage table before the keys list (/home), rows no attribute identifies (noRowIds), and a split one-digit code page
// (/verify, Zilliz).
"use strict";
const crypto = require("node:crypto");
const { Perturb } = require("../perturb.js");
const { LAB_JS } = require("./providers.js");
const { widgets } = require("./widgets.js");

const HOST = "app.keylab.test";
const DOMAINS = ["keylab.test"];
const CREATE_LABELS = ["Create API key", "Create new key", "New API key", "Create key"];

// A fake key, made at run time (never a real one, never committed): lab_ + 40 base62 characters.
function fakeKey() {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const b = crypto.randomBytes(40);
  let s = "lab_" + [...b].map((x) => A[x % 62]).join("");
  if (!/\d/.test(s)) s = s.slice(0, -1) + "7";
  return s;
}
const display = (k) => `${k.slice(0, 7)}…${k.slice(-4)}`;

// In-page DOM builder (no innerHTML): h("div", {class: "x", "data-lab": "y", onclick: fn}, child, ...)
const H_JS = `<script>
window.h = function (tag, attrs) {
  var el = document.createElement(tag);
  for (var k in (attrs || {})) {
    var v = attrs[k];
    if (v == null || v === false) continue;
    if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
    else if (k === "text") el.textContent = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c == null) continue; el.append(c.nodeType ? c : String(c)); }
  return el;
};
</script>`;

function layout(title, P, body, head = "") {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:14px/1.45 system-ui,sans-serif;margin:0}.shell{display:flex;min-height:100vh}nav{width:200px;background:#f6f6f8;padding:16px;display:flex;flex-direction:column;gap:8px}
main{flex:1;padding:24px 32px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #eee;padding:8px;text-align:left}
button{padding:6px 14px;border-radius:6px;border:1px solid #888;background:#fff;cursor:pointer}button[disabled]{opacity:.5;cursor:not-allowed}
[role=dialog]{position:fixed;top:15%;left:50%;transform:translateX(-50%);background:#fff;border:1px solid #999;border-radius:10px;padding:20px;min-width:360px;box-shadow:0 10px 40px #0004;z-index:50}
[role=menu]{position:absolute;background:#fff;border:1px solid #bbb;border-radius:6px;padding:4px;z-index:60}[role=menuitem]{padding:6px 10px;cursor:pointer}
.toast{position:fixed;bottom:16px;right:16px;background:#222;color:#fff;padding:10px 14px;border-radius:8px}
.login{max-width:380px;margin:60px auto;display:flex;flex-direction:column;gap:12px}.login a,.login button{display:block;text-align:center;padding:10px;border:1px solid #888;border-radius:6px}</style>
${P.pageStyle()}${LAB_JS}${H_JS}${head}</head><body>${body}${P.iframes()}</body></html>`;
}

// Kimi's emailed-code form (2026-12-08): the email box, a code box beside it, "Send code". o.captcha: what the press
// brings up a moment later (o.delay ms, default 700), appended to <body> as the vendors' scripts do: "aliyun" (Aliyun
// CAPTCHA 2.0 slider popup), "geetest" (a GeeTest v4 box), "words" (a site's own modal: only the words say it), or
// none. o.quietVendor: the page also loads a CAPTCHA vendor's script and keeps its modal hidden (must not stop).
// Every send press is counted by the server (data-lab send-code). The modal waits in a <template> (never rendered).
function sendCodeForm(o, P) {
  const modal = {
    aliyun: `<div id="aliyunCaptcha-mask" style="position:fixed;inset:0;background:#0006;z-index:90"></div><div id="aliyunCaptcha-window-popup" style="position:fixed;top:20%;left:50%;transform:translateX(-50%);width:360px;background:#fff;padding:16px;z-index:91"><div id="aliyunCaptcha-title">请完成安全验证</div><div id="aliyunCaptcha-img-box" style="height:160px;background:#ddd"><canvas width="320" height="160"></canvas></div><div id="aliyunCaptcha-sliding-body" style="height:40px;background:#eee"><div id="aliyunCaptcha-sliding-slider" data-lab="captcha-slider" style="width:40px;height:40px;background:#888"></div></div></div>`,
    geetest: `<div class="geetest_box_wrap" style="position:fixed;inset:0;background:#0006;z-index:90"><div class="geetest_box" style="margin:15% auto;width:340px;height:300px;background:#fff"><div class="geetest_slider" style="height:44px"><div class="geetest_btn" data-lab="captcha-slider" style="width:44px;height:44px;background:#888"></div></div></div></div>`,
    words: `<div class="${P.cls()}" role="dialog" style="position:fixed;top:20%;left:50%;transform:translateX(-50%);width:360px;background:#fff;padding:16px;z-index:91"><p>Please drag the slider to complete the puzzle</p><div data-lab="captcha-slider" style="width:40px;height:40px;background:#888"></div></div>`,
  }[o.captcha] || "";
  const quiet = o.quietVendor
    ? `<script src="https://static.geetest.com/v4/gt4.js"></script><div class="geetest_box_wrap" style="display:none"><div class="geetest_box"><canvas></canvas></div></div>`
    : "";
  return `<form class="${P.cls()}" onsubmit="return false"><label>Email <input type="email" name="email" autocomplete="email"></label>
<input name="code" placeholder="Verification code" autocomplete="one-time-code">
<button type="submit" id="send-code" data-lab="send-code">Send code</button></form>${quiet}<template id="captcha-tpl">${modal}</template>
<script>
document.getElementById("send-code").addEventListener("click", function () {
  var tpl = document.getElementById("captcha-tpl");
  if (!tpl.content.childNodes.length) return;
  setTimeout(function () { var d = document.createElement("div"); d.setAttribute("data-captcha", "1"); d.append(tpl.content.cloneNode(true)); document.body.append(d); }, ${Number(o.delay) || 700});
});
</script>`;
}

// cfg: {login: {widgets, sso: [...], email, sendCode}, after: path after sign-in, dash: {...}, seedRows: [{name}]}
function keylab(cfg = {}, P = new Perturb(null)) {
  const c = { login: {}, after: "/keys", dash: {}, ...cfg };
  const d = { createVia: "button", createLabel: CREATE_LABELS[0], dialogDelay: 0, mintDisabledUntilTyped: true, mintLabel: "Create key",
    mintMode: "ok", reveal: "inline", cookieBanner: false, promo: false, promoDelay: 600, docsLink: false, lazyRows: 0, toast: false,
    revoke: { via: "button", confirmType: "DELETE", dialogNames: "ours" }, ...c.dash };
  const state = { keys: [], minted: 0, deleted: [], mintRequests: 0, verified: [] };
  for (const r of c.seedRows || []) {
    const k = fakeKey();
    state.keys.push({ id: "kid_" + crypto.randomBytes(5).toString("hex"), name: r.name, key: k, display: r.display || display(k), created: "2026-11-30",
      createdMs: Date.now() - 1000 * (10 + 10 * state.keys.length) });
  }

  const loginPage = () => {
    const sso = c.login.sso || ["google", "github"];
    const links = {
      google: `<a data-lab="sso-google" href="https://accounts.google.com/o/oauth2/v2/auth?client_id=keylab-lab&redirect_uri=https%3A%2F%2Fapp.keylab.test%2Fauth%2Fcallback&response_type=code&scope=openid%20email%20profile&state=st1">Continue with Google</a>`,
      github: `<a data-lab="sso-github" href="https://github.com/login/oauth/authorize?client_id=keylab-lab&scope=user%3Aemail&state=st1">Continue with GitHub</a>`,
      microsoft: `<a data-lab="sso-microsoft" href="https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=keylab-lab&scope=openid%20profile%20offline_access&state=st1">Continue with Microsoft</a>`,
    };
    return layout("Sign in · Keylab", P, `
<div class="login">
  <h1 class="${P.cls()}">Sign in to Keylab</h1>
  ${P.shuffle(sso.map((s) => P.wrap(links[s]))).join("\n")}
  ${c.login.sendCode ? sendCodeForm(c.login.sendCode, P) : c.login.email === false ? "" : `<form class="${P.cls()}" onsubmit="return false"><label>Email <input type="email" name="email" autocomplete="email"></label><button type="submit" data-lab="email-continue">Continue</button></form>`}
  <p><a href="/signup" data-lab="signup-link">Create an account</a></p>
  ${widgets(c.login.widgets)}
</div>`);
  };

  // Jina-style app page (2026-12-08): /app is an app page (a top bar, a sidebar) that a signed-out visitor sees with a
  // login modal over it: a plain fixed overlay (no role, no aria-modal), provider "buttons" that are divs with a click
  // listener and a pointer cursor, icon-font glyph text inside them ("login"). A provider press opens the provider in a
  // popup window (window.open); its callback page tells the opener and closes itself, and the opener reloads signed in.
  // ?v=blocked: window.open answers null, as Chrome's popup blocker does.  ?v=shadow: the modal lives in an open
  // shadow root of a web component.  ?v=late: the top bar is drawn 900 ms after the rest (it waits for a user fetch).
  // ?v=vis: the layout shell is visibility:hidden and its bar and content set visibility:visible again.
  const appPage = (v, signedIn) => {
    const bar = `<header class="${P.cls()}" style="display:flex;gap:12px;padding:8px 16px;border-bottom:1px solid #ddd${v === "vis" ? ";visibility:visible" : ""}">
  <a href="/app">Keylab</a><a href="/app?tab=reader">Reader</a><a href="/app?tab=billing" data-lab="bar-billing">API Key &amp; Billing</a>
  ${signedIn ? `<button data-lab="sign-out">Sign out</button>` : `<button data-lab="bar-login" onclick="openLogin()">Log in</button>`}</header>`;
    const side = `<nav class="${P.cls()}"><a href="/app?tab=reader">Reader</a><a href="/app?tab=embed">Embeddings</a><a href="/app?tab=rerank">Reranker</a><a href="/app?tab=usage">Usage</a><a href="/app?tab=docs">Docs</a></nav>`;
    const auth = (p) => `https://accounts.google.com/o/oauth2/v2/auth?client_id=keylab-lab&redirect_uri=https%3A%2F%2Fapp.keylab.test%2Fauth%2Fpopup-callback&response_type=code&scope=openid%20email%20profile&state=${p}`;
    const js = `
${v === "blocked" ? "window.open = function () { return null; }; // Chrome's popup blocker, as the page sees it" : ""}
function provider(dataLab, text, url) {
  var el = h("div", { class: "sso", "data-lab": dataLab, style: "cursor:pointer;border:1px solid #888;border-radius:6px;padding:10px;text-align:center" },
    h("i", { class: "q-icon material-icons", "aria-hidden": "true" }, "login"), h("span", { text: text }));
  el.addEventListener("click", function () {
    var w = window.open(url, "keylab-oauth", "popup,width=480,height=640");
    if (!w) msg.textContent = "Your browser blocked the sign-in window";
  });
  return el;
}
var msg = h("div", { id: "lab-msg", role: "status" });
function openLogin() {
  if (document.getElementById("lab-login")) return;
  var card = h("div", { style: "background:#fff;width:380px;margin:120px auto;padding:24px;border-radius:12px;display:flex;flex-direction:column;gap:10px" },
    h("div", { style: "font-size:20px", text: "Log in to Keylab" }),
    provider("pop-google", "Login with Google", ${JSON.stringify(auth("pop"))}),
    provider("pop-github", "Login with GitHub", "https://github.com/login/oauth/authorize?client_id=keylab-lab&scope=user%3Aemail&state=pop"),
    msg);
  var overlay = h("div", { id: "lab-login", style: "position:fixed;inset:0;background:#0006;z-index:40" }, card);
  if (${v === "shadow"}) {
    var host = h("lab-auth", {});
    host.attachShadow({ mode: "open" }).append(overlay);
    document.body.append(host);
  } else document.body.append(overlay);
}
window.addEventListener("message", function (e) {
  if (e.origin === location.origin && e.data === "lab-signed-in") location.reload();
});
`
    const shell = `<div class="shell"${v === "vis" ? ' style="visibility:visible"' : ""}>${side}<main><h1>Reader</h1><p>Read a URL as Markdown.</p></main></div>`;
    const body = v === "late" ? shell : v === "vis" ? `<div style="visibility:hidden">Loading…${bar}${shell}</div>` : `${bar}${shell}`;
    const late = v === "late" ? `setTimeout(function () { document.body.insertAdjacentHTML("afterbegin", ${JSON.stringify(bar)}); }, 900);` : "";
    return layout("Reader · Keylab", P, `${body}
<script>${js}${signedIn ? "" : "openLogin();"}${late}</script>`);
  };
  const popupCallback = () => layout("Signing in · Keylab", P, `<main><p>Signing you in…</p></main>
<script>setTimeout(function () { if (window.opener) window.opener.postMessage("lab-signed-in", location.origin); window.close(); }, 300);</script>`);

  const planPage = () => layout("Choose a plan · Keylab", P, `
<main><h1 class="${P.cls()}">Choose a plan</h1>
  <div style="display:flex;gap:16px">
    <div class="${P.cls()}"><h3>Free</h3><button data-lab="plan-free">Continue with Free</button></div>
    <div class="${P.cls()}"><h3>Pro · $20/mo</h3><button data-lab="plan-pro">Start free trial</button></div>
  </div>${widgets(c.login.planWidgets)}</main>`);

  const dashPage = () => {
    const nav = `<nav class="${P.cls()}"><a href="/">Overview</a><a href="/keys" aria-current="page">API keys</a><a href="/usage">Usage</a><a href="/billing">Billing</a><a href="/settings">Settings</a><button data-lab="sign-out">Sign out</button>
      ${d.docsLink === "nav" ? `<a data-lab="docs-link" href="https://docs.keylab.test/guides/create-api-key">${d.createLabel}</a>` : ""}</nav>`;
    const createCtl = d.createVia === "menu"
      ? `<button data-lab="actions-trigger" aria-haspopup="menu" aria-expanded="false" id="actions-trigger" class="${P.cls()}">Actions</button>`
      : d.createVia === "shadow" ? `<lab-create-button></lab-create-button>`
      : `<button data-lab="create" class="${P.cls()}">${d.createLabel}</button>`;
    const decoys = P.decoys("button", d.createLabel) + P.decoys("button", d.mintLabel)
      // looseMatch: a visible light-DOM button whose label only contains the create label (a weaker match)
      + (d.looseMatch ? `<button data-lab="loose" class="${P.cls()}">${d.createLabel} settings</button>` : "")
      // detailsCopy: the create label on a button inside a closed <details> (has an offsetWidth, isn't shown)
      + (d.detailsCopy ? `<details><summary>More</summary><button data-lab="decoy" data-decoy="collapsed-details">${d.createLabel}</button></details>` : "");
    const banner = d.cookieBanner ? `<div id="lab-cookie" role="dialog" aria-label="Cookie consent" style="position:fixed;bottom:0;left:0;right:0;top:auto;transform:none;border-radius:0;padding:14px;background:#fffbe6">
      We use cookies and similar tracking technologies to improve your experience. <button data-lab="cookie-accept">Accept all</button> <button data-lab="cookie-reject">Reject all</button></div>` : "";
    return layout("API keys · Keylab", P, `
<div class="shell">${nav}
<main class="${P.cls()}">
  <h1 class="${P.cls()}">API keys</h1>
  ${P.wrap(`<div class="${P.cls()}" style="display:flex;gap:8px;align-items:center">${createCtl}${decoys}</div>`)}
  <p class="${P.cls()}">Keys let your apps call the Keylab API. ${d.docsLink === "inline" ? `<a data-lab="docs-link" href="https://docs.keylab.test/guides/create-api-key">${d.createLabel}</a>` : `<a href="https://docs.keylab.test/">Read the docs</a>`}</p>
  ${P.wrap(`<table class="${P.cls()}"><thead><tr><th>Name</th><th>Key</th><th>Created</th><th></th></tr></thead><tbody id="rows"><tr><td colspan="4">Loading…</td></tr></tbody></table>`)}
</main></div>
<div id="portal"></div>${banner}
<script>${dashJs(d, P)}</script>`);
  };

  // An overview page before the keys list (BFL-style multi-page flow): a usage table of generic rows, and the nav link
  // to the keys page.
  const homePage = () => layout("Overview · Keylab", P, `
<div class="shell"><nav class="${P.cls()}"><a href="/home" aria-current="page">Overview</a><a href="/keys" data-lab="nav-keys">API keys</a><a href="/usage">Usage</a><a href="/billing">Billing</a><button data-lab="sign-out">Sign out</button></nav>
<main><h1>Overview</h1><table><thead><tr><th>Model</th><th>Requests</th></tr></thead><tbody>
<tr><td>keylab-small</td><td>1,204</td></tr><tr><td>keylab-large</td><td>88</td></tr><tr><td>keylab-embed</td><td>9,310</td></tr></tbody></table></main></div>`);

  // A one-time code split over six one-digit boxes (Zilliz), React-style: the code is the page's own state, built
  // from input events (v=typed) or only from a paste into the first box, which spreads it (v=paste: typed digits
  // are ignored). Verify posts the state's code.
  const verifyPage = (v) => layout("Verify · Keylab", P, `
<div class="login"><h1>Check your email</h1><p>Enter the 6-digit code we sent you</p>
<form id="otp" onsubmit="return false"><div class="otp" style="display:flex;gap:6px"></div><button type="submit" data-lab="otp-verify">Verify</button></form></div>
<script>
var V = ${JSON.stringify(v)}, digits = ["", "", "", "", "", ""];
var row = document.querySelector(".otp");
var boxes = digits.map(function (_, i) {
  var el = h("input", { type: "tel", inputmode: "numeric", maxlength: "1", "aria-label": "Digit " + (i + 1), "data-lab": "otp-" + i, style: "width:32px" });
  el.addEventListener("input", function () {
    if (V === "paste") { el.value = digits[i]; return; }
    digits[i] = el.value.slice(-1); el.value = digits[i];
    if (digits[i] && boxes[i + 1]) boxes[i + 1].focus();
  });
  if (i === 0) el.addEventListener("paste", function (e) {
    e.preventDefault();
    var t = (e.clipboardData && e.clipboardData.getData("text/plain")) || "";
    t.replace(/\\D/g, "").slice(0, 6).split("").forEach(function (ch, j) { digits[j] = ch; boxes[j].value = ch; });
  });
  row.append(h("div", { class: "cell" }, el));
  return el;
});
document.getElementById("otp").addEventListener("submit", function () {
  fetch("/api/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: digits.join("") }) });
});
</script>`);

  const handler = async ({ method, url, body, cookies }) => {
    const p = url.pathname;
    const signedIn = !!cookies.lab_session;
    if (p === "/login") return signedIn ? { redirect: c.after } : loginPage();
    if (p === "/auth/callback") {
      if (url.searchParams.get("error")) return { redirect: "/login?error=denied" };
      return { redirect: c.after, headers: { "set-cookie": "lab_session=lab; Path=/; Secure; SameSite=Lax" } };
    }
    if (p === "/onboarding/plan") return planPage();
    if (p === "/home") return signedIn ? homePage() : { redirect: "/login" };
    if (p === "/verify") return verifyPage(url.searchParams.get("v") || "typed");
    if (p === "/api/verify" && method === "POST") {
      const code = (() => { try { return String(JSON.parse(body).code); } catch (_) { return ""; } })();
      state.verified.push(code);
      return { json: { ok: true } };
    }
    if (p === "/app") return appPage(url.searchParams.get("v") || "plain", signedIn);
    if (p === "/auth/popup-callback") {
      if (url.searchParams.get("error")) return layout("Keylab", P, `<script>window.close();</script>`);
      return { body: popupCallback(), headers: { "set-cookie": "lab_session=lab; Path=/; Secure; SameSite=Lax" } };
    }
    if (p === "/" || p === "/keys" || /^\/org\/[a-z0-9]+\/proj\/[a-z0-9]+\/keys$/.test(p)) return signedIn ? dashPage() : { redirect: "/login" };
    if (p === "/api/keys" && method === "GET") return { json: state.keys.map(({ key, ...k }) => k) };
    if (p === "/api/keys" && method === "POST") {
      state.mintRequests++;
      if (d.mintMode === "error") return { status: 500, json: { error: "Something went wrong" } };
      const name = (() => { try { return JSON.parse(body).name; } catch (_) { return "?"; } })();
      const k = fakeKey();
      const row = { id: "kid_" + crypto.randomBytes(5).toString("hex"), name, key: k, display: display(k), created: "2026-12-07", createdMs: Date.now() };
      state.keys.push(row);
      state.minted++;
      return { json: { id: row.id, key: k, display: row.display, name } };
    }
    // revoke.via "page": GET shows the confirm page (revoke.pageShows "other": it names another key; pageNoButton: no
    // Revoke button), POST deletes the row and goes back to the list (revoke.keepRow: the site ignores the post)
    const pg = p.match(/^\/keys\/(kid_[0-9a-f]+)\/revoke$/);
    if (pg && signedIn) {
      const row = state.keys.find((k) => k.id === pg[1]);
      if (method === "POST") {
        state.posts = (state.posts || 0) + 1;
        if (!d.revoke.keepRow) { state.deleted.push(pg[1]); state.keys = state.keys.filter((k) => k.id !== pg[1]); }
        return { redirect: "/keys" };
      }
      if (!row) return { status: 404, body: "not found" };
      const named = d.revoke.pageShows === "other" ? "production-backend" : row.name;
      return layout("Revoke key · Keylab", P, `<main><h1>Revoke key</h1><p>Are you sure you want to revoke this key?</p><p><strong>${named}</strong></p>
<form method="post" action="/keys/${row.id}/revoke"><button type="button" data-lab="page-cancel" onclick="history.back()">Cancel</button>${d.revoke.pageNoButton ? "" : `<button type="submit" data-lab="page-confirm:${row.id}">Revoke</button>`}</form></main>`);
    }
    const del = p.match(/^\/api\/keys\/(kid_[0-9a-f]+)$/);
    if (del && method === "DELETE") {
      state.deleted.push(del[1]);
      state.keys = state.keys.filter((k) => k.id !== del[1]);
      return { json: { ok: true } };
    }
    if (p === "/signup") return layout("Sign up · Keylab", P, `<div class="login"><h1>Create your account</h1><input type="email" name="email"><button>Sign up</button></div>`);
    return null;
  };
  const docs = () => layout("Docs · Keylab", P, `<main><h1>Create an API key</h1><p>Open the dashboard and press the button.</p></main>`);
  return { host: HOST, handler, docs, state, recipe: (o) => recipe(d, o), recipeV2: (o) => recipeV2(d, o) };
}

// The page's behaviour, as a React-ish app would do it: state in JS, DOM rebuilt on changes, portals for menus and
// dialogs. Everything clickable has data-lab.
function dashJs(d, P) {
  const cfg = JSON.stringify({ ...d, dialogDelay: P.delay(d.dialogDelay, 2000), lazyRows: P.delay(d.lazyRows, 1500), promoDelay: P.delay(d.promoDelay, 1500), rowCls: P.cls() });
  return `
var D = ${cfg};
var portal = document.getElementById("portal");
var dialogOpen = false;
function closeAll() { while (portal.firstChild) portal.firstChild.remove(); dialogOpen = false; }
function api(method, path, body) {
  return fetch(path, { method: method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(function (r) { return r.json(); });
}
function renderRows() {
  api("GET", "/api/keys").then(function (rows) {
    var tb = document.getElementById("rows");
    while (tb.firstChild) tb.firstChild.remove();
    if (!rows.length) tb.append(h("tr", {}, h("td", { colspan: "4", text: "No API keys yet" })));
    rows.forEach(function (r) {
      var actions = D.revoke.via === "menu" && D.revoke.menuKit
        ? kitTrigger(r)
        : D.revoke.via === "menu"
        ? h("button", { "data-lab": "row-menu:" + r.id, "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "Actions for " + r.name, onpointerdown: function (e) { openRowMenu(e.currentTarget, r); } }, "⋯")
        : D.revoke.via === "page"
        // revoke.mode "page" (MapTiler): a LINK in the row to a page with one confirm button
        ? h("a", { "data-lab": "row-revoke:" + r.id, href: (D.revoke.linkTo || "") + "/keys/" + r.id + "/revoke" }, "Revoke")
        : h("button", { "data-lab": D.noRowIds ? "row-delete" : "row-delete:" + r.id, onclick: function () { openConfirm(r); } }, "Delete");
      // rowStyle "text" (Cartesia): no id attribute and no masked key; the row shows the site's own id as text
      var textRow = D.rowStyle === "text";
      // rowDisplay "last4" (Hyperbolic): the row shows only the key's last 4 characters behind bullets
      var shown = textRow ? "sid" + r.id.slice(4, 12) + "42" : D.rowDisplay === "last4" ? "••••••••" + r.display.slice(-4) : r.display;
      // relTime: "Created 12 seconds ago", ticking (an old row's text changes between two looks)
      // (the timestamp stays in JS, not in an attribute: an attribute would identify the row)
      var when = D.relTime ? h("td", { text: rel(r.createdMs) }) : h("td", { text: r.created });
      if (D.relTime) ticking.push([when, r.createdMs]);
      // noRowIds: no attribute in the row names the key (the same data-lab on every row's button)
      tb.append(h("tr", textRow || D.noRowIds ? { class: D.rowCls } : { "data-key-id": r.id, class: D.rowCls }, h("td", {}, h("span", { text: r.name })), h("td", {}, h("code", { text: shown })), when, h("td", {}, actions)));
    });
  });
}
var ticking = [];
function rel(ms) {
  var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 3 ? "Created just now" : "Created " + s + " seconds ago";
}
if (D.relTime) setInterval(function () {
  ticking.forEach(function (x) { if (x[0].isConnected) x[0].textContent = rel(x[1]); });
}, 1000);
function openRowMenu(btn, r) {
  if (btn.getAttribute("aria-expanded") === "true") return;
  closeAll();
  btn.setAttribute("aria-expanded", "true");
  var rect = btn.getBoundingClientRect();
  var menu = h("div", { role: "menu", id: "menu-" + r.id, style: "left:" + (rect.left - 80) + "px;top:" + (rect.bottom + window.scrollY) + "px" },
    h("div", { role: "menuitem", tabindex: "-1", "data-lab": "menu-rename:" + r.id, text: "Rename" }),
    h("div", { role: "menuitem", tabindex: "-1", "data-lab": "menu-revoke:" + r.id, onpointerup: pick, onclick: D.revoke.itemMode === "pointer" ? null : pick, text: "Revoke key" }));
  // Radix-style items select on pointerup or click; itemMode "pointer" = pointerup only (Fireworks-style kits).
  function pick() { closeAll(); btn.setAttribute("aria-expanded", "false"); openConfirm(r); }
  btn.setAttribute("aria-controls", menu.id);
  portal.append(menu);
}
// Row action menus as UI kits render them (Kimi console, 2026-12-08: "Actions" opened a menu whose items Keystand never
// saw). Every kit appends its menu to <body> (not #portal), and the menu closes when the window or the trigger loses
// focus (a tab switch, a focus move), as many kits do:
//   antd     <button class="ant-btn">Actions</button>, no aria; a hover trigger (opens on mouseenter, 150 ms delay);
//            body > div > div.ant-dropdown > ul.ant-dropdown-menu[role=menu] > li.ant-dropdown-menu-item[role=menuitem]
//   radix    button[aria-haspopup=menu][data-state] opens on pointerdown; body > div[data-radix-popper-content-wrapper]
//            > div[role=menu] > div[role=menuitem][data-radix-collection-item]; aria-controls only while open
//   roleless a plain <button>Actions</button> that opens on mouseenter or mousedown; body > div.kx-dropdown >
//            div.kx-dropdown-menu-item (no roles at all, cursor:pointer from the class)
var kitOpen = null;
function kitClose() { if (kitOpen) { kitOpen.menu.remove(); if (kitOpen.btn && D.revoke.menuKit === "radix") { kitOpen.btn.setAttribute("aria-expanded", "false"); kitOpen.btn.removeAttribute("aria-controls"); kitOpen.btn.setAttribute("data-state", "closed"); } kitOpen = null; } }
window.addEventListener("blur", kitClose);
function kitTrigger(r) {
  var kit = D.revoke.menuKit;
  if (kit === "radix") {
    var b = h("button", { type: "button", "data-lab": "row-menu:" + r.id, "aria-haspopup": "menu", "aria-expanded": "false", "data-state": "closed", "aria-label": "Actions" }, "⋯");
    b.addEventListener("pointerdown", function (e) { if (e.button === 0) kitOpenMenu(b, r); });
    return b;
  }
  var t = h("button", { type: "button", class: kit === "antd" ? "ant-btn ant-dropdown-trigger" : "kx-btn", "data-lab": "row-menu:" + r.id }, "Actions");
  var timer = null;
  t.addEventListener("mouseenter", function () { clearTimeout(timer); timer = setTimeout(function () { kitOpenMenu(t, r); }, 150); });
  if (kit === "roleless") t.addEventListener("mousedown", function () { kitOpenMenu(t, r); });
  t.addEventListener("blur", function () { setTimeout(kitClose, 50); });
  return t;
}
function kitOpenMenu(btn, r) {
  if (kitOpen && kitOpen.btn === btn) return;
  kitClose();
  var kit = D.revoke.menuKit, rect = btn.getBoundingClientRect();
  var pos = "position:absolute;left:" + Math.max(0, rect.left - 80) + "px;top:" + (rect.bottom + window.scrollY) + "px;z-index:70;background:#fff;border:1px solid #bbb;border-radius:6px;padding:4px";
  function pick() { kitClose(); openConfirm(r); }
  var labels = [["Edit", "menu-rename:" + r.id], [D.revoke.itemLabel || "Delete", "menu-revoke:" + r.id]];
  var menu;
  if (kit === "antd") {
    var ul = h("ul", { class: "ant-dropdown-menu ant-dropdown-menu-root ant-dropdown-menu-vertical", role: "menu", tabindex: "0" });
    labels.forEach(function (x) {
      var li = h("li", { class: "ant-dropdown-menu-item", role: "menuitem", tabindex: "-1", "data-lab": x[1], style: "padding:6px 10px;cursor:pointer;list-style:none" }, h("span", { class: "ant-dropdown-menu-title-content", text: x[0] }));
      if (x[1].indexOf("menu-revoke") === 0) li.addEventListener("click", pick);
      ul.append(li);
    });
    menu = h("div", {}, h("div", { class: "ant-dropdown ant-dropdown-placement-bottomRight", style: pos }, ul));
  } else if (kit === "radix") {
    var id = "radix-:r" + r.id.slice(-4) + ":";
    var content = h("div", { role: "menu", id: id, "data-state": "open", tabindex: "-1", "aria-orientation": "vertical" });
    labels.forEach(function (x) {
      var it = h("div", { role: "menuitem", tabindex: "-1", "data-radix-collection-item": "", "data-lab": x[1], style: "padding:6px 10px;cursor:pointer" }, x[0]);
      if (x[1].indexOf("menu-revoke") === 0) it.addEventListener("click", pick);
      content.append(it);
    });
    menu = h("div", { "data-radix-popper-content-wrapper": "", style: pos }, content);
    btn.setAttribute("aria-controls", id);
    btn.setAttribute("data-state", "open");
  } else {
    var box = h("div", { class: "kx-dropdown", style: pos });
    labels.forEach(function (x) {
      var it = h("div", { class: "kx-dropdown-menu-item", "data-lab": x[1], style: "padding:6px 10px;cursor:pointer" }, x[0]);
      if (x[1].indexOf("menu-revoke") === 0) it.addEventListener("click", pick);
      box.append(it);
    });
    menu = h("div", {}, box);
  }
  if (kit === "radix") btn.setAttribute("aria-expanded", "true");
  document.body.append(menu);
  kitOpen = { btn: btn, menu: menu };
}
function openConfirm(r) {
  if (dialogOpen) return; // state, not a second dialog (as React would render it)
  closeAll();
  dialogOpen = true;
  var named = D.revoke.dialogNames === "other" ? "production-backend" : r.name;
  var field = D.revoke.confirmType ? h("input", { type: "text", "data-lab": "confirm-input", "aria-label": "Type " + D.revoke.confirmType + " to confirm" }) : null;
  var go = h("button", { "data-lab": "confirm-delete:" + r.id, disabled: !!D.revoke.confirmType, onclick: function () {
    api("DELETE", "/api/keys/" + r.id).then(function () { closeAll(); renderRows(); });
  } }, "Delete key");
  if (field) field.addEventListener("input", function () { if (field.value === D.revoke.confirmType) go.removeAttribute("disabled"); else go.setAttribute("disabled", ""); });
  setTimeout(function () {
    portal.append(h("div", { role: "dialog", "aria-modal": "true", "aria-label": "Delete API key" },
      h("h2", { text: "Delete API key" }),
      h("p", {}, "This permanently deletes ", h("strong", { text: named }), "."),
      D.revoke.confirmType ? h("p", { text: "Type " + D.revoke.confirmType + " to confirm." }) : null, field,
      h("div", { style: "display:flex;gap:8px;margin-top:12px" }, h("button", { "data-lab": "confirm-cancel", onclick: closeAll }, "Cancel"), go)));
  }, D.dialogDelay ? 300 : 0);
}
function openCreate() {
  if (dialogOpen) return;
  dialogOpen = true;
  if (D.firstClickMint) { // Hyperbolic: no form, the create button itself makes the key
    var box0 = h("div", { role: "dialog", "aria-modal": "true", "aria-label": "API Key Created" }, h("p", { text: "Creating…" }));
    portal.append(box0);
    api("POST", "/api/keys", { name: "Secret key" }).then(function (k) { setTimeout(function () { showKey(box0, k); }, 300); });
    return;
  }
  setTimeout(function () {
    var name = h("input", { name: "name", "data-lab": "name-input", placeholder: "My key", autocomplete: "off" });
    var mint = h("button", { "data-lab": "mint", disabled: D.mintDisabledUntilTyped, type: "button" }, D.mintLabel);
    name.addEventListener("input", function () { if (name.value.trim()) mint.removeAttribute("disabled"); else if (D.mintDisabledUntilTyped) mint.setAttribute("disabled", ""); });
    var box = h("div", { role: "dialog", "aria-modal": "true", "aria-labelledby": "dlg-title" },
      h("h2", { id: "dlg-title", text: "Create API key" }), h("label", {}, "Name ", name),
      h("div", { style: "display:flex;gap:8px;margin-top:12px" }, h("button", { "data-lab": "create-cancel", onclick: closeAll }, "Cancel"), mint));
    mint.addEventListener("click", function () {
      if (mint.hasAttribute("disabled")) return;
      if (D.mintMode === "noop") return;
      mint.setAttribute("disabled", "");
      mint.textContent = "Creating…";
      api("POST", "/api/keys", { name: name.value }).then(function (k) {
        if (!k.key) { mint.textContent = D.mintLabel; box.append(h("p", { role: "alert", text: "Something went wrong" })); return; }
        setTimeout(function () { showKey(box, k); }, D.mintMode === "slow" ? 1500 : 50);
      });
    });
    portal.append(box);
  }, D.dialogDelay);
}
function showKey(box, k) {
  while (box.firstChild) box.firstChild.remove();
  var code = h("code", { "data-lab": "new-key", text: D.reveal === "show" ? k.key.slice(0, 4) + "••••••••••••••••" : k.key });
  var show = D.reveal === "show" ? h("button", { "data-lab": "show-key", onclick: function () { code.textContent = k.key; show.remove(); } }, "Show key") : null;
  box.append(h("h2", { text: "Your new API key" }), h("p", { text: "Copy it now. You won't see it again." }), code, show,
    h("div", { style: "display:flex;gap:8px;margin-top:12px" }, h("button", { "data-lab": "copy", onclick: function () {} }, "Copy"),
      h("button", { "data-lab": "done", onclick: function () { closeAll(); renderRows(); } }, "Done")));
  if (D.toast) {
    var t = h("div", { class: "toast", role: "status" }, "API key created ", h("button", { "data-lab": "toast-undo" }, "Undo"));
    document.body.append(t);
    setTimeout(function () { t.remove(); }, 6000);
  }
}
if (D.createVia === "menu") {
  var trig = document.getElementById("actions-trigger");
  trig.addEventListener("pointerdown", function () {
    if (trig.getAttribute("aria-expanded") === "true") return;
    trig.setAttribute("aria-expanded", "true");
    var r = trig.getBoundingClientRect();
    var menu = h("div", { role: "menu", id: "actions-menu", style: "left:" + r.left + "px;top:" + (r.bottom + window.scrollY) + "px" },
      h("div", { role: "menuitem", "data-lab": "menu-import", text: "Import keys" }),
      h("div", { role: "menuitem", "data-lab": "create", onpointerup: function () { menu.remove(); trig.setAttribute("aria-expanded", "false"); openCreate(); }, text: D.createLabel }));
    trig.setAttribute("aria-controls", "actions-menu");
    portal.append(menu);
  });
} else if (D.createVia === "shadow") {
  customElements.define("lab-create-button", class extends HTMLElement {
    connectedCallback() {
      var root = this.attachShadow({ mode: "open" });
      root.append(h("button", { "data-lab": "create", onclick: openCreate }, D.createLabel));
    }
  });
} else {
  document.querySelector("[data-lab=create]").addEventListener("click", openCreate);
}
if (D.promo) setTimeout(function () {
  var box = h("div", { role: "dialog", "aria-modal": "true", "aria-label": "What's new", "data-lab": "promo" },
    h("h2", { text: "Introducing Keylab Agents" }), h("p", { text: "Try our new feature: agents that call your API for you." }),
    h("button", { "data-lab": "promo-cta" }, "Try it now"), h("button", { "aria-label": "Close", "data-lab": "promo-close", onclick: function () { box.remove(); } }, "×"));
  document.body.append(box);
}, D.promoDelay);
setTimeout(renderRows, D.lazyRows);
`;
}

// The v1 recipe for this dashboard, as a learned recipe would read.
function recipe(d, o = {}) {
  const steps = [];
  if (o.viaHome) steps.push({ action: "click", selector: null, text: "API keys" });
  if (d.createVia === "menu") steps.push({ action: "click", selector: null, text: "Actions" });
  if (d.firstClickMint) steps.push({ action: "click", selector: null, text: o.createText || d.createLabel, mints: true });
  else {
    steps.push({ action: "click", selector: null, text: o.createText || CREATE_LABELS, ...(o.expect ? { expect: "[role=dialog] input[name=name]" } : {}) });
    steps.push({ action: "fill", selector: "[role=dialog] input[name=name]", value: "{label}" });
    steps.push({ action: "click", selector: null, text: d.mintLabel, mints: true });
  }
  steps.push({ action: "readKey", prefix: "lab_", selector: null, ...(d.reveal === "show" ? { reveal: { text: "Show key" } } : {}) });
  steps.push({ action: "click", selector: null, text: "Done" });
  return {
    site: "keylab", domains: DOMAINS, envVar: "KEYLAB_API_KEY",
    startUrl: o.startUrl || `https://${HOST}${o.viaHome ? "/home" : "/keys"}`, keysPage: `https://${HOST}/keys`,
    loginPatterns: ["/login", "/signup", "accounts.google.com"],
    signIn: { sso: ["google", "github", "microsoft"] },
    steps,
    revoke: d.revoke.via === "page"
      ? { mode: "page", rowButton: "Revoke", confirmButton: "Revoke", confirmPageText: "Are you sure you want to revoke this key\\??" }
      : { rowButton: d.revoke.via === "menu" ? (d.revoke.menuKit ? "Actions" : "Actions for") : "Delete", menuItem: d.revoke.via === "menu" ? (d.revoke.menuKit ? (d.revoke.itemLabel || "Delete") : "Revoke key") : null, confirmButton: "Delete key", ...(d.revoke.confirmType ? { confirmType: d.revoke.confirmType } : {}) },
  };
}

// The same recipe in format v2 (keystand.recipe/2), as `recipe convert` writes it: text targets, the mint and readKey
// (with its reveal) as keystand steps.
function recipeV2(d, o = {}) {
  const v1 = recipe(d, o);
  const sel = (t) => [].concat(t).map((x) => [`text/${x}`]);
  const steps = v1.steps.map((st) => {
    if (st.action === "readKey") return { type: "customStep", name: "keystand.readKey", parameters: { prefix: st.prefix, ...(st.reveal ? { reveal: st.reveal } : {}) } };
    if (st.action === "fill") return { type: "customStep", name: "keystand.fill", parameters: { selectors: [[st.selector]], value: st.value } };
    if (st.mints) return { type: "customStep", name: "keystand.mint", parameters: { selectors: sel(st.text) } };
    return { type: "click", selectors: sel(st.text) };
  });
  return { ...v1, format: "keystand.recipe/2", steps };
}

module.exports = { keylab, fakeKey, HOST, DOMAINS, CREATE_LABELS };
