// Node tests for the extension's feed code: `node --test tests/`.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const VEC = JSON.parse(fs.readFileSync(path.join(__dirname, "vectors", "ed25519.json"), "utf8")).vectors;
const hex = (s) => Uint8Array.from(Buffer.from(s, "hex"));

test("RFC 8032 vectors verify with WebCrypto Ed25519", async () => {
  const { subtle } = globalThis.crypto;
  for (const v of VEC) {
    const pk = await subtle.importKey("raw", hex(v.publicKey), { name: "Ed25519" }, false, ["verify"]);
    assert.ok(await subtle.verify("Ed25519", pk, hex(v.signature), hex(v.message)), v.name);
    const bad = hex(v.signature); bad[0] ^= 1;
    assert.ok(!(await subtle.verify("Ed25519", pk, bad, hex(v.message))), v.name + " (flipped)");
  }
});
