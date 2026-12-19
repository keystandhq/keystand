// A proven sign-up is kept when the run fails later (the pending row's history), the dev log's route and stop for a
// failed Playwright run, a sign-in chooser met mid-recipe, and the pre-create budget. Fakes only, no browser.
import { assert, assertEquals } from "./_assert.ts";
import { caught } from "./_fakes.ts";
import { allowTestRoots, tempHome } from "./_helpers.ts";
import { both, flowOf, type World } from "./_flowkit.ts";
import { MintFailed } from "../../src/helper/flow.ts";
import { failedRunHistory } from "../../src/helper/phase4.ts";
import { errorOf, traceOf } from "../../src/helper/pwjob.ts";
import * as S from "../../src/core/telemetry_schema.ts";
import * as DL from "../../src/core/devlog.ts";
import * as T from "../../src/core/telemetry.ts";
import { errorFor, routeWord, stopWord } from "../../tools/pw_job.ts";
import { PRE_CREATE_BUDGET_MS, preCreateBudget } from "../../tools/pw_get.ts";
import { midRecipeSignIn, providerSignIn } from "../../src/playwright/run.ts";
import type { PwPlan } from "../../src/playwright/plan.ts";

allowTestRoots();

const getWith = async (w: World, mint: () => Promise<unknown>) =>
  await (await flowOf(w)).get("example", {
    varName: "EXAMPLE_API_KEY",
    envFile: `${w.proj}/.env`,
    recipe: null,
    check: null,
    mint,
    label: "keystand-proj-2026-12-19",
    prefix: "ex_",
  } as never);

// ---------------------------------------------------------------- the pending row keeps the sign-up

both("signup record: a run that signed up and then failed leaves the sign-up on its pending row", async (w) => {
  const x = new MintFailed(502, { error: "step 3: click target not found" }, true);
  x.history = failedRunHistory(
    [{ event: "account", how: "signed_up" }, { event: "terms accepted", url: "https://app.example.com/terms?x=1" }, {
      event: "signin",
      route: "sso",
      outcome: "ok",
    }],
    "example",
    ["example.com"],
  );
  const err = await caught(() => getWith(w, () => Promise.reject(x)));
  assert(err instanceof MintFailed);
  const rows = await w.ledger.load();
  assertEquals(rows.length, 1);
  assertEquals(rows[0].status, "pending"); // still pending: nothing is retried or promoted
  const h = (rows[0].history ?? []).map((e: Record<string, string>) => [e.event, e.detail]);
  assertEquals(h, [
    ["account", "signed up (new account)"],
    ["terms accepted", "example https://app.example.com/terms"], // origin + path only
  ]);
  const text = JSON.stringify(rows[0]);
  assert(!text.includes(w.home) && !text.includes("/Users/"), "no path in the ledger");
}, { git: true });

both(
  "signup record: a failure before the create click still drops its row (no stray 'interrupted mint')",
  async (w) => {
    const x = new MintFailed(502, { error: "signed out" }, false);
    x.history = [["account", "signed up (new account)"]];
    await caught(() => getWith(w, () => Promise.reject(x)));
    assertEquals(await w.ledger.load(), []);
  },
  { git: true },
);

both("signup record: an event the ledger does not know is skipped, never thrown", async (w) => {
  const x = new MintFailed(504, { error: "timeout" }, true);
  x.history = [["not-an-event", "x"], ["account", "signed up (new account)"]];
  await caught(() => getWith(w, () => Promise.reject(x)));
  const rows = await w.ledger.load();
  assertEquals(rows[0].history.map((e: Record<string, string>) => e.event), ["account"]);
}, { git: true });

Deno.test("signup record: failedRunHistory keeps account and terms, drops the routine's own lines and bad words", () => {
  assertEquals(
    failedRunHistory(
      [
        { event: "signin", route: "sso", outcome: "ok" },
        { event: "account", how: "signed_up" },
        { event: "account", how: "hacked <b>" },
        { event: "terms accepted", url: "https://evil.example.net/terms" }, // off the recipe's domains: the site only
      ],
      "example",
      ["example.com"],
    ),
    [["account", "signed up (new account)"], ["terms accepted", "example"]],
  );
  assertEquals(failedRunHistory(undefined, "example", []), []);
});

Deno.test("signup record: the helper's error result carries the runner's account and terms as events", () => {
  const r = errorOf({
    error: "step 3: click target not found",
    errorInfo: { kind: "step-failed", step: 3, action: null },
    account: "signed_up",
    terms: "https://app.example.com/terms",
  });
  assertEquals(r.signin, [{ event: "account", how: "signed_up" }, {
    event: "terms accepted",
    url: "https://app.example.com/terms",
  }]);
  assertEquals((r.trace as Record<string, unknown>).account, "signed_up");
  assertEquals(errorOf({ error: "x" }).signin, undefined);
});

// ---------------------------------------------------------------- the dev log's route and stop

Deno.test("devlog route/stop: the runner's words reach the trace only from closed lists", () => {
  assertEquals(traceOf({ route: "sso-google", stop: "no-route" }).trace, { route: "sso-google", stop: "no-route" });
  assertEquals(traceOf({ route: "sso-google", stop: "survey" }).trace, { route: "sso-google", dev_stop: "survey" });
  // page words, an address, an unknown word: dropped
  assertEquals(traceOf({ route: "https://x.example/login", stop: "Please verify your phone" }), {});
  assertEquals(S.cleanTrace({ dev_stop: "survey" })!.dev_stop, "survey");
  assertEquals(S.cleanTrace({ dev_stop: "what the page said" })!.dev_stop, undefined);
  assertEquals("dev_stop" in S.cleanTrace({ stop: "captcha", dev_stop: "survey" })!, false); // a listed stop wins
  for (const w of S.DEV_STOPS) assert(/^[a-z][a-z-]{1,30}$/.test(w), w);
});

Deno.test("devlog route/stop: a failed Playwright get's line carries its route and stop", async () => {
  const home = await tempHome();
  await Deno.writeTextFile(`${home}/config.json`, "{}");
  await Deno.writeTextFile(`${home}/${DL.FILE}`, "", { mode: 0o600 });
  const env = (k: string) => (k === "KEYSTAND_TELEMETRY" ? "0" : undefined);
  for (const trace of [{ route: "sso-google", stop: "no-route" }, { route: "none", dev_stop: "survey" }]) {
    T.begin("get");
    T.note({ site: "example", trace: S.cleanTrace(trace) });
    T.noteResult({ schema: "keystand.result/1", status: "needs_human", action: "needs-login", site: "example" });
    await T.finish({ home, version: "0.3.0-dev", env, os: "darwin" }, 2, 1000);
  }
  const lines = (await Deno.readTextFile(`${home}/${DL.FILE}`)).trim().split("\n").map((l) => JSON.parse(l));
  assertEquals(lines.map((l) => [l.route, l.stop]), [["sso-google", "no-route"], ["none", "survey"]]);
});

Deno.test("devlog route/stop: the runner's route word from its fixed-word sign-in steps", () => {
  assertEquals(routeWord(null), "none");
  assertEquals(routeWord(["signed in at app.example.com/home"]), "none");
  assertEquals(routeWord(["site -> sso/clicked", "provider:google -> chooser/clicked"]), "sso-google");
  assertEquals(routeWord(["site -> sso/clicked", "provider:github -> consent/clicked"]), "sso-github");
  assertEquals(routeWord(["site -> sso/native-click"]), "sso-other");
  assertEquals(routeWord(["site -> email-code/filled"]), "email-code");
  assertEquals(routeWord(["mail -> magic-link/clicked"]), "magic-link");
  for (const s of [["site -> sso/clicked"], ["mail -> magic-link/clicked"], null]) {
    assert((S.ROUTES as readonly string[]).includes(routeWord(s)));
  }
});

Deno.test("devlog route/stop: the runner's stop word is a fixed word, never the detail's text", () => {
  const base = { detail: undefined, layers: undefined, budget: undefined, midRecipe: undefined };
  assertEquals(stopWord({ ...base, status: "minted" }), null);
  assertEquals(stopWord({ ...base, status: "signin-stopped", detail: "survey" }), "survey");
  assertEquals(stopWord({ ...base, status: "signin-stopped", detail: "the page said: Hello Jane" }), "unknown");
  assertEquals(stopWord({ ...base, status: "needs-login", midRecipe: true }), "mid-recipe-signin");
  assertEquals(stopWord({ ...base, status: "needs-login" }), "login");
  assertEquals(stopWord({ ...base, status: "error", detail: "step 4: click target not found" }), "target-not-found");
  assertEquals(stopWord({ ...base, status: "error", detail: "Timeout 15000ms exceeded" }), "timeout");
  assertEquals(stopWord({ ...base, status: "error", detail: "whatever" }), "step-failed");
  assertEquals(stopWord({ ...base, status: "error", layers: { page: "onboarding" } as never }), "onboarding");
});

// ---------------------------------------------------------------- pre-create budget

Deno.test("pre-create budget: about 300 s, below the helper's 360 s end", () => {
  assert(PRE_CREATE_BUDGET_MS <= 300_000 && PRE_CREATE_BUDGET_MS >= 240_000);
});

Deno.test("pre-create budget: a run that ends in time is its own answer", async () => {
  let stops = 0;
  const r = await preCreateBudget(Promise.resolve("done"), {
    ms: 50,
    stop: () => (stops++, true),
    result: () => Promise.resolve("budget"),
  });
  assertEquals(r, "done");
  await new Promise((res) => setTimeout(res, 80));
  assertEquals(stops, 0); // the timer was cleared
});

Deno.test("pre-create budget: a run still waiting before its create click ends with the screen's kind", async () => {
  let ended = false;
  let late: unknown = null;
  const work = new Promise<string>((res) => setTimeout(() => res("late"), 200));
  const r = await preCreateBudget(work, {
    ms: 10,
    stop: () => (ended = true),
    result: () => Promise.resolve("survey"),
  });
  assertEquals([r, ended], ["survey", true]);
  late = await work; // what the run does afterwards is dropped, never thrown
  assertEquals(late, "late");
});

Deno.test("pre-create budget: once the create was pressed the budget does not end the run", async () => {
  const work = new Promise<string>((res) => setTimeout(() => res("minted"), 60));
  const r = await preCreateBudget(work, { ms: 5, stop: () => false, result: () => Promise.resolve("budget") });
  assertEquals(r, "minted");
});

Deno.test("pre-create budget: a run that throws after the budget answered is not an unhandled rejection", async () => {
  const work = new Promise<string>((_, rej) => setTimeout(() => rej(new Error("page closed")), 30));
  const r = await preCreateBudget(work, { ms: 5, stop: () => true, result: () => Promise.resolve("survey") });
  assertEquals(r, "survey");
  await new Promise((res) => setTimeout(res, 60));
});

Deno.test("pre-create budget: the runner says what screen it stood on and that nothing was made", () => {
  const e = errorFor("signin-stopped", "survey", 0, false, { budget: true });
  assertEquals(e.errorInfo, { kind: "needs-login", step: null, action: "survey" });
  assert(e.error.includes("(survey)") && e.error.includes("5 minutes"));
  assertEquals(errorFor("signin-stopped", "Hi Jane", 0, false, { budget: true }).errorInfo.action, "unknown");
});

// ---------------------------------------------------------------- a sign-in chooser mid-recipe

const plan = {
  site: "example",
  domains: ["example.com"],
  startUrl: "https://app.example.com/keys",
  keysPage: "https://app.example.com/keys",
  loginPatterns: ["/login"],
  permsAllowed: [],
  perms: [],
  steps: [],
} as unknown as PwPlan;
const mid = (o: Partial<Parameters<typeof midRecipeSignIn>[0]>) =>
  midRecipeSignIn({
    mintTried: false,
    inCodeFlow: false,
    url: "https://app.example.com/projects",
    plan,
    screen: null,
    offersSignIn: false,
    ...o,
  });

Deno.test("mid-recipe sign-in: a sign-in page after a press goes back to the sign-in routine", () => {
  assertEquals(mid({ url: "https://app.example.com/login" }), true);
  assertEquals(mid({ url: "https://app.example.com/users/sign_in" }), true);
  assertEquals(mid({ url: "https://accounts.google.com/v3/signin/accountchooser?x" }), true);
  assertEquals(mid({ screen: "sign-in-chooser", offersSignIn: true }), true);
});

Deno.test("mid-recipe sign-in: never after the create click, in a code flow, or on a page that is no sign-in", () => {
  assertEquals(mid({ url: "https://app.example.com/login", mintTried: true }), false);
  assertEquals(mid({ url: "https://accounts.google.com/x", inCodeFlow: true }), false);
  assertEquals(mid({}), false);
  assertEquals(mid({ screen: "sign-in-chooser", offersSignIn: false }), false); // "Connect GitHub" in the product
  assertEquals(mid({ screen: "survey", offersSignIn: true }), false);
  assertEquals(mid({ screen: "sign-in-chooser", offersSignIn: true, url: "https://other.test/x" }), false);
});

Deno.test("mid-recipe sign-in: provider pages by address", () => {
  assertEquals(providerSignIn("https://login.microsoftonline.com/common/oauth2"), true);
  assertEquals(providerSignIn("https://github.com/login"), true);
  assertEquals(providerSignIn("https://github.com/settings/tokens"), false);
  assertEquals(providerSignIn("not a url"), false);
});
