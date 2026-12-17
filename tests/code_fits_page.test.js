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
const LIST = SRC.match(/^const MULTI_TENANT = .*$/m)[0];
vm.runInContext(LIST + "\n" + grab("baseDomain") + "\n" + grab("codeFitsPage") + "\n" + grab("codeFitsRecipe"), ctx);

test("a code from the page's own domain is typed; one from another service never is", () => {
  const fits = ctx.codeFitsPage;
  assert.ok(fits("example.com", "https://app.example.com/login"));
  assert.ok(fits("mail.example.com", "https://auth.example.com/verify"));
  assert.ok(!fits("example.com", "https://example-keys.test/login"));
  assert.ok(!fits("example.com", "https://example.com.evil.test/login"));
  assert.ok(!fits("", "https://app.example.com/login"));
  assert.ok(!fits("example.com", undefined));
});

test("a recipe's named sender must be on one of the recipe's own domains", () => {
  const fits = ctx.codeFitsRecipe;
  assert.ok(fits("noreply@mail.example.com", ["app.example.com"]));
  assert.ok(!fits("noreply@other.test", ["app.example.com"]));
  assert.ok(!fits("noreply@example.com.evil.test", ["app.example.com"]));
  assert.ok(!fits("", ["app.example.com"]));
});

test("a site's subdomains are the same site: auth., work., mail.", () => {
  for (const page of ["https://auth.brevo.com/login", "https://work.brevo.com/x", "https://app.brevo.com/", "https://brevo.com/"]) {
    assert.ok(ctx.codeFitsPage("mail.brevo.com", page), page);
    assert.ok(ctx.codeFitsPage("brevo.com", page), page);
  }
  for (const d of [["app.brevo.com"], ["brevo.com"], ["auth.brevo.com"]]) {
    for (const from of ["brevo.com", "mail.brevo.com", "work.brevo.com"]) assert.ok(ctx.codeFitsRecipe(from, d), `${from} ${d}`);
  }
});

test("a shared platform's customer subdomain is never the site: anyone.up.railway.app is not Railway", () => {
  assert.ok(!ctx.codeFitsPage("railway.app", "https://anyone.up.railway.app/login"));
  assert.ok(ctx.codeFitsPage("railway.app", "https://railway.app/login"));
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", "extension", f), "utf8");
  const sctx = { URL };
  vm.createContext(sctx);
  vm.runInContext(read("signin.js"), sctx);
  assert.strictEqual(sctx.signInWhere("https://anyone.up.railway.app/login", ["railway.app"]), null);
  assert.strictEqual(sctx.signInWhere("https://auth.brevo.com/login", ["brevo.com"]), "site");
  assert.strictEqual(sctx.signInWhere("https://work.brevo.com/login", ["brevo.com"]), "site");
  // the three copies of the list stay the same
  const list = JSON.parse(LIST.match(/\[.*\]/)[0]);
  assert.deepStrictEqual(JSON.parse(read("signin.js").match(/SIGNIN_SHARED_ROOTS = (\[.*\]);/)[1]), list);
  const ts = fs.readFileSync(path.join(__dirname, "..", "src", "extension", "replay.ts"), "utf8");
  assert.deepStrictEqual(JSON.parse(ts.match(/SHARED_ROOTS = (\[[^\]]*\]);/)[1].replace(/,\s*\]$/, "]")), list);
});
