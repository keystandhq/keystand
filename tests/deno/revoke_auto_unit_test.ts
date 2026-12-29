// `revoke.method: "auto"` (decided 2026-12-19 by the maintainer): the pure parts. The chooser on plain data (which
// control, which menu item, which confirm, what to type), the reason codes, the recipe formats (lint, schema, engine
// number, v1 / v2 / phases), the Muse converter, and the dispatch (a recipe without `method` never reaches auto).
// No browser, no real ~/.keystand. Placeholder names only.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import {
  classify,
  type Ctl,
  isUnderstandBox,
  pickConfirm,
  pickMenuItem,
  pickRowControl,
  saysDelete,
  typedWord,
} from "../../src/core/revoke_auto_pick.ts";
import { iconByClass, iconByShape } from "../../src/core/icon_shapes.ts";
import { isRevokeWhy, REVOKE_WHY, whyOfHelper, whyOfReason } from "../../src/core/revoke_why.ts";
import { lintV1, REVOKE_NAMED_KEYS } from "../../src/core/recipe/lint_v1.ts";
import { lintAny } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { compilePhases, lintPhases, splitPhases } from "../../src/core/recipe/phases.ts";
import { minEngineFor, recipeMinEngine, REVOKE_AUTO_ENGINE } from "../../src/core/recipe/features.ts";
import { phasesFromRecording, type RecRow, verifyOf } from "../../src/core/recipe/muse_phases.ts";
import { revokeJobArgs } from "../../src/helper/sitekeys.ts";
import { DISPATCHED, revokeRow } from "../../src/playwright/revoke_row.ts";
import { NAMED_METHOD_FIELDS } from "../../src/playwright/revoke_auto.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import * as T from "../../src/core/telemetry.ts";

type Obj = Record<string, any>;
const NAME = "ks-k7f2-delete-me";
const c = (i: number, o: Partial<Ctl>): Ctl => ({ i, ...o });
const kind = (o: Partial<Ctl>, label = NAME, words?: string[]) => classify(c(0, o), { label, words }).kind;

// ------------------------------------------------------------------------------------------------ the chooser
Deno.test("auto words: delete, revoke, remove and trash are deletes; regenerate, rotate, reset and roll never are", () => {
  for (const w of ["Delete", "Revoke", "Remove", "Revoke key", "Delete API key", "Trash", "delete_forever"]) {
    assertEquals(kind({ text: w }), "delete", w);
  }
  for (
    const w of [
      "Regenerate",
      "Rotate key",
      "Reset",
      "Roll key",
      "Renew",
      "Restore",
      "Undo delete",
      "Regenerate and delete old",
    ]
  ) {
    assertEquals(kind({ text: w }), "other", w);
  }
  // deactivate and disable are not deletes unless the recipe says so (`revoke.words`)
  assertEquals(kind({ text: "Deactivate" }), "other");
  assertEquals(kind({ text: "Deactivate" }, NAME, ["Deactivate"]), "delete");
  assertEquals(kind({ text: "Supprimer" }, NAME, ["Supprimer"]), "delete");
});

Deno.test("auto words: a bulk control and a delete of something that is not a key are never candidates", () => {
  for (const w of ["Delete all", "Revoke all keys", "Delete selected", "Remove API keys", "Delete everything"]) {
    assertEquals(kind({ text: w }), "bulk", w);
  }
  for (const w of ["Delete account", "Delete project", "Remove member", "Delete workspace"]) {
    assertEquals(kind({ text: w }), "other", w);
  }
});

Deno.test('auto names: our key\'s own name never names a control ("Options for ks-…-delete-me" is a menu, not a delete)', () => {
  assertEquals(kind({ aria: `Options for ${NAME}` }), "menu");
  assertEquals(kind({ aria: `Delete API key ${NAME}` }), "delete");
  // the key's name as a link, and its mask as a copy button, are not unnamed controls
  assertEquals(kind({ text: NAME, tag: "a" }), "other");
  assertEquals(kind({ text: "sk-••••••abcd" }), "other");
  assertEquals(kind({ text: NAME, aria: "Delete" }), "delete");
});

Deno.test("auto names: every source a person reads, in order; then the test id, the icon class, the icon's shape", () => {
  assertEquals(kind({ svgTitle: "Trash" }), "delete");
  assertEquals(kind({ title: "Remove" }), "delete");
  assertEquals(kind({ tip: "Revoke" }), "delete");
  assertEquals(kind({ alt: "delete" }), "delete");
  assertEquals(kind({ testid: "delete-key-button" }), "delete");
  assertEquals(kind({ testid: "copy-key" }), "other");
  assertEquals(kind({ iconCls: "lucide lucide-trash-2" }), "delete");
  assertEquals(kind({ iconCls: "tabler-icon tabler-icon-dots-vertical" }), "menu");
  assertEquals(kind({ iconCls: "lucide lucide-copy" }), "other");
  assertEquals(kind({ iconCls: "lucide lucide-refresh-cw" }), "other");
  assertEquals(kind({ paths: ["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7"] }), "delete");
  assertEquals(kind({ dots: 3 }), "menu");
  assertEquals(kind({ aria: "ThreeDot" }), "menu");
  assertEquals(kind({ text: "more_vert" }), "menu");
  assertEquals(kind({ aria: "Open menu", haspopup: true }), "menu");
  assertEquals(kind({ haspopup: true }), "menu");
  assertEquals(kind({ paths: ["M9 9l5 5"] }), "none");
  assertEquals(iconByClass("fa-solid fa-trash-can"), "delete");
  assertEquals(iconByShape({ paths: ["M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2z"] }), "menu");
  assertEquals(iconByShape({ paths: ["M1 1"] }), null);
});

Deno.test("auto pick: the one delete; else the one menu; else the one unnamed control; two at any tier stop", () => {
  const o = { label: NAME };
  const copy = c(0, { text: "Copy" }), del = c(1, { aria: "Delete" }), menu = c(2, { aria: "More" }), mute = c(3, {});
  assertEquals(pickRowControl([copy, del, menu, mute], o), {
    pick: 1,
    tier: "delete",
    names: ["copy", "delete", "more", "(no name)"],
  });
  assertEquals((pickRowControl([copy, menu, mute], o) as any).tier, "menu");
  assertEquals(pickRowControl([copy, mute], o), { pick: 3, tier: "opener", names: ["copy", "(no name)"] });
  assertEquals((pickRowControl([del, c(4, { text: "Remove" })], o) as any).stop, "two-controls");
  assertEquals((pickRowControl([menu, c(4, { text: "Actions" })], o) as any).stop, "two-controls");
  assertEquals((pickRowControl([mute, c(4, {}), c(5, {})], o) as any).stop, "two-controls");
  assertEquals((pickRowControl([copy, c(4, { text: "Regenerate" })], o) as any).stop, "opener-not-found");
  assertEquals((pickRowControl([], o) as any).stop, "opener-not-found");
  // a disabled control is not pressed, and a bulk one is never a candidate
  assertEquals((pickRowControl([{ ...del, disabled: true }], o) as any).stop, "opener-not-found");
  assertEquals((pickRowControl([c(0, { text: "Delete all" })], o) as any).stop, "opener-not-found");
});

Deno.test('auto menu: the one delete item; "Delete all" is never it; none or two stop', () => {
  const o = { label: NAME };
  assertEquals(
    (pickMenuItem([c(0, { text: "Edit" }), c(1, { text: "Delete all keys" }), c(2, { text: "Delete" })], o) as any)
      .pick,
    2,
  );
  assertEquals((pickMenuItem([c(0, { text: "Revoke" })], o) as any).pick, 0);
  assertEquals(
    (pickMenuItem([c(0, { text: "Edit" }), c(1, { text: "Rename" })], o) as any).stop,
    "menu-item-not-found",
  );
  // a plain Delete beside items that only say Revoke is the one (DELETE_OVER_REVOKE, since 1.1.7, Kong Konnect)
  assertEquals((pickMenuItem([c(0, { text: "Delete" }), c(1, { text: "Revoke" })], o) as any).pick, 0);
  assertEquals((pickMenuItem([c(0, { text: "Delete key" }), c(1, { text: "Remove" })], o) as any).stop, "two-controls");
});

Deno.test("auto menu: plain Delete over Revoke, only with no bulk or regenerate item and one plain Delete", () => {
  const o = { label: NAME };
  const pick = (...names: string[]) => pickMenuItem(names.map((t, i) => c(i, { text: t })), o) as any;
  assertEquals(pick("Edit", "Revoke", "Delete").pick, 2, "Kong's token menu");
  assertEquals(pick("Revoke token", "Delete token").pick, 1);
  assertEquals(pick("Edit", "Revoke", "Delete", "Revoke all").stop, "two-controls", "a bulk item in the menu");
  assertEquals(pick("Revoke", "Delete", "Regenerate").stop, "two-controls", "a regenerate item in the menu");
  assertEquals(pick("Revoke", "Delete", "Roll key").stop, "two-controls", "a roll item in the menu");
  assertEquals(pick("Delete", "Delete key", "Revoke").stop, "two-controls", "two plain deletes");
  assertEquals(pick("Delete", "Remove", "Revoke").stop, "two-controls", "a remove beside them");
  assertEquals(pick("Delete forever", "Revoke").stop, "two-controls", "not a plain delete");
  assertEquals(pick("Revoke", "Revoke key").stop, "two-controls", "no delete at all");
});

Deno.test("auto confirm: the one delete-like button; a plain yes only when the layer is about a delete; cancel never", () => {
  const o = { label: NAME };
  const cancel = c(0, { text: "Cancel" }), del = c(1, { text: "Delete key" }), yes = c(2, { text: "Yes" });
  assertEquals((pickConfirm([cancel, del], { ...o, aboutDelete: true }) as any).pick, 1);
  assertEquals((pickConfirm([cancel, yes], { ...o, aboutDelete: true }) as any).pick, 2);
  assertEquals((pickConfirm([cancel, yes], { ...o, aboutDelete: false }) as any).stop, "confirm-not-found");
  assertEquals(
    (pickConfirm([cancel, c(3, { text: "Save" })], { ...o, aboutDelete: true }) as any).stop,
    "confirm-not-found",
  );
  assertEquals((pickConfirm([del, c(3, { text: "Revoke" })], { ...o, aboutDelete: true }) as any).stop, "two-confirms");
  assertEquals(
    (pickConfirm([c(3, { text: "Delete all keys" }), cancel], { ...o, aboutDelete: true }) as any).stop,
    "confirm-not-found",
  );
  assertEquals(kind({ text: "No, keep it" }), "cancel");
  assertEquals(kind({ text: "Don't delete" }), "cancel");
  assertEquals(kind({ text: "Yes, delete" }), "delete");
  assert(saysDelete("Are you sure you want to revoke this key?"));
  assert(!saysDelete("Rename this key"));
});

Deno.test("auto typed confirm: the recipe's word; our name when the dialog shows it; the quoted word, letters only; else our name", () => {
  assertEquals(typedWord({ text: "Type DELETE to confirm." }, NAME), "DELETE");
  assertEquals(typedWord({ text: 'Please type "delete my key" to confirm' }, NAME), "delete my key");
  assertEquals(typedWord({ text: "To confirm, type the key name below", emphasised: [NAME] }, NAME), NAME);
  assertEquals(typedWord({ text: "Enter the name of the key to delete it." }, NAME), NAME);
  assertEquals(typedWord({ text: "Type DELETE to confirm." }, NAME, "revoke"), "revoke");
  // a quoted thing that is not letters only is never typed: our own name is
  assertEquals(typedWord({ text: 'Type "rm -rf 123" to confirm' }, NAME), NAME);
  assertEquals(typedWord({ text: 'Type "x1y2" to confirm' }, null), null);
  assertEquals(typedWord({ text: "Type to confirm", placeholder: "DELETE" }, NAME), "DELETE");
});

Deno.test("auto typed confirm, TYPE_ID: the dialog says type <id>, one short id of letters and digits drawn emphasised (Mixlayer)", () => {
  const t =
    `Delete API key This permanently deletes the key. ${NAME} sk_mxl_5PCGn0bc_•••• Type 5PCGn0bc to confirm Cancel Delete key`;
  // the dialog also shows our name and the mask emphasised: the sentence names the id, so the id is typed
  assertEquals(
    typedWord({ text: t, emphasised: [NAME, "sk_mxl_5PCGn0bc_••••", "5PCGn0bc"], placeholder: "Enter key ID" }, NAME),
    "5PCGn0bc",
  );
  // negative controls: the id not emphasised -> our name, as before
  assertEquals(typedWord({ text: t, emphasised: [NAME] }, NAME), NAME);
  // quoted plain text is never typed when it is not letters only
  assertEquals(typedWord({ text: 'Type "x1y2z3w4" to delete this key' }, NAME), NAME);
  // 1.1.11: a letters-only id (Mixlayer drew "DpybBhyy" on another account) is typed the same way
  const t2 = `Delete API key ${NAME} sk_mxl_DpybBhyy_•••• Type DpybBhyy to confirm Cancel Delete key`;
  assertEquals(typedWord({ text: t2, emphasised: [NAME, "sk_mxl_DpybBhyy_••••", "DpybBhyy"] }, NAME), "DpybBhyy");
  assertEquals(typedWord({ text: t2, emphasised: [NAME] }, NAME), NAME);
  // digits only, or a word with other signs: not an id
  assertEquals(typedWord({ text: "Type 12345678 to confirm", emphasised: ["12345678"] }, NAME), NAME);
  assertEquals(typedWord({ text: "Type a1-b2-c3 to confirm", emphasised: ["a1-b2-c3"] }, NAME), NAME);
  // an emphasised id the sentence does not name: not typed
  assertEquals(
    typedWord(
      { text: "Key 5PCGn0bc will be deleted. Type the key name to confirm", emphasised: ["5PCGn0bc", NAME] },
      NAME,
    ),
    NAME,
  );
});

Deno.test('auto box: one "I understand" box is ticked; a box about other keys is not', () => {
  assert(isUnderstandBox("I understand this cannot be undone"));
  assert(isUnderstandBox("I understand that apps using this key will stop working"));
  assert(!isUnderstandBox("Also delete all other keys"));
  assert(!isUnderstandBox("Subscribe to the newsletter"));
});

// ------------------------------------------------------------------------------------------------ reason codes
Deno.test("reason codes: a closed list; runRevoke's fixed sentences map onto it (both methods carry one)", () => {
  assert(REVOKE_WHY.every((w) => /^[a-z-]+$/.test(w)));
  assert(isRevokeWhy("opener-not-found") && !isRevokeWhy("page says hello"));
  const cases: Array<[string, string, string | null, string]> = [
    ["needs-human", "the key list did not load", "none", "list-not-loaded"],
    [
      "needs-human",
      "the key is on the site's list but its row did not draw; nothing was pressed",
      "none",
      "row-not-seen",
    ],
    ["needs-human", "x", "tie", "two-rows"],
    ["needs-human", "x", "ask", "approval-needed"],
    ["needs-human", "2 controls named Delete in the row, not one", "pick", "two-controls"],
    ["needs-human", "0 controls named Delete in the row, not one", "pick", "opener-not-found"],
    ["needs-human", "the row button selector matched 8 elements, not one", "pick", "two-controls"],
    ["error", "the menu item Delete did not appear (the row control was pressed once)", "pick", "menu-item-not-found"],
    ["error", "no Delete key button (the row control was pressed once)", "pick", "confirm-not-found"],
    [
      "refused",
      "the confirm dialog shows another key's name; nothing was confirmed (the row control was pressed once)",
      "pick",
      "another-keys-row",
    ],
    ["error", "the row is still on the page after the confirm", "pick", "still-there"],
    ["unverified", "the keys list did not load again, so the delete could not be verified", "pick", "proof-unclear"],
    ["needs-login", "signed out", null, "signed-out"],
    ["wrong-key", "x", "pick", "wrong-key"],
    ["needs-human", "the key's row changed before the click; nothing was pressed", "pick", "row-not-pinned"],
    ["refused", "revoke was not approved", "pick", "refused"],
    ["error", "something nobody wrote down", "pick", "other"],
  ];
  for (const [status, reason, verdict, want] of cases) assertEquals(whyOfReason(status, reason, verdict), want, reason);
});

Deno.test("reason codes: the result's `why` goes into the dev test log's detail as a fixed word, and only a listed one", () => {
  T.begin("revoke");
  T.noteResult({ status: "error", site: "mockdash", reason: "site_failed", why: "opener-not-found" });
  assertEquals(T.notesForTests()?.why, "opener-not-found");
  T.begin("revoke");
  T.noteResult({ status: "error", site: "mockdash", reason: "site_failed", why: "the page said: hello" });
  assertEquals(T.notesForTests()?.why ?? null, null);
  T.begin("none");
});

Deno.test("reason codes: every revoke line of the dev log carries one (why=<code>), a delete what proved it", () => {
  assertEquals(T.revokeDetail("revoke", "error", { why: "opener-not-found" }), "why=opener-not-found");
  assertEquals(T.revokeDetail("revoke", "needs_human", {}), "why=other");
  assertEquals(T.revokeDetail("revoke", "ok", { proof: "list" }), "proof=list");
  assertEquals(T.revokeDetail("revoke", "ok", {}), null);
  assertEquals(T.revokeDetail("get", "error", {}), null);
  assertEquals(whyOfHelper("revoke_unsupported"), "unsupported");
  assertEquals(whyOfHelper("no_delete_regenerate_only"), "unsupported");
  assertEquals(whyOfHelper("needs_playwright"), "needs-playwright");
  assertEquals(whyOfHelper("not_approved"), "not-approved");
  assertEquals(whyOfHelper("site_failed"), null);
  T.begin("revoke");
  T.noteResult({ status: "needs_human", site: "mockdash", reason: "revoke_unsupported" });
  assertEquals(T.notesForTests()?.why, "unsupported");
  T.begin("none");
});

// ------------------------------------------------------------------------------------------------ recipe formats
ceilingForTests("mockdash", ["mockdash.dev"]);
const RECIPE = (revoke: Obj | null): Obj => ({
  site: "mockdash",
  domains: ["mockdash.dev"],
  envVar: "MOCKDASH_API_KEY",
  startUrl: "https://app.mockdash.dev/keys",
  keysPage: "https://app.mockdash.dev/keys",
  loginPatterns: ["/login"],
  steps: [
    { action: "click", text: "Create API key" },
    { action: "click", text: "Create key", selector: "#mint", mints: true },
    { action: "readKey", prefix: "mk_" },
  ],
  check: { url: "https://api.mockdash.dev/v1/me", header: "Authorization", value: "Bearer {key}" },
  ...(revoke ? { revoke } : {}),
  learnedBy: "agent",
  learnedAt: "2026-12-05T00:00:00Z",
  verified: { level: "key", at: "2026-12-05T00:00:00Z" },
});
const errs = (rv: Obj) => lintV1(RECIPE(rv), "mockdash")[0].filter((e) => e.startsWith("revoke"));

Deno.test("lint v1: revoke { method: auto } needs no control names; its few exceptions are closed", () => {
  assertEquals(errs({ method: "auto" }), []);
  assertEquals(
    errs({
      method: "auto",
      rowText: "{label}",
      openVia: "API Keys",
      words: ["Supprimer"],
      confirmType: "DELETE",
      nativeConfirm: "Delete this key?",
      verify: [{ action: "goto", path: "/settings/keys" }, { action: "wait-list-drawn" }, {
        action: "expect-absent",
        text: "{label}",
      }],
      recorded: { rowButton: "Delete", confirmButton: "Delete key", note: 'button "Delete" in the row' },
      note: "auto",
    }),
    [],
  );
  assert(errs({ method: "smart" })[0].includes('only "auto"'));
  assert(errs({ method: "auto", words: ["Regenerate"] }).some((e) => e.includes("replaces a key")));
  assert(errs({ method: "auto", words: ["Delete all keys"] }).some((e) => e.includes("more than one key")));
  assert(errs({ method: "auto", words: ["x1"] }).length === 1);
  const V = (...steps: Obj[]) => errs({ method: "auto", verify: steps });
  assertEquals(V({ action: "reload" }, { action: "expect-absent" }), []);
  assertEquals(
    V({ action: "expect-text", text: "API key deleted" }, { action: "reload" }, { action: "expect-count-drops" }),
    [],
  );
  assert(V({ action: "goto", path: "https://evil.example/keys" }, { action: "expect-absent" }).length === 1);
  assert(V({ action: "goto", path: "/keys?account=123" }, { action: "expect-absent" }).length === 1);
  assert(V({ action: "click", text: "Delete" }, { action: "reload" }, { action: "expect-absent" }).length === 1);
  assert(V({ action: "reload" }, { action: "expect-absent", text: "another-key" }).length === 1);
  assert(V({ action: "reload" }, { action: "expect-absent", selector: "#x" }).length === 1);
  assert(
    V({ action: "expect-text", text: "see https://x.test" }, { action: "reload" }, { action: "expect-absent" })
      .length === 1,
  );
  // words alone (a toast) prove nothing, and neither does a look at the page the press was made on
  assertEquals(V({ action: "expect-text", text: "{label} was deleted" }), []);
  assertEquals(V({ action: "expect-absent" }), []);
  assert(V({ action: "reload" }, { action: "wait-list-drawn" })[0].includes("at least one expect"));
  assertEquals(
    lintV1(
      { ...RECIPE({ method: "auto" }), check: { ...RECIPE(null).check, hint: "the models list answers" } },
      "mockdash",
    )[0].filter((e) => e.startsWith("check")),
    [],
  );
  assert(
    lintV1({ ...RECIPE(null), check: { ...RECIPE(null).check, hint: "see https://x.test" } }, "mockdash")[0].some((e) =>
      e.startsWith("check.hint")
    ),
  );
  assert(errs({ method: "auto", verify: [] }).length === 1);
  assert(errs({ method: "auto", recorded: { script: "alert(1)" } }).length === 1);
  assert(errs({ method: "auto", recorded: { note: "see https://example.com" } }).length === 1);
  assert(errs({ method: "auto", confirmType: "rm -rf" }).length === 1);
});

Deno.test("lint v1: one method per recipe: method auto with any named-control field is refused", () => {
  for (const k of REVOKE_NAMED_KEYS) {
    const v = k === "inlineConfirm"
      ? true
      : k === "expire"
      ? { option: "Now" }
      : k === "after"
      ? [{ click: "Delete" }]
      : "Delete";
    assert(errs({ method: "auto", [k]: v }).some((e) => e.includes(`not with ${k}`)), k);
  }
  // the runner refuses the same fields, whatever a linter let through
  for (const k of REVOKE_NAMED_KEYS) assert((NAMED_METHOD_FIELDS as readonly string[]).includes(k), k);
  // and the auto-only fields mean nothing without the method
  assert(errs({ rowButton: "Delete", words: ["Supprimer"] }).some((e) => e.includes("only with method auto")));
  assert(
    errs({ rowButton: "Delete", verify: [{ action: "reload" }, { action: "expect-absent" }] }).some((e) =>
      e.includes("only with method auto")
    ),
  );
  // a recipe without `method` lints exactly as before
  assertEquals(errs({ rowButton: "Delete", confirmButton: "Delete key" }), []);
  assert(errs({ confirmButton: "Delete key" }).some((e) => e.includes("rowButton: required")));
});

Deno.test("v2 and phases layouts carry revoke { method: auto } unchanged, and lint clean", () => {
  const v1 = RECIPE({ method: "auto", verify: [{ action: "reload" }, { action: "expect-absent" }] });
  const v2 = v1ToV2(v1);
  assertEquals(v2.revoke, v1.revoke);
  assertEquals(lintAny(v2, "mockdash")[0].filter((e) => e.startsWith("revoke")), []);
  assertEquals(v2ToV1(v2)?.revoke, v1.revoke);
  const ph = splitPhases(v1);
  assertEquals(ph.phases.revoke, v1.revoke);
  assertEquals(compilePhases(ph).revoke, v1.revoke);
  assertEquals(lintPhases(ph, "mockdash").filter((e) => /revoke/.test(e)), []);
});

Deno.test("schema: both recipe schemas accept revoke { method: auto } and refuse it beside a named control", async () => {
  const { Validator } = await import("../../tools/jsonschema.ts");
  for (const f of ["recipe.schema.json", "recipe.v2.schema.json"]) {
    const schema = JSON.parse(await Deno.readTextFile(`${ROOT}/schema/${f}`));
    const val = new Validator(schema);
    const ok = (v: unknown) => val.errors(v, schema.properties.revoke).length === 0;
    assert(ok({ method: "auto" }), f);
    assert(
      ok({
        method: "auto",
        words: ["Supprimer"],
        verify: [{ action: "goto", path: "/keys" }, { action: "wait-list-drawn" }, {
          action: "expect-absent",
          text: "{label}",
        }],
        recorded: { rowButton: "Delete" },
      }),
      f,
    );
    assert(!ok({ method: "auto", rowButton: "Delete" }), f);
    assert(!ok({ method: "smart" }), f);
    assert(!ok({ method: "auto", verify: [{ action: "goto", path: "https://x.test/keys" }] }), f);
    assert(ok({ rowButton: "Delete", confirmButton: "Delete key" }), f);
  }
});

Deno.test("engine 15: a recipe with method auto needs it; one without needs what it needed before", () => {
  assertEquals(REVOKE_AUTO_ENGINE, 15);
  assertEquals(recipeMinEngine(RECIPE({ method: "auto" })), 15);
  assertEquals(minEngineFor(v1ToV2(RECIPE({ method: "auto" }))), 15);
  const before = recipeMinEngine(RECIPE({ rowButton: "Delete", confirmButton: "Delete key" }));
  assert(before < 15, String(before));
  // the auto-only fields are in the engine table, so none can ship to an engine that would drop it
  assertEquals(recipeMinEngine(RECIPE({ method: "auto", words: ["Supprimer"] })), 15);
});

Deno.test("job: the revoke job carries the method and its exceptions; `recorded` (documentation) is never handed to an engine", () => {
  const e = { id: "k1", site: "mockdash", label: NAME, siteRecord: { display: "mk_...wxyz" } };
  const [args, need, prob] = revokeJobArgs(
    e,
    RECIPE({
      method: "auto",
      confirmType: "DELETE",
      verify: [{ action: "reload" }, { action: "expect-absent" }],
      recorded: { rowButton: "Delete" },
    }),
    null,
    true,
  );
  assertEquals(prob, null);
  assertEquals(need, 15);
  assertEquals(args!.method, "auto");
  assertEquals(args!.confirmValue, "DELETE");
  assertEquals(args!.verify, [{ action: "reload" }, { action: "expect-absent" }]);
  assert(!("recorded" in args!) && !("rowButton" in args!));
  const [old] = revokeJobArgs(e, RECIPE({ rowButton: "Delete", confirmButton: "Delete key" }), null, true);
  assert(!("method" in old!));
});

// ------------------------------------------------------------------------------------------------ the dispatch
Deno.test("dispatch: a recipe in the locked clone either names no method (the named method) or names exactly auto", async () => {
  let n = 0;
  for await (const f of Deno.readDir(`${ROOT}/recipes`)) {
    if (!f.isFile || !f.name.endsWith(".json")) continue;
    const r = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/${f.name}`));
    n++;
    assert(!(r.revoke && "method" in r.revoke) || r.revoke.method === "auto", f.name);
  }
  assert(n > 50, `${n} recipes read`);
});

Deno.test("dispatch: a job without `method` runs runRevoke and never the auto method; the recipe's word decides, nothing else", async () => {
  const gotos: string[] = [];
  const page: any = {
    url: () => "https://app.mockdash.dev/keys",
    goto: (u: string) => (gotos.push(u), Promise.reject(new Error("no browser in this test"))),
    evaluate: () => Promise.reject(new Error("no browser in this test")),
    waitForTimeout: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    mouse: { click: () => Promise.resolve() },
    on: () => {},
    off: () => {},
    locator: () => ({}),
  };
  const before = { ...DISPATCHED };
  const out: any = await revokeRow(page, "", {
    url: "https://app.mockdash.dev/keys",
    domains: ["mockdash.dev"],
    name: NAME,
    rowButton: "Delete",
  });
  assertEquals(DISPATCHED, { named: before.named + 1, auto: before.auto });
  assertEquals(out.errorInfo.kind, "step-failed");
  assertEquals(gotos.length, 1);
  // an unknown method is refused before anything runs: never a guess, never a fallback to the other method
  const bad: any = await revokeRow(page, "", {
    url: "https://app.mockdash.dev/keys",
    domains: ["mockdash.dev"],
    name: NAME,
    rowButton: "Delete",
    method: "smart",
  });
  assertEquals(bad.errorInfo.kind, "revoke-refused");
  assertEquals(gotos.length, 1);
  assertEquals(DISPATCHED, { named: before.named + 1, auto: before.auto });
});

// ------------------------------------------------------------------------------------------------ the Muse converter
const P = "app.mockdash.dev/keys";
const REC = (extra: RecRow[] = [], del: Partial<RecRow> = {}): RecRow[] => [
  { kind: "run", label: "ks-muse-1a2b3c4d" },
  { kind: "step", do: "click", role: "button", text: "Create API key", page: P },
  {
    kind: "step",
    do: "fill",
    role: "textbox",
    text: "Name",
    value: "ks-muse-1a2b3c4d",
    page: P,
    el: { tag: "input", name: "name" },
  },
  { kind: "step", do: "click", role: "button", text: "Create key", page: P, creates_key: true },
  {
    kind: "step",
    do: "click",
    role: "button",
    text: "",
    page: P,
    row: "ks-muse-1a2b3c4d sk-...abcd",
    el: { tag: "button", inRow: "ks-muse-1a2b3c4d", hasIcon: true },
    objective: "delete_key",
    ...del,
  },
  { kind: "step", do: "click", role: "menuitem", text: "Revoke", page: P },
  { kind: "step", do: "click", role: "button", text: "Revoke", page: P, el: { tag: "button", inDialog: true } },
  ...extra,
  { kind: "done", page: P },
];

Deno.test("muse converter: with revoke auto it writes method auto, keeps what was pressed as `recorded`, and never a guessed selector", () => {
  const named = phasesFromRecording(REC());
  const auto = phasesFromRecording(REC(), { revoke: "auto" });
  // the default is unchanged: the same named block as before this option existed
  assert(!named.revoke || !("method" in named.revoke));
  const rv = auto.revoke as any;
  assertEquals(rv.method, "auto");
  assertEquals(rv.rowText, "{label}");
  assert(typeof rv.recorded.note === "string" && rv.recorded.note.length > 0);
  assert(!auto.notes.some((n) => n.includes("revoke not written")), auto.notes.join("; "));
  assert(named.notes.some((n) => n.includes("revoke not written")) === (named.revoke === null));
  for (const k of REVOKE_NAMED_KEYS) assert(!(k in rv), k);
  assert(!JSON.stringify(rv).includes("ks-muse-1a2b3c4d"), "the test key's own name is never written");
  // and the recipe it makes lints
  assertEquals(errs(rv), []);
  // everything else of the phases is the same either way
  assertEquals({ ...auto, revoke: null, notes: [] }, { ...named, revoke: null, notes: [] });
});

Deno.test("muse converter: the steps the guide verified its delete by become revoke.verify (paths and words, never an id or a host)", () => {
  const GONE = [{ action: "wait-list-drawn" }, { action: "expect-absent", text: "{label}" }];
  // the short form: one row saying which page was loaded again with our key's name gone
  const auto = phasesFromRecording(
    REC([{ kind: "verify", what: "gone", page: "app.mockdash.dev/settings/keys?tab=1" }]),
    {
      revoke: "auto",
    },
  );
  assertEquals(auto.revoke!.verify, [{ action: "goto", path: "/settings/keys" }, ...GONE]);
  assertEquals(errs(auto.revoke as any), []);
  // a path with an account's id in it is not written: the page the row was on is loaded again instead
  assertEquals(verifyOf([{ kind: "verify", what: "gone", page: "app.mockdash.dev/org/8f3a2b1c9d7e/keys" }]), [
    { action: "reload" },
    ...GONE,
  ]);
  assertEquals(verifyOf([{ kind: "verify", what: "never", page: P }]), undefined);
  assertEquals(phasesFromRecording(REC(), { revoke: "auto" }).revoke!.verify, undefined);
  // the long form: the guide's own steps, in order
  const steps: RecRow[] = [
    { kind: "run", label: "ks-muse-1a2b3c4d" },
    {
      kind: "verify-step",
      action: "expect-text",
      text: "API key revoked",
    },
    { kind: "verify-step", action: "expect-text", text: "x".repeat(80) },
    { kind: "verify-step", action: "goto", path: "app.mockdash.dev/keys" },
    { kind: "verify-step", action: "wait-list-drawn" },
    { kind: "verify-step", action: "expect-count-drops" },
    { kind: "verify-step", action: "expect-absent" },
    { kind: "verify-step", action: "click" },
  ];
  const v = verifyOf(steps)!;
  assertEquals(v, [
    { action: "expect-text", text: "API key revoked" },
    { action: "goto", path: "/keys" },
    { action: "wait-list-drawn" },
    { action: "expect-count-drops" },
    { action: "expect-absent", text: "{label}" },
  ]);
  assertEquals(errs({ method: "auto", verify: v }), []);
  // steps that expect nothing are not written (a toast alone is written; the engine never takes it as proof)
  assertEquals(
    verifyOf([{ kind: "verify-step", action: "reload" }, { kind: "verify-step", action: "wait-list-drawn" }]),
    undefined,
  );
});

Deno.test("muse converter: with the row's controls recorded, the auto chooser is run offline; a row it would misread is held back", () => {
  const row: Ctl[] = [c(0, { iconCls: "lucide lucide-copy" }), c(1, {})];
  const fits = phasesFromRecording(REC([], { rowControls: row, rowControl: 1 }), { revoke: "auto" });
  assertEquals((fits.revoke as any).method, "auto");
  assert((fits.revoke as any).note.includes("picks the control the recording pressed"));
  const two = phasesFromRecording(REC([], { rowControls: [c(0, {}), c(1, {})], rowControl: 1 }), { revoke: "auto" });
  assertEquals(two.revoke, null);
  assert(two.notes.some((n) => n.includes("method auto does not fit this site as recorded (two-controls)")));
  const wrong = phasesFromRecording(REC([], { rowControls: row, rowControl: 0 }), { revoke: "auto" });
  assertEquals(wrong.revoke, null);
});
