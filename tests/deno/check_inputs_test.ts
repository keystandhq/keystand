// Checks that need more than a fixed URL and one header: {key} in the URL's path or query, {profileEmail}, and the
// non-secret per-key values (check.vars) captured at the mint. Fake server only; every key below is made up.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, fakeTools, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import {
  checkCtxOf,
  checkKey,
  cleanCheckVars,
  expandCheckHeaders,
  expandCheckUrl,
  expandCheckValue,
  preExpandForExtension,
} from "../../src/helper/check.ts";
import { checkUrlTemplateOk } from "../../src/core/ceiling.ts";
import { checkVarsProblems, lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { readCheckVars, readFromUrl, readNear } from "../../src/playwright/checkvars.ts";
import { planRecipe } from "../../src/playwright/plan.ts";

allowTestRoots();
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
const none = () => undefined;

const MAPTILER = {
  site: "maptiler",
  domains: ["maptiler.com", "api.maptiler.com"],
  check: { url: "https://api.maptiler.com/maps/streets-v2/style.json?key={key}" },
};
const UPSTASH = {
  site: "upstash",
  domains: ["upstash.com"],
  check: {
    url: "https://api.upstash.com/v2/redis/databases",
    header: "Authorization",
    value: "Basic {b64({profileEmail}:{key})}",
  },
};
const LANGFUSE = {
  site: "langfuse",
  domains: ["langfuse.com"],
  check: {
    url: "https://cloud.langfuse.com/api/public/projects",
    header: "Authorization",
    value: "Basic {b64({var:publicKey}:{key})}",
    vars: { publicKey: { from: "page", near: "Public Key", match: "pk-lf-[A-Za-z0-9-]{8,60}" } },
  },
};
const ALGOLIA = {
  site: "algolia",
  domains: ["algolia.com", "algolia.net"],
  check: {
    url: "https://{var:appId}-dsn.algolia.net/1/keys/{key}",
    header: "X-Algolia-API-Key",
    value: "{key}",
    headers: { "X-Algolia-Application-Id": "{var:appId}" },
    vars: { appId: { from: "page", near: "Application ID", match: "[A-Z0-9]{10}" } },
  },
};
const SUPABASE = {
  site: "supabase-secret",
  domains: ["supabase.com", "supabase.co"],
  check: {
    url: "https://{var:ref}.supabase.co/auth/v1/settings",
    header: "apikey",
    value: "{key}",
    vars: { ref: { from: "url", match: "/project/([a-z]{20})(?:/|$)" } },
  },
};
const b64 = (s: string) => btoa(s);

Deno.test("check url: {key} in the query or path is percent-encoded; never in the host", () => {
  assertEquals(expandCheckUrl(MAPTILER.check.url, "k/ey+1", {}, none), [
    "https://api.maptiler.com/maps/streets-v2/style.json?key=k%2Fey%2B1",
    null,
  ]);
  assertEquals(
    expandCheckUrl("https://h.example.com/1/keys/{key}", "ab", {}, none)[0],
    "https://h.example.com/1/keys/ab",
  );
  assertEquals(expandCheckUrl("https://{key}.example.com/", "ab", {}, none)[0], null);
  assertEquals(expandCheckUrl("https://x.example.com:{key}/", "ab", {}, none)[0], null);
});

Deno.test("check url and headers: {var:x} fills only a short safe value; a missing one refuses with its name", () => {
  const ctx = { vars: { appId: "ABCDE12345" } };
  assertEquals(expandCheckUrl(ALGOLIA.check.url, "k", ctx, none)[0], "https://ABCDE12345-dsn.algolia.net/1/keys/k");
  assertEquals(expandCheckHeaders(ALGOLIA.check, ctx)[0]!.headers, { "X-Algolia-Application-Id": "ABCDE12345" });
  const [u, why] = expandCheckUrl(ALGOLIA.check.url, "SECRETKEY", {}, none);
  assertEquals(u, null);
  assert(why!.includes("appId") && !why!.includes("SECRETKEY"), why!);
  // a value that could move the host is not a value at all
  for (const bad of ["a.evil.com", "a/b", "a@b", "a:80", "a b", "", "x".repeat(65)]) {
    assertEquals(expandCheckUrl(ALGOLIA.check.url, "k", { vars: { appId: bad } }, none)[0], null, bad);
  }
});

Deno.test("check value: {profileEmail} and {var:x} inside {b64(...)}; no email, no check", () => {
  const [v] = expandCheckValue(UPSTASH.check.value, "KEY1", none, { profileEmail: "me@example.com" });
  assertEquals(v, "Basic " + b64("me@example.com:KEY1"));
  const [l] = expandCheckValue(LANGFUSE.check.value, "sk-1", none, { vars: { publicKey: "pk-lf-abc12345" } });
  assertEquals(l, "Basic " + b64("pk-lf-abc12345:sk-1"));
  const [n, why] = expandCheckValue(UPSTASH.check.value, "KEY1", none, {});
  assertEquals(n, null);
  assert(!why!.includes("KEY1"));
  assertEquals(expandCheckValue(UPSTASH.check.value, "K", none, { profileEmail: "not an email" })[0], null);
});

Deno.test("checkKey: sends the stored key to the recipe's own domains only, with the per-key values", async () => {
  const seen: Array<[string, Record<string, string>]> = [];
  const f = ((u: string, init?: RequestInit) => {
    seen.push([String(u), Object.fromEntries(new Headers(init?.headers))]);
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  assertEquals(await checkKey(MAPTILER, "mapkey1", f), true);
  assertEquals(seen[0][0], "https://api.maptiler.com/maps/streets-v2/style.json?key=mapkey1");
  assertEquals(await checkKey(UPSTASH, "upkey1", f, false, { profileEmail: "me@example.com" }), true);
  assertEquals(seen[1][1].authorization, "Basic " + b64("me@example.com:upkey1"));
  assertEquals(await checkKey(UPSTASH, "upkey1", f), null, "no profile email known: no request");
  assertEquals(await checkKey(ALGOLIA, "alkey1", f, false, { vars: { appId: "ABCDE12345" } }), true);
  assertEquals(seen[2][0], "https://ABCDE12345-dsn.algolia.net/1/keys/alkey1");
  assertEquals(seen[2][1]["x-algolia-api-key"], "alkey1");
  assertEquals(seen[2][1]["x-algolia-application-id"], "ABCDE12345");
  // supabase.co is a multi-tenant root: only the one label the page gave, under the root the recipe lists
  const ref = "abcdefghijklmnopqrst";
  assertEquals(await checkKey(SUPABASE, "sbkey1", f, false, { vars: { ref } }), true);
  assertEquals(seen[3][0], `https://${ref}.supabase.co/auth/v1/settings`);
  const n = seen.length;
  assertEquals(await checkKey(SUPABASE, "sbkey1", f, false, { vars: { ref: "evil-host" } }), true); // one label, still under supabase.co
  assertEquals(seen[n][0], "https://evil-host.supabase.co/auth/v1/settings");
  assertEquals(await checkKey(SUPABASE, "sbkey1", f, false, { vars: { ref: "a.b" } }), null);
  const off = { ...ALGOLIA, domains: ["algolia.com"] }; // the recipe doesn't list algolia.net: refused
  assertEquals(await checkKey(off, "alkey1", f, false, { vars: { appId: "ABCDE12345" } }), null);
  assertEquals(seen.length, n + 1);
  // the key never reaches a URL template's host
  assertEquals(await checkKey({ ...MAPTILER, check: { url: "https://{key}.maptiler.com/" } }, "k", f), null);
});

Deno.test("preExpandForExtension: a templated check goes to the extension fully resolved", () => {
  const [pre, why] = preExpandForExtension(ALGOLIA, "alkey1", none, { vars: { appId: "ABCDE12345" } });
  assertEquals(why, null);
  assertEquals(pre!.check.url, "https://ABCDE12345-dsn.algolia.net/1/keys/alkey1");
  assertEquals(pre!.check.headers, { "X-Algolia-Application-Id": "ABCDE12345" });
  assertEquals(preExpandForExtension(ALGOLIA, "alkey1", none, {})[0], null);
  const [up] = preExpandForExtension(UPSTASH, "upkey1", none, { profileEmail: "me@example.com" });
  assertEquals(up!.check.value, "Basic " + b64("me@example.com:upkey1"));
});

Deno.test("ledger row -> check context; only declared, safe vars are kept", () => {
  assertEquals(checkCtxOf({ checkVars: { a: "b" }, checkEmail: "me@example.com" }), {
    vars: { a: "b" },
    profileEmail: "me@example.com",
  });
  assertEquals(checkCtxOf({ profile: "Profile 3", account: "me@example.com" }).profileEmail, "me@example.com");
  assertEquals(checkCtxOf({ profile: "Profile 3" }).profileEmail, null);
  assertEquals(cleanCheckVars({ appId: "ABCDE12345", x: "no", ref: "a b" }, ALGOLIA), { appId: "ABCDE12345" });
  assertEquals(cleanCheckVars({ appId: "a b" }, ALGOLIA), null);
  assertEquals(cleanCheckVars({ appId: "ABCDE12345" }, { check: {} }), null);
});

Deno.test("lint: check.vars rules and url templates", () => {
  assert(checkUrlTemplateOk(ALGOLIA.check.url, ["algolia.com", "algolia.net"]));
  assert(!checkUrlTemplateOk(ALGOLIA.check.url, ["algolia.com"]));
  assert(checkUrlTemplateOk(SUPABASE.check.url, ["supabase.com", "supabase.co"]));
  assert(!checkUrlTemplateOk("https://{var:ref}.supabase.co/x", ["supabase.com"]));
  assert(!checkUrlTemplateOk("https://{var:ref}.evil.example/x", ["supabase.co"]));
  assertEquals(checkVarsProblems(ALGOLIA.check.vars, new Set(["appId"])), []);
  assertEquals(checkVarsProblems(SUPABASE.check.vars, new Set(["ref"])), []);
  assert(checkVarsProblems(ALGOLIA.check.vars, new Set()).some((p) => p.includes("never used")));
  assert(checkVarsProblems({}, new Set(["appId"])).some((p) => p.includes("not declared")));
  assert(checkVarsProblems({ a: { from: "page", near: "x" } }, new Set(["a"])).length > 0, "near too short");
  assert(checkVarsProblems({ a: { from: "url", match: "no group" } }, new Set(["a"])).length > 0);
  assert(checkVarsProblems({ a: { from: "cookie" } }, new Set(["a"])).length > 0);
});

Deno.test("the runner reads check.vars from page text and the address; never a guess", () => {
  const text = "Settings\nApplication ID\nABCDE12345\nCopy\nSearch-Only API Key";
  assertEquals(readNear(text, "Application ID"), "ABCDE12345");
  assertEquals(readNear("Application ID\nCopy", "Application ID"), null, "a word with no digit is not an id");
  assertEquals(readNear("Application ID: ABCDE12345", "Application ID", "[A-Z0-9]{10}"), "ABCDE12345");
  assertEquals(readNear("Application ID: ABCDE12345", "Application ID", "[a-z]{10}"), null);
  assertEquals(readNear("nothing here", "Application ID"), null);
  assertEquals(
    readFromUrl(
      "https://supabase.com/dashboard/project/abcdefghijklmnopqrst/settings/api-keys",
      SUPABASE.check.vars.ref.match,
    ),
    "abcdefghijklmnopqrst",
  );
  assertEquals(readFromUrl("https://supabase.com/dashboard/organizations", SUPABASE.check.vars.ref.match), null);
  const plan = planRecipe({ ...(ALGOLIA as any), startUrl: "https://x.algolia.com/", steps: [] });
  assertEquals(plan.checkVars, { appId: { from: "page", near: "Application ID", match: "[A-Z0-9]{10}" } });
  assertEquals(readCheckVars(text, plan.checkVars!), { appId: "ABCDE12345" });
});

// ---- `keystand check` end to end: valid / invalid, never unknown, for the sites that had no usable check ----
Deno.test("keystand check says valid for each site once its check can be built; invalid after the second 401", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-checkinputs-" });
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(`${kr}/dev`, { recursive: true }); // the dev tier (not linted): minimal recipes
  const fake = await fakeTools(home);
  const oldPath = Deno.env.get("PATH")!;
  Deno.env.set("PATH", fake.path);
  const SITES: Record<
    string,
    { recipe: Record<string, any>; key: string; row: Record<string, unknown>; want: (u: string, h: Headers) => boolean }
  > = {
    maptiler: {
      recipe: MAPTILER,
      key: "mt" + "a1b2c3d4e5f6a7b8c9d0",
      row: {},
      want: (u) => u.endsWith("key=mta1b2c3d4e5f6a7b8c9d0"),
    },
    upstash: {
      recipe: UPSTASH,
      key: "up-made-up-key-1",
      row: { checkEmail: "me@example.com" },
      want: (_u, h) => h.get("Authorization") === "Basic " + b64("me@example.com:up-made-up-key-1"),
    },
    langfuse: {
      recipe: LANGFUSE,
      key: "sk-lf-made-up-1",
      row: { checkVars: { publicKey: "pk-lf-madeup12345" } },
      want: (_u, h) => h.get("Authorization") === "Basic " + b64("pk-lf-madeup12345:sk-lf-made-up-1"),
    },
    algolia: {
      recipe: ALGOLIA,
      key: "algolia-made-up-1",
      row: { checkVars: { appId: "ABCDE12345" } },
      want: (u, h) =>
        u.startsWith("https://ABCDE12345-dsn.algolia.net/1/keys/") &&
        h.get("X-Algolia-API-Key") === "algolia-made-up-1",
    },
    "supabase-secret": {
      recipe: SUPABASE,
      key: "sb_made_up_key_1",
      row: { checkVars: { ref: "abcdefghijklmnopqrst" } },
      want: (u, h) =>
        u.startsWith("https://abcdefghijklmnopqrst.supabase.co/") && h.get("apikey") === "sb_made_up_key_1",
    },
  };
  let down = false; // the fake vendor: 200 for the right key, 401 for anything else
  const fetchFn = ((u: string | URL | Request, init?: RequestInit) => {
    const h = new Headers(init?.headers);
    const ok = !down && Object.values(SITES).some((s) => s.want(String(u), h));
    return Promise.resolve(new Response("{}", { status: ok ? 200 : 401 }));
  }) as typeof fetch;
  const hex = async (v: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))].map((b) =>
      b.toString(16).padStart(2, "0")
    ).join("");
  const items: Record<string, unknown> = {};
  const entries: Record<string, unknown>[] = [];
  let n = 0;
  for (const [site, s] of Object.entries(SITES)) {
    const id = `${String(++n).padStart(2, "0")}aabbccdd${n}${n}`;
    await Deno.writeTextFile(`${kr}/dev/${site}.json`, JSON.stringify(s.recipe));
    items[`keyrack|${site}:${id}`] = { value: s.key };
    entries.push({
      v: 2,
      id,
      site,
      status: "active",
      hint: "…",
      sha256: await hex(s.key),
      ...s.row,
      pointers: [{ store: "keychain", loc: `${site}:${id}`, scope: {}, at: "2026-12-03T00:00:00+00:00" }],
    });
  }
  await Deno.writeTextFile(`${fake.state}/security.json`, JSON.stringify({ items }));
  await Deno.writeTextFile(`${kr}/ledger.json`, JSON.stringify(entries));
  const h = await startHelper({
    askKnownSites: false,
    home: kr,
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 1,
    jobSeconds: 5,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${kr}/dev`, feedDir: `${kr}/feed`, bundled: null },
    feedEverySeconds: null,
    log: () => {},
    fetchFn,
  });
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const base = `http://127.0.0.1:${h.port}`;
  const hdr = (t: string) => ({ "X-Keystand": "1", "X-Keystand-Token": t, "Content-Type": "application/json" });
  const run = async () => {
    const r = await fetch(`${base}/check`, { method: "POST", headers: hdr(cli), body: JSON.stringify({}) });
    return (await r.json()).checks as Array<Record<string, string>>;
  };
  // the extension path (hosts that are not baked into the helper): a fake extension runs the job's recipe as given
  const token = "cd".repeat(32);
  const EXT = { Origin: "chrome-extension://fakeextensionid" };
  const profile = "me@example.com";
  let stop = false;
  let loop: Promise<void> = Promise.resolve();
  try {
    await (await fetch(`${base}/pair/request`, {
      method: "POST",
      headers: { ...hdr(token), ...EXT },
      body: JSON.stringify({ code: "123456", token, profile, engine: 6, version: "0.2.0" }),
    })).body?.cancel();
    await (await fetch(`${base}/pair/confirm`, {
      method: "POST",
      headers: hdr(cli),
      body: JSON.stringify({ code: "123456" }),
    })).body?.cancel();
    loop = (async () => {
      while (!stop) {
        const nx = await fetch(`${base}/next`, {
          headers: { ...hdr(token), "X-Keystand-Profile": profile, "X-Keystand-Engine": "6", ...EXT },
        });
        if (nx.status !== 200) {
          await nx.body?.cancel();
          continue;
        }
        const job = await nx.json();
        await (await fetch(`${base}/ack`, {
          method: "POST",
          headers: { ...hdr(token), ...EXT },
          body: JSON.stringify({ id: job.id }),
        })).body?.cancel();
        const c = job.args?.recipe?.check;
        const r = c
          ? await fetchFn(c.url, {
            headers: {
              ...c.headers,
              [c.header ?? "Authorization"]: String(c.value ?? "Bearer {key}").replace("{key}", job.args.key),
            },
          })
          : null;
        const v = r ? (r.status === 200 ? true : r.status === 401 ? false : null) : null; // what the extension does with a resolved job
        await (await fetch(`${base}/result`, {
          method: "POST",
          headers: { ...hdr(token), ...EXT },
          body: JSON.stringify({ id: job.id, data: { valid: v } }),
        })).body?.cancel();
      }
    })();
    const first = await run();
    assertEquals(first.length, Object.keys(SITES).length);
    for (const c of first) assertEquals(c.validity, "valid", `${c.site}: ${c.why ?? ""}`);
    // the vendor now refuses: one 401 is "will retry", the second one 10+ minutes on is invalid
    down = true;
    for (const c of await run()) assertEquals(c.validity, "unknown", c.site);
    const led = JSON.parse(await Deno.readTextFile(`${kr}/ledger.json`));
    for (const e of led) e.checkFailedAt = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    await Deno.writeTextFile(`${kr}/ledger.json`, JSON.stringify(led));
    for (const c of await run()) assertEquals(c.validity, "invalid", c.site);
    assert(
      !JSON.stringify(await Deno.readTextFile(`${kr}/ledger.json`)).includes("made-up-key"),
      "no key in the ledger",
    );
  } finally {
    stop = true;
    await h.stop().catch(() => {});
    await loop.catch(() => {});
    Deno.env.set("PATH", oldPath);
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
});

Deno.test("readNear: a table header 'Public Key | Secret Key' before the dialog does not hide the value", () => {
  const pk = "pk-lf-12345678-1234-1234-1234-123456789abc"; // made up
  const m = "pk-lf-[A-Za-z0-9-]{20,60}";
  const text = `Note\nPublic Key\nSecret Key\nks-test\n\nSecret Key\nsk-lf-made-up\nPublic Key\n${pk}\nHost`;
  assertEquals(readNear(text, "Public Key", m), pk);
});

Deno.test("check.rejectedIf: a 2xx whose body carries the refusal is rejected (Railway's GraphQL 200 'Not Authorized')", async () => {
  const RAILWAY = {
    site: "railway",
    domains: ["railway.com", "railway.app", "backboard.railway.app"],
    check: {
      url: "https://backboard.railway.app/graphql/v2",
      method: "POST",
      body: '{"query":"query { me { id } }"}',
      rejectedIf: "Not Authorized",
    },
  };
  const answer = (body: string, status = 200) =>
    (() => Promise.resolve(new Response(body, { status }))) as unknown as typeof fetch;
  const refused = '{"errors":[{"message":"Not Authorized","path":["me"]}],"data":null}';
  assertEquals(await checkKey(RAILWAY, "made-up-1", answer(refused)), false);
  assertEquals(await checkKey(RAILWAY, "made-up-1", answer('{"data":{"me":{"id":"u1"}}}')), true);
  assertEquals(await checkKey(RAILWAY, "made-up-1", answer("", 401)), false);
  assertEquals(await checkKey(RAILWAY, "made-up-1", answer("", 500)), null);
  // without the field a 2xx stays valid, as before
  const { rejectedIf: _, ...plain } = RAILWAY.check;
  assertEquals(await checkKey({ ...RAILWAY, check: plain }, "made-up-1", answer(refused)), true);
  // lint: plain words only, never a placeholder
  const lintOf = (rejectedIf: unknown) =>
    lintV1({
      site: "railway",
      domains: RAILWAY.domains,
      startUrl: "https://railway.com/account/tokens",
      steps: [],
      check: { ...plain, rejectedIf },
    })[0].filter((e: string) => e.startsWith("check."));
  assertEquals(lintOf("Not Authorized"), []);
  assert(lintOf("{key}").length > 0);
  assert(lintOf("").length > 0);
  assert(lintOf(5).length > 0);
});
