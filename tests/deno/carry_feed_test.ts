// Where a recipe comes from, carried over from tests/test_feed.py (ResolveAndPullTest) when the Python build was
// removed: user > dev > official; of the official copies the newer verified bundle wins (feed or bundled snapshot);
// a copy for a newer engine falls back to a compatible one; a tampered cache is ignored; the placeholder trust set
// disables the official copies but never the user's or dev ones. Local throwaway Ed25519 keys only.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome } from "./_helpers.ts";
import { TRUSTED_KEYS } from "../../src/core/feed.ts";
import { ENGINE, listRecipes, type Places, resolveRecipe, userRecipeProblem } from "../../src/core/resolve.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import { recipeMinEngine } from "../../src/core/recipe/features.ts";

allowTestRoots();
type Obj = Record<string, any>;
const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

function example(path: string): Obj {
  const r = structuredClone(FULL);
  r.startUrl = `https://app.example.com${path}`;
  delete r.note;
  return r;
}

const k = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
const PUB = b64(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)));

async function bundle(version: number, r: Obj, minEngine = 2): Promise<[Uint8Array, string]> {
  const b = {
    format: 1,
    version,
    generatedAt: "x",
    commit: "c",
    minEngine: 2,
    recipes: { [r.site]: { hash: await recipeHash(r), minEngine, verified: "minted", recipe: r } },
  };
  const data = new TextEncoder().encode(JSON.stringify(b));
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", k.privateKey, data as BufferSource));
  return [data, JSON.stringify({ format: 1, sigs: [{ keyId: "carry-test", alg: "Ed25519", sig: b64(sig) }] })];
}

async function places(): Promise<Places & { home: string }> {
  const home = await tempHome();
  for (const d of ["user", "dev", "feed"]) await Deno.mkdir(`${home}/${d}`);
  return {
    home,
    userRecipes: `${home}/user`,
    devRecipes: `${home}/dev`,
    feedDir: `${home}/feed`,
    bundled: `${home}/bundled.json`,
    warn: () => {},
  };
}

async function put(path: string, [data, sig]: [Uint8Array, string]) {
  await Deno.writeFile(path, data);
  await Deno.writeTextFile(path + ".sig", sig);
}

/** Trust the throwaway key (and only for this test); `unset` leaves only the placeholder. */
async function trusting(fn: () => Promise<void>, unset = false) {
  const saved = { ...TRUSTED_KEYS };
  for (const key of Object.keys(TRUSTED_KEYS)) delete TRUSTED_KEYS[key];
  Object.assign(TRUSTED_KEYS, unset ? { UNSET: "" } : { UNSET: "", "carry-test": PUB });
  try {
    await fn();
  } finally {
    for (const key of Object.keys(TRUSTED_KEYS)) delete TRUSTED_KEYS[key];
    Object.assign(TRUSTED_KEYS, saved);
  }
}

Deno.test("resolve: user > dev > feed > bundled, with what each one shadows", () =>
  trusting(async () => {
    const p = await places();
    await put(p.bundled!, await bundle(202601010000, example("/bundled")));
    await put(`${p.feedDir}/recipes.json`, await bundle(202602010000, example("/feed")));
    let [r, m] = await resolveRecipe("example", p);
    assertEquals([m!.source, r!.startUrl, m!.version], ["feed", "https://app.example.com/feed", 202602010000]);
    assertEquals(m!.shadows, ["bundled"]);
    await Deno.writeTextFile(`${p.devRecipes}/example.json`, JSON.stringify(example("/dev")));
    assertEquals((await resolveRecipe("example", p))[1]!.source, "dev");
    assertEquals((await resolveRecipe("example", { ...p, devRecipes: null }))[1]!.source, "feed"); // not a checkout
    await Deno.writeTextFile(`${p.userRecipes}/example.json`, JSON.stringify(example("/mine")));
    [r, m] = await resolveRecipe("example", p);
    assertEquals([m!.source, m!.shadows], ["user", ["dev", "feed", "bundled"]]);
    assertEquals(r!.startUrl, "https://app.example.com/mine");
    const list = await listRecipes(p);
    assertEquals(list.map((x) => [x.site, x.source]), [["example", "user"]]);
  }));

Deno.test("resolve: a newer bundled snapshot beats an older feed; a too-new engine falls back to a compatible copy", () =>
  trusting(async () => {
    const p = await places();
    await put(p.bundled!, await bundle(202603010000, example("/bundled")));
    await put(`${p.feedDir}/recipes.json`, await bundle(202602010000, example("/feed")));
    assertEquals((await resolveRecipe("example", p))[1]!.source, "bundled");
    const q = await places();
    await put(q.bundled!, await bundle(202601010000, example("/bundled")));
    await put(`${q.feedDir}/recipes.json`, await bundle(202602010000, example("/feed"), ENGINE + 1));
    assertEquals((await resolveRecipe("example", q))[1]!.source, "bundled");
  }));

Deno.test("resolve: a tampered feed cache is ignored (never a fallback to its contents)", () =>
  trusting(async () => {
    const p = await places();
    const [data, sig] = await bundle(202602010000, example("/feed"));
    const evil = new TextEncoder().encode(new TextDecoder().decode(data).replace("/feed", "/evil"));
    await put(`${p.feedDir}/recipes.json`, [evil, sig]);
    assertEquals(await resolveRecipe("example", p), [null, null]);
  }));

Deno.test("resolve: the placeholder trust set disables official copies, never the user's or dev ones", async () => {
  const p = await places();
  await trusting(async () => {
    await put(p.bundled!, await bundle(202601010000, example("/bundled")));
  });
  await trusting(async () => {
    assertEquals(await resolveRecipe("example", p), [null, null]);
    await Deno.writeTextFile(`${p.devRecipes}/example.json`, JSON.stringify(example("/dev")));
    assertEquals((await resolveRecipe("example", p))[1]!.source, "dev");
  }, true);
});

Deno.test("resolve: a user recipe that fails lint is refused (said once), and a bad site name finds nothing", async () => {
  const p = await places();
  const said: string[] = [];
  const bad = { ...example("/mine"), envVar: "PATH" };
  await Deno.writeTextFile(`${p.userRecipes}/example.json`, JSON.stringify(bad));
  await Deno.writeTextFile(`${p.devRecipes}/example.json`, JSON.stringify(example("/dev")));
  const q = { ...p, warn: (m: string) => said.push(m) };
  assertEquals((await resolveRecipe("example", q))[1]!.source, "dev");
  assert(said.some((m) => m.includes("refused your recipe example.json")), said.join("\n"));
  const n = said.length;
  await resolveRecipe("example", q);
  assertEquals(said.length, n, "said once per file version");
  assert((await userRecipeProblem("example", q))!.includes(`${p.userRecipes}/example.json doesn't load`));
  assertEquals(await userRecipeProblem("nothere", q), null);
  assertEquals(await resolveRecipe("../etc/passwd", q), [null, null]);
});

Deno.test("resolve: a recipe stamped engine 15 (revoke.method auto / keyParts) is served at ENGINE 15 and never to engine 14", () =>
  trusting(async () => {
    for (
      const r of [{ ...example("/auto"), revoke: { method: "auto" } }, { ...example("/parts"), keyParts: [{}, {}] }]
    ) {
      const stamp = recipeMinEngine(r);
      assertEquals(stamp, 15);
      const p = await places();
      await put(`${p.feedDir}/recipes.json`, await bundle(202602010000, r, stamp));
      assertEquals((await resolveRecipe("example", p))[1]?.source, "feed", "served at engine >= 15");
      assert(stamp > 14, "an engine-14 copy (stamp <= 14 only) never takes it");
    }
  }));

Deno.test("resolve: a recipe stamped engine 16 (revoke.openVia list / revoke.panel) is served at ENGINE 16; a stamp above ENGINE is not", () =>
  trusting(async () => {
    const panel = {
      ...example("/panel"),
      revoke: { rowText: "{label}", rowOpen: { text: "Details" }, after: [{ click: "Revoke" }], panel: true },
    };
    for (const r of [{ ...example("/list"), revoke: { method: "auto", openVia: ["Settings", "Keys"] } }, panel]) {
      const stamp = recipeMinEngine(r);
      assertEquals(stamp, 16);
      const p = await places();
      await put(`${p.feedDir}/recipes.json`, await bundle(202602010000, r, stamp));
      assertEquals((await resolveRecipe("example", p))[1]?.source, "feed", "served at engine >= 16");
      assert(stamp > 15, "an engine-15 copy (stamp <= 15 only) never takes it");
      // the same check an engine-15 copy makes, one engine up: a stamp above this ENGINE is never served from the feed
      const q = await places();
      await put(`${q.feedDir}/recipes.json`, await bundle(202602010000, r, ENGINE + 1));
      assert((await resolveRecipe("example", q))[1]?.source !== "feed", "a newer engine's recipe is skipped");
    }
  }));
