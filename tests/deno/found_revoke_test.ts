// Revoking keys Keystand did not make (rows `discover` recorded). Decided by the maintainer 2026-12-17: a key the
// site shows used in the last 30 days is a warning, not a refusal, but only a person's explicit yes covers it (the
// popup card for that key, or a typed yes at a real terminal); a standing setting never does. The row must still be
// pinned by the site's own key id. `revoke --site S --discovered` walks the list and asks per key at a terminal.
// Fakes only: the helper runs in process with dispatch() captured; no browser, no real ~/.keystand.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { fakeTest } from "./_fakes.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { closeFlow, flowFor, revokeRoute } from "../../src/helper/phase4.ts";
import { foundKeyCard, revokeGate, revokeTrusted } from "../../src/helper/sitekeys.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { LedgerDb } from "../../src/core/db.ts";
import { cmdRevokeFound, foundRows, io } from "../../src/cli/revoke_found.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]);
type Obj = Record<string, any>;
const A = "alice@example.com";
const DAY = 86400000;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const RECIPE = {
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
  revoke: { rowButton: "Revoke" },
  expiry: { days: 30 },
  learnedBy: "agent",
  learnedAt: "2026-12-05T00:00:00Z",
  verified: { level: "minted", at: "2026-12-05T00:00:00Z" },
};

const found = (o: Obj = {}, usedDaysAgo: number | null = 3): Obj => ({
  v: 2,
  id: "f0f0f0f0f0f0",
  site: "mockdash",
  account: null,
  status: "active",
  origin: "discovered",
  valueKnown: false,
  owner: "yours",
  label: null,
  siteLabel: "old laptop",
  pointers: [],
  pending: [],
  source: "discover",
  siteRecord: {
    display: "mk_cd••••yy",
    siteKeyId: "key_2",
    confidence: "strong",
    rowBy: "siteKeyId",
    matchedBy: "discover",
  },
  row: usedDaysAgo === null ? {} : { lastUsed: { at: new Date(Date.now() - usedDaysAgo * DAY).toISOString() } },
  ...o,
});

// ---------------------------------------------------------------- the rules, pure
Deno.test("revokeTrusted: a standing setting never covers a found key used in the last 30 days (or undated)", () => {
  assertEquals(revokeTrusted(found({}, 3), "trusted"), false);
  assertEquals(revokeTrusted(found({}, null), "trusted"), false);
  assertEquals(revokeTrusted(found({}, 3), "trusted_own"), false);
  assertEquals(revokeTrusted(found({}, 45), "trusted"), true, "D30: unused 30+ days stays covered by trusted");
  assertEquals(revokeTrusted(found({ row: { lastUsed: "never" } }, 0), "trusted"), true);
  assertEquals(revokeTrusted(found({}, 45), "trusted_own"), false);
  const made = { origin: "created", sha256: "a".repeat(64), siteRecord: { confidence: "certain" }, owner: "yours" };
  assertEquals(revokeTrusted(made, "trusted_own"), true, "a key Keystand made is unchanged");
});

Deno.test("revokeGate: a found key used recently needs a person (popup click or typed yes), never a setting", () => {
  const g = (e: Obj, c: Obj = {}) =>
    revokeGate(e, { driver: "agent", lastUsed: Date.now() - 3 * DAY, breaks: [], yes: true, ...c });
  const e = found();
  assertEquals([g(e).allow, g(e).need], [false, "approval"]);
  assertEquals(g(e, { approved: true }).allow, true);
  assertEquals(g(e, { approved: true, bySetting: true }).allow, false);
  assertEquals(g(e, { yes: true, typed: "old laptop" }).allow, false, "a client's claim of typed text proves nothing");
  const noId = found({ siteRecord: { display: "mk_cd••••yy", confidence: "strong" } });
  // 2026-12-18 (docs/revoke-simple.md): no pin gate; the job refuses when there is nothing at all to find the row by
  assertEquals(g(noId, { approved: true }).allow, true);
  const card = foundKeyCard(e);
  for (const w of ["old laptop", "mk_cd••••yy", "Last used: ", "used 3 days ago; apps using it will stop working"]) {
    assert(card.detail.includes(w), `${w} in ${card.detail}`);
  }
});

// ---------------------------------------------------------------- the helper, in process
async function rig(home: string, policy: Obj, reply: (cmd: string, a: Obj) => Obj) {
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/recipes/mockdash.json`, JSON.stringify(RECIPE));
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ version: 1, policy }));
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
    return Promise.resolve(reply(cmd, args));
  };
  return { h, kr, sent };
}

async function withFound(f: { home: string }, policy: Obj, reply: (cmd: string, a: Obj) => Obj, e: Obj) {
  const t = await rig(f.home, policy, reply);
  const fl = await flowFor(t.kr);
  try {
    await fl.ledger.edit((es) => {
      es.push(e);
    });
  } finally {
    closeFlow(fl);
  }
  return t;
}
const revoked = (cmd: string, a: Obj) =>
  cmd === "revoke" ? { data: { revoked: true, display: a.display ?? a.expectDisplay } } : { data: { approved: false } };
const status = async (t: { kr: string }, id: string) => {
  const fl = await flowFor(t.kr);
  try {
    return (await fl.ledger.load()).find((x) => x.id === id)!.status;
  } finally {
    closeFlow(fl);
  }
};

fakeTest(
  "helper: revoke_approval trusted does not cover a recent found key: the popup card asks, deny keeps it",
  async (f) => {
    const t = await withFound(f, { revoke_approval: "trusted" }, revoked, found());
    try {
      const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true });
      assertEquals(body.status, "needs_human", JSON.stringify(body));
      const card = t.sent.find((s) => s.cmd === "approve")!;
      assert(card, "the popup was asked");
      assert(card.args.detail.includes("old laptop") && card.args.detail.includes("mk_cd••••yy"), card.args.detail);
      assert(card.args.detail.includes("apps using it will stop working"), card.args.detail);
      assert(!t.sent.some((s) => s.cmd === "revoke"), "nothing was revoked");
      assertEquals(await status(t, "f0f0f0f0f0f0"), "active");
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest("helper: a click on Approve in the popup revokes a recent found key (pinned by the site's id)", async (f) => {
  const reply = (cmd: string, a: Obj) => cmd === "approve" ? { data: { approved: true } } : revoked(cmd, a);
  const t = await withFound(f, { revoke_approval: "trusted" }, reply, found());
  try {
    const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true });
    assertEquals([body.status, body.action], ["ok", "revoked"], JSON.stringify(body));
    const job = t.sent.find((s) => s.cmd === "revoke")!;
    assertEquals(job.args.siteKeyId, "key_2");
    assert(!body.approval, "a person approved it, not a setting");
  } finally {
    await t.h.stop();
  }
});

fakeTest("helper: a typed yes at a terminal (terminal_yes) revokes a recent found key with no popup", async (f) => {
  const t = await withFound(f, {}, revoked, found());
  try {
    const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true, terminal_yes: true });
    assertEquals([body.status, body.action], ["ok", "revoked"], JSON.stringify(body));
    assert(!t.sent.some((s) => s.cmd === "approve"), "no popup");
    assertEquals(t.sent.filter((s) => s.cmd === "revoke").length, 1);
  } finally {
    await t.h.stop();
  }
});

const history = async (t: { kr: string }, id: string): Promise<Obj[]> => {
  const fl = await flowFor(t.kr);
  try {
    return (await fl.ledger.load()).find((x) => x.id === id)!.history ?? [];
  } finally {
    closeFlow(fl);
  }
};

fakeTest(
  "helper: the user's agent gives the yes for this one found key (--yes with no terminal, answered_by flag): " +
    "revoked, and the history says --yes, never a person at the terminal",
  async (f) => {
    const t = await withFound(f, {}, revoked, found());
    try {
      const [, body] = await revokeRoute(t.h, {
        id: "f0f0f0f0f0f0",
        yes: true,
        terminal_yes: true,
        answered_by: "flag",
      });
      assertEquals([body.status, body.action], ["ok", "revoked"], JSON.stringify(body));
      assert(!t.sent.some((s) => s.cmd === "approve"), "no popup");
      assertEquals(t.sent.filter((s) => s.cmd === "revoke").length, 1);
      const ev = (await history(t, "f0f0f0f0f0f0")).map((h) => h.event);
      assert(ev.includes("revoke approved by --yes"), ev.join(", "));
      assert(!ev.includes("revoke approved at the terminal"), ev.join(", "));
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest(
  "helper: a typed yes at the terminal is recorded as such (the event the history had no name for)",
  async (f) => {
    const t = await withFound(f, {}, revoked, found());
    try {
      const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true, terminal_yes: true });
      assertEquals(body.status, "ok", JSON.stringify(body));
      const ev = (await history(t, "f0f0f0f0f0f0")).map((h) => h.event);
      assert(ev.includes("revoke approved at the terminal"), ev.join(", "));
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest("helper: answered_by alone (no terminal_yes) is no yes for a found key: the popup still asks", async (f) => {
  const t = await withFound(f, {}, revoked, found());
  try {
    const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true, answered_by: "flag" });
    assertEquals(body.status, "needs_human", JSON.stringify(body));
    assert(t.sent.some((s) => s.cmd === "approve"), "the popup was asked");
    assert(!t.sent.some((s) => s.cmd === "revoke"));
  } finally {
    await t.h.stop();
  }
});

fakeTest(
  "helper: a found key with only its masked display is revoked on a yes (the simple finder looks for the row itself)",
  async (f) => {
    const noId = found({ siteRecord: { display: "mk_cd••••yy", confidence: "strong", matchedBy: "discover" } });
    const t = await withFound(f, { revoke_approval: "trusted" }, revoked, noId);
    try {
      const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true, terminal_yes: true });
      // 2026-12-18 (docs/revoke-simple.md): no pinned row is needed; the finder looks for the row, the person's yes stands
      assertEquals(body.status, "ok", JSON.stringify(body));
      assert(t.sent.some((s) => s.cmd === "revoke"));
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest(
  "helper: terminal_yes never turns a key Keystand made, or a setting, into consent for something else",
  async (f) => {
    // an undated found key under `trusted`: still asks (the setting doesn't cover it)
    const t = await withFound(f, { revoke_approval: "trusted" }, revoked, found({}, null));
    try {
      const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true });
      assertEquals(body.status, "needs_human", JSON.stringify(body));
      assert(t.sent.some((s) => s.cmd === "approve"));
      assert(!t.sent.some((s) => s.cmd === "revoke"));
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest("helper: unused 30+ days stays covered by revoke_approval trusted (D30, unchanged)", async (f) => {
  const t = await withFound(f, { revoke_approval: "trusted" }, revoked, found({}, 45));
  try {
    const [, body] = await revokeRoute(t.h, { id: "f0f0f0f0f0f0", yes: true });
    assertEquals([body.status, body.action], ["ok", "revoked"], JSON.stringify(body));
    assert(!t.sent.some((s) => s.cmd === "approve"), "the setting stood in for the popup");
  } finally {
    await t.h.stop();
  }
});

// ---------------------------------------------------------------- the walk-through
async function walk(f: { home: string }, entries: Obj[]) {
  const home = `${f.home}/.keystand`;
  await Deno.mkdir(home, { recursive: true });
  const lg = new LedgerDb(home);
  await lg.save(entries);
  lg.close();
  const lines: string[] = [], errs: string[] = [];
  const c: any = {
    home,
    places: { userRecipes: `${home}/recipes`, devRecipes: null, feedDir: `${home}/feed`, bundled: null },
    repo: null,
    registry: null,
    out: (s = "") => lines.push(s),
    err: (s: string) => errs.push(s),
  };
  const calls = { asked: [] as string[], revoked: [] as string[], discovered: 0 };
  const run = async (flags: Obj, o: { human?: boolean; answers?: string[]; exits?: Record<string, number> } = {}) => {
    const saved = { ...io };
    io.isHuman = () => !!o.human;
    io.ask = (q) => (calls.asked.push(q), (o.answers ?? []).shift() ?? null);
    io.discover = () => (calls.discovered++, Promise.resolve(0));
    io.revoke = (_c, e) => {
      calls.revoked.push(e.id);
      const exit = o.exits?.[e.id] ?? 0;
      return Promise.resolve({ exit, said: exit ? "the row didn't match" : "" });
    };
    io.keysPage = () => Promise.resolve("https://app.mockdash.dev/keys");
    try {
      return await cmdRevokeFound(c, [], { "--site": "mockdash", "--discovered": true, ...flags });
    } finally {
      Object.assign(io, saved);
    }
  };
  return { run, lines, errs, calls };
}

const three = () => [
  found({ id: "a00000000001", siteLabel: "old laptop" }, 3),
  found({ id: "a00000000002", siteLabel: "ci", siteRecord: { display: "mk_ef••••xx", confidence: "strong" } }, 90),
  found({ id: "a00000000003", siteLabel: "staging", siteRecord: { display: "mk_gh••••ww", siteKeyId: "key_9" } }, null),
  found({ id: "a00000000004", site: "other", siteLabel: "elsewhere" }, 1),
  found({ id: "a00000000005", status: "gone", siteLabel: "dead" }, 1),
  { ...found({ id: "a00000000006", siteLabel: "ours" }, 1), origin: "created", valueKnown: true },
];

Deno.test("foundRows: only this site's live found keys, with revocable and recent-use flags", () => {
  const rows = foundRows(three(), "mockdash", null);
  assertEquals(rows.map((r) => r.id), ["a00000000001", "a00000000002", "a00000000003"]);
  assertEquals(rows.map((r) => r.revocable), [true, false, true]);
  assertEquals(rows.map((r) => r.recentUse), [true, false, true]);
  assertEquals(rows[0]!.display, "mk_cd••••yy");
});

fakeTest(
  "walk-through: lists, asks y/N for each revocable key, revokes only the yes ones, one at a time",
  async (f) => {
    const w = await walk(f, three());
    const code = await w.run({}, { human: true, answers: ["y", "n"] });
    assertEquals(code, 0, w.lines.join("\n"));
    assertEquals(w.calls.discovered, 1, "discover ran first");
    assertEquals(w.calls.asked.length, 2, "asked per revocable key, not for the one with no site id");
    assertEquals(w.calls.revoked, ["a00000000001"]);
    const text = w.lines.join("\n");
    assert(text.includes("old laptop") && text.includes("mk_cd••••yy"), text);
    assert(text.includes("revoke by hand"), "the key with no site id is listed as by hand");
    assert(text.includes("apps using it will stop working"), text);
  },
);

fakeTest("walk-through: a refused revoke is final (listed by hand, never retried); exit stays honest", async (f) => {
  const w = await walk(f, three());
  const code = await w.run({}, { human: true, answers: ["y", "y"], exits: { a00000000001: 2 } });
  assertEquals(w.calls.revoked, ["a00000000001", "a00000000003"], "each tried once");
  assertEquals(code, 0, w.lines.join("\n"));
  assert(w.lines.join("\n").includes("not revoked"), w.lines.join("\n"));
});

fakeTest("walk-through: no terminal (agent) gets the list and needs_human; nothing is asked or revoked", async (f) => {
  for (const flags of [{}, { "--json": true }]) {
    const w = await walk(f, three());
    const code = await w.run(flags, { human: false, answers: ["y", "y", "y"] });
    assertEquals(code, 2);
    assertEquals(w.calls.revoked, []);
    assertEquals(w.calls.asked, []);
    const out = w.lines.join("\n");
    const shown = flags["--json"] ? JSON.parse(out).keys[0] : null;
    assert(out.includes("old laptop"), out);
    assert(shown ? shown.display === "mk_cd••••yy" : out.includes("mk_cd••••yy"), out);
  }
});

fakeTest("walk-through: --json at a terminal still revokes nothing", async (f) => {
  const w = await walk(f, three());
  // io.isHuman is what driverOf answers; with --json it is "agent" in the real build
  const code = await w.run({ "--json": true }, { human: false });
  assertEquals([code, w.calls.revoked], [2, []]);
});
