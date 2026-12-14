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
