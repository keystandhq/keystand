// Recipe format 3 (src/core/recipe/v3.ts): the linter, words only. No selectors, no generated ids.
import { assert, assertEquals } from "./_assert.ts";
import { lintAny } from "../../src/core/recipe/lint_v2.ts";
import { FORMAT_V3, isV3, lintV3, v3RevokeSpec, wordProblem } from "../../src/core/recipe/v3.ts";

type Obj = Record<string, any>;
const V2: Obj = { format: "keystand.recipe/2", site: "mockdash" };
export const GOOD = (): Obj => ({
  format: FORMAT_V3,
  site: "mockdash",
  domains: ["mockdash.dev"],
  envVar: "MOCKDASH_API_KEY",
  keysPage: "https://app.mockdash.dev/keys",
  signIn: { route: ["github", "email code"], from: "mockdash.dev" },
  create: { press: ["Create API key", "Create"], name: ["Name"], key: ["API key"] },
  delete: { path: ["View", "Edit", "Delete", "Confirm"], nativeConfirm: "Delete this key?" },
  check: { url: "https://api.mockdash.dev/v1/me", header: "Authorization", value: "Bearer {key}" },
  when: [{ see: "Accept all cookies", press: "Reject all" }],
  nav: ["Settings", "API keys"],
  legacy: V2,
});
const errs = (r: Obj) => lintV3(r, "mockdash")[0];

Deno.test("v3: a good recipe lints clean, and lintAny sends it to the v3 linter", () => {
  assert(isV3(GOOD()));
  assertEquals(errs(GOOD()), []);
  assertEquals(lintAny(GOOD(), "mockdash")[0], []);
});

Deno.test("v3: only the nine fields (and format, site, legacy)", () => {
  assert(errs({ ...GOOD(), steps: [] }).some((e) => e.includes("unknown field 'steps'")));
  assert(errs({ ...GOOD(), revoke: {} }).some((e) => e.includes("unknown field 'revoke'")));
  assert(
    errs({ ...GOOD(), delete: { ...GOOD().delete, rowOpen: "x" } }).some((e) => e.includes("delete: unknown field")),
  );
});

Deno.test("v3: CSS selectors and generated ids are refused, everywhere words go", () => {
  const bad = [
    "#api-key-name",
    ".btn-primary",
    "button.delete",
    "div > button",
    "[aria-label=Delete]",
    "button:has-text('Delete')",
    "input[name=x]",
    "radix-:r1:-trigger",
    ":r5:",
    "btn-3f9a8c2b1d",
    "1b4e28ba-2fa1-11d2-883f-0016d3cca427",
    "a1b2c3d4e5f6g7",
    "https://x.dev",
  ];
  for (const w of bad) {
    assert(wordProblem(w) !== null, w);
    const r = GOOD();
    r.delete.path = ["View", w];
    assert(errs(r).some((e) => e.includes("delete.path[1]")), w);
    const c = GOOD();
    c.create.press = [w];
    assert(errs(c).some((e) => e.includes("create.press[0]")), w);
    const n = GOOD();
    n.nav = [w];
    assert(errs(n).some((e) => e.includes("nav[0]")), w);
  }
  for (const w of ["Create API key", "Delete key", "Sign in", "Next", "Don't allow", "30 days", "icon-free words"]) {
    assertEquals(wordProblem(w), null, w);
  }
});

Deno.test("v3: delete.path takes icon:<name>, only there, and not alone", () => {
  const r = GOOD();
  r.delete.path = ["icon:more", "Delete", "Confirm"];
  assertEquals(errs(r), []);
  r.delete.path = ["icon:trash"];
  assert(errs(r).some((e) => e.includes("needs a step after it")));
  const c = GOOD();
  c.create.press = ["icon:plus"];
  assert(errs(c).some((e) => e.includes("only for delete.path")));
  r.delete.path = ["View", "icon:Trash Can!"];
  assert(errs(r).some((e) => e.includes("icon:")));
});

Deno.test("v3: delete.path is one key's row: no bulk words, 1 to 5 entries", () => {
  const r = GOOD();
  r.delete.path = ["Delete key", "Delete"]; // the row's own Delete opens the confirm dialog (v2's rowButton + confirmButton)
  assertEquals(errs(r), []);
  r.delete.path = ["Delete key"]; // one press in our row: it is the delete (v2's rowButton)
  assertEquals(errs(r), []);
  r.delete.path = ["View", "Delete all keys"];
  assert(errs(r).some((e) => e.includes("more than one")));
  r.delete.path = [];
  assert(errs(r).some((e) => e.includes("delete.path")));
  r.delete.path = ["a", "b", "c", "d", "e", "f"].map((x) => `Step ${x}`);
  assert(errs(r).some((e) => e.includes("delete.path")));
  r.delete = { path: ["View", "Delete"], typeConfirm: "delete 2 keys now" }; // a digit: never the fixed words of a confirm
  assert(errs(r).some((e) => e.includes("typeConfirm")));
});

Deno.test("v3: `when` is reversible only", () => {
  for (const press of ["Delete", "Create key", "Accept all", "I agree", "Upgrade", "Revoke", "Submit"]) {
    const r = GOOD();
    r.when = [{ see: "Welcome", press }];
    assert(errs(r).some((e) => e.includes("not a reversible press")), press);
  }
  for (const press of ["Skip", "Not now", "Reject all", "Close", "Dismiss", "Maybe later"]) {
    const r = GOOD();
    r.when = [{ see: "Welcome", press }];
    assertEquals(errs(r), [], press);
  }
});

Deno.test("v3: domains, envVar, keysPage and check keep v2's rules", () => {
  const r = GOOD();
  r.keysPage = "https://evil.example/keys";
  assert(errs(r).some((e) => e.startsWith("keysPage")));
  const c = GOOD();
  c.check.url = "https://evil.example/me";
  assert(errs(c).some((e) => e.startsWith("check")));
  const e = GOOD();
  e.envVar = "path";
  assert(errs(e).some((x) => x.startsWith("envVar")));
  const d = GOOD();
  d.domains = ["Not A Host"];
  assert(errs(d).some((x) => x.startsWith("domains")));
});

Deno.test("v3: signIn is route words; the v2 recipe is kept as legacy and must match", () => {
  const s = GOOD();
  s.signIn = { route: ["password"] };
  assert(errs(s).some((e) => e.includes("signIn.route")));
  const l = GOOD();
  l.legacy = { format: "keystand.recipe/2", site: "other" };
  assert(errs(l).some((e) => e.includes("legacy.site")));
  const n = GOOD();
  delete n.legacy;
  assertEquals(errs(n), []);
  assert(lintV3(n, "mockdash")[1].some((w) => w.includes("legacy")));
});

Deno.test("v3: a v2 or v1 recipe never goes to the v3 linter", () => {
  assert(!isV3({ format: "keystand.recipe/2" }));
  assert(!isV3({ site: "x" }));
});

Deno.test("v3: delete.path becomes the multi-hop revoke spec (path[0] = rowOpen, the rest = after)", () => {
  assertEquals(v3RevokeSpec(GOOD().delete), {
    rowText: "{label}",
    nativeConfirm: "Delete this key?",
    rowOpen: { text: "View" },
    after: [{ click: { text: "Edit" } }, { click: { text: "Delete" } }, { click: { text: "Confirm" } }],
  });
  assertEquals(v3RevokeSpec({ path: ["Delete key"] }), { rowText: "{label}", rowButton: "Delete key" });
  assertEquals(v3RevokeSpec({ path: ["icon:trash", "Delete"] })!.rowOpen, { name: "trash" });
  assertEquals(v3RevokeSpec({ path: ["icon:trash"] }), null);
  assertEquals(v3RevokeSpec({ path: [] }), null);
});

Deno.test("v3: typeConfirm keeps the single-page form (the multi-hop revoke cannot type the name)", () => {
  assertEquals(v3RevokeSpec({ path: ["Actions", "Delete", "Delete key"], typeConfirm: "{label}" }), {
    rowText: "{label}",
    confirmType: "{label}",
    rowButton: "Actions",
    menuItem: "Delete",
    confirmButton: "Delete key",
  });
  assertEquals(v3RevokeSpec({ path: ["Delete key", "Delete"], typeConfirm: "{label}" })!.menuItem, undefined);
  assertEquals(v3RevokeSpec({ path: ["View", "Edit", "Delete", "Confirm"], typeConfirm: "{label}" }), null);
  assertEquals(v3RevokeSpec({ path: ["icon:more", "Delete"], typeConfirm: "{label}" }), null);
  const r = GOOD();
  r.delete.typeConfirm = "{label}";
  assert(errs(r).some((e) => e.includes("typeConfirm: only with a path of 2 or 3")));
  r.delete.path = ["Actions", "Delete key"];
  assertEquals(errs(r), []);
  r.delete.path = ["icon:more", "Delete key"];
  assert(errs(r).some((e) => e.includes("typeConfirm: only with")));
});
