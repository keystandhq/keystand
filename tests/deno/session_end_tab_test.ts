// Tab hygiene (docs/tabs.md §6): `session end` asks the extension to close the session's work tab (and its sign-in
// popups) instead of leaving it open forever. Helper side, one fake extension. Temp HOME only; no 8798/8799.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { ENGINE } from "../../src/core/resolve.ts";

allowTestRoots();
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const P = "alice@example.com";
const only = { sanitizeOps: false, sanitizeResources: false };

async function boot(withExtension: boolean) {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-sessend-" });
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
  const jobs: Obj[] = [];
  let stop = false;
  const loops: Promise<void>[] = [];
  if (withExtension) {
    const token = "01".repeat(32);
    const code = String(100000 + Math.floor(Math.random() * 800000));
    await call("POST", "/pair/request", { code, token, profile: P, engine: ENGINE, version: "0.2.0" }, EXT);
    await asCli("POST", "/pair/confirm", { code });
    const hdr = { "X-Keystand": "1", "X-Keystand-Token": token, "Content-Type": "application/json", ...EXT };
    loops.push((async () => {
      while (!stop) {
        const n = await fetch(`${base}/next`, {
          headers: { ...hdr, "X-Keystand-Profile": P, "X-Keystand-Engine": String(ENGINE) },
        });
        if (n.status !== 200) {
          await n.body?.cancel();
          continue;
        }
        const job = await n.json();
        jobs.push(job);
        await (await fetch(`${base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
          ?.cancel();
        const data = job.cmd === "endsession"
          ? { closed: 2 }
          : job.cmd === "open"
          ? { status: "ok", url: job.args.url, title: "Keys" }
          : { status: "ok", url: "https://app.mockdash.dev/keys", epoch: "x1", text: "", refs: {} };
        await (await fetch(`${base}/result`, {
          method: "POST",
          headers: hdr,
          body: JSON.stringify({ id: job.id, data }),
        })).body?.cancel();
      }
    })());
    for (let i = 0; i < 80 && h.connected().length < 1; i++) await new Promise((r) => setTimeout(r, 50));
  }
  return {
    asCli,
    jobs,
    stop: async () => {
      stop = true;
      await Promise.all(loops);
      await h.stop();
    },
  };
}

Deno.test({
  name: "session end tells the extension to close the session's work tab, then forgets the session",
  ...only,
  fn: async () => {
    const t = await boot(true);
    try {
      let r = await t.asCli("POST", "/session/start", { site: "mockdash", session: "work1" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      r = await t.asCli("POST", "/drive/open", { url: "https://app.mockdash.dev/keys", session: "work1" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      r = await t.asCli("POST", "/session/end", { session: "work1" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.ended, "work1");
      const end = t.jobs.find((j) => j.cmd === "endsession");
      assert(end, `an endsession job reached the extension: ${t.jobs.map((j) => j.cmd).join(",")}`);
      assertEquals(
        end.args.session.id,
        "work1",
        "the extension closes THIS session's tab (it keeps one per session id)",
      );
      r = await t.asCli("GET", "/session?id=work1");
      assertEquals(r.status === 200 && r.body?.site, false, "the session is gone");
    } finally {
      await t.stop();
    }
  },
});

Deno.test({
  name: "session end with no extension connected still ends at once (the extension's idle reaper is the backstop)",
  ...only,
  fn: async () => {
    const t = await boot(false);
    try {
      let r = await t.asCli("POST", "/session/start", { site: "mockdash", session: "work2" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      const t0 = Date.now();
      r = await t.asCli("POST", "/session/end", { session: "work2" });
      assertEquals(r.status, 200, JSON.stringify(r.body));
      assertEquals(r.body.ended, "work2");
      assert(Date.now() - t0 < 3000, `ended in ${Date.now() - t0} ms`);
    } finally {
      await t.stop();
    }
  },
});
