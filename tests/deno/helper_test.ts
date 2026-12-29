// keystand's helper (src/helper/server.ts) on a random port, with a scripted fake extension: pairing, the
// 401 wall, the session-bound drive surface (Phase 2 hardening 1-6), jobs and engine gating, check, feed pull.
// Temp HOME only; nothing here talks to 8798 or 8799; fake `security` (tests/fakes/) on PATH.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, fakeTools, ROOT } from "./_helpers.ts";
import { sha256, startHelper } from "../../src/helper/server.ts";
import { pullFeed } from "../../src/helper/feedpull.ts";
import { CHECK_HOSTS, CHECK_HOSTS_AHEAD } from "../../src/permissions.ts";
import { canonical, recipeHash } from "../../src/core/pyjson.ts";
import { fillProblem } from "../../src/core/fillrules.ts";
import { sensitiveHost } from "../../src/core/sensitive.ts";
import { type EnvGet, expandCheckValue, expandEnvVars, preExpandForExtension } from "../../src/helper/check.ts";

allowTestRoots();
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));

async function boot(extra: Record<string, unknown> = {}) {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-helper-" });
  allowTestRoots(home);
  await Deno.mkdir(`${home}/.keyrack`, { recursive: true });
  const kr = `${home}/.keyrack`;
  const h = await startHelper({
    askKnownSites: false,
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 1,
    jobSeconds: 5,
    feedEverySeconds: null,
    log: () => {},
    ...extra,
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
  return { h, home, kr, cli, call, asCli, base };
}

const EXT = { Origin: "chrome-extension://fakeextensionid" };

/** A paired fake extension: answers each job with answer(job) (or records it). */
async function pairFake(
  t: Awaited<ReturnType<typeof boot>>,
  answer: (job: any) => any,
  engine = 6,
  profile = "me@example.com",
) {
  const token = "ab".repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  let r = await t.call("POST", "/pair/request", { code, token, profile, engine, version: "0.2.0" }, EXT);
  assertEquals(r.body, { paired: false });
  r = await t.asCli("POST", "/pair/confirm", { code });
  assertEquals(r.status, 200);
  assertEquals(r.body.profile, profile);
  const jobs: any[] = [];
  let stop = false;
  const loop = (async () => {
    while (!stop) {
      const n = await fetch(`${t.base}/next`, {
        headers: {
          "X-Keystand": "1",
          "X-Keystand-Token": token,
          "X-Keystand-Profile": profile,
          "X-Keystand-Engine": String(engine),
          ...EXT,
        },
      });
      if (n.status !== 200) {
        await n.body?.cancel();
        continue;
      }
      const job = await n.json();
      jobs.push(job);
      const hdr = { "X-Keystand": "1", "X-Keystand-Token": token, "Content-Type": "application/json", ...EXT };
      await (await fetch(`${t.base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
        ?.cancel();
      let res: any;
      try {
        res = await answer(job);
      } catch (e) {
        res = { error: String((e as Error).message) };
      }
      await (await fetch(`${t.base}/result`, {
        method: "POST",
        headers: hdr,
        body: JSON.stringify({ id: job.id, ...res }),
      })).body?.cancel();
    }
  })();
  return {
    token,
    jobs,
    stop: async () => {
      stop = true;
      await loop;
    },
  };
}

Deno.test("helper: callers - foreign Host, web origins and missing X-Keystand are 403; no token is 401", async () => {
  const t = await boot();
  try {
    assertEquals((await t.call("GET", "/health")).body.helper, "keystand");
    const r403 = await fetch(`${t.base}/health`);
    assertEquals(r403.status, 403);
    await r403.body?.cancel();
    assertEquals((await t.call("GET", "/health", undefined, { Origin: "https://evil.example" })).status, 403);
    const evil = await t.h.handle(
      new Request(`http://evil.example:${t.h.port}/health`, {
        headers: { "X-Keyrack": "1", Host: `evil.example:${t.h.port}` },
      }),
    );
    assertEquals(evil.status, 403);
    for (
      const [m, p] of [
        ["GET", "/next"],
        ["POST", "/ack"],
        ["POST", "/result"],
        ["GET", "/recipes"],
        ["GET", "/profiles"],
        ["POST", "/drive/open"],
        ["POST", "/drive/snapshot"],
        ["POST", "/drive/click"],
        ["POST", "/drive/fill"],
        ["POST", "/drive/info"],
        ["POST", "/session/start"],
        ["POST", "/check"],
        ["POST", "/request"],
        ["POST", "/pair/confirm"],
        ["POST", "/debug/screenshot"],
      ]
    ) {
      assertEquals((await t.call(m, p, m === "POST" ? {} : undefined)).status, 401, `${m} ${p} without a token`);
      assertEquals(
        (await t.call(m, p, m === "POST" ? {} : undefined, { "X-Keyrack-Token": "cd".repeat(32) })).status,
        401,
        `${m} ${p} wrong token`,
      );
    }
    // the CLI token from a page context (an Origin) doesn't count
    assertEquals((await t.call("GET", "/recipes", undefined, { "X-Keyrack-Token": t.cli, ...EXT })).status, 401);
    // the token file is 0600, in ~/.keyrack/next
    assertEquals((await Deno.stat(`${t.kr}/next/cli.token`)).mode! & 0o777, 0o600);
  } finally {
    await t.h.stop();
  }
});

Deno.test(
  "helper: an approval's answer (terminal_yes, answered_by, sure_by) is taken only from the CLI token: never a web " +
    'origin, a foreign Host, the extension or a page (docs/invariants.md "What the approvals are for")',
  async () => {
    const t = await boot();
    const ext = await pairFake(t, () => ({ data: { approved: true } }));
    try {
      const answer = {
        id: "abcdef123456",
        yes: true,
        terminal_yes: true,
        answered_by: "flag",
        sure: true,
        sure_by: "person",
      };
      const mint = { site: "example", terminal_yes: true, answered_by: "flag", cwd: t.home };
      for (const [path, body] of [["/p4/revoke", answer], ["/p4/get", mint]] as const) {
        // a web page: refused before any route, even with the real CLI token
        assertEquals(
          (await t.call("POST", path, body, { Origin: "https://evil.example", "X-Keystand-Token": t.cli })).status,
          403,
          path,
        );
        // a page that reached 127.0.0.1 under another name (DNS rebinding): foreign Host
        const rebound = await t.h.handle(
          new Request(`http://evil.example:${t.h.port}${path}`, {
            method: "POST",
            headers: { "X-Keystand": "1", "X-Keystand-Token": t.cli, Host: `evil.example:${t.h.port}` },
            body: JSON.stringify(body),
          }),
        );
        assertEquals(rebound.status, 403, path);
        await rebound.body?.cancel();
        // the paired extension (its background or anything running in it): its token is not the CLI's
        assertEquals((await t.call("POST", path, body, { "X-Keystand-Token": ext.token, ...EXT })).status, 401, path);
        // the CLI token sent from an extension page context (an Origin) doesn't count either
        assertEquals((await t.call("POST", path, body, { "X-Keystand-Token": t.cli, ...EXT })).status, 401, path);
        // no token at all
        assertEquals((await t.call("POST", path, body)).status, 401, path);
      }
      assertEquals(ext.jobs.filter((j) => j.cmd === "revoke" || j.cmd === "get").length, 0, "nothing was dispatched");
    } finally {
      await ext.stop();
      await t.h.stop();
    }
  },
);

Deno.test("helper: pairing - another extension can't take over a profile's pairing without --replace", async () => {
  const t = await boot();
  try {
    const from = (id: string) => ({ Origin: `chrome-extension://${id}` });
    const ask = (code: string, token: string, id: string) =>
      t.call("POST", "/pair/request", { code, token, profile: "me@example.com" }, from(id));
    await ask("111111", "a1".repeat(32), "realkeystand");
    assertEquals((await t.asCli("POST", "/pair/confirm", { code: "111111" })).status, 200);
    await ask("222222", "b2".repeat(32), "someoneelse");
    const no = await t.asCli("POST", "/pair/confirm", { code: "222222" });
    assertEquals([no.status, no.body.kind], [409, "other-extension"]);
    assertEquals((await t.asCli("POST", "/pair/confirm", { code: "222222", replace: true })).status, 200);
    // the same extension pairing again (a reinstall of its storage) needs nothing
    await ask("333333", "c3".repeat(32), "someoneelse");
    assertEquals((await t.asCli("POST", "/pair/confirm", { code: "333333" })).status, 200);
  } finally {
    await t.h.stop();
  }
});

Deno.test("helper: pairing - a code, confirmed by the CLI, makes the token valid; only its hash is stored", async () => {
  const t = await boot();
  try {
    const token = "ef".repeat(32);
    assertEquals(
      (await t.call("POST", "/pair/request", { code: "123456", token }, {})).status,
      403,
      "extension origin only",
    );
    assertEquals((await t.call("POST", "/pair/request", { code: "12345", token }, EXT)).status, 400);
    assertEquals(
      (await t.call("POST", "/pair/request", { code: "123456", token, profile: "me@example.com" }, EXT)).body,
      { paired: false },
    );
    assertEquals(
      (await t.call("POST", "/pair/request", { code: "123456", token: "01".repeat(32) }, EXT)).status,
      409,
      "code taken",
    );
    const nx = await fetch(`${t.base}/next`, { headers: { "X-Keyrack": "1", "X-Keyrack-Token": token, ...EXT } });
    assertEquals(nx.status, 401, "not paired yet");
    await nx.body?.cancel();
    assertEquals((await t.asCli("POST", "/pair/confirm", { code: "654321" })).status, 404);
    const ok = await t.asCli("POST", "/pair/confirm", { code: "123456" });
    assertEquals([ok.status, ok.body.profile], [200, "me@example.com"]);
    assertEquals((await t.asCli("POST", "/pair/confirm", { code: "123456" })).status, 404, "single use");
    assertEquals((await t.call("POST", "/pair/request", { code: "999999", token }, EXT)).body, { paired: true });
    const n2 = await fetch(`${t.base}/next`, {
      headers: { "X-Keyrack": "1", "X-Keyrack-Token": token, "X-Keyrack-Engine": "6", ...EXT },
    });
    assertEquals(n2.status, 204, "paired: long-poll answers");
    await n2.body?.cancel();
    const saved = await Deno.readTextFile(`${t.kr}/next/pairings.json`);
    assert(!saved.includes(token) && saved.includes(await sha256(token)), "only the hash is stored");
    assertEquals((await Deno.stat(`${t.kr}/next/pairings.json`)).mode! & 0o777, 0o600);
    // pending requests are capped (a local process can't flood codes to collide with the real one)
    for (let i = 0; i < 8; i++) {
      await t.call(
        "POST",
        "/pair/request",
        { code: String(200000 + i), token: String(i).padStart(2, "0").repeat(32) },
        EXT,
      );
    }
    assertEquals((await t.call("POST", "/pair/request", { code: "300000", token: "77".repeat(32) }, EXT)).status, 429);
    // revoke
    assertEquals((await t.asCli("POST", "/pair/revoke", { profile: "me@example.com" })).body.removed, 1);
    const n3 = await fetch(`${t.base}/next`, { headers: { "X-Keyrack": "1", "X-Keyrack-Token": token, ...EXT } });
    assertEquals(n3.status, 401);
    await n3.body?.cancel();
  } finally {
    await t.h.stop();
  }
});

Deno.test("helper: drive - session-bound open (https, no sensitive or sign-in hosts, on the site's domains)", async () => {
  const t = await boot();
  const fake = await pairFake(t, (job) => ({ data: { status: "ok", url: job.args.url ?? null } }));
  try {
    assertEquals(
      (await t.asCli("POST", "/drive/open", { url: "https://platform.openai.com/" })).status,
      409,
      "no session",
    );
    const s = await t.asCli("POST", "/session/start", { site: "openai" });
    assertEquals(s.status, 200);
    assertEquals(s.body.domains, ["openai.com"], "registry first");
    for (
      const url of [
        "http://platform.openai.com/api-keys",
        "https://mail.google.com/",
        "https://accounts.google.com/",
        "https://evil.example.net/",
        "https://www.paypal.com/",
        "https://u:p" + "@platform.openai.com/",
        "not a url",
      ]
    ) {
      const r = await t.asCli("POST", "/drive/open", { url });
      assertEquals(r.status, 403, url);
      assert(String(r.body.error).startsWith("open refused"), url);
    }
    assertEquals(fake.jobs.length, 0, "refused before any job");
    const ok = await t.asCli("POST", "/drive/open", { url: "https://platform.openai.com/api-keys" });
    assertEquals(ok.status, 200);
    assertEquals(fake.jobs[0].cmd, "open");
    assertEquals([fake.jobs[0].args.session.site, fake.jobs[0].args.session.domains], ["openai", ["openai.com"]]);
    assert(Array.isArray(fake.jobs[0].args.session.loginPatterns));
    assertEquals(fake.jobs[0].minEngine, 6);
    // a session for a sensitive or unknown site can't be made
    assertEquals((await t.asCli("POST", "/session/start", { site: "nosuchsite" })).status, 400);
    assertEquals((await t.asCli("POST", "/session/start", { site: "../etc" })).status, 400);
  } finally {
    await fake.stop();
    await t.h.stop();
  }
});

Deno.test("helper: drive - fill follows the lint fill rules; snapshot shows only what Keyrack typed; info is minimal", async () => {
  const t = await boot();
  const fake = await pairFake(t, (job) => {
    if (job.cmd === "info") return { data: { profile: "me@example.com", version: "0.2.0", engine: 6 } };
    if (job.cmd === "snapshot") {
      return { data: { status: "ok", text: '- textbox "Name" [ref=e2]', epoch: "x1", refs: {} } };
    }
    return { data: { status: "ok", url: "https://platform.openai.com/api-keys" } };
  });
  try {
    await t.asCli("POST", "/session/start", { site: "openai", label: "ci-agent" });
    for (
      const value of [
        "attacker@example.net",
        "https://evil.example.net/hook",
        "evil.com",
        "www.evil.io",
        "sk-" + "fake0".repeat(6),
        "{password}",
        "12345678901",
        "x".repeat(65),
      ]
    ) {
      const r = await t.asCli("POST", "/drive/fill", { ref: "e2", value });
      assertEquals(r.status, 403, value);
      assert(String(r.body.error).startsWith("fill refused"), value);
    }
    assertEquals((await t.asCli("POST", "/drive/fill", { ref: "../e2", value: "x" })).status, 400, "ref shape");
    assertEquals(fake.jobs.length, 0, "nothing reached the extension");
    assertEquals((await t.asCli("POST", "/drive/fill", { ref: "e2", value: "{label}-{date}" })).status, 200);
    const fj = fake.jobs.at(-1);
    assertEquals(
      [fj.cmd, fj.args.raw, fj.args.label],
      ["fill", "{label}-{date}", "ci-agent"],
      "the extension re-checks the raw template",
    );
    await t.asCli("POST", "/drive/fill", { ref: "e3", value: "plain words" });
    assertEquals((await t.asCli("POST", "/drive/snapshot", {})).status, 200);
    const sj = fake.jobs.at(-1);
    const today = new Date().toISOString().slice(0, 10);
    assertEquals(sj.args.showValues, [`ci-agent-${today}`, "plain words"], "only values Keyrack typed in this session");
    const info = await t.asCli("POST", "/drive/info", {});
    assertEquals(Object.keys(info.body).sort(), ["engine", "profile", "version"]);
    assertEquals(fake.jobs.at(-1).args, {}, "info sends nothing about tabs either way");
  } finally {
    await fake.stop();
    await t.h.stop();
  }
});

Deno.test("helper: no screenshot route for agents; the human-only debug path refuses during a mint", async () => {
  const t = await boot();
  let allow = false;
  const fake = await pairFake(
    t,
    (j: { cmd?: string }) =>
      j.cmd === "approve" ? { data: { approved: allow } } : { data: { png: "data:image/png;base64,AAAA", masked: 2 } },
  );
  try {
    for (const p of ["/screenshot", "/drive/screenshot", "/drive/capture"]) {
      assertEquals((await t.asCli("POST", p, {})).status, 404, p);
    }
    const src = await Deno.readTextFile(`${ROOT}/src/helper/server.ts`);
    assert(!/\/drive\/(?:[a-z|]*\|)?screenshot/.test(src), "no drive screenshot route in the source");
    assertEquals((await t.asCli("POST", "/debug/screenshot", {})).status, 400, "needs the human confirmation flag");
    t.h.inflightMint = 1;
    assertEquals((await t.asCli("POST", "/debug/screenshot", { confirm: "human" })).status, 409);
    t.h.inflightMint = 0;
    assertEquals((await t.asCli("POST", "/debug/screenshot", { confirm: "human" })).status, 403, "denied in the popup");
    assert(!fake.jobs.some((j: { cmd?: string }) => j.cmd === "debug-screenshot"));
    allow = true;
    const ok = await t.asCli("POST", "/debug/screenshot", { confirm: "human" });
    assertEquals([ok.status, ok.body.masked], [200, 2]);
    assertEquals(fake.jobs.at(-1).cmd, "debug-screenshot");
  } finally {
    await fake.stop();
    await t.h.stop();
  }
});

Deno.test("helper: jobs - engine gating, ack/requeue, v2 canary carries the v2 recipe, v2 recipes to an engine-5 reader", async () => {
  const t = await boot();
  try {
    // an engine 5 worker never gets a job (keystand jobs need engine 6): refused up front (Python engine_error)
    const old = await pairFake(t, () => ({ data: {} }), 5, "me@example.com");
    const refused = await t.asCli("POST", "/request", { cmd: "canary", site: "groq", format: "v2" });
    assertEquals([refused.status, refused.body.kind], [409, "engine"]);
    assert(
      /needs Keystand engine 6, but the Keystand extension in me@example.com has engine 5/.test(refused.body.error),
    );
    assertEquals(old.jobs.length, 0);
    // a job queued while nobody is connected still waits, and JobBox hands it only to a new-enough engine
    t.h.jobs.put({ id: "f".repeat(32), cmd: "canary", profile: null, minEngine: 6, args: {} });
    await new Promise((r) => setTimeout(r, 1500));
    assertEquals(old.jobs.length, 0);
    t.h.jobs.items.length = 0;
    await old.stop();
    await t.asCli("POST", "/pair/revoke", { all: true });
    const seen: any[] = [];
    const fake = await pairFake(t, (job) => {
      seen.push(job);
      return { data: { status: "ok", format: "v2", steps: [] } };
    });
    const r = await t.asCli("POST", "/request", { cmd: "canary", site: "groq", format: "v2" });
    assertEquals(r.status, 200);
    assertEquals(r.body.format, "v2");
    const job = seen.find((j) => j.cmd === "canary");
    assertEquals(job.args.recipe.format, "keystand.recipe/2");
    assert(job.args.recipe.steps.some((s: any) => s.name === "keystand.mint"));
    assertEquals(
      (await t.asCli("POST", "/request", { cmd: "get", site: "groq" })).status,
      400,
      "no minting in Phase 2",
    );
    await fake.stop();
    // a v2 user recipe served to an engine-5 reader is converted back when it can be
    const v2 = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/groq.json`));
    await Deno.mkdir(`${t.kr}/recipes`, { recursive: true });
    await Deno.writeTextFile(`${t.kr}/recipes/groq.json`, JSON.stringify(v2));
    const as5 = await t.asCli("GET", "/recipes/groq?engine=5");
    assert(!("format" in as5.body) && as5.body.steps[0].action === "click");
    const as6 = await t.asCli("GET", "/recipes/groq");
    assertEquals(as6.body.format, "keystand.recipe/2");
    // an engine-9 content gate (readKey.reveal) is refused for old readers instead of silently
    // serving a recipe whose reveal field the old extension would drop (features.ts: one derivation)
    const v1Reveal = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/v2/groq.json`));
    const read = v1Reveal.steps.find((s: any) => s.type === "customStep" && s.name === "keystand.readKey");
    if (read) read.parameters = { ...(read.parameters ?? {}), reveal: { selector: "button" } }; // v2 reveal shape
    await Deno.writeTextFile(`${t.kr}/recipes/groq.json`, JSON.stringify(v1Reveal));
    const refused6 = await t.asCli("GET", "/recipes/groq?engine=6");
    assertEquals(refused6.status, 409, "an engine-6 reader must not get a reveal recipe");
    assertEquals(refused6.body.kind, "engine");
    assertEquals(refused6.body.need, 9);
    const ok9 = await t.asCli("GET", "/recipes/groq?engine=9");
    assertEquals(ok9.status, 200);
    await Deno.remove(`${t.kr}/recipes/groq.json`);
  } finally {
    await t.h.stop();
  }
});

Deno.test("helper: unacked jobs are requeued (an extension reload never loses a job)", async () => {
  const t = await boot();
  try {
    const token = "aa".repeat(32);
    await t.call("POST", "/pair/request", { code: "111111", token, profile: "me@example.com", engine: 6 }, EXT);
    await t.asCli("POST", "/pair/confirm", { code: "111111" });
    const H = {
      "X-Keyrack": "1",
      "X-Keyrack-Token": token,
      "X-Keyrack-Profile": "me@example.com",
      "X-Keyrack-Engine": "6",
      ...EXT,
    };
    await (await fetch(`${t.base}/next`, { headers: H })).body?.cancel(); // connect (204 after the poll)
    const pending = t.asCli("POST", "/drive/info", {});
    const first = await (await fetch(`${t.base}/next`, { headers: H })).json(); // taken, never acked
    await new Promise((r) => setTimeout(r, 2200));
    const again = await (await fetch(`${t.base}/next`, { headers: H })).json();
    assertEquals(again.id, first.id, "requeued");
    await (await fetch(`${t.base}/result`, {
      method: "POST",
      headers: { ...H, "Content-Type": "application/json" },
      body: JSON.stringify({ id: again.id, data: { profile: "me@example.com", version: "0.2.0", engine: 6 } }),
    })).body?.cancel();
    assertEquals((await pending).body.engine, 6);
  } finally {
    await t.h.stop();
  }
});

Deno.test("helper: an unacked revoke is never requeued (it fails as revoke-not-acked; Python requeue_lost_jobs)", async () => {
  const t = await boot();
  try {
    const token = "ab".repeat(32);
    await t.call("POST", "/pair/request", { code: "222222", token, profile: "me@example.com", engine: 7 }, EXT);
    await t.asCli("POST", "/pair/confirm", { code: "222222" });
    const H = {
      "X-Keyrack": "1",
      "X-Keyrack-Token": token,
      "X-Keyrack-Profile": "me@example.com",
      "X-Keyrack-Engine": "7",
      ...EXT,
    };
    await (await fetch(`${t.base}/next`, { headers: H })).body?.cancel(); // connect
    const pending = t.h.dispatch("revoke", { url: "https://example.com/keys", siteKeyId: "key_fake01" }, {
      profile: "me@example.com",
      seconds: 20,
    });
    const first = await (await fetch(`${t.base}/next`, { headers: H })).json(); // taken, never acked
    assertEquals(first.cmd, "revoke");
    const r = await pending;
    assertEquals(r.errorInfo?.kind, "revoke-not-acked");
    assert(/not retried/.test(r.error), r.error);
    const again = await fetch(`${t.base}/next`, { headers: H });
    assertEquals(again.status, 204, "the revoke is not handed out a second time");
    await again.body?.cancel();
  } finally {
    await t.h.stop();
  }
});

// readkey is refused while learning, so the learn run's test key used to stay only in the extension when learn test
// couldn't revoke it. Now it goes through the normal delivery (recovery store + ledger): tracked, revocable later.
Deno.test("helper: learn test that can't revoke the test key tracks it (recovery store + ledger), never just drops it", async () => {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-learntrack-" });
  const fake = await fakeTools(home);
  const oldPath = Deno.env.get("PATH")!;
  Deno.env.set("PATH", fake.path);
  const key = "sk-" + "fakeLEARN0".repeat(5);
  const t = await boot();
  const ext = await pairFake(t, (job) => {
    if (job.cmd === "canary") return { data: { status: "ok", stoppedAt: 2 } };
    if (job.cmd === "learn-check") return { data: { held: true, valid: true, why: null, rows: ["row-new"] } };
    if (job.cmd === "learn-take") return { key, data: { held: true, rows: ["row-new"] } };
    return { data: {} };
  });
  try {
    // kimi's recipe has no revoke steps (its Actions menu wasn't seen): the revoke isn't proven
    const r = await t.asCli("POST", "/learn/test", { site: "kimi", done: true });
    assertEquals(r.status, 200);
    assertEquals(r.body.revoke.status, "needs_human");
    assertEquals(r.body.revoke.tracked.status, "tracked", JSON.stringify(r.body));
    const id = r.body.revoke.tracked.key_id;
    assert(/^[0-9a-f]{12}$/.test(id));
    assert(r.body.revoke.human.then.includes(`keystand forget ${id} --revoked-by-hand`));
    assert(!JSON.stringify(r.body).includes(key), "the key never comes back to the caller");
    assert(ext.jobs.some((j) => j.cmd === "learn-take"), "taken from the extension");
    assert(!ext.jobs.some((j) => j.cmd === "learn-drop"), "never just dropped (even with --done)");
    const led = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
    const e = led.find((x: any) => x.id === id);
    assertEquals([e.site, e.status, e.source], ["kimi", "active", "learn"]);
    assert(e.pointers.some((p: any) => p.store === "keychain"), "in the recovery store");
    assert(!JSON.stringify(led).includes(key), "the ledger holds no value");
    assert((e.history ?? []).some((h: any) => h.event === "minted"), "its history starts like any key Keystand made");
    const kc = JSON.parse(await Deno.readTextFile(`${fake.state}/security.json`));
    assert(Object.values(kc.items ?? {}).some((v: any) => v.value === key), "the Keychain copy holds the key");
  } finally {
    await ext.stop();
    await t.h.stop();
    Deno.env.set("PATH", oldPath);
  }
});

Deno.test("helper: check - recovery store read in memory, baked hosts called by the helper, others by the extension", async () => {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-check-" });
  const fake = await fakeTools(home);
  const oldPath = Deno.env.get("PATH")!;
  Deno.env.set("PATH", fake.path);
  const key = "gsk_" + "fake0".repeat(10);
  // Phase 4: the check reads through the stores (Flow.readAny), which verifies the value against the entry's sha256
  const sha = async (v: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))].map((b) =>
      b.toString(16).padStart(2, "0")
    ).join("");
  await Deno.writeTextFile(
    `${fake.state}/security.json`,
    JSON.stringify({ items: { "keyrack|groq:c3d4e5f6a1b2": { value: key } } }),
  );
  const calls: [string, string | null][] = [];
  const fetchFn = ((url: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    calls.push([String(url), h.get("Authorization")]);
    return Promise.resolve(new Response("{}", { status: String(url).includes("groq") ? 200 : 401 }));
  }) as typeof fetch;
  const t = await boot({ fetchFn });
  try {
    const entries = [
      {
        v: 2,
        id: "c3d4e5f6a1b2",
        site: "groq",
        status: "active",
        hint: "gsk_…",
        sha256: await sha(key),
        pointers: [{ store: "keychain", loc: "groq:c3d4e5f6a1b2", scope: {}, at: "2026-12-03T00:00:00+00:00" }],
      },
      {
        v: 2,
        id: "aaaabbbbcccc",
        site: "openai",
        status: "active",
        hint: "sk-…",
        sha256: "3".repeat(64),
        pointers: [{ store: "op", loc: "x", scope: {}, at: "2026-12-03T00:00:00+00:00" }],
      },
      {
        v: 2,
        id: "ddddeeeeffff",
        site: "groq",
        status: "revoked",
        hint: "gsk_…",
        sha256: "4".repeat(64),
        pointers: [],
      },
    ];
    await Deno.writeTextFile(`${t.kr}/ledger.json`, JSON.stringify(entries));
    const r = await t.asCli("POST", "/check", {});
    assertEquals(r.status, 200);
    const by = Object.fromEntries(r.body.checks.map((c: any) => [c.key_id, c]));
    assertEquals(by.c3d4e5f6a1b2.validity, "valid");
    assertEquals(by.aaaabbbbcccc.validity, "unknown");
    assert(by.aaaabbbbcccc.why, "says why (op can't be read here)");
    assert(!("ddddeeeeffff" in by), "revoked keys aren't checked");
    assertEquals(calls, [["https://api.groq.com/openai/v1/models", `Bearer ${key}`]]);
    assert(!JSON.stringify(r.body).includes(key), "the key never comes back");
    const led = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
    assertEquals(led[0].validity, "valid");
    // two strikes: one "unauthorised" is not invalid; a second one 10+ minutes later is
    led[0].site = "groq";
    await Deno.writeTextFile(
      `${fake.state}/security.json`,
      JSON.stringify({ items: { "keyrack|groq:c3d4e5f6a1b2": { value: "gsk_" + "dead0".repeat(10) } } }),
    );
    const led2 = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
    led2[0].sha256 = await sha("gsk_" + "dead0".repeat(10)); // the copy changed (the site rolled it): same entry
    await Deno.writeTextFile(`${t.kr}/ledger.json`, JSON.stringify(led2));
    const deny = ((u: string | URL | Request) =>
      Promise.resolve(new Response("{}", { status: 401, headers: { "x-url": String(u) } }))) as typeof fetch;
    (t.h.o as any).fetchFn = deny;
    let r2 = await t.asCli("POST", "/check", { id: "c3d4" });
    assertEquals(r2.body.checks[0].validity, "unknown");
    let l2 = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
    assertEquals([l2[0].status, typeof l2[0].checkFailedAt], ["active", "string"]);
    r2 = await t.asCli("POST", "/check", { id: "c3d4" });
    assertEquals(r2.body.checks[0].validity, "unknown", "still within 10 minutes");
    l2[0].checkFailedAt = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    await Deno.writeTextFile(`${t.kr}/ledger.json`, JSON.stringify(l2));
    r2 = await t.asCli("POST", "/check", { id: "c3d4" });
    assertEquals(r2.body.checks[0].validity, "invalid");
    l2 = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
    assertEquals([l2[0].status, l2[0].checkFailedAt], ["invalid", undefined]);
    // invalid sticks: a later unauthorised, or an unclear answer, never downgrades it (the ledger is re-read on
    // every check, as after a helper restart); only a valid answer changes it
    for (
      const f of [
        deny,
        (() =>
          Promise.resolve(new Response("{}", { status: 500 }))) as typeof fetch,
      ]
    ) {
      (t.h.o as any).fetchFn = f;
      r2 = await t.asCli("POST", "/check", { id: "c3d4" });
      assertEquals(r2.body.checks[0].validity, "invalid", "stays invalid");
      l2 = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
      assertEquals([l2[0].status, l2[0].validity, l2[0].checkFailedAt], ["invalid", "invalid", undefined]);
    }
    (t.h.o as any).fetchFn = ((u: string | URL | Request) =>
      Promise.resolve(new Response("{}", { status: 200, headers: { "x-url": String(u) } }))) as typeof fetch;
    r2 = await t.asCli("POST", "/check", { id: "c3d4" });
    assertEquals(r2.body.checks[0].validity, "valid");
    l2 = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
    assertEquals([l2[0].status, l2[0].validity], ["active", "valid"]);
    assert(typeof led[0].checkedAt === "string");
    assert(!JSON.stringify(led).includes(key));
  } finally {
    Deno.env.set("PATH", oldPath);
    await t.h.stop();
  }
});

Deno.test("feed pull: verify, anti-rollback, disabled without a pinned key, refuses a bad signature", async () => {
  const dir = await Deno.makeTempDir({ prefix: "keyrack-deno-feed-" });
  allowTestRoots(dir);
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))));
  const trusted = { test: pub };
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/groq.json`));
  const bundle = async (version: number) => {
    const b = {
      format: 1,
      version,
      generatedAt: "x",
      commit: "x",
      minEngine: 2,
      recipes: { groq: { hash: await recipeHash(recipe), minEngine: 3, verified: "lifecycle", recipe } },
    };
    const data = new TextEncoder().encode(canonical(b));
    const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("Ed25519", kp.privateKey, data))));
    return [data, JSON.stringify({ sigs: [{ keyId: "test", alg: "Ed25519", sig }] })] as const;
  };
  let cur = await bundle(202612050000);
  const fetchFn =
    ((url: string | URL | Request) =>
      Promise.resolve(new Response(String(url).endsWith(".sig") ? cur[1] : cur[0], { status: 200 }))) as typeof fetch;
  assertEquals((await pullFeed(dir, { fetchFn, trusted: { UNSET: "" } })).status, "disabled"); // placeholder trust set disables
  assertEquals((await pullFeed(dir, { fetchFn, trusted })).status, "updated");
  assertEquals((await pullFeed(dir, { fetchFn, trusted })).status, "current");
  cur = await bundle(202601010000);
  assertEquals((await pullFeed(dir, { fetchFn, trusted })).status, "rollback");
  cur = [cur[0], JSON.stringify({ sigs: [{ keyId: "test", alg: "Ed25519", sig: btoa("x".repeat(64)) }] })];
  assertEquals((await pullFeed(dir, { fetchFn, trusted })).status, "invalid");
  const st = JSON.parse(await Deno.readTextFile(`${dir}/state.json`));
  assertEquals(st.lastVersion, 202612050000);
  assertEquals((await Deno.stat(`${dir}/recipes.json`)).mode! & 0o777, 0o600);

  // cache first: with an ETag the server answers 304 and nothing is downloaded or rewritten; the same bytes under a
  // new tag, or no tag at all, are "current" without fetching the signature; a missing cache file downloads again
  cur = await bundle(202612060000);
  const seen: string[] = [];
  let tag = '"a"';
  const tagged = ((url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    seen.push(u.endsWith(".sig") ? "sig" : (init?.headers as any)?.["If-None-Match"] ? "cond" : "data");
    if (!u.endsWith(".sig") && (init?.headers as any)?.["If-None-Match"] === tag) {
      return Promise.resolve(new Response(null, { status: 304 }));
    }
    return Promise.resolve(
      new Response(u.endsWith(".sig") ? cur[1] : cur[0], {
        status: 200,
        headers: u.endsWith(".sig") ? {} : { etag: tag },
      }),
    );
  }) as typeof fetch;
  assertEquals((await pullFeed(dir, { fetchFn: tagged, trusted })).status, "updated");
  seen.length = 0;
  assertEquals((await pullFeed(dir, { fetchFn: tagged, trusted })).status, "current");
  assertEquals(seen, ["cond"], "one conditional request, answered 304");
  tag = '"b"'; // the server's tag changed but the bytes are the same: no signature fetch, tag remembered
  seen.length = 0;
  assertEquals((await pullFeed(dir, { fetchFn: tagged, trusted })).status, "current");
  assertEquals(seen, ["cond"]);
  assertEquals(JSON.parse(await Deno.readTextFile(`${dir}/state.json`)).etag, '"b"');
  await Deno.remove(`${dir}/recipes.json`); // cache damaged: full download again
  seen.length = 0;
  assertEquals((await pullFeed(dir, { fetchFn: tagged, trusted })).status, "current");
  assert(seen.includes("sig"), "re-downloaded and verified");
  assert(await Deno.stat(`${dir}/recipes.json`).then(() => true, () => false));
});

Deno.test("CHECK_HOSTS (baked into the helper) = the static hosts of first-party recipes' check.url; templated (per-user) urls are always extension-side", async () => {
  const hosts = new Set<string>();
  for (const e of Deno.readDirSync(`${ROOT}/recipes`)) {
    if (!e.name.endsWith(".json")) continue;
    const r = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/${e.name}`));
    // A check whose note starts PENDING names an endpoint that no longer resolves: no dead host is baked in.
    if (String(r.check?.note ?? "").startsWith("PENDING")) continue;
    if (r.check?.url && !r.check.url.includes("$") && !r.check.url.includes("{var:")) {
      hosts.add(new URL(r.check.url).hostname);
    }
  }
  // a host baked ahead of its recipe stays only while that recipe is not in the locked recipes commit
  for (const [site, host] of Object.entries(CHECK_HOSTS_AHEAD)) {
    let published = false;
    try {
      await Deno.stat(`${ROOT}/recipes/${site}.json`);
      published = true;
    } catch { /* not in recipes/ yet */ }
    assert(!published, `${site} is in recipes/ now: drop it from CHECK_HOSTS_AHEAD (its own check host stays baked)`);
    hosts.add(host);
  }
  assertEquals([...CHECK_HOSTS].sort(), [...hosts].sort());
});

Deno.test("CHECK_HOSTS_AHEAD: the 2026-12-22 handoff and navmodel S5 recipes' check hosts are baked (cap, openstatus, kan, healthchecks, typebot, fish-audio, kong-konnect, teable, tolgee published; databuddy, morph, bazaarlink, mixlayer since 1.1.10); youcom has no check to bake", () => {
  assertEquals(CHECK_HOSTS_AHEAD, {
    cometapi: "api.cometapi.com",
    courier: "api.courier.com",
    goldrush: "api.covalenthq.com",
    notte: "api.notte.cc",
    nscale: "inference.api.nscale.com",
    databuddy: "api.databuddy.cc",
    morph: "api.morphllm.com",
    bazaarlink: "api.bazaarlink.ai",
    mixlayer: "mixlayer.ai",
  });
  for (const h of Object.values(CHECK_HOSTS_AHEAD)) assert(CHECK_HOSTS.includes(h), h);
  assert(!("youcom" in CHECK_HOSTS_AHEAD));
});

Deno.test("fill rules and sensitive hosts (helper side)", () => {
  for (const ok of ["{label}", "{date+90}", "ci runner", "{label}-{date}"]) assertEquals(fillProblem(ok), null, ok);
  for (
    const bad of [
      "someone" + "@example.com",
      "https://x.example",
      "evil.com/x",
      "{token}",
      "{date+0}",
      "abc" + "1".repeat(8),
    ]
  ) {
    assert(fillProblem(bad), bad);
  }
  for (
    const h of [
      "https://mail.google.com",
      "https://www.chase.com",
      "https://my.1password.com",
      "https://bank.example.com",
      "https://banking.example.org",
    ]
  ) {
    assert(sensitiveHost(h), h);
  }
  for (const h of ["https://platform.openai.com", "https://openrouter.ai", "https://dash.cloudflare.com"]) {
    assert(!sensitiveHost(h), h);
  }
});

Deno.test("helper: compat - X-Keyrack* and X-KeyGal* headers (an extension or CLI from before the rename) still work", async () => {
  const t = await boot();
  try {
    for (const P of ["X-Keystand", "X-Keyrack", "X-KeyGal"]) {
      // the CLI token under each spelling
      const r = await fetch(`${t.base}/profiles`, { headers: { [P]: "1", [`${P}-Token`]: t.cli } });
      assertEquals(r.status, 200, P);
      await r.body?.cancel();
      // the marker alone decides 403 vs 401
      const n = await fetch(`${t.base}/next`, { headers: { [P]: "1", ...EXT } });
      assertEquals(n.status, 401, P);
      await n.body?.cancel();
    }
    // no marker under any spelling: 403
    const r = await fetch(`${t.base}/profiles`, { headers: { "X-Keyring": "1", "X-Keystand-Token": t.cli } });
    assertEquals(r.status, 403);
    await r.body?.cancel();
    // a paired extension polling with old headers gets its jobs, and its profile/engine are read
    const token = "cd".repeat(32);
    const code = String(100000 + Math.floor(Math.random() * 899999));
    await t.call("POST", "/pair/request", { code, token, profile: "old@example.com", engine: 7, version: "0.1" }, EXT);
    assertEquals((await t.asCli("POST", "/pair/confirm", { code })).status, 200);
    for (const P of ["X-Keyrack", "X-KeyGal"]) {
      const nx = fetch(`${t.base}/next`, {
        headers: { [P]: "1", [`${P}-Token`]: token, [`${P}-Profile`]: "old@example.com", [`${P}-Engine`]: "7", ...EXT },
      });
      const st = (await nx).status;
      assert(st === 200 || st === 204, `${P}: ${st}`);
      const prof = await t.asCli("GET", "/profiles");
      assert(JSON.stringify(prof.body).includes("old@example.com"), `${P}: profile recorded`);
      await (await nx).body?.cancel();
    }
  } finally {
    await t.h.stop();
  }
});

// {b64(...)} in check.value: base64 of the inside ({key}, $ENV_VAR, literal text) -- HTTP Basic for
// atlassian-style checks. The values below ("user@example.com", "testtoken") are fixtures, not secrets.
Deno.test("expandCheckValue: Basic b64 template, missing env, malformed {b64(", () => {
  const env: EnvGet = (n) => ({ ATLASSIAN_EMAIL: "user@example.com" } as Record<string, string>)[n];
  const [value, why] = expandCheckValue("Basic {b64($ATLASSIAN_EMAIL:{key})}", "testtoken", env);
  assertEquals(why, null);
  assertEquals(value, "Basic dXNlckBleGFtcGxlLmNvbTp0ZXN0dG9rZW4=");
  assertEquals(expandCheckValue("Bearer {key}", "k", env), ["Bearer k", null]);
  assertEquals(
    expandCheckValue("Basic {b64($ATLASSIAN_EMAIL:{key})}", "k", () => undefined),
    [null, "check.value needs the env var(s) $ATLASSIAN_EMAIL (unset or empty)"],
  );
  const [malformed, malformedWhy] = expandCheckValue("Basic {b64($ATLASSIAN_EMAIL:{key}", "k", env);
  assertEquals(malformed, null);
  assertEquals(malformedWhy, "check.value: {b64( template never closes");
});

Deno.test("preExpandForExtension: resolves the b64 template before dispatch, passes plain templates through", () => {
  const env: EnvGet = (n) => ({ ATLASSIAN_EMAIL: "user@example.com" } as Record<string, string>)[n];
  const recipe = {
    domains: ["api.atlassian.com"],
    check: {
      url: "https://api.atlassian.com/me",
      header: "Authorization",
      value: "Basic {b64($ATLASSIAN_EMAIL:{key})}",
    },
  };
  const [pre, why] = preExpandForExtension(recipe, "testtoken", env);
  assertEquals(why, null);
  assertEquals(pre!.check.value, "Basic dXNlckBleGFtcGxlLmNvbTp0ZXN0dG9rZW4=");
  const [plain] = preExpandForExtension({ ...recipe, check: { ...recipe.check, value: "Bearer {key}" } }, "k", env);
  assertEquals(plain!.check.value, "Bearer {key}", "nothing to resolve: the recipe goes as is");
  const [none, noneWhy] = preExpandForExtension(recipe, "k", () => undefined);
  assertEquals(none, null);
  assert(noneWhy!.includes("ATLASSIAN_EMAIL"), noneWhy!);
});

// check.url expands the same $VAR / ${VAR} env refs (site-scoped checks); the on-domain guard runs on the
// EXPANDED url. The values below ("acme", "user@example.com") are fixtures, not secrets.
Deno.test("expandEnvVars: check.url refs, UPPER_CASE-only bare form, missing env refuses", () => {
  const env: EnvGet = (n) => ({ ATLASSIAN_SITE: "acme" } as Record<string, string>)[n];
  assertEquals(
    expandEnvVars("https://$ATLASSIAN_SITE.atlassian.net/rest/api/3/myself", env, "check.url")[0],
    "https://acme.atlassian.net/rest/api/3/myself",
  );
  assertEquals(
    expandEnvVars("https://x.test/p?$select=a", () => undefined, "check.url")[0],
    "https://x.test/p?$select=a",
    "bare lower-case $word stays literal",
  );
  assertEquals(expandEnvVars("https://${site}.atlassian.net/", () => undefined, "check.url"), [
    null,
    "check.url names the env var(s) $site, which a check may not read",
  ], "braced any-case is a ref (and off the allowlist: never read)");
  assertEquals(expandEnvVars("https://$ATLASSIAN_SITE.atlassian.net/", () => undefined, "check.url"), [
    null,
    "check.url needs the env var(s) $ATLASSIAN_SITE (unset or empty)",
  ]);
});

Deno.test("preExpandForExtension: resolves a templated check.url and value; unset url env refuses dispatch", () => {
  const env: EnvGet = (n) =>
    ({ ATLASSIAN_SITE: "acme", ATLASSIAN_EMAIL: "user@example.com" } as Record<string, string>)[n];
  const recipe = {
    domains: ["atlassian.net"],
    check: {
      url: "https://$ATLASSIAN_SITE.atlassian.net/rest/api/3/myself",
      header: "Authorization",
      value: "Basic {b64($ATLASSIAN_EMAIL:{key})}",
    },
  };
  const [pre, why] = preExpandForExtension(recipe, "testtoken", env);
  assertEquals(why, null);
  assertEquals(pre!.check.url, "https://acme.atlassian.net/rest/api/3/myself");
  assertEquals(pre!.check.value, "Basic dXNlckBleGFtcGxlLmNvbTp0ZXN0dG9rZW4=");
  const [none, noneWhy] = preExpandForExtension(
    recipe,
    "k",
    (n) => (n === "ATLASSIAN_EMAIL" ? "user@example.com" : undefined),
  );
  assertEquals(none, null, "unset site var: nothing dispatched");
  assertEquals(noneWhy, "check.url needs the env var(s) $ATLASSIAN_SITE (unset or empty)");
});

// ---- drive on sign-in pages (docs/agent-sign-in.md "Driving sign-in pages") ----
Deno.test("helper: drive on sign-in pages - every drive job carries the profile's policy; signin; nothing recorded", async () => {
  const t = await boot();
  // the human's settings: sign_in off for this profile (the global default stays on)
  await Deno.writeTextFile(
    `${t.kr}/config.json`,
    JSON.stringify({ policy: { sign_up: false }, profilePolicy: { "me@example.com": { sign_in: false } } }),
  );
  const fake = await pairFake(t, (job) => {
    if (job.cmd === "signin") {
      return {
        data: {
          status: job.args.policy.sign_in ? "ok" : "stopped",
          route: job.args.route,
          events: [
            { event: "signin", route: "sso", outcome: "stopped", reason: "policy", line: "x", text: "page text" },
            { event: "signin", route: "bogus", outcome: "ok" },
          ],
        },
      };
    }
    if (job.cmd === "snapshot") {
      return {
        data: {
          status: "login",
          where: "site",
          page: "sign-in",
          need: "sign_in",
          message: "The tab is on a sign-in page and this Chrome profile's policy has sign_in off",
          policy: { ...job.args.policy, extra: "dropped" },
          next: null,
          text: "never passed on",
        },
      };
    }
    if (job.cmd === "fill" && job.args.raw === "{email}") {
      return { data: { status: "ok", url: "https://platform.openai.com/login", signin: { page: "sign-in" } } };
    }
    if (job.cmd === "click") {
      return { error: "click e9 refused on a sign-in page: x", errorInfo: { kind: "signin-refused" } };
    }
    return { data: { status: "ok", url: "https://platform.openai.com/x" } };
  });
  try {
    await t.asCli("POST", "/learn/start", { site: "openai" });
    const snap = await t.asCli("POST", "/drive/snapshot", {});
    assertEquals(snap.status, 200);
    assertEquals(snap.body.status, "login");
    assertEquals(snap.body.policy.sign_in, false, "the profile's own value, computed at hand-out");
    assert(!("extra" in snap.body.policy) && !("text" in snap.body), "only the fixed fields");
    assert(String(snap.body.learn).includes("keystand signin"), "the learn flow says what to run");
    assertEquals(fake.jobs.at(-1).args.policy.sign_in, false);
    // signin: the route and the sender are validated; events come back as fixed lines only
    assertEquals((await t.asCli("POST", "/drive/signin", { route: "password" })).status, 400);
    assertEquals((await t.asCli("POST", "/drive/signin", { emailFrom: "not a sender" })).status, 400);
    for (const other of ["github.com", "chase.com", "openai.com.evil.example"]) {
      const no = await t.asCli("POST", "/drive/signin", { route: "email", emailFrom: other });
      assertEquals([no.status, no.body.kind], [403, "signin-refused"], other);
    }
    const si = await t.asCli("POST", "/drive/signin", { route: "email", emailFrom: "Mail.OpenAI.com" });
    assertEquals(si.status, 200);
    assertEquals(si.body.status, "stopped");
    assertEquals(si.body.events, ["signin: sso stopped (policy)"]);
    const sj = fake.jobs.at(-1);
    assertEquals([sj.cmd, sj.args.route, sj.args.session.signIn.emailCode.from], [
      "signin",
      "email",
      "mail.openai.com",
    ]);
    assertEquals(sj.args.policy.sign_in, false, "no job carries a policy looser than its profile's");
    // {email} passes the helper's fill rules (the extension renders and checks it) and is never recorded
    const before = (await t.asCli("GET", "/learn")).body.steps?.length ?? 0;
    const f = await t.asCli("POST", "/drive/fill", { ref: "e2", value: "{email}" });
    assertEquals(f.status, 200);
    assertEquals(f.body.learn.recorded, false);
    assertEquals((await t.asCli("GET", "/learn")).body.steps?.length ?? 0, before, "no step recorded");
    assertEquals((await t.asCli("POST", "/drive/fill", { ref: "e2", value: "me@example.com" })).status, 403);
    const c = await t.asCli("POST", "/drive/click", { ref: "e9" });
    assertEquals([c.status, c.body.kind], [403, "signin-refused"]);
  } finally {
    await fake.stop();
    await t.h.stop();
  }
});

// ---- emailed-code sender discovery (docs/agent-sign-in.md "Finding the code's sender") ----
Deno.test("helper: signin found the code's sender -> `sender: <domain>`, kept for the session's {code} fills and the learned recipe", async () => {
  const t = await boot();
  let answer: any = null;
  const fake = await pairFake(t, (job) => {
    if (job.cmd === "signin") return answer;
    return { data: { status: "ok", url: "https://platform.openai.com/x" } };
  });
  try {
    await t.asCli("POST", "/learn/start", { site: "openai" });
    // an address (a personal part) is never taken as the sender, only a domain
    answer = {
      data: {
        status: "stopped",
        route: "email",
        events: [{ event: "code sender", domain: "person@mail.example.com", line: "sender: person@mail.example.com" }, {
          event: "signin",
          route: "email-code",
          outcome: "stopped",
          reason: "code-sender-ambiguous",
        }],
      },
    };
    const bad = await t.asCli("POST", "/drive/signin", { route: "email" });
    assertEquals(bad.status, 200);
    assertEquals(bad.body.events, ["signin: email-code stopped (code-sender-ambiguous)"]);
    assert(!("sender" in bad.body) && !JSON.stringify(bad.body).includes("person@"));
    assertEquals((await t.asCli("GET", "/learn")).body.emailFrom, undefined);
    answer = {
      data: {
        status: "ok",
        route: "email",
        events: [
          { event: "code sender", domain: "Mail.Moonshot.CN", line: "x" },
          { event: "signin", route: "email-code", outcome: "ok", line: "x" },
        ],
      },
    };
    const ok = await t.asCli("POST", "/drive/signin", { route: "email" });
    assertEquals(ok.status, 200);
    assertEquals(ok.body.sender, "mail.moonshot.cn");
    assertEquals(ok.body.events, ["signin: email-code ok", "sender: mail.moonshot.cn"]);
    assertEquals((await t.asCli("GET", "/learn")).body.emailFrom, "mail.moonshot.cn", "learn finish writes it");
    await t.asCli("POST", "/drive/snapshot", {});
    assertEquals(fake.jobs.at(-1).args.session.signIn.emailCode.from, "mail.moonshot.cn", "later {code} fills use it");
  } finally {
    await fake.stop();
    await t.h.stop();
  }
});
