// What learning keeps and infers, and what a heal may never do (src/learn/learn.ts, src/core/recipe/lint_v2.ts):
// positional CSS paths are dropped once a control has a name; a heal never turns a plain step into a create click;
// the keys page comes from the page the mint ran on; one account's org/project slug in a URL is flagged.
import { assert, assertEquals } from "./_assert.ts";
import { readJson, ROOT } from "./_helpers.ts";
import {
  buildRecipe,
  healMintProblem,
  healRecipe,
  keysPageFrom,
  newState,
  positionalOnly,
  tidySelectors,
} from "../../src/learn/learn.ts";
import { lintAny, lintV2, personalSlugs } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";

type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));

Deno.test("selectors: a positional-only CSS path goes once the control has a name or text; kept when it is all", () => {
  assert(positionalOnly(["div:nth-of-type(3) > button:nth-of-type(2)"]));
  assert(positionalOnly(["#root > div > button"]), "an app root id anchors nothing");
  assert(positionalOnly(["pierce/div > button"]));
  assert(!positionalOnly(["#create-key"]));
  assert(!positionalOnly(['button[data-testid="new-key"]']));
  assert(!positionalOnly(["#keys-table > button:nth-of-type(2)"]), "anchored under a real id");
  assert(!positionalOnly(['aria/Create key[role="button"]']));
  const named = [['aria/Create key[role="button"]'], ["text/Create key"], ["main > div:nth-of-type(2) > button"]];
  assertEquals(tidySelectors(named), [['aria/Create key[role="button"]'], ["text/Create key"]]);
  const iconOnly = [["main > div:nth-of-type(2) > button"]];
  assertEquals(tidySelectors(iconOnly), iconOnly, "an icon-only control keeps the only selector it has");
});

Deno.test("heal: an icon-only element's path is kept even when the old step had (failing) names", async () => {
  const r = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`)) as Obj;
  const i = r.steps.findIndex((s: Obj) => s.type === "click");
  const h = healRecipe(r, i, [["main > div:nth-of-type(2) > button"]], Date.parse("2026-12-12T00:00:00Z"));
  assert(
    h.steps[i].selectors.some((a: string[]) => a[0] === "main > div:nth-of-type(2) > button"),
    JSON.stringify(h.steps[i].selectors),
  );
  assertEquals(lintV2(h, "groq", { registry: REG })[0], []);
});

Deno.test("heal: a plain click before the mint is never retargeted onto a create-key control", () => {
  const recipe: Obj = {
    format: "keystand.recipe/2",
    steps: [
      { type: "click", selectors: [['aria/Settings[role="link"]'], ["text/Settings"]] },
      { type: "click", selectors: [['aria/Create API Key[role="button"]'], ["text/Create API Key"]] },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Submit"]] } },
      { type: "customStep", name: "keystand.readKey", parameters: { prefix: "x_" } },
    ],
  };
  const create = { role: "button", name: "Create API Key" };
  const why = healMintProblem(recipe, 0, create);
  assert(why && why.includes("never turns a step into a create click"), String(why));
  assertEquals(healMintProblem(recipe, 0, { role: "link", name: "API keys" }), null, "a navigation target is fine");
  assertEquals(healMintProblem(recipe, 0, { ...create, opener: true }), null, "a control that says it opens a dialog");
  assertEquals(healMintProblem(recipe, 1, { role: "button", name: "New API key" }), null, "it already was one");
  assertEquals(healMintProblem(recipe, 2, create), null, "the mint step itself (located, never clicked by a heal)");
  // a v1 step whose label lives in textRe counts as what it was
  const v1ish: Obj = { steps: [{ type: "click", selectors: [], keystand: { textRe: "Create (an )?API key" } }] };
  assertEquals(healMintProblem(v1ish, 0, create), null);
});

Deno.test("learn: the keys page comes from the page the mint ran on (brief wins); nothing per-account kept", () => {
  const doms = ["example.ai"];
  assertEquals(
    keysPageFrom("https://console.example.ai/settings/api-keys?x=1#top", doms),
    "https://console.example.ai/settings/api-keys#top",
  );
  assertEquals(
    keysPageFrom("https://console.example.ai/settings/api-keys#api-keys", doms),
    "https://console.example.ai/settings/api-keys#api-keys",
  );
  assertEquals(
    keysPageFrom("https://app.example.ai/settings?tab=api-keys", doms),
    "https://app.example.ai/settings?tab=api-keys",
  );
  assertEquals(keysPageFrom("https://app.example.ai/keys/new", doms), "https://app.example.ai/keys");
  assertEquals(
    keysPageFrom("https://app.example.ai/keys?utm=a&b=c", doms),
    "https://app.example.ai/keys",
    "query dropped",
  );
  assertEquals(keysPageFrom("http://app.example.ai/keys", doms), null);
  assertEquals(keysPageFrom("https://evil.example/keys", doms), null);
  assertEquals(keysPageFrom("https://app.example.ai/org/12345678/keys", doms), null);
  assertEquals(keysPageFrom("https://app.example.ai/billing/keys", doms), null, "a risky page");
  assertEquals(keysPageFrom("not a url", doms), null);
  const pri = { keysPage: null, prefix: "x_", check: null, envVar: "EXAMPLE_API_KEY", docs: null };
  const st = newState("example", doms, pri, null);
  st.steps.push(
    { type: "navigate", url: "https://app.example.ai/home" },
    { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create key"]] } },
    { type: "customStep", name: "keystand.readKey", parameters: { prefix: "x_" } },
  );
  st.minted = st.keySeen = true;
  st.mintPage = "https://app.example.ai/keys";
  assertEquals(buildRecipe(st).keysPage, "https://app.example.ai/keys");
  assertEquals(
    buildRecipe({ ...st, priors: { ...pri, keysPage: "https://app.example.ai/k" } }).keysPage,
    "https://app.example.ai/k",
  );
  const noNav = newState("example", doms, pri, null);
  noNav.steps.push(...st.steps.slice(1));
  noNav.mintPage = "https://app.example.ai/keys";
  assertEquals(buildRecipe(noNav).startUrl, "https://app.example.ai/keys", "and starts there when nothing else says");
});

Deno.test("lint: one account's org/project slug in a page URL warns (local) and fails a shared tier", () => {
  const base = (url: string): Obj => ({
    site: "slugdemo",
    domains: ["example.ai"],
    envVar: "SLUGDEMO_API_KEY",
    startUrl: url,
    keysPage: url,
    steps: [{ action: "click", text: "Create", selector: null, mints: true }, { action: "readKey", prefix: "sd_" }],
    learnedBy: "agent",
    verified: { level: "canary" },
  });
  for (
    const [u, seg] of [
      ["https://cloud.example.ai/orgs/acme-x1y2/projects/demo-ab12/apikeys", "acme-x1y2"],
      ["https://console.example.ai/project/janes-project/keys", "janes-project"],
      ["https://dashboard.example.ai/jane_workspace/~/settings", "jane_workspace"],
      ["https://example.ai/jane/-/settings/api-keys", "jane"],
      ["https://example.ai/jane-smiths-projects/settings", "jane-smiths-projects"],
    ]
  ) {
    const hits = personalSlugs(base(u)).map(([, s]) => s);
    assert(hits.includes(seg), `${u}: ${JSON.stringify(hits)}`);
    const [errs, warns] = lintAny(base(u), "slugdemo");
    assertEquals(errs, [], u);
    assert(warns.some((w) => w.includes(`'${seg}'`)), u);
    const [errsV2] = lintV2(v1ToV2(base(u)), "slugdemo", { tier: "verified" });
    assert(errsV2.some((e) => e.includes(`'${seg}'`)), `verified tier: ${u}`);
  }
  for (
    const u of [
      "https://app.example.ai/organizations/-/projects/-/keys",
      "https://dashboard.example.ai/organization/api-keys",
      "https://example.ai/-/user_settings/personal_access_tokens",
      "https://example.ai/account/settings/tokens",
      "https://example.ai/settings/account/api/auth-tokens/",
      "https://example.ai/team/settings/keys",
      "https://example.ai/my-project/keys",
    ]
  ) {
    assertEquals(personalSlugs(base(u)), [], u);
  }
});

Deno.test("lint: the library's pages are free of personal slugs except the four known recipes (to re-learn)", async () => {
  const flagged: string[] = [];
  for await (const e of Deno.readDir(`${ROOT}/recipes`)) {
    if (!e.isFile || !e.name.endsWith(".json")) continue;
    if (personalSlugs(await readJson(`${ROOT}/recipes/${e.name}`)).length) flagged.push(e.name.replace(/\.json$/, ""));
  }
  // Known, unverified fixes (they need a live run in another account): see the report. Shrink this list, never grow it.
  const known = ["composio", "e2b", "logfire", "trigger-dev"];
  assertEquals(flagged.filter((s) => !known.includes(s)), [], "a new recipe bakes in one account's org/project slug");
});
