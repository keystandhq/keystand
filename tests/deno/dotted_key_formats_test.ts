// Doppler tokens and Soniox project keys carry dots KEY_RE refuses or splits: they are accepted through their
// patterns/<site>.json regex only, and every mask takes the whole token, dots included. Fake keys built at runtime.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { KEY_RE, maskKeyLike } from "../../src/core/patterns.ts";
import { scrubStr } from "../../src/core/scrub.ts";
import { keyProblem } from "../../src/core/injection.ts";
import { validateKey } from "../../src/helper/sitekeys.ts";
import { keyRegexFor, shortKeyRegexFor } from "../../src/helper/phase4.ts";
import { KEYS } from "../../tools/pii_check.ts";

allowTestRoots();
const body = "fAke0".repeat(9).slice(0, 43);
const pt = ["dp", "pt", body].join(".");
const st = ["dp", "st", body].join(".");
const stSlug = ["dp", "st", "dev_fake", body].join(".");
// 147 characters, with a doubled dot and short dotted segments (what the generic mask would cut)
const snxHead = "snx_" + "proj_" + "fAke0-".repeat(20) + "..fA0.";
const snx = snxHead + "k".repeat(147 - snxHead.length - 4) + ".z9Q";
const all = [pt, st, stSlug, snx];
const h = { o: { repo: ROOT, home: "/nonexistent-keystand-home" } };
const recipe = { steps: [{ action: "readKey", prefix: "dp.pt." }] };

Deno.test("dotted keys: validateKey takes them with the site's pattern, and not without", async () => {
  const doppler = await shortKeyRegexFor(h, "doppler", recipe);
  const soniox = await shortKeyRegexFor(h, "soniox", null);
  for (const k of [pt, st, stSlug]) {
    assertEquals(validateKey(k, "dp.pt.", doppler), [k, null]);
    assertEquals(keyProblem(k, { prefix: "dp.pt.", regex: doppler }), null);
  }
  assertEquals(snx.length, 147);
  assertEquals(validateKey(snx, "", soniox), [snx, null]);
  assertEquals(keyProblem(snx, { regex: soniox }), null);
  assert(!new RegExp(`^(?:${KEY_RE.source})$`).test(snx), "KEY_RE is not loosened");
  assertEquals(validateKey(snx)[1], "doesn't look like an API key");
  assertEquals(validateKey(pt)[1], "doesn't look like an API key");
  assert(validateKey(snx, "", doppler)[0] === null);
  assert(validateKey(pt, "", soniox)[0] === null);
  assert(validateKey(pt.slice(0, 40), "dp.pt.", doppler)[0] === null, "too short for the format");
});

Deno.test("dotted keys: a get's readKey regex stays with the recipe's prefix", async () => {
  const rx = await keyRegexFor(h, "doppler", recipe);
  assertEquals(keyProblem(pt, { prefix: "dp.pt.", regex: rx }), null);
  assert(keyProblem(st, { prefix: "dp.pt.", regex: rx }) !== null);
});

Deno.test("dotted keys: masked completely (helper output, scrub) and caught by the pii check", () => {
  for (const k of all) {
    const m = maskKeyLike(`before ${k} after.`);
    assert(/^before \[KEY-LIKE [^\]]*\] after\.$/.test(m), "helper mask");
    assertEquals(scrubStr(`before ${k} after.`), "before [key] after.");
    assert(KEYS.test(`X=${k}`), "pii");
  }
});

Deno.test("dotted keys: every self-contained mask literal carries the dotted alternative", async () => {
  const alt = String.raw`/(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=`;
  for (
    const f of [
      "extension/engine.js",
      "extension/snapshot.js",
      "extension/scrub.js",
      "extension/recorder.js",
      "src/extension/snapshot.ts",
      "src/playwright/rows.ts",
    ]
  ) assert((await Deno.readTextFile(`${ROOT}/${f}`)).includes(alt), f);
});
