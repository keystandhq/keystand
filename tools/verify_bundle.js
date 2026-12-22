#!/usr/bin/env node
// Verify a feed bundle the way the extension does (extension/bundled.js, WebCrypto Ed25519).
//   node tools/verify_bundle.js dist/recipes.json [--pub keyId:base64]...   (default: bundled.js TRUSTED_KEYS)
const fs = require("node:fs");
const { verifyBundle } = require("../extension/bundled.js");

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--pub");
const pubs = args.flatMap((a, i) => (args[i - 1] === "--pub" ? [a] : []));
const keys = pubs.length
  ? Object.fromEntries(pubs.map((p) => [p.slice(0, p.indexOf(":")), p.slice(p.indexOf(":") + 1)]))
  : undefined;
if (!file) {
  console.error("usage: verify_bundle.js <recipes.json> [--pub keyId:base64]...");
  process.exit(2);
}
verifyBundle(fs.readFileSync(file), fs.readFileSync(file + ".sig", "utf8"), keys)
  .then((b) => console.log(`verified version ${b.version} (${Object.keys(b.recipes).length} recipes) [webcrypto]`))
  .catch((e) => {
    console.error(`verify FAILED: ${e.message}`);
    process.exit(1);
  });
