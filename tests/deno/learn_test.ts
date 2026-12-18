// Phase 3 units: learning (src/learn/learn.ts), healing, {scope:NAME} for v2 (src/core/scope.ts + lint), and the
// helper's Phase 3 routes with a scripted fake extension: heal never modifies a shared recipe, approvals time out
// as "denied", revoke needs the popup, the WebMCP flag, the injection seams. Temp HOME only; no 8798/8799.
import { assert, assertEquals, assertThrows } from "./_assert.ts";
import { allowTestRoots, readJson, ROOT } from "./_helpers.ts";
import {
  buildRecipe,
  fillTemplate,
  healRecipe,
  newState,
  priorsFromBrief,
  stepFor,
  tidySelectors,
  tidySteps,
} from "../../src/learn/learn.ts";
import { installHooks, resetHooks } from "../../src/learn/hooks.ts";
import { lintV2 } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { renderScope } from "../../src/core/scope.ts";
import { startHelper } from "../../src/helper/server.ts";

allowTestRoots();
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };

Deno.test("learn: selector alternatives keep aria/text/css order and drop per-account or key-like ones", () => {
  const sels = [
    ["#mint"],
    ['aria/Create key[role="button"]'],
    ["text/Create key"],
    ['[data-id="acct_0123456789abcdefghij"]'],
    ["text/sk-" + "fake0".repeat(6)],
    ["text/someone@example.com"],
    ['aria/Create key[role="button"]'],
    [""],
  ];
  assertEquals(tidySelectors(sels), [['aria/Create key[role="button"]'], ["text/Create key"], ["#mint"]]);
  assertEquals(tidySelectors("nope"), []);
});

Deno.test("learn: fills become {label}/{date}/{date+N} templates; literals must pass the fill rules", () => {
  const now = Date.parse("2026-12-05T10:00:00Z");
  assertEquals(fillTemplate("keyrack-x-1", "keyrack-x-1", now), { value: "{label}", templated: true });
  assertEquals(fillTemplate("2026-12-05", "l", now), { value: "{date}", templated: true });
  assertEquals(fillTemplate("2027-01-04", "l", now), { value: "{date+30}", templated: true });
  assertEquals(fillTemplate("{date+7}", "l", now), { value: "{date+7}", templated: true });
  assertEquals(fillTemplate("ci runner", "l", now), { value: "ci runner", templated: false });
  const ref = { role: "textbox", name: "Name", selectors: [["aria/Name"], ["#n"]] };
  assertEquals(stepFor("fill", ref, { value: "{label}", label: "l" }), {
    step: {
      type: "customStep",
      name: "keystand.fill",
      parameters: { selectors: [["aria/Name"], ["#n"]], value: "{label}" },
    },
  });
  assertEquals((stepFor("fill", ref, { value: "ci", label: "l" }) as Obj).step.type, "change");
  for (
    const bad of [
      "someone" + "@" + "mail.co",
      "https://x.example.com",
      "evil.com",
      "sk-" + "fake0".repeat(6),
      "{password}",
    ]
  ) {
    assert("error" in stepFor("fill", ref, { value: bad, label: "l" }), bad);
  }
  assert("error" in stepFor("click", { selectors: [] }, { label: "l" }));
});

Deno.test("learn: buildRecipe makes a lint-clean v2 recipe from the steps and the brief's priors", async () => {
  const brief = await readJson(`${ROOT}/briefs/groq.json`);
  const doms = REG.sites.groq.domains;
  const pri = priorsFromBrief(brief, doms);
  assertEquals(pri.envVar, "GROQ_API_KEY");
  assertEquals(pri.check?.url, "https://api.groq.com/openai/v1/models");
  const st = newState("groq", doms, pri, "https://console.groq.com/keys");
  st.steps.push(
    { type: "navigate", url: "https://console.groq.com/keys" },
    { type: "click", selectors: [['aria/Create API Key[role="button"]'], ["text/Create API Key"]] },
    { type: "customStep", name: "keystand.fill", parameters: { selectors: [["aria/Display name"]], value: "{label}" } },
    { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Submit"]] } },
    { type: "customStep", name: "keystand.readKey", parameters: { prefix: "gsk_" } },
  );
  st.minted = st.keySeen = true;
  const r = buildRecipe(st, { now: Date.parse("2026-12-05T00:00:00Z") });
  assertEquals(r.steps.length, 4, "the start page navigate is dropped");
  assertEquals([r.learnedBy, r.verified.level, r.learnedAt], ["agent", "minted", "2026-12-05"]);
  assertEquals(r.envVar, "GROQ_API_KEY");
  assertEquals(r.check.url, "https://api.groq.com/openai/v1/models");
  const [errs] = lintV2(r, "groq", { registry: REG });
  assertEquals(errs.filter((e) => !e.includes("envVar")), []); // (GROQ_API_KEY is taken library-wide only)
  assertEquals(
    tidySteps([{ type: "navigate", url: "a" }, { type: "navigate", url: "b" }, { type: "click" }, {
      type: "navigate",
      url: "c",
    }], "x"),
    [{ type: "navigate", url: "b" }, { type: "click" }],
  );
});

Deno.test("heal: new selectors first, old ones kept, learnedBy agent, level canary; steps without selectors refuse", async () => {
  const r = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`)) as Obj;
  const before = JSON.stringify(r);
  const i = r.steps.findIndex((s: Obj) => s.type === "click");
  const h = healRecipe(r, i, [['aria/New key[role="button"]'], ["text/New key"]], Date.parse("2026-12-05T00:00:00Z"));
  assertEquals(h.steps[i].selectors[0], ['aria/New key[role="button"]']);
  for (const old of r.steps[i].selectors) assert(JSON.stringify(h.steps[i].selectors).includes(JSON.stringify(old)));
  assertEquals([h.learnedBy, h.verified.level], ["agent", "canary"]);
  assertEquals(JSON.stringify(r), before, "the input recipe is not modified");
  assertEquals(lintV2(h, "groq", { registry: REG })[0], []);
  const rk = r.steps.findIndex((s: Obj) => s.name === "keystand.readKey");
  if (!r.steps[rk].parameters.selectors) assertThrows(() => healRecipe(r, rk, [["aria/x"]]));
  assertThrows(() => healRecipe(r, i, [["text/someone@example.com"]]));
});

Deno.test("{scope:NAME} in v2: aria/text alternatives become an anchored, flexible textRe; lint places it", () => {
  const r: Obj = {
    format: "keystand.recipe/2",
    steps: [
      { type: "click", selectors: [["aria/{scope:org}"], ["text/{scope:org}"], ["#org"]] },
      { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create"]] } },
    ],
  };
  const [out, missing] = renderScope(r, { org: "acme-golf" });
  assertEquals(missing, []);
  assertEquals(out.steps[0].selectors, [["#org"]]);
  const re = new RegExp(`^(?:${out.steps[0].keystand.textRe})$`, "i");
  assert(re.test("Acme Golf") && re.test("acme_golf") && !re.test("Acme Dance"));
  assertEquals(renderScope(r, {})[1], ["org"]);
  assertEquals(r.steps[0].selectors.length, 3, "input untouched");
  // lint: accepted in a click's aria/text, refused in CSS, in a fill, or with a bad name
  const base = v1ToV2({
    site: "x",
    domains: ["x.dev"],
    envVar: "XSCOPE_API_KEY",
    startUrl: "https://x.dev/keys",
    steps: [{ action: "click", text: "Create", selector: null, mints: true }, { action: "readKey", prefix: "x_" }],
    learnedBy: "agent",
    verified: { level: "canary" },
  }) as Obj;
  const ok = structuredClone(base);
  ok.steps.unshift({ type: "click", selectors: [["aria/{scope:project}"], ["text/{scope:project}"]] });
  assertEquals(lintV2(ok, "x")[0], []);
  const css = structuredClone(base);
  css.steps.unshift({ type: "click", selectors: [["[title='{scope:project}']"]] });
  assert(lintV2(css, "x")[0].some((e) => e.includes("{scope:NAME} only")));
  const badName = structuredClone(base);
  badName.steps.unshift({ type: "click", selectors: [["aria/{scope:Project Name}"]] });
  assert(lintV2(badName, "x")[0].some((e) => e.includes("{scope:NAME} names")));
});

// ---------------------------------------------------------------- the helper's Phase 3 routes
async function boot(extra: Obj = {}) {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-p3-" });
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(kr, { recursive: true });
  const dev = `${home}/dev-recipes`;
  await Deno.mkdir(dev);
  const h = await startHelper({
    askKnownSites: false,
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: dev, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 2,
    jobSeconds: 10,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
    ...extra,
  });
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const base = `http://127.0.0.1:${h.port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { "X-Keyrack": "1", "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null };
  };
  const asCli = (m: string, p: string, b?: unknown) => call(m, p, b, { "X-Keyrack-Token": cli });
  // a scripted, paired fake extension
  const EXT = { Origin: "chrome-extension://fakeextensionid" };
  const token = "cd".repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  await call("POST", "/pair/request", { code, token, profile: "me@example.com", engine: 6, version: "0.2.0" }, EXT);
  await asCli("POST", "/pair/confirm", { code });
  const jobs: Obj[] = [];
  let answer: (j: Obj) => Obj | null | Promise<Obj | null> = () => ({ data: {} });
  let stop = false;
  const hdr = { "X-Keyrack": "1", "X-Keyrack-Token": token, "Content-Type": "application/json", ...EXT };
  const loop = (async () => {
    while (!stop) {
      const n = await fetch(`${base}/next`, {
        headers: { ...hdr, "X-Keyrack-Profile": "me@example.com", "X-Keyrack-Engine": "6" },
      });
      if (n.status !== 200) {
        await n.body?.cancel();
        continue;
      }
      const job = await n.json();
      jobs.push(job);
      await (await fetch(`${base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
        ?.cancel();
      const res = await answer(job);
      if (res === null) continue; // never answer (the helper times out)
      await (await fetch(`${base}/result`, {
        method: "POST",
        headers: hdr,
        body: JSON.stringify({ id: job.id, ...res }),
      }))
        .body?.cancel();
    }
  })();
  for (let i = 0; i < 50 && !h.connected().length; i++) await new Promise((r) => setTimeout(r, 50));
  return {
    h,
    kr,
    dev,
    asCli,
    jobs,
    setAnswer: (f: typeof answer) => (answer = f),
    stop: async () => {
      stop = true;
      await loop;
      await h.stop();
    },
  };
}

Deno.test({
  name: "heal: a shared (dev) recipe is never modified; the fix goes to the user's copy, which then shadows it",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      const v1 = await readJson(`${ROOT}/recipes/groq.json`);
      await Deno.writeTextFile(`${t.dev}/groq.json`, JSON.stringify(v1, null, 2));
      const devBefore = await Deno.readTextFile(`${t.dev}/groq.json`);
      const snapshot = {
        url: "https://console.groq.com/keys",
        title: "Keys",
        epoch: "ep1",
        text: '- button "New API Key" [ref=e3]',
        refs: {
          e3: {
            role: "button",
            name: "New API Key",
            selectors: [['aria/New API Key[role="button"]'], ["text/New API Key"]],
          },
        },
      };
      t.setAnswer((j) =>
        j.cmd === "canary"
          ? { data: { status: "heal", step: 0, action: "click", mint: false, steps: [], snapshot } }
          : { data: {} }
      );
      let r = await t.asCli("POST", "/heal/run", { site: "groq" });
      assertEquals([r.body.status, r.body.step], ["heal", 0], JSON.stringify(r.body));
      assertEquals(t.jobs.at(-1)!.args.heal, true, "the canary job asks the extension to heal");
      assertEquals(r.body.refs.e3, { role: "button", name: "New API Key" }, "the agent sees role+name");
      r = await t.asCli("POST", "/heal/apply", { site: "groq", ref: "e9" });
      assertEquals(r.status, 409);
      r = await t.asCli("POST", "/heal/apply", { site: "groq", ref: "e3", epoch: "ep1" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.from, "dev");
      assertEquals(await Deno.readTextFile(`${t.dev}/groq.json`), devBefore, "the shared recipe is untouched");
      const mine = await readJson(`${t.kr}/recipes/groq.json`);
      assertEquals(mine.format, "keystand.recipe/2");
      assertEquals(mine.steps[0].selectors[0], ['aria/New API Key[role="button"]']);
      r = await t.asCli("POST", "/heal/apply", { site: "groq", ref: "e3" });
      assertEquals(r.status, 409, "the request is used up");
      // no heal past a mint: a "heal" answer for a step after the mint never reaches the agent as a fix target
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "heal apply: a plain step before the mint is never pointed at a create-key control (nothing saved)",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      const v1 = await readJson(`${ROOT}/recipes/groq.json`);
      v1.steps.unshift({ action: "click", selector: null, text: "API Keys" });
      await Deno.writeTextFile(`${t.dev}/groq.json`, JSON.stringify(v1, null, 2));
      const snapshot = {
        url: "https://console.groq.com/keys",
        title: "Keys",
        epoch: "ep2",
        text: '- button "Create API Key" [ref=e4]\n- link "API keys" [ref=e5]',
        refs: {
          e4: {
            role: "button",
            name: "Create API Key",
            selectors: [['aria/Create API Key[role="button"]'], ["text/Create API Key"]],
          },
          e5: { role: "link", name: "API keys", selectors: [['aria/API keys[role="link"]'], ["text/API keys"]] },
        },
      };
      t.setAnswer((j) =>
        j.cmd === "canary"
          ? { data: { status: "heal", step: 0, action: "click", mint: false, steps: [], snapshot } }
          : { data: {} }
      );
      let r = await t.asCli("POST", "/heal/run", { site: "groq" });
      assertEquals([r.body.status, r.body.step], ["heal", 0], JSON.stringify(r.body));
      r = await t.asCli("POST", "/heal/apply", { site: "groq", ref: "e4", epoch: "ep2" });
      assertEquals([r.status, r.body.kind], [403, "learn-refused"], JSON.stringify(r.body));
      assert(String(r.body.error).includes("create click"), r.body.error);
      let saved = true;
      try {
        await Deno.stat(`${t.kr}/recipes/groq.json`);
      } catch {
        saved = false;
      }
      assert(!saved, "nothing saved");
      r = await t.asCli("POST", "/heal/apply", { site: "groq", ref: "e5", epoch: "ep2" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "approvals: no click in the popup in time = denied; revoke asks the popup and never revokes on its own",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      await Deno.writeTextFile(
        `${t.kr}/ledger.json`,
        JSON.stringify([
          {
            v: 2,
            id: "c3d4e5f6a1b2",
            site: "groq",
            label: "ci",
            status: "active",
            hint: "gsk_…",
            sha256: "2".repeat(64),
            pointers: [],
          },
          {
            v: 2,
            id: "c3d4aaaabbbb",
            site: "groq",
            label: "old",
            status: "revoked",
            hint: "gsk_…",
            sha256: "3".repeat(64),
            pointers: [],
          },
        ]),
      );
      t.setAnswer((j) => (j.cmd === "approve" ? null : { data: {} })); // the human never clicks
      let r = await t.asCli("POST", "/revoke", { key: "ci", confirm: "revoke ci" });
      assertEquals([r.body.schema, r.body.status, r.body.reason], [
        "keyrack.result/1",
        "needs_human",
        "approval_timeout",
      ]);
      assertEquals(t.jobs.at(-1)!.cmd, "approve");
      assertEquals(t.jobs.at(-1)!.args.kind, "revoke");
      t.setAnswer((j) => (j.cmd === "approve" ? { data: { approved: false, why: "denied" } } : { data: {} }));
      r = await t.asCli("POST", "/revoke", { key: "ci", confirm: "revoke ci" });
      assertEquals(r.body.reason, "denied");
      t.setAnswer((j) => (j.cmd === "approve" ? { data: { approved: true } } : { data: {} }));
      r = await t.asCli("POST", "/revoke", { key: "ci", confirm: "revoke ci" });
      // Phase 4: approved, then the decision table. Since 2026-12-18 a made key with no pinned row passes the gate (its row
      // is chosen by similarity in the page); this recipe has no revoke here, so the job is never built and nothing is sent
      assertEquals([r.body.status, r.body.reason, r.body.key_id], ["error", "no_row_identity", "c3d4e5f6a1b2"]);
      assert(!t.jobs.some((j) => j.cmd === "revoke"), "no revoke job without a revoke recipe");
      // G12/G13 shapes: ambiguous prefix, already revoked, wrong confirm, unknown
      r = await t.asCli("POST", "/revoke", { key: "c3d4", confirm: "revoke c3d4" });
      assertEquals([r.body.status, r.body.reason, r.body.candidates.length], ["needs_human", "ambiguous", 2]);
      r = await t.asCli("POST", "/revoke", { key: "old", confirm: "revoke old" });
      assertEquals([r.body.status, r.body.already], ["ok", true]);
      r = await t.asCli("POST", "/revoke", { key: "ci", confirm: "yes" });
      assertEquals(r.body.reason, "needs_confirmation");
      r = await t.asCli("POST", "/revoke", { key: "nope", confirm: "revoke nope" });
      assertEquals([r.body.status, r.body.reason], ["error", "not_found"]);
      // check resolves one key too (G13)
      r = await t.asCli("POST", "/check", { id: "c3d4" });
      assertEquals([r.body.status, r.body.candidates.length], ["needs_human", 2]);
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name:
    "learn over the helper: steps only from the last snapshot's refs; checkStep can refuse; WebMCP only with the flag",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      const refs = {
        // opener: it opens the create dialog (aria-haspopup), so a plain click passes the mint gate
        e1: {
          role: "button",
          name: "Create API key",
          selectors: [['aria/Create API key[role="button"]'], ["#c"]],
          opener: true,
        },
        e2: { role: "textbox", name: "Name", selectors: [["aria/Name"], ["#n"]] },
      };
      t.setAnswer((j) => {
        if (j.cmd === "snapshot") {
          return { data: { status: "ok", url: "https://app.mockdash.dev/keys", epoch: "x1", text: "", refs } };
        }
        if (j.cmd === "open") return { data: { status: "ok", url: j.args.url, title: "Keys" } };
        if (j.cmd === "click" || j.cmd === "fill") {
          return { data: { status: "ok", url: "https://app.mockdash.dev/keys", field: "text" } };
        }
        return { data: {} };
      });
      let r = await t.asCli("POST", "/learn/start", { site: "mockdash", startUrl: "https://app.mockdash.dev/keys" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      r = await t.asCli("POST", "/drive/click", { ref: "e1" });
      assertEquals(r.body.learn.recorded, false, "no snapshot yet: not recorded");
      Deno.env.delete("KEYRACK_WEBMCP");
      await t.asCli("POST", "/drive/snapshot", {});
      assertEquals(t.jobs.at(-1)!.args.webmcp, undefined, "WebMCP is off by default");
      r = await t.asCli("POST", "/drive/click", { ref: "e1" });
      assertEquals(r.body.learn.recorded, true);
      await t.asCli("POST", "/drive/snapshot", {});
      installHooks({ checkStep: (s) => (s.type === "customStep" ? "refused by the injection check" : null) });
      try {
        r = await t.asCli("POST", "/drive/fill", { ref: "e2", value: "{label}" });
        assertEquals([r.body.learn.recorded, r.body.learn.why], [false, "refused by the injection check"]);
      } finally {
        resetHooks();
      }
      r = await t.asCli("GET", "/learn");
      assertEquals(r.body.steps.map((s: Obj) => s.type), ["navigate", "click"]); // the opened start page, then the click
      r = await t.asCli("POST", "/learn/finish", {});
      assertEquals(r.status, 409, "no mint step");
      r = await t.asCli("POST", "/webmcp/mint", { tool: "create_api_key" });
      assertEquals(r.status, 404, "WebMCP off");
      Deno.env.set("KEYRACK_WEBMCP", "1");
      try {
        await t.asCli("POST", "/drive/snapshot", {});
        assertEquals(t.jobs.at(-1)!.args.webmcp, true);
        t.setAnswer((j) => (j.cmd === "approve" ? null : { data: {} }));
        r = await t.asCli("POST", "/webmcp/mint", { tool: "create_api_key" });
        assertEquals(r.status, 403, "needs the popup approval");
      } finally {
        Deno.env.delete("KEYRACK_WEBMCP");
      }
      assert(!(await Deno.readTextFile(`${t.kr}/learn/mockdash.json`)).includes("fake0"));
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "revoke: the helper never trusts a claimed human (driver/typed in the body); only a popup click consents",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      // a key Keyrack didn't make, linked to its row: a human must consent (§3.4)
      await Deno.writeTextFile(
        `${t.kr}/ledger.json`,
        JSON.stringify([{
          v: 2,
          id: "c3d4e5f6a1b2",
          site: "groq",
          label: "staging",
          siteLabel: "staging",
          status: "active",
          hint: "gsk_…",
          sha256: "2".repeat(64),
          source: "import",
          origin: "imported",
          owner: "yours",
          siteRecord: { confidence: "strong", siteKeyId: "key_1", rowBy: "siteKeyId" },
          pointers: [],
        }]),
      );
      t.setAnswer((j) => (j.cmd === "approve" ? { data: { approved: false, why: "denied" } } : { data: {} }));
      const spoof = { id: "c3d4e5f6a1b2", yes: true, driver: "human", typed: "staging" };
      let r = await t.asCli("POST", "/p4/revoke", spoof);
      assertEquals([r.body.status, r.body.reason], ["needs_human", "denied"], JSON.stringify(r.body));
      assert(t.jobs.some((j) => j.cmd === "approve"), "the popup was asked");
      assert(!t.jobs.some((j) => j.cmd === "revoke"), "a claimed human revokes nothing");
      // no extension answer at all: still nothing
      t.setAnswer((j) => (j.cmd === "approve" ? null : { data: {} }));
      r = await t.asCli("POST", "/p4/revoke", { ...spoof, approve: false });
      assertEquals(r.body.status, "needs_human");
      assert(!t.jobs.some((j) => j.cmd === "revoke"));
      // the click is what consents: approved -> past the gate (this test recipe has no revoke steps, so it stops at
      // the row-scoped revoke's own check, not at consent)
      t.setAnswer((j) => (j.cmd === "approve" ? { data: { approved: true } } : { data: { revoked: true } }));
      r = await t.asCli("POST", "/p4/revoke", { id: "c3d4e5f6a1b2", yes: true });
      assertEquals(r.body.reason, "no_row_identity", JSON.stringify(r.body));
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name:
    "revoke_approval (docs/settings.md): trusted_own skips the popup only for keys Keystand made; trusted for any; " +
    "the row checks still run; the approval goes in the key's history",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      const base = {
        v: 2,
        site: "groq",
        status: "active",
        hint: "gsk_…",
        owner: "yours",
        pointers: [],
      };
      const theirs = { // a key Keystand didn't make, linked to its row
        ...base,
        id: "c3d4e5f6a1b2",
        label: "staging",
        siteLabel: "staging",
        sha256: "2".repeat(64),
        source: "import",
        origin: "imported",
        siteRecord: { confidence: "strong", siteKeyId: "key_1", rowBy: "siteKeyId" },
      };
      const ours = { // a key Keystand made (managed), whose revoke would break something: needs consent
        ...base,
        id: "a1b2c3d4e5f6",
        label: "made-here",
        sha256: "3".repeat(64),
        source: "extension",
        origin: "created",
        siteRecord: { confidence: "certain", siteKeyId: "key_2", rowBy: "siteKeyId" },
      };
      await Deno.writeTextFile(`${t.kr}/ledger.json`, JSON.stringify([theirs, ours]));
      const cfg = (d: Obj) => Deno.writeTextFile(`${t.kr}/config.json`, JSON.stringify({ version: 1, policy: d }));
      const asked = () => t.jobs.filter((j) => j.cmd === "approve").length;
      t.setAnswer((j) => (j.cmd === "approve" ? { data: { approved: false, why: "denied" } } : { data: {} }));
      const breaks = ["github-actions:GROQ_API_KEY"];
      // popup (the default): both ask
      let r = await t.asCli("POST", "/p4/revoke", { id: ours.id, yes: true, breaks });
      assertEquals([r.body.status, r.body.reason, asked()], ["needs_human", "denied", 1], JSON.stringify(r.body));
      // trusted_own: our key goes past consent without a popup (then the row-scoped revoke's own checks apply)
      await cfg({ revoke_approval: "trusted_own" });
      r = await t.asCli("POST", "/p4/revoke", { id: ours.id, yes: true, breaks });
      assertEquals(asked(), 1, "no popup for a key Keystand made");
      assert(r.body.reason !== "denied" && r.body.need !== "approval", JSON.stringify(r.body));
      let led = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
      assert(
        led.find((x: Obj) => x.id === ours.id).history.some((h: Obj) =>
          h.event === "revoke approved by setting" && h.detail === "(trusted_own)"
        ),
      );
      // ...but a key Keystand didn't make still asks
      r = await t.asCli("POST", "/p4/revoke", { id: theirs.id, yes: true });
      assertEquals([r.body.reason, asked()], ["denied", 2], JSON.stringify(r.body));
      // trusted: that one too; the row identity is still required (no revoke steps here -> no_row_identity)
      await cfg({ revoke_approval: "trusted" });
      r = await t.asCli("POST", "/p4/revoke", { id: theirs.id, yes: true });
      assertEquals([r.body.reason, asked()], ["no_row_identity", 2], JSON.stringify(r.body));
      assert(!t.jobs.some((j) => j.cmd === "revoke"), "nothing revoked without a row identity");
      led = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
      assert(
        led.find((x: Obj) => x.id === theirs.id).history.some((h: Obj) => h.event === "revoke approved by setting"),
      );
      // a project can only tighten
      const proj = await Deno.makeTempDir();
      allowTestRoots(proj);
      await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ policy: { revoke_approval: "popup" } }));
      r = await t.asCli("POST", "/p4/revoke", { id: theirs.id, yes: true, cwd: proj });
      assertEquals([r.body.reason, asked()], ["denied", 3], JSON.stringify(r.body));
    } finally {
      await t.stop();
    }
  },
});
