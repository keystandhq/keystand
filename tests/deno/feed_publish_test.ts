// feed_publish: the bundle it builds and signs is accepted by the shipped verifier (signature + every
// recipe hash), the bytes are deterministic and carry exactly the shipped recipe set, and a tampered
// byte, a foreign key or a re-signed value tamper fails closed. Keygen round-trip; the private seed
// never reaches the output.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { allowTestRoots, readJson, ROOT, tempHome } from "./_helpers.ts";
import { SHIP_LEVELS, verifyBundle } from "../../src/core/feed.ts";
import * as pub from "../../tools/feed_publish.ts";

allowTestRoots();

Deno.test("buildBundle: SHIP_LEVELS only, free text stripped, deterministic bytes, generatedAt from version", async () => {
  const a = await pub.buildBundle({ version: 202612050000, commit: "test" });
  assertEquals(a.bytes, (await pub.buildBundle({ version: 202612050000, commit: "test" })).bytes);
  const b = JSON.parse(new TextDecoder().decode(a.bytes));
  assertEquals(
    [b.format, b.version, b.generatedAt, b.commit, b.minEngine],
    [1, 202612050000, "2026-12-05T00:00:00Z", "test", 2],
  );
  let onDisk = 0;
  for await (const e of Deno.readDir(`${ROOT}/recipes`)) {
    if (!e.name.endsWith(".json")) continue;
    onDisk++;
    const r = await readJson(`${ROOT}/recipes/${e.name}`);
    if ([...SHIP_LEVELS, "key", "start-to-revoke"].includes(r.verified.level)) {
      assert(b.recipes[r.site], `${e.name} shipped`);
    }
  }
  assertEquals(a.shipped.length + a.skipped.length, onDisk);
  assertEquals(Object.keys(b.recipes).length, a.shipped.length);
  for (const [site, e] of Object.entries<Record<string, any>>(b.recipes)) {
    assert(SHIP_LEVELS.includes(e.verified), site);
    assert(typeof e.hash === "string" && e.hash.startsWith("sha256:"), site);
    assert(Number.isInteger(e.minEngine) && e.minEngine >= 1, site);
    assertEquals(e.recipe.site, site);
  }
  const freeText = (x: unknown): boolean =>
    Array.isArray(x)
      ? x.some(freeText)
      : !!x && typeof x === "object"
      ? Object.entries(x).some(([k, v]) => ["note", "notes", "docs"].includes(k) || freeText(v))
      : false;
  assert(!freeText(b.recipes));
});

Deno.test("keygen: 0600 private file, refuses to overwrite, public file carries the pinned half", async () => {
  const home = await tempHome();
  const k = await pub.keygen({
    keyId: "test-1",
    privatePath: `${home}/k.private.json`,
    publicPath: `${home}/k.public.json`,
  });
  assertEquals((await Deno.stat(`${home}/k.private.json`)).mode! & 0o777, 0o600);
  await assertRejects(
    () => pub.keygen({ keyId: "test-2", privatePath: `${home}/k.private.json`, publicPath: `${home}/k2.public.json` }),
    "refusing to overwrite",
  );
  const key = await pub.loadKeyFile(`${home}/k.private.json`);
  assertEquals(key.keyId, "test-1");
  assertEquals(key.seed.length, 32);
  assertEquals(key.publicB64, k.publicB64);
  const u = await readJson(`${home}/k.public.json`);
  assertEquals([u.keyId, u.alg, u.public], ["test-1", "Ed25519", k.publicB64]);
  assert((await pub.fingerprint(k.publicB64)).startsWith("sha256:"));
  await assertRejects(() => pub.loadKeyFile(`${home}/k.public.json`), "missing keyId/seed/public");
});

Deno.test("sign + verify: the shipped verifier accepts; a flipped byte, a foreign key or a re-signed tamper fails", async () => {
  const home = await tempHome();
  await pub.keygen({ keyId: "test-1", privatePath: `${home}/k.private.json`, publicPath: `${home}/k.public.json` });
  const key = await pub.loadKeyFile(`${home}/k.private.json`);
  const built = await pub.buildBundle({ version: 202612050000, commit: "test" });
  const { sigText, pubs } = await pub.signBundle(built.bytes, [key]);
  assertEquals(Object.keys(pubs), ["test-1"]);
  const b = await verifyBundle(built.bytes, sigText, pubs); // signature + every recipe hash
  assertEquals(b.version, 202612050000);
  const t = built.bytes.slice();
  t[Math.floor(t.length / 2)] ^= 1;
  await assertRejects(() => verifyBundle(t, sigText, pubs), "no valid signature");
  // a tampered recipe value signed by a key nobody pinned: refused at the signature
  const forged = JSON.parse(new TextDecoder().decode(built.bytes)) as Record<string, any>;
  const site = Object.keys(forged.recipes)[0];
  forged.recipes[site].recipe.verified.level = "docs-only";
  const fb = new TextEncoder().encode(JSON.stringify(forged));
  await pub.keygen({ keyId: "foreign", privatePath: `${home}/f.private.json`, publicPath: `${home}/f.public.json` });
  const fkey = await pub.loadKeyFile(`${home}/f.private.json`);
  const fsig = (await pub.signBundle(fb, [fkey])).sigText;
  await assertRejects(() => verifyBundle(fb, fsig, pubs), "no valid signature");
  // …and even if the attacker's key were pinned, the per-recipe hash catches the value tamper
  await assertRejects(() => verifyBundle(fb, fsig, { foreign: fkey.publicB64 }), "hash mismatch");
});

Deno.test("publish: writes <out>/v1/recipes.json + .sig that verify from disk", async () => {
  const home = await tempHome();
  await pub.keygen({ keyId: "test-1", privatePath: `${home}/k.private.json`, publicPath: `${home}/k.public.json` });
  const r = await pub.publish({
    out: `${home}/dist`,
    keyFile: `${home}/k.private.json`,
    version: 202612050000,
    commit: "test",
  });
  assertEquals([r.version, r.count, r.keyIds, r.bundlePath], [
    202612050000,
    (await pub.buildBundle({ version: 202612050000, commit: "test" })).shipped.length,
    ["test-1"],
    `${home}/dist/v1/recipes.json`,
  ]);
  const data = await Deno.readFile(`${home}/dist/v1/recipes.json`);
  const sig = await Deno.readTextFile(`${home}/dist/v1/recipes.json.sig`);
  const u = await readJson(`${home}/k.public.json`);
  const b = await verifyBundle(data, sig, { [u.keyId]: u.public });
  assertEquals(b.version, 202612050000);
});

Deno.test("buildBundle: key, start-to-revoke and lifecycle all ship as lifecycle, the word installed copies know", async () => {
  for (const level of ["key", "start-to-revoke", "lifecycle"]) {
    const dir = `${await tempHome()}/recipes`;
    await Deno.mkdir(dir);
    const r = await readJson(`${ROOT}/recipes/weatherapi.json`);
    r.verified = { level, at: "2026-12-16" };
    await Deno.writeTextFile(`${dir}/weatherapi.json`, JSON.stringify(r));
    const a = await pub.buildBundle({ recipesDir: dir, version: 202612160000, commit: "test" });
    assertEquals(a.shipped, ["weatherapi"]);
    const e = (a.bundle.recipes as Record<string, any>).weatherapi;
    assertEquals([e.verified, e.recipe.verified.level], ["lifecycle", "lifecycle"]);
  }
});
