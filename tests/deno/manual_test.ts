// Finish by hand on keystand (8798): a `get` that fails at or after the mint click hands the human a single-use
// token; the popup's paste goes to POST /manual (paired extension origin only), which validates it (prefix, key
// pattern, the recipe's check) and delivers through the record-new path, replacing the pending ledger row. The helper
// runs in process on a random port with a scripted paired fake extension (tests/deno/helper_test.ts pattern), temp
// HOME, fake store CLIs first on PATH. The key never appears in any response, ledger byte or log line.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, fakeTools, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { APPROVAL_DEFAULTS } from "../../src/core/policy.ts"; // every job also carries the approval settings
import { ceilingForTests } from "../../src/core/ceiling.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]); // the made-up fixture site gets checks as a registry site would
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const FAKE_KEY = "mk_" + "fake0".repeat(8) + "9z";
const DEAD_KEY = "mk_" + "dead0".repeat(8) + "8y";
const EXT = { Origin: "chrome-extension://fakeextensionid" };

const V1 = {
  site: "mockdash",
  domains: ["mockdash.dev"],
  envVar: "MOCKDASH_API_KEY",
  startUrl: "https://app.mockdash.dev/keys",
  keysPage: "https://app.mockdash.dev/keys",
  loginPatterns: ["/login"],
  steps: [
    { action: "click", text: "Create API key" },
    { action: "fill", selector: "#kname", value: "{label}" },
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

// late: the fake extension connects only after go() (so a get queued before is routed to no profile) and pulls
// as late.profile (null: no profile header)
async function setup(
  failStep: number,
  config: unknown = null,
  late: { profile: string | null } | null = null,
  o: { recipe?: Obj; engine?: number } = {},
) {
  const engine = String(o.engine ?? 7);
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-manual-" });
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  if (config) await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify(config));
  await Deno.writeTextFile(`${kr}/recipes/mockdash.json`, JSON.stringify(o.recipe ?? V1, null, 2));
  const fake = await fakeTools(home);
  const oldPath = Deno.env.get("PATH") ?? "", oldHome = Deno.env.get("HOME");
  Deno.env.set("PATH", fake.path);
  Deno.env.set("HOME", home);
  const logs: string[] = [];
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: null, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 20,
    feedEverySeconds: null,
    log: (m: string) => logs.push(m),
  });
  const base = `http://127.0.0.1:${h.port}`;
  const cliTok = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const post = async (path: string, body: unknown, headers: Record<string, string>) => {
    const r = await fetch(base + path, {
      method: "POST",
      headers: { "X-Keyrack": "1", "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const t = await r.text();
    return { status: r.status, text: t, body: t ? JSON.parse(t) : null };
  };
  // pair a fake extension: `get` jobs fail at failStep; `check` jobs say valid unless the key is the dead one
  const token = "cd".repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  await post(
    "/pair/request",
    // the puller's profile is its pairing's (the helper ignores a /next header naming another): a late puller pairs
    // in the profile it pulls as
    {
      code,
      token,
      profile: late ? (late.profile ?? "unknown") : "me@example.com",
      engine: Number(engine),
      version: "0.2.0",
    },
    EXT,
  );
  assertEquals((await post("/pair/confirm", { code }, { "X-Keyrack-Token": cliTok })).status, 200);
  const jobs: Obj[] = [];
  let stop = false;
  const hdr = { "X-Keyrack": "1", "X-Keyrack-Token": token, "Content-Type": "application/json", ...EXT };
  let go = () => {};
  const gate = late ? new Promise<void>((r) => go = r) : Promise.resolve();
  const pullAs: Record<string, string> = late
    ? (late.profile ? { "X-Keyrack-Profile": late.profile } : {})
    : { "X-Keyrack-Profile": "me@example.com" };
  const loop = (async () => {
    await gate;
    while (!stop) {
      const n = await fetch(`${base}/next`, { headers: { ...hdr, ...pullAs, "X-Keyrack-Engine": engine } });
      if (n.status !== 200) {
        await n.body?.cancel();
        continue;
      }
      const job = await n.json();
      if (job.cmd !== "approve") jobs.push(job); // the new key's approval comes first (answered below)
      await (await fetch(`${base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
        ?.cancel();
      let res: Obj;
      if (job.cmd === "get") {
        res = { error: "the page changed", errorInfo: { kind: "step-failed", step: failStep, action: "readKey" } };
      } else if (job.cmd === "check") res = { data: { valid: !String(job.args?.key).includes("dead") } };
      else if (job.cmd === "manual") res = { data: { opened: true } }; // add --browser: the popup's paste box
      else if (job.cmd === "approve") res = { data: { approved: true } }; // the new key's approval: Approve
      else res = { error: "unexpected " + job.cmd };
      await (await fetch(`${base}/result`, {
        method: "POST",
        headers: hdr,
        body: JSON.stringify({ id: job.id, ...res }),
      }))
        .body?.cancel();
    }
  })();
  if (!late) {
    for (let i = 0; i < 100 && !h.connected().length; i++) await new Promise((r) => setTimeout(r, 50));
    assert(h.connected().length === 1, "the fake extension is connected");
  }
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  const get = (extra: Obj = {}) =>
    post("/p4/get", { site: "mockdash", env: `${proj}/.env`, cwd: proj, ...extra }, { "X-Keyrack-Token": cliTok });
  const manual = (body: unknown, headers: Record<string, string> = { ...EXT, "X-Keyrack-Token": token }) =>
    post("/manual", body, headers);
  const close = async () => {
    stop = true;
    go();
    await h.stop();
    await loop.catch(() => {});
    Deno.env.set("PATH", oldPath);
    if (oldHome) Deno.env.set("HOME", oldHome);
  };
  return { home, kr, proj, jobs, get, manual, close, logs, token, h, go };
}

const ledgerOf = async (kr: string): Promise<Obj[]> => JSON.parse(await Deno.readTextFile(`${kr}/ledger.json`));
const noKey = async (kr: string, ...texts: string[]) => {
  for (const t of texts) assert(!t.includes(FAKE_KEY) && !t.includes(DEAD_KEY), "a key value leaked");
  assert(!(await Deno.readTextFile(`${kr}/ledger.json`).catch(() => "")).includes(FAKE_KEY), "ledger holds the key");
};

Deno.test({
  name:
    "finish by hand: a get that fails after the mint click is delivered by POST /manual (extension only, single use)",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await setup(3); // step 3 = readKey, after the mint click (step 2)
    try {
      const g = await t.get();
      assertEquals(g.status, 200, g.text);
      assertEquals([g.body.ok, g.body.result.status, g.body.result.action], [false, "needs_human", "manual"], g.text);
      assert(g.body.result.human.action.includes("Finish by hand in the Keystand popup"), g.text);
      assert(g.body.result.human.action.includes("or run `keystand add mockdash` in your own terminal"), g.text);
      const jobToken = t.jobs[0].args.manual.token as string;
      assert(/^[0-9a-f]{32}$/.test(jobToken), "the job carries a single-use token");
      // docs/agent-sign-in.md#settings: every get job carries the effective sign-in policy (here: the defaults)
      assertEquals(t.jobs[0].args.policy, {
        age_confirmed: false,
        sign_in: true,
        sign_up: false,
        accept_terms: false,
        email_codes: true,
        magic_links: false,
        sso_providers: ["google", "github", "microsoft"],
        ...APPROVAL_DEFAULTS,
      });
      assert(!g.text.includes(jobToken), "the token is not echoed to the CLI");
      // a key may exist on the site: the ledger holds one pending row, and never a value
      const pend = (await ledgerOf(t.kr)).filter((e) => e.status === "pending");
      assertEquals(pend.length, 1);
      // who may paste: web origins and the CLI are refused; no token and unknown tokens are not accepted
      assertEquals(
        (await t.manual({ site: "mockdash", token: jobToken, key: FAKE_KEY }, { "X-Keyrack-Token": t.token })).status,
        403,
      );
      assertEquals(
        (await t.manual({ site: "mockdash", token: jobToken, key: FAKE_KEY }, { Origin: "https://evil.example" }))
          .status,
        403,
      );
      assertEquals((await t.manual({ site: "mockdash", token: jobToken, key: FAKE_KEY }, { ...EXT })).status, 403); // unpaired
      assertEquals((await t.manual({ site: "mockdash", key: FAKE_KEY })).status, 400); // a popup run has no job token: refused
      assertEquals((await t.manual({ site: "mockdash", token: "00".repeat(16), key: FAKE_KEY })).status, 410);
      assertEquals((await t.manual({ site: "other", token: jobToken, key: FAKE_KEY })).status, 410);
      // validation: prefix, key pattern, the site's own check
      const bad = await t.manual({ site: "mockdash", token: jobToken, key: "not a key" });
      assertEquals(bad.status, 400);
      assert(bad.body.error.startsWith("That doesn't look right"), bad.text);
      const pre = await t.manual({ site: "mockdash", token: jobToken, key: "zz_" + "ab12Cd".repeat(6) });
      assertEquals(pre.status, 400);
      assert(pre.body.error.includes("should start with mk_"), pre.text);
      const dead = await t.manual({ site: "mockdash", token: jobToken, key: DEAD_KEY });
      assertEquals(dead.status, 400);
      assert(dead.body.error.includes("doesn't work"), dead.text);
      // the real paste: delivered where `get` would have put it, replacing the pending row
      const ok = await t.manual({ site: "mockdash", token: jobToken, key: FAKE_KEY });
      assertEquals(ok.status, 200, ok.text);
      assertEquals(ok.body.ok, true);
      assert(ok.body.summary.startsWith("saved as "), ok.text);
      assert(!ok.text.includes(FAKE_KEY), "the response never holds the key");
      const es = await ledgerOf(t.kr);
      assertEquals(es.filter((e) => e.status === "pending").length, 0, "the pending row is gone");
      const e = es.find((x) => x.id === ok.body.result.key_id)!;
      assertEquals([e.status, e.source, e.origin, e.site], ["active", "manual", "created", "mockdash"]);
      assert(e.validUntil, "expiry from the recipe");
      const env = await Deno.readTextFile(`${t.proj}/.env`);
      assert(env.includes(`MOCKDASH_API_KEY=${FAKE_KEY}`), ".env holds the key");
      // single use
      assertEquals((await t.manual({ site: "mockdash", token: jobToken, key: FAKE_KEY })).status, 410);
      await noKey(t.kr, g.text, ok.text, t.logs.join("\n"));
    } finally {
      await t.close();
    }
  },
});

Deno.test({
  name:
    "add --browser: /p4/manual-open puts a paste box in the popup and returns the outcome (origin manual), CLI only",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await setup(3);
    try {
      const cliTok = (await Deno.readTextFile(`${t.kr}/next/cli.token`)).trim();
      const open = (body: Obj, headers: Record<string, string> = { "X-Keyrack-Token": cliTok }) =>
        fetch(`http://127.0.0.1:${t.h.port}/p4/manual-open`, {
          method: "POST",
          headers: { "X-Keyrack": "1", "Content-Type": "application/json", ...headers },
          body: JSON.stringify(body),
        });
      // the extension (or a web page) can't open one: the CLI token only
      const ext = await open({ site: "mockdash", env: `${t.proj}/.env` }, { ...EXT, "X-Keyrack-Token": t.token });
      assertEquals(ext.status, 401);
      await ext.body?.cancel();
      const req = open({
        site: "mockdash",
        env: `${t.proj}/.env`,
        cwd: t.proj,
        label: "by-hand",
        account: "me@example.com",
        wait: 20,
      });
      // the fake extension gets a `manual` job with a single-use token, the recipe's keys page and prefix
      for (let i = 0; i < 100 && !t.jobs.some((j) => j.cmd === "manual"); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const job = t.jobs.find((j) => j.cmd === "manual")!;
      if (!job) throw new Error("no manual job: " + await (await req).text());
      const tok = job.args.manual.token as string;
      assert(/^[0-9a-f]{32}$/.test(tok));
      assertEquals([job.args.manual.prefix, job.args.manual.url], ["mk_", "https://app.mockdash.dev/keys"]);
      // a wrong paste is refused and the box stays; then the real one
      assertEquals((await t.manual({ site: "mockdash", token: tok, key: DEAD_KEY })).status, 400);
      const ok = await t.manual({ site: "mockdash", token: tok, key: FAKE_KEY });
      assertEquals(ok.status, 200, ok.text);
      const r = await req;
      const text = await r.text();
      assertEquals(r.status, 200, text);
      const body = JSON.parse(text);
      assertEquals([body.ok, body.opened, body.result.status], [true, true, "ok"], text);
      assert(!text.includes(tok), "the token never reaches the CLI");
      const e = (await ledgerOf(t.kr)).find((x) => x.id === body.result.key_id)!;
      assertEquals(
        [e.source, e.origin, e.owner, e.label, e.account, e.var],
        ["manual", "manual", "unknown", "by-hand", "me@example.com", "MOCKDASH_API_KEY"],
      );
      assertEquals((await t.manual({ site: "mockdash", token: tok, key: FAKE_KEY })).status, 410, "single use");
      await noKey(t.kr, text, ok.text, t.logs.join("\n"));
      // nobody pastes: the CLI hears needs_human after --wait, and nothing is saved
      const idle = await open({ site: "mockdash", env: `${t.proj}/.env`, cwd: t.proj, wait: 1 });
      const idleBody = await idle.json();
      assertEquals([idleBody.ok, idleBody.result.status], [false, "needs_human"]);
      assert(idleBody.result.human.action.includes("Keystand popup"), JSON.stringify(idleBody));
    } finally {
      await t.close();
    }
  },
});

Deno.test({
  name: "finish by hand: a run that stopped before the mint click offers no paste box",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await setup(1); // step 1 = fill, before the mint click (step 2)
    try {
      const g = await t.get();
      assert(g.status !== 200 || g.body.result?.action !== "manual", g.text);
      const token = t.jobs[0].args.manual.token as string;
      assertEquals((await t.manual({ site: "mockdash", token, key: FAKE_KEY })).status, 410);
    } finally {
      await t.close();
    }
  },
});

Deno.test({
  name: "a get job carries the routed Chrome profile's own settings (config.json profilePolicy)",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await setup(1, {
      version: 1,
      policy: { sign_up: true },
      profilePolicy: {
        "me@example.com": { sign_in: false, sign_up: false, magic_links: true },
        "other@example.com": { email_codes: false },
      },
    });
    try {
      await t.get();
      assertEquals(t.jobs[0].profile, "me@example.com");
      assertEquals(t.jobs[0].args.policy, {
        age_confirmed: false,
        sign_in: false,
        sign_up: false,
        accept_terms: false,
        email_codes: true,
        magic_links: true,
        sso_providers: ["google", "github", "microsoft"],
        ...APPROVAL_DEFAULTS,
      });
    } finally {
      await t.close();
    }
  },
});

for (
  const [who, want] of [
    ["work@example.com", { sign_in: false, sign_up: false, email_codes: true, sso: ["google", "github", "microsoft"] }],
    [null, { sign_in: false, sign_up: false, email_codes: false, sso: ["github"] }],
  ] as const
) {
  Deno.test({
    name: `an unrouted get job gets its policy when pulled: ${who ?? "an unknown puller gets the strictest"}`,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: async () => {
      const t = await setup(1, {
        version: 1,
        policy: { sign_up: true, magic_links: true },
        profilePolicy: {
          "work@example.com": { sign_in: false, sign_up: false },
          "b@example.com": { email_codes: false, sso_providers: ["github"] },
        },
      }, { profile: who });
      let pending: Promise<unknown> | null = null;
      try {
        // the new key's approval (mint_approval popup) needs a connected extension, and this one connects late:
        // stand in for its popup's Approve click, then let the real get job wait for the late puller
        // deno-lint-ignore no-explicit-any
        const hh = t.h as any;
        const [connected, dispatch, route] = [hh.connected.bind(hh), hh.dispatch.bind(hh), hh.route.bind(hh)];
        let routes = 0; // the get's own routing (1st) stays unrouted; the approval's (2nd on) sees the stand-in
        hh.route = (...a: unknown[]) => {
          if (++routes === 2) hh.connected = () => ["late@example.com"];
          return route(...a);
        };
        hh.dispatch = (cmd: string, args: Obj, o: Obj) => {
          if (cmd !== "approve") return dispatch(cmd, args, o);
          [hh.connected, hh.route] = [connected, route];
          return Promise.resolve({ data: { approved: true } });
        };
        const g = t.get();
        pending = g;
        // deno-lint-ignore no-explicit-any
        const box = (t.h as any).jobs.items as Obj[];
        // the get reaches the queue only after its store checks (fake CLIs): give it 60 s under load, then fail
        // with a message, never read box[0] of an empty queue
        for (const end = Date.now() + 60_000; !box.length && Date.now() < end;) {
          await new Promise((r) => setTimeout(r, 25));
        }
        assert(box.length > 0, "the get job was queued within 60 s");
        assertEquals(box[0].profile, null, "queued with no profile");
        t.go();
        await g;
        pending = null;
        assertEquals(t.jobs[0].args.policy, {
          age_confirmed: false,
          sign_in: want.sign_in,
          sign_up: want.sign_up,
          accept_terms: false,
          email_codes: want.email_codes,
          magic_links: true,
          sso_providers: [...want.sso],
          ...APPROVAL_DEFAULTS,
        });
      } finally {
        // a failed wait leaves the get in flight, and the helper's shutdown waits for it: let the late puller take
        // it and wait at most 30 s for it to end, so a failure is reported in seconds, not after a long hang
        if (pending) {
          t.go();
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            pending.catch(() => {}),
            new Promise((r) => timer = setTimeout(r, 30_000)),
          ]);
          clearTimeout(timer);
        }
        await t.close();
      }
    },
  });
}

// engine 8: a recipe that ticks permission checkboxes (permsAllowed + checkPerms). The get job carries the requested
// perms (else the recipe's default); one outside permsAllowed is refused before any job; a key finished by hand is
// recorded with the perms the job ticked.
const V1_PERMS = {
  ...V1,
  perms: ["keys:read"],
  permsAllowed: ["keys:read", "keys:write", "billing:read"],
  steps: [V1.steps[0], V1.steps[1], { action: "checkPerms", scope: "#scopes" }, ...V1.steps.slice(2)],
};

Deno.test({
  name: "engine 8: get --perm reaches the job (and the ledger); a perm outside permsAllowed never makes a job",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await setup(4, null, null, { recipe: V1_PERMS, engine: 8 }); // step 4 = readKey, after the mint (3)
    try {
      const out = await t.get({ perms: ["billing:write"] });
      assertEquals(out.body.result.status, "needs_human", out.text);
      assert(out.body.result.human.action.includes("can choose only these permissions"), out.text);
      assertEquals(t.jobs.length, 0, "no job for a perm the recipe can't tick");
      const g = await t.get({ perms: ["keys:write", "keys:read"] });
      assertEquals(g.body.result.action, "manual", g.text);
      assertEquals(t.jobs[0].cmd, "get");
      assertEquals(t.jobs[0].args.perms, ["keys:read", "keys:write"]);
      assertEquals(t.jobs[0].args.recipe.permsAllowed, V1_PERMS.permsAllowed);
      const ok = await t.manual({ site: "mockdash", token: t.jobs[0].args.manual.token, key: FAKE_KEY });
      assertEquals(ok.status, 200, ok.text);
      const e = (await ledgerOf(t.kr)).find((x) => x.status === "active")!;
      assertEquals([e.perms, e.permsSource], [["keys:read", "keys:write"], "recipe"]);
      // no --perm: the recipe's default perms are ticked
      await t.get({ new: true });
      assertEquals(t.jobs[t.jobs.length - 1].args.perms, ["keys:read"]);
      await noKey(t.kr, g.text, ok.text, ...t.logs);
    } finally {
      await t.close();
    }
  },
});

// Short keys (engine 11): a prefixless site whose brief gives a strict 20-character regex. The get job carries that
// regex and needs engine 11; the finish-by-hand slot keeps it, so the paste takes a 20-character key (and nothing a
// permissive regex or the generic shape would refuse).
const SHORT_KEY = "fAke0".repeat(4);
const V1_SHORT: Obj = {
  ...V1,
  steps: [V1.steps[0], V1.steps[1], V1.steps[2], { action: "readKey", prefix: null }],
};
delete V1_SHORT.check;
delete V1_SHORT.revoke;
const SHORT_BRIEF = { site: "mockdash", keyFormat: { value: { regex: "^[A-Za-z0-9]{20}$" } } };
const shortSetup = async (regex: string, engine: number) => {
  const t = await setup(3, null, null, { recipe: structuredClone(V1_SHORT), engine });
  await Deno.mkdir(`${t.kr}/briefs`, { recursive: true });
  await Deno.writeTextFile(
    `${t.kr}/briefs/mockdash.json`,
    JSON.stringify({ ...SHORT_BRIEF, keyFormat: { value: { regex } } }),
  );
  return t;
};

Deno.test({
  name: "engine 11: a short key's strict regex rides in the get job (engine 11) and the paste box takes the key",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await shortSetup(SHORT_BRIEF.keyFormat.value.regex, 11);
    try {
      const g = await t.get();
      assertEquals(g.body.result.action, "manual", g.text);
      assertEquals(t.jobs[0].args.keyRegex, SHORT_BRIEF.keyFormat.value.regex);
      const tok = t.jobs[0].args.manual.token as string;
      for (const bad of [SHORT_KEY + " x", "Internationalization", SHORT_KEY.slice(1), SHORT_KEY + "Z"]) {
        const r = await t.manual({ site: "mockdash", token: tok, key: bad });
        assertEquals(r.status, 400, r.text);
        assert(r.body.error.startsWith("That doesn't look right"), r.text);
      }
      const ok = await t.manual({ site: "mockdash", token: tok, key: SHORT_KEY });
      assertEquals(ok.status, 200, ok.text);
      assert(!ok.text.includes(SHORT_KEY), "the response never holds the key");
      assert((await Deno.readTextFile(`${t.proj}/.env`)).includes(`MOCKDASH_API_KEY=${SHORT_KEY}`));
      assert(!(await Deno.readTextFile(`${t.kr}/ledger.json`)).includes(SHORT_KEY), "ledger holds the key");
    } finally {
      await t.close();
    }
  },
});

Deno.test({
  name: "engine 11: without a strict regex the short paste is refused; an engine-10 extension gets no job",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await shortSetup("^[A-Za-z0-9]+$", 11);
    try {
      const g = await t.get();
      assertEquals(g.body.result.action, "manual", g.text);
      const r = await t.manual({ site: "mockdash", token: t.jobs[0].args.manual.token, key: SHORT_KEY });
      assertEquals(r.status, 400, r.text);
    } finally {
      await t.close();
    }
    const t10 = await shortSetup(SHORT_BRIEF.keyFormat.value.regex, 10);
    try {
      const g = await t10.get();
      assert(/engine 11/.test(g.text), g.text);
      assertEquals(t10.jobs.length, 0, "no job for an extension that would refuse the key");
    } finally {
      await t10.close();
    }
  },
});

// Unique names, end to end through the helper: the name is in the job before anything is clicked.
Deno.test({
  name: "get: two new keys the same day in one folder are sent different names; a taken --label sends no job",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await setup(3); // fails after the create click: each run leaves a pending row (a key may exist)
    try {
      await t.get({ new: true });
      await t.get({ new: true });
      const names = t.jobs.filter((j) => j.cmd === "get").map((j) => String(j.args.label));
      assertEquals(names.length, 2);
      for (const n of names) assert(/^ks-[a-z0-9]{4}-proj$/.test(n), n);
      assert(names[0] !== names[1], names.join(" "));
      await t.get({ new: true, name_as: "tour" });
      assert(/^ks-[a-z0-9]{4}-tour$/.test(String(t.jobs.at(-1)!.args.label)), String(t.jobs.at(-1)!.args.label));
      // --label: the name a key on the site may already carry
      const n0 = t.jobs.length;
      const r = await t.get({ new: true, label: names[0] });
      assertEquals([r.status, r.body.result?.action], [200, "label_taken"], r.text);
      assert(r.body.result.human.action.includes(`${names[0]}-2 is free`), r.text);
      assertEquals(t.jobs.length, n0, "nothing went to the browser");
    } finally {
      await t.close();
    }
  },
});
