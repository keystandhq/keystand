// A CAPTCHA after a send / submit press (Kimi, 2026-12-08; docs/agent-sign-in.md "A CAPTCHA after a press"):
// extension/signin.js's stop line against fixture pages for each vendor (frames by host, containers by id/class, a
// challenge's words, a modal appended late, a shadow root), the hidden / idle ones that must NOT stop, and
// background.js trySignIn with a fake chrome: stop right after the press, no mail wait, never press again, the hold on
// the next call, and the facts a no-code stop carries. No browser, no network; placeholder sitekeys only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const mini = require("./minidom.js");
const S = require("../extension/signin.js");

// Layout from inline style (as tests/signin.test.js does): width/height default to 300x100 when visible.
mini.Element.prototype.styleOf = function (prop) {
  const m = String(this.getAttribute("style") || "").match(new RegExp("(?:^|;)\\s*" + prop + "\\s*:\\s*([^;]+)", "i"));
  return m ? m[1].trim() : null;
};
mini.Element.prototype.getBoundingClientRect = function () {
  if (!this.isVisible) return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  let top = 0, left = 0;
  for (let n = this; n; n = n.parentElement) { top += parseFloat(n.styleOf("top")) || 0; left += parseFloat(n.styleOf("left")) || 0; }
  const w = this.styleOf("width"), h = this.styleOf("height");
  const width = w != null ? parseFloat(w) : 300, height = h != null ? parseFloat(h) : 100;
  return { top, left, width, height, bottom: top + height, right: left + width };
};
globalThis.getComputedStyle = (el) => {
  let visibility = "visible";
  for (let n = el; n; n = n.parentElement) { const v = n.styleOf && n.styleOf("visibility"); if (v) { visibility = v; break; } }
  return { display: (el.styleOf && el.styleOf("display")) || "block", visibility, opacity: (el.styleOf && el.styleOf("opacity")) || "1", cursor: "auto" };
};

const LOGIN = "https://platform.kimi.test/login";
const POL = { sign_in: true, sign_up: true, accept_terms: true, email_codes: true, magic_links: false, sso_providers: [] };
// Kimi's form: the email box, a code box beside it, Send code.
const page = (...extra) => ["body", ["h1", "Sign in"],
  ["div", {}, ["form", ["input", { type: "email", name: "email" }], ["input", { name: "code", placeholder: "Verification code" }],
    ["button", { type: "submit", id: "send" }, "Send code"]]], ...extra]; // (a block around the form: minidom ends block text with a newline)
const ARG = { where: "site", profile: "me@example.com", providers: [], listed: [], domains: ["kimi.test"], policy: POL, discover: true, tried: {} };
function look(tree, arg = {}) {
  const doc = mini.install(tree, { url: LOGIN });
  const clicks = [];
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => clicks.push(b.id));
  const res = S.signInPage({ ...ARG, ...arg });
  return { res, clicks, doc };
}

// One shown challenge per vendor, as their scripts draw it (a modal or an inline widget), plus the generic words.
const SHOWN = {
  "geetest v4 box": ["div", { class: "geetest_box_wrap" }, ["div", { class: "geetest_box" }, ["div", { class: "geetest_slider" }, ["div", { class: "geetest_btn" }]]]],
  "geetest v3 panel": ["div", { class: "geetest_panel geetest_wind" }, ["div", { class: "geetest_panel_box" }, ["canvas", {}]]],
  "geetest frame": ["iframe", { src: "https://static.geetest.com/static/lab/placeholder.html" }],
  "aliyun captcha 2.0": ["div", { id: "aliyunCaptcha-window-popup" }, ["div", { id: "aliyunCaptcha-sliding-body" }, ["div", { id: "aliyunCaptcha-sliding-slider" }]]],
  "aliyun nc slider": ["div", { id: "nc_1_wrapper", class: "nc_wrapper" }, ["span", { id: "nc_1_n1z", class: "nc_iconfont btn_slide" }, ">>"]],
  "tencent tcaptcha frame": ["iframe", { id: "tcaptcha_iframe_dy", src: "https://turing.captcha.qcloud.com/template/drag_ele.html?aid=placeholder" }],
  "tencent tcaptcha container": ["div", { id: "tCaptchaDyMainWrap" }, ["div", { class: "tc-fg-item" }]],
  "netease yidun": ["div", { class: "yidun_popup" }, ["div", { class: "yidun_panel" }, ["img", { class: "yidun_bg-img", src: "data:," }]]],
  "arkose": ["div", { id: "arkose-enforcement" }, ["iframe", { src: "https://client-api.arkoselabs.com/v2/placeholder/enforcement.html" }]],
  "funcaptcha frame": ["iframe", { src: "https://placeholder.funcaptcha.com/fc/gc/" }],
  "recaptcha": ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder&size=normal" }],
  "hcaptcha": ["iframe", { src: "https://newassets.hcaptcha.com/captcha/v1/lab/static/hcaptcha.html#frame=checkbox" }],
  "turnstile": ["iframe", { src: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/placeholder" }],
  "a site's own captcha modal": ["div", { class: "login-captcha-modal" }, ["canvas", {}], ["div", { class: "slider-track" }]],
  "words: drag the slider": ["div", { role: "dialog" }, ["p", "Please drag the slider to complete the puzzle"]],
  "words: verify you are human": ["div", {}, ["p", "Verify you are human"]],
  "words: 安全验证 拖动滑块": ["div", { role: "dialog" }, ["h3", "安全验证"], ["p", "向右拖动滑块填充拼图"]],
};

for (const [name, el] of Object.entries(SHOWN)) {
  test(`shown CAPTCHA (${name}): the stop line is captcha and nothing is typed or pressed`, () => {
    const { res, clicks, doc } = look(page(el));
    assert.deepStrictEqual(res, { route: "none", outcome: "stopped", reason: "captcha" });
    assert.deepStrictEqual(clicks, []);
    assert.strictEqual(doc.querySelector("input[type=email]").value || "", "", "the email isn't typed either");
  });
}

test("a slider CAPTCHA modal appended to the body after the press (late): the next look stops", () => {
  const { res, doc } = look(page());
  assert.deepStrictEqual([res.route, res.outcome], ["email-code", "clicked"]);
  // the site draws its modal a moment later, at the end of <body>
  doc.body.append(mini.build(["div", { class: "aliyun-captcha-mask" }, ["div", { id: "aliyunCaptcha-window-popup" }, ["div", { class: "puzzle" }, ["img", { src: "data:," }]]]]));
  assert.deepStrictEqual(S.signInPage({ ...ARG, tried: { email: true } }), { route: "none", outcome: "stopped", reason: "captcha" });
  assert.strictEqual(S.signInPage({ ...ARG, probe: true }).stop, "captcha", "the probe (background's post-press scan) sees it too");
});

test("a CAPTCHA inside an open shadow root stops too", () => {
  assert.strictEqual(look(page(["div", { shadow: [["div", { class: "geetest_box" }, ["div", { class: "geetest_slider" }]]] }]), { probe: true }).res.stop, "captcha");
});

test("not a CAPTCHA shown to anyone: a vendor script, a hidden or parked modal, an empty placeholder, a token field, a 'protected by' notice", () => {
  const quiet = {
    "geetest script": ["script", { src: "https://static.geetest.com/v4/gt4.js" }],
    "aliyun script": ["script", { src: "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js" }],
    "tencent script": ["script", { src: "https://turing.captcha.qcloud.com/TJCaptcha.js" }],
    "hidden geetest modal": ["div", { class: "geetest_box_wrap", style: "display: none;" }, ["div", { class: "geetest_box" }, ["canvas", {}]]],
    "invisible aliyun popup": ["div", { id: "aliyunCaptcha-window-popup", style: "visibility: hidden;" }, ["div", { class: "puzzle" }]],
    "parked yidun": ["div", { class: "yidun_popup", style: "position: absolute; top: -10000px;" }, ["img", { src: "data:," }]],
    "tcaptcha frame, zero size": ["iframe", { id: "tcaptcha_iframe_dy", src: "https://turing.captcha.qcloud.com/x", style: "width: 0px; height: 0px;" }],
    "empty placeholder": ["div", { id: "captcha-element" }],
    "token field": ["input", { type: "hidden", name: "captcha_token", id: "captcha-token" }],
    "protected-by notice": ["div", { class: "recaptcha-terms" }, ["p", "This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply."]],
    "badge": ["div", { class: "grecaptcha-badge" }, ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder&size=invisible" }]],
  };
  for (const [name, el] of Object.entries(quiet)) {
    const { res, clicks } = look(page(el));
    assert.notStrictEqual(res.reason, "captcha", name);
    assert.deepStrictEqual([res.route, res.outcome, clicks], ["email-code", "clicked", ["send"]], name);
  }
});

// The one shared decision (src/core/captcha.ts, copied into signin.js by deno task build; the Playwright runner's
// captchaShown and the screen classifier's sign run the same code): invisible mode is never a stop (PATTERNS-1219:
// sanity, cohere, letta, assemblyai stopped on a reCAPTCHA v3 badge), a challenge someone could solve always is.
test("shared decision: invisible reCAPTCHA / hCaptcha in each of its forms is not a stop", () => {
  const invisible = {
    "v3 badge in a .g-recaptcha box": ["div", { class: "g-recaptcha" }, ["div", { class: "grecaptcha-badge", style: "position: fixed; width: 256px; height: 60px;" }, ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?ar=1&k=placeholder&size=invisible" }]]],
    "v2 invisible bound to the submit": ["button", { class: "g-recaptcha", "data-sitekey": "placeholder", "data-callback": "go" }, "Continue"],
    "widget with data-size=invisible": ["div", { class: "h-captcha", "data-sitekey": "placeholder", "data-size": "invisible" }, ["iframe", { src: "https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox-invisible" }]],
    "turnstile in interaction-only mode, not drawn": ["div", { class: "cf-turnstile", "data-sitekey": "placeholder", style: "width: 0px; height: 0px;" }],
    "challenge frame parked off the page": ["div", { style: "position: absolute; top: -10000px;" }, ["iframe", { title: "recaptcha challenge expires in two minutes", src: "https://www.google.com/recaptcha/api2/bframe?k=placeholder" }]],
    "hidden challenge frame": ["div", { style: "visibility: hidden;" }, ["iframe", { src: "https://www.google.com/recaptcha/api2/bframe?k=placeholder" }]],
    "a site's own wrapper holding only the badge": ["div", { id: "recaptcha-wrapper" }, ["div", { class: "grecaptcha-badge" }, ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder&size=invisible" }]]],
  };
  for (const [name, el] of Object.entries(invisible)) {
    const { res } = look(page(el), { probe: true });
    assert.notStrictEqual(res.stop, "captcha", name);
  }
});

test("shared decision: a challenge someone could solve still stops (checkbox, sitekey widget, a shown challenge frame)", () => {
  const shown = {
    "reCAPTCHA v2 checkbox": ["div", { class: "g-recaptcha", "data-sitekey": "placeholder" }, ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder&size=normal" }]],
    "hCaptcha by sitekey": ["div", { "data-sitekey": "placeholder" }, ["iframe", { src: "https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox" }]],
    "the image challenge shown": ["iframe", { title: "recaptcha challenge expires in two minutes", src: "https://www.google.com/recaptcha/api2/bframe?k=placeholder" }],
    "a bot-check frame by host (DataDome)": ["iframe", { src: "https://geo.captcha-delivery.com/captcha/?initialCid=placeholder" }],
    "turnstile drawn": ["div", { class: "cf-turnstile", "data-sitekey": "placeholder" }, ["iframe", { src: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/placeholder" }]],
    "a badge beside a shown checkbox": ["div", {}, ["div", { class: "grecaptcha-badge" }, ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder&size=invisible" }]], ["iframe", { src: "https://www.google.com/recaptcha/api2/anchor?k=placeholder&size=normal" }]],
  };
  for (const [name, el] of Object.entries(shown)) {
    assert.strictEqual(look(page(el), { probe: true }).res.stop, "captcha", name);
  }
});

test("shared decision: signin.js carries the current copy of src/core/captcha.ts", () => {
  const src = fs.readFileSync(path.join(__dirname, "../extension/signin.js"), "utf8");
  const a = src.indexOf("// ---- generated from src/core/captcha.ts"), b = src.indexOf("// ---- end of generated src/core/captcha.ts");
  assert.ok(a > 0 && b > a, "the generated region is there");
  const region = src.slice(a, b);
  assert.match(region, /function captchaOnPage\(o\)/);
  assert.match(region, /var CAPTCHA_SEL = \[/);
  // the shape of the TS source's decision, line for line (deno task build --check compares the whole copy)
  const ts = fs.readFileSync(path.join(__dirname, "../src/core/captcha.ts"), "utf8");
  for (const line of ["const invisibleFrame = (el", "if (el.closest(QUIET) || invisibleFrame(el)) return true;", "return !!o.words && TEXT.test("]) {
    assert.ok(ts.includes(line) && region.includes(line), line);
  }
});

test("events: a no-code stop carries fixed facts only; other stops never", () => {
  const ev = S.signInEvent("signin", { route: "email-code", outcome: "stopped", reason: "no-code", wait: { pressed: true, captcha: "not-seen", seconds: 61, mail: "none", text: "page text" } });
  assert.deepStrictEqual(ev.wait, { pressed: true, captcha: "not-seen", seconds: 61, mail: "none" });
  assert.strictEqual(ev.line, "signin: email-code stopped (no-code)");
  assert.deepStrictEqual(S.signInWaitFacts({ pressed: "yes", captcha: "<b>", seconds: -1, mail: "x" }), { pressed: false, captcha: "unknown", mail: "none" });
  assert.strictEqual(S.signInEvent("signin", { route: "email-code", outcome: "stopped", reason: "captcha", wait: { pressed: true } }).wait, undefined);
});

// ---- background.js trySignIn with a fake chrome ----
// The run's tab is a minidom page (state.tree); a press on Send code runs state.afterPress. state.lateBy: the CAPTCHA
// appears only after that many more looks. Gmail tabs are counted (none may open behind a CAPTCHA). The session store
// is shared between "workers", as chrome.storage.session survives a service worker restart.
function makeBackground(session = {}) {
  const runTab = { id: 7, windowId: 1, url: LOGIN, status: "complete" };
  const state = { presses: 0, gmail: 0, tree: null, afterPress: null, lateBy: 0 };
  const chrome = {
    storage: {
      local: { get: async (k) => ({ [k]: ({ consent: { version: "automation-4" } })[k] }), set: async () => {}, remove: async () => {} },
      session: { get: async (k) => ({ [k]: session[k] }), set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); } },
    },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    debugger: { calls: [], onEvent: { addListener: () => {} }, onDetach: { addListener: () => {} }, attach(...a) { this.calls.push(["attach", ...a]); return Promise.resolve(); }, detach(...a) { this.calls.push(["detach", ...a]); return Promise.resolve(); }, sendCommand(...a) { this.calls.push(["sendCommand", ...a]); return Promise.resolve({}); } }, // background.js registers CDP listeners at load
    runtime: { onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} }, onMessage: { addListener: () => {} }, getManifest: () => ({ version: "0.2.0" }), id: "fakeid" },
    identity: { getProfileUserInfo: async () => ({ email: "me@example.com" }) },
    cookies: { getAll: async () => [] },
    tabs: {
      get: async (id) => (id === 7 ? runTab : { id, url: "https://mail.google.com/mail/u/0/", status: "complete" }),
      create: async (o) => { state.gmail++; return { id: 9, windowId: 1, url: o.url }; },
      update: async () => runTab, reload: async () => {}, remove: async () => {}, query: async () => [runTab],
    },
    windows: { update: async () => ({}) },
    scripting: { executeScript: async (o) => {
      if (o.target.tabId !== 7) return [{ result: { signedIn: true, rows: [] } }];
      if (!o.func || o.func.name !== "signInPage") return [{ result: null }];
      if (state.lateBy > 0 && --state.lateBy === 0) state.tree = [...state.tree, SLIDER];
      const doc = mini.install(state.tree, { url: runTab.url });
      for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { state.presses++; if (state.afterPress) state.afterPress(); });
      return [{ result: vm.runInThisContext(`(${o.func.toString()})`)(o.args[0]) }];
    } },
    permissions: { contains: async () => false },
  };
  const ctx = vm.createContext({ chrome, console, URL, TextEncoder, TextDecoder, setTimeout: (f) => setImmediate(f), clearTimeout, Uint8Array, Uint32Array, atob, btoa,
    crypto: globalThis.crypto, navigator: { userAgent: "test" }, fetch: async () => { throw new Error("down"); } });
  ctx.self = ctx;
  ctx.importScripts = (...files) => { for (const f of files) vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8"), ctx, { filename: f }); };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8"), ctx, { filename: "background.js" });
  const run = async () => {
    const log = [];
    const ok = await vm.runInContext("trySignIn", ctx)(7, { site: "kimi", domains: ["kimi.test"], startUrl: LOGIN }, POL, log, "email");
    return { ok, log, lines: log.filter((e) => e.line && e.event !== "signin-step").map((e) => e.line) };
  };
  return { state, run, session };
}
const SLIDER = ["div", { class: "captcha-modal" }, ["div", { id: "aliyunCaptcha-window-popup" }, ["div", { class: "slider" }], ["p", "Drag the slider to verify"]]];
const HELD = "signin: send not pressed again (a CAPTCHA followed the last press)";

test("background: Send code -> slider CAPTCHA appears -> stop captcha at once: no mail wait, one press only", async () => {
  const b = makeBackground();
  b.state.tree = page();
  b.state.afterPress = () => { b.state.tree = [...b.state.tree, SLIDER]; };
  const r = await b.run();
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.lines, ["signin: email-code stopped (captcha)"]);
  assert.strictEqual(b.state.presses, 1, "Send code pressed exactly once");
  assert.strictEqual(b.state.gmail, 0, "no Gmail tab, no mail wait");
  assert.ok(b.session.signinCaptchaHold && b.session.signinCaptchaHold.kimi, "the site is held");
  assert.ok(!JSON.stringify(r.log).includes("Drag the slider"), "no page text in the events");
});

test("background: a CAPTCHA drawn a few looks after the press is still caught before any mail wait", async () => {
  const b = makeBackground();
  b.state.tree = page();
  b.state.afterPress = () => { b.state.lateBy = 4; };
  const r = await b.run();
  assert.deepStrictEqual(r.lines, ["signin: email-code stopped (captcha)"]);
  assert.strictEqual(b.state.presses, 1);
  assert.strictEqual(b.state.gmail, 0);
});

test("background: the next signin while the CAPTCHA is still shown stops again without pressing; once solved, waits for the code and never presses", async () => {
  const session = {};
  const first = makeBackground(session);
  first.state.tree = page();
  first.state.afterPress = () => { first.state.tree = [...first.state.tree, SLIDER]; };
  await first.run();
  assert.strictEqual(first.state.presses, 1);
  // a fresh worker (the hold lives in chrome.storage.session), the CAPTCHA still on the page
  const second = makeBackground(session);
  second.state.tree = page(SLIDER);
  const r2 = await second.run();
  assert.deepStrictEqual(r2.lines, [HELD, "signin: email-code stopped (captcha)"]);
  assert.strictEqual(second.state.presses, 0);
  assert.strictEqual(second.state.gmail, 0);
  // the human solved it: the modal is gone; the run goes on from that press (the code box): mail is searched, Send code never pressed
  const third = makeBackground(session);
  third.state.tree = page();
  const r3 = await third.run();
  assert.strictEqual(third.state.presses, 0, "send is never pressed again");
  assert.ok(third.state.gmail > 0, "the code that press asked for is looked for");
  assert.strictEqual(r3.lines[0], HELD);
  const stop = r3.log.find((e) => e.event === "signin" && e.reason === "no-code");
  assert.ok(stop, JSON.stringify(r3.lines));
  assert.deepStrictEqual([stop.wait.pressed, stop.wait.captcha, stop.wait.mail], [true, "not-seen", "none"]);
});

test("background: no CAPTCHA, no mail: no-code with its facts (pressed, none seen, the wait)", async () => {
  const b = makeBackground();
  b.state.tree = page();
  const r = await b.run();
  assert.deepStrictEqual(r.lines, ["signin: email-code stopped (no-code)"]);
  assert.strictEqual(b.state.presses, 1);
  const stop = r.log.find((e) => e.event === "signin");
  assert.deepStrictEqual([stop.wait.pressed, stop.wait.captcha, stop.wait.mail, Number.isInteger(stop.wait.seconds)], [true, "not-seen", "none", true]);
  assert.deepStrictEqual(b.session, {}, "no hold without a CAPTCHA");
});

// DeepSeek (Windows run, 2026-12-15): the Google press brought up an hCaptcha a few seconds later; the routine then fell to
// the password form and stopped "password-empty", and the human was told to sign in. A CAPTCHA on the page when the
// routine stops is the reason it names.
test("background: a stop on the site's page with a CAPTCHA that came up meanwhile is named captcha", async () => {
  const b = makeBackground();
  b.state.tree = ["body", ["main", ["h1", "Log in"], ["form", ["input", { type: "email", name: "email" }], ["input", { type: "password", name: "password" }], ["button", { type: "submit" }, "Log in"]]]];
  b.state.lateBy = 2; // drawn after the routine's first look
  const r = await b.run();
  assert.strictEqual(r.ok, false);
  assert.ok(r.log.some((e) => e.event === "signin" && e.reason === "captcha"), JSON.stringify(r.log.filter((e) => e.event === "signin")));
  assert.strictEqual(b.state.presses, 0, "nothing pressed");
});
