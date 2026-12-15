// Recipe lint v1 and v2.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, FIX, listJson, notPendingSlug, PERSONAL_SLUG_PENDING, readJson, ROOT } from "./_helpers.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintAny, lintV2, type Registry } from "../../src/core/recipe/lint_v2.ts";
import { lintFiles } from "../../src/core/recipe/lint_files.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { regexProblem } from "../../src/core/recipe/lint_v1.ts";

allowTestRoots();
const BAD: Record<string, string> = await readJson(`${FIX}/bad/expected.json`);
const REG: Registry = await readJson(`${ROOT}/sites/registry.json`);
const full = () => readJson(`${FIX}/good/full.json`);

Deno.test("good v1 fixtures pass", async () => {
  for (const f of await listJson(`${FIX}/good`)) assertEquals(lintV1(await readJson(f))[0], [], f);
});

Deno.test("bad v1 fixtures fail for the right reason, and every one is listed", async () => {
  for (const [name, want] of Object.entries(BAD)) {
    const [errs] = lintV1(await readJson(`${FIX}/bad/${name}.json`));
    assert(errs.some((e) => e.includes(want)), `${name}: wanted '${want}' in ${JSON.stringify(errs)}`);
  }
  const files = (await listJson(`${FIX}/bad`)).map((f) => f.split("/").pop()!.replace(".json", "")).filter((n) =>
    n !== "expected"
  );
  assertEquals(new Set(files), new Set(Object.keys(BAD)));
});

Deno.test("every repo recipe (21+) passes v1 lint", async () => {
  const files = await listJson(`${ROOT}/recipes`);
  const res = await lintFiles(files);
  assert(res.size >= 21 && res.size === files.length);
  for (const [f, [errs]] of res) assertEquals(errs, [], f);
});

Deno.test("site must match file name; duplicate envVar across files", async () => {
  assert(lintV1(await full(), "other")[0].some((e) => e.includes("file name")));
  const d = await Deno.makeTempDir();
  const r = await full();
  await Deno.writeTextFile(`${d}/example.json`, JSON.stringify(r));
  await Deno.writeTextFile(`${d}/example2.json`, JSON.stringify({ ...r, site: "example2" }));
  const res = await lintFiles([`${d}/example.json`, `${d}/example2.json`]);
  assert(res.get(`${d}/example2.json`)![0].some((e) => e.includes("also used by example.json")));
});

Deno.test("regex rules: lookarounds, backrefs, {} and nested quantifiers refused; Python-only escapes too", () => {
  assertEquals(regexProblem("Create( new)? key"), null);
  assert(regexProblem("(?=x)")?.includes("(?:"));
  assert(regexProblem("(a)\\1")?.includes("backreferences"));
  assert(regexProblem("a{2}")?.includes("{}"));
  assert(regexProblem("(a+)+")?.includes("catastrophic"));
  assertEquals(regexProblem("\\pL"), "doesn't compile"); // Python's re has no \p
  assertEquals(regexProblem("(unclosed"), "doesn't compile");
});

Deno.test("v2: every converted repo recipe passes lint_v2 with the registry", async () => {
  for (const f of await listJson(`${ROOT}/recipes`)) {
    const r = await readJson(f);
    const [errs] = lintV2(v1ToV2(r), r.site, { registry: REG, tier: "verified" });
    // the pinned recipes awaiting re-learning in another account fail only the personal-slug rule (see _helpers.ts)
    assertEquals(PERSONAL_SLUG_PENDING.includes(String(r.site)) ? errs.filter(notPendingSlug) : errs, [], f);
  }
});

Deno.test("v2: lint_v2 keeps v1's verdicts on the bad fixtures", async () => {
  for (const [name, want] of Object.entries(BAD)) {
    const r = await readJson(`${FIX}/bad/${name}.json`);
    let v2: Record<string, unknown>;
    try {
      v2 = v1ToV2(r);
    } catch {
      continue; // unknown-action: can't be converted at all, which is the point
    }
    const [errs] = lintV2(v2);
    assert(errs.length > 0, `${name} (${want}) passed v2 lint: ${JSON.stringify(v2)}`);
  }
});

Deno.test("v2: registry - unknown site warns locally, fails shared; foreign domain fails", async () => {
  const r = v1ToV2(await full());
  const [e1, w1] = lintV2(r, null, { registry: REG, tier: "local" });
  assertEquals(e1, []);
  assert(w1.some((w) => w.includes("not in sites/registry.json")));
  assert(lintV2(r, null, { registry: REG, tier: "community" })[0].some((e) => e.includes("registry")));
  const groq = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`));
  groq.domains = ["groq.com", "evil.example"];
  assert(
    lintV2(groq, "groq", { registry: REG })[0].some((e) => e.includes("'evil.example' is not an official domain")),
  );
});

Deno.test("v2: risky pages and wording are refused outside revoke; admin/no-expiry warn", async () => {
  const r = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`)) as any;
  r.keysPage = "https://console.groq.com/settings/billing";
  r.steps.unshift({ type: "click", selectors: [["aria/Invite members"], ["text/Invite members"]] });
  r.perms = ["admin"];
  delete r.expiry; // the live recipe may gain an expiry: this test is about a recipe without one
  r.steps = r.steps.filter((s: any) => !JSON.stringify(s).includes("{date+"));
  const [errs, warns] = lintV2(r, "groq");
  assert(errs.some((e) => e.startsWith("keysPage: visits a risky page ('billing'")), JSON.stringify(errs));
  assert(errs.some((e) => e.includes("risky wording ('Invite members')")));
  assert(warns.some((w) => w.startsWith("perms: admin-level")));
  assert(warns.some((w) => w.startsWith("expiry:")));
  // v1 stays Python-exact unless --strict
  const v1 = await readJson(`${ROOT}/recipes/groq.json`);
  v1.keysPage = "https://console.groq.com/settings/billing";
  assertEquals(lintV1(v1)[0], []);
  assert(lintAny(v1, null, { strict: true })[0].some((e) => e.includes("risky page")));
});

Deno.test("v2: selector rules (order, shape, per-account values, destructive text)", async () => {
  const base = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`)) as any;
  const withStep = (s: unknown) => ({ ...base, steps: [s, ...base.steps] });
  const errs = (s: unknown) => lintV2(withStep(s), "groq")[0];
  assert(errs({ type: "click", selectors: [["#x"], ["aria/Go"]] }).some((e) => e.includes("aria/ alternatives first")));
  assert(errs({ type: "click", selectors: [] }).some((e) => e.includes("at least one")));
  assert(errs({ type: "click", selectors: [["a", "b", "c", "d", "e"]] }).some((e) => e.includes("1-4")));
  assert(
    errs({ type: "click", selectors: [['[data-row="abcdefghijklmnopqrstuvwxyz"]']] }).some((e) =>
      e.includes("per-account")
    ),
  );
  assert(errs({ type: "click", selectors: [["aria/Delete key"]] }).some((e) => e.includes("destructive")));
  assert(errs({ type: "close" }).some((e) => e.includes("type must be one of")));
  assert(errs({ type: "change", selectors: [["#n"]], value: "{label}" }).some((e) => e.includes("keystand.fill")));
  assert(errs({ type: "customStep", name: "keystand.eval", parameters: {} }).some((e) => e.includes(".name: one of")));
  assert(
    errs({ type: "click", selectors: [["aria/Go"]], keystand: { script: "x" } }).some((e) =>
      e.includes("unknown field 'script'")
    ),
  );
  assertEquals(
    errs({ type: "click", selectors: [["aria/Go", "aria/Deeper"]], keystand: { note: "shadow chain" } }),
    [],
  );
});

Deno.test("v2: format must be keystand.recipe/2 and mints/readKey order holds", async () => {
  const r = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`)) as any;
  assert(lintV2({ ...r, format: "keystand.recipe/3" })[0].some((e) => e.startsWith("format:")));
  const swapped = { ...r, steps: [...r.steps] };
  const mi = swapped.steps.findIndex((s: any) => s.name === "keystand.mint");
  const ri = swapped.steps.findIndex((s: any) => s.name === "keystand.readKey");
  [swapped.steps[mi], swapped.steps[ri]] = [swapped.steps[ri], swapped.steps[mi]];
  assert(lintV2(swapped)[0].includes("steps: readKey must come after the mints step"));
});

// Prompt-injection hardening (keyrack b3401de).
const BASE = {
  site: "example",
  domains: ["example.com"],
  envVar: "EXAMPLE_API_KEY",
  startUrl: "https://example.com/keys",
  learnedBy: "agent",
  verified: { level: "docs-only" },
};
const v1With = (step: Record<string, unknown>) =>
  lintV1({
    ...BASE,
    steps: [step, { action: "click", text: "Create", mints: true }, { action: "readKey", prefix: "ex_" }],
  }, "example")[0];
const v2With = (step: Record<string, unknown>) =>
  lintV2({
    format: "keystand.recipe/2",
    ...BASE,
    steps: [step, { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create"]] } }, {
      type: "customStep",
      name: "keystand.readKey",
      parameters: { prefix: "ex_" },
    }],
  }, "example")[0];
const hardened = (errs: string[]) => errs.filter((e) => /invisible|risky area|destructive/.test(e));

Deno.test("v1: zero-width characters and look-alike letters can't hide destructive words", () => {
  for (const t of ["De​lete", "Rеvоkе", "Re­voke", "‮etelеD", "Dısable"]) {
    assert(hardened(v1With({ action: "click", text: t })).length > 0, t);
  }
  assertEquals(v1With({ action: "click", text: "De​lete" }).slice(0, 2), [
    "steps[0].text: contains invisible or direction-changing characters",
    "steps[0].text: destructive wording ('De​lete') outside revoke",
  ]);
});

Deno.test("v1: risky areas refused in text, option, selector and textRe; benign words pass", () => {
  for (const sel of [".danger-zone .btn", "#invite-member", "a[href*=billing]", "button.sign-out", "[data-webhook]"]) {
    assert(v1With({ action: "click", selector: sel }).some((e) => e.includes("risky area")), sel);
  }
  assert(v1With({ action: "click", textRe: "Webhooks?" }).some((e) => e.startsWith("steps[0].textRe: targets")));
  assert(v1With({ action: "select", selector: "#s", option: ["Read", "Owner"] }).some((e) => e.includes("option")));
  for (
    const t of ["New key", "Create API key", "Generate token", "Continue", "Remember me", "membership", "abilling"]
  ) {
    assertEquals(hardened(v1With({ action: "click", text: t })), [], t);
  }
});

Deno.test("v1: risky and destructive words stay allowed inside revoke", () => {
  const r = {
    ...BASE,
    steps: [{ action: "click", text: "Create", mints: true }, { action: "readKey", prefix: "ex_" }],
    revoke: { rowButton: "Delete", menuItem: "Billing", confirmButton: "Sign out of members" },
  };
  assertEquals(hardened(lintV1(r)[0]), []);
});

Deno.test("v2: the same rules on aria/text/CSS alternatives, keystand textRe, options and fills", () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ type: "click", selectors: [["aria/De​lete"]] }, "steps[0].selectors[0]: contains invisible"],
    [{ type: "click", selectors: [["aria/Rеvоkе"]] }, "steps[0].selectors[0]: destructive wording"],
    [{ type: "doubleClick", selectors: [["text/Billing"]] }, "steps[0].selectors[0]: targets a risky area"],
    [{ type: "click", selectors: [[".danger-zone .btn"]] }, "steps[0].selectors[0]: targets a risky area"],
    [{ type: "click", selectors: [["aria/x"]], keystand: { textRe: "Members?" } }, "steps[0].keystand.textRe: targets"],
    [{ type: "change", selectors: [["#invite-email"]], value: "x" }, "steps[0].selectors[0]: targets a risky area"],
    [
      { type: "customStep", name: "keystand.select", parameters: { selectors: [["#s"]], option: "Οwner" } },
      "steps[0].parameters.option: targets a risky area",
    ],
  ];
  for (const [step, want] of cases) {
    const errs = v2With(step);
    assert(errs.some((e) => e.startsWith(want)), `${want}: ${JSON.stringify(errs)}`);
  }
  assertEquals(hardened(v2With({ type: "click", selectors: [["aria/Create API key"], ["#new-key"]] })), []);
});

Deno.test("lint: a CSS state test ([disabled], :disabled) is not destructive wording; real destructive words still are", () => {
  // a created key shown in a disabled input (qdrant) reads fine, in v1 selectors and v2 CSS alternatives
  for (
    const sel of [
      "[role='dialog'] input[disabled]",
      "input[ disabled ]",
      "input[aria-disabled='true']",
      'input[disabled="disabled"]',
      "input:disabled",
      "button:not(:disabled)",
    ]
  ) {
    assertEquals(hardened(v1With({ action: "fill", selector: sel, value: "{label}" })), [], `v1 ${sel}`);
    assertEquals(hardened(v2With({ type: "click", selectors: [[sel]] })), [], `v2 ${sel}`);
  }
  // destructive words in values, classes, ids, other attributes or visible names are still refused
  for (
    const sel of [
      "button[aria-label*='Delete']",
      "button[data-action=disable]",
      "[data-action='disabled']",
      ".disable-key",
      "#revoke",
      "[disabled-by] .delete",
      "input:disabled + button.remove",
    ]
  ) {
    assert(v1With({ action: "click", selector: sel }).some((e) => e.includes("destructive wording")), `v1 ${sel}`);
    assert(v2With({ type: "click", selectors: [[sel]] }).some((e) => e.includes("destructive wording")), `v2 ${sel}`);
  }
  // aria/ and text/ names are labels, not selectors: "Disabled" there is still destructive wording
  assert(v2With({ type: "click", selectors: [["aria/Disabled"]] }).some((e) => e.includes("destructive wording")));
  assert(v1With({ action: "click", text: "[disabled]" }).some((e) => e.includes("destructive wording")));
});

Deno.test("signIn: optional and strict, in v1 and v2 (docs/agent-sign-in.md)", async () => {
  const withSi = async (si: unknown) => ({ ...(await full()), signIn: si });
  for (const si of [{ sso: ["google", "github"] }, { emailCode: { from: "example.com", since: 10 } }]) {
    assertEquals(lintV1(await withSi(si))[0], [], JSON.stringify(si));
    assertEquals(lintV2(v1ToV2(await withSi(si)))[0].filter((e) => e.startsWith("signIn")), []);
  }
  for (
    const [si, want] of [
      [[], "signIn: must be an object"],
      [{}, "signIn: needs sso or emailCode"],
      [{ sso: ["google"], password: "x" }, "signIn: unknown field 'password'"],
      [{ sso: ["google", "google"] }, "signIn.sso"],
      [{ sso: ["apple"] }, "signIn.sso"],
      [{ emailCode: { from: "a", since: 61 } }, "signIn.emailCode"],
      [{ emailCode: { from: "a", want: "link" } }, "signIn.emailCode"],
    ] as [unknown, string][]
  ) {
    assert(lintV1(await withSi(si))[0].some((e) => e.startsWith(want)), `${want}: ${JSON.stringify(si)}`);
    assert(lintV2(v1ToV2(await withSi(si)))[0].some((e) => e.startsWith(want)), `v2 ${want}`);
  }
});

Deno.test("lint: an api step's url must be on the recipe's domains (the same message as v1)", async () => {
  const polar = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/polar.json`));
  const off = structuredClone(polar);
  off.apiSteps[0].url = "https://evil.example.com/v1/agent/identity";
  assertEquals(lintV1(off, "polar")[0], ["apiSteps[0].url: must be an https URL on the recipe domains"]);
  const v2off = v1ToV2(off);
  assertEquals(lintV2(v2off, "polar")[0], ["apiSteps[0].url: must be an https URL on the recipe domains"]);
  // the repo's own polar recipe stays clean
  assertEquals(lintV1(polar, "polar")[0], []);
});
