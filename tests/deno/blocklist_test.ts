// The signed block list (src/core/blocklist.ts, the feed's kill-switch): only a verified bundle's list applies; a
// tampered or rolled-back feed changes nothing; a feed without the field keeps the list in force (an explicit empty
// list lifts it); the helper refuses blocked sites before anything runs (kind "blocked", no job, no key sent); the CLI
// says so in one line; the feed build leaves blocked recipes out; the docs say what the code does.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, deadPort, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { canonical, recipeHash } from "../../src/core/pyjson.ts";
import { pullFeed } from "../../src/helper/feedpull.ts";
import { startHelper } from "../../src/helper/server.ts";
import {
  activeBlocklist,
  BLOCK_CACHE,
  BLOCK_REASONS,
  blockMessage,
  matchBlock,
  parseBlocklist,
  selfBlocked,
} from "../../src/core/blocklist.ts";
import { cmdFeedBlocklist } from "../../src/cli/blocklist.ts";
import * as pub from "../../tools/feed_publish.ts";

allowTestRoots();
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
const GROQ = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/groq.json`));

async function signer() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pub = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))));
  const bundle = async (version: number, extra: Record<string, unknown> = {}) => {
    const b = {
      format: 1,
      version,
      generatedAt: "x",
      commit: "x",
      minEngine: 2,
      recipes: {},
      ...extra,
    };
    const data = new TextEncoder().encode(canonical(b));
    const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("Ed25519", kp.privateKey, data))));
    return [data, JSON.stringify({ sigs: [{ keyId: "test", alg: "Ed25519", sig }] })] as [Uint8Array, string];
  };
  return { trusted: { test: pub }, bundle };
}

const served = (cur: { v: [Uint8Array, string] }) =>
  ((url: string | URL | Request) =>
    Promise.resolve(
      new Response((String(url).endsWith(".sig") ? cur.v[1] : cur.v[0]) as BodyInit, { status: 200 }),
    )) as typeof fetch;

const BLOCK_GROQ = [{ site: "groq", reason: "unsafe-recipe", since: "2026-12-14" }];

Deno.test("block list: entries are validated as a whole (fixed reasons, no free text, '*' only with a domain)", () => {
  assertEquals(parseBlocklist(BLOCK_GROQ), BLOCK_GROQ);
  assertEquals(parseBlocklist([]), []);
  assertEquals(parseBlocklist(undefined), null, "absent: the previous list stays");
  assertEquals(parseBlocklist([{ site: "groq", reason: "because I said so", since: "2026-12-14" }]), null);
  assertEquals(parseBlocklist([...BLOCK_GROQ, { site: "*", reason: "compromised", since: "2026-12-14" }]), null);
  assertEquals(parseBlocklist([{ site: "groq", recipe: "abc", reason: "other", since: "2026-12-14" }]), null);
  assertEquals(
    parseBlocklist([{ site: "*", domain: "evil.example", reason: "compromised", since: "2026-12-14", note: "x" }]),
    [{ site: "*", domain: "evil.example", reason: "compromised", since: "2026-12-14" }],
    "unknown fields dropped, never shown",
  );
  const msg = blockMessage("groq", BLOCK_GROQ[0]);
  assert(!msg.includes("\n") && msg.includes("unsafe-recipe") && msg.includes(BLOCK_REASONS["unsafe-recipe"]), msg);
});

Deno.test("block list: matching by site, recipe hash and domain (subdomains too)", async () => {
  const hash = await recipeHash(GROQ);
  assert(await matchBlock(BLOCK_GROQ, { site: "groq", recipe: GROQ }));
  assertEquals(await matchBlock(BLOCK_GROQ, { site: "openai", recipe: GROQ }), null);
  const byHash = [{ site: "groq", recipe: hash, reason: "broken-recipe", since: "2026-12-14" }];
  assert(await matchBlock(byHash, { site: "groq", recipe: GROQ }), "the hash is computed when not given");
  assertEquals(
    await matchBlock(byHash, { site: "groq", recipe: { ...GROQ, envVar: "OTHER" } }),
    null,
    "a fixed recipe",
  );
  const dom = [{ site: "*", domain: "groq.com", reason: "compromised", since: "2026-12-14" }];
  assert(await matchBlock(dom, { site: "groq", recipe: GROQ }), "console.groq.com is on groq.com");
  assert(await matchBlock(dom, { site: "x", hosts: ["api.groq.com"] }));
  assertEquals(await matchBlock(dom, { site: "x", hosts: ["notgroq.com"] }), null);
});

Deno.test("block list: signed list applied; tampered and rolled-back feeds ignored; a feed without the field keeps it", async () => {
  const dir = await Deno.makeTempDir({ prefix: "keystand-block-" });
  allowTestRoots(dir);
  const s = await signer();
  const places = { feedDir: dir, bundled: null };
  const cur = { v: await s.bundle(202612140000, { blocklist: BLOCK_GROQ }) };
  const fetchFn = served(cur);
  assertEquals((await pullFeed(dir, { fetchFn, trusted: s.trusted })).status, "updated");
  let a = await activeBlocklist(places, s.trusted);
  assertEquals([a.entries, a.version], [BLOCK_GROQ, 202612140000]);
  assertEquals(await activeBlocklist(places, { other: s.trusted.test.replace(/^./, "A") }).then((x) => x.entries), []);

  // tampered: the list changed after signing -> the pull is refused, the verified list stays
  const [data, sig] = await s.bundle(202612150000, { blocklist: BLOCK_GROQ });
  const text = new TextDecoder().decode(data);
  assert(text.includes('"groq"'));
  const forged = new TextEncoder().encode(text.replace('"groq"', '"grok"'));
  cur.v = [forged, sig];
  assertEquals((await pullFeed(dir, { fetchFn, trusted: s.trusted })).status, "invalid");
  assertEquals((await activeBlocklist(places, s.trusted)).entries, BLOCK_GROQ);
  // a forged local cache file is ignored on read (it never verifies)
  const keep = [await Deno.readFile(`${dir}/${BLOCK_CACHE}`), await Deno.readFile(`${dir}/${BLOCK_CACHE}.sig`)];
  await Deno.writeFile(`${dir}/${BLOCK_CACHE}`, forged);
  await Deno.writeTextFile(`${dir}/${BLOCK_CACHE}.sig`, sig);
  assertEquals((await activeBlocklist(places, s.trusted)).entries, BLOCK_GROQ, "recipes.json still carries it");
  await Deno.writeFile(`${dir}/${BLOCK_CACHE}`, keep[0]);
  await Deno.writeFile(`${dir}/${BLOCK_CACHE}.sig`, keep[1]);

  // rolled back: an older, validly signed feed with an empty list is refused
  cur.v = await s.bundle(202601010000, { blocklist: [] });
  assertEquals((await pullFeed(dir, { fetchFn, trusted: s.trusted })).status, "rollback");
  assertEquals((await activeBlocklist(places, s.trusted)).entries, BLOCK_GROQ);

  // stale: a newer feed without the field (or with a malformed one) keeps the last verified list in force
  cur.v = await s.bundle(202612160000);
  assertEquals((await pullFeed(dir, { fetchFn, trusted: s.trusted })).status, "updated");
  a = await activeBlocklist(places, s.trusted);
  assertEquals([a.entries, a.version, a.source], [BLOCK_GROQ, 202612140000, "block-cache"]);
  cur.v = await s.bundle(202612170000, { blocklist: [{ site: "groq", reason: "free text here", since: "x" }] });
  assertEquals((await pullFeed(dir, { fetchFn, trusted: s.trusted })).status, "updated");
  assertEquals((await activeBlocklist(places, s.trusted)).entries, BLOCK_GROQ);

  // fetch failures change nothing
  const down = (() => Promise.reject(new TypeError("offline"))) as typeof fetch;
  assertEquals((await pullFeed(dir, { fetchFn: down, trusted: s.trusted })).status, "fetch-failed");
  assertEquals((await activeBlocklist(places, s.trusted)).entries, BLOCK_GROQ);

  // an explicit empty list in a newer feed lifts it
  cur.v = await s.bundle(202612180000, { blocklist: [] });
  assertEquals((await pullFeed(dir, { fetchFn, trusted: s.trusted })).status, "updated");
  a = await activeBlocklist(places, s.trusted);
  assertEquals([a.entries, a.version], [[], 202612180000]);
});

Deno.test("helper: a blocked site gets no job, no reuse check and no key sent (kind blocked, reason code only)", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-block-helper-" });
  allowTestRoots(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(kr, { recursive: true });
  const s = await signer();
  const cur = { v: await s.bundle(202612140000, { blocklist: BLOCK_GROQ }) };
  assertEquals((await pullFeed(`${kr}/feed`, { fetchFn: served(cur), trusted: s.trusted })).status, "updated");
  const calls: string[] = [];
  const fetchFn = ((u: string | URL | Request) => {
    calls.push(String(u));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 1,
    jobSeconds: 3,
    feedEverySeconds: null,
    trusted: s.trusted,
    fetchFn,
    log: () => {},
  });
  try {
    const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
    const post = async (path: string, body: unknown, method = "POST") => {
      const r = await fetch(`http://127.0.0.1:${h.port}${path}`, {
        method,
        headers: { "X-Keystand": "1", "X-Keystand-Token": cli, "Content-Type": "application/json" },
        body: method === "POST" ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json() };
    };
    let r = await post("/p4/get", { site: "groq", env: `${home}/.env` });
    assertEquals([r.status, r.body.kind, r.body.blocked.reason], [403, "blocked", "unsafe-recipe"]);
    assert(!r.body.error.includes("\n"), "one line");
    assert(!(await Deno.stat(`${home}/.env`).then(() => true, () => false)), "nothing delivered");
    r = await post("/p4/checkvalue", { site: "groq", key: "gsk_" + "fake0".repeat(10) });
    assertEquals([r.status, r.body.kind], [403, "blocked"]);
    r = await post("/recipes/groq", null, "GET");
    assertEquals([r.status, r.body.kind], [403, "blocked"], "a popup run gets no recipe");
    // every job path: refused in dispatch, nothing queued for the extension
    const d = await h.dispatch("keyrows", { url: GROQ.keysPage, recipe: GROQ }, { site: "groq", seconds: 2 });
    assertEquals([d.kind, d.errorInfo.kind, d.errorInfo.action], ["blocked", "blocked", "keyrows"]);
    assertEquals(h.jobs.items.length, 0);
    // the stored-key check (keystand check) never sends the key to a blocked site's endpoint
    const [v, why] = await h.verdictFor(GROQ, "gsk_" + "fake0".repeat(10), "groq");
    assertEquals(v, null);
    assert(String(why).includes("blocked"), String(why));
    assertEquals(calls, [], "no request reached the site");
    // another site is untouched
    r = await post("/recipes/openai", null, "GET");
    assert(r.status !== 403, JSON.stringify(r.body).slice(0, 200));
  } finally {
    await h.stop();
  }
});

Deno.test("CLI: get on a blocked site prints one plain line and exits 1; --json carries reason blocked", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keystand`);
  const ac = new AbortController();
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, signal: ac.signal, onListen: () => {} }, async (r) => {
    await r.body?.cancel();
    return Response.json({
      error: blockMessage("groq", BLOCK_GROQ[0]),
      kind: "blocked",
      blocked: { site: "groq", reason: "unsafe-recipe", since: "2026-12-14" },
    }, { status: 403 });
  });
  try {
    const env = { env: { KEYSTAND_NEXT_PORT: String(srv.addr.port) } };
    const t = await tsCli(["get", "groq", "--env", `${h}/.env`], h, h, env);
    assertEquals(t.code, 1, t.stderr);
    const line = t.stderr.split("\n").find((l) => l.includes("switched off"));
    assert(
      line && line.startsWith("keystand: failed: groq is switched off") && line.includes("unsafe-recipe"),
      t.stderr,
    );
    const j = await tsCli(["get", "groq", "--json", "--env", `${h}/.env`], h, h, env);
    const res = JSON.parse(j.stdout);
    assertEquals([j.code, res.status, res.reason, res.blocked.reason], [1, "error", "blocked", "unsafe-recipe"]);
  } finally {
    ac.abort();
    await srv.finished;
  }
  // no helper at all: feed blocklist still reads the local signed list (here: none)
  const port = String(deadPort());
  const b = await tsCli(["feed", "blocklist"], h, h, { env: { KEYSTAND_NEXT_PORT: port } });
  assertEquals(b.code, 0, b.stderr);
  assert(b.stdout.includes("no blocks in force"), b.stdout);
});

Deno.test("CLI: feed blocklist lists the signed entries (text and --json); there is no command to lift one", async () => {
  const dir = await Deno.makeTempDir({ prefix: "keystand-block-cli-" });
  allowTestRoots(dir);
  const s = await signer();
  const cur = { v: await s.bundle(202612140000, { blocklist: BLOCK_GROQ }) };
  await pullFeed(dir, { fetchFn: served(cur), trusted: s.trusted });
  const lines: string[] = [];
  const c: any = { places: { feedDir: dir, bundled: null }, out: (x = "") => lines.push(x), err: () => {} };
  assertEquals(await cmdFeedBlocklist(c, {}, s.trusted), 0);
  assert(lines[0].includes("1 block(s) in force") && lines[0].includes("202612140000"), lines[0]);
  assert(lines[1].includes("groq") && lines[1].includes("unsafe-recipe"), lines[1]);
  lines.length = 0;
  await cmdFeedBlocklist(c, { "--json": true }, s.trusted);
  const j = JSON.parse(lines.join("\n"));
  assertEquals([j.schema, j.version, j.entries], ["keystand.blocklist/1", 202612140000, BLOCK_GROQ]);
  const main = await Deno.readTextFile(`${ROOT}/src/cli/main.ts`);
  assert(!/blocklist (rm|remove|unblock|ignore|clear)/.test(main), "no local override command");
});

Deno.test("feed build: --block leaves the recipe out and signs the list; a self-blocking bundle and bad reasons fail", async () => {
  const a = await pub.buildBundle({ version: 202612140000, commit: "test", blocks: ["groq:unsafe-recipe"] });
  const b = JSON.parse(new TextDecoder().decode(a.bytes));
  assertEquals(b.blocklist, [{ site: "groq", reason: "unsafe-recipe", since: "2026-12-14" }]);
  assert(!b.recipes.groq && a.skipped.includes("groq.json (blocked)"), a.skipped.join(", "));
  assertEquals(await selfBlocked(b), []);
  const plain = JSON.parse(new TextDecoder().decode((await pub.buildBundle({ version: 202612140000 })).bytes));
  assert(!("blocklist" in plain), "no file and no --block: no field (installed helpers keep their list)");
  assertEquals(await selfBlocked({ ...plain, blocklist: BLOCK_GROQ }), plain.recipes.groq ? ["groq"] : []);
  await assertRejects(
    () => pub.buildBundle({ version: 202612140000, blocks: ["groq:because"] }),
    "--block groq:because",
  );
  const home = await tempHome();
  await Deno.writeTextFile(`${home}/bl.json`, JSON.stringify([]));
  const e = await pub.buildBundle({ version: 202612140000, blocklistFile: `${home}/bl.json` });
  assertEquals(JSON.parse(new TextDecoder().decode(e.bytes)).blocklist, [], "an explicit empty list lifts blocks");
  await Deno.writeTextFile(`${home}/bad.json`, JSON.stringify([{ site: "groq", reason: "x", since: "2026-12-14" }]));
  await assertRejects(() => pub.buildBundle({ version: 202612140000, blocklistFile: `${home}/bad.json` }));
});

Deno.test("docs: the block list's reasons, command, runbook and limits are documented where the code says", async () => {
  const recipes = await Deno.readTextFile(`${ROOT}/docs/recipes.md`);
  const release = await Deno.readTextFile(`${ROOT}/docs/release.md`);
  const security = await Deno.readTextFile(`${ROOT}/SECURITY.md`);
  const cliDoc = await Deno.readTextFile(`${ROOT}/docs/cli.md`);
  for (const r of Object.keys(BLOCK_REASONS)) assert(recipes.includes(`\`${r}\``), `docs/recipes.md names ${r}`);
  assert(recipes.includes("keystand feed blocklist") && cliDoc.includes("feed blocklist"), "the command");
  assert(release.includes("--block") && /emergency block/i.test(release), "the runbook");
  assert(/block list/i.test(security) && security.includes("never by the extension"), "SECURITY.md");
  assert(/no local (override|command)/i.test(recipes), "why there is no local override");
});
