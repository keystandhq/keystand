// Engine 16: revoke.openVia as a list (Rollbar, Qdrant) and revoke.panel (Instatus, GoldRush) are in ENGINE_FEATURES,
// need engine 16, and are served only to an engine >= 16. When engine 17 work lands, this file's numbers stay.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import {
  ENGINE_FEATURES,
  extRevokeNeed,
  minEngineFor,
  NEXT_ENGINE_FEATURES,
  OPEN_VIA_LIST_ENGINE,
  publishGate,
  recipeMinEngine,
  REVOKE_PANEL_ENGINE,
  UNGATED,
} from "../../src/core/recipe/features.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { revokeJobArgs } from "../../src/helper/sitekeys.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]);

const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const withRevoke = (rv: any) => ({ ...structuredClone(FULL), revoke: rv });
// the Instatus shape: the row's Details button opens a panel in the list; Revoke there, then its in-place second press
const PANEL = {
  rowText: "{label}",
  rowOpen: { selector: 'button[aria-label^="Details for"]' },
  after: [{ click: "Revoke" }, { click: "Click again to revoke" }],
  panel: true,
};

Deno.test("engine 16: ENGINE is 20 (16 + the extension's goneStatus/openVia, confirm layers, rowOpen/panel/method auto, the get side; docs/extension-parity.md) here and in the extension", async () => {
  assertEquals(ENGINE, 20);
  assert(/^const ENGINE = 20;/m.test(await Deno.readTextFile(`${ROOT}/extension/background.js`)));
});

Deno.test("engine 16: the rows are in ENGINE_FEATURES; nothing is waiting in NEXT_ENGINE_FEATURES", () => {
  const rows16 = ENGINE_FEATURES.filter((r) => r.engine === 16);
  assertEquals(rows16.map((r) => r.name).sort(), ["revoke.openVia list", "revoke.panel"]);
  assert(rows16.flatMap((r) => r.paths).includes("revoke.panel"));
  assert(!UNGATED.includes("revoke.panel"));
  assertEquals(NEXT_ENGINE_FEATURES, []);
  assertEquals([OPEN_VIA_LIST_ENGINE, REVOKE_PANEL_ENGINE], [16, 16]);
});

Deno.test("engine 16: an openVia list or a panel needs engine 16 and is refused under a cap of 15", () => {
  for (const r of [withRevoke({ method: "auto", openVia: ["Settings", "Keys"] }), withRevoke(PANEL)]) {
    assertEquals(recipeMinEngine(r), 16);
    assertEquals(minEngineFor(r), 16);
    assertEquals(publishGate(r, 16), 16);
    let threw = "";
    try {
      publishGate(r, 15);
    } catch (e) {
      threw = (e as Error).message;
    }
    assert(/needs engine 16/.test(threw), threw);
  }
  // the same recipes without the engine-16 field stay where they were
  assert(minEngineFor(withRevoke({ method: "auto", openVia: "Keys" })) < 16);
  const { panel: _p, ...multi } = PANEL;
  assertEquals(minEngineFor(withRevoke(multi)), 14);
  assertEquals(minEngineFor(withRevoke({ ...PANEL, panel: false })), 14);
});

const errs = (rv: unknown) =>
  lintV1({ ...structuredClone(FULL), revoke: rv }, FULL.site)[0].filter((e: string) => e.includes("revoke"));

Deno.test("lint: revoke.panel is true, and only with rowOpen + after (never with method auto or a single-page form)", () => {
  assertEquals(errs(PANEL), []);
  assert(errs({ ...PANEL, panel: "yes" }).some((e) => e.includes("revoke.panel: true")));
  assert(errs({ ...PANEL, panel: 1 }).some((e) => e.includes("revoke.panel: true")));
  assert(
    errs({ rowButton: "Delete", confirmButton: "Delete", panel: true }).some((e) =>
      e.includes("only with revoke.rowOpen")
    ),
  );
  assert(errs({ method: "auto", panel: true }).some((e) => e.includes("not with panel")));
  // the multi-page rules are unchanged: a panel does not let the single-page fields in
  assert(errs({ ...PANEL, inlineConfirm: true }).some((e) => e.includes("revoke.rowOpen: not with inlineConfirm")));
  assert(errs({ ...PANEL, menuItem: "Revoke" }).some((e) => e.includes("revoke.rowOpen: not with menuItem")));
  // and the clicks inside a panel are still one key's: no bulk wording
  assert(errs({ ...PANEL, after: [{ click: "Revoke all keys" }] }).some((e) => e.includes("more than one")));
});

Deno.test("helper: the job carries panel and needs 16; the extension runs it from its engine 19 (no refusal by name)", async () => {
  const entry: any = { id: "k1", site: FULL.site, label: "ks-test-a", siteRecord: { display: "mk_...wxyz" } };
  const [args, need, prob] = revokeJobArgs(entry, withRevoke(PANEL), null, true);
  assertEquals(prob, null);
  assertEquals(need, 16);
  assertEquals(args!.panel, true);
  assertEquals(args!.after, PANEL.after);
  const bg = await Deno.readTextFile(`${ROOT}/extension/background.js`);
  assert(!/for \(const f of \[[^\]]*"panel"[^\]]*\]\)/.test(bg), "the extension no longer refuses panel by name");
  assert(/KR6\.findPanel/.test(bg), "the extension finds the panel with the shared finder");
  const p4 = await Deno.readTextFile(`${ROOT}/src/helper/phase4.ts`);
  assert(!/const only = \[[^\]]*"panel"[^\]]*\]/.test(p4), "the helper sends panel to an engine-19 extension");
  assertEquals(extRevokeNeed(PANEL), 19);
});

Deno.test("extension engines: goneStatus / openVia need extension engine 17, the confirm layers 18; the rest none", () => {
  assertEquals(extRevokeNeed({ goneStatus: "Revoked" }), 17);
  assertEquals(extRevokeNeed({ openVia: ["A", "B"] }), 17);
  assertEquals(extRevokeNeed({ openVia: "A" }), 17);
  assertEquals(extRevokeNeed({ inlineConfirm: true, confirmButton: "Confirm" }), 18);
  assertEquals(extRevokeNeed({ overlayConfirm: "x" }), 18);
  assertEquals(extRevokeNeed({ expire: { option: "Now" }, goneStatus: "Revoked" }), 18);
  assertEquals(extRevokeNeed({ rowOpen: { selector: "button" }, after: [{ click: "Delete" }] }), 19);
  assertEquals(extRevokeNeed({ method: "auto" }), 19);
  assertEquals(extRevokeNeed({ rowButton: "Delete", inlineConfirm: false }), 0);
  assertEquals(extRevokeNeed(null), 0);
  assert(ENGINE >= 19, "the served engine runs every extension field");
});
