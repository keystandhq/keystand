// A sign-in code found without a named sender goes only into a page on the sender's own domain.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8");
const grab = (name) => SRC.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, "m"))[0];
const ctx = { URL };
vm.createContext(ctx);
vm.runInContext(grab("baseDomain") + "\n" + grab("codeFitsPage"), ctx);

test("a code from the page's own domain is typed; one from another service never is", () => {
  const fits = ctx.codeFitsPage;
  assert.ok(fits("example.com", "https://app.example.com/login"));
  assert.ok(fits("mail.example.com", "https://auth.example.com/verify"));
  assert.ok(!fits("example.com", "https://example-keys.test/login"));
  assert.ok(!fits("example.com", "https://example.com.evil.test/login"));
  assert.ok(!fits("", "https://app.example.com/login"));
  assert.ok(!fits("example.com", undefined));
});
