// The compiled keyrack-next (deno task compile): smoke tests and the baked permissions actually biting.
// Skipped when dist/keyrack-next hasn't been built.
import { assert, assertEquals } from "./_assert.ts";
import { bin, FIX, pyCli, ROOT, tempHome } from "./_helpers.ts";

const BIN = `${ROOT}/dist/keyrack-next`;
const built = await Deno.stat(BIN).then(() => true, () => false);

Deno.test({ name: "binary: --version, licenses, permissions", ignore: !built }, async () => {
  const h = await tempHome();
  const v = await bin(BIN, ["--version"], h);
  assert(/^keyrack-next 2\.0\.0-phase1 \(deno \d+\.\d+\.\d+, engine 5\)\n$/.test(v.stdout), v.stdout);
  const l = await bin(BIN, ["licenses"], h);
  assert(l.stdout.includes("MIT License") && l.stdout.includes("V8") && l.stdout.includes("BSD"));
  const p = await bin(BIN, ["permissions"], h);
  assert(
    p.stdout.includes("--allow-write=.") && !p.stdout.includes("--allow-net") && !p.stdout.includes("--allow-run"),
  );
});

Deno.test(
  { name: "binary: recipe lint (v1 + v2), recipe list and list --json match the Python CLI", ignore: !built },
  async () => {
    const h = await tempHome();
    await Deno.mkdir(`${h}/.keyrack`, { recursive: true });
    await Deno.copyFile(`${FIX}/deno/ledger.json`, `${h}/.keyrack/ledger.json`);
    for (
      const args of [["recipe", "lint"], ["list", "--json"], ["list"], ["recipe", "list", "--json"], [
        "recipe",
        "show",
        "zai",
      ]]
    ) {
      const py = await pyCli(args, h), b = await bin(BIN, args, h);
      assertEquals(b.stdout, py.stdout, args.join(" "));
      assertEquals(b.code, py.code);
    }
    const v2 = await bin(BIN, [
      "recipe",
      "lint",
      "--tier",
      "verified",
      ...[...Deno.readDirSync(`${ROOT}/recipes/v2`)].map((e) => `recipes/v2/${e.name}`),
    ], h);
    assertEquals(v2.code, 0, v2.stdout);
    assert(v2.stdout.endsWith("21/21 recipes pass\n"));
    const c = await bin(BIN, ["recipe", "convert", "--check"], h);
    assertEquals(c.code, 0, c.stdout);
  },
);

Deno.test({
  name: "binary: writes outside the current folder and reads outside Keyrack's folders are refused",
  ignore: !built,
}, async () => {
  const h = await tempHome();
  const other = await Deno.makeTempDir();
  const w = await bin(BIN, ["recipe", "convert", "recipes/groq.json", "--out", other], h);
  assertEquals(w.code, 1);
  assert(w.stderr.includes("not allowed by this binary's baked permissions"), w.stderr);
  assertEquals([...Deno.readDirSync(other)].length, 0);
  await Deno.writeTextFile(`${h}/elsewhere.json`, "{}");
  const r = await bin(BIN, ["recipe", "show", "../../elsewhere"], h); // site names can't walk out of the recipes folder
  assertEquals(r.code, 1);
  assertEquals(r.stderr, "keyrack: no recipe for ../../elsewhere\n");
  // a convert into the current folder works
  const cwd = await Deno.makeTempDir();
  await Deno.copyFile(`${ROOT}/recipes/groq.json`, `${cwd}/groq.json`);
  const ok = await bin(BIN, ["recipe", "convert", "groq.json", "--out", "v2"], h, cwd);
  assertEquals(ok.code, 0, ok.stdout + ok.stderr);
  assertEquals(JSON.parse(await Deno.readTextFile(`${cwd}/v2/groq.json`)).format, "keyrack.recipe/2");
});
