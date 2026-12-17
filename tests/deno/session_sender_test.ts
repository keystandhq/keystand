// A drive session carries the recipe's emailed-code sender (signIn.emailCode.from, a sender fragment such as
// "godaddy" or a domain) into `keystand signin`, as a get run does. Same harness as session_profile_test.ts.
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

const A = "alice@example.com";

async function boot(site: string, profiles: string[] = [A]) {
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
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.copyFile(`${ROOT}/recipes/${site}.json`, `${kr}/recipes/${site}.json`); // a first-party recipe, as a user one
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

const only = { sanitizeOps: false, sanitizeResources: false };

// godaddy's recipe names a sender fragment ("godaddy"), betterstack's a domain: both must reach the Gmail lookup
for (const site of ["godaddy", "betterstack"]) {
  Deno.test({
    name: `a session's signin job carries the recipe's emailed-code sender (${site})`,
    ...only,
    fn: async () => {
      const want = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/${site}.json`)).signIn.emailCode.from;
      const t = await boot(site);
      try {
        const s = await t.asCli("POST", "/session/start", { site });
        assertEquals(s.status, 200, JSON.stringify(s.body));
        await t.asCli("POST", "/drive/signin", { route: "email" });
        const job = t.jobs.find((j) => j.job.cmd === "signin");
        assert(job, "a signin job was sent");
        assertEquals(job!.job.args.session.signIn?.emailCode?.from, want);
      } finally {
        await t.stop();
      }
    },
  });
}
