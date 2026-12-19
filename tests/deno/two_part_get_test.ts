// Two-part keys through the helper's get route (docs/two-part-keys.md), the Playwright runner stubbed: both parts reach
// the stores, the ledger and the answer hold neither value, a runner that brings back no id stores nothing, and the
// check is the helper's alone. Made-up values; no browser, no 8798, no ~/.keystand, no real host.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { fakeTest } from "./_fakes.ts";
import { flowFor, getRoute } from "../../src/helper/phase4.ts";
import { startHelper } from "../../src/helper/server.ts";
import { recordTerminalConsent } from "../../src/helper/consent.ts";
import type { Spawn } from "../../src/helper/pwjob.ts";

allowTestRoots();
type Obj = Record<string, any>;
const ID = crypto.randomUUID();
const SECRET = "Zx9" + crypto.randomUUID().replaceAll("-", "") + "+/" + "Q".repeat(24) + "k7";

const RECIPE = {
  site: "mux",
  domains: ["mux.com", "dashboard.mux.com"],
  envVar: "MUX_TOKEN_SECRET",
  keyParts: [
    { name: "id", envVar: "MUX_TOKEN_ID", near: "Access Token ID", match: "[0-9a-f-]+" },
    { name: "secret", envVar: "MUX_TOKEN_SECRET" },
  ],
  startUrl: "https://dashboard.mux.com/settings/access-tokens",
  keysPage: "https://dashboard.mux.com/settings/access-tokens",
  loginPatterns: ["/login"],
  learnedBy: "agent",
  learnedAt: "2026-12-19T00:00:00Z",
  verified: { level: "docs-only", at: "2026-12-19", notes: "test stand-in" },
  check: { url: "https://api.mux.com/video/v1/assets", value: "Basic {b64({part:id}:{key})}" },
  steps: [
    { action: "click", text: "Create token" },
    { action: "fill", selector: '[name="name"]', value: "{label}" },
    { action: "click", text: "Save", mints: true },
    { action: "readKey" },
  ],
  revoke: { rowText: "{label}", rowButton: "Revoke", confirmButton: "Revoke" },
};

async function setup(home: string, answer: (job: Obj) => Obj) {
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/recipes/mux.json`, JSON.stringify(RECIPE));
  const chromeDir = `${home}/chrome`;
  await Deno.mkdir(chromeDir);
  await Deno.writeTextFile(
    `${chromeDir}/Local State`,
    JSON.stringify({ profile: { info_cache: { Default: { user_name: "jane@example.com" } } } }),
  );
  await Deno.writeTextFile(
    `${kr}/browser.json`,
    JSON.stringify({
      backend: "playwright",
      playwright: {
        profile: "Default",
        account: "jane@example.com",
        chromeDir,
        at: "2026-12-19T00:00:00Z",
        where: "environment",
        runner: { dir: home, deno: "/fake/deno" },
      },
    }),
  );
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ policy: { mint_approval: "trusted" } }));
  await recordTerminalConsent(kr, "2026-12-19");
  const jobs: Obj[] = [];
  const pwSpawn: Spawn = (_cmd, _args, o) => {
    const job = JSON.parse(o.stdin);
    jobs.push(job);
    return Promise.resolve({ out: JSON.stringify(answer(job)) + "\n", err: "", code: 0, timedOut: false });
  };
  let fetched = 0;
  const logs: string[] = [];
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
    log: (m: string) => logs.push(String(m)),
    fetchFn: () => {
      fetched++;
      return Promise.resolve(new Response("{}", { status: 401 }));
    },
    pwSpawn,
  } as any);
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
  const rows = async () => {
    const fl = await flowFor(kr);
    try {
      return await fl.ledger.load();
    } finally {
      (fl.ledger.inner as any).close?.();
    }
  };
  return {
    h,
    kr,
    proj,
    jobs,
    logs,
    rows,
    fetched: () => fetched,
    get: (extra: Obj = {}) =>
      getRoute(h, { site: "mux", env: `${proj}/.env`, cwd: proj, label: "keystand-pair-test", ...extra }),
  };
}

/** Neither value in what is kept, answered or logged. Says which, never the value. */
function clean(what: string, ...objs: unknown[]) {
  const t = JSON.stringify(objs);
  assert(!t.includes(ID), `${what}: the id part is in it`);
  assert(!t.includes(SECRET) && !t.includes(SECRET.slice(8, 28)), `${what}: the secret is in it`);
}

fakeTest("two-part get: both parts are stored; the ledger, the answer and the log hold neither value", async (f) => {
  const s = await setup(f.home, (job) => ({
    ok: true,
    key: SECRET,
    parts: { id: ID },
    check: "unknown",
    steps: 4,
    // the site's own list shows the token id in the new row, and the create answer's record id is the same string
    siteKeyIdHint: ID,
    pin: {
      sawBefore: true,
      newRows: [{ text: `${job.label} ${ID} Video`, display: null, ids: [ID] }],
      rowDisplays: [],
      listUrl: `https://dashboard.mux.com/settings/access-tokens/${ID}`,
    },
  }));
  try {
    const [code, body] = await s.get() as [number, Obj];
    assertEquals(code, 200, JSON.stringify(body).replaceAll(ID, "[id]").replaceAll(SECRET, "[secret]"));
    const r = body.result;
    assertEquals([r.status, r.action, r.var, r.variables], ["ok", "minted", "MUX_TOKEN_SECRET", [
      "MUX_TOKEN_ID",
      "MUX_TOKEN_SECRET",
    ]]);
    // the runner got the recipe with its parts, and was asked once
    assertEquals([s.jobs.length, s.jobs[0].recipe.keyParts.length], [1, 2]);
    const env = await Deno.readTextFile(`${s.proj}/.env`);
    assert(env.includes(`MUX_TOKEN_ID=${ID}\n`), "the id's line");
    assert(
      env.includes(`MUX_TOKEN_SECRET='${SECRET}'\n`) || env.includes(`MUX_TOKEN_SECRET=${SECRET}\n`),
      "the secret",
    );
    const items = (await f.store("security")).items ?? {};
    const sites = Object.keys(items).map((k) => k.split("|")[1].split(":")[0]);
    assertEquals(sites.filter((x) => x.startsWith("mux")).sort(), ["mux", "mux_id"]); // one item for each part
    await new Promise((d) => setTimeout(d, 300)); // the run's own bookkeeping
    const e = (await s.rows())[0];
    assertEquals([e.status, e.parts, e.idPart.var, e.var], ["active", 2, "MUX_TOKEN_ID", "MUX_TOKEN_SECRET"]);
    assert(!e.siteKeyIdHint && !e.siteRecord?.siteKeyId, "the id part is not kept as the site's key id");
    clean("the ledger", await s.rows());
    clean("the answer", body);
    clean("the log", s.logs);
    for (const c of await f.calls()) clean("a store command", c.argv, c.env);

    // check: the helper's alone. Its host is not one this build may call, so nothing is sent and the why says so.
    const out = await s.h.check(e.id);
    assertEquals(out[0].validity, "unknown");
    assert(/helper only/.test(out[0].why), out[0].why);
    assertEquals(s.fetched(), 0);
    clean("the check", out);
    assertEquals((await s.rows())[0].status, "active"); // an unknown answer never marks a key invalid
  } finally {
    await s.h.stop?.();
  }
});

fakeTest("two-part get: a runner that brings back no id part stores nothing and is not asked again", async (f) => {
  const s = await setup(f.home, () => ({ ok: true, key: SECRET, check: "unknown", steps: 4 }));
  try {
    const [, body] = await s.get() as [number, Obj];
    const text = JSON.stringify(body);
    assert(/id part/.test(text), text.replaceAll(SECRET, "[secret]"));
    assert(body.ok !== true && body.result?.action !== "minted");
    assertEquals(s.jobs.length, 1); // the create click may have happened: never a second run
    assertEquals(await Deno.readTextFile(`${s.proj}/.env`).catch(() => ""), "");
    assertEquals(Object.keys((await f.store("security")).items ?? {}).filter((k) => k.includes("|mux")), []);
    clean("the answer", body);
    clean("the ledger", await s.rows());
  } finally {
    await s.h.stop?.();
  }
});

fakeTest("two-part get: an id that is not shaped as the recipe says is refused the same way", async (f) => {
  const s = await setup(f.home, () => ({ ok: true, key: SECRET, parts: { id: "NOT-HEX-" + "Z".repeat(12) } }));
  try {
    const [, body] = await s.get() as [number, Obj];
    assert(/id part/.test(JSON.stringify(body)));
    assertEquals(await Deno.readTextFile(`${s.proj}/.env`).catch(() => ""), "");
    assertEquals(Object.keys((await f.store("security")).items ?? {}).filter((k) => k.includes("|mux")), []);
  } finally {
    await s.h.stop?.();
  }
});
