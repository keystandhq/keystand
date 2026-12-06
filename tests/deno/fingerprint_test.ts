// The fingerprint salt and HMAC (src/helper/fingerprint.ts; tests/test_where.py SaltTest). Python is the oracle
// for the HMAC values and for salts the other build wrote. Temp HOMEs and the fake `security`/`secret-tool` only.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, fakeTools, ROOT, runEnv, tempHome } from "./_helpers.ts";
import * as FP from "../../src/helper/fingerprint.ts";
import { runCli, type RunFn } from "../../src/helper/stores/runner.ts";

allowTestRoots();
FP.settings.defaultBackend = "file";

const KEY = "kgw_" + crypto.randomUUID().replaceAll("-", "") + "Q7" +
  crypto.randomUUID().replaceAll("-", "").slice(0, 10);

/** runCli with argv[0] pinned to the fake in `bin` (never the real Keychain). */
function fakeRunner(bin: string): RunFn {
  return (argv, o = {}) => runCli(argv, { ...o, binary: `${bin}/${argv[0]}` });
}

async function fakes(home: string) {
  const t = await fakeTools(home);
  return { run: fakeRunner(`${home}/fakebin`), state: t.state, path: t.path };
}

async function calls(state: string): Promise<any[]> {
  try {
    return (await Deno.readTextFile(`${state}/calls.jsonl`)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

async function py(code: string, home: string, input: unknown = null): Promise<any> {
  const env: Record<string, string> = { PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin", HOME: home };
  const r = await runEnv(
    "python3",
    ["-c", `import sys, json; sys.path.insert(0, ${JSON.stringify(ROOT)})\n${code}`],
    env,
    home,
    JSON.stringify(input),
  );
  if (r.code !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

const hex = (b: Uint8Array) => FP.toHex(b);

Deno.test("fingerprint: compute is byte-identical to Python (normalised values, bytes, unicode)", async () => {
  const home = await tempHome();
  const cases: Array<[string, string]> = [];
  for (let i = 0; i < 6; i++) {
    const salt = crypto.getRandomValues(new Uint8Array(16 + i * 4));
    for (const v of [KEY, `'${KEY}'\n`, `  "${KEY}"  `, "short", "", "ünïcødé-🔑", "\t\x0b\x0cx'\"", "'\"'"]) {
      cases.push([hex(salt), v]);
    }
  }
  const want = await py(
    "from kgstores import fingerprint as F\nprint(json.dumps([F.compute(bytes.fromhex(s), v) for s, v in json.load(sys.stdin)]))",
    home,
    cases,
  );
  const got = [];
  for (const [s, v] of cases) got.push(await FP.compute(FP.fromHex(s), v));
  assertEquals(got, want);
});

Deno.test("fingerprint: keyed, normalised like sha256, h1: + 32 hex", async () => {
  const a = crypto.getRandomValues(new Uint8Array(32)), b = crypto.getRandomValues(new Uint8Array(32));
  assertEquals(await FP.compute(a, KEY), await FP.compute(a, `'${KEY}'\n`));
  assert((await FP.compute(a, KEY)) !== (await FP.compute(b, KEY)));
  const f = await FP.compute(a, KEY);
  assert(f.startsWith("h1:") && f.length === 35);
  assert(!f.includes(KEY.slice(0, 8)));
  assert(
    FP.same(f, f) && !FP.same(f, f.slice(0, -1) + (f.endsWith("0") ? "1" : "0")) && !FP.same(f, null) &&
      !FP.same(null, null),
  );
});

Deno.test("fingerprint: Keychain salt created once (over stdin) and reused", async () => {
  const home = await tempHome();
  const { run, state } = await fakes(home);
  const s1 = await new FP.SaltStore(`${home}/.keystand`, "keychain", run).get();
  assertEquals(s1.length, 32);
  assertEquals(hex(await new FP.SaltStore(`${home}/.keystand`, "keychain", run).get()), hex(s1));
  const items = JSON.parse(await Deno.readTextFile(`${state}/security.json`)).items;
  assertEquals(items["keystand-fingerprint|salt:install"].value, hex(s1));
  assert(!("keyrack-fingerprint|salt:install" in items) && !("keygal-fingerprint|salt:install" in items));
  for (const c of await calls(state)) assert(!c.argv.join(" ").includes(hex(s1)), "salt in argv");
});

for (const oldName of ["keyrack-fingerprint", "keygal-fingerprint"]) {
  Deno.test(`fingerprint: a pre-rename (${oldName}) salt is used and copied under the new name`, async () => {
    const home = await tempHome();
    const { run, state } = await fakes(home);
    const old = "ab".repeat(32);
    await Deno.writeTextFile(
      `${state}/security.json`,
      JSON.stringify({ items: { [`${oldName}|salt:install`]: { value: old } } }),
    );
    assertEquals(hex(await new FP.SaltStore(`${home}/.keystand`, "keychain", run).get()), old);
    const items = JSON.parse(await Deno.readTextFile(`${state}/security.json`)).items;
    assertEquals(items["keystand-fingerprint|salt:install"].value, old);
    assertEquals(items[`${oldName}|salt:install`].value, old); // left in place
  });
}

Deno.test("fingerprint: with both old salts, the Keyrack one wins (newest old name first)", async () => {
  const home = await tempHome();
  const { run, state } = await fakes(home);
  const kr = "cd".repeat(32), kg = "ef".repeat(32);
  await Deno.writeTextFile(
    `${state}/security.json`,
    JSON.stringify({
      items: { "keyrack-fingerprint|salt:install": { value: kr }, "keygal-fingerprint|salt:install": { value: kg } },
    }),
  );
  assertEquals(hex(await new FP.SaltStore(`${home}/.keystand`, "keychain", run).get()), kr);
});

Deno.test("fingerprint: locked Keychain throws; tryFingerprint returns null", async () => {
  const home = await tempHome();
  const { run, state, path } = await fakes(home);
  await Deno.writeTextFile(`${state}/scenario.json`, JSON.stringify({ security: { mode: "locked" } }));
  await assertRejects(() => new FP.SaltStore(`${home}/.keystand`, "keychain", run).get(), "Keychain not readable");
  // the default runner resolves `security` on PATH: the fake one first, never the real Keychain
  const oldPath = Deno.env.get("PATH")!;
  Deno.env.set("PATH", path);
  FP.settings.defaultBackend = "keychain";
  try {
    assertEquals(await FP.tryFingerprint(`${home}/.keystand`, KEY), null);
  } finally {
    FP.settings.defaultBackend = "file";
    Deno.env.set("PATH", oldPath);
    FP.cache.delete(`${home}/.keystand`);
  }
  await assertRejects(() => new FP.SaltStore(`${home}/.keystand`, "file").get(false), "no fingerprint salt yet");
});

Deno.test("fingerprint: secret-tool and file backends; the file is 0600 and shared with Python", async () => {
  const home = await tempHome();
  const { run } = await fakes(home);
  const s = await new FP.SaltStore(`${home}/.keystand`, "secret-tool", run).get();
  assertEquals(hex(await new FP.SaltStore(`${home}/.keystand`, "secret-tool", run).get()), hex(s));

  const kr = `${home}/.keystand`;
  const f = new FP.SaltStore(kr, "file");
  const salt = await f.get();
  assertEquals((await Deno.stat(`${kr}/fp_salt`)).mode! & 0o777, 0o600);
  // Python reads the TS-made salt file and computes the same fingerprint
  const pyFp = await py(
    "from kgstores import fingerprint as F\nh, v = json.load(sys.stdin)\nprint(json.dumps(F.SaltStore(h, backend='file').fingerprint(v)))",
    home,
    [kr, KEY],
  );
  assertEquals(pyFp, await f.fingerprint(KEY));
  assertEquals(hex(await new FP.SaltStore(kr, "file").get()), hex(salt));

  // and TS reads a Python-made one
  const kr2 = `${home}/.keystand2`;
  const pyFp2 = await py(
    "from kgstores import fingerprint as F\nh, v = json.load(sys.stdin)\nprint(json.dumps(F.SaltStore(h, backend='file').fingerprint(v)))",
    home,
    [kr2, KEY],
  );
  assertEquals(await new FP.SaltStore(kr2, "file").fingerprint(KEY), pyFp2);
  FP.cache.clear();
  assertEquals(await FP.tryFingerprint(kr2, KEY), pyFp2);
  assert(FP.storeFor(kr2) === FP.storeFor(kr2));
});

Deno.test("fingerprint: a malformed salt is refused", async () => {
  const home = await tempHome();
  await Deno.mkdir(`${home}/.keystand`);
  await Deno.writeTextFile(`${home}/.keystand/fp_salt`, "abcd\n");
  await assertRejects(() => new FP.SaltStore(`${home}/.keystand`, "file").get(), "malformed");
  await Deno.writeTextFile(`${home}/.keystand/fp_salt`, "zz\n");
  await assertRejects(() => new FP.SaltStore(`${home}/.keystand`, "file").get(), "malformed");
});
