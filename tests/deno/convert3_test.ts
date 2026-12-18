// v2 -> v3 (src/core/recipe/convert3.ts), run over every recipe in the library: each converts (or says why a piece
// cannot), none loses its legacy block, the v3 output lints, converting twice gives the same thing.
import { assert, assertEquals } from "./_assert.ts";
import { convertV2ToV3 } from "../../src/core/recipe/convert3.ts";
import { lintAny } from "../../src/core/recipe/lint_v2.ts";
import { isV3, lintV3, V3_FIELDS } from "../../src/core/recipe/v3.ts";
import { canonical } from "../../src/core/pyjson.ts";

type Obj = Record<string, any>;
const DIR = new URL("../../recipes/v2/", import.meta.url);
async function library(): Promise<[string, Obj][]> {
  const out: [string, Obj][] = [];
  for await (const e of Deno.readDir(DIR)) {
    if (e.isFile && e.name.endsWith(".json")) {
      out.push([e.name.slice(0, -5), JSON.parse(await Deno.readTextFile(new URL(e.name, DIR)))]);
    }
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

Deno.test("convert3: every recipe in recipes/v2 converts or says why; legacy is verbatim; the v3 lints; twice is stable", async () => {
  const lib = await library();
  assert(lib.length >= 100, `the recipe library is there (${lib.length})`);
  const stats = { delete: 0, noDelete: 0, withReason: 0 };
  for (const [site, v2] of lib) {
    const before = canonical(v2);
    const c = convertV2ToV3(v2);
    assertEquals(canonical(v2), before, `${site}: the input is not touched`);
    assert(isV3(c.recipe), site);
    assertEquals(canonical(c.recipe.legacy), before, `${site}: legacy is the v2 recipe, verbatim`);
    assertEquals(lintV3(c.recipe, site)[0], [], `${site}: the v3 output lints`);
    assertEquals(lintAny(c.recipe, site)[0], [], site);
    for (const k of Object.keys(c.recipe)) {
      assert(["format", "site", "legacy", ...V3_FIELDS].includes(k), `${site}: ${k}`);
    }
    // twice: the same output from the same input, and a v3 recipe converts to itself
    assertEquals(canonical(convertV2ToV3(v2).recipe), canonical(c.recipe), `${site}: stable`);
    assertEquals(canonical(convertV2ToV3(c.recipe).recipe), canonical(c.recipe), `${site}: v3 -> v3 is the identity`);
    // a v2 revoke becomes delete.path, or the reason is on the list
    if (c.recipe.delete) stats.delete++;
    else {
      stats.noDelete++;
      const rv = v2.revoke;
      const explained = !rv || rv.unsupported || c.unmapped.some((u) => u.startsWith("delete")) ||
        c.notes.some((n) => n.startsWith("revoke.unsupported"));
      assert(explained, `${site}: no delete.path and no reason`);
      if (c.unmapped.length) stats.withReason++;
    }
  }
  console.log(`convert3: ${lib.length} recipes; delete.path made for ${stats.delete}, none for ${stats.noDelete}`);
  assert(stats.delete > 50, `most revokes map (${stats.delete})`);
});

Deno.test("convert3: the mapping, on small recipes", () => {
  const base: Obj = {
    format: "keystand.recipe/2",
    site: "mockdash",
    domains: ["mockdash.dev"],
    envVar: "MOCKDASH_API_KEY",
    startUrl: "https://app.mockdash.dev/keys",
    keysPage: "https://app.mockdash.dev/keys",
    steps: [{
      type: "customStep",
      name: "keystand.mint",
      parameters: { selectors: [["aria/Create key"], ["text/Create key"], ["#go"]] },
    }],
    check: { url: "https://api.mockdash.dev/v1/me", header: "Authorization", value: "Bearer {key}" },
    learnedBy: "agent",
    verified: { level: "docs-only" },
  };
  const conv = (revoke: Obj | undefined) => convertV2ToV3({ ...base, ...(revoke ? { revoke } : {}) });
  let c = conv({
    rowText: "{label}",
    rowButton: "Actions",
    menuItem: "Delete",
    confirmButton: "Delete key",
    confirmType: "{label}",
  });
  assertEquals(c.recipe.delete, { path: ["Actions", "Delete", "Delete key"], typeConfirm: "{label}" });
  assertEquals(c.recipe.create, { press: ["Create key"] });
  assert(c.unmapped.some((u) => u.startsWith("create.name")));
  // multi-hop
  c = conv({
    rowText: "{label}",
    rowOpen: { text: "View" },
    after: [{ click: "Edit" }, { click: "Delete" }, { click: "Confirm" }],
  });
  assertEquals(c.recipe.delete, { path: ["View", "Edit", "Delete", "Confirm"] });
  // a selector that names the control is a word; a structural one is reported
  c = conv({ rowButtonSelector: "button[aria-label^='Delete']", confirmButton: "Delete", nativeConfirm: "Sure?" });
  assertEquals(c.recipe.delete, { path: ["Delete", "Delete"], nativeConfirm: "Sure?" });
  c = conv({ rowButtonSelector: '[data-testid="delete-button"]', confirmButton: "Delete" });
  assertEquals(c.recipe.delete, { path: ["icon:delete button", "Delete"] });
  c = conv({ rowButtonSelector: "td:last-child button", confirmButton: "Delete" });
  assert(!c.recipe.delete);
  assert(c.unmapped.some((u) => u.includes("by structure")));
  // guards with no v3 field are reported, not dropped silently
  c = conv({ rowButton: "Open", mode: "page", confirmButton: "Delete", confirmPageText: "^Delete this key$" });
  assert(!c.recipe.delete && c.unmapped.some((u) => u.includes("revoke.mode")));
  c = conv({ rowButton: ["A", "B"], confirmButton: "Delete" });
  assert(!c.recipe.delete && c.unmapped.some((u) => u.includes("several controls")));
  c = conv({ rowOpen: { textRe: "^View" }, after: [{ click: "Delete" }] });
  assert(!c.recipe.delete && c.unmapped.some((u) => u.includes("pattern")));
  // a selector-only create is reported
  const r2 = convertV2ToV3({
    ...base,
    steps: [{ type: "customStep", name: "keystand.mint", parameters: { selectors: [["#go"]] } }],
  });
  assert(!r2.recipe.create && r2.unmapped.some((u) => u.startsWith("create.press")));
});
