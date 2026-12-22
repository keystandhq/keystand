// The setup page (extension/welcome.js) shows the install one-liner for this computer: PowerShell on Windows, sh
// elsewhere. Run in a vm with a stub page; nothing here needs a browser.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "extension", "welcome.js"), "utf8");

function page(nav) {
  const els = {};
  const el = (id) => els[id] ||= {
    id, textContent: "", hidden: false, dataset: {},
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {}, addEventListener() {},
  };
  const ctx = {
    document: { getElementById: el, querySelectorAll: () => [] },
    navigator: nav,
    setInterval: () => 0,
    setTimeout: () => 0,
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { els, ctx };
}

const SH = "curl -fsSL https://keystand.dev/install.sh | sh";
const PS = "irm https://keystand.dev/install.ps1 | iex";

test("Windows shows the PowerShell one-liner, in the command box and in the agent prompt", () => {
  for (const nav of [
    { userAgentData: { platform: "Windows" }, platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    { platform: "", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130" },
  ]) {
    const { els } = page(nav);
    assert.strictEqual(els["install-cmd"].textContent, PS);
    assert.strictEqual(els["install-label"].textContent, "Paste this in PowerShell:");
    assert.ok(els["agent-text"].textContent.includes(PS) && els["agent-text"].textContent.includes("in PowerShell"));
    assert.ok(!els["agent-text"].textContent.includes("install.sh"));
  }
});

test("macOS and Linux keep the sh one-liner ('Darwin' contains 'win' and must not match)", () => {
  for (const nav of [
    { userAgentData: { platform: "macOS" }, platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
    { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" },
    { platform: "Darwin", userAgent: "" },
    { platform: "", userAgent: "" },
  ]) {
    const { els } = page(nav);
    assert.strictEqual(els["install-cmd"].textContent, SH);
    assert.strictEqual(els["install-label"].textContent, "Paste this in a terminal:");
    assert.ok(els["agent-text"].textContent.includes(SH));
  }
});

test("welcome.html carries the sh command (a page that never runs the script is right for most people) and the label id", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "extension", "welcome.html"), "utf8");
  assert.ok(html.includes(SH) && html.includes('id="install-label"'));
});

test("the agent prompt has the agent explain setup, asks the human for the two steps only they can do, then pair, then the tour (UX review 8)", () => {
  for (const nav of [{ platform: "MacIntel", userAgent: "" }, { platform: "Win32", userAgent: "Windows NT" }]) {
    const t = page(nav).els["agent-text"].textContent;
    const order = ["run ", "keystand setup", "explain each step", "Allow automation", "6-digit code", "keystand pair", "keystand tour"];
    let last = -1;
    for (const s of order) {
      const i = t.indexOf(s, last + 1);
      assert.ok(i > last, `${s} missing or out of order: ${t}`);
      last = i;
    }
    assert.ok(!/keystand doctor/.test(t), "no doctor before pairing (it fails there)");
  }
  // the static page (no script) carries the same prompt as the script writes for macOS/Linux
  const html = fs.readFileSync(path.join(__dirname, "..", "extension", "welcome.html"), "utf8");
  assert.ok(html.includes(page({ platform: "MacIntel", userAgent: "" }).els["agent-text"].textContent));
});

test("setup page: .env by default, the sign-up switch is the human's (a command they run), never flipped from the page", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "extension", "welcome.html"), "utf8");
  assert.ok(html.includes(".env file by default") && !html.includes("your chosen vault"));
  assert.ok(html.includes("keystand settings set --all trusted") && html.includes("asks you to type yes"));
  assert.ok(html.indexOf("keystand settings set --all trusted") < html.indexOf('id="tour-agent"'), "before the tour");
  assert.ok(/create and revoke keys without asking you/.test(html), "says what the one yes also allows");
  assert.ok(!/sendMessage\(\{ type: "(settings|policy)/.test(SRC), "the page sends no settings change");
  assert.ok(!/Keystand uses open-source, verified, programmatic/.test(html), "plain subtitle");
});

test("the Play error names the tour folder the way this computer writes it", () => {
  const win = page({ platform: "Win32", userAgent: "" }).ctx;
  const mac = page({ platform: "MacIntel", userAgent: "" }).ctx;
  assert.strictEqual(vm.runInContext("tourDir", win), "%USERPROFILE%\\.keystand\\tour");
  assert.strictEqual(vm.runInContext("tourDir", mac), "~/.keystand/tour");
});
