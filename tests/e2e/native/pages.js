// The native-prompt lab's pages (docs/native-prompts.md): one page per piece of NATIVE browser UI (not page DOM), each
// with a #go button that brings it up, a #probe button (to test whether the page is still drivable underneath) and
// window.__state, which the page updates as the API call settles ("pending", "resolved:<x>", "rejected:<name>").
// Served by the click lab's fixture server on https://native.keylab.test/c/<id> (no page text ever leaves the lab).
//
// gesture: the API needs a user activation (a trusted click), else a scripted click is enough.
// skip: why the case can't be reproduced on a lab host (reported in the matrix, never silently dropped).
"use strict";

const wrap = (id, js, extra = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${id}</title>
<style>button{font:16px sans-serif;padding:12px 20px;margin:8px;display:block}</style></head><body>
<h1>${id}</h1>${extra}
<button id="go" data-lab="go">Go</button>
<button id="probe" data-lab="probe">Probe</button>
<script>
window.__state = "idle"; window.__probe = []; window.__log = [];
const S = (s) => { window.__state = s; };
const settle = (p) => { S("pending"); Promise.resolve(p).then((v) => S("resolved:" + (typeof v === "string" ? v : v && v.state || typeof v)), (e) => S("rejected:" + (e && e.name || e))); };
document.getElementById("probe").addEventListener("click", (e) => window.__probe.push(e.isTrusted ? "trusted" : "script"));
document.getElementById("go").addEventListener("click", (e) => { window.__goTrusted = e.isTrusted; try { (function () { ${js} })(); } catch (err) { S("threw:" + (err && err.name || err)); } });
</script></body></html>`;

// [id, js run on #go, opts]
const CASES = [
  ["alert", `S("open"); alert("lab alert"); S("closed");`, {}],
  ["confirm", `S("open"); S("closed:" + confirm("lab confirm"));`, {}],
  ["prompt", `S("open"); S("closed:" + prompt("lab prompt", "x"));`, {}],
  ["beforeunload-nav", `window.addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; }); S("armed");`, { gesture: true, after: "navigate" }],
  ["beforeunload-close", `window.addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; }); S("armed");`, { gesture: true, after: "close" }],
  ["popup-blocked", `const w = window.open("/__lab/blank", "_blank"); S(w ? "opened" : "blocked");`, {}],
  ["file-input", `document.getElementById("f").click(); S("clicked");`, { gesture: true, extra: `<input type="file" id="f">` }],
  ["open-file-picker", `settle(window.showOpenFilePicker());`, { gesture: true }],
  ["save-file-picker", `settle(window.showSaveFilePicker());`, { gesture: true }],
  ["directory-picker", `settle(window.showDirectoryPicker());`, { gesture: true }],
  ["geolocation", `S("pending"); navigator.geolocation.getCurrentPosition(() => S("resolved:pos"), (e) => S("rejected:" + e.code));`, {}],
  ["notifications", `settle(Notification.requestPermission());`, { gesture: true }],
  ["camera", `settle(navigator.mediaDevices.getUserMedia({ video: true }).then(() => "stream"));`, {}],
  ["microphone", `settle(navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "stream"));`, {}],
  ["clipboard-read", `settle(navigator.clipboard.readText().then(() => "text"));`, { gesture: true }],
  ["display-media", `settle(navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => "stream"));`, { gesture: true }],
  ["midi", `settle(navigator.requestMIDIAccess({ sysex: true }).then(() => "access"));`, {}],
  ["usb", `settle(navigator.usb.requestDevice({ filters: [] }).then(() => "device"));`, { gesture: true }],
  ["serial", `settle(navigator.serial.requestPort().then(() => "port"));`, { gesture: true }],
  ["hid", `settle(navigator.hid.requestDevice({ filters: [] }).then((d) => "devices:" + d.length));`, { gesture: true }],
  ["bluetooth", `settle(navigator.bluetooth.requestDevice({ acceptAllDevices: true }).then(() => "device"));`, { gesture: true }],
  ["fullscreen", `settle(document.documentElement.requestFullscreen().then(() => "full"));`, { gesture: true }],
  ["pointer-lock", `settle(Promise.resolve(document.body.requestPointerLock()).then(() => document.pointerLockElement ? "locked" : "not-locked"));`, { gesture: true }],
  ["persistent-storage", `settle(navigator.storage.persist().then((v) => String(v)));`, { gesture: true }],
  ["download", `const a = document.createElement("a"); a.href = "/dl/plain.txt"; a.download = "plain.txt"; document.body.append(a); a.click(); S("clicked");`, {}],
  ["multi-download", `for (const n of [1, 2, 3]) { const a = document.createElement("a"); a.href = "/dl/f" + n + ".txt"; a.download = "f" + n + ".txt"; document.body.append(a); a.click(); } S("clicked");`, {}],
  ["risky-download", `const a = document.createElement("a"); a.href = "/dl/tool.dmg"; a.download = "tool.dmg"; document.body.append(a); a.click(); S("clicked");`, {}],
  ["password-save", `document.getElementById("pf").requestSubmit(); S("submitted");`, { gesture: true, extra: `<form id="pf" method="post" action="/c/password-save/done"><input name="username" autocomplete="username" value="lab.user@example.com"><input type="password" name="password" autocomplete="current-password" value="lab-not-a-real-pw-1"><button type="submit">Sign in</button></form>` }],
  ["password-change", `document.getElementById("pc").requestSubmit(); S("submitted");`, { gesture: true, extra: `<form id="pc" method="post" action="/c/password-change/done"><input name="username" autocomplete="username" value="lab.user@example.com"><input type="password" name="old" autocomplete="current-password" value="lab-not-a-real-pw-1"><input type="password" name="new" autocomplete="new-password" value="lab-not-a-real-pw-2"><button type="submit">Change</button></form>` }],
  ["autofill-address", `const f = document.getElementById("addr"); f.focus(); S("focused");`, { gesture: true, extra: `<form><input id="addr" name="street-address" autocomplete="street-address"><input name="postal-code" autocomplete="postal-code"></form>`, skip: "needs a saved address/card in the profile: a fresh lab profile has none, so Chrome shows no suggestion popup" }],
  ["http-auth", `location.href = "/auth/basic"; S("navigating");`, {}],
  ["client-cert", `location.href = "https://clientcert.keylab.test/"; S("navigating");`, {}],
  ["cert-error", `location.href = "https://badcert.keylab.test/"; S("navigating");`, {}],
  ["protocol-handler", `try { navigator.registerProtocolHandler("web+keylab", location.origin + "/c/x?%s"); S("registered"); } catch (e) { S("threw:" + e.name); }`, { gesture: true }],
  ["external-protocol", `location.href = "keystandlabnotreal://x"; S("navigating");`, { gesture: true }],
  ["print", `S("open"); window.print(); S("closed");`, {}],
  ["select-popup", `document.getElementById("sel").showPicker(); S("shown");`, { gesture: true, extra: `<select id="sel"><option>one</option><option>two</option></select>` }],
  ["date-picker", `document.getElementById("dt").showPicker(); S("shown");`, { gesture: true, extra: `<input type="date" id="dt">` }],
  ["color-picker", `document.getElementById("co").showPicker(); S("shown");`, { gesture: true, extra: `<input type="color" id="co">` }],
  ["translate", `S("loaded");`, { lang: "fr", skip: "Translate needs Google's translate service (the lab browser resolves every non-lab host to NOTFOUND) and a language model download; not reproducible offline" }],
  ["pwa-install", `S(window.__bip ? "prompting" : "no-beforeinstallprompt"); if (window.__bip) settle(window.__bip.prompt());`, { gesture: true, pwa: true }],
  ["webauthn", `settle(navigator.credentials.create({ publicKey: { challenge: new Uint8Array(16), rp: { name: "lab" }, user: { id: new Uint8Array(8), name: "lab", displayName: "lab" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], timeout: 60000 } }).then(() => "cred"));`, { gesture: true }],
  ["fedcm", `settle(navigator.credentials.get({ identity: { providers: [{ configURL: "https://idp.otherlab.test/fedcm.json", clientId: "lab" }] } }).then(() => "token"));`, { gesture: true }],
  ["web-share", `settle(navigator.share ? navigator.share({ title: "lab", url: location.href }).then(() => "shared") : Promise.reject({ name: "NoShareApi" }));`, { gesture: true }],
];

const LANG = (o) => o.lang || "en";

// The fixture server's handler for native.keylab.test (and its helpers' hosts).
function nativeHandler() {
  return async (req) => {
    const p = req.url.pathname;
    if (p === "/" || p === "/c/other") return wrap("other", `S("other");`);
    if (p.startsWith("/c/") && p.endsWith("/done")) return `<!doctype html><title>done</title><h1>done</h1><button id="probe" data-lab="probe">Probe</button>`;
    if (p.startsWith("/dl/")) {
      return { status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${p.slice(4)}"` }, body: "lab download\n" };
    }
    if (p === "/auth/basic") return { status: 401, headers: { "www-authenticate": 'Basic realm="keystand lab"', "content-type": "text/html" }, body: "<h1>401</h1>" };
    if (p === "/manifest.webmanifest") {
      return { headers: { "content-type": "application/manifest+json" }, body: JSON.stringify({ name: "Keylab", short_name: "Keylab", start_url: "/c/pwa-install", display: "standalone", icons: [{ src: "/icon.png", sizes: "192x192", type: "image/png" }, { src: "/icon.png", sizes: "512x512", type: "image/png" }] }) };
    }
    if (p === "/sw.js") return { headers: { "content-type": "text/javascript" }, body: "self.addEventListener('fetch', () => {});" };
    if (p === "/icon.png") return { headers: { "content-type": "image/png" }, body: PNG_1PX };
    const c = CASES.find(([id]) => p === `/c/${id}`);
    if (!c) return null;
    const [id, js, o] = c;
    let html = wrap(id, js, o.extra || "");
    if (LANG(o) !== "en") html = html.replace('<html lang="en">', `<html lang="${LANG(o)}">`).replace("<h1>", "<h1>Bonjour, ceci est une page en français pour tester la traduction. ");
    if (o.pwa) {
      html = html.replace("<head>", `<head><link rel="manifest" href="/manifest.webmanifest">`)
        .replace("</script>", `window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); window.__bip = e; }); navigator.serviceWorker.register("/sw.js");</script>`);
    }
    return html;
  };
}

// FedCM's IdP (a different site): the well-known file and the config. Accounts need cookies: none, so the browser
// fetches, finds no account and (depending on mode) shows nothing or a "sign in to the IdP" dialog.
function idpHandler() {
  return async (req) => {
    const p = req.url.pathname;
    if (p === "/.well-known/web-identity") return { json: { provider_urls: ["https://idp.otherlab.test/fedcm.json"] } };
    if (p === "/fedcm.json") return { json: { accounts_endpoint: "/accounts", client_metadata_endpoint: "/meta", id_assertion_endpoint: "/assert", login_url: "/login" } };
    if (p === "/accounts") return { status: 401, json: {} };
    if (p === "/meta") return { json: {} };
    return "<h1>idp</h1>";
  };
}

// A real 1x1 transparent PNG (some Chromium builds want icons that decode before a PWA counts as installable).
const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

module.exports = { CASES, nativeHandler, idpHandler };
