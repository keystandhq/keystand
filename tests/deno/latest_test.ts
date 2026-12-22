// "Has this recipe changed?" before a get, tour or search (src/core/latest.ts): it asks even with a cached recipe, never
// holds or fails the command, sends nothing for a site outside the official library, and only the signed feed pull can
// change a recipe. Local throwaway Ed25519 keys; no network.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome } from "./_helpers.ts";
import { TRUSTED_KEYS } from "../../src/core/feed.ts";
import { type Places, resolveRecipe } from "../../src/core/resolve.ts";
import { recipeHash } from "../../src/core/pyjson.ts";
import * as L from "../../src/core/latest.ts";
import { requestGet } from "../../src/cli/phase4.ts";

allowTestRoots();
// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const k = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
const PUB = b64(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)));

async function bundle(version: number, path: string): Promise<[Uint8Array, string]> {
  const r: Obj = structuredClone(FULL);
  r.startUrl = `https://app.example.com${path}`;
  delete r.note;
  const b = {
    format: 1,
    version,
    generatedAt: "x",
    commit: "c",
    minEngine: 2,
    recipes: { [r.site]: { hash: await recipeHash(r), minEngine: 2, verified: "minted", recipe: r } },
  };
  const data = new TextEncoder().encode(JSON.stringify(b));
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", k.privateKey, data as BufferSource));
  return [data, JSON.stringify({ format: 1, sigs: [{ keyId: "latest-test", alg: "Ed25519", sig: b64(sig) }] })];
}

const SITE = String(FULL.site);

async function withFeed(fn: (p: Places) => Promise<void>) {
  const home = await tempHome();
  for (const d of ["user", "feed"]) await Deno.mkdir(`${home}/${d}`);
  const p: Places = {
    userRecipes: `${home}/user`,
    devRecipes: null,
    feedDir: `${home}/feed`,
    bundled: null,
    warn: () => {},
  };
  const saved = { ...TRUSTED_KEYS };
  for (const key of Object.keys(TRUSTED_KEYS)) delete TRUSTED_KEYS[key];
  Object.assign(TRUSTED_KEYS, { "latest-test": PUB });
  try {
    const [data, sig] = await bundle(100, "/old");
    await Deno.writeFile(`${p.feedDir}/recipes.json`, data);
    await Deno.writeTextFile(`${p.feedDir}/recipes.json.sig`, sig);
    await fn(p);
  } finally {
    for (const key of Object.keys(TRUSTED_KEYS)) delete TRUSTED_KEYS[key];
    Object.assign(TRUSTED_KEYS, saved);
  }
}

/** A fake network: answers /v1/latest with `version` and the feed with `feed`; records every request. */
function net(version: number | null, feed?: [Uint8Array, string]) {
  const asked: unknown[] = [], urls: string[] = [];
  const f: typeof fetch = (i, o) => {
    const url = String(i);
    urls.push(url);
    if (url === L.LATEST_URL) {
      asked.push(JSON.parse(String(o!.body)));
      return Promise.resolve(Response.json({ version }));
    }
    if (!feed) return Promise.reject(new Error("unexpected"));
    return Promise.resolve(new Response(url.endsWith(".sig") ? feed[1] : feed[0] as BufferSource));
  };
  return { asked, urls, deps: { fetch: f, env: () => null } as L.Deps };
}

const startUrl = async (p: Places) => (await resolveRecipe(SITE, p))[0]?.startUrl;

Deno.test("latest: a cached recipe still asks, every time, and nothing is pulled when we have the newest", () =>
  withFeed(async (p) => {
    const n = net(100);
    await L.freshen({ command: "get", site: SITE }, p, n.deps);
    await L.freshen({ command: "get", site: SITE }, p, n.deps);
    await L.freshen({ command: "tour", site: SITE }, p, n.deps);
    assertEquals(n.asked, [
      { command: "get", site: SITE },
      { command: "get", site: SITE },
      { command: "tour", site: SITE },
    ]);
    assertEquals(n.urls.every((u) => u === L.LATEST_URL), true);
  }));

Deno.test("latest: a newer version is pulled through the signed feed before the recipe is resolved", () =>
  withFeed(async (p) => {
    assertEquals(await startUrl(p), "https://app.example.com/old");
    await L.freshen({ command: "get", site: SITE }, p, net(200, await bundle(200, "/new")).deps);
    assertEquals(await startUrl(p), "https://app.example.com/new");
  }));

Deno.test("latest: a feed with a bad signature, or an older one, changes nothing", () =>
  withFeed(async (p) => {
    const [data] = await bundle(300, "/evil");
    const bad = JSON.stringify({ format: 1, sigs: [{ keyId: "latest-test", alg: "Ed25519", sig: "AAAA" }] });
    await L.freshen({ command: "get", site: SITE }, p, net(300, [data, bad]).deps);
    assertEquals(await startUrl(p), "https://app.example.com/old");
  }));

Deno.test("latest: a server that is down, errs, talks nonsense or never answers doesn't hold or fail anything", () =>
  withFeed(async (p) => {
    const fakes: (typeof fetch)[] = [
      () => Promise.reject(new TypeError("offline")),
      () => Promise.resolve(new Response("no", { status: 500 })),
      () => Promise.resolve(new Response("<html>")),
      () => Promise.resolve(Response.json({ version: "999" })),
      (_i, o) =>
        new Promise((_res, rej) =>
          o!.signal!.addEventListener("abort", () => rej(new Error("aborted")), { once: true })
        ),
    ];
    for (const fetch of fakes) {
      const t0 = Date.now();
      await L.freshen({ command: "get", site: SITE }, p, { fetch, env: () => null, askMs: 100 });
      assert(Date.now() - t0 < 2000);
    }
    assertEquals(await startUrl(p), "https://app.example.com/old");
  }));

Deno.test("latest: a site outside the official library, or one with the person's own recipe, sends nothing", () =>
  withFeed(async (p) => {
    const n = net(999);
    await L.freshen({ command: "get", site: "acme-internal-tool" }, p, n.deps);
    await L.freshen({ command: "tour", site: "acme-internal-tool" }, p, n.deps);
    await L.freshen({ command: "search", top: "acme-internal-tool", words: "acme deploy tool" }, p, n.deps);
    const mine: Obj = structuredClone(FULL);
    await Deno.writeTextFile(`${p.userRecipes}/${SITE}.json`, JSON.stringify(mine));
    assertEquals((await resolveRecipe(SITE, p))[1]?.source, "user");
    await L.freshen({ command: "get", site: SITE }, p, n.deps);
    assertEquals(n.urls, []);
  }));

Deno.test("latest: nothing from a dev checkout or with a feed of the person's own", () =>
  withFeed(async (p) => {
    for (const on of ["DEV", "FEED_URL"]) {
      const n = net(999);
      await L.freshen({ command: "get", site: SITE }, p, { ...n.deps, env: (k) => k === on ? "1" : null });
      assertEquals(n.urls, [], on);
    }
  }));

Deno.test("latest: a search sends its cleaned term with the top official site or no-result; a pasted key never leaves", () =>
  withFeed(async (p) => {
    const n = net(100);
    const fake = "sk-proj-" + "a1B2".repeat(12);
    await L.freshen({ command: "search", top: SITE, words: "  Send EMAIL " }, p, n.deps);
    await L.freshen({ command: "search", top: null, words: "payouts api" }, p, n.deps);
    await L.freshen({ command: "search", top: null, words: fake }, p, n.deps);
    assertEquals(n.asked, [
      { command: "search", site: SITE, term: "send email" },
      { command: "search", site: "no-result", term: "payouts api" },
      { command: "search", site: "no-result", term: "[redacted]" },
    ]);
    assert(!JSON.stringify(n.asked).includes(fake));
  }));

Deno.test("latest: a get with our server down goes on to the get itself; a tour's get doesn't ask a second time", () =>
  withFeed(async (p) => {
    const saved = { ...L.deps };
    let asked = 0;
    Object.assign(L.deps, {
      fetch: () => {
        asked++;
        return Promise.reject(new TypeError("offline"));
      },
      env: () => null,
    });
    try {
      // no background service here: reaching the "Start Keystand" answer is proof the get was attempted
      const c = { home: await tempHome(), places: p, out: () => {}, err: () => {} } as unknown as Parameters<
        typeof requestGet
      >[0];
      const fl = { ledger: { load: () => Promise.resolve([]) }, cfg: {} } as unknown as Parameters<
        typeof requestGet
      >[1];
      const r = await requestGet(c, fl, SITE, {}, true).catch((e) => ({ threw: String(e) }));
      assertEquals(asked, 1);
      assert(!JSON.stringify(r).includes("offline"), JSON.stringify(r));
      await requestGet(c, fl, SITE, { nameAs: "tour" }, true).catch(() => {});
      assertEquals(asked, 1);
    } finally {
      for (const key of Object.keys(L.deps)) delete (L.deps as unknown as Obj)[key];
      Object.assign(L.deps, saved);
    }
  }));

Deno.test("latest: the compiled keystand binary may reach both hosts it needs (the helper needs neither change)", async () => {
  const { PHASE4_CLI } = await import("../../src/permissions.ts");
  const net = PHASE4_CLI.flags.find((f) => f.startsWith("--allow-net="))!.slice("--allow-net=".length).split(",");
  assert(net.includes(new URL(L.LATEST_URL).host));
  assert(net.includes("recipes.keystand.dev"));
});
