const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "../extension/engine.js"), "utf8");
const RE = eval(src.match(/function emptyListMessages\(\) \{[\s\S]*?const RE =\s*(\/.*\/i);/)[1]);

test("an empty keys list is recognised", () => {
  for (
    const s of [
      "No API keys",
      "No API keys yet",
      "No tokens found.",
      "No access tokens created",
      "You don't have any API keys yet.",
      "You have no keys",
    ]
  ) {
    assert.ok(RE.test(s), s);
  }
});

test("a list that failed to load is not an empty list", () => {
  for (
    const s of [
      "No API keys could be loaded",
      "No tokens are available right now, try again later",
      "You have no permission to view these keys",
      "No keys could be fetched.",
    ]
  ) {
    assert.ok(!RE.test(s), s);
  }
});
