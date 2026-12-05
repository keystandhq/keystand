// Every intentional difference in tests/deno/DIFFERENCES.md, asserted (so it stays intentional).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, oracle, pyCli, readJson, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { lintV1, regexProblem } from "../../src/core/recipe/lint_v1.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";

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
  assert(chk.stderr.includes("Phase 2"));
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
