// v1 <-> v2 conversion, the committed recipes/v2/, and the Chrome Recorder importer.
import { assert, assertEquals, assertThrows } from "./_assert.ts";
import { allowTestRoots, FIX, listJson, notPendingSlug, PERSONAL_SLUG_PENDING, readJson, ROOT } from "./_helpers.ts";
import { normalizeV1, roundTrips, stepV1ToV2, v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { importChrome } from "../../src/core/recipe/chrome.ts";
import { lintV2, type Registry } from "../../src/core/recipe/lint_v2.ts";
import { canonical, prettyRecipe } from "../../src/core/pyjson.ts";
import { isV2 } from "../../src/core/recipe/types.ts";
import { buildSelectors, inPreferredOrder, parseAlt } from "../../src/core/recipe/selectors.ts";

allowTestRoots();
const REG: Registry = await readJson(`${ROOT}/sites/registry.json`);

Deno.test("every recipe (21+) round-trips v1 -> v2 -> v1 (up to selector:null/text:null)", async () => {
  const files = await listJson(`${ROOT}/recipes`);
  assert(files.length >= 21);
  for (const f of files) {
    const r = await readJson(f);
    assert(roundTrips(r), f);
    assertEquals(v2ToV1(v1ToV2(r)), normalizeV1(r), f);
  }
});

Deno.test("recipes/v2/ is exactly the converter's output, is v2, lints clean and round-trips back", async () => {
  const files = await listJson(`${ROOT}/recipes/v2`);
  assertEquals(files.length, (await listJson(`${ROOT}/recipes`)).length);
  for (const f of files) {
    const v2 = await readJson(f);
    const v1 = await readJson(f.replace("/v2/", "/"));
    assert(isV2(v2));
    assertEquals(await Deno.readTextFile(f), prettyRecipe(v1ToV2(v1)), f);
    const errs = lintV2(v2, v2.site, { registry: REG, tier: "verified" })[0];
    // the pinned recipes awaiting re-learning in another account fail only the personal-slug rule (see _helpers.ts)
    assertEquals(PERSONAL_SLUG_PENDING.includes(String(v2.site)) ? errs.filter(notPendingSlug) : errs, [], f);
    assertEquals(canonical(v2ToV1(v2)), canonical(normalizeV1(v1)), f);
  }
});

Deno.test("step mapping: mint/readKey/fill become keystand.* custom steps; literals become change; goto navigate", () => {
  assertEquals(
    stepV1ToV2({ action: "click", text: ["New key", "Create key"], selector: "#a", mints: true, pick: "last" }),
    {
      type: "customStep",
      name: "keystand.mint",
      parameters: {
        selectors: [["aria/New key"], ["aria/Create key"], ["text/New key"], ["text/Create key"], ["#a"]],
        pick: "last",
      },
    },
  );
  assertEquals(stepV1ToV2({ action: "fill", selector: "#n", value: "{label}-{date+30}" }).name, "keystand.fill");
  assertEquals(stepV1ToV2({ action: "fill", selector: "#n", value: "ci" }), {
    type: "change",
    selectors: [["#n"]],
    value: "ci",
  });
  assertEquals(stepV1ToV2({ action: "goto", url: "https://x.example.com/" }), {
    type: "navigate",
    url: "https://x.example.com/",
  });
  assertEquals(stepV1ToV2({ action: "readKey", prefix: "", selector: null, note: "n" }), {
    type: "customStep",
    name: "keystand.readKey",
    parameters: { prefix: "", note: "n" },
  });
  assertEquals(stepV1ToV2({ action: "select", selector: "#s", option: "90 days" }).name, "keystand.select");
  assertThrows(() => stepV1ToV2({ action: "hover" }), "can't convert");
});

Deno.test("v2ToV1 returns null for what only the v2 engine can do", () => {
  const base = { site: "x", steps: [] as unknown[] };
  for (
    const s of [
      { type: "click", selectors: [['aria/Go[role="button"]']] },
      { type: "click", selectors: [["xpath///button"]] },
      { type: "click", selectors: [["#host", "button"]] },
      { type: "click", selectors: [["aria/A"], ["text/B"]] },
      { type: "hover", selectors: [["#a"]] },
      { type: "keyDown", key: "Enter" },
    ]
  ) assertEquals(v2ToV1({ ...base, steps: [s] }), null, JSON.stringify(s));
});

Deno.test("selectors: parse, preferred order, build from a snapshot ref", () => {
  assertEquals(parseAlt('aria/Create key[role="button"]'), {
    kind: "aria",
    value: "Create key",
    role: "button",
    chain: false,
  });
  assertEquals(parseAlt(["#host", "text/Go"]), { kind: "text", value: "Go", chain: true });
  assertEquals(parseAlt("xpath///a").kind, "xpath");
  assert(inPreferredOrder([["aria/a"], ["text/a"], ["#a"], ["xpath///a"]]));
  assert(!inPreferredOrder([["text/a"], ["aria/a"]]));
  assertEquals(buildSelectors({ role: "button", name: "New key", css: ["#new"] }), [
    ['aria/New key[role="button"]'],
    ["text/New key"],
    ["#new"],
  ]);
});

Deno.test("Chrome Recorder import: start URL, reorder, mint + readKey, personal literals -> {label}, dropped list", async () => {
  const rec = await readJson(`${FIX}/deno/chrome-recording.json`);
  const { recipe, dropped } = importChrome(rec, {
    site: "groq",
    mint: 5,
    readPrefix: "gsk_",
    registry: REG,
    today: "2026-12-05",
  });
  assertEquals(recipe.startUrl, "https://console.groq.com/keys");
  assertEquals(recipe.domains, ["groq.com"]);
  assertEquals(recipe.envVar, "GROQ_API_KEY");
  assertEquals(recipe.title, "Groq new key");
  assertEquals(recipe.steps[0].selectors, [["aria/Create API Key"], ["text/Create API Key"], ["div.modal > button"], [
    'xpath///*[@id="root"]/div/button',
  ]]);
  assertEquals(recipe.steps[1], {
    type: "customStep",
    name: "keystand.fill",
    parameters: { selectors: [["aria/Display name"], ["#key-name"]], value: "{label}" },
  });
  assertEquals(recipe.steps[2], {
    type: "change",
    selectors: [["aria/Display name"], ["#key-name"]],
    value: "agent-key",
  });
  assertEquals(recipe.steps[3].name, "keystand.mint");
  assertEquals(recipe.steps[4], { type: "customStep", name: "keystand.readKey", parameters: { prefix: "gsk_" } });
  assert(!JSON.stringify(recipe).includes("assertedEvents") && !JSON.stringify(recipe).includes("offsetX"));
  assert(dropped.some((d) => d.includes("setViewport")) && dropped.some((d) => d.includes("close")));
  const [errs, warns] = lintV2(recipe, "groq", { registry: REG });
  assertEquals(errs, []);
  assert(warns.some((w) => w.includes("only clicks run after readKey")));
  assertThrows(() => importChrome(rec, { site: "groq", mint: 3 }), "not a click");
  assertThrows(
    () => importChrome({ steps: [{ type: "click", selectors: [["#a"]] }] }, { site: "groq", mint: 0 }),
    "no navigate",
  );
  const unknown = importChrome(rec, { site: "newsite", mint: 5 });
  assert(unknown.dropped.some((d) => d.includes("not in sites/registry.json")));
  assertEquals(unknown.recipe.domains, ["groq.com"]);
});
