// `revoke.method: "auto"` and the helper: on the Keystand extension (no Playwright browser) the revoke answers
// needs_human before any job; nothing is sent to a browser and the ledger row is untouched. Fakes only.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { fakeTest } from "./_fakes.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { closeFlow, flowFor, revokeRoute } from "../../src/helper/phase4.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]);
type Obj = Record<string, any>;
const A = "alice@example.com";
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const RECIPE = (revoke: Obj | null = { method: "auto" }): Obj => ({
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

for (const engine of [9, 15, 18]) {
  fakeTest(
    `helper: method auto to an extension below engine 19 (here ${engine}) is told to update; nothing is sent`,
    async (f) => {
      const t = await rig(f.home, RECIPE());
      try {
        t.h.engines.set(A, engine);
        const before = JSON.parse(JSON.stringify((await ledgerOf(t.kr))[0]));
        const [code, body] = await revokeRoute(t.h, { id: "c0c0c0c0c0c0", yes: true });
        assert(code !== 200 || body.status !== "ok", JSON.stringify(body));
        assert(
          new RegExp(
            `needs Keystand engine 19, but the Keystand extension in .* has engine ${engine}: update the Keystand extension`,
          ).test(
            JSON.stringify(body),
          ),
          JSON.stringify(body),
        );
        assertEquals(t.sent.filter((s) => s.cmd === "revoke"), [], "no revoke job reaches the extension");
        const after = (await ledgerOf(t.kr))[0];
        assertEquals([after.status, after.pointers], [before.status, before.pointers]);
      } finally {
        await t.h.stop();
      }
    },
  );
}

fakeTest(
  "helper: method auto goes to an engine-19 extension as a job with method auto and no named control",
  async (f) => {
    const t = await rig(f.home, RECIPE());
    try {
      t.h.engines.set(A, 19);
      await revokeRoute(t.h, { id: "c0c0c0c0c0c0", yes: true });
      const jobs = t.sent.filter((s) => s.cmd === "revoke");
      assertEquals(jobs.length, 1, JSON.stringify(t.sent));
      assertEquals(jobs[0].args.method, "auto");
      assertEquals(jobs[0].args.rowButton ?? null, null);
    } finally {
      await t.h.stop();
    }
  },
);
