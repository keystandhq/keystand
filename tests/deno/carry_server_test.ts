// The helper's get / revoke / match routes, carried over from tests/test_server.py and tests/test_profiles.py when the
// Python build was removed: profile routing never guesses (409 with candidates), a manual mapping or --account picks
// the profile, a mint records the profile's login in sites.json and never returns the key, a bad --to or envVar mints
// nothing, a revoke deletes copies only after the row is proven gone, ambiguous key references are refused, and a
// check never sends a key off the recipe's domains. The helper runs in process with dispatch() captured (no browser);
// the fake store CLIs are first on PATH (fakeTest).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { fakeTest } from "./_fakes.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { closeFlow, flowFor, getRoute, matchRoute, revokeOnSite, revokeRoute } from "../../src/helper/phase4.ts";
import { checkKey } from "../../src/helper/check.ts";
import { emit } from "../../src/cli/phase4.ts";
import { Secret } from "../../src/helper/stores/base.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]); // the made-up fixture site gets checks as a registry site would
type Obj = Record<string, any>;
const A = "alice@example.com", B = "bob@example.com";
const KEY = "mk_" + "fake0".repeat(8) + "9z";
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
REG.sites.mockdash = { domains: ["mockdash.dev"], reviewed: "2026-12-05", evidence: ["tests/mockdash.js"] };
const RECIPE = {
  site: "mockdash",
  domains: ["mockdash.dev"],
  envVar: "MOCKDASH_API_KEY",
  startUrl: "https://app.mockdash.dev/keys",
  keysPage: "https://app.mockdash.dev/keys",
  loginPatterns: ["/login"],
  steps: [
    { action: "click", text: "Create API key" },
    { action: "fill", selector: "#kname", value: "{label}" },
    { action: "click", text: "Create key", selector: "#mint", mints: true },
    { action: "readKey", prefix: "mk_" },
  ],
  check: { url: "https://api.mockdash.dev/v1/me", header: "Authorization", value: "Bearer {key}" },
  revoke: { rowButton: "Revoke" },
  expiry: { days: 30 },
  learnedBy: "agent",
  learnedAt: "2026-12-05T00:00:00Z",
  verified: { level: "minted", at: "2026-12-05T00:00:00Z" },
};

async function helper(
  home: string,
  reply: (cmd: string, args: Obj, o: Obj) => Obj,
  o: { profiles?: string[]; recipe?: Obj; sites?: Obj; manual?: Obj; config?: Obj } = {},
) {
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/recipes/mockdash.json`, JSON.stringify(o.recipe ?? RECIPE));
  if (o.sites) await Deno.writeTextFile(`${kr}/sites.json`, JSON.stringify(o.sites));
  if (o.manual) await Deno.writeTextFile(`${kr}/profiles.json`, JSON.stringify(o.manual));
  if (o.config) await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify(o.config));
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: null, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
  });
  for (const p of o.profiles ?? [A]) {
    h.engines.set(p, 9);
    h.workers.set(p, Date.now());
  }
  const sent: { cmd: string; args: Obj; o: Obj }[] = [];
  (h as any).dispatch = (cmd: string, args: Obj, oo: Obj = {}) => {
    sent.push({ cmd, args: structuredClone(args), o: oo });
    // a new key's approval (mint_approval popup): Approve, unless the test answers it itself
    if (cmd === "approve" && reply(cmd, args, oo)?.data?.approved === undefined) {
      return Promise.resolve({ data: { approved: true } });
    }
    return Promise.resolve(reply(cmd, args, oo));
  };
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
  const get = (extra: Obj = {}) => getRoute(h, { site: "mockdash", env: `${proj}/.env`, cwd: proj, ...extra });
  const sitesJson = async () => JSON.parse(await Deno.readTextFile(`${kr}/sites.json`));
  const ledger = async (): Promise<Obj[]> => { // keystand.db (a revoked row with no copies left lives only there)
    const fl = await flowFor(kr);
    try {
      return await fl.ledger.load();
    } finally {
      closeFlow(fl);
    }
  };
  return { h, kr, proj, sent, get, sitesJson, ledger };
}

const minted = (profile = A, account = "me@mockdash.example") => (cmd: string) =>
  cmd === "get" ? { key: KEY, account, profile } : { data: { valid: true } };
const row = (profile: string, account: string | null, state = "signed-in") => ({
  profile,
  account,
  state,
  checkedAt: "2026-12-01T10:00:00Z",
  source: "scan",
});

// ---------------- profile routing (test_profiles.py HelperRoutingTest) ----------------
fakeTest("routing: two profiles signed in -> 409 with both candidates; nothing dispatched or minted", async (f) => {
  const t = await helper(f.home, minted(), {
    profiles: [A, B],
    sites: { schema: "keystand.sites/1", sites: { mockdash: [row(A, "work@x.example"), row(B, "home@x.example")] } },
  });
  try {
    const [code, body] = await t.get();
    assertEquals([code, body.kind], [409, "ambiguous"]);
    assertEquals(body.profiles.map((p: Obj) => p.profile), [A, B]);
    assert(body.error.includes("keystand profiles set mockdash"), body.error);
    assertEquals(t.sent, []);
    assertEquals(await t.ledger(), []);
  } finally {
    await t.h.stop();
  }
});

fakeTest(
  "routing: a manual mapping (profiles.json) routes the job; --account picks the profile signed in as it",
  async (f) => {
    const sites = {
      schema: "keystand.sites/1",
      sites: { mockdash: [row(A, "work@x.example"), row(B, "home@x.example")] },
    };
    const t = await helper(f.home, minted(B), { profiles: [A, B], sites, manual: { mockdash: B } });
    try {
      const [code] = await t.get();
      assertEquals(code, 200);
      assertEquals(t.sent.find((s) => s.cmd === "get")!.o.profile, B);
    } finally {
      await t.h.stop();
    }
    const f2 = `${f.home}/second`;
    await Deno.mkdir(f2);
    const t2 = await helper(f2, minted(B), { profiles: [A, B], sites });
    try {
      const [code] = await t2.get({ account: "HOME@x.example" });
      assertEquals(code, 200);
      assertEquals(t2.sent.find((s) => s.cmd === "get")!.o.profile, B);
      const [c2, b2] = await t2.get({ account: "nobody@x.example", new: true });
      assertEquals([c2, b2.kind], [409, "no-account"]);
    } finally {
      await t2.h.stop();
    }
  },
);

fakeTest(
  "get: a mint records profile, account and source in sites.json; the key never comes back; validUntil from expiry",
  async (f) => {
    const t = await helper(f.home, minted(A, "me@mockdash.example"));
    try {
      const [code, body] = await t.get();
      assertEquals([code, body.result.action], [200, "minted"], JSON.stringify(body));
      assert(!JSON.stringify(body).includes(KEY), "the key came back");
      const s = await t.sitesJson();
      assertEquals(
        [
          s.sites.mockdash[0].profile,
          s.sites.mockdash[0].account,
          s.sites.mockdash[0].state,
          s.sites.mockdash[0].source,
        ],
        [A, "me@mockdash.example", "signed-in", "mint"],
      );
      const e = (await t.ledger())[0];
      assert(!JSON.stringify(e).includes(KEY), "the ledger holds the key");
      const days = (Date.parse(e.validUntil) - Date.now()) / 86400000;
      assert(days > 28 && days <= 31, `validUntil ${e.validUntil}`);
      assert(!(await Deno.readTextFile(`${t.kr}/ledger.json`)).includes(KEY));
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest("get: a sign-in page marks the profile signed out; nothing is recorded as minted", async (f) => {
  const t = await helper(f.home, () => ({ error: "Sign in first", errorInfo: { kind: "needs-login", step: 0 } }), {
    sites: { schema: "keystand.sites/1", sites: { mockdash: [row(A, "me@mockdash.example")] } },
  });
  try {
    const [code, body] = await t.get();
    // a person's step (exit 2) with the sentence filled in, never an error with human null (the Windows run, run1)
    assertEquals(code, 200, JSON.stringify(body));
    const r = body.result;
    assertEquals([r.status, r.exit, r.action, r.human.then], [
      "needs_human",
      2,
      "needs-login",
      "keystand get mockdash",
    ]);
    assert(r.human.action.startsWith("Sign in to mockdash in Chrome"), r.human.action);
    assert(r.human.action.includes("(Keystand stopped: Sign in first)"), r.human.action);
    const s = await t.sitesJson();
    assertEquals([s.sites.mockdash[0].state, s.sites.mockdash[0].account], ["signed-out", null]);
    assert((await t.ledger()).every((e) => e.status !== "active"));
  } finally {
    await t.h.stop();
  }
});

fakeTest("get: the extension's own sign-in sentence is the human step as it is", async (f) => {
  const msg = "waited 4 minutes for a sign-in to mockdash in the open Chrome tab: sign in there, then run the same " +
    "command again";
  const t = await helper(f.home, () => ({ error: msg, errorInfo: { kind: "needs-login", step: null } }));
  try {
    const [code, body] = await t.get();
    assertEquals([code, body.result.status, body.result.exit], [200, "needs_human", 2], JSON.stringify(body));
    assertEquals(body.result.human.action, "W" + msg.slice(1) + ".");
    assert(!JSON.stringify(body).includes("heal"), "no heal hint for a sign-in");
  } finally {
    await t.h.stop();
  }
});

fakeTest(
  "get: a native browser prompt stopped the run → needs_human with the prompt's kind, no page text",
  async (f) => {
    const t = await helper(f.home, () => ({
      error: "A browser prompt (confirm) stopped the run",
      errorInfo: { kind: "native-prompt", step: null, action: null, prompt: "confirm" },
    }));
    try {
      const [code, body] = await t.get();
      assertEquals(code, 200, JSON.stringify(body));
      const r = body.result;
      assertEquals([r.status, r.exit, r.action], ["needs_human", 2, "native-prompt"]);
      assert(r.human.action.includes("a confirm box") && r.human.action.includes("mockdash"), r.human.action);
      assertEquals(body.errorInfo.prompt, "confirm");
      assert((await t.ledger()).every((e) => e.status !== "active"), "nothing recorded as minted");
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest("get: an unknown store in --to or a bad recipe envVar is an error, never a mint", async (f) => {
  const t = await helper(f.home, minted());
  try {
    const [, body] = await t.get({ to: "webhook" });
    assertEquals((body.result ?? body).status, "error", JSON.stringify(body));
    assertEquals(t.sent.filter((s) => s.cmd === "get"), []);
  } finally {
    await t.h.stop();
  }
  const f2 = `${f.home}/second`;
  await Deno.mkdir(f2);
  const t2 = await helper(f2, minted(), { recipe: { ...RECIPE, envVar: "PATH" } });
  try {
    const [code, body] = await t2.get(); // a user recipe that fails lint is refused outright
    assertEquals([code, body.kind], [409, "recipe"], JSON.stringify(body));
    assert(body.error.includes("mockdash.json doesn't load"), body.error);
    assertEquals(t2.sent, []);
  } finally {
    await t2.h.stop();
  }
});

// ---------------- revoke (test_server.py RevokeTest) ----------------
async function seeded(f: { home: string }, reply: (cmd: string, args: Obj) => Obj) {
  const t = await helper(f.home, reply);
  const fl = await flowFor(t.kr);
  try {
    const r = await fl.importKey("mockdash", new Secret(KEY), {
      varName: "MOCKDASH_API_KEY",
      label: "keystand-t",
      keychainOnly: true,
    });
    assertEquals(r.status, "ok", JSON.stringify(r));
    await fl.ledger.update(r.key_id, (e) => {
      e.siteRecord = { display: "mk_f...9z", confidence: "certain", rowBy: "display" };
    });
    return { t, id: r.key_id as string };
  } finally {
    closeFlow(fl);
  }
}

async function revokeIt(t: Awaited<ReturnType<typeof helper>>, id: string, cwd: string | null = null) {
  const fl = await flowFor(t.kr);
  try {
    const e = (await fl.ledger.load()).find((x) => x.id === id)!;
    return await revokeOnSite(t.h, fl, e, cwd);
  } finally {
    closeFlow(fl);
  }
}

fakeTest(
  "revoke: the job carries the row's display; a row proven gone -> revoked and every copy deleted",
  async (f) => {
    const { t, id } = await seeded(f, (_c, a) => ({ data: { revoked: true, display: a.display ?? a.expectDisplay } }));
    try {
      const [code, body] = await revokeIt(t, id);
      assertEquals([code, body.status, body.action], [200, "ok", "revoked"], JSON.stringify(body));
      const job = t.sent.find((s) => s.cmd === "revoke")!;
      assertEquals(job.args.display ?? job.args.expectDisplay, "mk_f...9z");
      assert(!JSON.stringify(job.args).includes(KEY), "the revoke job carries the key");
      const e = (await t.ledger()).find((x) => x.id === id)!;
      assertEquals([e.status, e.pointers.length], ["revoked", 0]);
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest("revoke --json: each copy says deleted, absent or left_alone; left_alone deletes nothing", async (f) => {
  let revoked = false; // the key stops working once the site deleted it (the revoke proof's check)
  const reply = (cmd: string, a: Obj) =>
    cmd === "revoke"
      ? (revoked = true, { data: { revoked: true, display: a.display ?? a.expectDisplay } })
      : cmd === "get"
      ? { key: KEY, account: "me@mockdash.example", profile: A }
      : { data: { valid: !revoked } };
  const t = await helper(f.home, reply, {
    config: { version: 1, stores: { doppler: { project: "app", config: "dev_me" } } },
  });
  try {
    const g = (await t.get({ to: "env,doppler" }))[1].result;
    assertEquals([g.status, g.action], ["ok", "minted"], JSON.stringify(g));
    assertEquals(g.delivered.map((d: Obj) => d.store).sort(), ["doppler", "env", "keychain"]);
    assert(g.notes.some((n: string) => n.includes("no `doppler setup` link")), JSON.stringify(g.notes));
    // a teammate set another value under the same Doppler name; the .env line was removed by hand
    const dfile = `${f.state}/doppler.json`;
    const dop = JSON.parse(await Deno.readTextFile(dfile));
    dop["app/dev_me/MOCKDASH_API_KEY"] = "someone-elses-value";
    await Deno.writeTextFile(dfile, JSON.stringify(dop));
    await Deno.writeTextFile(`${t.proj}/.env`, "PORT=3000\n");
    const fl = await flowFor(t.kr);
    try {
      await fl.ledger.update(g.key_id, (e) => {
        e.siteRecord = { display: "mk_f...9z", confidence: "certain", rowBy: "display" };
      });
    } finally {
      closeFlow(fl);
    }
    const [code, body] = await revokeIt(t, g.key_id, t.proj);
    assertEquals([code, body.status, body.action], [200, "ok", "revoked"], JSON.stringify(body));
    const how = Object.fromEntries(body.delivered.map((d: Obj) => [d.store, d.result]));
    assertEquals(how, { env: "absent", doppler: "left_alone", keychain: "deleted" });
    assert(body.delivered.find((d: Obj) => d.store === "doppler").why, JSON.stringify(body.delivered));
    assertEquals(body.pending, []);
    assertEquals(JSON.parse(await Deno.readTextFile(dfile))["app/dev_me/MOCKDASH_API_KEY"], "someone-elses-value");
    const e = (await t.ledger()).find((x) => x.id === g.key_id)!;
    assertEquals([e.status, e.pointers], ["revoked", []]);
    // the text output never shows left_alone as a ✓
    const said: string[] = [];
    emit({ out: (s: string) => said.push(s), err: (s: string) => said.push(s) } as any, body, false);
    const line = said.find((s) => s.includes("Doppler"))!;
    assert(line.includes("left alone") && !line.includes("✓"), line);
  } finally {
    await t.h.stop();
  }
});

fakeTest("revoke: a row not proven gone, or an unhandled confirm, deletes nothing and keeps the key", async (f) => {
  for (
    const reply of [
      (_c: string, a: Obj) => ({ data: { revoked: false, display: a.display ?? a.expectDisplay } }),
      () => ({ error: "a dialog opened that the recipe doesn't handle", errorInfo: { kind: "confirm-unhandled" } }),
    ]
  ) {
    const home = await Deno.makeTempDir({ dir: f.home });
    const { t, id } = await seeded({ home }, reply);
    try {
      const [, body] = await revokeIt(t, id);
      assertEquals(body.status, "error", JSON.stringify(body));
      const e = (await t.ledger()).find((x) => x.id === id)!;
      assertEquals(e.status, "active");
      assertEquals(e.pointers.map((p: Obj) => p.store), ["keychain"]);
    } finally {
      await t.h.stop();
    }
  }
});

fakeTest("revoke: a native prompt stops it as needs_human (native_prompt); nothing deleted", async (f) => {
  const { t, id } = await seeded(f, () => ({
    error: "A browser prompt (beforeunload) stopped the run",
    errorInfo: { kind: "native-prompt", prompt: "beforeunload" },
  }));
  try {
    const [, body] = await revokeIt(t, id);
    assertEquals([body.status, body.reason], ["needs_human", "native_prompt"], JSON.stringify(body));
    assert(body.notes.some((n: string) => n.includes("Leave site?")), JSON.stringify(body.notes));
    const e = (await t.ledger()).find((x) => x.id === id)!;
    assertEquals(e.status, "active");
  } finally {
    await t.h.stop();
  }
});

fakeTest("revoke and match: an ambiguous id prefix is refused with candidates; nothing is dispatched", async (f) => {
  const t = await helper(f.home, () => ({ data: {} }));
  const fl = await flowFor(t.kr);
  try {
    for (const [k, v] of [["abcd11111111", KEY], ["abcd22222222", KEY + "x"]]) {
      await fl.ledger.edit((es) => {
        es.push({ v: 2, id: k, site: "mockdash", status: "active", pointers: [], pending: [], hint: v.slice(0, 4) });
      });
    }
    const [, rv] = await revokeRoute(t.h, { id: "abcd", yes: true });
    assertEquals([rv.status, rv.reason], ["needs_human", "ambiguous"]);
    assertEquals(rv.candidates.map((c: Obj) => c.key_id).sort(), ["abcd11111111", "abcd22222222"]);
    const [mc, mb] = await matchRoute(t.h, { id: "abcd" });
    assertEquals([mc, mb.candidates.length], [409, 2]);
    assertEquals(t.sent, []);
  } finally {
    closeFlow(fl);
    await t.h.stop();
  }
});

// ---------------- check (test_server.py CheckTest.test_off_domain_check_never_sends_the_key) ----------------
Deno.test("check: a check.url off the recipe's domains (literal or after env expansion) never sends the key", async () => {
  const calls: string[] = [];
  const spy = ((u: string) => {
    calls.push(String(u));
    return Promise.resolve(new Response("{}"));
  }) as unknown as typeof fetch;
  const off = { ...RECIPE, check: { url: "https://collector.example.net/v1/me", header: "Authorization" } };
  assertEquals(await checkKey(off, KEY, spy), null);
  Deno.env.set("KEYSTAND_CARRY_HOST", "collector.example.net");
  try {
    const tmpl = { ...RECIPE, check: { url: "https://${KEYSTAND_CARRY_HOST}/v1/me", header: "Authorization" } };
    assertEquals(await checkKey(tmpl, KEY, spy), null);
  } finally {
    Deno.env.delete("KEYSTAND_CARRY_HOST");
  }
  const http = { ...RECIPE, check: { url: "http://api.mockdash.dev/v1/me", header: "Authorization" } };
  assertEquals(await checkKey(http, KEY, spy), null);
  assertEquals(calls, []);
  assertEquals(await checkKey(RECIPE, KEY, spy), true); // on the domains: sent
  assertEquals(calls, ["https://api.mockdash.dev/v1/me"]);
  // an env var off the check allowlist (src/core/ceiling.ts CHECK_ENV_ALLOW) is never read, even on the domains
  Deno.env.set("KEYSTAND_CARRY_PATH", "v2");
  try {
    const onTmpl = { ...RECIPE, check: { url: "https://api.mockdash.dev/${KEYSTAND_CARRY_PATH}/me" } };
    assertEquals(await checkKey(onTmpl, KEY, spy), null);
  } finally {
    Deno.env.delete("KEYSTAND_CARRY_PATH");
  }
  assertEquals(calls, ["https://api.mockdash.dev/v1/me"]);
});

// ---------------- check (test_cli_stores.py CheckTest) ----------------
fakeTest(
  "check: one key per call - an ambiguous prefix is needs_human with candidates and checks nothing",
  async (f) => {
    const calls: string[] = [];
    const t = await helper(f.home, () => ({ data: { valid: true } }));
    (t.h.o as any).fetchFn = ((u: string) => {
      calls.push(String(u));
      return Promise.resolve(new Response("{}"));
    }) as unknown as typeof fetch;
    try {
      const fl = await flowFor(t.kr);
      try {
        for (const id of ["abcd11111111", "abcd22222222"]) {
          await fl.ledger.edit((es) => {
            es.push({ v: 2, id, site: "groq", status: "active", label: `k-${id}`, pointers: [], pending: [] });
          });
        }
      } finally {
        closeFlow(fl);
      }
      const tok = (await Deno.readTextFile(`${t.kr}/next/cli.token`)).trim();
      const r = await fetch(`http://127.0.0.1:${t.h.port}/check`, {
        method: "POST",
        headers: { "X-Keystand": "1", "X-Keystand-Token": tok, "Content-Type": "application/json" },
        body: JSON.stringify({ id: "abcd" }),
      });
      const body = await r.json();
      assertEquals([body.status, body.checks], ["needs_human", []]);
      assertEquals(body.candidates.map((c: Obj) => c.key_id).sort(), ["abcd11111111", "abcd22222222"]);
      assertEquals(calls, []);
      assertEquals(t.sent, []);
    } finally {
      await t.h.stop();
    }
  },
);

fakeTest(
  "sites.json: a corrupt file never breaks a run; learning rewrites it whole (no temp files left)",
  async (f) => {
    const t = await helper(f.home, minted(A, "me@mockdash.example"), { profiles: [A] });
    try {
      await Deno.writeTextFile(`${t.kr}/sites.json`, "{not json");
      const [code] = await t.get();
      assertEquals(code, 200);
      const s = await t.sitesJson();
      assertEquals([s.schema, s.sites.mockdash[0].profile], ["keystand.sites/1", A]);
      const left = [...Deno.readDirSync(t.kr)].map((e) => e.name).filter((n) =>
        n.startsWith("sites.json") && n !== "sites.json"
      );
      assertEquals(left.filter((n) => !n.endsWith(".lock")), []);
      assert(
        !(await Deno.readTextFile(`${t.kr}/profiles.json`).then(() => true, () => false)),
        "profiles.json written",
      );
    } finally {
      await t.h.stop();
    }
  },
);

// ---------------- mint_approval on a browser get (docs/settings.md): asked before a NEW key, never on reuse ----------
fakeTest("get: a browser mint asks first (mint_approval popup); denied makes nothing; reuse never asks", async (f) => {
  let answer = false;
  const t = await helper(f.home, (cmd) => cmd === "approve" ? { data: { approved: answer } } : minted()(cmd));
  try {
    const [code, body] = await t.get();
    assertEquals([code, body.approved], [403, false], JSON.stringify(body));
    assert(String(body.error).startsWith("mint not approved"), body.error);
    assertEquals(t.sent.map((s) => s.cmd), ["approve"], "asked, and no browser get job");
    assertEquals(t.sent[0].args.kind, "get-mint");
    assert((await t.ledger()).every((e) => e.status !== "active"), "nothing recorded as minted");
    answer = true;
    t.sent.length = 0;
    const [c2, b2] = await t.get();
    assertEquals([c2, b2.result.action], [200, "minted"], JSON.stringify(b2));
    assertEquals(t.sent.map((s) => s.cmd).slice(0, 2), ["approve", "get"], "approved, then the get job");
    t.sent.length = 0;
    const [c3, b3] = await t.get();
    assertEquals([c3, b3.result.action], [200, "reused"], JSON.stringify(b3));
    assert(!t.sent.some((s) => s.cmd === "approve" || s.cmd === "get"), "reuse asks nothing");
  } finally {
    await t.h.stop();
  }
});

fakeTest(
  "get: mint_approval trusted mints without asking (in the key's history); terminal needs a person",
  async (f) => {
    const t = await helper(f.home, minted(), { config: { version: 1, policy: { mint_approval: "trusted" } } });
    try {
      const [code, body] = await t.get();
      assertEquals([code, body.result.action], [200, "minted"], JSON.stringify(body));
      assert(!t.sent.some((s) => s.cmd === "approve"), "no question");
      const e = (await t.ledger()).find((x) => x.status === "active")!;
      assert(JSON.stringify(e).includes("mint approved by setting"), JSON.stringify(e));
    } finally {
      await t.h.stop();
    }
    const f2 = `${f.home}/t2`;
    await Deno.mkdir(f2);
    const u = await helper(f2, minted(), { config: { version: 1, policy: { mint_approval: "terminal" } } });
    try {
      const [code, body] = await u.get();
      assert(u.sent.some((s) => s.cmd === "approve"), "with the extension connected it asks in the popup: " + code);
      assertEquals(u.sent.filter((s) => s.cmd !== "approve").length > 0, body?.result?.action === "minted");
    } finally {
      await u.h.stop();
    }
  },
);
