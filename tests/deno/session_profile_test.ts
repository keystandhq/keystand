// A drive session picks its Chrome profile once, at `session start`, and every command runs there (2026-12-09: a
// session started for Cloudflare opened the next page in another profile, because each command re-routed and a manual
// profiles.json entry pointed elsewhere). Helper side, two connected profiles, a fake extension per profile.
// Temp HOME only; no 8798/8799.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { ENGINE } from "../../src/core/resolve.ts";

allowTestRoots();
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };

const A = "alice@example.com";
const B = "bob@example.com";

async function boot(profiles: string[] = [A, B]) {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-sessprof-" });
  allowTestRoots(home);
  const kr = `${home}/.keystand`;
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
  const jobs: { profile: string; job: Obj }[] = [];
  const alive = new Set(profiles);
  let stop = false;
  const loops: Promise<void>[] = [];
  for (const [i, profile] of profiles.entries()) {
    const token = String(i + 1).padStart(2, "0").repeat(32);
    const code = String(100000 + i * 7 + Math.floor(Math.random() * 800000));
    await call("POST", "/pair/request", { code, token, profile, engine: ENGINE, version: "0.2.0" }, EXT);
    await asCli("POST", "/pair/confirm", { code });
    const hdr = { "X-Keystand": "1", "X-Keystand-Token": token, "Content-Type": "application/json", ...EXT };
    loops.push((async () => {
      while (!stop) {
        if (!alive.has(profile)) { // this profile's Chrome "closed": it stops polling
          await new Promise((r) => setTimeout(r, 50));
          continue;
        }
        const n = await fetch(`${base}/next`, {
          headers: { ...hdr, "X-Keystand-Profile": profile, "X-Keystand-Engine": String(ENGINE) },
        });
        if (n.status !== 200) {
          await n.body?.cancel();
          continue;
        }
        const job = await n.json();
        jobs.push({ profile, job });
        await (await fetch(`${base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
          ?.cancel();
        const data = job.cmd === "open"
          ? { status: "ok", url: job.args.url, title: `Keys (${profile})` }
          : { status: "ok", url: "https://app.mockdash.dev/keys", epoch: "x1", text: "", refs: {} };
        await (await fetch(`${base}/result`, {
          method: "POST",
          headers: hdr,
          body: JSON.stringify({ id: job.id, data }),
        })).body?.cancel();
      }
    })());
  }
  for (let i = 0; i < 80 && h.connected().length < profiles.length; i++) await new Promise((r) => setTimeout(r, 50));
  return {
    h,
    kr,
    asCli,
    jobs,
    close: (p: string) => {
      alive.delete(p);
      h.workers.delete(p); // the helper counts a profile as connected for a short while after its last poll
    },
    stop: async () => {
      stop = true;
      await Promise.all(loops);
      await h.stop();
    },
  };
}

const OPEN = { url: "https://app.mockdash.dev/keys" };
const only = { sanitizeOps: false, sanitizeResources: false };

Deno.test({
  name: "session start with several profiles and no way to choose stops there, naming how to choose",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      const r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals(r.status, 400, JSON.stringify(r.body));
      assert(String(r.body.error).includes("--profile"), r.body.error);
      assertEquals(t.jobs.length, 0, "nothing was sent to any extension");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "a session runs every command in the profile it started in, even when profiles.json names another",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      // the 2026-12-09 case: a manual profiles.json entry points the site at alice; the session was started for bob
      await Deno.writeTextFile(`${t.kr}/profiles.json`, JSON.stringify({ mockdash: A }));
      let r = await t.asCli("POST", "/session/start", { site: "mockdash", profile: B });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.profile, B);
      for (const cmd of ["open", "snapshot", "open", "look"]) {
        r = await t.asCli("POST", `/drive/${cmd}`, cmd === "open" ? OPEN : {});
        assertEquals(r.status, 200, `${cmd}: ${JSON.stringify(r.body)}`);
        assertEquals(r.body.profile, B, `${cmd} answers with the profile it ran in`);
      }
      assert(t.jobs.length >= 4);
      assertEquals([...new Set(t.jobs.map((j) => j.profile))], [B], "no job ever went to the other profile");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "a drive --profile naming another profile is refused (session-profile), a partial match of the same one passes",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      let r = await t.asCli("POST", "/session/start", { site: "mockdash", profile: B });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      const n0 = t.jobs.length;
      r = await t.asCli("POST", "/drive/open", { ...OPEN, profile: A });
      assertEquals([r.status, r.body.kind], [409, "session-profile"], JSON.stringify(r.body));
      assert(r.body.error.includes(B) && r.body.error.includes("session end"), r.body.error);
      assertEquals(t.jobs.length, n0, "refused before any job");
      r = await t.asCli("POST", "/drive/open", { ...OPEN, profile: "bob@" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.profile, B);
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "a pinned profile that is no longer connected is an error, never replaced by another profile",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      let r = await t.asCli("POST", "/session/start", { site: "mockdash", profile: B });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      t.close(B);
      const n0 = t.jobs.length;
      r = await t.asCli("POST", "/drive/open", OPEN);
      assertEquals(r.status, 409, JSON.stringify(r.body));
      assert(String(r.body.error).includes(B), r.body.error);
      assertEquals(t.jobs.length, n0, "alice never got bob's job");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "one connected profile: a session needs no --profile and pins that one; the answer names it",
  ...only,
  fn: async () => {
    const t = await boot([A]);
    try {
      let r = await t.asCli("POST", "/session/start", { site: "mockdash" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.profile, A);
      r = await t.asCli("POST", "/drive/open", OPEN);
      assertEquals([r.status, r.body.profile], [200, A], JSON.stringify(r.body));
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "session start --profile that matches no connected profile stops there",
  ...only,
  fn: async () => {
    const t = await boot();
    try {
      const r = await t.asCli("POST", "/session/start", { site: "mockdash", profile: "nobody@example.com" });
      assertEquals(r.status, 400, JSON.stringify(r.body));
      assert(String(r.body.error).includes("nobody@example.com"), r.body.error);
    } finally {
      await t.stop();
    }
  },
});
