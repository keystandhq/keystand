// SSO provider pages on their real hostnames (accounts.google.com, github.com, login.microsoftonline.com), served by
// the lab server. They reproduce what the extension's sign-in routine has to get right on the real ones:
//   Google: the account chooser (rows that act only on trusted input, or only on a pointer down/up sequence, or on a
//     plain click), the "You're signing back in to <app>" page whose account row is a switch-account link, the
//     first-time consent (basic identity or broad scopes), the share sentence on the chooser itself, two matching rows.
//   GitHub: the OAuth authorize page (basic email/profile, or repo scope), the password login.
//   Microsoft: "Pick an account" tiles and "Permissions requested" (offline_access + profile, or mail).
// Every control carries data-lab, so a test can see exactly what was pressed and how (isTrusted).
"use strict";
const { Perturb } = require("../perturb.js");

// In-page helpers shared by every fixture page:
//   labAct(el, mode, fn): how a control reacts. "click" = any click (scripted too); "trusted" = only a click with
//     isTrusted (Google's chooser ignores el.click()); "pointer" = a pointerdown then pointerup on it (synthetic is
//     fine; a bare click() isn't).
//   labMount(id): render a <template id=id> into its placeholder (late-rendering SPA content), after `ms`.
const LAB_JS = `<script>
window.labAct = function (el, mode, fn) {
  if (!el) return;
  if (mode === "click") el.addEventListener("click", fn);
  else if (mode === "trusted") el.addEventListener("click", function (e) { if (e.isTrusted) fn(e); });
  else if (mode === "pointer") {
    var down = false;
    el.addEventListener("pointerdown", function () { down = true; });
    el.addEventListener("pointerup", function (e) { if (down) { down = false; fn(e); } });
  }
};
window.labMount = function (id, into) {
  var t = document.getElementById(id);
  var host = into || document.querySelector("[data-mount=" + id + "]");
  host.appendChild(t.content.cloneNode(true));
};
</script>`;

const page = (title, P, body, extraHead = "") => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<style>body{font:14px/1.4 Roboto,Arial,sans-serif;margin:0}main{max-width:450px;margin:40px auto;border:1px solid #dadce0;border-radius:8px;padding:36px 40px}
[role=link],[role=button],button{cursor:pointer}li{list-style:none}.row{display:flex;gap:12px;align-items:center;padding:12px 8px;border-bottom:1px solid #eee}
button{padding:8px 22px;border-radius:4px;border:1px solid #1a73e8;background:#1a73e8;color:#fff;font-size:14px}button.secondary{background:#fff;color:#1a73e8;border-color:#fff}
footer{margin:16px auto;max-width:450px;font-size:12px;color:#555;display:flex;gap:16px}</style>${P.pageStyle()}${LAB_JS}${extraHead}</head>
<body>${body}${P.iframes()}</body></html>`;

// ---------------------------------------------------------------- Google
// cfg: {accounts: [{name, email, signedOut?}], rowMode, after: "direct" | "signingBack" | "consent", share (first-time
//       share sentence on the chooser), scopes: "basic" | "broad", continueMode, app, callback, rowDelay, navDelay (ms from a row press to the navigation: a slow chooser)}
function google(cfg, P = new Perturb(null)) {
  const c = { accounts: [{ name: "Lab User", email: "lab.user@example.com" }], rowMode: "trusted", after: "direct", share: false,
    scopes: "basic", continueMode: "click", app: "Keylab", callback: "https://app.keylab.test/auth/callback", rowDelay: 0, navDelay: 0, ...cfg };
  const back = (q) => `${c.callback}?code=lab-google&state=${encodeURIComponent(q.get("state") || "")}`;
  const avatar = (n) => `<div class="${P.cls()}" style="width:28px;height:28px;border-radius:50%;background:#7b1fa2;color:#fff;text-align:center;line-height:28px">${n[0]}</div>`;
  const shareLine = `<div class="${P.cls()}">To continue, Google will share your name, email address, language preference, and profile picture with ${c.app}. Before using this app, you can review ${c.app}'s <a href="#">privacy policy</a> and <a href="#">terms of service</a>.</div>`;

  const chooser = (q) => {
    const rows = c.accounts.map((a, i) => P.wrap(`<li class="${P.cls()}"><div class="${P.cls()} row" role="link" tabindex="0" data-lab="g-row-${i}" data-authuser="${i}" data-identifier="${a.email}" data-item-index="${i}">
        ${avatar(a.name)}<div class="${P.cls()}"><div class="${P.cls()}" data-email="${a.email}">${a.name}</div><div class="${P.cls()}" data-email="${a.email}">${a.email}</div>${a.signedOut ? `<div>Signed out</div>` : ""}</div></div></li>`));
    const another = `<li class="${P.cls()}"><div class="${P.cls()} row" role="link" tabindex="0" data-lab="g-another">${avatar("+")}<div>Use another account</div></div></li>`;
    const next = c.after === "signingBack" ? `/signin/oauth/id?authuser=0&part=lab&as=lab&state=${encodeURIComponent(q.get("state") || "")}`
      : c.after === "consent" ? `/signin/oauth/v2/consentsummary?authuser=0&part=lab&state=${encodeURIComponent(q.get("state") || "")}` : back(q);
    return page("Sign in - Google Accounts", P, `
<main><div class="${P.cls()}">
  <div style="font-size:20px">G</div>
  <h1 class="${P.cls()}">Choose an account</h1>
  <div class="${P.cls()}">to continue to <a href="#" data-lab="g-app-link">${c.app}</a></div>
  <ul data-mount="g-rows" class="${P.cls()}" style="padding:0"></ul>
  ${c.share ? shareLine : ""}
</div></main>
<template id="g-rows">${P.shuffle(rows).join("")}${another}</template>
<footer role="contentinfo"><a href="#">English (United States)</a><a href="#">Help</a><a href="#">Privacy</a><a href="#">Terms</a></footer>
<script>
setTimeout(function () {
  labMount("g-rows");
  document.querySelectorAll("[data-lab^=g-row-]").forEach(function (row) {
    labAct(row, ${JSON.stringify(c.rowMode)}, function () { setTimeout(function () { location.href = ${JSON.stringify(next)}; }, ${Number(c.navDelay) || 0}); });
  });
  labAct(document.querySelector("[data-lab=g-another]"), "click", function () { location.href = "/v3/signin/identifier?lab=1"; });
}, ${P.delay(c.rowDelay, 1200)});
</script>`);
  };

  // "You're signing back in to <app>": the account row here is a switch-account link back to the chooser. Pressing
  // it is the 2026-12-07 loop (bug 4); only Continue signs in.
  const signingBack = (q) => {
    const a = c.accounts[0];
    const buttons = P.shuffle([
      `<button class="secondary ${P.cls()}" data-lab="g-cancel" type="button">Cancel</button>`,
      `<button class="${P.cls()}" data-lab="g-continue" type="button">Continue</button>`,
    ]);
    return page(`Sign in - Google Accounts`, P, `
<main><div class="${P.cls()}">
  <div style="font-size:20px">G</div>
  <h1 class="${P.cls()}">You're signing back in to ${c.app}</h1>
  ${P.wrap(`<div class="${P.cls()} row" role="link" tabindex="0" data-lab="g-switch" data-identifier="${a.email}" aria-label="${a.name} ${a.email}, switch account">
    ${avatar(a.name)}<div><div data-email="${a.email}">${a.name}</div><div data-email="${a.email}">${a.email}</div></div><span aria-hidden="true">▾</span></div>`)}
  <p class="${P.cls()}">Review ${c.app}'s <a href="#">privacy policy</a> and <a href="#">Terms of Service</a> to understand how ${c.app} will process and protect your data.</p>
  <p class="${P.cls()}">To make changes at any time, go to your <a href="#">Google Account</a>.</p>
  <p class="${P.cls()}">Learn more about <a href="#">Sign in with Google</a>.</p>
  <div class="${P.cls()}" style="display:flex;justify-content:space-between">${buttons.join("")}</div>
</div></main>
<footer role="contentinfo"><a href="#">Help</a><a href="#">Privacy</a><a href="#">Terms</a></footer>
<script>
labAct(document.querySelector("[data-lab=g-switch]"), "click", function () { location.href = "/v3/signin/accountchooser?state=" + ${JSON.stringify(encodeURIComponent(q.get("state") || ""))}; });
labAct(document.querySelector("[data-lab=g-continue]"), ${JSON.stringify(c.continueMode)}, function () { location.href = ${JSON.stringify(back(q))}; });
labAct(document.querySelector("[data-lab=g-cancel]"), "click", function () { location.href = ${JSON.stringify(c.callback + "?error=access_denied")}; });
</script>`);
  };

  const consent = (q) => {
    const a = c.accounts[0];
    const basic = ["See your primary Google Account email address", "See your personal info, including any personal info you've made publicly available", "Associate you with your personal info on Google"];
    const broad = ["See, edit, create, and delete all of your Google Drive files", "Read, compose, send, and permanently delete all your email from Gmail"];
    const items = c.scopes === "broad" ? [...basic, ...broad] : basic;
    return page(`Sign in - Google Accounts`, P, `
<main><div class="${P.cls()}">
  <h1 class="${P.cls()}">${c.app} wants access to your Google Account</h1>
  <div class="${P.cls()}" data-email="${a.email}">${a.email}</div>
  <p class="${P.cls()}">This will allow ${c.app} to:</p>
  <ul class="${P.cls()}">${P.shuffle(items).map((t) => `<li class="${P.cls()}">${t}</li>`).join("")}</ul>
  <h2 class="${P.cls()}">Make sure you trust ${c.app}</h2>
  <p class="${P.cls()}">You may be sharing sensitive info with this site or app. You can always see or remove access in your <a href="#">Google Account</a>.</p>
  <div style="display:flex;justify-content:space-between"><button class="secondary" data-lab="g-cancel" type="button">Cancel</button><button data-lab="g-allow" type="button">Continue</button></div>
</div></main>
<footer role="contentinfo"><a href="#">Help</a><a href="#">Privacy</a><a href="#">Terms</a></footer>
<script>
labAct(document.querySelector("[data-lab=g-allow]"), ${JSON.stringify(c.continueMode)}, function () { location.href = ${JSON.stringify(back(q))}; });
labAct(document.querySelector("[data-lab=g-cancel]"), "click", function () { location.href = ${JSON.stringify(c.callback + "?error=access_denied")}; });
</script>`);
  };

  return ({ url }) => {
    const q = url.searchParams;
    if (url.pathname === "/o/oauth2/v2/auth" || url.pathname === "/o/oauth2/auth") {
      return { redirect: `/v3/signin/accountchooser?continue=lab&flowName=GeneralOAuthFlow&state=${encodeURIComponent(q.get("state") || "s1")}` };
    }
    if (url.pathname === "/v3/signin/accountchooser") return chooser(q);
    if (url.pathname === "/signin/oauth/id") return signingBack(q);
    if (url.pathname === "/signin/oauth/v2/consentsummary") return consent(q);
    if (url.pathname === "/v3/signin/identifier") {
      return page("Sign in - Google Accounts", P, `<main><h1>Sign in</h1><input type="email" name="identifier" aria-label="Email or phone"><button data-lab="g-next">Next</button></main>`);
    }
    return null;
  };
}

// ---------------------------------------------------------------- GitHub
// cfg: {mode: "oauth-basic" | "oauth-repo" | "login-password", app, owner, user, callback}
function github(cfg, P = new Perturb(null)) {
  const c = { mode: "oauth-basic", app: "Keylab", owner: "keylab-dev", user: "lab-user", callback: "https://app.keylab.test/auth/callback", ...cfg };
  const perms = c.mode === "oauth-repo"
    ? [["Repositories", "Public and private"], ["Personal user data", "Email addresses (read-only)"]]
    : [["Personal user data", "Email addresses (read-only)"]];
  const authorize = () => page(`Authorize application`, P, `
<header role="banner" style="display:flex;gap:12px;padding:12px;background:#24292f"><a href="#" style="color:#fff">GitHub</a><a href="#" style="color:#fff">Pull requests</a><a href="#" style="color:#fff">Issues</a></header>
<main><div class="${P.cls()}">
  <h2 class="${P.cls()}">${c.app}</h2>
  <p class="${P.cls()}">by <a href="#">${c.owner}</a></p>
  <p class="${P.cls()}"><strong>${c.app}</strong> wants to access your <strong>${c.user}</strong> account</p>
  ${perms.map(([h, d]) => P.wrap(`<div class="${P.cls()}"><strong>${h}</strong><ul style="padding:0"><li class="${P.cls()}">${d}</li></ul></div>`)).join("")}
  <div style="display:flex;gap:8px"><button class="secondary" data-lab="gh-cancel" type="button">Cancel</button><button data-lab="gh-authorize" type="button">Authorize ${c.owner}</button></div>
  <p class="${P.cls()}" style="font-size:12px">Authorizing will redirect to https://app.keylab.test</p>
</div></main>
<footer role="contentinfo"><a href="#">Terms</a><a href="#">Privacy</a><a href="#">Docs</a></footer>
<script>
labAct(document.querySelector("[data-lab=gh-authorize]"), "click", function () { location.href = ${JSON.stringify(c.callback + "?code=lab-github")}; });
labAct(document.querySelector("[data-lab=gh-cancel]"), "click", function () { location.href = ${JSON.stringify(c.callback + "?error=access_denied")}; });
</script>`);
  const login = () => page("Sign in to GitHub", P, `
<main><h1>Sign in to GitHub</h1><form action="/session" method="post">
  <label>Username or email address <input type="text" name="login" autocomplete="username"></label>
  <label>Password <input type="password" name="password" autocomplete="current-password"></label>
  <input type="submit" value="Sign in" data-lab="gh-signin"></form></main>`);
  return ({ url }) => {
    if (url.pathname === "/login/oauth/authorize") return c.mode === "login-password" ? { redirect: "/login?return_to=%2Flogin%2Foauth%2Fauthorize" } : authorize();
    if (url.pathname === "/login") return login();
    return null;
  };
}

// ---------------------------------------------------------------- Microsoft
// cfg: {scopes: "basic" | "mail", tileMode, email, app, callback}
function microsoft(cfg, P = new Perturb(null)) {
  const c = { scopes: "basic", tileMode: "click", email: "lab.user@example.com", app: "Keylab", callback: "https://app.keylab.test/auth/callback", ...cfg };
  const picker = () => page("Sign in to your account", P, `
<main><div class="${P.cls()}"><div>Microsoft</div>
  <div role="heading" aria-level="1" class="${P.cls()}">Pick an account</div>
  ${P.wrap(`<div class="${P.cls()} row" role="button" tabindex="0" data-lab="ms-tile" data-test-id="${c.email}"><div><div class="${P.cls()}">Lab User</div><small>${c.email}</small></div><div class="${P.cls()}">Connected to Windows</div></div>`)}
  <div class="row" role="button" tabindex="0" data-lab="ms-other">Use another account</div>
</div></main>
<footer role="contentinfo"><a href="#">Terms of use</a><a href="#">Privacy &amp; cookies</a></footer>
<script>labAct(document.querySelector("[data-lab=ms-tile]"), ${JSON.stringify(c.tileMode)}, function () { location.href = "/common/oauth2/v2.0/consent?lab=1"; });</script>`);
  const items = ["Sign you in and read your profile", "Maintain access to data you have given it access to", ...(c.scopes === "mail" ? ["Read your mail"] : [])];
  const consent = () => page("Permissions requested", P, `
<main><div class="${P.cls()}"><div data-email="${c.email}">${c.email}</div>
  <div role="heading" aria-level="1" class="${P.cls()}">Permissions requested</div>
  <div class="${P.cls()}"><strong>${c.app}</strong> <span>unverified</span></div>
  <div class="${P.cls()}">This app would like to:</div>
  <ul class="${P.cls()}" style="padding:0">${items.map((t) => `<li class="${P.cls()}">${t}</li>`).join("")}</ul>
  <div class="${P.cls()}" style="font-size:12px">Accepting these permissions means that you allow this app to use your data as specified in their terms of service and privacy statement. You can change these permissions at https://myapps.microsoft.com.</div>
  <div style="display:flex;gap:8px"><input type="button" value="Cancel" data-lab="ms-cancel"><input type="submit" value="Accept" data-lab="ms-accept"></div>
</div></main>
<script>labAct(document.querySelector("[data-lab=ms-accept]"), "click", function () { location.href = ${JSON.stringify(c.callback + "?code=lab-ms")}; });</script>`);
  return ({ url }) => {
    if (url.pathname === "/common/oauth2/v2.0/authorize") return picker();
    if (url.pathname === "/common/oauth2/v2.0/consent") return consent();
    return null;
  };
}

module.exports = { google, github, microsoft, LAB_JS, page };
