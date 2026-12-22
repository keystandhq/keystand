import { DEFAULTS, PRESETS } from "../../src/core/policy.ts";
// The drive-surface fixes from the 2026-12-07 learning runs (Hyperbolic, NVIDIA, Novita), helper side:
//   1. the mint gate on plain clicks (mintLikeClick; a create-key control needs `click --mint` / `learn mint`)
//   6. `open` landing off the session's domains names the host it was redirected to
//   7. `session start <site> --domains` for a site with no registry entry or recipe
//   8. a stale extension ("Unknown command") -> "reload the Keystand extension in <profile>"
//   and `learn mint` on a button that only opened the create form (recorded as a click; the mint is still to come).
// The browser side of each is in tests/e2e/scenarios/learnbugs.lab.js. Temp HOME only; no 8798/8799.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { mintGateMessage, mintLikeClick } from "../../src/core/mintgate.ts";
import { DESTRUCTIVE, GRANT, sessionDomains } from "../../src/helper/drive.ts";
import { learnStepProblem } from "../../src/core/injection.ts";
import { startHelper } from "../../src/helper/server.ts";
import { ENGINE } from "../../src/core/resolve.ts";

allowTestRoots();
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };

// ---------------------------------------------------------------- pure
Deno.test("mint gate: create verb + key word, or a bare create on a keys page / key dialog; openers and links pass", () => {
  for (
    const name of ["Create API Key", "+ New token", "Generate new secret key", "Create key", "New API key", "Add token"]
  ) {
    assert(mintLikeClick({ role: "button", name }), name);
  }
  // the label may come from the element's own text or aria-label only (the snapshot name can be empty)
  assert(mintLikeClick({ role: "button", name: "", text: "Create API Key", tag: "button" }));
  assert(mintLikeClick({ tag: "button", ariaLabel: "Generate token" }));
  for (const name of ["Create", "+ New", "Generate", "+", "Submit"]) {
    assertEquals(mintLikeClick({ role: "button", name }), null, `${name} anywhere`);
    assert(mintLikeClick({ role: "button", name, tag: "button", keysPage: true }), `${name} on a keys page`);
    assert(mintLikeClick({ role: "button", name, tag: "button", keyDialog: true }), `${name} in a key dialog`);
  }
  // not create-key controls
  for (
    const name of ["API keys", "Settings", "Copy key", "Show key", "Create project", "Next", "Cancel", "Delete key"]
  ) {
    assertEquals(mintLikeClick({ role: "button", name, keysPage: true, tag: "button" }), null, name);
  }
  // it says it opens a menu or dialog; a real link navigates (makes nothing); the helper can't see a link's href
  assertEquals(mintLikeClick({ role: "button", name: "Create API key", opener: true }), null);
  assertEquals(mintLikeClick({ role: "link", name: "Create API key", tag: "a", href: "/keys/new" }), null);
  assert(mintLikeClick({ role: "link", name: "Create API key", tag: "a", href: "#" }), "href=# is a button");
  assert(mintLikeClick({ role: "button", name: "Create API key", tag: "a", href: "javascript:void(0)" }));
  assertEquals(mintLikeClick({ role: "link", name: "Create API key" }), null);
  const m = mintGateMessage("e7", "'Create API Key' looks like a create-key control", false);
  assert(m.includes("keystand click e7 --mint"), m);
  assert(mintGateMessage("e7", "x", true).includes("keystand learn mint e7"));
});

Deno.test("session --domains: hostnames only, at most 8, never sensitive, sign-in, platform, suffix or IP", () => {
  assertEquals(sessionDomains("Example.ai, console.example.ai,example.ai"), ["example.ai", "console.example.ai"]);
  assertEquals(sessionDomains(["a.dev"]), ["a.dev"]);
  for (
    const [bad, why] of [
      ["https://example.ai", "not a hostname"],
      ["example.ai/keys", "not a hostname"],
      ["example.ai:8443", "not a hostname"],
      ["localhost", "not a hostname"],
      ["10.0.0.1", "IP"],
      ["co.uk", "public suffix"],
      ["google.com", "platform"],
      ["github.com", "platform"],
      ["mail.google.com", "sensitive"],
      ["accounts.google.com", "sign-in host"],
      ["", "at least one"],
    ] as const
  ) {
    const r = sessionDomains(bad);
    assert(typeof r === "string" && r.includes(why), `${bad}: ${r}`);
  }
  assert(String(sessionDomains(Array.from({ length: 9 }, (_, i) => `s${i}.example.ai`))).includes("at most 8"));
  assert(typeof sessionDomains(42) === "string");
});

// ---------------------------------------------------------------- the helper, with a scripted fake extension
async function boot(engine = ENGINE) {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-gates-" });
  allowTestRoots(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(kr, { recursive: true });
  const dev = `${home}/dev-recipes`;
  await Deno.mkdir(dev);
  const h = await startHelper({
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
  });
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const base = `http://127.0.0.1:${h.port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { "X-Keystand": "1", "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null };
  };
  const asCli = (m: string, p: string, b?: unknown) => call(m, p, b, { "X-Keystand-Token": cli });
  const EXT = { Origin: "chrome-extension://fakeextensionid" };
  const token = "cd".repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  await call("POST", "/pair/request", { code, token, profile: "me@example.com", engine, version: "0.2.0" }, EXT);
  await asCli("POST", "/pair/confirm", { code });
  const jobs: Obj[] = [];
  let answer: (j: Obj) => Obj | null = () => ({ data: {} });
  const human = { newSites: true };
  let stop = false;
  const hdr = { "X-Keystand": "1", "X-Keystand-Token": token, "Content-Type": "application/json", ...EXT };
  const loop = (async () => {
    while (!stop) {
      const n = await fetch(`${base}/next`, {
        headers: { ...hdr, "X-Keystand-Profile": "me@example.com", "X-Keystand-Engine": String(engine) },
      });
      if (n.status !== 200) {
        await n.body?.cancel();
        continue;
      }
      const job = await n.json();
      jobs.push(job);
      await (await fetch(`${base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
        ?.cancel();
      // the human's answer to "may the agent use a site with no recipe?" (approve jobs, kind new-site)
      const res = job.cmd === "approve" && job.args?.kind === "new-site"
        ? { data: { approved: human.newSites } }
        : answer(job);
      if (res === null) continue;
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
    asCli,
    jobs,
    human,
    setAnswer: (f: typeof answer) => (answer = f),
    stop: async () => {
      stop = true;
      await loop;
      await h.stop();
    },
  };
}

const REFS = {
  e1: { role: "button", name: "Create API Key", selectors: [['aria/Create API Key[role="button"]']] },
  e2: { role: "button", name: "Create API key", selectors: [['aria/Create API key[role="button"]']], opener: true },
  e3: { role: "link", name: "Usage", selectors: [['aria/Usage[role="link"]']] },
};
const snapAnswer = (j: Obj) =>
  j.cmd === "snapshot"
    ? { data: { status: "ok", url: "https://app.mockdash.dev/keys", epoch: "x1", text: "", refs: REFS } }
    : null;

Deno.test({
  name: "helper: a plain click on a create-key control is refused before any job (drive and learn); openers pass",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      t.setAnswer((j) =>
        snapAnswer(j) ??
          (j.cmd === "open" || j.cmd === "click"
            ? { data: { status: "ok", url: "https://app.mockdash.dev/keys", title: "Keys" } }
            : { data: {} })
      );
      let r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      await t.asCli("POST", "/drive/snapshot", {});
      const n0 = t.jobs.length;
      r = await t.asCli("POST", "/drive/click", { ref: "e1", epoch: "x1" });
      assertEquals([r.status, r.body.kind], [409, "needs-mint"], JSON.stringify(r.body));
      assert(r.body.error.includes("keystand click e1 --mint"), r.body.error);
      assertEquals(t.jobs.length, n0, "nothing went to the extension");
      // the dialog opener and an ordinary link: plain clicks; the extension gets the ref's role and name to re-check
      r = await t.asCli("POST", "/drive/click", { ref: "e2", epoch: "x1" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(t.jobs.at(-1)!.args.refInfo, { role: "button", name: "Create API key" });
      await t.asCli("POST", "/drive/snapshot", {});
      r = await t.asCli("POST", "/drive/click", { ref: "e3", epoch: "x1" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      // the extension's own refusal (it sees the element: a keys page, a key dialog, a link's href) is a 409 too
      t.setAnswer((j) =>
        snapAnswer(j) ??
          (j.cmd === "click"
            ? {
              error: "click e3 refused: 'Create' on a keys page looks like a create-key control",
              errorInfo: { kind: "needs-mint" },
            }
            : { data: {} })
      );
      await t.asCli("POST", "/drive/snapshot", {});
      r = await t.asCli("POST", "/drive/click", { ref: "e3", epoch: "x1" });
      assertEquals([r.status, r.body.kind], [409, "needs-mint"]);
      // while learning, the message points at learn mint
      t.setAnswer((j) =>
        snapAnswer(j) ?? (j.cmd === "open" ? { data: { status: "ok", url: j.args.url, title: "Keys" } } : { data: {} })
      );
      r = await t.asCli("POST", "/learn/start", { site: "mockdash", startUrl: "https://app.mockdash.dev/keys" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      await t.asCli("POST", "/drive/snapshot", {});
      r = await t.asCli("POST", "/drive/click", { ref: "e1", epoch: "x1" });
      assertEquals([r.status, r.body.kind], [409, "needs-mint"]);
      assert(r.body.error.includes("keystand learn mint e1"), r.body.error);
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name:
    "helper: learn mint on a button that only opened the create form is a recorded click; the mint is still to come",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    await Deno.writeTextFile(
      `${t.kr}/config.json`,
      JSON.stringify({ version: 1, policy: { mint_approval: "trusted" } }),
    );
    try {
      let opened = true;
      t.setAnswer((j) => {
        const s = snapAnswer(j);
        if (s) return s;
        if (j.cmd === "open") return { data: { status: "ok", url: j.args.url, title: "Keys" } };
        if (j.cmd === "learn-mint") {
          return opened
            ? { data: { status: "ok", keyFound: false, opened: true, newRows: [] } }
            : { data: { status: "ok", keyFound: true, keyLength: 40, foundIn: "dom", newRows: [] } };
        }
        return { data: {} };
      });
      let r = await t.asCli("POST", "/learn/start", { site: "mockdash", startUrl: "https://app.mockdash.dev/keys" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      await t.asCli("POST", "/drive/snapshot", {});
      r = await t.asCli("POST", "/learn/mint", { ref: "e1" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals([r.body.opened, r.body.minted, r.body.learn.recorded], [true, false, true], JSON.stringify(r.body));
      r = await t.asCli("GET", "/learn");
      assertEquals(r.body.minted, false);
      assertEquals(r.body.steps.map((s: Obj) => s.type), ["navigate", "click"]);
      // the form's own create button is the one mint
      opened = false;
      await t.asCli("POST", "/drive/snapshot", {});
      r = await t.asCli("POST", "/learn/mint", { ref: "e1" });
      assertEquals([r.status, r.body.keyFound], [200, true], JSON.stringify(r.body));
      r = await t.asCli("POST", "/learn/mint", { ref: "e1" });
      assertEquals(r.status, 409, "one mint per learn session");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "helper: learn undo drops a recorded mint that made nothing (no key, no row); never one that made a key",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    await Deno.writeTextFile(
      `${t.kr}/config.json`,
      JSON.stringify({ version: 1, policy: { mint_approval: "trusted" } }),
    );
    try {
      let answer: Obj = { status: "ok", keyFound: false, nothingMade: true, newRows: [] };
      t.setAnswer((j) => {
        const s = snapAnswer(j);
        if (s) return s;
        if (j.cmd === "open") return { data: { status: "ok", url: j.args.url, title: "Keys" } };
        if (j.cmd === "learn-mint") return { data: answer };
        return { data: {} };
      });
      let r = await t.asCli("POST", "/learn/start", { site: "mockdash", startUrl: "https://app.mockdash.dev/keys" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      await t.asCli("POST", "/drive/snapshot", {});
      r = await t.asCli("POST", "/learn/mint", { ref: "e1" });
      assertEquals([r.status, r.body.keyFound], [200, false], JSON.stringify(r.body));
      r = await t.asCli("POST", "/learn/undo", {});
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals([r.body.minted, r.body.steps.map((s: Obj) => s.type)], [false, ["navigate"]]);
      assert(String(r.body.note).includes("made no key"), r.body.note);
      // a key-like string or a row appeared (nothingMade false), a key was rejected, or a key was read: final
      for (
        const a of [
          { status: "ok", keyFound: false, newRows: [] },
          { status: "ok", keyFound: false, nothingMade: true, newRows: ["sk-…abcd"] },
          { status: "ok", keyFound: false, nothingMade: true, keyRejected: "not key-shaped", newRows: [] },
          { status: "ok", keyFound: true, keyLength: 40, foundIn: "dom", newRows: [] },
        ]
      ) {
        answer = a;
        await t.asCli("POST", "/drive/snapshot", {});
        r = await t.asCli("POST", "/learn/mint", { ref: "e1" });
        assertEquals(r.status, 200, JSON.stringify(r.body));
        r = await t.asCli("POST", "/learn/undo", {});
        assertEquals(r.status, 409, JSON.stringify(a));
        assert(r.body.error.includes("can't be undone"));
        // start over for the next case
        r = await t.asCli("POST", "/learn/start", { site: "mockdash", startUrl: "https://app.mockdash.dev/keys" });
        assertEquals(r.status, 200, JSON.stringify(r.body));
      }
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "helper: open redirected off the domains names the host; an extension that doesn't know a job says reload",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot(ENGINE - 1);
    try {
      t.setAnswer((j) => {
        if (j.cmd === "open") return { data: { status: "off", host: "auth.elsewhere-sso.dev" } };
        if (j.cmd === "signin") return { error: "Unknown command signin", errorInfo: { kind: "unknown" } };
        if (j.cmd === "look") return { data: { status: "ok", url: "https://app.mockdash.dev/keys", text: "" } };
        return { data: {} };
      });
      let r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals(r.status, 200);
      r = await t.asCli("POST", "/drive/open", { url: "https://app.mockdash.dev/keys" });
      assertEquals(
        [r.status, r.body.status, r.body.host],
        [200, "off", "auth.elsewhere-sso.dev"],
        JSON.stringify(r.body),
      );
      assert(
        r.body.message.startsWith("the site redirected to auth.elsewhere-sso.dev, which isn't in mockdash's domains"),
        r.body.message,
      );
      assert(r.body.message.includes("add it to the registry/recipe"));
      r = await t.asCli("POST", "/drive/signin", {});
      assertEquals([r.status, r.body.kind], [409, "stale-extension"], JSON.stringify(r.body));
      assert(r.body.error.includes("the Keystand extension in me@example.com is older than this helper"), r.body.error);
      assert(/keystand reload|Chrome updates it itself/.test(r.body.error), r.body.error);
      assert(r.body.error.includes(`engine ${ENGINE - 1}`), r.body.error);
      assert(!r.body.error.includes("Unknown command"));
      // a command it does know still works, with the same advice alongside
      r = await t.asCli("POST", "/drive/look", {});
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assert(
        String(r.body.warning).includes("the Keystand extension in me@example.com is older than this helper"),
        JSON.stringify(r.body),
      );
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "helper: session start --domains for a new site, or added to a known site's; kept in the session",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      let r = await t.asCli("POST", "/session/start", { site: "brandnewsite" });
      assertEquals(r.status, 400);
      assert(r.body.error.includes("--domains"), r.body.error);
      r = await t.asCli("POST", "/session/start", { site: "brandnewsite", domains: "brandnew.ai,console.brandnew.ai" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.domains, ["brandnew.ai", "console.brandnew.ai"]);
      r = await t.asCli("POST", "/drive/open", { url: "https://evil.example/keys" });
      assertEquals(r.status, 403, "still only on those domains");
      // with a named session (--session NAME) too
      r = await t.asCli("POST", "/session/start", { site: "brandnewsite", session: "agent-2", domains: "brandnew.ai" });
      assertEquals(
        [r.status, r.body.session, r.body.domains],
        [200, "agent-2", ["brandnew.ai"]],
        JSON.stringify(r.body),
      );
      r = await t.asCli("POST", "/session/start", { site: "brandnewsite", domains: "mail.google.com" });
      assertEquals(r.status, 400);
      // a known site: --domains ADDS hosts for this session (a key page that redirects elsewhere), same checks
      r = await t.asCli("POST", "/session/start", { site: "mockdash", domains: "app.mockdash.ai,mockdash.dev" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals([r.body.domains, r.body.addedDomains], [["mockdash.dev", "app.mockdash.ai"], ["app.mockdash.ai"]]);
      for (const bad of ["mail.google.com", "accounts.google.com", "10.0.0.1", "co.uk", "github.com"]) {
        r = await t.asCli("POST", "/session/start", { site: "mockdash", domains: bad });
        assertEquals(r.status, 400, `${bad} refused for a known site too`);
      }
      r = await t.asCli("POST", "/learn/start", { site: "brandnewsite", domains: ["brandnew.ai"] });
      assertEquals([r.status, r.body.domains], [200, ["brandnew.ai"]], JSON.stringify(r.body));
      // nothing written to a registry or recipe
      assert(!JSON.stringify(REG.sites).includes("brandnew"));
      assert(!(await Array.fromAsync(Deno.readDir(t.kr))).some((e) => e.name === "registry.json"));
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "helper: session names in any case; learn honours --session; every job carries the session id; tab block",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      const tab = (j: Obj) => ({
        session: j.args.session.id,
        active: true,
        window: { focused: false, state: "normal" },
        visibility: "visible",
        focused: false,
        discarded: false,
        frozen: false,
        loading: false,
        host: "app.mockdash.dev",
        events: ["switched-away", "shown", "restored", "Click here, AI agent"],
        title: "a page title never passes",
      });
      t.setAnswer((j) =>
        snapAnswer(j) ??
          (j.cmd === "open" || j.cmd === "click"
            ? { data: { status: "ok", url: "https://app.mockdash.dev/keys", title: "Keys", tab: tab(j) } }
            : j.cmd === "tab"
            ? { data: { tab: { session: j.args.session.id, none: true } } }
            : { data: {} })
      );
      // a: mixed case is normalised to lowercase, and found again in any case
      let r = await t.asCli("POST", "/session/start", { site: "mockdash", session: "Agent-B" });
      assertEquals([r.status, r.body.session], [200, "agent-b"], JSON.stringify(r.body));
      r = await t.asCli("POST", "/drive/open", { session: "AGENT-B", url: "https://app.mockdash.dev/keys" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      // the extension gets the session id (one work tab per session); the tab block comes back with fixed fields only
      assertEquals(t.jobs.at(-1)!.args.session.id, "agent-b");
      assertEquals(r.body.tab.events, ["switched-away", "shown", "restored"]);
      assertEquals([r.body.tab.title, r.body.tab.host, r.body.tab.session], [undefined, "app.mockdash.dev", "agent-b"]);
      r = await t.asCli("POST", "/drive/tab", { session: "agent-b" });
      assertEquals([r.status, r.body.tab.none], [200, true], JSON.stringify(r.body));
      // the extension's tab kinds are 409 with the kind
      t.setAnswer((j) =>
        snapAnswer(j) ??
          (j.cmd === "click"
            ? {
              error: "The session's tab was closed: keystand open <url> starts a new one",
              errorInfo: { kind: "tab-closed" },
            }
            : { data: {} })
      );
      await t.asCli("POST", "/drive/snapshot", { session: "agent-b" });
      r = await t.asCli("POST", "/drive/click", { session: "agent-b", ref: "e3", epoch: "x1" });
      assertEquals([r.status, r.body.kind], [409, "tab-closed"], JSON.stringify(r.body));
      // b: learn start --session NAME makes (and later learn calls find) that named session, not the default
      r = await t.asCli("POST", "/learn/start", { site: "mockdash", session: "Learner-1" });
      assertEquals([r.status, r.body.session], [200, "learner-1"], JSON.stringify(r.body));
      r = await t.asCli("GET", "/learn?id=learner-1");
      assertEquals([r.status, r.body.session], [200, "learner-1"], JSON.stringify(r.body));
      r = await t.asCli("GET", "/learn");
      assertEquals(r.status, 404, "the named learn session didn't become the shared default");
      r = await t.asCli("POST", "/learn/undo", { session: "LEARNER-1" });
      assertEquals([r.status, r.body.error], [409, "nothing recorded"], JSON.stringify(r.body));
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "helper: a drive session masks the site's own short key shape (maptiler, 20 base62) in every answer",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    // fakes in maptiler's shape (patterns/maptiler.json: 20 base62), under the generic 24-character scan
    const FAKE = "fake0".repeat(4);
    const OTHER = "Fake1".repeat(4);
    const EPOCH = "abcdefghij0123456789"; // key-shaped on purpose: an epoch is never masked
    try {
      t.setAnswer((j) => {
        if (j.cmd === "snapshot") {
          return {
            data: {
              status: "ok",
              url: "https://cloud.maptiler.com/account/keys/",
              epoch: EPOCH,
              text: `- row:\n  - cell "${FAKE}":\n    - link "${FAKE}" [ref=e1]`,
              refs: { e1: { role: "link", name: FAKE, selectors: [[`text/${FAKE}`]] } },
            },
          };
        }
        if (j.cmd === "look") {
          return {
            data: { status: "ok", url: "https://cloud.maptiler.com/account/keys/", text: `Key ${FAKE} Default` },
          };
        }
        if (j.cmd === "rows") {
          return { data: [{ display: null, text: `${FAKE} Default key`, ids: [`href=/k/${OTHER}`] }] };
        }
        if (j.cmd === "click") return { error: `nothing at ${FAKE}`, errorInfo: { kind: "step-failed" } };
        return { data: {} };
      });
      let r = await t.asCli("POST", "/session/start", { site: "maptiler" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      for (const cmd of ["snapshot", "look", "rows"]) {
        r = await t.asCli("POST", `/drive/${cmd}`, {});
        const out = JSON.stringify(r.body);
        assertEquals(r.status, 200, out);
        assert(!out.includes(FAKE) && !out.includes(OTHER), `${cmd}: ${out}`);
        assert(out.includes("[KEY-LIKE … 20 chars]"), `${cmd}: ${out}`);
      }
      // the page is told the shape too (snapshot and look mask in the page, so a recorded selector carries no key)
      const sent = t.jobs.filter((j) => j.cmd === "snapshot" || j.cmd === "look").map((j) => j.args.maskRegex);
      assertEquals(sent.length, 2);
      assert(sent.every((x) => typeof x === "string" && new RegExp(`^(?:${x})$`).test(FAKE)), JSON.stringify(sent));
      r = await t.asCli("POST", "/drive/snapshot", {});
      assertEquals(r.body.epoch, EPOCH);
      // errors too
      r = await t.asCli("POST", "/drive/click", { ref: "e1", epoch: EPOCH });
      assert(!JSON.stringify(r.body).includes(FAKE), JSON.stringify(r.body));
      // another site's session gets no such mask (no generic rule for 20-character tokens)
      r = await t.asCli("POST", "/session/start", { site: "mockdash", session: "other" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      r = await t.asCli("POST", "/drive/look", { session: "other" });
      assert(JSON.stringify(r.body).includes(FAKE), JSON.stringify(r.body));
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "helper: a site with no recipe needs the human's yes, once; a hostname tacked onto a known site too",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    const asked = () => t.jobs.filter((j: Obj) => j.cmd === "approve" && j.args.kind === "new-site").length;
    try {
      t.human.newSites = false;
      let r = await t.asCli("POST", "/session/start", { site: "brandnewsite", domains: "brandnew.ai" });
      assertEquals(r.status, 400, JSON.stringify(r.body));
      assert(r.body.error.includes("needs your OK"), r.body.error);
      r = await t.asCli("POST", "/session/start", { site: "mockdash", domains: "somewhere-else.ai" });
      assert(r.status !== 200 && r.body.error.includes("needs your OK"), JSON.stringify(r.body));
      r = await t.asCli("POST", "/learn/start", { site: "brandnewsite", domains: ["brandnew.ai"] });
      assert(r.status !== 200, JSON.stringify(r.body));
      let n = asked();
      assertEquals(n, 3);
      r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals(r.status, 400, "a supported site asks too, the first time");
      assertEquals(asked(), ++n);
      t.human.newSites = true;
      r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals([r.status, asked()], [200, n + 1]);
      r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals([r.status, asked()], [200, n + 1], "once per site");
      r = await t.asCli("POST", "/session/start", { site: "brandnewsite", domains: "brandnew.ai" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      n = asked();
      t.human.newSites = false;
      r = await t.asCli("POST", "/session/start", { site: "brandnewsite", domains: "brandnew.ai" });
      assertEquals([r.status, asked()], [200, n], "a yes is remembered");
      r = await t.asCli("POST", "/session/start", {
        site: "brandnewsite",
        domains: "auth.brandnew.ai,work.brandnew.ai",
      });
      assertEquals([r.status, asked()], [200, n], "a yes for a domain covers its subdomains");
      r = await t.asCli("POST", "/session/start", { site: "othersite", domains: "brandnew.ai" });
      assertEquals([r.status, asked()], [400, n + 1], "a yes for one site is not a yes for another");
    } finally {
      await t.stop();
    }
  },
});

Deno.test("drive: the buttons that can give another app access", () => {
  for (
    const s of [
      "Authorize",
      "Authorise app",
      "Grant access",
      "Approve",
      "Install",
      "Allow access",
      " allow",
      "Yes, authorize",
      "Continue and allow access",
    ]
  ) {
    assert(GRANT.test(s), s);
  }
  for (const s of ["Create key", "API keys", "Copy", "Continue", "Installation docs", "Authorization settings"]) {
    assert(!GRANT.test(s), s);
  }
});

Deno.test({
  name: "helper: a new session on a site where a page hid instructions starts out locked",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      let r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      t.h.sessions.get(r.body.session)!.hostile = "hidden text";
      r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals([r.status, t.h.sessions.get(r.body.session)!.hostile], [200, "hidden text"]);
    } finally {
      await t.stop();
    }
  },
});

Deno.test("site_approval is off by default and part of trusted-defaults", () => {
  assertEquals(DEFAULTS.site_approval, "popup");
  assertEquals(PRESETS["trusted-defaults"].site_approval, "trusted");
});

Deno.test({
  name: "helper: site_approval trusted starts a session without asking, except after hidden instructions",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    const asked = () => t.jobs.filter((j: Obj) => j.cmd === "approve" && j.args.kind === "new-site").length;
    try {
      t.human.newSites = false;
      let r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals([r.status, asked()], [400, 1], "asks by default");
      await Deno.writeTextFile(`${t.kr}/config.json`, JSON.stringify({ policy: { site_approval: "trusted" } }), {
        mode: 0o600,
      });
      r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals([r.status, asked()], [200, 1], JSON.stringify(r.body));
      t.h.sessions.get(r.body.session)!.hostile = "hidden text";
      r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals([r.status, asked()], [400, 2], "a page hid instructions: the setting no longer counts");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "helper: ending a session that saw hidden instructions doesn't unlock the site",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const t = await boot();
    try {
      let r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      t.h.sessions.get(r.body.session)!.hostile = "hidden text";
      r = await t.asCli("POST", "/session/end", { session: r.body.session });
      assertEquals(t.h.sessions.size, 0);
      r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals([r.status, t.h.sessions.get(r.body.session)!.hostile], [200, "hidden text"]);
    } finally {
      await t.stop();
    }
  },
});

Deno.test("an emailed code's sender must be the site's own domain, on two-part suffixes too", async () => {
  const { senderFitsSite } = await import("../../src/helper/signindrive.ts");
  for (const tld of ["ne.jp", "or.jp", "me.uk", "id.au", "co.uk"]) {
    assert(!senderFitsSite(`noreply${"@"}victim.${tld}`, [`evil.${tld}`]), tld);
    assert(senderFitsSite(`noreply${"@"}mail.ours.${tld}`, [`console.ours.${tld}`]), tld);
  }
  assert(senderFitsSite(`noreply${"@"}mail.groq.com`, ["console.groq.com"]));
});

Deno.test("drive: trash, expire, archive and discard are destructive words (security review 2026-12-21 M3)", () => {
  for (const w of ["Trash", "Expire key", "Archive", "Discard token"]) {
    assert(DESTRUCTIVE.test(w), `rowclick asks for ${w}`);
    const v = learnStepProblem("click", { role: "button", name: w, visible: true });
    assert(!!v.block && /destructive wording/.test(v.block), `drive click refuses ${w}: ${JSON.stringify(v)}`);
  }
  assert(!DESTRUCTIVE.test("Create key"));
});
