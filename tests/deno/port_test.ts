// Commands ported from the old Python build (src/cli/port.ts, src/helper/drive.ts): the helper in process on a random
// port with a scripted paired fake extension (tests/deno/manual_test.ts pattern), temp HOME, fake store CLIs first on
// PATH; and the plain CLI commands against goldens of the old Python build's output (tests/deno/_golden.ts).
//   - the Cloudflare token creator, minted through the browser, goes only to the recovery store (any --to)
//   - drive: readkey needs an approved `click <ref> --mint`; the key goes to the stores, never back; rowclick with a
//     delete-like label asks the popup first (denied: nothing clicked); closetabs only on the session's domains;
//     reload reaches the extension
//   - recipes, recipe rm, recipe submit = the golden; gmail points to signin --route email; recipe bundle is reproducible
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, fakeTools, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { golden } from "./_golden.ts";
import { issueUrl, quotePlus } from "../../src/cli/port.ts";

allowTestRoots();
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const FAKE_KEY = "mk_" + "fake0".repeat(8) + "9z";
const CF_KEY = "cfut_" + "fake1".repeat(8) + "abcdef12"; // the documented shape: 40 + 8 hex
const EXT = { Origin: "chrome-extension://fakeextensionid" };

const MOCK = {
  site: "mockdash",
  domains: ["mockdash.dev"],
  envVar: "MOCKDASH_API_KEY",
  startUrl: "https://app.mockdash.dev/keys",
  keysPage: "https://app.mockdash.dev/keys",
  loginPatterns: ["/login"],
  steps: [
    { action: "click", text: "Create API key" },
    { action: "click", text: "Create key", selector: "#mint", mints: true },
    { action: "readKey", prefix: "mk_" },
  ],
  verified: { level: "minted", at: "2026-12-05T00:00:00Z" },
};

type Reply = (job: Obj) => Obj;

async function setup(reply: Reply) {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-port-" });
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/recipes/mockdash.json`, JSON.stringify(MOCK, null, 2));
  await Deno.writeTextFile(`${kr}/recipes/cloudflare.json`, await Deno.readTextFile(`${ROOT}/recipes/cloudflare.json`));
  const fake = await fakeTools(home);
  const oldPath = Deno.env.get("PATH") ?? "", oldHome = Deno.env.get("HOME");
  Deno.env.set("PATH", fake.path);
  Deno.env.set("HOME", home);
  const h = await startHelper({
    askKnownSites: false,
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: null, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 20,
    approvalSeconds: 5,
    feedEverySeconds: null,
    log: () => {},
  });
  const base = `http://127.0.0.1:${h.port}`;
  const cliTok = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const post = async (path: string, body: unknown, headers: Record<string, string> = { "X-Keyrack-Token": cliTok }) => {
    const r = await fetch(base + path, {
      method: "POST",
      headers: { "X-Keyrack": "1", "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    const t = await r.text();
    return { status: r.status, text: t, body: t ? JSON.parse(t) : null };
  };
  const token = "cd".repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  await post("/pair/request", { code, token, profile: "me@example.com", engine: 7, version: "0.2.0" }, EXT);
  assertEquals((await post("/pair/confirm", { code })).status, 200);
  const jobs: Obj[] = [];
  let stop = false;
  const hdr = { "X-Keyrack": "1", "X-Keyrack-Token": token, "Content-Type": "application/json", ...EXT };
  const loop = (async () => {
    while (!stop) {
      const n = await fetch(`${base}/next`, {
        headers: { ...hdr, "X-Keyrack-Profile": "me@example.com", "X-Keyrack-Engine": "7" },
      });
      if (n.status !== 200) {
        await n.body?.cancel();
        continue;
      }
      const job = await n.json();
      jobs.push(job);
      await (await fetch(`${base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
        ?.cancel();
      const res = reply(job);
      await (await fetch(`${base}/result`, {
        method: "POST",
        headers: hdr,
        body: JSON.stringify({ id: job.id, ...res }),
      }))
        .body?.cancel();
    }
  })();
  for (let i = 0; i < 100 && !h.connected().length; i++) await new Promise((r) => setTimeout(r, 50));
  assert(h.connected().length === 1, "the fake extension is connected");
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  const close = async () => {
    stop = true;
    await h.stop();
    await loop.catch(() => {});
    Deno.env.set("PATH", oldPath);
    if (oldHome) Deno.env.set("HOME", oldHome);
  };
  return { home, kr, proj, jobs, post, close, fake };
}

const ledgerOf = async (kr: string): Promise<Obj[]> => JSON.parse(await Deno.readTextFile(`${kr}/ledger.json`));

Deno.test({
  name:
    "cloudflare: the token creator (get --creator) goes to the project's stores like any key, as CLOUDFLARE_TOKEN_CREATOR",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    // changed by the maintainer 2026-12-20: it used to be the recovery store only, whatever --to said
    const t = await setup((job) =>
      job.cmd === "get" ? { key: CF_KEY, account: "me@example.com", profile: "me@example.com" } : job.cmd === "approve" // the new key's approval (mint_approval popup): Approve
        ? { data: { approved: true } }
        : { data: {} }
    );
    try {
      const g = await t.post("/p4/get", {
        site: "cloudflare",
        env: `${t.proj}/.env`,
        cwd: t.proj,
        label: "keystand-token-creator",
        to: "env",
        var: "SOMETHING_ELSE",
        new: true,
      });
      assertEquals(g.status, 200, g.text);
      const res = g.body.result;
      assertEquals(res.status, "ok", g.text);
      // the chosen store plus the Keychain, the default delivery order for every key
      assertEquals(res.delivered.map((d: Obj) => d.store), ["keychain", "env"]);
      assert(res.notes.some((n: string) => n.includes("this project's stores like any key")), g.text);
      assert(!g.text.includes(CF_KEY));
      const env = await Deno.readTextFile(`${t.proj}/.env`);
      assert(env.split("\n").some((l) => l === `CLOUDFLARE_TOKEN_CREATOR=${CF_KEY}`), ".env lacks the creator");
      assert(!/^(SOMETHING_ELSE|CLOUDFLARE_API_TOKEN)=/m.test(env), "the creator under another variable");
      const e = (await ledgerOf(t.kr)).find((x) => x.label === "keystand-token-creator")!;
      assertEquals(e.var, "CLOUDFLARE_TOKEN_CREATOR");
      assertEquals(e.pointers.map((p: Obj) => p.store).sort(), ["env", "keychain"]);
      assert(!JSON.stringify(await ledgerOf(t.kr)).includes(CF_KEY));
    } finally {
      await t.close();
    }
  },
});

Deno.test({
  name: "drive: readkey needs an approved click --mint; the key goes to the stores, never back to the caller",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    let approve = true, made = FAKE_KEY;
    const t = await setup((job) => {
      if (job.cmd === "approve") return { data: { approved: approve } };
      if (job.cmd === "click") return { data: { status: "ok", url: "https://app.mockdash.dev/keys", title: "Keys" } };
      if (job.cmd === "readkey") return { key: made, account: "me@example.com", profile: "me@example.com" };
      if (job.cmd === "rowclick") return { data: { status: "ok", clicked: true } };
      if (job.cmd === "reload") return { data: { reloading: true } };
      return { data: { status: "ok" } };
    });
    try {
      const st = await t.post("/session/start", { site: "mockdash" });
      assertEquals(st.status, 200);
      let r = await t.post("/drive/readkey", { env: `${t.proj}/.env` });
      assertEquals(r.status, 409, r.text);
      assert(r.body.error.includes("--mint"), r.text);
      assert(!t.jobs.some((j) => j.cmd === "readkey"), "no readkey job without a mint click");
      approve = false;
      r = await t.post("/drive/click", { ref: "e4", mint: true });
      assertEquals(r.status, 403, r.text);
      assert(!t.jobs.some((j) => j.cmd === "click"), "a denied mint click clicks nothing");
      approve = true;
      r = await t.post("/drive/click", { ref: "e4", mint: true, prefix: "mk_" });
      assertEquals(r.status, 200, r.text);
      const click = t.jobs.find((j) => j.cmd === "click")!;
      assertEquals(click.args.mint, { prefix: "mk_" });
      r = await t.post("/drive/readkey", { env: `${t.proj}/.env`, prefix: "mk_", label: "drive-made" });
      assertEquals(r.status, 200, r.text);
      assert(!r.text.includes(FAKE_KEY), "the key came back");
      assertEquals(r.body.result.status, "ok", r.text);
      assertEquals(r.body.result.delivered.map((d: Obj) => d.store).sort(), ["env", "keychain"]);
      assert((await Deno.readTextFile(`${t.proj}/.env`)).includes(`MOCKDASH_API_KEY=${FAKE_KEY}`));
      const e = (await ledgerOf(t.kr)).find((x) => x.label === "drive-made")!;
      assert(e && !JSON.stringify(e).includes(FAKE_KEY));
      r = await t.post("/drive/readkey", { env: `${t.proj}/.env` }); // one mint click, one key
      assertEquals(r.status, 409, r.text);
      // no --label: the key is named with the session's {label}, the name its fill steps typed on the site (a revoke
      // checks the confirm dialog names our key; Axiom on Windows 2026-12-15 refused a drive-made key with no label)
      made = FAKE_KEY.slice(0, -4) + "zzzz"; // a second, different key
      r = await t.post("/drive/click", { ref: "e4", mint: true, prefix: "mk_" });
      assertEquals(r.status, 200, r.text);
      r = await t.post("/drive/readkey", { env: `${t.proj}/.env`, prefix: "mk_" });
      assertEquals(r.status, 200, r.text);
      const sessLabel = st.body.label;
      assert(typeof sessLabel === "string" && /^ks-[a-z0-9]{4}(-[a-z0-9-]+)?$/.test(sessLabel), st.text);
      assert((await ledgerOf(t.kr)).some((x) => x.label === sessLabel), "the session label names the key");
      // a second key from the same session would get the same name on the site: refused before the create click
      const clicked = t.jobs.filter((j) => j.cmd === "click").length;
      r = await t.post("/drive/click", { ref: "e4", mint: true, prefix: "mk_" });
      assertEquals([r.status, r.body.kind], [409, "label-taken"], r.text);
      assertEquals(t.jobs.filter((j) => j.cmd === "click").length, clicked);
      // rowclick: a delete-like label asks the popup first; denied -> nothing clicked
      approve = false;
      r = await t.post("/drive/rowclick", { siteKeyId: "key_123", text: "Delete" });
      assertEquals(r.status, 403, r.text);
      assert(!t.jobs.some((j) => j.cmd === "rowclick"));
      r = await t.post("/drive/rowclick", { siteKeyId: "key_123", text: "Edit" }); // not delete-like: no popup
      assertEquals(r.status, 200, r.text);
      assertEquals(t.jobs.filter((j) => j.cmd === "rowclick").length, 1);
      r = await t.post("/drive/rowclick", { siteKeyId: FAKE_KEY, text: "Edit" }); // a key is never a row id
      assertEquals(r.status, 400, r.text);
      // closetabs: only the session's domains
      r = await t.post("/drive/closetabs", { hosts: ["mail.google.com"] });
      assertEquals(r.status, 403, r.text);
      assert(!t.jobs.some((j) => j.cmd === "closetabs"));
      r = await t.post("/reload", {});
      assertEquals([r.status, r.body.reloading], [200, true], r.text);
    } finally {
      await t.close();
    }
  },
});

// docs/settings.md: mint_approval and delete_click_approval decide who approves, computed for the profile that runs
// the job; projects only tighten; no setting = the popup, as before.
Deno.test({
  name: "settings: mint_approval trusted -> click --mint without a popup, recorded in the key's history; popup, " +
    "terminal, per-profile and project tightening; delete_click_approval trusted",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    let approve: boolean | null = false; // the popup's answer: denied unless a test says otherwise
    const t = await setup((job) => {
      if (job.cmd === "approve") return { data: { approved: approve } };
      if (job.cmd === "click") return { data: { status: "ok", url: "https://app.mockdash.dev/keys", title: "Keys" } };
      if (job.cmd === "readkey") return { key: FAKE_KEY, account: "me@example.com", profile: "me@example.com" };
      if (job.cmd === "rowclick") return { data: { status: "ok", clicked: true } };
      return { data: { status: "ok" } };
    });
    const cfg = (d: Obj) => Deno.writeTextFile(`${t.kr}/config.json`, JSON.stringify({ version: 1, ...d }));
    const asked = () => t.jobs.filter((j) => j.cmd === "approve").length;
    const clicks = () => t.jobs.filter((j) => j.cmd === "click").length;
    try {
      assertEquals((await t.post("/session/start", { site: "mockdash" })).status, 200);
      // trusted (globally): no popup, the click carries the mint, the output says why
      await cfg({ policy: { mint_approval: "trusted" } });
      let r = await t.post("/drive/click", { ref: "e4", mint: true, prefix: "mk_", cwd: t.proj });
      assertEquals(r.status, 200, r.text);
      assertEquals(asked(), 0, "no popup under mint_approval trusted");
      assertEquals(t.jobs.find((j) => j.cmd === "click")!.args.mint, { prefix: "mk_" });
      assertEquals(r.body.approval, "mint approved by setting (trusted)");
      r = await t.post("/drive/readkey", { env: `${t.proj}/.env`, prefix: "mk_", label: "trusted-made" });
      assertEquals([r.status, r.body.result.status], [200, "ok"], r.text);
      assertEquals(r.body.result.approval, "mint approved by setting (trusted)");
      assert(!r.text.includes(FAKE_KEY));
      const e = (await ledgerOf(t.kr)).find((x) => x.label === "trusted-made")!;
      assert(
        (e.history ?? []).some((h: Obj) => h.event === "mint approved by setting" && h.detail === "(trusted)"),
        JSON.stringify(e.history),
      );
      // a project's .keystand.json can only tighten: popup again (denied here: nothing clicked)
      await Deno.writeTextFile(`${t.proj}/.keystand.json`, JSON.stringify({ policy: { mint_approval: "popup" } }));
      r = await t.post("/drive/click", { ref: "e4", mint: true, cwd: t.proj });
      assertEquals(r.status, 403, r.text);
      assertEquals([asked(), clicks()], [1, 1], "the popup was asked; nothing clicked");
      await Deno.remove(`${t.proj}/.keystand.json`);
      // ...and a project can't loosen: global popup + project trusted = popup
      await cfg({ policy: { mint_approval: "popup" } });
      await Deno.writeTextFile(`${t.proj}/.keystand.json`, JSON.stringify({ policy: { mint_approval: "trusted" } }));
      r = await t.post("/drive/click", { ref: "e4", mint: true, cwd: t.proj });
      assertEquals([r.status, asked(), clicks()], [403, 2, 1], r.text);
      await Deno.remove(`${t.proj}/.keystand.json`);
      // no setting at all = popup, as before (approved -> clicked)
      await Deno.remove(`${t.kr}/config.json`);
      approve = true;
      r = await t.post("/drive/click", { ref: "e4", mint: true });
      assertEquals([r.status, asked(), clicks()], [200, 3, 2], r.text);
      assertEquals(r.body.approval, undefined);
      approve = false;
      // per Chrome profile: the profile that runs the job (me@example.com) decides
      await cfg({
        policy: { mint_approval: "trusted" },
        profilePolicy: { "me@example.com": { mint_approval: "popup" } },
      });
      r = await t.post("/drive/click", { ref: "e4", mint: true });
      assertEquals([r.status, asked(), clicks()], [403, 4, 2], "this profile's own popup wins over the global trusted");
      await cfg({ policy: {}, profilePolicy: { "me@example.com": { mint_approval: "trusted" } } });
      r = await t.post("/drive/click", { ref: "e4", mint: true });
      assertEquals([r.status, asked(), clicks()], [200, 4, 3], r.text);
      // terminal with the extension connected: it asks in the popup, and a terminal_yes in the request doesn't count
      await cfg({ policy: { mint_approval: "terminal" } });
      r = await t.post("/drive/click", { ref: "e4", mint: true });
      assertEquals([r.status, asked(), clicks()], [403, 5, 3], r.text);
      r = await t.post("/drive/click", { ref: "e4", mint: true, terminal_yes: true });
      assertEquals([r.status, asked(), clicks()], [403, 6, 3], r.text);
      // a broken config fails closed: the popup
      await Deno.writeTextFile(`${t.kr}/config.json`, JSON.stringify({ policy: { mint_approval: "yolo" } }));
      r = await t.post("/drive/click", { ref: "e4", mint: true });
      assertEquals([r.status, asked(), clicks()], [403, 7, 3], r.text);
      // delete_click_approval: popup by default (denied: nothing clicked); trusted: no popup
      await cfg({ policy: {} });
      r = await t.post("/drive/rowclick", { siteKeyId: "key_123", text: "Delete" });
      assertEquals([r.status, asked()], [403, 8], r.text);
      assert(!t.jobs.some((j) => j.cmd === "rowclick"));
      await cfg({ policy: { delete_click_approval: "trusted" } });
      r = await t.post("/drive/rowclick", { siteKeyId: "key_123", text: "Delete" });
      assertEquals([r.status, asked()], [200, 8], r.text);
      assertEquals(t.jobs.filter((j) => j.cmd === "rowclick").length, 1);
    } finally {
      await t.close();
    }
  },
});

Deno.test("issue links: quote_plus and the prefilled form (urlencode's encoding, as the issue forms expect)", () => {
  assertEquals(quotePlus("a b/c?d=é&~_.-!*'()"), "a+b%2Fc%3Fd%3D%C3%A9%26~_.-%21%2A%27%28%29");
  // what Python's urllib.parse.urlencode gave for the same form (frozen when the Python build was removed)
  assertEquals(
    issueUrl("t.yml", "[recipe] x", { recipe: '{\n  "a": "é b"\n}' }).split("?")[1],
    "template=t.yml&title=%5Brecipe%5D+x&recipe=%7B%0A++%22a%22%3A+%22%C3%A9+b%22%0A%7D",
  );
});

Deno.test("cli: recipes, recipe rm and recipe submit print what the golden says; gmail points to signin --route email", async () => {
  const home = await tempHome();
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  const CMDS = [["recipe", "submit", "groq"], ["recipe", "submit", "nope"], ["recipe", "rm", "nope"]];
  // what keystand-py printed for the same user recipe (a frozen copy of groq.json; tests/deno/_golden.ts)
  const g = await golden<{ groq: any; runs: [number, string, string][]; rm: [number, string] }>(
    "port/recipe-submit-rm",
    { "<<HOME>>": home },
  );
  await Deno.writeTextFile(`${kr}/recipes/groq.json`, JSON.stringify(g.groq));
  for (const [i, args] of CMDS.entries()) {
    const ts = await tsCli(args, home);
    assertEquals([ts.code, ts.stdout, ts.stderr], g.runs[i], args.join(" "));
  }
  const rs = await tsCli(["recipes"], home);
  assertEquals(rs.code, 0);
  assert(rs.stdout.split("\n").includes("groq"), rs.stdout);
  const tsRm = await tsCli(["recipe", "rm", "groq"], home);
  assertEquals([tsRm.code, tsRm.stdout], g.rm);
  const gm = await tsCli(["gmail", "check", "me@example.com"], home);
  assertEquals(gm.code, 2);
  assert(gm.stderr.includes("keystand signin --route email"), gm.stderr);
});

Deno.test("cli: recipe bundle writes the feed file tools/feed_publish.ts builds, the same bytes every time", async () => {
  // (byte-identical to keystand-py's bundler on 2026-12-08, when the Python build was removed)
  const home = await tempHome();
  const out = await Deno.makeTempDir({ prefix: "keystand-bundle-" });
  allowTestRoots(out);
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const runs = [];
  for (const d of ["a", "b"]) {
    const r = await tsCli(
      ["recipe", "bundle", "--out", `${out}/${d}`, "--version", "202612070000", "--commit", commit],
      home,
    );
    assertEquals(r.code, 0, r.stderr);
    runs.push(r);
  }
  const a = await Deno.readTextFile(`${out}/a/recipes.json`);
  assertEquals(await Deno.readTextFile(`${out}/b/recipes.json`), a);
  const pub = await import("../../tools/feed_publish.ts");
  const built = await pub.buildBundle({ recipesDir: `${ROOT}/recipes`, version: 202612070000, commit });
  assertEquals(new TextDecoder().decode(built.bytes), a);
  const b = JSON.parse(a);
  assertEquals([b.version, b.commit], [202612070000, commit]);
  const sites = Object.keys(b.recipes).sort();
  assert(sites.length > 10 && sites.includes("groq"), sites.join(","));
  assertEquals(
    runs[0].stdout.replace(`${out}/a`, "OUT"),
    `keystand: wrote OUT/recipes.json: version 202612070000, ${sites.length} recipes (${sites.join(", ")})\n`,
  );
});
