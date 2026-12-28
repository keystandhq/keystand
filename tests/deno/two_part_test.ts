// Two-part keys (docs/two-part-keys.md), on plain data: the recipe field and its lint in all three layouts, the engine
// gate, the runner's plan, the check's Basic header against a local stand-in server (never printing either part), and
// what the helper keeps of a runner's report. Made-up values only; no browser, no real host.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import {
  b64WholeOk,
  base64SecretOk,
  checkUsesPart,
  hasKeyParts,
  keyPartsOf,
  keyPartsShapeProblem,
  partValueOk,
} from "../../src/core/recipe/parts.ts";
import { claimedVars, keyPartsProblems, lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintAny } from "../../src/core/recipe/lint_v2.ts";
import { roundTrips, v1ToV2, v2ToV1 } from "../../src/core/recipe/convert.ts";
import { compilePhases, splitPhases } from "../../src/core/recipe/phases.ts";
import { minEngineFor, publishGate, recipeMinEngine, TWO_PART_ENGINE } from "../../src/core/recipe/features.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { checkJobRecipe, checkKey, expandCheckValue, preExpandForExtension } from "../../src/helper/check.ts";
import { checkKey as runnerCheck } from "../../tools/pw_check.ts";
import { withoutPart } from "../../src/helper/pwjob.ts";

type Obj = Record<string, any>;
// made up for each run: a UUID-shaped id and a base64-shaped secret (a `+` and a `/` in it)
const ID = crypto.randomUUID();
const SECRET = "Zx9" + crypto.randomUUID().replaceAll("-", "") + "+/" + "Q".repeat(24) + "k7";
const PARTS = [
  { name: "id", envVar: "GROQ_KEY_ID", near: "Access Token ID", match: "[0-9a-f-]+" },
  { name: "secret", envVar: "GROQ_API_KEY" },
];
const base = async (): Promise<Obj> => JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/groq.json`));
const twoPart = async (extra: Obj = {}): Promise<Obj> => ({
  ...(await base()),
  keyParts: structuredClone(PARTS),
  ...extra,
});

Deno.test("parts: the recipe's two parts, or null; a wrong shape is a problem, never a one-value recipe", async () => {
  const r = await twoPart();
  assertEquals(keyPartsOf(r), {
    id: { envVar: "GROQ_KEY_ID", near: "Access Token ID", match: "[0-9a-f-]+" },
    secret: { envVar: "GROQ_API_KEY" },
  });
  assertEquals([hasKeyParts(await base()), keyPartsOf(await base())], [false, null]);
  const bad: Array<[string, unknown]> = [
    ["one part", [PARTS[1]]],
    ["three parts", [...PARTS, PARTS[0]]],
    ["secret first", [PARTS[1], PARTS[0]]],
    ["same variable twice", [{ ...PARTS[0], envVar: "GROQ_API_KEY" }, PARTS[1]]],
    ["the secret is not the recipe's envVar", [PARTS[0], { name: "secret", envVar: "OTHER_SECRET" }]],
    ["no way to find the id", [{ name: "id", envVar: "GROQ_KEY_ID" }, PARTS[1]]],
    ["two ways to find the id", [{ ...PARTS[0], selector: "#id" }, PARTS[1]]],
    ["not a list", { id: "x" }],
  ];
  for (const [what, kp] of bad) {
    const x = { ...(await base()), keyParts: kp };
    assert(keyPartsShapeProblem(x), what);
    assertEquals(keyPartsOf(x), null, what);
    assert(hasKeyParts(x), what);
    assert(lintV1(x, "groq")[0].some((e) => e.startsWith("keyParts")), what);
  }
});

Deno.test("parts: what an id part and a base64 secret may be", () => {
  assert(partValueOk(ID) && partValueOk(ID, "[0-9a-f-]+") && partValueOk("AC" + "0".repeat(32)));
  for (const no of ["short", "has space-12345", "a:b-colon-123", "quote'1234567", "dollar$1234567", "{brace}123456"]) {
    assert(!partValueOk(no), no);
  }
  assert(!partValueOk(ID, "[0-9]+"), "match is the whole value");
  assert(!partValueOk(ID, "(unclosed"), "a regex that does not compile fits nothing");
  assert(base64SecretOk(SECRET));
  assert(!base64SecretOk("plainkeywith0nlyletters1234567890"), "no + / = in it: the usual key rule decides");
  assert(!base64SecretOk("two words+/ here 1234567890abcdef"));
  assert(!base64SecretOk("short+/1a"));
});

Deno.test("lint: keyParts passes in the flat, v2 and phases layouts and round-trips; its variable is claimed", async () => {
  const r = await twoPart({ check: { url: "https://api.groq.com/x", value: "Basic {b64({part:id}:{key})}" } });
  assertEquals(lintV1(r, "groq")[0], []);
  const v2 = v1ToV2(r);
  assertEquals(v2.keyParts, PARTS);
  assertEquals(lintAny(v2, "groq")[0], []);
  assertEquals(v2ToV1(v2)!.keyParts, PARTS);
  assert(roundTrips(r));
  assertEquals(compilePhases(splitPhases(r)).keyParts, PARTS);
  assertEquals(claimedVars(r), ["GROQ_API_KEY", "GROQ_KEY_ID"]);
  assertEquals(claimedVars(await base()), ["GROQ_API_KEY"]);
  // the id by a CSS selector instead of words
  const sel = await twoPart({
    keyParts: [{ name: "id", envVar: "GROQ_KEY_ID", selector: "[data-testid=token-id]" }, PARTS[1]],
  });
  assertEquals(lintV1(sel, "groq")[0], []);
});

Deno.test("lint: what a two-part recipe may not say", async () => {
  const errs = async (extra: Obj) => keyPartsProblems(await twoPart(extra));
  const has = (E: string[], re: RegExp) => assert(E.some((e) => re.test(e)), `${re} in ${JSON.stringify(E)}`);
  has(await errs({ keyParts: [{ ...PARTS[0], color: "red" }, PARTS[1]] }), /unknown field 'color'/);
  has(await errs({ keyParts: [PARTS[0], { ...PARTS[1], near: "Secret Key" }] }), /keyParts\[1\]: unknown field/);
  has(await errs({ keyParts: [{ ...PARTS[0], envVar: "PATH" }, PARTS[1]] }), /a name ending in _ID/);
  has(await errs({ keyParts: [{ ...PARTS[0], near: "x" }, PARTS[1]] }), /label words/);
  has(await errs({ keyParts: [{ ...PARTS[0], match: "(a+)+" }, PARTS[1]] }), /keyParts\[0\]\.match/);
  has(await errs({ keyParts: [{ name: "id", envVar: "GROQ_KEY_ID", selector: "a, b" }, PARTS[1]] }), /selector/);
  has(await errs({ keyParts: [{ ...PARTS[0], shownBefore: false }, PARTS[1]] }), /shownBefore/);
  assertEquals(await errs({ keyParts: [{ ...PARTS[0], shownBefore: true }, PARTS[1]] }), []);
  has(await errs({ oneKey: true }), /not with oneKey/);
  has(await errs({ kind: "api" }), /kind "api"/);
  has(await errs({ envAliases: ["GROQ_KEY_ID"] }), /alias/);
  has(await errs({ check: { url: "https://api.groq.com/{part:id}", value: "Bearer {key}" } }), /only in check.value/);
  has(
    await errs({ check: { url: "https://api.groq.com/x", value: "Basic {b64({part:secret}:{key})}" } }),
    /only \{part:id\}/,
  );
  const r = await twoPart();
  r.steps.at(-1).existing = true;
  has(keyPartsProblems(r), /readKey.existing/);
  r.steps.pop();
  has(keyPartsProblems(r), /exactly one readKey/);
  // {part:id} in a recipe that declares no parts
  has(
    keyPartsProblems({
      ...(await base()),
      check: { url: "https://api.groq.com/x", value: "Basic {b64({part:id}:{key})}" },
    }),
    /declare keyParts/,
  );
  assertEquals(keyPartsProblems(await base()), []);
});

Deno.test("engine: keyParts needs engine 15 (shipped since ENGINE 15), so an older cap refuses it", async () => {
  const r = await twoPart();
  assertEquals([TWO_PART_ENGINE, recipeMinEngine(r), minEngineFor(v1ToV2(r))], [15, 15, 15]);
  assert(TWO_PART_ENGINE <= ENGINE, "keyParts is served by this build (since ENGINE 15)");
  let threw = "";
  try {
    publishGate(r, TWO_PART_ENGINE - 1);
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(/needs engine 15/.test(threw), threw);
  assert(recipeMinEngine(await base()) <= ENGINE, "a one-value recipe is gated as before");
});

Deno.test("plan: the id part rides on the plan; a wrong declaration is refused before anything runs", async () => {
  const plan = planRecipe(v1ToV2(await twoPart()) as any);
  assertEquals(plan.idPart, { near: "Access Token ID", match: "[0-9a-f-]+" });
  assertEquals(plan.unsupported, []);
  const sid = await twoPart({
    keyParts: [{ name: "id", envVar: "GROQ_KEY_ID", near: "Account SID", shownBefore: true }, PARTS[1]],
  });
  assertEquals(planRecipe(v1ToV2(sid) as any).idPart, { near: "Account SID", shownBefore: true });
  const one = planRecipe(v1ToV2(await base()) as any);
  assert(!("idPart" in one), "a one-value recipe's plan has no id part");
  const wrong = planRecipe(v1ToV2({ ...(await base()), keyParts: [PARTS[1]] }) as any);
  assert(!wrong.idPart && /keyParts/.test(wrong.unsupported[0].what));
  const r = await twoPart();
  r.steps.at(-1).existing = true;
  const existing = planRecipe(v1ToV2(r) as any);
  assert(!existing.idPart && /readKey/.test(existing.unsupported[0].what));
});

// ---- the check: HTTP Basic from both parts, against a stand-in server on this machine ----
const MUX = (check: Obj): Obj => ({
  site: "mux",
  domains: ["mux.com", "dashboard.mux.com"],
  envVar: "MUX_TOKEN_SECRET",
  keyParts: [{ name: "id", envVar: "MUX_TOKEN_ID", near: "Access Token ID" }, {
    name: "secret",
    envVar: "MUX_TOKEN_SECRET",
  }],
  check,
});
const BASIC = { url: "https://api.mux.com/video/v1/assets", value: "Basic {b64({part:id}:{key})}" };

/** A server that knows one pair. Its log holds only whether the header was the right one, never the header. */
async function standIn(fn: (fetchFn: typeof fetch, seen: Array<{ url: string; right: boolean }>) => Promise<void>) {
  const want = "Basic " + btoa(`${ID}:${SECRET}`);
  const seen: Array<{ url: string; right: boolean }> = [];
  const srv = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, (req) => {
    const right = req.headers.get("authorization") === want;
    seen.push({ url: new URL(req.url).pathname, right });
    return new Response(right ? "{}" : "{}", { status: right ? 200 : 401 });
  });
  const port = (srv.addr as Deno.NetAddr).port;
  // the recipe names its real https host; the stand-in answers for it, same path, same headers
  const fetchFn = ((u: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(u));
    if (url.protocol !== "https:" || url.hostname !== "api.mux.com") throw new Error("a request to another host");
    return fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init);
  }) as typeof fetch;
  try {
    await fn(fetchFn, seen);
  } finally {
    await srv.shutdown();
  }
}

Deno.test("check: Basic id:secret is assembled from both parts and answers valid; a wrong pair answers invalid", async () => {
  await standIn(async (fetchFn, seen) => {
    assert((await checkKey(MUX(BASIC), SECRET, fetchFn, false, { parts: { id: ID } })) === true, "the pair is valid");
    assertEquals(seen, [{ url: "/video/v1/assets", right: true }]);
    assert((await checkKey(MUX(BASIC), SECRET + "x", fetchFn, false, { parts: { id: ID } })) === false, "401");
    assert((await checkKey(MUX(BASIC), SECRET, fetchFn, false, { parts: { id: crypto.randomUUID() } })) === false);
    assertEquals(seen.map((s) => s.right), [true, false, false]);
  });
});

Deno.test("check: with the id missing or misshapen nothing is sent; the why names the part, never a value", async () => {
  await standIn(async (fetchFn, seen) => {
    for (
      const ctx of [undefined, {}, { parts: null }, { parts: { id: null } }, { parts: { id: "a b" } }, {
        parts: { id: "x:y-1234567" },
      }]
    ) {
      assertEquals(await checkKey(MUX(BASIC), SECRET, fetchFn, false, ctx as any), null);
    }
    assertEquals(seen, []);
  });
  const [v, why] = expandCheckValue(BASIC.value, SECRET, () => undefined, {});
  assertEquals(v, null);
  assert(/id part/.test(why!) && !why!.includes(SECRET) && !why!.includes(ID), why!);
  const [ok] = expandCheckValue(BASIC.value, SECRET, () => undefined, { parts: { id: ID } });
  assert(ok === "Basic " + btoa(`${ID}:${SECRET}`), "the header value");
  // outside b64 too (a header template that names both)
  const [plain] = expandCheckValue("{part:id}.{key}", SECRET, () => undefined, { parts: { id: ID } });
  assert(plain === `${ID}.${SECRET}`, "a plain template");
  assertEquals(
    expandCheckValue("Basic {b64({part:other}:{key})}", SECRET, () => undefined, { parts: { id: ID } })[0],
    null,
  );
});

Deno.test("check: neither part goes to a host off the recipe's domains, in a URL, or into a job for the extension", async () => {
  let called = 0;
  const spy = (() => {
    called++;
    return Promise.resolve(new Response("{}"));
  }) as unknown as typeof fetch;
  const ctx = { parts: { id: ID } };
  // off the recipe's domains (as the ceiling caps them for mux)
  assertEquals(await checkKey(MUX({ ...BASIC, url: "https://api.example.com/v1" }), SECRET, spy, false, ctx), null);
  assertEquals(
    await checkKey(MUX({ ...BASIC, url: "http://api.mux.com/video/v1/assets" }), SECRET, spy, false, ctx),
    null,
  );
  // the id in the URL, a body or an extra header: refused
  assertEquals(
    await checkKey(MUX({ ...BASIC, url: "https://api.mux.com/v1/{part:id}" }), SECRET, spy, false, ctx),
    null,
  );
  assertEquals(
    await checkKey(MUX({ ...BASIC, headers: { "X-Token-Id": "{part:id}" } }), SECRET, spy, false, ctx),
    null,
  );
  assertEquals(
    await checkKey(MUX({ ...BASIC, method: "POST", body: '{"id":"{part:id}"}' }), SECRET, spy, false, ctx),
    null,
  );
  assertEquals(called, 0);
  // no check job for the extension carries a part
  assert(checkUsesPart(BASIC));
  for (const f of [preExpandForExtension, checkJobRecipe]) {
    const [job, why] = f(MUX(BASIC), SECRET, () => undefined, ctx);
    assertEquals(job, null);
    assert(/helper only/.test(why!) && !why!.includes(ID) && !why!.includes(SECRET), why!);
  }
  // the runner's own check after a mint has only the secret: it asks nothing
  assertEquals(await runnerCheck(MUX(BASIC) as any, SECRET, spy), "unknown");
  assertEquals(called, 0);
});

Deno.test("check: a one-value recipe's check is as before", async () => {
  const seen: string[] = [];
  const f = ((_u: unknown, init?: RequestInit) => {
    seen.push(String((init?.headers as Obj).Authorization));
    return Promise.resolve(new Response("{}"));
  }) as unknown as typeof fetch;
  const r = { site: "mux", domains: ["mux.com"], check: { url: "https://api.mux.com/x" } };
  assertEquals(await checkKey(r, "placeholder-key-000000000001", f), true);
  assertEquals(seen, ["Bearer placeholder-key-000000000001"]);
  assertEquals(expandCheckValue("Bearer {key}", "k1", () => undefined), ["Bearer k1", null]);
  assert(!checkUsesPart(r.check));
});

Deno.test("the helper keeps nothing of the id from a runner's report but the part itself", () => {
  const r = withoutPart(ID, {
    key: SECRET,
    siteKeyIdHint: ID,
    newRows: [{ text: `my-label ${ID} Video`, ids: [ID], display: null }],
    rowDisplays: [`x ${ID}`],
    listUrl: `https://dashboard.mux.com/tokens/${ID}`,
    checkVars: { tokenId: ID },
    steps: 7,
  });
  assert(r.key === SECRET && r.idPart === ID, "both parts handed on");
  const { key: _k, idPart: _i, ...rest } = r;
  assert(!JSON.stringify(rest).includes(ID), "the id is nowhere else");
  assert(!("siteKeyIdHint" in rest), "a site key id that is the id part is dropped");
  assertEquals([rest.newRows[0].text, rest.steps], ["my-label [ID] Video", 7]);
  // no id part: the report is returned as it is
  const plain = { key: "k", siteKeyIdHint: "abc", newRows: [] };
  assert(withoutPart(null, plain) === plain);
});

Deno.test("b64WholeOk (1.1.8): a one-value key with the recipe's prefix and a base64 tail; never without a prefix", () => {
  const k = "teable_acc1a2B3c4D5e6F7g8H_Zm9v+YmFy/YmF6cXV4MTIzNDU2Nzg5MA==";
  assert(b64WholeOk(k, "teable_"));
  assert(!b64WholeOk(k, null), "no prefix: no change");
  assert(!b64WholeOk(k, "sk-"), "another prefix");
  assert(!b64WholeOk("teable_short1+=", "teable_"), "under 24 characters");
  assert(!b64WholeOk("teable_" + "a1".repeat(600), "teable_"), "over 1024 characters");
  assert(!b64WholeOk("teable_x1 https://a.b/c+d=1234567890", "teable_"), "spaces, a URL");
  assert(!b64WholeOk("teable_abcdefghijklmnopqrstuvwxyz+/=", "teable_"), "no digit");
});
