// Bookkeeping after the key's fate is decided (history events, facts, sites.json) never changes the reported result: a get
// that minted and delivered said "internal error" because the Playwright runner's "account" event wasn't a ledger event,
// and an agent that believes that mints a second key. Placeholder keys; no browser, 8798 or ~/.keystand.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { fakeTest } from "./_fakes.ts";
import * as facts from "../../src/core/facts.ts";
import { history } from "../../src/core/signin.ts";
import { signinEvents } from "../../src/helper/pwjob.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { Flow } from "../../src/helper/flow.ts";
import { flowFor, getRoute, revokeWith } from "../../src/helper/phase4.ts";
import { startHelper } from "../../src/helper/server.ts";

allowTestRoots();
type Obj = Record<string, any>;
const UUID = "11111111-2222-4333-8444-555555555555";
const KEY = "fakeA0fakeA0fakeA0fa";

Deno.test("every event a run's sign-in history can produce is a ledger event, and survives a history line", () => {
  for (const how of ["signed_up", "signed_in", "session", "unknown"]) {
    const hist = history(signinEvents({ account: how }).signin, "example", ["example.com"]);
    assertEquals(hist.length, 1);
    const e: Obj = {};
    for (const [k, d] of hist) facts.event(e, "laptop", k, d);
    assertEquals(facts.eventsFromLines(facts.historyLines(e)).map((x) => [x.event, x.detail]), hist);
  }
});

async function setup(home: string, newRows?: Obj[]) {
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`)),
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
  });
  const P = "tester@example.com";
  (h as any).route = () => Promise.resolve({ target: P, error: null });
  h.engines.set(P, ENGINE);
  h.workers.set(P, Date.now());
  (h as any).dispatch = (cmd: string) =>
    Promise.resolve(
      cmd === "approve"
        ? { data: { approved: true } }
        : cmd === "revoke"
        ? { data: { revoked: true, display: null } }
        : {
          key: KEY,
          account: "me@example.com",
          newRows: newRows ?? [{
            display: null,
            text: "key Revoke",
            ids: [`href=/account/keys/${UUID}/`, `hrefId=${UUID}`],
            textIds: [],
          }],
          sawBefore: true,
          rowDisplays: [],
          listUrl: "https://cloud.maptiler.com/account/keys/",
          signin: [{ event: "account", how: "signed_up" }],
        },
    );
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
  const get = () => getRoute(h, { site: "maptiler", env: `${proj}/.env`, cwd: proj, label: "keystand-x" });
  const rows = async () => {
    const fl = await flowFor(kr);
    try {
      return await fl.ledger.load();
    } finally {
      (fl.ledger.inner as any).close?.();
    }
  };
  return { h, kr, proj, get, rows };
}

/** Every history write and every sites.json write fails, as a bug or a full disk would make them. */
async function withBrokenBookkeeping(h: any, run: () => Promise<void>) {
  const add = Flow.prototype.addEvent, err = console.error;
  Flow.prototype.addEvent = () => Promise.reject(new Error("unknown event 'boom'"));
  h.learnSite = () => Promise.reject(new Error("sites.json is broken"));
  console.error = () => {};
  try {
    await run();
  } finally {
    Flow.prototype.addEvent = add;
    delete h.learnSite;
    console.error = err;
  }
}

fakeTest("get: a sign-up the run reports is recorded in the new key's history", async (f) => {
  const s = await setup(f.home);
  try {
    const [code, body] = await s.get();
    assertEquals(code, 200, JSON.stringify(body));
    assertEquals(body.ok, true);
    const e = (await s.rows())[0];
    assert(e.history.some((x: Obj) => x.event === "account" && x.detail === "signed up (new account)"));
  } finally {
    await s.h.stop();
  }
});

fakeTest("get: bookkeeping that fails after mint and delivery doesn't turn the result into an error", async (f) => {
  const s = await setup(f.home);
  try {
    let out: any = null;
    await withBrokenBookkeeping(s.h, async () => {
      out = await s.get();
    });
    const [code, body] = out;
    assertEquals(code, 200, JSON.stringify(body));
    assertEquals(body.ok, true, JSON.stringify(body));
    assertEquals(body.result.action, "minted");
    assert(!JSON.stringify(body).includes(KEY));
    assert((await Deno.readTextFile(`${s.proj}/.env`)).includes(KEY), "delivered");
    assertEquals((await s.rows()).map((e: Obj) => e.status), ["active"]);
  } finally {
    await s.h.stop();
  }
});

fakeTest(
  "revoke: bookkeeping that fails after the site revoked the key still cleans up and says revoked",
  async (f) => {
    const s = await setup(f.home);
    try {
      await s.get();
      const id = (await s.rows())[0].id;
      let out: any = null;
      await withBrokenBookkeeping(s.h, async () => {
        out = await revokeWith(s.h, { id, driver: "agent", cwd: s.proj }, true);
      });
      const [code, body] = out;
      assertEquals(code, 200, JSON.stringify(body));
      assertEquals(body.action, "revoked", JSON.stringify(body));
      const e = (await s.rows())[0];
      assertEquals(e.status, "revoked");
    } finally {
      await s.h.stop();
    }
  },
);

// rotate's history writes between the mint and the deliveries go through refreshFacts
fakeTest("rotate, deliver, cleanup: refreshFacts never throws for a history event that can't be written", async (f) => {
  const s = await setup(f.home);
  const fl = await flowFor(s.kr);
  try {
    await s.get();
    const id = (await s.rows())[0].id;
    await withBrokenBookkeeping(s.h, async () => {
      await fl.refreshFacts(id, { event: "rotated" });
    });
    const get = fl.ledger.get;
    fl.ledger.get = () => Promise.reject(new Error("anything else"));
    const err = console.error;
    console.error = () => {};
    try {
      assertEquals(await fl.refreshFacts(id), [[], []]);
    } finally {
      fl.ledger.get = get;
      console.error = err;
    }
  } finally {
    (fl.ledger.inner as any).close?.();
    await s.h.stop();
  }
});

// An account's first key drawn twice at once: its row, and a widget that shows the only key (Tavily's MCP picker).
const MASK = "•".repeat(8) + KEY.slice(-4);
const drawn = (text: string) => ({ display: MASK, text, ids: [], textIds: [] });
for (
  const [what, texts, pinned] of [
    ["its row and a widget without our name: the row is pinned by our name", [
      "keystand-x 0 " + MASK,
      "Remote MCP API key " + MASK,
    ], true],
    ["two rows that both show our name are not pinned", ["keystand-x 0 " + MASK, "API key keystand-x " + MASK], false],
    [
      "two rows of which neither shows our name are not pinned",
      ["prod 0 " + MASK, "Remote MCP API key " + MASK],
      false,
    ],
    ["a longer name is not our name", ["keystand-x-2 0 " + MASK, "Remote MCP API key " + MASK], false],
  ] as const
) {
  fakeTest(`get: a new mask on the page twice, ${what}`, async (f) => {
    const s = await setup(f.home, texts.map(drawn));
    try {
      const [code, body] = await s.get();
      assertEquals(code, 200, JSON.stringify(body));
      const e = (await s.rows())[0];
      if (pinned) {
        assertEquals(e.siteRecord?.rowBy, "rowText");
        assertEquals(e.siteRecord?.rowMatch, "keystand-x");
        assertEquals(e.siteRecord?.display, MASK);
        assertEquals(e.siteRecord?.siteKeyId ?? null, null);
      } else assertEquals(e.siteRecord ?? null, null);
    } finally {
      await s.h.stop();
    }
  });
}

fakeTest("get: a new row whose mask pins nothing is left unpinned, so the name-alone revoke can apply", async (f) => {
  const row = { display: "fakeA0**************fa", text: "keystand-x me@example.com Revoke", ids: [], textIds: [] };
  const s = await setup(f.home, [row]);
  try {
    const [code, body] = await s.get();
    assertEquals(code, 200, JSON.stringify(body));
    const e = (await s.rows())[0];
    // a "certain" record with no siteKeyId and no rowBy would hide the key from nameAlonePin
    assert(!e.siteRecord?.confidence || e.siteRecord.siteKeyId || e.siteRecord.rowBy, JSON.stringify(e.siteRecord));
    assert(!e.row || e.siteRecord, "no EXACT grade without a pin");
  } finally {
    await s.h.stop();
  }
});
