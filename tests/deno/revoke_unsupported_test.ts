// revoke.unsupported (docs/recipes.md "A site that cannot delete its keys"): lint rules, and a revoke that answers with
// the recipe's sentence before any approval, job, browser or store. Fakes only; no browser, no real ~/.keystand.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { fakeTest } from "./_fakes.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { closeFlow, flowFor, revokeRoute } from "../../src/helper/phase4.ts";
import { revokeJobArgs, revokeUnsupportedOf } from "../../src/helper/sitekeys.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { listJson, listText } from "../../src/core/ledger.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]);
type Obj = Record<string, any>;
const A = "alice@example.com";
const SENTENCE = "Mockdash API keys can only be expired in the dashboard, not deleted.";
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const RECIPE = (revoke: Obj | null = { unsupported: SENTENCE }): Obj => ({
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

// ---------------------------------------------------------------- lint
const revokeErrs = (revoke: unknown, extra: Obj = {}) =>
  lintV1({ ...RECIPE(), revoke, ...extra }, "mockdash")[0].filter((e) => e.includes("revoke"));

Deno.test("lint: revoke.unsupported alone, one short sentence, is accepted (level key)", () => {
  assertEquals(revokeErrs({ unsupported: SENTENCE }), []);
  assertEquals(lintV1(RECIPE(), "mockdash")[0], []);
});

Deno.test("lint: revoke.unsupported with any other revoke field is refused", () => {
  for (
    const other of [{ rowButton: "Delete" }, { rowButtonSelector: "button.x" }, { confirmButton: "Yes" }, {
      mode: "page",
    }]
  ) {
    const errs = revokeErrs({ unsupported: SENTENCE, ...other });
    assert(errs.some((e) => e.includes("stands alone")), JSON.stringify([other, errs]));
  }
  assert(revokeErrs({ unsupported: SENTENCE, rowButton: null }).some((e) => e.includes("stands alone")));
});

Deno.test("lint: revoke.unsupported must be a real short sentence without a URL", () => {
  for (
    const bad of [
      "",
      "   ",
      null,
      5,
      ["x"],
      `${"a".repeat(200)}.`,
      "Two. Sentences.",
      "Line\nbreak.",
      " padded.",
      "See https://x.com/k",
      "See www.x.com now",
    ]
  ) {
    assert(revokeErrs({ unsupported: bad }).some((e) => e.startsWith("revoke.unsupported")), JSON.stringify(bad));
  }
  assertEquals(revokeErrs({ unsupported: "Keys here only expire." }), []);
});

Deno.test("lint: a recipe with revoke.unsupported never claims start-to-revoke or lifecycle", () => {
  for (const level of ["start-to-revoke", "lifecycle"]) {
    const errs = lintV1({ ...RECIPE(), verified: { level, at: "2026-12-05T00:00:00Z" } }, "mockdash")[0];
    assert(errs.some((e) => e.includes("at most key")), `${level}: ${JSON.stringify(errs)}`);
  }
});

Deno.test("revokeUnsupportedOf: only a sentence that passes lint; no job is ever built", () => {
  assertEquals(revokeUnsupportedOf(RECIPE()), SENTENCE);
  assertEquals(revokeUnsupportedOf(RECIPE({ rowButton: "Delete" })), null);
  assertEquals(revokeUnsupportedOf(RECIPE({ unsupported: "See https://x.com" })), null);
  assertEquals(revokeUnsupportedOf(null), null);
  const [args, need, prob] = revokeJobArgs({
    id: "a",
    site: "mockdash",
    siteRecord: { confidence: "certain", siteKeyId: "k1" },
  }, RECIPE());
  assertEquals([args, need], [null, null]);
  assert(prob!.includes("cannot be revoked"), prob!);
});

// ---------------------------------------------------------------- the helper, in process
async function rig(home: string, recipe: Obj) {
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/recipes/mockdash.json`, JSON.stringify(recipe));
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ version: 1, policy: { revoke_approval: "trusted" } }));
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: null, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
  });
  h.engines.set(A, 9);
  h.workers.set(A, Date.now());
  const sent: { cmd: string; args: Obj }[] = [];
  (h as any).dispatch = (cmd: string, args: Obj) => {
    sent.push({ cmd, args: structuredClone(args) });
    return Promise.resolve({ data: { revoked: true, approved: true } });
  };
  const key: Obj = {
    v: 2,
    id: "c0c0c0c0c0c0",
    site: "mockdash",
    account: null,
    status: "active",
    origin: "created",
    valueKnown: true,
    sha256: "a".repeat(64),
    owner: "yours",
    label: "ci_key",
    hint: "mk_ab••••yz",
    pointers: [{ store: "env", name: "MOCKDASH_API_KEY", loc: "x" }],
    pending: [],
    siteRecord: { display: "mk_ab••••yz", siteKeyId: "key_9", confidence: "certain", rowBy: "siteKeyId" },
  };
  const fl = await flowFor(kr);
  try {
    await fl.ledger.edit((es) => {
      es.push(key);
    });
  } finally {
    closeFlow(fl);
  }
  return { h, kr, sent };
}
const ledgerOf = async (kr: string) => {
  const fl = await flowFor(kr);
  try {
    return await fl.ledger.load();
  } finally {
    closeFlow(fl);
  }
};

fakeTest(
  "helper: revoke of a key whose recipe says unsupported answers with the sentence and changes nothing",
  async (f) => {
    const t = await rig(f.home, RECIPE());
    try {
      const before = JSON.parse(JSON.stringify((await ledgerOf(t.kr))[0]));
      const [code, body] = await revokeRoute(t.h, { id: "c0c0c0c0c0c0", yes: true });
      assertEquals(code, 200);
      assertEquals([body.status, body.exit, body.reason, body.message], [
        "needs_human",
        2,
        "revoke_unsupported",
        SENTENCE,
      ]);
      assertEquals(body.notes, [SENTENCE]);
      assertEquals(body.error, null);
      assertEquals(body.human, null);
      assertEquals(t.sent, [], "no job, no approval card, nothing sent to a browser");
      const after = (await ledgerOf(t.kr))[0];
      assertEquals(after.revokeUnsupported, SENTENCE, "the only change is the note list shows");
      delete after.revokeUnsupported;
      assertEquals(after, before, "the row, its status and its store pointers are as they were");
      // asking again (even after the stamp) answers the same and still changes nothing
      const [, again] = await revokeRoute(t.h, { id: "c0c0c0c0c0c0", yes: true });
      assertEquals(again.reason, "revoke_unsupported");
      assertEquals(t.sent, []);
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest("helper: check still works and marks the key; list says it cannot be revoked here", async (f) => {
  const t = await rig(f.home, RECIPE());
  try {
    const rows = await t.h.check(null);
    assertEquals(rows.length, 1);
    assertEquals([rows[0].key_id, rows[0].revoke, rows[0].revokeNote], ["c0c0c0c0c0c0", "unsupported", SENTENCE]);
    assert(["valid", "invalid", "unknown"].includes(rows[0].validity));
    const entries = await ledgerOf(t.kr);
    assertEquals(entries[0].status, "active", "not shown as a leftover");
    assertEquals(entries[0].revokeUnsupported, SENTENCE);
    assert(listText(entries, false).join("\n").includes("[cannot be revoked here]"));
    const k = listJson(entries).keys[0];
    assertEquals([k.revoke, k.revokeNote], ["unsupported", SENTENCE]);
  } finally {
    await t.h.stop();
  }
});

fakeTest("helper: a recipe that can revoke is unaffected (no note, normal path)", async (f) => {
  const t = await rig(f.home, RECIPE({ rowButton: "Revoke" }));
  try {
    const rows = await t.h.check(null);
    assertEquals(rows[0].revoke, undefined);
    const [, body] = await revokeRoute(t.h, { id: "c0c0c0c0c0c0", yes: true });
    assert(body.reason !== "revoke_unsupported", JSON.stringify(body));
    assertEquals((await ledgerOf(t.kr))[0].revokeUnsupported, undefined);
  } finally {
    await t.h.stop();
  }
});

fakeTest(
  "helper: an api-kind recipe with no row control is needs_human before any browser step, ledger notes it",
  async (f) => {
    const t = await rig(f.home, {
      ...RECIPE({ note: "self-expires" }),
      kind: "api",
      steps: [],
      apiSteps: [{
        action: "post",
        url: "https://api.mockdash.dev/v1/identity",
        body: { name: "{label}" },
        capture: "token",
        prefix: "mk_",
      }],
    });
    try {
      const [, body] = await revokeRoute(t.h, { id: "c0c0c0c0c0c0", yes: true });
      assertEquals([body.status, body.reason, body.message], [
        "needs_human",
        "revoke_unsupported",
        "no site-side delete: this key is an API identity that expires",
      ]);
      assertEquals(t.sent, [], "nothing dispatched to a browser");
      const e = (await ledgerOf(t.kr))[0];
      assertEquals([e.status, e.pointers.length], ["active", 1], "the stores are kept for a key that is not revoked");
      assertEquals(e.revokeUnsupported, body.message);
    } finally {
      await t.h.stop();
    }
  },
);
