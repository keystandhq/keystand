// Engine 10: click.capturePrompt (a mint click's copy-fallback window.prompt text is the key, Comet) and
// readKey.existing (a site's one existing key, Twelve Data). Lint in v1 and v2 agree, the engine gate, the converter
// round trip, and the two library recipes that use them. Pure functions; the browser proof is the native lab.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintV2, type Registry } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { recipeMinEngine } from "../../src/core/feed.ts";
import { ENGINE as SERVED } from "../../src/core/resolve.ts";
import { minEngineFor } from "../../src/core/recipe/features.ts";

allowTestRoots();
const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const REG: Registry = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
const readJson = async (p: string) => JSON.parse(await Deno.readTextFile(p));

// The single-key shape: show (mint) click, readKey. o.mint/o.read are merged into those steps.
const single = (o: { mint?: Record<string, unknown>; read?: Record<string, unknown> } = {}) => {
  const r = structuredClone(FULL);
  delete r.revoke;
  r.steps = [
    { action: "click", text: "Copy", selector: null, mints: true, ...(o.mint || {}) },
    { action: "readKey", prefix: null, selector: null, ...(o.read || {}) },
  ];
  return r;
};
const e1 = (r: unknown) => lintV1(r, "example")[0];
// v2 lint of the converted recipe (registry trust rules off: "example" is not a registry site)
const e2 = (r: any) => lintV2(v1ToV2(r), "example")[0].filter((x: string) => !/registry|domains|tier/.test(x));
const both = (r: unknown) => [e1(r), e2(r)];
const has = (errs: string[], s: string) => errs.some((x) => x.includes(s));

Deno.test("engine 10: ENGINE (at least 10) is the same here and in the extension", async () => {
  assert(SERVED >= 10, `ENGINE ${SERVED}`);
  const bg = await Deno.readTextFile(`${ROOT}/extension/background.js`);
  assertEquals(
    Number(/^const ENGINE = (\d+);/m.exec(bg)?.[1]),
    SERVED,
    "extension/background.js ENGINE = src/core/resolve.ts ENGINE",
  );
});

Deno.test("engine 10: capturePrompt only on the mints click; existing needs a selector or capturePrompt", () => {
  for (const errs of both(single({ mint: { capturePrompt: true }, read: { existing: true } }))) assertEquals(errs, []);
  for (const errs of both(single({ read: { existing: true, selector: "tbody tr input[type='text']" } }))) {
    assertEquals(errs, []);
  }
  for (const errs of both(single({ read: { existing: true } }))) assert(has(errs, "needs a selector"), String(errs));
  for (const errs of both(single({ mint: { capturePrompt: false } }))) assert(has(errs, "capturePrompt"), String(errs));
  for (const errs of both(single({ read: { existing: false, selector: "#k" } }))) assert(has(errs, "existing"));
  for (
    const errs of both(
      single({
        mint: { capturePrompt: true },
        read: { existing: true, from: "response", urlPrefix: "https://api.example.com/v1/keys" },
      }),
    )
  ) assert(has(errs, "existing: not with"), String(errs));
  // capturePrompt on a plain click: v1 names it, v2 has no such click extra
  const r = single({ mint: { capturePrompt: true } });
  r.steps.unshift({ action: "click", text: "Settings", selector: null, capturePrompt: true });
  assert(has(e1(r), "only on the mints click"));
  assert(e2(r).length > 0);
});

Deno.test("engine 10: an existing-key recipe's mints click may only show or copy (never generate/new/create)", () => {
  for (const t of ["Generate new API key", "Regenerate API key...", "New key", "Create", "Roll key", "Reset key"]) {
    const r = single({ mint: { text: t }, read: { existing: true, selector: "#k" } });
    for (const errs of both(r)) assert(has(errs, "only show or copy"), `${t}: ${errs}`);
  }
  for (const t of ["Copy", "Reveal", "Show API key"]) {
    for (const errs of both(single({ mint: { text: t }, read: { existing: true, selector: "#k" } }))) {
      assertEquals(errs, [], t);
    }
  }
  // the same words without existing are a normal create flow
  assertEquals(e1(single({ mint: { text: "Create" } })), []);
});

Deno.test("engine 10: the gate (v1 field and v2 parameter) and the v1 <-> v2 round trip", () => {
  const cp = single({ mint: { capturePrompt: true }, read: { existing: true } });
  const ex = single({ read: { existing: true, selector: "#k" } });
  assertEquals(recipeMinEngine(cp), 10);
  assertEquals(recipeMinEngine(ex), 10);
  assertEquals(minEngineFor(v1ToV2(cp)), 10);
  assertEquals(minEngineFor(v1ToV2(ex)), 10);
  assert(recipeMinEngine(single()) < 10);
  const v2 = v1ToV2(cp) as any;
  assertEquals(v2.steps[0].parameters.capturePrompt, true);
  assertEquals(v2.steps[1].parameters.existing, true);
  const back = v2ToV1(v2) as any;
  assertEquals(back.steps[0].capturePrompt, true);
  assertEquals(back.steps[1].existing, true);
});

Deno.test("engine 10: comet and twelvedata use it, lint clean in v1 and v2, with no engine revoke", async () => {
  const comet = await readJson(`${ROOT}/recipes/comet.json`);
  const td = await readJson(`${ROOT}/recipes/twelvedata.json`);
  for (const [site, r] of [["comet", comet], ["twelvedata", td]] as const) {
    assertEquals(lintV1(r, site)[0], [], site);
    assertEquals(lintV2(await readJson(`${ROOT}/recipes/v2/${site}.json`), site, { registry: REG })[0], [], site);
    assertEquals(recipeMinEngine(r), 10, site);
    assert(!("revoke" in r), `${site}: the only control replaces the key; revoking is the human's`);
    const words = JSON.stringify(
      r.steps.filter((s: any) => s.action !== "readKey").map((s: any) => [s.text, s.selector]),
    );
    assert(!/generat|regenerat/i.test(words), `${site}: no step targets a generate control`);
  }
  assert(comet.steps.some((s: any) => s.mints && s.capturePrompt === true));
  assertEquals(comet.signIn.sso, ["google"]);
  assert(comet.loginPatterns.includes("/site/"), "the keys page sends a signed-out visitor to /site/");
  assertEquals(td.steps.find((s: any) => s.action === "readKey").existing, true);
});

Deno.test("engine 10: maptiler reads the account's one key (existing + selector) after a click that creates nothing", async () => {
  const r = await readJson(`${ROOT}/recipes/maptiler.json`);
  assertEquals(lintV1(r, "maptiler")[0], []);
  assertEquals(lintV2(await readJson(`${ROOT}/recipes/v2/maptiler.json`), "maptiler", { registry: REG })[0], []);
  assertEquals(recipeMinEngine(r), 12, "readKey.existing is 10; revoke.mode page and oneKey/create are 12");
  assertEquals(r.revoke.mode, "page", "the key's row has a Revoke link to a confirm page (engine 12)");
  assertEquals(r.oneKey, true);
  assert(
    r.check?.url?.includes("?key={key}"),
    "checkable: the API takes the key only in the URL query, so check.url carries {key} there",
  );
  const mints = r.steps.filter((s: any) => s.mints === true);
  assertEquals(mints.length, 1);
  assertEquals(mints[0].action, "click");
  // the mint click is harmless: no create/new/generate/regenerate/roll/reset wording, no form fill anywhere
  assert(!/creat|\bnew\b|generat|\broll|reset|rotat/i.test(JSON.stringify([mints[0].text, mints[0].selector])));
  assert(!r.steps.some((s: any) => s.action === "fill"), "nothing is typed: no key is named or created");
  const rk = r.steps[r.steps.length - 1];
  assertEquals(rk.action, "readKey");
  assertEquals(rk.existing, true);
  assertEquals(rk.selector, "table tr td:first-child a");
  // starts on the account home so the "API keys" nav click really navigates (live: a click that changes nothing fails)
  assertEquals(r.startUrl, "https://cloud.maptiler.com/account/");
  assertEquals(r.keysPage, "https://cloud.maptiler.com/account/keys/");
});
