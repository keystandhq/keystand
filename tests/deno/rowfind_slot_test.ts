// The one-slot tool (recipe revoke.slot, on in the product since 1.1.5, no env var). A site that holds one key of a kind in a fixed row (Healthchecks'
// "API key" row) and shows no name or usable mask: the helper sets Known.slot only after the stored key answered 2xx, so
// the slot row is ours. Without Known.slot nothing changes. Placeholder words and masks only; no key.
import { assert, assertEquals } from "./_assert.ts";
import { decide, type RowEvidence, stillOurs } from "../../src/core/rowfind.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { revokeSlotFor } from "../../src/helper/phase4.ts";

const NAME = "keystand-navs3-ab12";
const SITE_MASK = "hcw_hcw_************************"; // the site's own display: carries nothing of our key
const rw = (shown: boolean): RowEvidence => ({
  index: 0,
  pieces: shown ? ["API key", SITE_MASK, "Revoke"] : ["API key", "not set", "Create"],
  display: null,
});
const ro: RowEvidence = {
  index: 1,
  pieces: ["API key (read-only)", "hcr_hcr_************************", "Revoke"],
  display: null,
};

Deno.test("slot: off (no Known.slot) the one row that shows no name or mask stays 'none', as decided 2026-12-21", () => {
  assertEquals(decide([rw(true)], { name: NAME }).action, "none");
});

Deno.test("slot: with the helper's live-check slot, the slot row is picked (asks: not clear); the read-only row is not it", () => {
  const d = decide([rw(true), ro], { name: NAME, slot: "API key" });
  assert(d.action === "pick" && d.pick.index === 0 && !d.clear, JSON.stringify(d));
  assertEquals(d.action === "pick" && d.pick.tools, ["slot"]);
  const one = decide([rw(true)], { name: NAME, slot: "API key" });
  assert(one.action === "pick" && !one.clear && one.pick.tools.includes("slot"), JSON.stringify(one));
});

Deno.test("slot: the row after the delete ('not set') is no longer ours; two slot rows are a tie", () => {
  assert(stillOurs([rw(true)], { name: NAME, slot: "API key" }));
  assert(!stillOurs([rw(false)], { name: NAME, slot: "API key" }));
  const twin: RowEvidence = { index: 2, pieces: ["API key", "hcw_hcw_****", "Revoke"], display: null };
  assertEquals(decide([rw(true), twin], { name: NAME, slot: "API key" }).action, "tie");
});

Deno.test("slot: lint takes revoke.slot only as fixed words beside a named rowButton", () => {
  const base = {
    site: "healthchecks",
    domains: ["healthchecks.io"],
    envVar: "HC_API_KEY",
    startUrl: "https://healthchecks.io/a/",
    keysPage: "https://healthchecks.io/a/",
    steps: [{ action: "click", selector: "a.c", mints: true }, { action: "readKey", selector: "#m input" }],
    check: { url: "https://healthchecks.io/api/v3/checks/", header: "X-Api-Key", value: "{key}" },
  };
  const errs = (rv: unknown) => {
    const r = lintV1({ ...base, revoke: rv } as never, "healthchecks");
    return (Array.isArray(r) ? r[0] : (r as { errors?: string[] }).errors ?? []) as string[];
  };
  assertEquals(
    errs({ rowButton: "Revoke", confirmButton: "Revoke API key", slot: "API key" }).filter((e) => e.includes("slot")),
    [],
  );
  assert(errs({ rowButton: "Revoke", slot: "API key; drop" }).some((e) => e.includes("revoke.slot")));
});

Deno.test("slot gate: the helper hands the slot words over only on Playwright, baked check host, check 2xx now", async () => {
  const key = { revealStr: () => "placeholder-not-a-key" };
  const recipe = {
    site: "healthchecks",
    check: { url: "https://healthchecks.io/api/v3/checks/", header: "X-Api-Key", value: "{key}" },
    revoke: { rowButton: "Revoke", slot: "API key" },
  };
  let calls = 0;
  const yes = () => (calls++, Promise.resolve(true));
  assertEquals(await revokeSlotFor(recipe, key, true, yes), "API key");
  // the key no longer works (or the check could not say): no slot, the finder has no slot tool
  assertEquals(await revokeSlotFor(recipe, key, true, () => Promise.resolve(false)), null);
  assertEquals(await revokeSlotFor(recipe, key, true, () => Promise.resolve(null)), null);
  calls = 0;
  // the extension, no stored key, no check, a check host that is not baked, words that are not plain: never asked
  assertEquals(await revokeSlotFor(recipe, key, false, yes), null);
  assertEquals(await revokeSlotFor(recipe, null, true, yes), null);
  assertEquals(await revokeSlotFor({ ...recipe, check: undefined }, key, true, yes), null);
  assertEquals(
    await revokeSlotFor({ ...recipe, check: { ...recipe.check, url: "https://evil.example/api" } }, key, true, yes),
    null,
  );
  assertEquals(await revokeSlotFor({ ...recipe, revoke: { slot: "API key; drop" } }, key, true, yes), null);
  assertEquals(await revokeSlotFor({ ...recipe, revoke: { rowButton: "Revoke" } }, key, true, yes), null);
  assertEquals(calls, 0, "the key is never revealed to a check that cannot hand the slot over");
});
