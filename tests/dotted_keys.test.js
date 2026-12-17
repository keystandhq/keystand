// The extension's share scrubber and refusal mask take Doppler and Soniox keys whole, dots included. Fake keys only.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const vm = require("node:vm");

const body = "fAke0".repeat(9).slice(0, 43);
const head = "snx_" + "proj_" + "fAke0-".repeat(20) + "..fA0.";
const keys = [
  ["dp", "pt", body].join("."),
  ["dp", "st", body].join("."),
  ["dp", "st", "dev_fake", body].join("."),
  head + "k".repeat(143 - head.length) + ".z9Q",
];

test("dotted keys: scrub.js masks them completely", () => {
  const src = fs.readFileSync(__dirname + "/../extension/scrub.js", "utf8");
  const line = src.match(/^const SCRUB_KEY_RE = (.*);$/m)[1];
  const re = vm.runInNewContext(line);
  for (const k of keys) assert.strictEqual(`a ${k} b.`.replace(re, "[key]"), "a [key] b.");
});

test("dotted keys: every mask literal in engine.js outside readKey and markPreMint masks them completely", () => {
  const src = fs.readFileSync(__dirname + "/../extension/engine.js", "utf8");
  const lits = src.match(/\/\(\?:dp\\\.[^\n]*?\{23,\}\/g?/g);
  assert.ok(lits && lits.length >= 6);
  for (const l of lits) {
    const re = new RegExp(vm.runInNewContext(l).source, "g");
    for (const k of keys) assert.strictEqual(`a ${k} b.`.replace(re, "[key]"), "a [key] b.");
  }
});
