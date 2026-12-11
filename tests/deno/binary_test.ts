// The compiled keystand (deno task compile): smoke tests and the baked permissions actually biting.
// Skipped when dist/keystand hasn't been built.
import { assert, assertEquals } from "./_assert.ts";
import { bin, deadPort, FIX, PERSONAL_SLUG_PENDING, ROOT, tempHome, tsCli } from "./_helpers.ts";

const BIN = `${ROOT}/dist/keystand`;
const HELPER = `${ROOT}/dist/keystand-helper`;
const built = await Deno.stat(BIN).then(() => true, () => false);
const builtHelper = await Deno.stat(HELPER).then(() => true, () => false);

Deno.test({ name: "binary: --version, licenses, permissions", ignore: !built }, async () => {
  const h = await tempHome();
  const v = await bin(BIN, ["--version"], h);
  assert(/^keystand 2\.0\.0-phase\d \(deno \d+\.\d+\.\d+, engine \d+\)\n$/.test(v.stdout), v.stdout);
  const l = await bin(BIN, ["licenses"], h);
  assert(l.stdout.includes("MIT License") && l.stdout.includes("V8") && l.stdout.includes("BSD"));
  const p = await bin(BIN, ["permissions"], h);
  // Phase 4 CLI: the stores run in-process (write guarded by fs.ts), network only to listed hosts, never 8799
  assert(p.stdout.includes("profile phase4-cli"), p.stdout);
  assert(p.stdout.includes("--allow-net=127.0.0.1:8798,") && p.stdout.includes("api.cloudflare.com"), p.stdout);
  assert(p.stdout.includes("--allow-run=security,secret-tool,op,"), p.stdout);
  assert(!p.stdout.includes("8799") && !/--allow-net(?!=)/.test(p.stdout) && !/--allow-run(?!=)/.test(p.stdout));
});

Deno.test({
  name: "binary: the CLI binary can't serve; the helper binary serves only from $HOME",
  ignore: !built || !builtHelper,
}, async () => {
  const h = await tempHome();
  const s = await bin(BIN, ["serve"], h);
  assertEquals(s.code, 1);
  assert(s.stderr.includes("keystand-helper serve"), s.stderr);
  const proj = await Deno.makeTempDir();
  const r = await bin(HELPER, ["serve"], h, proj);
  assertEquals(r.code, 1);
  assert(r.stderr.includes("start me in your home folder"), r.stderr);
  const p = await bin(HELPER, ["permissions"], h);
  assert(p.stdout.includes("profile phase4-helper"), p.stdout);
  assert(
    p.stdout.includes("--allow-net=127.0.0.1:8798,indraneelk.github.io,") &&
      p.stdout.includes("--allow-run=security,secret-tool,op,"),
  );
  // drive commands with no helper running: a clear message, nothing else
  const d = await bin(BIN, ["snapshot"], h, ROOT, { KEYSTAND_NEXT_PORT: String(deadPort()) }); // never a live helper
  assertEquals(d.code, 1);
  assert(d.stderr.includes("helper isn't running"), d.stderr);
  const sc = await bin(BIN, ["screenshot", "x.png"], h);
  assertEquals(sc.code, 2);
  assert(sc.stderr.includes("no screenshot for agents"));
});

Deno.test(
  { name: "binary: recipe lint (v1 + v2), recipe list and list --json match the CLI run from source", ignore: !built },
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
      const src = await tsCli(args, h), b = await bin(BIN, args, h);
      assertEquals(b.stdout, src.stdout, args.join(" "));
      assertEquals(b.code, src.code);
    }
    const v2 = await bin(BIN, [
      "recipe",
      "lint",
      "--tier",
      "verified",
      // not the recipes awaiting re-learning in another account: their personal slug is an error at this tier
      ...[...Deno.readDirSync(`${ROOT}/recipes/v2`)].filter((e) =>
        !PERSONAL_SLUG_PENDING.includes(e.name.replace(/\.json$/, ""))
      )
        .map((e) => `recipes/v2/${e.name}`),
    ], h);
    assertEquals(v2.code, 0, v2.stdout);
    assert(/^(\d+)\/\1 recipes pass\n/m.test(v2.stdout.split("\n").slice(-2).join("\n")), v2.stdout);
    const c = await bin(BIN, ["recipe", "convert", "--check"], h);
    assertEquals(c.code, 0, c.stdout);
  },
);

Deno.test({
  name: "binary: reads outside Keyrack's folders are refused; network outside the baked hosts is refused",
  ignore: !built,
}, async () => {
  const h = await tempHome();
  // Phase 4: write is unscoped (the stores run in the CLI); src/core/fs.ts's folder guard is what keeps it narrow
  // (tests/deno/core_test.ts). The baked net list still bites: the old 8799 port is not in it.
  const p = await bin(BIN, ["permissions"], h);
  assert(!p.stdout.includes("127.0.0.1:8799"), p.stdout);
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

Deno.test({ name: "binary: keystand --help and skill-md name the product keystand", ignore: !built }, async () => {
  const h = await tempHome();
  const help = await bin(BIN, ["--help"], h);
  assert(help.stdout.startsWith("keystand "), help.stdout);
  assert(!help.stdout.includes("keyrack-next"), help.stdout);
  const skill = await bin(BIN, ["skill-md"], h);
  assertEquals(skill.code, 0);
  assert(skill.stdout.startsWith("---\nname: keystand\n"), skill.stdout.slice(0, 80));
  assert(skill.stdout.includes("keystand_get"), "the MCP tool names are keystand_*");
});
