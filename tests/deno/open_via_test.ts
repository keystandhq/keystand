// revoke.openVia as one link or a list of up to 3 pressed in order (engine 16). Pure rules, lint, the engine gate, the
// v3 converter, and the press loop against a fake page. No browser, no keys.
import { assert, assertEquals } from "./_assert.ts";
import { openViaIsList, openViaProblem, openViaSteps } from "../../src/core/recipe/open_via.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { ENGINE_FEATURES, minEngineFor, OPEN_VIA_LIST_ENGINE, UNGATED } from "../../src/core/recipe/features.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { pressOpenVia } from "../../src/playwright/open_via.ts";

type Obj = Record<string, unknown>;

Deno.test("openVia: a string is one link, a list of 1 to 3 is pressed in order, anything else is not well formed", () => {
  assertEquals(openViaSteps(undefined), []);
  assertEquals(openViaSteps(null), []);
  assertEquals(openViaSteps("API Keys"), ["API Keys"]);
  assertEquals(openViaSteps(["Access Management", "Cloud Management Keys"]), [
    "Access Management",
    "Cloud Management Keys",
  ]);
  assertEquals(openViaSteps(["A", "B", "C"]), ["A", "B", "C"]);
  assertEquals(openViaSteps(["A", "B", "C", "D"]), null);
  assertEquals(openViaSteps([]), null);
  assertEquals(openViaSteps(""), null);
  assertEquals(openViaSteps(["ok", ""]), null);
  assertEquals(openViaSteps(["ok", 3]), null);
  assertEquals(openViaSteps("x".repeat(61)), null);
  assertEquals(openViaSteps({ text: "API Keys" }), null);
});

Deno.test("openVia: navigation only; delete-like, replacing and bulk wording is refused in every entry", () => {
  assertEquals(openViaProblem("API Keys"), null);
  assertEquals(openViaProblem(["Settings", "Access Tokens"]), null);
  assertEquals(openViaProblem(["Rollbar project", "Access Tokens"]), null); // "roll" only as a word
  for (
    const bad of [
      ["Settings", "Delete key"],
      ["Revoke all"],
      ["Projects", "Regenerate"],
      ["Settings", "Roll key"],
      ["Reset keys"],
      ["Rotate", "Keys"],
      ["Keys", "Expire"],
    ]
  ) {
    const p = openViaProblem(bad);
    assert(p !== null && p.includes("destructive"), `${bad.join(" > ")}: ${p}`);
  }
  assert(openViaProblem(["A", "B", "C", "D"])!.includes("up to 3"));
});

ceilingForTests("mockdash", ["mockdash.dev"]);
const RECIPE = (revoke: Obj): Obj => ({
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
  revoke,
  learnedBy: "agent",
  learnedAt: "2026-12-05T00:00:00Z",
  verified: { level: "key", at: "2026-12-05T00:00:00Z" },
});
const errs = (rv: Obj) => lintV1(RECIPE(rv), "mockdash")[0].filter((e) => e.includes("openVia"));

Deno.test("lint: both revoke methods take openVia as a string or a list, and refuse destructive or long lists", () => {
  const named = { rowButton: "Delete", confirmButton: "Delete" };
  assertEquals(errs({ ...named, openVia: "API Keys" }), []);
  assertEquals(errs({ ...named, openVia: ["Access Management", "Cloud Management Keys"] }), []);
  assertEquals(errs({ method: "auto", openVia: ["Settings", "Project Access Tokens"] }), []);
  assertEquals(errs({ ...named, openVia: ["a", "b", "c", "d"] }).length, 1);
  assertEquals(errs({ ...named, openVia: ["Settings", "Delete all keys"] }).length, 1);
  assertEquals(errs({ method: "auto", openVia: ["Settings", "Revoke tokens"] }).length, 1);
  assertEquals(errs({ ...named, openVia: "" }).length, 1);
});

Deno.test("engine gate: the list form needs engine 16 (not yet served); the string form stays ungated", () => {
  assertEquals(OPEN_VIA_LIST_ENGINE, 16);
  assert(OPEN_VIA_LIST_ENGINE > ENGINE, "the list row lives in NEXT_ENGINE_FEATURES until ENGINE is raised");
  assert(!ENGINE_FEATURES.some((r) => r.name === "revoke.openVia list"));
  assert(UNGATED.includes("revoke.openVia"));
  const named = { rowButton: "Delete", confirmButton: "Delete" };
  assert(minEngineFor(RECIPE({ ...named, openVia: "API Keys" })) < OPEN_VIA_LIST_ENGINE);
  assertEquals(minEngineFor(RECIPE({ ...named, openVia: ["Settings", "Keys"] })), OPEN_VIA_LIST_ENGINE);
  assertEquals(minEngineFor(RECIPE({ ...named, openVia: ["Keys"] })), OPEN_VIA_LIST_ENGINE);
  assert(openViaIsList(["Keys"]) && !openViaIsList("Keys"));
});

// ------------------------------------------------------------------------------------------------ the press loop
class FakePage {
  at = "https://app.mockdash.dev/";
  pressed: string[] = [];
  waited = 0;
  constructor(public shown: Set<string>, public leadsTo: Record<string, string> = {}) {}
  url() {
    return this.at;
  }
  getByText(text: string, _o: { exact: boolean }) {
    // deno-lint-ignore no-this-alias
    const pg = this;
    return {
      first: () => ({
        isVisible: () => Promise.resolve(pg.shown.has(text)),
        click: () => {
          pg.pressed.push(text);
          if (pg.leadsTo[text]) pg.at = pg.leadsTo[text];
          return Promise.resolve();
        },
      }),
    };
  }
}
const opts = (p: FakePage) => ({
  wait: (ms: number) => {
    p.waited += ms;
    return Promise.resolve();
  },
  onDomain: (u: string) => new URL(u).hostname.endsWith("mockdash.dev"),
  firstWait: 3,
  laterWait: 2,
  settle: 10,
});

Deno.test("press: the links are pressed once each, in order", async () => {
  const p = new FakePage(new Set(["Access Management", "Cloud Management Keys"]));
  const r = await pressOpenVia(p, ["Access Management", "Cloud Management Keys"], opts(p));
  assertEquals(r, { ok: true, pressed: 2 });
  assertEquals(p.pressed, ["Access Management", "Cloud Management Keys"]);
});

Deno.test("press: a plain string presses one link, as before", async () => {
  const p = new FakePage(new Set(["API Keys"]));
  assertEquals(await pressOpenVia(p, "API Keys", opts(p)), { ok: true, pressed: 1 });
  assertEquals(p.pressed, ["API Keys"]);
});

Deno.test("press: a link that does not draw is passed over after its wait; the next one is still tried", async () => {
  const p = new FakePage(new Set(["Tokens"]));
  const r = await pressOpenVia(p, ["Settings", "Tokens"], opts(p));
  assertEquals(r, { ok: true, pressed: 1 });
  assertEquals(p.pressed, ["Tokens"]);
  assert(p.waited >= 3000, "the first link was waited for");
});

Deno.test("press: a link that leaves the recipe's domains stops the walk", async () => {
  const p = new FakePage(new Set(["Docs", "Keys"]), { Docs: "https://docs.elsewhere.test/" });
  const r = await pressOpenVia(p, ["Docs", "Keys"], opts(p));
  assertEquals(r, { ok: false, why: "off-domain", pressed: 1 });
  assertEquals(p.pressed, ["Docs"]);
});

Deno.test("press: destructive or malformed words press nothing at all", async () => {
  for (const v of [["Settings", "Delete key"], ["Revoke all"], ["a", "b", "c", "d"], [], 7]) {
    const p = new FakePage(new Set(["Settings", "Delete key", "Revoke all", "a", "b", "c", "d"]));
    const r = await pressOpenVia(p, v, opts(p));
    assertEquals(r, { ok: false, why: "refused", pressed: 0 });
    assertEquals(p.pressed, []);
  }
});
