// The fixes for the bugs that blocked recipe learning on 2026-12-08 (helper side; the browser side is in
// tests/e2e/scenarios/learnbugs2.lab.js and dashboard.lab.js): the keys list a row was seen on (listUrl), the site's
// id shown as text (textId), check.headers, the public-check probe, and readKey's id:secret rule.
import { assert, assertEquals } from "./_assert.ts";
import { listUrlOf, revokeIdentity, revokeJobArgs, textIdFor } from "../../src/helper/sitekeys.ts";
import { bogusKey, checkExtraHeaders, checkKey, probeCheck } from "../../src/helper/check.ts";
import { keyProblem } from "../../src/core/injection.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";

// ---- readKey: an id:secret key (fal) ----
const HEX = (n: number, seed: string) => (seed.repeat(n)).slice(0, n);
const ID = `${HEX(8, "a1b2")}-${HEX(4, "c3d4")}-${HEX(4, "e5f6")}-${HEX(4, "a7b8")}-${HEX(12, "c9d0")}`; // uuid-shaped
const SECRET = HEX(32, "f1e2d3c4");
const PAIR = `${ID}:${SECRET}`;
const FAL_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{32}";

Deno.test("keyProblem: an id:secret pair passes only with a brief format that describes the whole pair", () => {
  assertEquals(keyProblem(PAIR, { regex: FAL_RE }), null);
  // no brief regex, or one without a colon, or one that doesn't compile: refused (it used to pass a broken regex)
  assertEquals(keyProblem(PAIR, {}), "not key-shaped");
  assertEquals(keyProblem(PAIR, { regex: "[0-9a-f-]+" }), "not key-shaped");
  assertEquals(keyProblem(PAIR, { regex: "([0-9a-f:" }), "not key-shaped");
  // the regex must match the WHOLE candidate (an unanchored format used to accept anything containing a match)
  assertEquals(keyProblem(`${PAIR}`, { regex: "[0-9a-f]{4}:[0-9a-f]{4}" }), "not key-shaped");
  // page text is never a pair: a half that isn't key-shaped, three parts, a URL, words
  for (
    const text of [
      `note:${SECRET}`,
      `${ID}:${SECRET}:${SECRET}`,
      `https://${ID}.example:${SECRET}`,
      "Created:2026-12-08T10:00:00Z",
      `${ID}: ${SECRET}`,
      `:${SECRET}`,
    ]
  ) assert(keyProblem(text, { regex: FAL_RE }) !== null, text);
  // a prefix still applies; a pair already on the page before the mint is not new
  assertEquals(keyProblem(PAIR, { regex: FAL_RE, prefix: "fal_" }), "does not start with fal_");
  assertEquals(keyProblem(PAIR, { regex: FAL_RE, baseline: [PAIR] }), "was on the page before the mint click");
  // a plain key is unchanged
  assertEquals(keyProblem(KEY, { prefix: "lab_" }), null);
});

// ---- check.headers and the public-check probe ----
const fakeFetch = (status: number, seen: Record<string, string>[] = []) =>
  ((_url: string | URL | Request, init?: RequestInit) => {
    seen.push({ ...(init?.headers as Record<string, string>) });
    return Promise.resolve(new Response("{}", { status, headers: { "content-type": "application/json" } }));
  }) as typeof fetch;
const RUNWAY = {
  site: "runway",
  domains: ["dev.runwayml.com", "runwayml.com", "api.dev.runwayml.com"],
  check: {
    url: "https://api.dev.runwayml.com/v1/organization",
    header: "Authorization",
    value: "Bearer {key}",
    headers: { "X-Runway-Version": "2024-11-06" },
  },
};

Deno.test("check.headers: sent with the check when they pass lint; never when one doesn't; the key only in its header", async () => {
  const seen: Record<string, string>[] = [];
  assertEquals(await checkKey(RUNWAY, KEY, fakeFetch(200, seen)), true);
  assertEquals(seen[0]["X-Runway-Version"], "2024-11-06");
  assertEquals(seen[0].Authorization, `Bearer ${KEY}`);
  assertEquals(Object.values(seen[0]).filter((v) => v.includes(KEY)).length, 1);
  for (
    const bad of [
      { "X-Token": "{key}" },
      { Cookie: "a=1" },
      { Authorization: "Bearer x" },
      { "X-A": "$SECRET_ENV" },
      { "X-A": "1", "X-B": "2", "X-C": "3", "X-D": "4", "X-E": "5" },
      ["X-A"],
    ]
  ) {
    const chk = { ...RUNWAY.check, headers: bad };
    assertEquals(checkExtraHeaders(chk), {}, JSON.stringify(bad));
    const [errors] = lintV1({ check: chk });
    assert(errors.some((e) => e.startsWith("check.headers")), JSON.stringify([bad, errors]));
  }
  // the auth header's own name can't be repeated in headers, whatever its case
  assertEquals(checkExtraHeaders({ header: "x-key", value: "{key}", headers: { "X-Key": "1" } }), {});
});

Deno.test("probeCheck: a made-up key of the recipe's shape must be refused (401/403); 2xx is a public endpoint", async () => {
  const k = bogusKey("lab_");
  assert(k.startsWith("lab_") && /\d/.test(k) && k.length >= 28 && k !== bogusKey("lab_"));
  assertEquals(await probeCheck(RUNWAY, "key_", fakeFetch(401)), "rejects");
  assertEquals(await probeCheck(RUNWAY, "key_", fakeFetch(403)), "rejects");
  assertEquals(await probeCheck(RUNWAY, "key_", fakeFetch(200)), "public");
  assertEquals(await probeCheck(RUNWAY, "key_", fakeFetch(404)), "unclear");
  // never sent off the recipe's domains
  const off = { ...RUNWAY, check: { ...RUNWAY.check, url: "https://evil.example/v1" } };
  const seen: Record<string, string>[] = [];
  assertEquals(await probeCheck(off, "key_", fakeFetch(200, seen)), "unclear");
  assertEquals(seen.length, 0);
});

const KEY = "lab_" + "Q7xZ".repeat(8) + "w9"; // runtime-built placeholder, not a real key
const RECIPE = {
  site: "bfl",
  domains: ["dashboard.bfl.ai", "bfl.ai"],
  keysPage: "https://dashboard.bfl.ai/",
  revoke: { rowButton: "Delete", confirmButton: "Delete" },
};

Deno.test("listUrlOf: https on the recipe's domains, origin + path only, nothing of the key, no email", () => {
  const ok = "https://dashboard.bfl.ai/o7f3k2/p9q1/api/keys";
  assertEquals(listUrlOf(ok, RECIPE), ok);
  assertEquals(listUrlOf(ok + "?tab=keys&token=x#top", RECIPE), ok, "query and fragment dropped");
  assertEquals(listUrlOf("http://dashboard.bfl.ai/x/keys", RECIPE), null);
  assertEquals(listUrlOf("https://evil.example/x/keys", RECIPE), null);
  assertEquals(listUrlOf("https://user:pw" + "@dashboard.bfl.ai/x", RECIPE), null);
  assertEquals(listUrlOf("https://dashboard.bfl.ai/users/me@example.com/keys", RECIPE), null);
  assertEquals(listUrlOf("https://dashboard.bfl.ai/users/me%40example.com/keys", RECIPE), null);
  assertEquals(listUrlOf(`https://dashboard.bfl.ai/k/${KEY.slice(6, 14)}/keys`, RECIPE, KEY), null, "8 key chars");
  assertEquals(
    listUrlOf(`https://dashboard.bfl.ai/k/${KEY.slice(6, 14)}/keys`, RECIPE),
    `https://dashboard.bfl.ai/k/${KEY.slice(6, 14)}/keys`,
  );
  assertEquals(listUrlOf("https://dashboard.bfl.ai/" + "a".repeat(400), RECIPE), null);
  assertEquals(listUrlOf(42, RECIPE), null);
  assertEquals(listUrlOf("not a url", RECIPE), null);
});

Deno.test("revoke job opens the row's listUrl (validated again) instead of the recipe's keysPage", () => {
  const e = {
    id: "k1",
    site: "bfl",
    label: "lab-agent-1",
    siteRecord: {
      siteKeyId: "kid_8f3a91c2",
      confidence: "certain",
      rowBy: "siteKeyId",
      listUrl: "https://dashboard.bfl.ai/o7f3k2/p9q1/api/keys",
    },
  };
  let [args, , prob] = revokeJobArgs(e, RECIPE, KEY);
  assertEquals(prob, null);
  assertEquals(args!.url, "https://dashboard.bfl.ai/o7f3k2/p9q1/api/keys");
  // a listUrl that doesn't qualify any more (off the domains) falls back to keysPage
  [args] = revokeJobArgs({ ...e, siteRecord: { ...e.siteRecord, listUrl: "https://evil.example/keys" } }, RECIPE, KEY);
  assertEquals(args!.url, "https://dashboard.bfl.ai/");
  // no keysPage in the recipe: the listUrl alone is enough; neither: refused as before
  const noPage = { ...RECIPE, keysPage: undefined };
  [args, , prob] = revokeJobArgs(e, noPage, KEY);
  assertEquals([args!.url, prob], ["https://dashboard.bfl.ai/o7f3k2/p9q1/api/keys", null]);
  [args, , prob] = revokeJobArgs({ ...e, siteRecord: { ...e.siteRecord, listUrl: undefined } }, noPage, KEY);
  assertEquals([args, prob], [null, "recipe doesn't know how to revoke on this site yet"]);
});

Deno.test("textIdFor: the site's id shown as text, never our name, the key's mask or any piece of the key", () => {
  const row = (text: string, textIds: string[]) => ({ text, textIds });
  assertEquals(
    textIdFor(row("lab-agent-1 sid8f3a91c242 Delete", ["sid8f3a91c242"]), KEY, "lab-agent-1"),
    "sid8f3a91c242",
  );
  const short = "3f2a" + "…" + "9c1b"; // a shortened internal id (built at run time)
  assertEquals(textIdFor(row(`lab-agent-1 ${short}`, [short]), KEY, "lab-agent-1"), short);
  // the name must be in the row; a row that shows only our name has no id to pin
  assertEquals(textIdFor(row("other-key sid8f3a91c242", ["sid8f3a91c242"]), KEY, "lab-agent-1"), null);
  assertEquals(textIdFor(row("lab-agent-1 2026-12-08", []), KEY, "lab-agent-1"), null);
  assertEquals(textIdFor(row("lab-agent-1", ["lab-agent-1"]), KEY, "lab-agent-1"), null, "our own name");
  assertEquals(textIdFor(row("keystand-2026-12-08", ["keystand-2026-12-08"]), KEY, "keystand-2026-12-08"), null);
  // the key's masked display, or a token holding 5 characters of the key, is never an id
  const mask = KEY.slice(0, 6) + "…" + KEY.slice(-4);
  assertEquals(textIdFor(row(`lab-agent-1 ${mask}`, [mask]), KEY, "lab-agent-1"), null);
  const piece = "ab" + KEY.slice(10, 16) + "99";
  assertEquals(textIdFor(row(`lab-agent-1 ${piece}`, [piece]), KEY, "lab-agent-1"), null);
  assertEquals(textIdFor(row("lab-agent-1 TableRow", ["TableRow"]), KEY, "lab-agent-1"), null);
  assertEquals(textIdFor(null, KEY, "lab-agent-1"), null);
  assertEquals(textIdFor(row("lab-agent-1 sid8f3a91c242", ["sid8f3a91c242"]), KEY, null), null);
});

Deno.test("revoke by textId needs the key's name; the job carries both; confidence rules unchanged", () => {
  const e = {
    id: "k2",
    site: "cartesia",
    label: "lab-agent-1",
    siteRecord: { confidence: "certain", rowBy: "textId", textId: "sid8f3a91c242", display: null },
  };
  const rc = {
    site: "cartesia",
    domains: ["play.cartesia.ai"],
    keysPage: "https://play.cartesia.ai/keys",
    revoke: { rowButton: "Delete" },
  };
  assertEquals(revokeIdentity(e, rc, KEY), [{ textId: "sid8f3a91c242" }, null]);
  const [args] = revokeJobArgs(e, rc, KEY);
  assertEquals([args!.textId, args!.name], ["sid8f3a91c242", "lab-agent-1"]);
  // no name: no identity (a text id never pins a row alone)
  const [id2, why] = revokeIdentity({ ...e, label: null }, rc, KEY);
  assertEquals(id2, null);
  assert(String(why).includes("no way to find this key's row"), String(why));
  // a weak row is still refused before any identity
  const [id3, why3] = revokeIdentity({ ...e, siteRecord: { ...e.siteRecord, confidence: "weak" } }, rc, KEY);
  assertEquals(id3, null);
  assert(String(why3).includes("keystand match"), String(why3));
});
