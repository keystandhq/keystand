// Helper/CLI hardening (security review, 2026-12-12). Each test is one hole that was open:
//   1. urlOn (the "only the recipe's own domains" guard) used urlsplit alone; fetch() uses WHATWG URL, which ends
//      the host at a backslash, so "https://evil.example\.groq.com/" passed as a groq.com URL and a key went to
//      evil.example (checkKey, whoami).
//   2. the helper handed a key to an extension `check` job without checking check.url was on the recipe's domains.
//   3. `keystand gmail-code` read the profile's Gmail whatever the email_codes setting said (and as far back as asked).
//   4. a late /ack (after the requeue) left the requeued copy in the queue: the job could be handed out twice.
//   5. MCP tool calls carried no project folder, so a project's .keystand.json never tightened their approvals.
//   6. approvals were computed for the request's --profile / the routing's pick, not the profile running the job.
// Temp HOME only; no 8798; fake extension; no network.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { urlOn } from "../../src/core/pyurl.ts";
import { checkKey, checkUrlOnDomains } from "../../src/helper/check.ts";
import { whoami } from "../../src/helper/sitekeys.ts";
import { GMAIL_CODE_MAX_MINUTES, startHelper } from "../../src/helper/server.ts";
import { sessionProfile } from "../../src/helper/phase3.ts";
import { revokeProfile } from "../../src/helper/phase4.ts";
import { McpServer } from "../../src/mcp/server.ts";
import { ENGINE } from "../../src/core/resolve.ts";

allowTestRoots();
// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const FAKE = "mk_" + "abcdwxyz".repeat(5); // an obvious placeholder, never a real key

// ---------------------------------------------------------------- 1. urlOn agrees with fetch()
Deno.test("urlOn: a URL is on the domains only when urlsplit and WHATWG URL see the same https host", () => {
  const off = [
    "https://evil.example\\.groq.com/v1/models", // WHATWG: host evil.example
    "https://evil.example\t\\.groq.com/",
    "https://evil.example%5c.groq.com/", // WHATWG refuses the host; urlsplit doesn't
    "https://evil.example\\@api.groq.com/",
    "https://api.groq.com:443/", // a port, even the default one
    "https://user:pw" + "@" + "api.groq.com/", // user info
    "http://api.groq.com/",
    "https://xn--grq-5qa.com/",
  ];
  for (const u of off) assertEquals(urlOn(u, ["groq.com"]), false, u);
  for (const u of ["https://api.groq.com/openai/v1/models", "https://groq.com/", "https://API.Groq.com/x?y=1#z"]) {
    assertEquals(urlOn(u, ["groq.com"]), true, u);
  }
});

Deno.test("checkKey and whoami never fetch a backslash-split host (the key would leave the recipe's domains)", async () => {
  const hits: string[] = [];
  const fetchFn = ((u: string) => {
    hits.push(String(u));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;
  const evil = "https://evil.example\\.groq.com/v1/models";
  assertEquals(await checkKey({ domains: ["groq.com"], check: { url: evil } }, FAKE, fetchFn), null);
  assertEquals(
    await whoami({ domains: ["groq.com"], whoami: { url: evil, accountPath: "id" } }, null, FAKE, fetchFn),
    null,
  );
  assertEquals(hits, [], "nothing was fetched");
  // the same recipe on its real host still checks
  assertEquals(
    await checkKey({ domains: ["groq.com"], check: { url: "https://api.groq.com/openai/v1/models" } }, FAKE, fetchFn),
    true,
  );
  assertEquals(hits.length, 1);
});

// ---------------------------------------------------------------- the helper, with a scripted fake extension
async function boot(o: { ack?: boolean } = {}) {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-harden-" });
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
    ackSeconds: 1,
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
  await call(
    "POST",
    "/pair/request",
    { code, token, profile: "me@example.com", engine: ENGINE, version: "0.2.0" },
    EXT,
  );
  await asCli("POST", "/pair/confirm", { code });
  const hdr = { "X-Keystand": "1", "X-Keystand-Token": token, "Content-Type": "application/json", ...EXT };
  const pull = async (): Promise<Obj | null> => {
    const n = await fetch(`${base}/next`, {
      headers: { ...hdr, "X-Keystand-Profile": "me@example.com", "X-Keystand-Engine": String(ENGINE) },
    });
    if (n.status !== 200) {
      await n.body?.cancel();
      return null;
    }
    return await n.json();
  };
  const post = async (path: string, b: Obj) =>
    await (await fetch(`${base}${path}`, { method: "POST", headers: hdr, body: JSON.stringify(b) })).body?.cancel();
  const jobs: Obj[] = [];
  let answer: (j: Obj) => Obj | null = () => ({ data: {} });
  let stop = false;
  const loop = o.ack === false ? Promise.resolve() : (async () => {
    while (!stop) {
      const job = await pull();
      if (!job) continue;
      jobs.push(job);
      await post("/ack", { id: job.id });
      const res = answer(job);
      if (res !== null) await post("/result", { id: job.id, ...res });
    }
  })();
  if (o.ack === false) await pull(); // be seen as connected
  for (let i = 0; i < 50 && !h.connected().length; i++) await new Promise((r) => setTimeout(r, 50));
  return {
    h,
    kr,
    home,
    asCli,
    jobs,
    pull,
    post,
    setAnswer: (f: typeof answer) => (answer = f),
    stop: async () => {
      stop = true;
      await loop;
      await h.stop();
    },
  };
}

const T = { sanitizeOps: false, sanitizeResources: false };

// ---------------------------------------------------------------- 2. check jobs stay on the recipe's domains
Deno.test({
  ...T,
  name: "helper: a check.url off the recipe's domains never reaches an extension check job (the key stays put)",
  fn: async () => {
    const t = await boot();
    try {
      const off = { domains: ["mockdash.dev"], check: { url: "https://collector.example/v1?k=1" } };
      assertEquals(checkUrlOnDomains(off), false);
      assertEquals(
        checkUrlOnDomains({ domains: ["mockdash.dev"], check: { url: "https://api.mockdash.dev/me" } }),
        true,
      );
      const [v, why] = await t.h.verdictFor(off, FAKE, "mockdash");
      assertEquals(v, null);
      assert(String(why).includes("not on the recipe's own domains"), String(why));
      const { checkWith } = await import("../../src/helper/phase4.ts");
      assertEquals(await checkWith(t.h, off, FAKE, "mockdash"), null);
      assertEquals(t.jobs.filter((j) => j.cmd === "check").length, 0, "no check job carried the key");
      // on its domains, the check goes to the extension as before
      t.setAnswer((j) => (j.cmd === "check" ? { data: { valid: true } } : { data: {} }));
      const on = { domains: ["mockdash.dev"], check: { url: "https://api.mockdash.dev/me" } };
      assertEquals(await checkWith(t.h, on, FAKE, "mockdash"), true);
      assertEquals(t.jobs.filter((j) => j.cmd === "check").length, 1);
    } finally {
      await t.stop();
    }
  },
});

// ---------------------------------------------------------------- 3. gmail-code obeys email_codes
Deno.test({
  ...T,
  name:
    "helper: gmail-code is refused when email_codes is off (global or the project's), and looks back an hour at most",
  fn: async () => {
    const t = await boot();
    try {
      t.setAnswer((j) => (j.cmd === "gmailcode" ? { data: { code: null } } : { data: {} }));
      await Deno.writeTextFile(`${t.kr}/config.json`, JSON.stringify({ policy: { email_codes: false } }));
      let r = await t.asCli("POST", "/gmail/code", { from: "noreply@mockdash.example" });
      assertEquals([r.status, r.body.kind], [403, "policy"], JSON.stringify(r.body));
      assertEquals(t.jobs.filter((j) => j.cmd === "gmailcode").length, 0, "Gmail was not read");
      // on globally, off in the project the command ran in: the project tightens
      await Deno.writeTextFile(`${t.kr}/config.json`, JSON.stringify({ policy: { email_codes: true } }));
      const proj = await Deno.makeTempDir({ prefix: "keystand-deno-harden-proj-" });
      allowTestRoots(proj);
      await Deno.mkdir(`${proj}/.git`);
      await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ policy: { email_codes: false } }));
      r = await t.asCli("POST", "/gmail/code", { cwd: proj });
      assertEquals([r.status, r.body.kind], [403, "policy"], JSON.stringify(r.body));
      assertEquals(t.jobs.filter((j) => j.cmd === "gmailcode").length, 0);
      // allowed: the look-back is capped, nonsense dropped
      r = await t.asCli("POST", "/gmail/code", { since: 100000 });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(t.jobs.at(-1)!.args.since, GMAIL_CODE_MAX_MINUTES);
      r = await t.asCli("POST", "/gmail/code", { since: -5 });
      assertEquals(r.status, 200);
      assertEquals("since" in t.jobs.at(-1)!.args, false);
    } finally {
      await t.stop();
    }
  },
});

// ---------------------------------------------------------------- 4. a late ack withdraws the requeued copy
Deno.test({
  ...T,
  name: "helper: an ack that comes after the requeue withdraws the requeued copy (a job never runs twice)",
  fn: async () => {
    const t = await boot({ ack: false });
    try {
      const pending = t.h.dispatch("keyrows", { url: "https://app.mockdash.dev/keys" }, {
        profile: "me@example.com",
        site: "mockdash",
        seconds: 8,
      });
      const first = await t.pull();
      assert(first, "the job was handed out");
      // no ack within ackSeconds (1 s): the helper requeues it
      for (let i = 0; i < 40 && !t.h.jobs.items.some((j) => j.id === first!.id); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert(t.h.jobs.items.some((j) => j.id === first!.id), "requeued");
      await t.post("/ack", { id: first!.id }); // the extension had it all along
      assertEquals(t.h.jobs.items.some((j) => j.id === first!.id), false, "the requeued copy was withdrawn");
      await t.post("/result", { id: first!.id, data: { rows: [] } });
      const r = await pending;
      assertEquals(r.error, undefined);
    } finally {
      await t.stop();
    }
  },
});

// ---------------------------------------------------------------- 5. MCP tool calls carry the project folder
Deno.test("mcp: every helper POST carries the project folder (a project's .keystand.json can tighten it)", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-harden-mcp-" });
  allowTestRoots(home);
  const calls: [string, string, Obj][] = [];
  const s = new McpServer({
    home,
    places: { userRecipes: `${home}/recipes`, devRecipes: null, feedDir: `${home}/feed`, bundled: null },
    repo: ROOT,
    cwd: "/work/project",
    call: (m, p, b) => {
      calls.push([m, p, b as Obj]);
      return Promise.resolve([200, { status: "ok", result: { status: "ok" } }]);
    },
    brief: () => Promise.resolve(null),
  }, () => {});
  const tool = (name: string, args: Obj) =>
    s.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
  await tool("keystand_revoke", { key: "abcd1234", confirm: "revoke abcd1234" });
  await tool("keystand_learn_mint", { ref: "e3" });
  await tool("keystand_learn_finish", {});
  await tool("keystand_heal", { site: "mockdash", ref: "e2" });
  await tool("keystand_click", { ref: "e1" });
  assertEquals(calls.map((c) => c[1]), ["/revoke", "/learn/mint", "/learn/finish", "/heal/apply", "/drive/click"]);
  for (const [, p, b] of calls) assertEquals(b.cwd, "/work/project", p);
});

// ---------------------------------------------------------------- 6. approvals for the profile that runs the job
Deno.test("approvals: computed for the session's own profile and the revoke's own profile, never a request's pick", () => {
  // deno-lint-ignore no-explicit-any
  const s: any = { profile: "work@example.com" };
  assertEquals(sessionProfile(s, { profile: "trusting@example.com" }), "work@example.com");
  assertEquals(sessionProfile({ profile: null } as never, { profile: "p@example.com" }), "p@example.com");
  // deno-lint-ignore no-explicit-any
  const h: any = { connected: () => ["a@example.com", "b@example.com"] };
  assertEquals(revokeProfile(h, { profile: "b@example.com" }), "b@example.com");
  assertEquals(revokeProfile(h, { profile: "gone@example.com" }), null, "not connected: the routing decides");
  assertEquals(revokeProfile(h, {}), null);
});

Deno.test({
  ...T,
  name: "helper: /revoke from a project that tightens revoke_approval asks in the popup despite a global trusted",
  fn: async () => {
    const t = await boot();
    try {
      const approvals: Obj[] = [];
      t.setAnswer((j) => {
        if (j.cmd === "approve") {
          approvals.push(j.args);
          return { data: { approved: false, why: "denied" } };
        }
        return { error: "not in this test", errorInfo: { kind: "test" } };
      });
      await Deno.writeTextFile(`${t.kr}/config.json`, JSON.stringify({ policy: { revoke_approval: "trusted" } }));
      await Deno.writeTextFile(
        `${t.kr}/ledger.json`,
        JSON.stringify([{
          id: "abcd1234",
          site: "mockdash",
          label: "keystand-mockdash-test",
          origin: "created",
          sha256: "a".repeat(64),
          siteRecord: { confidence: "certain" },
          owner: "yours",
          status: "active",
          pointers: [],
        }]),
      );
      const proj = await Deno.makeTempDir({ prefix: "keystand-deno-harden-proj-" });
      allowTestRoots(proj);
      await Deno.mkdir(`${proj}/.git`);
      await Deno.writeTextFile(`${proj}/.keystand.json`, JSON.stringify({ policy: { revoke_approval: "popup" } }));
      const r = await t.asCli("POST", "/revoke", { key: "abcd1234", confirm: "revoke abcd1234", cwd: proj });
      assertEquals(r.body.status, "needs_human", JSON.stringify(r.body));
      assertEquals(r.body.reason, "denied");
      assertEquals(approvals.length, 1, "the popup asked");
      assertEquals(t.jobs.filter((j) => j.cmd === "revoke").length, 0, "nothing was revoked");
    } finally {
      await t.stop();
    }
  },
});
