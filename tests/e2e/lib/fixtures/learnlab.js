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
  const js = `<script>
${v === "hover-js" ? `var card = document.getElementById("card"); card.addEventListener("mouseenter", function () { card.querySelector(".create").style.opacity = "1"; });` : ""}
function openForm() {
  if (document.querySelector("[role=dialog]")) return;
  var name = h("input", { name: "name", "data-lab": "name-input", placeholder: "My key" });
  var box = h("div", { role: "dialog", "aria-modal": "true", "aria-label": "Create API key" }, h("h2", { text: "Create API key" }),
    h("label", {}, "Name ", name), h("button", { "data-lab": "mint", onclick: function () { mint(box); } }, "Create"));
  document.body.append(box);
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

const consolePage = () => page("Console · Novita Lab", `<div class="shell">${appNav}<main><h1>Console</h1><button data-lab="sign-out">Sign out</button></main></div>`);

function learnlab() {
  const state = { mintRequests: 0, keys: [] };
  const handler = ({ method, url }) => {
    const p = url.pathname;
    if (p === "/hb/keys") return keysPage(url.searchParams.get("v") || "plain");
    if (p === "/fade/keys") return fadePage(url.searchParams.get("v") || "raf-dialog");
    if (p === "/jina") return jinaPage();
    if (p === "/blank") return page("Elsewhere · Learnlab", "<main><h1>Another page</h1></main>");
    if (p === "/api/mint" && method === "POST") {
      state.mintRequests++;
      const key = fakeKey();
      state.keys.push(key);
      return { json: { key } };
    }
    if (p === "/nv") return nvPage();
    if (p === "/nov/user/oauth_signup") return novPage();
    if (p === "/nov/console") return consolePage();
    if (p === "/redir") return { redirect: `https://${OTHER}/landing` };
    return null;
  };
  const other = ({ url }) => (url.pathname === "/landing" ? page("Elsewhere", "<main><h1>Somewhere else</h1></main>") : null);
  return { handler, other, state };
}

module.exports = { learnlab, HOST, OTHER, DOMAINS };
