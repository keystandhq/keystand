// The fingerprint salt and HMAC (src/helper/fingerprint.ts). The HMAC values and a salt file the Python build wrote
// are frozen in tests/fixtures/golden/ (fingerprint.json, fp_salt; made by the Python build at 2ce80ba, when it was
// removed): fingerprints already in ledgers must keep matching. Temp HOMEs and the fake `security`/`secret-tool` only.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, fakeTools, FIX, tempHome } from "./_helpers.ts";
import * as FP from "../../src/helper/fingerprint.ts";
import { runCli, type RunFn } from "../../src/helper/stores/runner.ts";

allowTestRoots();
FP.settings.defaultBackend = "file";

/** Fixed (the frozen fingerprints depend on it) and obviously fake. */
const KEY = "kgw_" + "0123456789abcdef".repeat(2) + "Q7" + "fedcba9876";
const GOLDEN = JSON.parse(await Deno.readTextFile(`${FIX}/golden/fingerprint.json`));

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

const hex = (b: Uint8Array) => FP.toHex(b);

Deno.test("fingerprint: compute equals the frozen Python values (normalised values, bytes, unicode)", async () => {
  const cases: Array<[string, string]> = [];
  for (let i = 0; i < 6; i++) {
    const salt = Uint8Array.from({ length: 16 + i * 4 }, (_, j) => (i * 37 + j * 11 + 5) % 256);
    for (const v of [KEY, `'${KEY}'\n`, `  "${KEY}"  `, "short", "", "ünïcødé-🔑", "\t\x0b\x0cx'\"", "'\"'"]) {
      cases.push([hex(salt), v]);
    }
  }
  const want: string[] = GOLDEN.compute;
  assertEquals(want.length, cases.length);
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

Deno.test("fingerprint: secret-tool and file backends; the file is 0600, in the Python build's format", async () => {
  const home = await tempHome();
  const { run } = await fakes(home);
  const s = await new FP.SaltStore(`${home}/.keystand`, "secret-tool", run).get();
  assertEquals(hex(await new FP.SaltStore(`${home}/.keystand`, "secret-tool", run).get()), hex(s));

  const kr = `${home}/.keystand`;
  const f = new FP.SaltStore(kr, "file");
  const salt = await f.get();
  assertEquals((await Deno.stat(`${kr}/fp_salt`)).mode! & 0o777, 0o600);
  // the file holds the salt as the Python build wrote it (hex + newline), and it is what the HMAC is keyed with
  const text = await Deno.readTextFile(`${kr}/fp_salt`);
  assert(/^[0-9a-f]{64}\n$/.test(text), "hex salt + newline");
  assertEquals(await f.fingerprint(KEY), await FP.compute(FP.fromHex(text.trim()), KEY));
  assertEquals(hex(await new FP.SaltStore(kr, "file").get()), hex(salt));

  // and a salt file the Python build made gives the fingerprint the Python build computed with it
  const kr2 = `${home}/.keystand2`;
  await Deno.mkdir(kr2, { recursive: true });
  const frozen = await Deno.readTextFile(`${FIX}/golden/fp_salt`);
  assert(/^[0-9a-f]{64}\n$/.test(frozen));
  await Deno.writeTextFile(`${kr2}/fp_salt`, frozen, { mode: 0o600 });
  const pyFp2: string = GOLDEN.fileFingerprint;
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
