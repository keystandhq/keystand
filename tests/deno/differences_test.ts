// Behaviours where keystand once deliberately differed from the Python build (removed 2026-12-08; the historical
// list is tests/deno/DIFFERENCES.md), asserted on keystand alone so they stay as designed. Where the two builds
// agreed, keystand is checked against the Python answers frozen as goldens (tests/fixtures/golden/differences/).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, readJson, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { lintV1, regexProblem } from "../../src/core/recipe/lint_v1.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { storeStatus } from "../../src/cli/dryrun.ts";
import { startHelper, STRIKE_GAP_MS } from "../../src/helper/server.ts";
import { deadPort, runEnv } from "./_helpers.ts";
import { FIXTURE_IDS, ID, LIFECYCLE_FIELDS, tsOnly } from "./_diff4kit.ts";
import { golden } from "./_golden.ts";

allowTestRoots();
type Obj = Record<string, any>;

Deno.test("D1: lint reports an unhashable action as an error (the Python lint crashed)", async () => {
  const r = await readJson(`${ROOT}/recipes/groq.json`);
  r.steps[0].action = ["click"];
  assert(lintV1(r)[0].some((e) => e.includes("action must be one of")));
});

Deno.test("D2: possessive quantifiers don't compile in the JS engine, so lint refuses them", () => {
  assertEquals(regexProblem("Create a*+"), "doesn't compile");
});

Deno.test("D3: recipe hashes of non-integer floats are the Python build's; 1.0 hashes as 1", async () => {
  const [py] = await golden<string[]>("differences/hash-float");
  assertEquals(await recipeHash({ x: 1.5 }), py);
  assertEquals(await recipeHash(JSON.parse('{"x": 1.0}')), await recipeHash({ x: 1 }));
});

Deno.test("D4: an old ~/.keygal is read in place and never moved", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keygal`);
  await Deno.writeTextFile(`${h}/.keygal/ledger.json`, "[]");
  const ts = await tsCli(["list"], h);
  assertEquals(ts.stdout, "(ledger empty)\n");
  assert((await Deno.lstat(`${h}/.keygal`)).isDirectory);
  await assertMissing(`${h}/.keyrack`);
});

async function assertMissing(p: string) {
  assert(!(await Deno.lstat(p).then(() => true, () => false)), `${p} exists`);
}

Deno.test("D5/D6: a v1 ledger lists (its migration: ledger_test.ts); list --check checks through keystand's helper", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack`);
  await Deno.writeTextFile(
    `${h}/.keyrack/ledger.json`,
    JSON.stringify([{ id: "abcdefabcdef", site: "groq", status: "active" }]),
  );
  const ts = await tsCli(["list", "--json"], h);
  assertEquals(JSON.parse(ts.stdout).keys[0].stores, []);
  const chk = await tsCli(["list", "--check", "--json"], h, ROOT, { env: { KEYSTAND_NEXT_PORT: String(deadPort()) } });
  assertEquals(chk.code, 0, chk.stderr); // no helper: the list is still shown, with the last check
  assert(chk.stderr.includes("helper isn't running"), chk.stderr);
  assertEquals(JSON.parse(chk.stdout).keys[0].stores, []);
});

Deno.test("D7: a v2 user recipe is used", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack/recipes`, { recursive: true });
  const v2 = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`));
  await Deno.writeTextFile(`${h}/.keyrack/recipes/groq.json`, JSON.stringify(v2));
  const ts = JSON.parse((await tsCli(["recipe", "show", "groq"], h)).stdout);
  assertEquals(ts.meta.source, "user");
});

Deno.test("D10: the dry-run asks keystand's helper (8798) and says to start it", async () => {
  const h = await tempHome();
  const r = await runEnv(
    Deno.execPath(),
    ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, "get", "groq", "--dry-run"],
    { HOME: h, PATH: Deno.env.get("PATH") ?? "", KEYRACK_NEXT_PORT: String(deadPort()), KEYSTAND_DEV: "1" },
    h, // not the checkout: a maintainer's own .keystand.json there would be read
  );
  const rep = JSON.parse(r.stdout);
  assertEquals(rep.profiles.helper, "not running");
  assertEquals(rep.profiles.human, "Start the keystand helper: keystand serve");
});

Deno.test("D11: the dry-run probes env, keychain and secret-tool only; other stores say so", async () => {
  const s = await storeStatus("op", {});
  assertEquals([s.ready, s.installed], [false, false]);
  assert(s.detail.startsWith("not probed by keystand yet"));
  assertEquals((await storeStatus("env", {})).ready, true);
});

Deno.test("D12-D15: keystand's helper - pairing required, no screenshot/tabs/raw open, no sites.json writes", async () => {
  const home = await tempHome();
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(kr, { recursive: true });
  const hp = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: null,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
  });
  try {
    // D12: an unpaired extension origin gets 401
    const r = await fetch(`http://127.0.0.1:${hp.port}/next`, {
      headers: { "X-Keyrack": "1", Origin: "chrome-extension://x" },
    });
    assertEquals(r.status, 401);
    await r.body?.cancel();
    // D13: no screenshot, no `get` (mint) through /request
    const tok = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
    const post = async (p: string, b: unknown) => {
      const x = await fetch(`http://127.0.0.1:${hp.port}${p}`, {
        method: "POST",
        headers: { "X-Keyrack": "1", "X-Keyrack-Token": tok },
        body: JSON.stringify(b),
      });
      await x.body?.cancel();
      return x.status;
    };
    assertEquals(await post("/drive/screenshot", {}), 404);
    assertEquals(await post("/request", { cmd: "get", site: "groq" }), 400);
    // D14: an unpaired caller teaches nothing (no sites.json), and nothing here ever writes profiles.json
    await assertMissing(`${kr}/sites.json`);
    await assertMissing(`${kr}/profiles.json`);
  } finally {
    await hp.stop();
  }
  // D15: the CLI has no agent screenshot
  const sc = await tsCli(["screenshot", "x.png"], home);
  assertEquals(sc.code, 2);
});

Deno.test("two strikes: the checks give the Python build's answers and ledger fields, step by step", async () => {
  assertEquals(STRIKE_GAP_MS, 10 * 60 * 1000);
  const entry = {
    v: 2,
    id: "c3d4e5f6a1b2",
    site: "groq",
    status: "active",
    hint: "gsk_…",
    sha256: "", // set below: the hash of the fake Keychain value (only a copy whose hash matches is read)
    pointers: [{ store: "keychain", loc: "groq:c3d4e5f6a1b2", scope: {}, at: "2026-12-03T00:00:00+00:00" }],
  };
  // deny, deny 1 min later (still unknown), deny 11 min after the first (invalid), allow (active again), deny
  const steps = [
    { answer: false, minutes: 0 },
    { answer: false, minutes: 1 },
    { answer: false, minutes: 11 },
    { answer: true, minutes: 12 },
    { answer: false, minutes: 13 },
  ];
  const fakeValue = "gsk_" + "fake0".repeat(10);
  entry.sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fakeValue)))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  const py = await golden<Obj[]>("differences/two-strikes");
  const home = await Deno.makeTempDir({ prefix: "keyrack-deno-strikes-" });
  allowTestRoots(home);
  const { fakeTools } = await import("./_helpers.ts");
  const fake = await fakeTools(home);
  const oldPath = Deno.env.get("PATH")!;
  Deno.env.set("PATH", fake.path);
  await Deno.writeTextFile(
    `${fake.state}/security.json`,
    JSON.stringify({ items: { "keyrack|groq:c3d4e5f6a1b2": { value: fakeValue } } }),
  );
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(kr, { recursive: true });
  await Deno.writeTextFile(`${kr}/ledger.json`, JSON.stringify([entry]));
  let answer = false;
  const fetchFn = (() => Promise.resolve(new Response("{}", { status: answer ? 200 : 401 }))) as typeof fetch;
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: null,
    repo: ROOT,
    port: 0,
    feedEverySeconds: null,
    fetchFn,
    log: () => {},
  });
  try {
    let shift = 0; // minutes the clock is "ahead": move checkFailedAt back instead
    for (const [i, st] of steps.entries()) {
      const L = JSON.parse(await Deno.readTextFile(`${kr}/ledger.json`));
      if (L[0].checkFailedAt && st.minutes - shift > 0) {
        L[0].checkFailedAt = new Date(Date.parse(L[0].checkFailedAt) - (st.minutes - shift) * 60000).toISOString();
        await Deno.writeTextFile(`${kr}/ledger.json`, JSON.stringify(L));
      }
      shift = st.minutes;
      answer = st.answer;
      const rows = await h.check(null);
      const e = JSON.parse(await Deno.readTextFile(`${kr}/ledger.json`))[0];
      const view = (r: Obj, x: Obj) => ({
        validity: r.validity,
        why: r.why ?? null,
        status: x.status,
        validityField: x.validity,
        failedAtSet: typeof x.checkFailedAt === "string",
      });
      assertEquals(view(rows[0], e), view(py[i].checks[0], py[i].entry), `step ${i}`);
    }
  } finally {
    Deno.env.set("PATH", oldPath);
    await h.stop();
  }
});

Deno.test("key references (G13): id, unique prefix or label resolve as the Python build did", async () => {
  const { resolve } = await import("../../src/core/labels.ts");
  const E = [
    { id: "abcd1234ef56", label: "ci", status: "active" },
    { id: "abcd99990000", label: "ci", status: "revoked" },
    { id: "beef00001111", label: "dup", status: "active" },
    { id: "beef00002222", label: "dup", status: "active" },
    { id: "cafe00003333", label: "old", status: "revoked" },
  ];
  const refs = ["ci", "abcd", "abcd1234", "abcd1234ef56", "dup", "beef", "old", "nope", "cafe", "zz", "ABCD"];
  const py = await golden<[string | null, string | null, string[]][]>("differences/resolve-refs");
  refs.forEach((ref, i) => {
    const [e, prob, hits] = resolve(E, ref);
    assertEquals([e ? e.id : null, prob, hits.map((h) => h.id)], py[i], ref);
  });
});

Deno.test("{scope:NAME} (G25): v1 rendering matches the Python build's render_scope on real values", async () => {
  const { renderScope } = await import("../../src/core/scope.ts");
  const R = {
    steps: [
      { action: "click", text: "Select projects" },
      { action: "click", text: "{scope:project}" },
      { action: "click", text: ["{scope:org}", "Org {scope:org}"] },
      { action: "fill", selector: "input", value: "{label}" },
    ],
  };
  const scopes = [{ project: "acme-golf", org: "acme_inc" }, {}, { project: "a.b" }];
  const py = await golden<[Obj, string[]][]>("differences/render-scope");
  const words = ["Acme Golf", "acme_golf", "Acme Dance", "Acme Inc", "Org ACME-inc", "a.b", "axb"];
  scopes.forEach((sc, i) => {
    const [ts, missing] = renderScope(R, sc);
    assertEquals(missing, py[i][1]);
    assertEquals(Object.keys(ts.steps[1]).sort(), Object.keys(py[i][0].steps[1]).sort());
    for (const k of [1, 2]) {
      const t = (ts.steps[k] as Obj).textRe, p = py[i][0].steps[k].textRe;
      if (t === undefined) {
        assertEquals(p, undefined);
        continue;
      }
      // the regex source may escape differently (JS vs Python re.escape); what each matches must agree
      for (const w of words) {
        for (const [tt, pp] of ([] as string[]).concat(t).map((x, j) => [x, ([] as string[]).concat(p)[j]])) {
          const pyM = new RegExp(`^(?:${pp.replace(/\\ /g, " ")})$`, "i").test(w);
          assertEquals(new RegExp(`^(?:${tt})$`, "i").test(w), pyM, `${tt} vs ${pp} on ${w}`);
        }
      }
    }
  });
  assertEquals(R.steps[1].text, "{scope:project}", "the input is untouched");
});

Deno.test("D18: learn needs the helper (a real command)", async () => {
  const home = await tempHome();
  // a dead port: never the live helper on 8798
  const ts = await runEnv(
    "deno",
    ["run", "--no-prompt", "-A", `${ROOT}/src/cli/main.ts`, "learn", "show"],
    { HOME: home, PATH: Deno.env.get("PATH") ?? "", KEYRACK_NEXT_PORT: String(deadPort()) },
    ROOT,
  );
  assert(ts.stderr.includes("helper isn't running"), ts.stderr);
});

// ---------------------------------------------------------------- Phase 4 (tests/deno/diff4_test.ts fixture)
Deno.test("D19: list --long (keyrack.list/2) and the lifecycle fields on entries keystand creates", async () => {
  const r = await tsOnly([
    { args: ["list", "--json", "--long"] },
    { args: ["import", "groq", "--var", "IMPORT_ME", "--label", "imp"] },
  ]);
  const ts = JSON.parse(r.ts.runs[0].stdout);
  assertEquals(ts.schema, "keyrack.list/2");
  assertEquals(ts.keys.map((k: Obj) => k.lifecycle?.key_id), ts.keys.map((k: Obj) => k.id));
  assertEquals(ts.keys.find((k: Obj) => k.id === ID.A).lifecycle.management, "managed");
  const tsNew = r.ts.ledger.find((e) => !FIXTURE_IDS.has(e.id))!;
  assertEquals(LIFECYCLE_FIELDS.filter((f) => f in tsNew), LIFECYCLE_FIELDS);
  assertEquals([tsNew.origin, tsNew.owner, tsNew.valueKnown], ["imported", "unknown", true]);
});

Deno.test("D20: keystand keeps keystand.db (+ a one-time ledger.json.v2.bak) next to ledger.json", async () => {
  const r = await tsOnly([{ args: ["label", ID.K, "renamed", "--json"] }]);
  for (const f of ["keystand.db", "ledger.json.v2.bak"]) assert(r.ts.krFiles.includes(f), `${f}: ${r.ts.krFiles}`);
  // ledger.json stays the plain export: the rename is in it (diff4_test compares it in full)
  assertEquals(r.ts.ledger.find((e) => e.id === ID.K)!.label, "renamed");
});

Deno.test("D21: rotate on a key not pinned to its row: the decision table refuses (dry run and real)", async () => {
  const r = await tsOnly([{ args: ["rotate", ID.B, "--dry-run", "--json"] }, { args: ["rotate", ID.B, "--json"] }]);
  const ts = JSON.parse(r.ts.runs[0].stdout);
  assertEquals([r.ts.runs[0].code, ts.action, ts.status, ts.reason, ts.plan], [
    2,
    "refused",
    "needs_human",
    "not_linked",
    null,
  ]);
  assertEquals(ts.key.management, "tracked");
  // a real rotation is never started
  const ts2 = JSON.parse(r.ts.runs[1].stdout);
  assertEquals([r.ts.runs[1].code, ts2.reason], [2, "not_linked"]);
  assertEquals(r.ts.ledger.find((e) => e.id === ID.B)!.rotation, undefined);
});

Deno.test("D22: `check` runs in keystand's helper: no helper, no check", async () => {
  const r = await tsOnly([{ args: ["check", ID.K, "--json"] }]);
  assertEquals([r.ts.runs[0].code, r.ts.runs[0].stdout], [1, ""]);
  assert(r.ts.runs[0].stderr.includes("the helper isn't running"), r.ts.runs[0].stderr);
});

Deno.test("D23: ledger status is a command (keyrack.ledger/1)", async () => {
  const home = await tempHome();
  const ts = await tsCli(["ledger", "status", "--json"], home);
  assertEquals([ts.code, JSON.parse(ts.stdout).schema], [0, "keyrack.ledger/1"]);
});

Deno.test("D27: emailed codes are read through the extension (gmail-code); no Gmail API host is baked in", async () => {
  const main = await Deno.readTextFile(`${ROOT}/src/cli/main.ts`);
  assert(main.includes('"gmail-code"'), "keystand has gmail-code (extension path)");
  const perms = await Deno.readTextFile(`${ROOT}/src/permissions.ts`);
  assert(!/gmail\.googleapis\.com|oauth2\.googleapis\.com/.test(perms), "no Gmail API host in the baked permissions");
});

Deno.test("D28: the get job's keyRegex: the pattern catalog first, else the brief's keyFormat", async () => {
  const { keyRegexFor } = await import("../../src/helper/phase4.ts");
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/groq.json`));
  const viaCatalog = await keyRegexFor({ o: { repo: ROOT, home: "/nonexistent" } } as any, "groq", recipe);
  assert(viaCatalog && viaCatalog.startsWith("(?:"), "groq: the catalog's regex");
  const home = await Deno.makeTempDir({ prefix: "keyrack-d28-" });
  allowTestRoots(home);
  await Deno.mkdir(`${home}/briefs`);
  await Deno.writeTextFile(
    `${home}/briefs/nocatalog.json`,
    JSON.stringify({ keyFormat: { value: { regex: "nc_[a-z0-9]{32}" } } }),
  );
  const viaBrief = await keyRegexFor({ o: { repo: home, home } } as any, "nocatalog", {});
  assertEquals(viaBrief, "nc_[a-z0-9]{32}");
});

Deno.test("D30: a discovered row is pinned by the site's key id (revoking it stays behind revokeGate)", async () => {
  const { revokeJobArgs } = await import("../../src/helper/sitekeys.ts");
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/resend.json`));
  const e = {
    id: "a1b2c3d4e5f6",
    site: "resend",
    status: "active",
    origin: "discovered",
    valueKnown: false,
    label: null,
    siteLabel: "old laptop",
    siteRecord: { siteKeyId: "key_fake01xyz", confidence: "strong", rowBy: "siteKeyId", matchedBy: "discover" },
  };
  const ts = revokeJobArgs(e, recipe);
  assertEquals(ts[0]!.siteKeyId, "key_fake01xyz");
});

Deno.test("D31/D32: recipe bundle takes version/commit from flags; drive extras are session-bound (port_test.ts)", async () => {
  const port = await Deno.readTextFile(`${ROOT}/src/cli/port.ts`);
  assert(port.includes('"--commit"') && !port.includes('"git"'), "keystand bundles without running git");
  const drive = await Deno.readTextFile(`${ROOT}/src/helper/drive.ts`);
  assert(drive.includes("`keystand click <ref> --mint` first"), "readkey needs the mint click");
});

Deno.test("D33/D34/D36: plan, add and setup are commands; a failed get names both by-hand routes", async () => {
  const main = await Deno.readTextFile(`${ROOT}/src/cli/main.ts`);
  for (const c of ["plan", "add", "setup"]) assert(main.includes(`case "${c}":`), `keystand has ${c}`);
  const p4 = await Deno.readTextFile(`${ROOT}/src/cli/phase4.ts`);
  assert(p4.includes("withByHand(res, site)"), "get's result carries the by-hand routes");
  const kit = await Deno.readTextFile(`${ROOT}/tests/deno/_diff4kit.ts`);
  assert(kit.includes("first time on this machine"), "the fixture kit normalises init's setup hint");
});

Deno.test("D38: `stores` (text and --json) carries the .env caution on the env store only", async () => {
  const { ENV_WARNING } = await import("../../src/helper/stores/env_file.ts");
  assertEquals(ENV_WARNING, ".env: supported, but any agent that can read files can read it. Prefer a vault.");
  const h = await tempHome();
  const j = JSON.parse((await tsCli(["stores", "--json"], h)).stdout);
  const env = j.stores.find((r: Obj) => r.store === "env");
  assertEquals(env.warning, ENV_WARNING);
  assert(j.stores.every((r: Obj) => r.store === "env" || !("warning" in r)), "only the env store has one");
  assert((await tsCli(["stores"], h)).stdout.includes(ENV_WARNING), "the text table prints it");
});

Deno.test("D39: an explicit port, even :0, is never on a recipe's domains (lint and urlOn)", () => {
  const r = {
    site: "x",
    domains: ["example.com"],
    envVar: "X_API_KEY",
    startUrl: "https://example.com:0/",
    keysPage: "https://example.com/keys",
  };
  assert(lintV1(r, "x")[0].some((e) => e.startsWith("startUrl: must be an https URL on")));
  assertEquals(lintV1({ ...r, startUrl: "https://example.com/" }, "x")[0].some((e) => e.startsWith("startUrl")), false);
});

Deno.test("D40: engine-9 fields gate at 9 (nativeConfirm, bodyType, check.headers)", async () => {
  const { recipeMinEngine } = await import("../../src/core/recipe/features.ts");
  const base = { site: "x", domains: ["x.com"] };
  assertEquals(recipeMinEngine({ ...base, revoke: { nativeConfirm: "ok" } }), 9);
  assertEquals(recipeMinEngine({ ...base, check: { url: "https://x.com/v1/x", method: "POST" } }), 2);
  assertEquals(recipeMinEngine({ ...base, check: { url: "https://x.com/v1/x", bodyType: "form" } }), 9);
  assertEquals(recipeMinEngine({ ...base, check: { url: "https://x.com/v1/x", headers: { "X-Thing": "1" } } }), 9);
});

Deno.test("D41: revoke.rowText may be {label} alone (the name is the only thing the page shows)", async () => {
  const { rowTextProblem, renderRowText } = await import("../../src/core/recipe/lint_v1.ts");
  assertEquals(rowTextProblem("{label}"), null);
  assertEquals(rowTextProblem("{label} {last4}"), null);
  assert(rowTextProblem("{last4}") !== null);
  assert(rowTextProblem("{label} {last3} {last4}") !== null);
  assertEquals(renderRowText("{label}", "ks-test-x", "sk-abcdef123456"), "ks-test-x");
  assertEquals(renderRowText("{label} {last4}", "ks-test-x", "sk-abcdef123456"), "ks-test-x 3456");
});
