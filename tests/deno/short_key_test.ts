// Short keys (engine 11): a key under the generic 24+ shape (MapTiler: 20 base62 characters) is accepted only when
// the job's key regex is strict (src/core/injection.ts shortKeyRegexMin: anchored, bounded, 16+ characters) and the
// candidate is one token matching it in full. Nothing changes without such a regex. Fake keys built at runtime only.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { keyProblem, pickKey, shortKeyFits, shortKeyRegexMin } from "../../src/core/injection.ts";
import { validateKey } from "../../src/helper/sitekeys.ts";
import { jobNeed, keyRegexFor, shortKeyRegexFor } from "../../src/helper/phase4.ts";
import { ENGINE_FEATURES, recipeMinEngine, SHORT_KEY_ENGINE } from "../../src/core/recipe/features.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { checkManualKey } from "../../src/learn/hooks.ts";

allowTestRoots();
const KEY = "fAke0".repeat(4); // maptiler-shaped: 20 base62
const RX = "[A-Za-z0-9]{20}";

Deno.test("short keys: shortKeyRegexMin accepts only strict, bounded regexes of 16+ characters", () => {
  for (
    const [rx, want] of [
      [RX, 20],
      [`(?:${RX})`, 20],
      [`^${RX}$`, 20],
      ["(?:[A-Za-z0-9]{20})|(?:sk_[a-z0-9]{40})", 20],
      ["sk_[a-z0-9]{20}", 23],
      ["[0-9a-f]{16,32}", 16],
      ["[A-Za-z0-9_\\-]{20}", 20],
      ["\\w{20}", 20],
      ["key-\\d{16}", 20],
      ["ak_[A-Za-z0-9_-]{20}", 23], // Composio project keys
      ["[A-Za-z0-9]{12}(?:-[A-Za-z0-9]{8})?", null], // min 12
    ] as [string, number | null][]
  ) assertEquals(shortKeyRegexMin(rx), want, rx);
  for (
    const rx of [
      null,
      "",
      ".*",
      ".{20}",
      "\\w+",
      "[A-Za-z0-9]+",
      "[A-Za-z0-9]*",
      "[A-Za-z0-9]{20,}",
      "[A-Za-z0-9]{8}", // too short to vouch for anything
      "[A-Za-z0-9]{10,40}",
      "[^ ]{20}", // negated class
      "[A-Za-z0-9 ]{20}", // whitespace in the class
      "[\\s\\S]{20}",
      "\\S{20}",
      "[A-Za-z0-9:]{20}", // other punctuation
      "[A-z]{20}", // a range across letter cases
      "(?=.*\\d)[A-Za-z0-9]{20}", // lookahead
      "([A-Za-z0-9])\\1{19}", // backreference
      "[A-Za-z0-9]{20}?", // lazy
      "a|[A-Za-z0-9]{20}", // an alternative of 1 character
      "[A-Za-z0-9]{2000}", // over 1024
      "x".repeat(301),
      "[A-Za-z0-9]{20", // broken
    ]
  ) assertEquals(shortKeyRegexMin(rx), null, String(rx));
});

Deno.test("short keys: keyProblem takes a maptiler-shaped key only with the strict regex", () => {
  assertEquals(keyProblem(KEY), "not key-shaped", "no regex: the generic rule");
  assertEquals(keyProblem(KEY, { regex: RX }), null);
  assertEquals(keyProblem(KEY, { regex: `(?:${RX})` }), null, "keyRegexFor's form");
  assertEquals(keyProblem(KEY, { regex: ".*" }), "not key-shaped", "a permissive regex vouches for nothing");
  assertEquals(keyProblem(KEY, { regex: "[A-Za-z0-9]+" }), "not key-shaped");
  assertEquals(keyProblem(KEY, { regex: "[A-Za-z0-9]{10,40}" }), "not key-shaped", "min under 16");
  assertEquals(keyProblem(KEY.slice(0, 10) + " " + KEY.slice(10), { regex: RX }), "not a single key");
  assertEquals(keyProblem(KEY.slice(0, 19) + ":", { regex: "[A-Za-z0-9:]{20}" }), "not key-shaped");
  assertEquals(keyProblem(KEY + "x", { regex: RX }), "not key-shaped", "must match in full (21 characters)");
  assertEquals(keyProblem(KEY.slice(1), { regex: RX }), "not key-shaped", "19 characters");
  assertEquals(keyProblem("Internationalization", { regex: RX }), "not key-shaped", "a plain word is no key");
  assertEquals(keyProblem("internationalization", { regex: "[a-z]{20}" }), "not key-shaped");
  // everything else still applies
  assertEquals(keyProblem(KEY, { regex: RX, prefix: "zz" }), "does not start with zz");
  assertEquals(keyProblem(KEY, { regex: RX, baseline: [KEY] }), "was on the page before the mint click");
  assertEquals(keyProblem(KEY, { regex: "[a-z0-9]{20}" }), "not key-shaped", "must fit the regex");
  // the generic rule is unchanged for long keys
  const LONG = "sk_" + "fake0".repeat(8);
  assertEquals(keyProblem(LONG), null);
  assertEquals(keyProblem(LONG, { regex: `^(?:${RX})$` }), "does not match the brief's key format");
  assert(shortKeyFits(KEY, RX));
  assert(!shortKeyFits(KEY, null));
  // pickKey: only the candidate the regex vouches for
  assertEquals(pickKey(["Internationalization", KEY, "short1"], { regex: RX }).key, KEY);
  assertEquals(pickKey([KEY], {}).key, null);
});

Deno.test("short keys: validateKey (paste, learn test, checkvalue) and checkManualKey", () => {
  assertEquals(validateKey(KEY, ""), [null, "doesn't look like an API key"]);
  assertEquals(validateKey(`  ${KEY}\n`, "", RX), [KEY, null]);
  assertEquals(validateKey(KEY, "", ".*"), [null, "doesn't look like an API key"]);
  assertEquals(validateKey(KEY, "", "\\w+"), [null, "doesn't look like an API key"]);
  assertEquals(validateKey(`${KEY} ${KEY}`, "", RX)[1], "not a single key (spaces or too long)");
  assertEquals(validateKey(KEY, "zz", RX)[1], "should start with zz");
  assertEquals(validateKey("gsk_" + "ab12Cd".repeat(7), "gsk_", null)[1], null, "long keys as before");
  // the site's own format applies to long keys too (it used to be only for short ones)
  assertEquals(validateKey("gsk_" + "ab12Cd".repeat(7), "gsk_", RX)[1], "doesn't match this site's key format");
  assertEquals(checkManualKey(KEY), "not key-shaped");
  assertEquals(checkManualKey(KEY, { regex: RX }), null);
});

Deno.test("short keys: maptiler's catalog regex reaches the get job, which needs engine 11", async () => {
  const h = { o: { repo: ROOT, home: "/nonexistent-keystand-home" } };
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/maptiler.json`));
  const rx = await keyRegexFor(h, "maptiler", recipe);
  assertEquals(shortKeyRegexMin(rx), 20, `patterns/maptiler.json: ${rx}`);
  assertEquals(keyProblem(KEY, { regex: rx }), null);
  assertEquals(await shortKeyRegexFor(h, "maptiler", recipe), rx);
  assertEquals(
    recipeMinEngine(recipe),
    12,
    "the recipe alone: readKey.existing is 10, revoke.mode page / oneKey are 12",
  );
  assertEquals(jobNeed(recipe, rx), 12, "the job: short keys (11) under the recipe's own 12");
  assertEquals(jobNeed(recipe, null), 12);
  const bare = structuredClone(recipe); // the same recipe without its engine-12 sections: the engine-10 / short-key gates
  delete bare.revoke;
  delete bare.oneKey;
  delete bare.create;
  assertEquals(recipeMinEngine(bare), 10);
  assertEquals(jobNeed(bare, rx), 11);
  assertEquals(jobNeed(bare, null), 10);
  // a strict regex that also allows long keys (Fireworks: fw_ + 20-40): no gate (an older engine reads the usual keys)
  const fw = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/fireworks.json`).catch(() => "null"));
  if (fw) assertEquals(jobNeed(fw, await keyRegexFor(h, "fireworks", fw)), recipeMinEngine(fw));
  assertEquals(jobNeed(bare, "[A-Za-z0-9]{20,40}"), 10);
  // a site whose catalog regex is long: no gate, no short regex for the CLI paste paths
  const groq = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/groq.json`).catch(() => "null"));
  if (groq) {
    const grx = await keyRegexFor(h, "groq", groq);
    assertEquals(jobNeed(groq, grx), recipeMinEngine(groq));
    assertEquals(await shortKeyRegexFor(h, "groq", groq), null);
  }
});

Deno.test("short keys: ENGINE is the same here and in the extension and serves short keys (11); the feature row is a job gate", async () => {
  assertEquals(SHORT_KEY_ENGINE, 11);
  assert(ENGINE >= SHORT_KEY_ENGINE, `ENGINE ${ENGINE}`);
  const bg = await Deno.readTextFile(`${ROOT}/extension/background.js`);
  assertEquals(
    Number(/^const ENGINE = (\d+);/m.exec(bg)?.[1]),
    ENGINE,
    "extension/background.js ENGINE = src/core/resolve.ts ENGINE",
  );
  const row = ENGINE_FEATURES.find((r) => r.engine === SHORT_KEY_ENGINE)!;
  assert(row && !row.test({} as any), "no recipe field turns it on");
  // the extension bundle has the same rule (KRI)
  const kri = await Deno.readTextFile(`${ROOT}/extension/injection.js`);
  assert(kri.includes("shortKeyRegexMin") && kri.includes("shortKeyFits"));
});
