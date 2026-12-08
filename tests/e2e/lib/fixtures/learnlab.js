// "Learnlab": the pages that blocked recipe-learning runs on real sites on 2026-12-07, rebuilt at
// https://learn.keylab.test (session domains ["keylab.test"]):
//   /hb/keys?v=plain       Hyperbolic: "Create API Key" mints on its first click (no dialog) and shows the key inline
//   /hb/keys?v=hover-css   ... and the button is opacity 0 until its card is hovered (CSS :hover, Tailwind-style)
//   /hb/keys?v=hover-js    ... revealed by the card's mouseenter handler (React hover state)
//   /hb/keys?v=decoy       an opacity-0 "Create API Key" with no hover rule: a decoy, never clicked
//   /hb/keys?v=opener      "Create API key" with aria-haspopup opens a dialog (name field + Create): the opener
//   /hb/keys?v=bare        a bare "+ New" on the keys page that mints at once
//   /nv                    NVIDIA: an email-first sign-in rendered by the app (no login URL, no password field)
//   /nov/user/oauth_signup Novita: the OAuth sign-up step with a terms checkbox, under a cookie banner (in a shadow
//                          root) whose "Reject optional" does nothing; its × closes it
//   /kimi/login            Kimi: email + "Send code" that stays disabled until the terms box in the same form is ticked
//   /redir                 a redirect to app.otherlab.test (a host outside the session's domains)
// Every control carries data-lab; the server counts mint requests.
"use strict";
const { fakeKey } = require("./keylab.js");

const HOST = "learn.keylab.test";
const OTHER = "app.otherlab.test";
const DOMAINS = ["keylab.test"];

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
function mint(where) {
  return fetch("/api/mint", { method: "POST" }).then(function (r) { return r.json(); }).then(function (k) {
    where.append(h("p", {}, "Your new API key: ", h("code", { "data-lab": "new-key", text: k.key })));
  });
}
</script>`;

const page = (title, body, head = "") => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:14px/1.45 system-ui,sans-serif;margin:0}.shell{display:flex;min-height:100vh}nav{width:180px;background:#f6f6f8;padding:16px;display:flex;flex-direction:column;gap:8px}
main{flex:1;padding:24px 32px}button{padding:6px 14px;border-radius:6px;border:1px solid #888;background:#fff;cursor:pointer}
.card{border:1px solid #ddd;border-radius:10px;padding:18px;display:flex;gap:12px;align-items:center;width:420px}
[role=dialog]{position:fixed;top:15%;left:50%;transform:translateX(-50%);background:#fff;border:1px solid #999;border-radius:10px;padding:20px;min-width:360px;z-index:50}</style>
${H_JS}${head}</head><body>${body}</body></html>`;

const appNav = `<nav><a href="/hb/">Overview</a><a href="/hb/keys" aria-current="page">API Keys</a><a href="/hb/usage">Usage</a><a href="/hb/billing">Billing</a><a href="/hb/settings">Settings</a></nav>`;

function keysPage(v) {
  const css = v === "hover-css"
    ? `<style>.card .create{opacity:0;transition:opacity .25s ease}.card:hover .create{opacity:1}</style>` : "";
  let control;
  if (v === "plain" || v === "hover-css") control = `<button class="create" data-lab="mint" onclick="mint(document.getElementById('out'))">Create API Key</button>`;
  else if (v === "hover-js") {
    control = `<button class="create" data-lab="mint" style="opacity:0;transition:opacity .2s" onclick="mint(document.getElementById('out'))">Create API Key</button>`;
  } else if (v === "decoy") control = `<button data-lab="decoy" style="opacity:0" onclick="mint(document.getElementById('out'))">Create API Key</button>`;
  else if (v === "bare") control = `<button data-lab="mint" onclick="mint(document.getElementById('out'))">+ New</button>`;
  else if (v === "opener") control = `<button data-lab="opener" aria-haspopup="dialog" onclick="openForm()">Create API key</button>`;
  else if (v === "masked") control = `<button data-lab="opener" aria-haspopup="dialog" onclick="openForm('masked')">Create API key</button>`;
  else if (v === "inline") control = `<button data-lab="opener" onclick="openInline()">Create API key</button>`;
  const js = `<script>
${v === "hover-js" ? `var card = document.getElementById("card"); card.addEventListener("mouseenter", function () { card.querySelector(".create").style.opacity = "1"; });` : ""}
function openForm(kind) {
  if (document.querySelector("[role=dialog]")) return;
  var name = h("input", { name: "name", "data-lab": "name-input", placeholder: "My key" });
  var box = h("div", { role: "dialog", "aria-modal": "true", "aria-label": "Create API key" }, h("h2", { text: "Create API key" }),
    h("label", {}, "Name ", name), h("button", { "data-lab": "mint", onclick: function () { kind === "masked" ? mintMasked(box) : mint(box); } }, "Create"));
  document.body.append(box);
}
// Hyperbolic: the same dialog then shows the new key masked; its eye button swaps the mask for the key in place
function mintMasked(box) {
  return fetch("/api/mint", { method: "POST" }).then(function (r) { return r.json(); }).then(function (k) {
    box.textContent = "";
    var shown = h("span", { "data-lab": "masked-key" }, "••••••••••••••••");
    box.append(h("h2", { text: "Your API key" }), shown,
      h("button", { "aria-label": "Show key", "data-lab": "eye", onclick: function () { shown.textContent = k.key; } }, "👁"),
      h("button", { "data-lab": "done", onclick: function () { box.remove(); } }, "Done"));
  });
}
// Spider: the create form opens inline, its name already filled in
function openInline() {
  if (document.getElementById("inline")) return;
  var name = h("input", { name: "name", "data-lab": "name-input", value: "Default key" });
  var f = h("form", { id: "inline", onsubmit: function (e) { e.preventDefault(); } }, h("label", {}, "Key name ", name),
    h("button", { type: "button", "data-lab": "mint", onclick: function () { mint(f); } }, "Create"));
  document.getElementById("out").append(f);
}
</script>`;
  return page("API Keys · Learnlab", `<div class="shell">${appNav}<main><h1>API Keys</h1>
<div class="card" id="card"><span>Keys let your apps call the API.</span>${control}</div><div id="out"></div></main></div>${js}`, css);
}

// NVIDIA-style: the app renders its own email-first sign-in (no /login in the URL, no password field yet)
const nvPage = () => page("Labvidia", `<div id="app">Loading…</div>
<script>setTimeout(function () {
  var app = document.getElementById("app");
  app.textContent = "";
  app.append(h("div", { style: "max-width:360px;margin:80px auto;display:flex;flex-direction:column;gap:12px" },
    h("h2", { text: "Welcome to Labvidia" }),
    h("label", {}, "Email ", h("input", { type: "email", name: "email", "data-lab": "nv-email", autocomplete: "username" })),
    h("button", { "data-lab": "nv-next", type: "button" }, "Next")));
}, 300);</script>`);

// Novita-style: the sign-up step after a first OAuth sign-in, under a cookie banner in a shadow root
const novPage = () => page("Novita Lab", `<main style="max-width:420px;margin:60px auto">
<h2>Complete your account</h2>
<form onsubmit="return false" style="display:flex;flex-direction:column;gap:12px">
  <label>Email <input type="email" name="email" value="lab.user@example.com" readonly data-lab="nov-email"></label>
  <label><input type="checkbox" id="tos" required data-lab="nov-terms"> I agree to the <a href="/nov/terms">Terms of Service</a></label>
  <button type="submit" data-lab="nov-submit" onclick="if (document.getElementById('tos').checked) location.href='/nov/console'">Sign up</button>
</form></main>
<lab-cookies data-lab="cookie-banner" style="position:fixed;left:0;right:0;bottom:0;z-index:99"></lab-cookies>
<script>
customElements.define("lab-cookies", class extends HTMLElement {
  connectedCallback() {
    var root = this.attachShadow({ mode: "open" });
    var host = this;
    root.append(h("div", { style: "background:#fffbe6;padding:28px;border-top:1px solid #cc9" },
      h("p", { text: "We use cookies and similar tracking technologies to improve your experience." }),
      h("button", { "data-lab": "cookie-accept", onclick: function () { host.remove(); } }, "Accept all"),
      h("button", { "data-lab": "cookie-reject", onclick: function () {} }, "Reject optional"),
      h("button", { "data-lab": "cookie-close", "aria-label": "Close", onclick: function () { host.style.display = "none"; } }, "×")));
  }
});
</script>`);

// Fade-ins driven by requestAnimationFrame (framer-motion / Motion, Headless UI, react-spring): a hidden tab never
// runs a frame, so they stay at opacity 0 until the tab is drawn (docs/tabs.md). /fade?v=...
//   raf-dialog   "Create API key" (aria-haspopup) opens a dialog that fades in from opacity 0 in a frame loop
//   class-dialog the same dialog, but Headless UI style: opacity-0 class, swapped for a CSS transition on the next frame
//   raf-button   Hyperbolic: "Create API Key" (mints on its first click) fades in on load in a frame loop
//   decoy        an opacity-0 "Create API Key" that never fades in (no animation, no hover rule)
// The fades start only after a delay (2.5 s), so the test can background the tab first.
function fadePage(v) {
  const css = `<style>.fade{opacity:0}.fade.in{opacity:1;transition:opacity .2s ease}</style>`;
  const js = `<script>
function rafFade(el) { // framer-motion style: start on the next frame, step opacity every frame for 200 ms
  el.style.opacity = "0";
  requestAnimationFrame(function (t0) {
    function step(t) { var p = Math.min(1, (t - t0) / 200); el.style.opacity = String(p); if (p < 1) requestAnimationFrame(step); }
    requestAnimationFrame(step);
  });
}
function openForm(kind) {
  if (document.querySelector("[role=dialog]")) return;
  var name = h("input", { name: "name", "data-lab": "name-input", placeholder: "My key" });
  var box = h("div", { role: "dialog", "aria-modal": "true", "aria-label": "Create API key", class: kind === "class" ? "fade" : "" },
    h("h2", { text: "Create API key" }), h("label", {}, "Name ", name),
    h("button", { "data-lab": "mint", onclick: function () { mint(box); } }, "Create"));
  document.body.append(box);
  if (kind === "class") requestAnimationFrame(function () { box.classList.add("in"); });
  else rafFade(box);
}
</script>`;
  let control = "";
  if (v === "raf-dialog") control = `<button data-lab="opener" aria-haspopup="dialog" onclick="setTimeout(function(){openForm('raf')}, 2500)">Create API key</button>`;
  else if (v === "class-dialog") control = `<button data-lab="opener" aria-haspopup="dialog" onclick="setTimeout(function(){openForm('class')}, 2500)">Create API key</button>`;
  else if (v === "raf-button") {
    control = `<button id="cb" data-lab="mint" style="opacity:0" onclick="mint(document.getElementById('out'))">Create API Key</button>
<script>setTimeout(function () { rafFade(document.getElementById("cb")); }, 1500);</script>`;
  } else if (v === "decoy") control = `<button data-lab="decoy" style="opacity:0" onclick="mint(document.getElementById('out'))">Create API Key</button>`;
  return page("API Keys · Learnlab", `<div class="shell">${appNav}<main><h1>API Keys</h1>
<div class="card" id="card"><span>Keys let your apps call the API.</span>${control}</div><div id="out"></div>
<button data-lab="usage" onclick="this.textContent = 'Usage shown'">Show usage</button></main></div>${js}`, css);
}

// Jina-style: an app page whose "Log in" opens a sign-in dialog (email first, no login URL)
const jinaPage = () => page("Labjina", `<div class="shell">${appNav}<main><h1>Embeddings</h1>
<button data-lab="login-open" onclick="openLogin()">Log in</button></main></div>
<script>
function openLogin() {
  document.body.append(h("div", { role: "dialog", "aria-modal": "true" },
    h("h2", { text: "Log in to Labjina" }),
    h("label", {}, "Email ", h("input", { type: "email", name: "email", "data-lab": "jina-email" })),
    h("button", { "data-lab": "jina-next", type: "button" }, "Continue")));
}
openLogin();
</script>`);

// Pages whose controls the snapshot used to miss (learning runs 2026-12-08). /snap?v=...
//   shadow     Jina-style: the sidebar and "Log in" live in an open shadow root of a web component
//   nohref     Zilliz-style: "Continue with Google/GitHub" are <a> elements with no href, a click handler and
//              cursor:pointer (and a Quasar-style sidebar item: role=listitem, tabindex=0)
//   frame      Weaviate-style: the sign-in form is in a same-origin iframe
//   ariahidden Ideogram-style: the app root keeps aria-hidden="true" a closed modal left behind (no modal open)
//   late       an SPA shell that draws its dashboard 2.5 s after load
//   modal      a real modal over an aria-hidden app root: only the modal is shown
function snapPage(v) {
  const done = `function (ev) { ev.currentTarget.textContent = "Pressed"; }`;
  if (v === "shadow") {
    return page("Labjina", `<lab-shell data-lab="shell"></lab-shell>
<script>customElements.define("lab-shell", class extends HTMLElement {
  connectedCallback() {
    var root = this.attachShadow({ mode: "open" });
    root.append(h("div", { class: "shell" },
      h("nav", {}, h("a", { href: "/snap?v=shadow#keys", "data-lab": "sh-keys" }, "API keys"), h("a", { href: "/snap?v=shadow#usage" }, "Usage")),
      h("main", {}, h("h1", { text: "Embeddings" }), h("button", { "data-lab": "sh-login", onclick: ${done} }, "Log in"))));
  }
});</script>`);
  }
  if (v === "nohref") {
    return page("Labzilliz", `<main style="max-width:380px;margin:60px auto;display:flex;flex-direction:column;gap:10px">
<h2>Welcome to Labzilliz</h2>
<a class="sso" data-lab="zl-google" style="cursor:pointer;border:1px solid #999;padding:8px">Continue with Google</a>
<a class="sso" data-lab="zl-github" style="cursor:pointer;border:1px solid #999;padding:8px">Continue with GitHub</a>
<div class="q-item" role="listitem" tabindex="0" data-lab="zl-side" style="cursor:pointer"><span>Billing</span></div>
</main>
<script>for (const a of document.querySelectorAll("a.sso, .q-item")) a.addEventListener("click", ${done});</script>`);
  }
  if (v === "frame") {
    return page("Labweaviate", `<main><h1>Labweaviate console</h1>
<iframe id="auth" src="/snap/frame" title="Sign in" style="width:420px;height:260px;border:1px solid #ccc"></iframe></main>`);
  }
  if (v === "ariahidden") {
    return page("Labideogram", `<div id="root" aria-hidden="true"><div class="shell">${appNav}<main><h1>Create</h1>
<button data-lab="ig-generate" onclick="this.textContent='Pressed'">Generate</button></main></div></div>`);
  }
  if (v === "modal") {
    return page("Labideogram", `<div id="root" aria-hidden="true"><div class="shell">${appNav}<main><h1>Create</h1>
<button data-lab="ig-behind">Generate</button></main></div></div>
<div role="dialog" aria-modal="true" aria-label="Welcome"><button data-lab="ig-close" onclick="this.textContent='Pressed'">Got it</button></div>`);
  }
  if (v === "late") {
    return page("Labideogram", `<div id="app"></div>
<script>setTimeout(function () {
  document.getElementById("app").append(h("div", { class: "shell" }, h("main", {}, h("h1", { text: "Dashboard" }),
    h("button", { "data-lab": "late-btn", onclick: function () { this.textContent = "Pressed"; } }, "New project"))));
}, 2500);</script>`);
  }
  return null;
}
const snapFrame = () => page("Sign in", `<form onsubmit="return false" style="display:flex;flex-direction:column;gap:8px;padding:12px">
<label>Email <input type="email" name="email" data-lab="wv-email"></label>
<button type="button" data-lab="wv-continue" onclick="this.textContent='Pressed'">Continue</button></form>`);

// Moonshot-style: one page for logging in and signing up; the terms box sits under the provider buttons, which act only
// once it is ticked. /ms/login?v=disabled: the button is disabled until then; v=toast: it is enabled, but a press
// without the tick only shows a toast (the "sso-no-effect" of the live run). Google "signs in" straight to the console.
const msPage = (v) => page("Labmoonshot", `<main style="max-width:400px;margin:60px auto">
<h2>${v === "disabled" ? "Log in or sign up" : "Welcome to Labmoonshot"}</h2>
<div class="login-box" style="display:flex;flex-direction:column;gap:10px">
  <button type="button" data-lab="ms-google" id="g" ${v === "disabled" ? "disabled" : ""}>Continue with Google</button>
  <label><input type="checkbox" id="agree" data-lab="ms-terms"> I have read and agree to the <a href="/ms/terms">Terms of Service</a> and <a href="/ms/privacy">Privacy Policy</a></label>
  <p id="toast" role="status"></p>
</div></main>
<script>
var agree = document.getElementById("agree"), g = document.getElementById("g");
agree.addEventListener("change", function () { if (${JSON.stringify(v)} === "disabled") g.disabled = !agree.checked; });
g.addEventListener("click", function () {
  if (!agree.checked) { document.getElementById("toast").textContent = "Please agree to the terms first"; return; }
  location.href = "/ms/console";
});
</script>`);

// Kimi-style (platform.kimi.ai, 2026-12-08): one page for logging in and signing up. An email box and a code box,
// "Send code" disabled until the "Agree to Platform Terms" box in the same form is ticked, a "Log in" that waits for
// the code, and a Google button in its own block (not beside the terms box).
const kimiPage = () => page("Labkimi", `<main style="max-width:400px;margin:60px auto">
<h2>Log in to Labkimi Platform</h2>
<div class="card"><form onsubmit="return false" style="display:flex;flex-direction:column;gap:10px">
  <label>Email <input type="email" name="email" data-lab="km-email"></label>
  <div><input name="code" autocomplete="one-time-code" placeholder="Verification code" data-lab="km-code">
    <button type="button" id="send" data-lab="km-send" disabled>Send code</button></div>
  <label><input type="checkbox" id="agree" data-lab="km-terms"> Agree to <a href="/kimi/terms">Platform Terms</a></label>
  <button type="submit" data-lab="km-login" disabled>Log in</button>
  <p id="sent" role="status"></p>
</form></div></main>
<aside style="max-width:400px;margin:20px auto"><p>Or</p><button type="button" data-lab="km-google">Continue with Google</button></aside>
<script>
var agree = document.getElementById("agree"), send = document.getElementById("send");
agree.addEventListener("change", function () { send.disabled = !agree.checked; });
send.addEventListener("click", function () { if (agree.checked) document.getElementById("sent").textContent = "Code sent"; });
</script>`);

const consolePage = () => page("Console · Novita Lab", `<div class="shell">${appNav}<main><h1>Console</h1><button data-lab="sign-out">Sign out</button></main></div>`);

function learnlab() {
  const state = { mintRequests: 0, keys: [] };
  const handler = ({ method, url }) => {
    const p = url.pathname;
    if (p === "/hb/keys") return keysPage(url.searchParams.get("v") || "plain");
    if (p === "/fade/keys") return fadePage(url.searchParams.get("v") || "raf-dialog");
    if (p === "/jina") return jinaPage();
    if (p === "/snap") return snapPage(url.searchParams.get("v") || "shadow");
    if (p === "/snap/frame") return snapFrame();
    if (p === "/blank") return page("Elsewhere · Learnlab", "<main><h1>Another page</h1></main>");
    if (p === "/api/mint" && method === "POST") {
      state.mintRequests++;
      const key = fakeKey();
      state.keys.push(key);
      return { json: { key } };
    }
    if (p === "/nv") return nvPage();
    if (p === "/nov/user/oauth_signup") return novPage();
    if (p === "/nov/console" || p === "/ms/console") return consolePage();
    if (p === "/ms/login") return msPage(url.searchParams.get("v") || "toast");
    if (p === "/kimi/login") return kimiPage();
    if (p === "/redir") return { redirect: `https://${OTHER}/landing` };
    return null;
  };
  const other = ({ url }) => (url.pathname === "/landing" ? page("Elsewhere", "<main><h1>Somewhere else</h1></main>") : null);
  return { handler, other, state };
}

module.exports = { learnlab, HOST, OTHER, DOMAINS };
