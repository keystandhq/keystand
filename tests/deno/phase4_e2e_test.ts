// Phase 4 end to end: keystand really gets keys. The keystand helper (in process, random port, temp HOME)
// drives the REAL extension background.js under Node (tests/fake_extension.js) on the mock dashboard's "lifecycle"
// variant (tests/mockdash.js: rows with head+tail masks and a Revoke button). The CLI (a child `deno run` of
// src/cli/main.ts, the same temp HOME, fake store CLIs first on PATH) runs:
//   get mockdash (mint through the extension -> .env + the fake Keychain, row pinned by the creation diff)
//   -> check (the recipe's check endpoint, in the extension) -> revoke --yes (row-scoped revoke on the page, then
//   every copy deleted) ; then `learn test mockdash --full` (create -> check -> revoke, nothing stored).
// No output and no ledger byte ever holds the key. Nothing here talks to 8798/8799, ~/.keyrack or the Keychain.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, writeFakeWrappers } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { lintV2 } from "../../src/core/recipe/lint_v2.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]); // the made-up fixture site gets checks as a registry site would
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const FAKE_KEY = "mk_" + "fake0".repeat(8) + "9z";
const FAKE_TOOLS = ["security", "secret-tool", "op", "bw", "pass", "doppler", "gh", "vercel", "wrangler", "fly"];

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

async function lines(stream: ReadableStream<Uint8Array>, pred: (l: string) => boolean, ms = 30000): Promise<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const hit = buf.split("\n").find(pred);
    if (hit) {
      reader.releaseLock();
      return hit;
    }
  }
  throw new Error("timed out: " + buf);
}

async function setup() {
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-p4e2e-" });
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  const recipe = v1ToV2(structuredClone(V1));
  const [errs] = lintV2(recipe, "mockdash", { registry: REG });
  assertEquals(errs, [], "the test recipe lints");
  await Deno.writeTextFile(`${kr}/recipes/mockdash.json`, JSON.stringify(recipe, null, 2));
  // the key type, so identify/link can grade mockdash values (the user's catalog dir, merged with patterns/)
  await Deno.mkdir(`${kr}/patterns`);
  await Deno.writeTextFile(
    `${kr}/patterns/mockdash.json`,
    JSON.stringify({
      format: 1,
      site: "mockdash",
      keyTypes: [{
        id: "mockdash.api",
        site: "mockdash",
        displayName: "Mockdash API key",
        secret: true,
        regex: "mk_[A-Za-z0-9]{40,44}",
        prefixes: ["mk_"],
        length: { min: 43, max: 47 },
        alphabet: "base62",
        prefixCollisions: [],
        envVars: ["MOCKDASH_API_KEY"],
        display: { shape: "HEAD_TAIL", head: 4, tail: 4 },
        confidence: "docs",
        sources: [],
      }],
    }),
  );
  // fake store CLIs (tests/fakes/fakecli.ts) first on PATH, for the helper (this process) and the CLI child
  const fakebin = `${home}/fakebin`, state = `${home}/fakestate`;
  await Deno.mkdir(fakebin);
  await Deno.mkdir(state);
  await writeFakeWrappers(fakebin, state, FAKE_TOOLS);
  const oldPath = Deno.env.get("PATH") ?? "", oldHome = Deno.env.get("HOME");
  Deno.env.set("PATH", `${fakebin}:${oldPath}`);
  Deno.env.set("HOME", home);
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: null, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 60,
    approvalSeconds: 8,
    feedEverySeconds: null,
    log: () => {},
  });
  const cliTok = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const variant = `${home}/variant`;
  await Deno.writeTextFile(variant, "lifecycle");
  const ext = new Deno.Command("node", {
    args: [`${ROOT}/tests/fake_extension.js`, String(h.port), variant, "approve"],
    stdout: "piped",
    stderr: "null",
  }).spawn();
  const code = (await lines(ext.stdout, (l) => l.startsWith("PAIRCODE "))).split(" ")[1];
  let st = 0;
  for (let i = 0; i < 50 && st !== 200; i++) {
    if (i) await new Promise((r) => setTimeout(r, 100));
    const r = await fetch(`http://127.0.0.1:${h.port}/pair/confirm`, {
      method: "POST",
      headers: { "X-Keyrack": "1", "X-Keyrack-Token": cliTok, "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    st = r.status;
    await r.body?.cancel();
  }
  assertEquals(st, 200);
  for (let i = 0; i < 100 && !h.connected().length; i++) await new Promise((r) => setTimeout(r, 100));
  assert(h.connected().length === 1);
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  const cli = async (...args: string[]): Promise<{ code: number; out: string; err: string; json: Obj | null }> => {
    const p = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, ...args],
      cwd: proj,
      env: {
        HOME: home,
        PATH: `${fakebin}:${oldPath}`,
        KEYRACK_NEXT_PORT: String(h.port),
        KEYRACK_DEV: "0",
        NO_COLOR: "1",
      },
      clearEnv: true,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const out = new TextDecoder().decode(p.stdout), err = new TextDecoder().decode(p.stderr);
    assert(!out.includes(FAKE_KEY) && !err.includes(FAKE_KEY), `the key leaked in output of ${args.join(" ")}`);
    let json: Obj | null = null;
    try {
      json = JSON.parse(out);
    } catch { /* text */ }
    return { code: p.code, out, err, json };
  };
  const close = async () => {
    ext.kill("SIGTERM");
    await ext.status;
    await ext.stdout.cancel().catch(() => {});
    await h.stop();
    Deno.env.set("PATH", oldPath);
    if (oldHome) Deno.env.set("HOME", oldHome);
  };
  return { home, kr, h, proj, cli, close, state };
}

const noKeyOnDisk = async (kr: string) => {
  for (const f of ["ledger.json"]) {
    const t = await Deno.readTextFile(`${kr}/${f}`).catch(() => "");
    assert(!t.includes(FAKE_KEY), `${f} holds the key`);
  }
  const db = await Deno.readFile(`${kr}/keystand.db`).catch(() => new Uint8Array());
  assert(!new TextDecoder("latin1").decode(db).includes(FAKE_KEY), "keystand.db holds the key");
};

Deno.test({
  name: "Phase 4: get (mint via the extension) -> check -> revoke on the site, through keystand; learn test --full",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const t = await setup();
    try {
      // ---- get: nothing to reuse -> mint in the browser -> .env + Keychain (fake) ----
      const g = await t.cli("get", "mockdash", "--env", `${t.proj}/.env`, "--json");
      assertEquals(g.json?.status, "ok", g.out + g.err);
      assertEquals(g.json?.action, "minted");
      // the default delivery set: the project's .env plus the Keychain (on unless "keychain": false)
      assertEquals(g.json?.delivered.map((d: Obj) => d.store).sort(), ["env", "keychain"]);
      const id = g.json!.key_id;
      const env = await Deno.readTextFile(`${t.proj}/.env`);
      assert(env.includes(`MOCKDASH_API_KEY=${FAKE_KEY}`), "the key is in .env");
      const ledger = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
      const e = ledger.find((x: Obj) => x.id === id);
      assertEquals([e.origin, e.owner, e.management], ["created", "yours", "managed"]);
      assertEquals(e.siteRecord.confidence, "certain", JSON.stringify(e.siteRecord));
      assertEquals(e.siteRecord.rowBy, "display");
      assert(e.validUntil, "expiry recorded from the recipe");
      await noKeyOnDisk(t.kr);
      // ---- get again: reused, no second mint ----
      const g2 = await t.cli("get", "mockdash", "--env", `${t.proj}/.env`, "--json");
      assertEquals([g2.json?.status, g2.json?.action, g2.json?.key_id], ["ok", "reused", id], g2.out);
      // ---- check: valid (the check host isn't baked: the extension calls it) ----
      const c = await t.cli("check", id, "--json");
      assertEquals(c.json?.checks?.[0]?.validity, "valid", c.out + c.err);
      // ---- revoke: agent (--json) + --yes on a managed key unused in 7 days -> row-scoped revoke, copies deleted ----
      const r = await t.cli("revoke", id, "--yes", "--json");
      assertEquals(r.json?.status, "ok", r.out + r.err);
      assertEquals(r.json?.action, "revoked");
      assertEquals(r.json?.display, e.siteRecord.display);
      assert(!(await Deno.readTextFile(`${t.proj}/.env`)).includes(FAKE_KEY), ".env no longer holds the key");
      const after = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`)).find((x: Obj) => x.id === id);
      assertEquals(after.status, "revoked");
      assertEquals(after.pointers, []);
      // idempotent
      const r2 = await t.cli("revoke", id, "--yes", "--json");
      assertEquals([r2.json?.status, r2.json?.already], ["ok", true]);
      // ---- discover: the row Keyrack never saw becomes a tracked entry with no value ----
      const d = await t.cli("discover", "mockdash", "--json");
      assertEquals(d.json?.status, "ok", d.out + d.err);
      const row = d.json!.rows.find((x: Obj) => x.display === "mk_ab12••••77qq");
      assert(row, JSON.stringify(d.json));
      assertEquals([row.origin, row.management], ["discovered", "tracked"]);
      // ---- link: a local copy that fits only that row (head 4 + tail 4 visible) ----
      const copy = "mk_ab12" + "Q7".repeat(17) + "x77qq";
      await Deno.writeTextFile(`${t.proj}/.env.local`, `MOCKDASH_API_KEY=${copy}\n`);
      const wrong = await t.cli("link", row.key_id, "--from", ".env.local:NOPE", "--json");
      assertEquals(wrong.json?.reason, "unreadable", wrong.out);
      const l = await t.cli("link", row.key_id, "--from", ".env.local:MOCKDASH_API_KEY", "--json");
      assertEquals([l.json?.status, l.json?.action], ["ok", "linked"], l.out + l.err);
      assertEquals(l.json?.key?.management, "linked");
      assert(["STRONG", "EXACT"].includes(l.json?.grade), l.out);
      // a linked key (not made by Keyrack): an agent's --yes isn't enough; the popup click (fake: approve) is
      const rl = await t.cli("revoke", row.key_id, "--yes", "--json");
      assertEquals(rl.json?.status, "ok", rl.out + rl.err);
      assert(!(await Deno.readTextFile(`${t.proj}/.env.local`)).includes(copy), "the linked copy was deleted");
      const d2 = await t.cli("discover", "mockdash", "--json");
      assertEquals(d2.json?.rows.length, 0, d2.out);
      assert(!(await Deno.readTextFile(`${t.kr}/ledger.json`)).includes(copy), "no value in the ledger");
      // ---- learn test --full: create -> check -> revoke, nothing stored ----
      const lt = await t.cli("learn", "test", "mockdash", "--full", "--json");
      assertEquals(lt.json?.schema, "keyrack.learntest/2", lt.out + lt.err);
      assertEquals(
        [lt.json?.create?.status, lt.json?.check?.valid, lt.json?.revoke?.status],
        ["ok", true, "ok"],
        lt.out,
      );
      const final = JSON.parse(await Deno.readTextFile(`${t.kr}/ledger.json`));
      assert(
        final.every((x: Obj) => !String(x.label ?? "").startsWith("keystand-learntest")),
        "learn test wrote nothing",
      );
      await noKeyOnDisk(t.kr);
    } finally {
      await t.close();
    }
  },
});
