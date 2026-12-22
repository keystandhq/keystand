// The JS scrubber must match the Python one: both run the same fixtures.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const share = require("../extension/scrub.js");

const DIR = path.join(__dirname, "fixtures", "scrub");
const read = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"));

test("scrubRecipe matches the shared fixtures", () => {
  const cases = fs.readdirSync(DIR).filter((f) => f.endsWith(".in.json"));
  assert.ok(cases.length >= 3);
  for (const f of cases) assert.deepStrictEqual(share.scrubRecipe(read(f)), read(f.replace(".in.", ".out.")), f);
});

test("issue links: report carries identifiers only; long submissions fall back", () => {
  const u = new URL(share.reportUrl("example", { source: "feed", version: 1, hash: "sha256:ab" },
    { kind: "step-failed", step: 2, action: "click" }, { engine: 2, extension: "0.2.0", chrome: "137" }));
  assert.strictEqual(u.searchParams.get("template"), "broken-recipe.yml");
  assert.deepStrictEqual([...u.searchParams.keys()].sort(),
    ["action", "chrome", "engine", "extension", "hash", "kind", "site", "source", "step", "template", "title", "version"]);
  const big = { site: "example", steps: Array.from({ length: 400 }, () => ({ action: "click", text: "Next page please" })) };
  const s = share.submitUrl("example", share.scrubRecipe(big));
  assert.strictEqual(s.fits, false);
  assert.ok(!new URL(s.url).searchParams.has("recipe"));
  assert.ok(share.submitUrl("example", { site: "example" }).fits);
});
