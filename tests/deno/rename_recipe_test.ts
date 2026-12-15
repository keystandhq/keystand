// The 2026-12-06 rename (Keyrack -> Keystand) for recipe format v2 and site briefs: new files are written in the
// keystand spelling (format keystand.recipe/2, keystand.* custom steps, a `keystand` extras field,
// keystand.brief/1), and every reader still takes the old keyrack spelling (src/core/recipe/names.ts).
// _assert.ts's assertEquals folds keystand -> keyrack in strings, so the spelling itself is checked with raw
// string comparisons here.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { lintAny, lintV2 } from "../../src/core/recipe/lint_v2.ts";
import { stepV1ToV2, v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { isV2 } from "../../src/core/recipe/types.ts";
import {
  extrasKey,
  extrasOf,
  FORMAT_V2,
  isFormatV2,
  isStep,
  modernStep,
  stepName,
} from "../../src/core/recipe/names.ts";
import { scrubRecipe } from "../../src/core/scrub.ts";
import { renderScope } from "../../src/core/scope.ts";
import { FORMAT_BRIEF, lintBrief } from "../../src/core/brief.ts";
import { isV2Recipe, mintIndexV2, readOpV2, stepOp } from "../../src/extension/replay.ts";
import { mintStepIndex } from "../../src/helper/manual.ts";
import { recipePrefix } from "../../src/helper/sitekeys.ts";
import { recipePrefixRaw } from "../../src/helper/phase4.ts";
import { withNotes, withoutNotes } from "../../src/learn/hooks.ts";

type Obj = Record<string, any>;

/** The same recipe in the old spelling: keyrack.recipe/2, keyrack.* steps, `keyrack` extras. */
const old = (r: Obj): Obj =>
  JSON.parse(
    JSON.stringify(r)
      .replaceAll('"keystand.recipe/2"', '"keyrack.recipe/2"')
      .replaceAll('"keystand.', '"keyrack.')
      .replaceAll('"keystand":', '"keyrack":'),
  );

async function repoV2(site: string): Promise<Obj> {
  return JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/${site}.json`));
}

async function v2Sites(): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(`${ROOT}/recipes/v2`)) if (e.name.endsWith(".json")) out.push(e.name.slice(0, -5));
  return out.sort();
}

Deno.test("names: written spelling is keystand; the keyrack spelling reads the same", () => {
  assert(FORMAT_V2 === "keystand.recipe/2");
  assert(isFormatV2("keystand.recipe/2") && isFormatV2("keyrack.recipe/2") && !isFormatV2("keygal.recipe/2"));
  assert(stepName("keyrack.mint") === "keystand.mint" && stepName("keystand.fill") === "keystand.fill");
  assert(stepName("click") === "click" && stepName(undefined) === undefined);
  assert(isStep({ type: "customStep", name: "keyrack.readKey" }, "readKey"));
  assert(isStep({ type: "customStep", name: "keystand.readKey" }, "readKey"));
  assert(!isStep({ type: "click", name: "keystand.readKey" }, "readKey"));
  assert(extrasOf({ keyrack: { note: "o" } }).note === "o");
  assert(extrasOf({ keystand: { note: "n" }, keyrack: { note: "o" } }).note === "n");
  assert(extrasKey({ keyrack: {} }) === "keyrack" && extrasKey({}) === "keystand");
  const m = modernStep({ type: "click", selectors: [["aria/Go"]], keyrack: { pick: "last" } });
  assert(JSON.stringify(m) === '{"type":"click","selectors":[["aria/Go"]],"keystand":{"pick":"last"}}');
  const c = modernStep({ type: "customStep", name: "keyrack.select", parameters: {} });
  assert(c.name === "keystand.select");
});

Deno.test("convert writes the keystand spelling (format, step names, extras)", async () => {
  const r = v1ToV2(JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/groq.json`)));
  const txt = JSON.stringify(r);
  assert(r.format === "keystand.recipe/2", r.format);
  assert(!/"keyrack[".]/.test(txt), "no old names in a converted recipe");
  assert(stepV1ToV2({ action: "click", text: "Go", mints: true }).name === "keystand.mint");
  const c = stepV1ToV2({ action: "click", text: "Go", pick: "last" });
  assert("keystand" in c && !("keyrack" in c), JSON.stringify(c));
  for (const site of await v2Sites()) {
    const t = await Deno.readTextFile(`${ROOT}/recipes/v2/${site}.json`);
    assert(t.includes('"format": "keystand.recipe/2"'), `recipes/v2/${site}.json is regenerated`);
    assert(!/"keyrack(?:\.(?:mint|fill|select|readKey|gmailCode)"|":)/.test(t), `recipes/v2/${site}.json`);
  }
});

Deno.test("old spelling: every repo v2 recipe in the keyrack spelling lints, converts and replays the same", async () => {
  for (const site of await v2Sites()) {
    const now = await repoV2(site), was = old(now);
    assert(was.format === "keyrack.recipe/2" && isV2(was), site);
    assertEquals(lintV2(was, site), lintV2(now, site), `${site}: lint`);
    assertEquals(lintAny(was, site, { strict: true }), lintAny(now, site, { strict: true }), `${site}: lintAny`);
    assertEquals(v2ToV1(was), v2ToV1(now), `${site}: v2 -> v1`);
    assert(isV2Recipe(was), site);
    if (now.kind === "api") {
      // a kind: api recipe has no browser steps: its mint is the apiSteps POST the helper runs
      assert((now.apiSteps ?? []).length > 0, `${site}: apiSteps`);
      continue;
    }
    assert(mintIndexV2(was) === mintIndexV2(now) && mintIndexV2(now) >= 0, `${site}: mint index`);
    assert(mintStepIndex(was) === mintStepIndex(now), `${site}: manual mint index`);
    assert(JSON.stringify(readOpV2(was)) === JSON.stringify(readOpV2(now)), `${site}: readKey op`);
    assert(recipePrefix(was) === recipePrefix(now) && recipePrefixRaw(was) === recipePrefixRaw(now), site);
    now.steps.forEach((s: Obj, i: number) => {
      assert(JSON.stringify(stepOp(was.steps[i])) === JSON.stringify(stepOp(s)), `${site}: step ${i}`);
    });
  }
});

Deno.test("old spelling: lint messages, unknown fields, and a step with both extras fields", () => {
  const base = (step: Obj): Obj => ({
    format: "keyrack.recipe/2",
    site: "groq",
    domains: ["console.groq.com"],
    envVar: "GROQ_API_KEY",
    startUrl: "https://console.groq.com/keys",
    learnedBy: "maintainer",
    verified: { level: "canary", at: "2026-12-01" },
    steps: [step, { type: "customStep", name: "keyrack.mint", parameters: { selectors: [["aria/Create"]] } }, {
      type: "customStep",
      name: "keyrack.readKey",
      parameters: { prefix: "gsk_" },
    }],
  });
  const errs = (step: Obj) => lintV2(base(step), "groq")[0];
  assertEquals(errs({ type: "click", selectors: [["aria/Open"]], keyrack: { pick: "last", note: "the newest" } }), []);
  const unknown = errs({ type: "click", selectors: [["aria/Open"]], keyrack: { script: "x" } });
  assert(unknown.some((e) => e === "steps[0].keyrack: unknown field 'script'"), JSON.stringify(unknown));
  const both = errs({ type: "click", selectors: [["aria/Open"]], keystand: {}, keyrack: {} });
  assert(both.some((e) => e.includes("not both")), JSON.stringify(both));
  const tmpl = errs({ type: "change", selectors: [["#n"]], value: "{label}" });
  assert(tmpl.some((e) => e.includes("keystand.fill")), JSON.stringify(tmpl));
  const name = errs({ type: "customStep", name: "keyrack.eval", parameters: {} });
  assert(name.some((e) => e.includes("'keystand.mint'")), JSON.stringify(name));
  assert(
    lintV2({ ...base({ type: "navigate", url: "https://console.groq.com/" }), format: "keygal.recipe/2" })[0]
      .some((e) => e === 'format: must be "keystand.recipe/2"'),
  );
  // emailVerify needs a gmailCode step: an old-spelling one counts
  const gm = {
    ...base({ type: "customStep", name: "keyrack.gmailCode", parameters: {} }),
    emailVerify: { method: "code" },
  };
  assert(!lintV2(gm, "groq")[0].some((e) => e.includes("no gmailCode step")), JSON.stringify(lintV2(gm, "groq")[0]));
});

Deno.test("old spelling: scrub (share) writes the keystand spelling and drops the old field", async () => {
  const now = await repoV2("groq");
  const was = old(now);
  was.steps[0] = { ...was.steps[0], keyrack: { note: "private", pick: "last" } };
  const s = scrubRecipe(was);
  const txt = JSON.stringify(s);
  assert(s.format === "keystand.recipe/2", s.format);
  assert(!/"keyrack[".]/.test(txt), txt);
  assert(s.steps[0].keystand?.pick === "last" && s.steps[0].keystand?.note === undefined, JSON.stringify(s.steps[0]));
  assert(s.steps.some((x: Obj) => x.name === "keystand.mint"));
  // a step carrying both: the keystand one is kept, the old one dropped
  const both = scrubRecipe({ ...now, steps: [{ ...now.steps[0], keystand: { pick: 1 }, keyrack: { pick: 2 } }] });
  assert(both.steps[0].keystand.pick === 1 && !("keyrack" in both.steps[0]), JSON.stringify(both.steps[0]));
  // the result of scrubbing either spelling is the same
  assert(JSON.stringify(scrubRecipe(old(now))) === JSON.stringify(scrubRecipe(now)));
});

Deno.test("old spelling: {scope:NAME} and reviewer notes keep the step's own extras field", () => {
  const r: Obj = {
    format: "keyrack.recipe/2",
    steps: [
      { type: "click", selectors: [["aria/{scope:org}"]], keyrack: { note: "n" } },
      { type: "customStep", name: "keyrack.mint", parameters: { selectors: [["aria/{scope:project}"]] } },
    ],
  };
  const [out, missing] = renderScope<Obj>(r, { org: "acme", project: "web-app" });
  assertEquals(missing, []);
  assert(typeof out.steps[0].keyrack.textRe === "string" && !("keystand" in out.steps[0]), JSON.stringify(out));
  assert(typeof (out.steps[1] as Obj).parameters.textRe === "string", JSON.stringify(out.steps[1]));
  const noted = withNotes({ type: "click", selectors: [["aria/x"]], keyrack: { pick: "last" } }, ["looks odd"]);
  assert(noted.keyrack.note.startsWith("injection check: ") && !("keystand" in noted), JSON.stringify(noted));
  const fresh = withNotes({ type: "click", selectors: [["aria/x"]] }, ["looks odd"]);
  assert(fresh.keystand.note.startsWith("injection check: "), JSON.stringify(fresh));
  const cleaned = withoutNotes({ steps: [noted, fresh] });
  assert(!("keyrack" in cleaned.steps[0]) || cleaned.steps[0].keyrack.pick === "last");
  assert(!("keystand" in cleaned.steps[1]), JSON.stringify(cleaned.steps[1]));
});

Deno.test("briefs: written as keystand.brief/1; keyrack.brief/1 still lints; anything else does not", async () => {
  assert(FORMAT_BRIEF === "keystand.brief/1");
  const b = JSON.parse(await Deno.readTextFile(`${ROOT}/briefs/openai.json`));
  assert(b.format === "keystand.brief/1");
  assertEquals(lintBrief({ ...b, format: "keyrack.brief/1" }, "openai"), lintBrief(b, "openai"));
  assert(lintBrief({ ...b, format: "keygal.brief/1" }, "openai")[0].some((e) => e.startsWith("format:")));
  for await (const e of Deno.readDir(`${ROOT}/briefs`)) {
    if (!e.name.endsWith(".json")) continue;
    const t = await Deno.readTextFile(`${ROOT}/briefs/${e.name}`);
    assert(t.includes('"format": "keystand.brief/1"'), e.name);
  }
});
