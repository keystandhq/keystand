// Engine 7 recipe fields (revoke.confirmType, readKey.reveal): TS lint v1/v2, the v1 <-> v2 conversion and the
// feed's minEngine, each checked against the Python build's frozen answers (tests/deno/_frozen.ts) where it had the rule.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, FIX, readJson, ROOT } from "./_helpers.ts";
import { frozenAll, frozenEach } from "./_frozen.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintV2, type Registry } from "../../src/core/recipe/lint_v2.ts";
import { normalizeV1, roundTrips, v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { recipeMinEngine } from "../../src/core/feed.ts";
import { scrubRecipe } from "../../src/core/scrub.ts";

allowTestRoots();
type Obj = Record<string, any>;
const REG: Registry = await readJson(`${ROOT}/sites/registry.json`);

async function variants(): Promise<[string | null, Obj][]> {
  const base: Obj = await readJson(`${FIX}/good/full.json`);
  const out: [string | null, Obj][] = [];
  const withRevoke = (rv: Obj) => ({
    ...structuredClone(base),
    revoke: { rowButton: "Delete", confirmButton: "Delete", ...rv },
  });
  for (
    const ct of [
      "{label}",
      "{siteLabel}",
      "DELETE",
      "Delete",
      "delete it",
      "DELETE!",
      "x".repeat(21),
      "{name}",
      "",
      3,
      null,
      "someone@example.com",
    ]
  ) {
    out.push([null, withRevoke({ confirmType: ct })]);
  }
  out.push([null, withRevoke({ confirmType: "DELETE", confirmButton: null })]);
  const withReveal = (rv: unknown, at = "readKey") => {
    const r = structuredClone(base);
    const st = r.steps.find((s: Obj) => s.action === at);
    st.reveal = rv;
    return r;
  };
  for (
    const rv of [
      { text: "Show API key" },
      { text: ["Show", "Reveal"] },
      { selector: "button[aria-label=Reveal]" },
      {},
      { text: "Show", selector: "b" },
      { href: "x" },
      "Show",
      { text: "Delete key" },
      { text: "Billing" },
      { text: "Sh​ow" },
      { selector: "a, b" },
      { text: [] },
    ]
  ) out.push([null, withReveal(rv)]);
  out.push([null, withReveal({ text: "Show" }, "click")]);
  return out;
}

Deno.test("engine 7 fields: TS lint_v1 == Python lint_recipe (frozen) on every variant", async () => {
  const c = await variants();
  const py = await frozenAll<[string[], string[]]>("engine7_test", "lintobj", c);
  // One answer differs on purpose since 2026-12-18: a confirm may ask for a few fixed words ("revoke API key", Gladia),
  // which the frozen Python lint, older than that, still refuses. Everything else is the same, word for word.
  const words = (r: Obj) =>
    typeof r.revoke?.confirmType === "string" && /^[A-Za-z]+( [A-Za-z]+)+$/.test(r.revoke.confirmType);
  c.forEach(([site, r], i) =>
    assertEquals(lintV1(r, site), words(r) ? [[], py[i][1]] : py[i], JSON.stringify(r.revoke ?? r.steps))
  );
  // spot checks of the verdicts themselves
  assertEquals(lintV1(c[0][1])[0], []);
  assertEquals(lintV1(c[4][1])[0], []); // "delete it": a few fixed words
  assert(lintV1(c[5][1])[0].some((e) => e.includes("revoke.confirmType")));
});

Deno.test("engine 7 fields: minEngine 7 in TS and Python (frozen); nothing else moves", async () => {
  const c = (await variants()).map(([, r]) => r);
  const plain: Obj = await readJson(`${FIX}/good/full.json`);
  const all = [...c, plain];
  const py = await frozenAll<number>("engine7_test", "minengine", all);
  all.forEach((r, i) => assertEquals(recipeMinEngine(r), py[i], `#${i}`));
  assertEquals(recipeMinEngine(c[0]), 7);
  assert(recipeMinEngine(plain) < 7);
});

Deno.test("engine 7 fields: v1 -> v2 -> v1 keeps reveal and confirmType; v2 lint accepts them", async () => {
  const lib = ["algolia", "clerk", "fireworks", "pinecone", "assemblyai", "firecrawl", "exa"];
  for (const site of lib) {
    const r = await readJson(`${ROOT}/recipes/${site}.json`);
    assert(roundTrips(r), site);
    const v2 = v1ToV2(r);
    assertEquals(v2ToV1(v2), normalizeV1(r), site);
    assertEquals(lintV2(v2, site, { registry: REG, tier: "verified" })[0], [], site);
    const j = JSON.stringify(r);
    assertEquals(recipeMinEngine(r), j.includes('"optional"') ? 13 : j.includes('"reveal"') ? 9 : 7, site);
  }
  const fc = v1ToV2(await readJson(`${ROOT}/recipes/firecrawl.json`));
  const rk = fc.steps.find((s: Obj) => s.name === "keystand.readKey");
  assertEquals(rk.parameters.reveal, { text: "Show API key" });
  // a bad reveal is refused by v2 lint too
  rk.parameters.reveal = { text: "Delete key" };
  assert(lintV2(fc, "firecrawl", { registry: REG })[0].some((e) => e.includes("reveal")));
});

Deno.test("engine 7 fields: shared (scrubbed) recipes keep them, same as Python (frozen, while the recipe is unchanged)", async () => {
  const rs = [await readJson(`${ROOT}/recipes/pinecone.json`), await readJson(`${ROOT}/recipes/algolia.json`)];
  const py = await frozenEach<Obj>("engine7_test", "scrub", rs);
  rs.forEach((r, i) => py[i] !== undefined && assertEquals(scrubRecipe(r), py[i]));
  assertEquals(scrubRecipe(rs[1]).revoke.confirmType, "DELETE");
});

Deno.test("engine 9: readKey.reveal needs 9 in v1 and v2 form (v2 customStep parameters)", async () => {
  const r = await readJson(`${ROOT}/recipes/firecrawl.json`);
  const v2 = v1ToV2(r);
  assertEquals(recipeMinEngine(r), 9);
  assertEquals(recipeMinEngine(v2), 9);
  const rk = (v2.steps as Obj[]).find((s) => s.name === "keystand.readKey")!;
  delete (rk.parameters as Obj).reveal;
  assert(recipeMinEngine(v2) < 9);
});
