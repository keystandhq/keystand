// `keystand plan` (src/cli/plan.ts, src/core/access.ts): every combination of recipe / ledger reuse / access.json /
// settings / helper state, env-name mapping, a missing access file, the text and JSON outputs (golden files in
// tests/fixtures/plan/, the JSON checked against schema/plan.v1.schema.json by the schema check in tools/) and the CLI.
// Read-only: no helper is contacted unless a test fakes its /profiles answer.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, deadPort, FIX, ROOT, tempHome, tsCli } from "./_helpers.ts";
import * as A from "../../src/core/access.ts";
import {
  buildPlan,
  cmdPlan,
  envMap,
  gather,
  parseList,
  type PlanDeps,
  renderText,
  siteForVar,
} from "../../src/cli/plan.ts";
import { ACCESS as BUNDLED, REGISTRY_DOMAINS } from "../../src/generated/sites.ts";
import { sitesModule } from "../../tools/compile.ts";

allowTestRoots();
type Obj = Record<string, any>;

const RECIPES: Record<string, Obj> = {
  alpha: { verified: { level: "lifecycle" }, envVar: "ALPHA_API_KEY", signIn: { sso: ["google"] } },
  bravo: { verified: { level: "minted" }, envVar: "BRAVO_TOKEN", envAliases: ["BRAVO_KEY_OLD"] },
  charlie: { verified: { level: "minted" }, envVar: "CHARLIE_KEY" },
  delta: { verified: { level: "docs-only" }, envVar: "DELTA_API_KEY" },
  echo: { verified: { level: "lifecycle" }, envVar: "ECHO_API_KEY", signIn: { sso: ["github"] } },
  golf: { verified: { level: "minted" } },
  hotel: { verified: { level: "minted" } },
  juliet: { verified: { level: "minted" } },
  mike: { verified: { level: "minted" }, signIn: { emailCode: { from: "mike" } } },
};
const DOMAINS: Record<string, string[]> = {
  alpha: ["alpha.example"],
  bravo: ["bravo.example"],
  charlie: ["charlie.example"],
  india: ["india.example"],
  mike: ["mike.example"],
};

function recipe(site: string, extra: Obj): Obj {
  return {
    site,
    domains: [`${site}.example`],
    startUrl: `https://${site}.example/keys`,
    steps: [{ action: "click", text: "Create key", mints: true }, { action: "readKey", prefix: "" }],
    ...extra,
  };
}

interface World {
  home: string;
  dev: string;
  ctx: Obj;
  lines: string[];
  errs: string[];
}
async function world(): Promise<World> {
  const home = await tempHome();
  const dev = await Deno.makeTempDir({ prefix: "keystand-plan-recipes-" });
  allowTestRoots(home, dev);
  for (const [s, x] of Object.entries(RECIPES)) {
    await Deno.writeTextFile(`${dev}/${s}.json`, JSON.stringify(recipe(s, x)));
  }
  const lines: string[] = [], errs: string[] = [];
  const ctx = {
    home,
    repo: null,
    registry: null,
    places: { userRecipes: `${home}/recipes`, devRecipes: dev, feedDir: `${home}/feed`, bundled: null },
    out: (s = "") => lines.push(s),
    err: (s: string) => errs.push(s),
  };
  return { home, dev, ctx, lines, errs };
}
const fixtureAccess = async (name = "access.json"): Promise<A.Loaded> => ({
  access: A.parseAccess(JSON.parse(await Deno.readTextFile(`${FIX}/plan/${name}`))),
  source: "repo",
});
const writeJson = (f: string, d: unknown) => Deno.writeTextFile(f, JSON.stringify(d));
const policy = (w: World, p: Obj, extra: Obj = {}) =>
  writeJson(`${w.home}/config.json`, { version: 1, policy: p, ...extra });

async function plan(w: World, inputs: string[], deps: Partial<PlanDeps> = {}, profile: string | null = null) {
  const d: PlanDeps = {
    helper: () => Promise.resolve(null),
    projectPolicy: undefined,
    access: await fixtureAccess(),
    domains: DOMAINS,
    ...deps,
  };
  return await buildPlan(inputs, await gather(w.ctx as any, profile, d));
}
const row = (p: Obj, site: string) => p.sites.find((r: Obj) => r.site === site);
const item = (p: Obj, id: string) => p.beforeYouStart.find((c: Obj) => c.id === id || c.id.startsWith(id));

Deno.test("plan: a recipe -> ready; no recipe -> not learned (known or not); docs-only -> not learned", async () => {
  const w = await world();
  const p = await plan(w, ["alpha", "india", "zulu", "delta"]);
  assertEquals(row(p, "alpha").group, "ready");
  assertEquals(row(p, "alpha").how, "sign in with Google and make the key (no account? sign up there first)");
  assertEquals(row(p, "alpha").recipe, {
    found: true,
    level: "lifecycle",
    source: "dev",
    minEngine: row(p, "alpha").recipe.minEngine,
  });
  // india has no recipe but access.json says after-setup: the human's steps come first, then an agent learns it
  assertEquals(row(p, "india").group, "you_first");
  assertEquals(row(p, "india").steps, ["Create a project in the India console"]);
  assertEquals(row(p, "india").notes, [
    "then an agent learns it the first time (keystand learn start india)",
  ]);
  assert(row(p, "zulu").reasons[0].startsWith("Keystand doesn't know zulu yet"));
  assert(row(p, "delta").reasons[0].includes("only written from delta's docs, never run"));
  assertEquals(row(p, "india").mints, false);
  assertEquals(p.summary, {
    total: 4,
    ready: 1,
    youFirst: 1,
    cant: 0,
    notLearned: 2,
    text: "1 of 4 ready; 1 needs you first; 2 not learned yet",
  });
  assertEquals(p.status, "partly_ready", "alpha can start now; the rest wait");
  assertEquals(p.startNow, ["alpha"]);
});

Deno.test("plan: one live tracked key -> reuse (no mint, no approval); two -> the human picks", async () => {
  const w = await world();
  const e = (id: string, label: string, extra: Obj = {}) => ({
    v: 2,
    id,
    site: "echo",
    status: "active",
    label,
    pointers: [{ store: "keychain", loc: id }],
    ...extra,
  });
  await writeJson(`${w.home}/ledger.json`, [e("3f9a2c1d", "echo-dev"), e("aa11bb22", "old", { status: "revoked" })]);
  let p = await plan(w, ["echo"]);
  assertEquals(row(p, "echo").group, "ready");
  assertEquals(row(p, "echo").route, "reuse");
  assertEquals(row(p, "echo").reuse, { key_id: "3f9a2c1d", label: "echo-dev" });
  assertEquals(row(p, "echo").how, "reuse the key Keystand already has (echo-dev)");
  assertEquals(row(p, "echo").mints, false);
  assertEquals(p.beforeYouStart, [], "nothing to approve, no helper needed for the plan");
  assertEquals(p.status, "ok");
  // a key with no known value (discovered) is not reused, like get
  await writeJson(`${w.home}/ledger.json`, [e("3f9a2c1d", "echo-dev", { valueKnown: false })]);
  p = await plan(w, ["echo"]);
  assertEquals(row(p, "echo").route, "github");
  assertEquals(item(p, "account:"), undefined, "a ledger row means there is an account");
  await writeJson(`${w.home}/ledger.json`, [e("3f9a2c1d", "a"), e("cc33dd44", "b")]);
  p = await plan(w, ["echo"]);
  assertEquals(row(p, "echo").group, "you_first");
  assert(row(p, "echo").steps[0].startsWith("Say which of the 2 live echo keys to use: keystand get echo --id"));
  assert(item(p, "steps:echo")?.blocking, "a YOU FIRST step is always in the checklist");
  assert(item(p, "steps:echo").text.includes("Say which of the 2 live echo keys"));
});

Deno.test("plan: access yes / after-setup / no", async () => {
  const w = await world();
  const p = await plan(w, ["alpha", "bravo", "golf"]);
  assertEquals(row(p, "alpha").group, "ready");
  assertEquals(row(p, "alpha").access.checked, { by: "live-run", date: "2026-12-07" }, "the newest check");
  const b = row(p, "bravo");
  assertEquals(b.group, "you_first");
  assertEquals(b.steps, ["Add a payment method on Bravo's billing page"]);
  assertEquals(item(p, "steps:bravo:0").text, "bravo: Add a payment method on Bravo's billing page");
  assertEquals(item(p, "steps:bravo:0").blocking, true);
  const g = row(p, "golf");
  assertEquals(g.group, "cant");
  assertEquals(g.reasons, ["asks for a phone number or SMS code", "reviews new accounts by hand"]);
  assertEquals(g.notes, ["Apply for access and wait for approval"]);
  assertEquals(g.mints, false);
  assertEquals(p.summary.text, "1 of 3 ready; 1 needs you first; 1 can't be done");
});

Deno.test("plan: settings gaps -> the exact setting to change (magic_links, sso_providers, sign_in), else sign in yourself", async () => {
  const w = await world();
  // defaults: magic_links off and it's charlie's only route
  let p = await plan(w, ["charlie", "juliet"]);
  assertEquals(row(p, "charlie").group, "you_first");
  assertEquals(row(p, "charlie").steps, [
    "Sign in to charlie (charlie.example) in Chrome yourself, or let Keystand do it: keystand settings set magic_links on",
  ]);
  assertEquals(row(p, "juliet").steps, [
    "Sign in to juliet in Chrome yourself (Keystand can't use your company's SSO)",
  ]);
  await policy(w, { magic_links: true });
  p = await plan(w, ["charlie"]);
  assertEquals(row(p, "charlie").group, "ready");
  assertEquals(
    row(p, "charlie").how,
    "sign in with an emailed sign-in link and make the key (no account? sign up there first)",
  );
  // Google not allowed: hotel falls back to its emailed code; alpha with email codes off too -> the sso advice
  await policy(w, { sso_providers: ["github"], email_codes: false });
  p = await plan(w, ["alpha", "hotel"]);
  assertEquals(row(p, "alpha").steps, [
    "Sign in to alpha (alpha.example) in Chrome yourself, or let Keystand do it: keystand settings set sso_providers github,google",
  ]);
  await policy(w, { sso_providers: ["github"] });
  p = await plan(w, ["hotel"]);
  assertEquals(
    row(p, "hotel").how,
    "sign in with an emailed code and make the key (no account? sign up there first)",
  );
  await policy(w, { sign_in: false });
  p = await plan(w, ["alpha"]);
  assert(row(p, "alpha").steps[0].endsWith("let Keystand do it: keystand settings set sign_in on"));
});

Deno.test("plan: sign_up / accept_terms / trusted_clicks / mint_approval in the checklist", async () => {
  const w = await world();
  let p = await plan(w, ["alpha", "hotel"]);
  const acct = item(p, "account:");
  assertEquals(
    acct.text,
    "If you have no account on alpha, hotel yet, make one first (Keystand won't create one: sign_up is off; to let it: keystand settings set sign_up on)",
  );
  assertEquals(acct.blocking, false);
  assertEquals(item(p, "trusted_clicks").sites, ["alpha", "hotel"], "Google first, before an emailed code");
  assertEquals(
    item(p, "mint_popup").text,
    "Approve 2 new keys in the Keystand popup when it asks (or let agents make keys without asking: keystand settings set mint_approval trusted)",
  );
  assertEquals(item(p, "serve").text, "Start Keystand: keystand start");
  assertEquals(p.status, "ok", "tips and serve don't need the human");
  await policy(w, { sign_up: true });
  p = await plan(w, ["alpha"]);
  assert(item(p, "account:").text.includes("a sign-up needs accept_terms: keystand settings set accept_terms on"));
  await policy(w, { sign_up: true, accept_terms: true, trusted_clicks: "chooser", mint_approval: "trusted" });
  p = await plan(w, ["alpha", "golf"]);
  assertEquals(row(p, "alpha").how, "no account seen: Keystand signs you up with Google, then makes the key");
  assertEquals(p.beforeYouStart.map((c: Obj) => c.id), ["serve"]);
  // bravo signs up with GitHub only; with github not allowed: Keystand can't sign up there
  await policy(w, { sign_up: true, accept_terms: true, sso_providers: ["google"] });
  p = await plan(w, ["bravo"]);
  assert(item(p, "account:").text.includes("Keystand can't sign up there by itself"));
  await policy(w, { mint_approval: "terminal" });
  p = await plan(w, ["alpha"]);
  assertEquals(item(p, "mint_terminal").blocking, true);
  assertEquals(p.status, "needs_human");
  // a profile's own policy wins for that profile
  await policy(w, {}, { profilePolicy: { "me@example.com": { mint_approval: "trusted" } } });
  p = await plan(w, ["alpha"], {}, "me@example.com");
  assertEquals(item(p, "mint_popup"), undefined);
  assertEquals(p.profile, "me@example.com");
});

Deno.test("plan: signed in per sites.json -> no sign-in, no account tip", async () => {
  const w = await world();
  await writeJson(`${w.home}/sites.json`, {
    schema: "keystand.sites/1",
    profiles: {},
    sites: {
      charlie: [{ profile: "me@example.com", account: null, state: "signed-in", checkedAt: null, source: "scan" }],
    },
  });
  const p = await plan(w, ["charlie"]);
  assertEquals(row(p, "charlie").group, "ready", "magic_links off doesn't matter when already signed in");
  assertEquals(row(p, "charlie").how, "you're signed in, so Keystand makes the key");
  assertEquals(item(p, "account:"), undefined);
});

Deno.test("plan: helper state: not running -> serve; no profile -> pair (human); old engine; ambiguous profile", async () => {
  const w = await world();
  let p = await plan(w, ["alpha"], { helper: () => Promise.resolve([]) });
  assertEquals(item(p, "pair").blocking, true);
  assertEquals(p.helper, { running: true, connected: [], engines: {} });
  p = await plan(w, ["alpha"], { helper: () => Promise.resolve([{ profile: "me@example.com", engine: 1 }]) });
  const eng = item(p, "engine:");
  assert(
    eng && eng.blocking && eng.text.startsWith("Update the Keystand extension (it runs engine 1; alpha needs engine"),
  );
  assertEquals(row(p, "alpha").profile, "me@example.com");
  await writeJson(`${w.home}/sites.json`, {
    schema: "keystand.sites/1",
    profiles: {},
    sites: {
      alpha: [
        { profile: "a@example.com", account: null, state: "signed-in", checkedAt: null, source: "scan" },
        { profile: "b@example.com", account: null, state: "signed-in", checkedAt: null, source: "scan" },
      ],
    },
  });
  p = await plan(w, ["alpha"], {
    helper: () => Promise.resolve([{ profile: "a@example.com", engine: 8 }, { profile: "b@example.com", engine: 8 }]),
  });
  assertEquals(row(p, "alpha").group, "you_first");
  assert(
    row(p, "alpha").steps[0].startsWith("Choose the Chrome profile for alpha: keystand plan alpha --profile EMAIL"),
  );
  // reuse needs no helper at all
  p = await plan(w, ["zulu"], { helper: () => Promise.resolve([]) });
  assertEquals(item(p, "pair"), undefined);
});

Deno.test("plan: env names map to sites (envVar, envAliases, catalog, suffix); duplicates fold into one row", async () => {
  const w = await world();
  const m = await envMap(w.ctx.places, null);
  assertEquals(m.ALPHA_API_KEY, "alpha");
  assertEquals(m.BRAVO_KEY_OLD, "bravo");
  const known = new Set(["alpha", "hotel", "india", "two-word"]);
  assertEquals(siteForVar("HOTEL_API_KEY", m, known), "hotel");
  assertEquals(siteForVar("TWO_WORD_TOKEN", m, known), "two-word");
  assertEquals(siteForVar("FAL_KEY", m, known), "fal", "one word: a site even if unknown");
  assertEquals(siteForVar("FOO_BAR_KEY", m, known), null);
  assertEquals(siteForVar("DATABASE_URL", m, known), null);
  const rm = await envMap({ ...w.ctx.places, devRecipes: null }, ROOT);
  assertEquals(rm.EXA_API_KEY, "exa", "the repo's pattern catalog");
  const p = await plan(w, ["ALPHA_API_KEY", "alpha", "BRAVO_KEY_OLD", "FOO_BAR_KEY", "Not A Site"]);
  assertEquals(p.sites.map((r: Obj) => [r.input, r.site]), [
    ["ALPHA_API_KEY", "alpha"],
    ["BRAVO_KEY_OLD", "bravo"],
    ["FOO_BAR_KEY", null],
    ["Not A Site", null],
  ]);
  assert(row(p, "bravo").input === "BRAVO_KEY_OLD");
  assertEquals(p.sites[2].reasons, [
    "no site Keystand knows uses FOO_BAR_KEY: name the site instead (keystand plan <site>)",
  ]);
  assertEquals(p.sites[2].group, "not_learned");
  assertEquals(
    parseList("# keys\nalpha\n\n  FAL_KEY=whatever-was-here  # comment\nexport BRAVO_TOKEN=x\nhotel extra\n"),
    [
      "alpha",
      "FAL_KEY",
      "BRAVO_TOKEN",
      "hotel",
    ],
  );
});

Deno.test("plan: no access.json -> recipe and registry facts only", async () => {
  const w = await world();
  const p = await plan(w, ["alpha", "bravo", "golf", "mike", "india"], { access: { access: null, source: "none" } });
  assertEquals(p.accessFile, "none");
  assertEquals(
    row(p, "alpha").how,
    "sign in with Google and make the key (no account? sign up there first)",
    "the recipe's signIn.sso",
  );
  assertEquals(
    row(p, "mike").how,
    "sign in with an emailed code and make the key (no account? sign up there first)",
  );
  assertEquals(row(p, "bravo").how, "make the key (no account? sign up there first; sign-in routes not checked yet)");
  assertEquals(row(p, "golf").group, "ready", "nothing says it can't");
  assertEquals(row(p, "india").group, "not_learned");
  assertEquals(row(p, "alpha").access, null);
  // loadAccess: a checkout without the file, then the binary's copy (null until the file exists)
  const empty = await Deno.makeTempDir();
  allowTestRoots(empty);
  const l = await A.loadAccess(empty);
  assertEquals(l.source, BUNDLED === null ? "none" : "bundled");
  assertEquals(await A.loadDomains(null), REGISTRY_DOMAINS);
});

Deno.test("access: the reader drops bad entries and words, trims text, never throws", async () => {
  const a = A.parseAccess(JSON.parse(await Deno.readTextFile(`${FIX}/plan/access-junk.json`)))!;
  assertEquals(Object.keys(a.sites).sort(), ["lima", "ok"]);
  assertEquals(a.sites.lima.signIn, ["google"]);
  assertEquals(a.sites.lima.signUp, []);
  assertEquals(a.sites.lima.blockers, []);
  assertEquals(a.sites.lima.humanSteps, ["Turn it off and on again"]);
  assertEquals(a.sites.lima.checked, []);
  for (const bad of [null, [], {}, { version: 2, sites: {} }, { version: 1, sites: [] }, "x"]) {
    assertEquals(A.parseAccess(bad), null);
  }
  const fx = A.parseAccess(JSON.parse(await Deno.readTextFile(`${FIX}/plan/access.json`)))!;
  assertEquals(Object.keys(fx.sites).length, 7, "the clean fixture keeps every entry");
});

Deno.test("plan: the bundled sites module is what tools/compile.ts generates (the binary has registry + access)", async () => {
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/sites.ts`), sitesModule(), "run deno task compile");
  assert(Object.keys(REGISTRY_DOMAINS).length > 20);
});

// ---------- the outputs ----------
const EIGHT = ["echo", "alpha", "hotel", "charlie", "bravo", "golf", "india", "ZULU_API_KEY"];
async function golden(): Promise<{ text: string; json: string; code: number; jcode: number }> {
  const w = await world();
  await writeJson(`${w.home}/ledger.json`, [{
    v: 2,
    id: "3f9a2c1d",
    site: "echo",
    status: "active",
    label: "echo-dev",
    pointers: [{ store: "keychain", loc: "3f9a2c1d" }],
  }]);
  const deps: PlanDeps = {
    helper: () => Promise.resolve(null),
    projectPolicy: undefined,
    access: await fixtureAccess(),
    domains: DOMAINS,
  };
  const code = await cmdPlan(w.ctx as any, EIGHT, {}, deps);
  const text = w.lines.join("\n") + "\n";
  w.lines.length = 0;
  const jcode = await cmdPlan(w.ctx as any, EIGHT, { "--json": true }, deps);
  return { text, json: w.lines.join("\n") + "\n", code, jcode };
}

Deno.test("plan: text and JSON output (golden files; UPDATE_GOLDEN=1 rewrites them)", async () => {
  const g = await golden();
  if (Deno.env.get("UPDATE_GOLDEN") === "1") {
    await Deno.writeTextFile(`${FIX}/plan/expected.txt`, g.text);
    await Deno.writeTextFile(`${FIX}/plan/expected.json`, g.json);
  }
  assertEquals(g.text, await Deno.readTextFile(`${FIX}/plan/expected.txt`));
  assertEquals(g.json, await Deno.readTextFile(`${FIX}/plan/expected.json`));
  assertEquals([g.code, g.jcode], [0, 0], "partly ready: echo, alpha and hotel can start");
  const j = JSON.parse(g.json);
  assertEquals(j.schema, "keystand.plan/1");
  // the keys schema/plan.v1.schema.json requires (the schema check in tools/ validates the whole file)
  const schema = JSON.parse(await Deno.readTextFile(`${ROOT}/schema/plan.v1.schema.json`));
  assertEquals(Object.keys(j).sort(), [...schema.required].sort());
  for (const r of j.sites) assertEquals(Object.keys(r).sort(), [...schema.$defs.site.required].sort());
  for (const c of j.beforeYouStart) assertEquals(Object.keys(c).sort(), ["blocking", "id", "sites", "text"]);
});

Deno.test("plan: a site with no account seen says so, with the terms a sign-up there means accepting", async () => {
  const w = await world();
  await Deno.mkdir(`${w.home}/recipes/phases`, { recursive: true });
  const terms = {
    seen: "2026-12-16",
    google: ["email"],
    agreements: [{ text: "I agree", links: ["https://alpha.example/terms"] }],
    boxes: [],
  };
  await writeJson(`${w.home}/recipes/phases/alpha.json`, { phases: { signUp: { terms } } });
  const p = await plan(w, ["alpha"]);
  assertEquals(row(p, "alpha").noAccountSeen, true);
  assertEquals(
    item(p, "terms:alpha").text,
    "Signing up for alpha means accepting https://alpha.example/terms (more: keystand terms alpha)",
  );
  assertEquals(item(p, "terms:alpha").blocking, false);
});

Deno.test("plan CLI: no names -> the env vars this project reads, names only", async () => {
  const home = await tempHome();
  const dir = await Deno.makeTempDir({ prefix: "keystand-plan-project-" });
  allowTestRoots(dir);
  await Deno.writeTextFile(`${dir}/.env.example`, "GROQ_API_KEY=not-read\nACME_INTERNAL_TOKEN=\nPORT=3000\n");
  const env = { KEYSTAND_NEXT_PORT: String(deadPort()) };
  const r = await tsCli(["plan", "--json"], home, dir, { env });
  const j = JSON.parse(r.stdout);
  assertEquals(j.project, { vars: ["GROQ_API_KEY"], unrecognised: ["ACME_INTERNAL_TOKEN"] }, r.stderr);
  assertEquals(j.sites.map((x: Obj) => x.site), ["groq"]);
  assert(!r.stdout.includes("not-read"));
});

Deno.test("get --dry-run: a site with no recipe still says what the human has to do", async () => {
  const home = await tempHome();
  const env = { KEYSTAND_NEXT_PORT: String(deadPort()) };
  const r = await tsCli(["get", "xai", "--dry-run", "--json"], home, ROOT, { env });
  const j = JSON.parse(r.stdout);
  assertEquals(j.human.blockers, ["payment"], r.stdout + r.stderr);
  assert(j.problems.some((x: string) => x.includes("payment method")), r.stdout);
});

Deno.test("plan CLI: usage, --file, unreadable file, a dead helper, never a key or a tab", async () => {
  const home = await tempHome();
  const env = { KEYSTAND_NEXT_PORT: String(deadPort()) };
  const empty = await Deno.makeTempDir({ prefix: "keystand-plan-empty-" });
  let r = await tsCli(["plan"], home, empty, { env });
  assertEquals(r.code, 2);
  assert(r.stderr.includes("plan <site|VAR>"), r.stderr);
  r = await tsCli(["plan", "--file", `${home}/nope.txt`], home, ROOT, { env });
  assertEquals(r.code, 1);
  assert(r.stderr.includes("can't read"), r.stderr);
  await Deno.writeTextFile(`${home}/list.txt`, "groq\nOPENAI_API_KEY\nno-such-site-zz\n");
  r = await tsCli(["plan", "--file", `${home}/list.txt`, "--json"], home, ROOT, { env });
  assertEquals(r.code, 0, "groq can start (the agent starts the helper itself), so exit 0: " + r.stderr);
  const j = JSON.parse(r.stdout);
  assertEquals(j.schema, "keystand.plan/1");
  assertEquals(j.sites.map((x: Obj) => x.site), ["groq", "openai", "no-such-site-zz"]);
  assertEquals(j.helper, { running: false, connected: [] });
  assertEquals(row(j, "no-such-site-zz").group, "not_learned");
  assertEquals([j.status, j.startNow], ["partly_ready", ["groq", "openai"]]);
  r = await tsCli(["plan", "no-such-site-zz", "--json"], home, ROOT, { env });
  assertEquals([r.code, JSON.parse(r.stdout).status], [2, "needs_human"], "nothing can start: exit 2");
  r = await tsCli(["plan", "groq"], home, ROOT, { env });
  assert(r.stdout.includes("Before you start"), r.stdout);
  assert(r.stdout.includes("keystand start"), r.stdout);
  // read-only: nothing written in the home (no ledger, no sites.json, no queue)
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(`${home}/.keystand`)) names.push(e.name);
  } catch { /* not even the folder */ }
  for (const n of ["ledger.json", "keystand.db", "sites.json", "config.json"]) {
    assert(!names.includes(n), names.join(","));
  }
});

Deno.test("plan MCP tool: keystand_plan runs plan --json in-process (a needs_human plan is not a tool error)", async () => {
  const { TOOLS } = await import("../../src/mcp/tools.ts");
  const t = TOOLS.find((x) => x.name === "keystand_plan")!;
  const w = await world();
  const seen: Obj[] = [];
  const deps: PlanDeps = {
    helper: () => Promise.resolve(null),
    projectPolicy: undefined,
    access: await fixtureAccess(),
    domains: DOMAINS,
  };
  const ctx: Obj = {
    home: w.home,
    places: w.ctx.places,
    repo: null,
    call: () => Promise.resolve([0, null]),
    brief: () => Promise.resolve(null),
    cli: async (cmd: string, pos: string[], f: Record<string, string | true>) => {
      seen.push({ cmd, pos, f });
      w.lines.length = 0;
      const code = await cmdPlan(w.ctx as any, pos, f, deps);
      return { code, json: JSON.parse(w.lines.join("\n")) };
    },
  };
  const r = await t.run(ctx as any, { sites: ["alpha", "bravo"] });
  assertEquals(seen, [{ cmd: "plan", pos: ["alpha", "bravo"], f: { "--json": true } }]);
  assertEquals(r.isError, false);
  assertEquals(r.result.schema, "keystand.plan/1");
  assertEquals(r.result.summary.text, "1 of 2 ready; 1 needs you first");
});

Deno.test("plan exit: 0 when some site can start now, 2 when none can; a pairing step holds every minting site", async () => {
  const { planExit } = await import("../../src/cli/plan.ts");
  const w = await world();
  let p = await plan(w, ["alpha", "hotel"]);
  assertEquals(p.startNow, ["alpha", "hotel"]);
  assertEquals(planExit(p), 0);
  p = await plan(w, ["alpha", "bravo"], { helper: () => Promise.resolve([]) }); // helper up, nothing paired
  assert(item(p, "pair")?.blocking, "pairing is the human's");
  assertEquals([p.status, p.startNow, planExit(p)], ["needs_human", [], 2]);
  assertEquals(planExit({ status: "ok" }), 0);
  assertEquals(planExit({ status: "partly_ready" }), 0);
});

Deno.test("plan text: READY is one line per method; every checklist step printed once (YOU FIRST points at it)", async () => {
  const w = await world();
  const p = await plan(w, ["alpha", "hotel", "bravo", "charlie"]);
  const t = renderText(p).join("\n");
  const ready = t.split("READY\n")[1].split("\n\n")[0].split("\n");
  assertEquals(ready, ["  sign in with Google and make the key (no account? sign up there first): alpha, hotel"]);
  for (const c of p.beforeYouStart) {
    const bare = c.text.replace(/^[a-z0-9_, -]+: /, "");
    assertEquals(t.split(bare).length - 1, 1, `printed once: ${c.text}`);
  }
  const n = p.beforeYouStart.findIndex((c: Obj) => c.blocking && c.sites.includes("bravo")) + 1;
  assert(new RegExp(`\\n  bravo +after step ${n} below`).test(t), t);
});

Deno.test("plan: with Playwright as the browser, the Keystand extension's age or absence blocks nothing", async () => {
  const w = await world();
  const old = () => Promise.resolve([{ profile: "me@example.com", engine: 1 }]);
  let p = await plan(w, ["alpha"], { helper: old, playwright: true });
  assert(!JSON.stringify(p).includes("Update the Keystand extension"));
  assertEquals(row(p, "alpha").steps, []);
  p = await plan(w, ["alpha"], { helper: () => Promise.resolve([]), playwright: true });
  assert(!JSON.stringify(p).includes('"pair"'));
});
