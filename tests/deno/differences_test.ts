// Every intentional difference in tests/deno/DIFFERENCES.md, asserted (so it stays intentional).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, oracle, PY_SCRIPT, pyCli, readJson, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { lintV1, regexProblem } from "../../src/core/recipe/lint_v1.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { storeStatus } from "../../src/cli/dryrun.ts";
import { startHelper, STRIKE_GAP_MS } from "../../src/helper/server.ts";
import { deadPort, runEnv } from "./_helpers.ts";
import { both, FIXTURE_IDS, ID, LIFECYCLE_FIELDS } from "./_diff4kit.ts";

allowTestRoots();
type Obj = Record<string, any>;

Deno.test("D1: Python lint crashes on unhashable values; TS reports errors", async () => {
  const r = await readJson(`${ROOT}/recipes/groq.json`);
  r.steps[0].action = ["click"];
  const [py] = await oracle<Obj[]>("lintobj", [[null, r]]);
  assertEquals(py, { crash: "TypeError" });
  assert(lintV1(r)[0].some((e) => e.includes("action must be one of")));
});

Deno.test("D2: possessive quantifiers pass Python 3.11+'s lint but not the JS engine's", async () => {
  const r = await readJson(`${ROOT}/recipes/groq.json`);
  r.steps[0].textRe = "Create a*+";
  const [py] = await oracle<[string[], string[]][]>("lintobj", [[null, r]]);
  // Python 3.11+ compiles it (no lint error); 3.9/3.10 refuse it like TS does.
  assert(py[0].length === 0 || py[0].includes("steps[0].textRe: doesn't compile"), JSON.stringify(py));
  assertEquals(regexProblem("Create a*+"), "doesn't compile");
});

Deno.test("D3: floats like 1.0 hash differently (none exist in recipes)", async () => {
  const [py] = await oracle<string[]>("hash", [{ x: 1.5 }]);
  assertEquals(await recipeHash({ x: 1.5 }), py); // non-integer floats agree
  const p = await new Deno.Command("python3", {
    args: [
      "-c",
      "import json,hashlib;print('sha256:'+hashlib.sha256(json.dumps({'x':1.0},sort_keys=True,separators=(',',':')).encode()).hexdigest())",
    ],
    stdout: "piped",
  }).output();
  assert(new TextDecoder().decode(p.stdout).trim() !== await recipeHash(JSON.parse('{"x": 1.0}')));
});

Deno.test("D4: TS reads an old ~/.keygal in place and never moves it", async () => {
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

Deno.test("D5/D6: v1 ledgers are read without migration; list --check is refused", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack`);
  await Deno.writeTextFile(
    `${h}/.keyrack/ledger.json`,
    JSON.stringify([{ id: "abcdefabcdef", site: "groq", status: "active" }]),
  );
  const ts = await tsCli(["list", "--json"], h);
  assertEquals(JSON.parse(ts.stdout).keys[0].stores, []);
  await assertMissing(`${h}/.keyrack/ledger.json.v1.bak`);
  const chk = await tsCli(["list", "--check"], h);
  assertEquals(chk.code, 1);
  assert(chk.stderr.includes("keystand check"));
});

Deno.test("D7: a v2 user recipe is used by TS and refused by Python", async () => {
  const h = await tempHome();
  await Deno.mkdir(`${h}/.keyrack/recipes`, { recursive: true });
  const v2 = v1ToV2(await readJson(`${ROOT}/recipes/groq.json`));
  await Deno.writeTextFile(`${h}/.keyrack/recipes/groq.json`, JSON.stringify(v2));
  const ts = JSON.parse((await tsCli(["recipe", "show", "groq"], h)).stdout);
  assertEquals(ts.meta.source, "user");
  const py = await pyCli(["recipe", "show", "groq"], h);
  assertEquals(JSON.parse(py.stdout).meta.source, "dev");
  assert(py.stderr.includes("refused your recipe groq.json"));
});

Deno.test("D10: the dry-run asks keystand's helper (8798) and says to start it", async () => {
  const h = await tempHome();
  const r = await runEnv(
    Deno.execPath(),
    ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, "get", "groq", "--dry-run"],
    { HOME: h, PATH: Deno.env.get("PATH") ?? "", KEYRACK_NEXT_PORT: String(deadPort()) },
    ROOT,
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
    // D12: an unpaired extension origin gets 401 (Python: any chrome-extension origin is served)
    const r = await fetch(`http://127.0.0.1:${hp.port}/next`, {
      headers: { "X-Keyrack": "1", Origin: "chrome-extension://x" },
    });
    assertEquals(r.status, 401);
    await r.body?.cancel();
    // D13: no screenshot, no `get` (mint) in Phase 2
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
  // D15: the TS CLI has no agent screenshot
  const sc = await tsCli(["screenshot", "x.png"], home);
  assertEquals(sc.code, 2);
});

// D17 is gone (2026-12-05): the Python build now does two strikes with the same checkFailedAt field. These
// differential tests keep the two builds identical.
Deno.test("two strikes: the Python and TS checks give the same answers and ledger fields, step by step", async () => {
  assertEquals(STRIKE_GAP_MS, 10 * 60 * 1000);
  const entry = {
    v: 2,
    id: "c3d4e5f6a1b2",
    site: "groq",
    status: "active",
    hint: "gsk_…",
    sha256: "", // set below: the hash of the fake Keychain value (both builds only read a copy whose hash matches)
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
  const py = await oracle<Obj[]>("check2", { entries: [entry], steps });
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
    let shift = 0; // minutes the TS clock is "ahead": move checkFailedAt back instead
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

Deno.test("key references (G13): id, unique prefix or label resolve exactly as in Python", async () => {
  const { resolve } = await import("../../src/core/labels.ts");
  const E = [
    { id: "abcd1234ef56", label: "ci", status: "active" },
    { id: "abcd99990000", label: "ci", status: "revoked" },
    { id: "beef00001111", label: "dup", status: "active" },
    { id: "beef00002222", label: "dup", status: "active" },
    { id: "cafe00003333", label: "old", status: "revoked" },
  ];
  const refs = ["ci", "abcd", "abcd1234", "abcd1234ef56", "dup", "beef", "old", "nope", "cafe", "zz", "ABCD"];
  const cases = refs.map((ref) => ({ entries: E, ref }));
  const py = await oracle<[string | null, string | null, string[]][]>("resolve", cases);
  refs.forEach((ref, i) => {
    const [e, prob, hits] = resolve(E, ref);
    assertEquals([e ? e.id : null, prob, hits.map((h) => h.id)], py[i], ref);
  });
});

Deno.test("{scope:NAME} (G25): v1 rendering matches Python render_scope on real values", async () => {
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
  const py = await oracle<[Obj, string[]][]>("scope", scopes.map((scope) => ({ recipe: R, scope })));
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

Deno.test("D18: learn / heal / mcp are TS-only commands", async () => {
  const home = await tempHome();
  for (const cmd of [["learn", "show"], ["heal", "groq"], ["mcp"]]) {
    const py = await pyCli(cmd, home);
    assertEquals(py.code, 2, `python ${cmd.join(" ")}: ${py.stderr}`); // argparse: invalid choice
  }
  // a dead port: never the live helper on 8798
  const ts = await runEnv(
    "deno",
    ["run", "--no-prompt", "-A", `${ROOT}/src/cli/main.ts`, "learn", "show"],
    { HOME: home, PATH: Deno.env.get("PATH") ?? "", KEYRACK_NEXT_PORT: String(deadPort()) },
    ROOT,
  );
  assert(ts.stderr.includes("helper isn't running"), ts.stderr); // a real command (it needs the helper)
});

// ---------------------------------------------------------------- Phase 4 (tests/deno/diff4_test.ts fixture)
Deno.test("D19: list --long (keyrack.list/2) and the lifecycle fields on entries keystand creates", async () => {
  const r = await both([
    { args: ["list", "--json", "--long"] },
    { args: ["import", "groq", "--var", "IMPORT_ME", "--label", "imp"] },
  ]);
  assertEquals(r.py.runs[0].code, 2); // argparse: no --long
  const ts = JSON.parse(r.ts.runs[0].stdout);
  assertEquals(ts.schema, "keyrack.list/2");
  assertEquals(ts.keys.map((k: Obj) => k.lifecycle?.key_id), ts.keys.map((k: Obj) => k.id));
  assertEquals(ts.keys.find((k: Obj) => k.id === ID.A).lifecycle.management, "managed");
  const pyNew = r.py.ledger.find((e) => !FIXTURE_IDS.has(e.id))!,
    tsNew = r.ts.ledger.find((e) => !FIXTURE_IDS.has(e.id))!;
  assertEquals(LIFECYCLE_FIELDS.filter((f) => f in pyNew), []);
  assertEquals(LIFECYCLE_FIELDS.filter((f) => f in tsNew), LIFECYCLE_FIELDS);
  assertEquals([tsNew.origin, tsNew.owner, tsNew.valueKnown], ["imported", "unknown", true]);
});

Deno.test("D20: keystand keeps keystand.db (+ a one-time ledger.json.v2.bak) next to ledger.json", async () => {
  const r = await both([{ args: ["label", ID.K, "renamed", "--json"] }]);
  for (const f of ["keystand.db", "ledger.json.v2.bak"]) {
    assert(r.ts.krFiles.includes(f), `${f}: ${r.ts.krFiles}`);
    assert(!r.py.krFiles.includes(f), `${f}: ${r.py.krFiles}`);
  }
  // ledger.json stays the export the Python build reads: the rename is in it (diff4_test compares it in full)
  assertEquals(r.ts.ledger.find((e) => e.id === ID.K)!.label, "renamed");
});

Deno.test("D21: rotate on a key not pinned to its row: Python plans it, keystand's decision table refuses", async () => {
  const r = await both([{ args: ["rotate", ID.B, "--dry-run", "--json"] }, { args: ["rotate", ID.B, "--json"] }]);
  const py = JSON.parse(r.py.runs[0].stdout), ts = JSON.parse(r.ts.runs[0].stdout);
  assertEquals([r.py.runs[0].code, py.action, py.status], [0, "dry-run", "ok"]);
  assertEquals([r.ts.runs[0].code, ts.action, ts.status, ts.reason, ts.plan], [
    2,
    "refused",
    "needs_human",
    "not_linked",
    null,
  ]);
  assertEquals(ts.key.management, "tracked");
  // a real rotation: Python starts it (the mint then fails: no helper); keystand never starts it
  const ts2 = JSON.parse(r.ts.runs[1].stdout);
  assertEquals([r.ts.runs[1].code, ts2.reason], [2, "not_linked"]);
  assertEquals(r.ts.ledger.find((e) => e.id === ID.B)!.rotation, undefined);
  assertEquals(r.py.ledger.find((e) => e.id === ID.B)!.rotation.state, "aborted");
});

Deno.test("D22: `check` runs in keystand's helper: no helper, no check (Python checks in the CLI)", async () => {
  const r = await both([{ args: ["check", ID.K, "--json"] }]);
  const py = JSON.parse(r.py.runs[0].stdout);
  assertEquals(py.checks.map((c: Obj) => [c.key_id, c.validity, c.why]), [[
    ID.K,
    "unknown",
    "the recipe has no check endpoint",
  ]]);
  assertEquals([r.ts.runs[0].code, r.ts.runs[0].stdout], [1, ""]);
  assert(r.ts.runs[0].stderr.includes("the helper isn't running"), r.ts.runs[0].stderr);
});

Deno.test("D23: ledger / discover / link / track / replace / identify are TS-only commands", async () => {
  const home = await tempHome();
  for (
    const cmd of [["ledger", "status"], ["discover", "groq"], ["link", "x"], ["track", "groq"], ["replace", "x"], [
      "identify",
      "x",
    ]]
  ) {
    const py = await pyCli(cmd, home);
    assertEquals(py.code, 2, `python ${cmd.join(" ")}: ${py.stderr}`); // argparse: invalid choice
  }
  const ts = await tsCli(["ledger", "status", "--json"], home);
  assertEquals([ts.code, JSON.parse(ts.stdout).schema], [0, "keyrack.ledger/1"]);
});

Deno.test("D24: keystand's get adds no Keychain backup copy by default (decision 7); Python always does", async () => {
  const { flowFor, closeFlow } = await import("../../src/helper/phase4.ts");
  const { plan } = await import("../../src/core/config.ts");
  const cases = [{ config: {}, site: "groq" }, { config: {}, site: "groq", to: "env,keychain" }];
  const py = await oracle<Obj[]>("config", cases);
  // Python: the recovery store (keychain on macOS) is always a target, listed or not
  for (const p of py) assert(p.targets.some((t: any[]) => t[0] === p.recovery), JSON.stringify(p));
  const home = await tempHome();
  allowTestRoots(home);
  const fl = await flowFor(home);
  const saved = Deno.env.get("KEYRACK_BACKUP");
  try {
    Deno.env.delete("KEYRACK_BACKUP");
    const names = (to: string | null) => {
      const [pl, note] = fl.backupRule(plan(fl.cfg, "groq", { to }));
      return [pl.targets.map(([n]) => n), pl.recovery, note];
    };
    const rec = py[0].recovery;
    // default: Keyrack added the recovery store itself -> no copy there; the .env is the first landing place
    const [t0, r0] = names(null);
    assert(!(t0 as string[]).includes(rec), JSON.stringify(t0));
    assertEquals(r0, "env");
    // the user listed the recovery store: same targets as Python
    assertEquals(names("env,keychain")[0], py[1].targets.map((t: any[]) => t[0]));
    // KEYRACK_BACKUP=keychain: the Python behaviour (a recovery copy) again
    Deno.env.set("KEYRACK_BACKUP", "keychain");
    assertEquals(names(null)[0], py[0].targets.map((t: any[]) => t[0]));
  } finally {
    if (saved === undefined) Deno.env.delete("KEYRACK_BACKUP");
    else Deno.env.set("KEYRACK_BACKUP", saved);
    closeFlow(fl);
  }
});

Deno.test("D27: `keyrack gmail` (Gmail API) is Python-only; keystand reads codes through the extension", async () => {
  const py = await Deno.readTextFile(PY_SCRIPT);
  assert(py.includes('sub.add_parser("gmail"'), "the Python CLI has `gmail`");
  const main = await Deno.readTextFile(`${ROOT}/src/cli/main.ts`);
  assert(main.includes('"gmail-code"'), "keystand has gmail-code (extension path)");
  const perms = await Deno.readTextFile(`${ROOT}/src/permissions.ts`);
  assert(!/gmail\.googleapis\.com|oauth2\.googleapis\.com/.test(perms), "no Gmail API host in the baked permissions");
});

Deno.test("D28: the get job's keyRegex: the pattern catalog first (= Python), else the brief's keyFormat", async () => {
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

Deno.test("D30: a discovered row: Python refuses to revoke it, keystand pins it (behind revokeGate)", async () => {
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
  const [py] = await oracle<[Obj | null, number | null, string | null][]>("revokeargs", [{ entry: e, recipe }]);
  assertEquals(py[0], null);
  assert(/discovered, not made by Keystand/.test(py[2]!), py[2]!);
  const ts = revokeJobArgs(e, recipe);
  assertEquals(ts[0]!.siteKeyId, "key_fake01xyz");
});
