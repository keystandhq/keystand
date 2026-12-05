// Every intentional difference in tests/deno/DIFFERENCES.md, asserted (so it stays intentional).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, oracle, pyCli, readJson, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { lintV1, regexProblem } from "../../src/core/recipe/lint_v1.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { storeStatus } from "../../src/cli/dryrun.ts";
import { startHelper, STRIKE_GAP_MS } from "../../src/helper/server.ts";
import { deadPort, runEnv } from "./_helpers.ts";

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
  assert(chk.stderr.includes("keyrack-next check"));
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

Deno.test("D10: the dry-run asks keyrack-next's helper (8798) and says to start it", async () => {
  const h = await tempHome();
  const r = await runEnv(
    Deno.execPath(),
    ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`, "get", "groq", "--dry-run"],
    { HOME: h, PATH: Deno.env.get("PATH") ?? "", KEYRACK_NEXT_PORT: String(deadPort()) },
    ROOT,
  );
  const rep = JSON.parse(r.stdout);
  assertEquals(rep.profiles.helper, "not running");
  assertEquals(rep.profiles.human, "Start the keyrack-next helper: keyrack-next serve");
});

Deno.test("D11: the dry-run probes env, keychain and secret-tool only; other stores say so", async () => {
  const s = await storeStatus("op", {});
  assertEquals([s.ready, s.installed], [false, false]);
  assert(s.detail.startsWith("not probed by keyrack-next yet"));
  assertEquals((await storeStatus("env", {})).ready, true);
});

Deno.test("D12-D15: keyrack-next's helper - pairing required, no screenshot/tabs/raw open, no sites.json writes", async () => {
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
    // D14: the TS helper never writes sites.json / profiles.json (the Python helper owns them for now)
    await assertMissing(`${kr}/sites.json`);
    await assertMissing(`${kr}/profiles.json`);
  } finally {
    await hp.stop();
  }
  // D15: the TS CLI has no agent screenshot
  const sc = await tsCli(["screenshot", "x.png"], home);
  assertEquals(sc.code, 2);
});

Deno.test("D17: two strikes before invalid (helper_test.ts runs the full sequence)", () => {
  assertEquals(STRIKE_GAP_MS, 10 * 60 * 1000);
});
