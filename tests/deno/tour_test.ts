// deno-lint-ignore-file require-await
// The first-run tour (`keystand tour`, src/cli/tour.ts, src/core/tour.ts): state in setup.json, the choice of tour,
// the two demo calls against fake Deepgram and WeatherAPI servers (a local Deno.serve; the real hosts are rewritten to
// it, nothing touches the network), the failure lines, the agent's steps, and the helper's side: the audio hand-off
// route, the status the extension reads, the extension-only audio fetch. Temp HOME only. The key in these tests is an
// obvious placeholder, and every output is checked for it.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { type Assess, choose, cmdTour, planSteps, realIO, type TourIO } from "../../src/cli/tour.ts";
import {
  AUDIO_MAX,
  deepgramSpeak,
  failure,
  fallbackLine,
  isFirstTime,
  looksLikeMp3,
  readTour,
  TOUR_LINE,
  tourOf,
  weatherLine,
  weatherNow,
  writeTour,
} from "../../src/core/tour.ts";
import { UsageError } from "../../src/cli/next.ts";

allowTestRoots();
// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
const KEY = "tourtest_FAKEKEY_0123456789abcdef"; // a placeholder, not a real key shape
const MP3 = new Uint8Array(2000).map((_, i) => (i < 3 ? [0x49, 0x44, 0x33][i] : i % 251));

// ---------------------------------------------------------------- fake Deepgram + WeatherAPI
interface Seen {
  host: string;
  path: string;
  query: string;
  authorization: string | null;
  keyHeader: string | null;
  body: string;
}
function fakeApis() {
  const cfg = {
    dg: { status: 200, delay: 0 },
    wx: { status: 200, delay: 0, json: null as Obj | null, code: 0 },
  };
  const seen: Seen[] = [];
  const srv = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const u = new URL(req.url);
    seen.push({
      host: u.pathname.split("/")[1],
      path: u.pathname,
      query: u.search,
      authorization: req.headers.get("authorization"),
      keyHeader: req.headers.get("key"),
      body: await req.text(),
    });
    if (u.pathname.startsWith("/dg")) {
      if (cfg.dg.delay) await new Promise((r) => setTimeout(r, cfg.dg.delay));
      return cfg.dg.status === 200
        ? new Response(MP3, { headers: { "content-type": "audio/mpeg" } })
        : new Response(JSON.stringify({ err_code: "X", err_msg: "nope" }), { status: cfg.dg.status });
    }
    if (cfg.wx.delay) await new Promise((r) => setTimeout(r, cfg.wx.delay));
    if (cfg.wx.status !== 200) {
      return new Response(JSON.stringify({ error: { code: cfg.wx.code, message: "x" } }), { status: cfg.wx.status });
    }
    const q = u.searchParams.get("q");
    return Response.json(
      cfg.wx.json ?? {
        location: { name: q === "auto:ip" ? "Chicago" : q, region: "Illinois", country: "USA" },
        current: { temp_c: 10.6, condition: { text: "Cloudy" } },
      },
    );
  });
  const base = `http://127.0.0.1:${srv.addr.port}`;
  const fetchFn: typeof fetch = (input, init) => {
    const u = new URL(String(input instanceof Request ? input.url : input));
    const pre = u.hostname === "api.deepgram.com" ? "/dg" : u.hostname === "api.weatherapi.com" ? "/wx" : null;
    if (!pre) throw new Error(`the test's fake network refuses ${u.hostname}`);
    return fetch(base + pre + u.pathname + u.search, init);
  };
  return { cfg, seen, fetchFn, stop: () => srv.shutdown() };
}

// ---------------------------------------------------------------- the CLI harness
function harness(over: Omit<Partial<TourIO>, "assess"> & { assess?: Record<string, Partial<Assess>> } = {}) {
  const { assess: _a, ...overIO } = over;
  const apis = fakeApis();
  const out: string[] = [], err: string[] = [];
  const helperCalls: Array<[string, string, Obj | undefined]> = [];
  const getCalls: string[] = [];
  const base = (site: "deepgram" | "weatherapi"): Assess => ({
    site,
    instant: null,
    group: "ready",
    firstStep: null,
    signedOut: false,
    signUp: false,
    ...(over.assess?.[site] ?? {}),
  });
  const io: TourIO = {
    stdinTty: () => true,
    assess: async (s) => base(s),
    get: async (site) => {
      getCalls.push(site);
      return {
        status: "ok",
        action: "minted",
        key_id: "abcd1234",
        delivered: [
          { store: "keychain", to: "Keychain: keystand/deepgram:abcd1234" },
          { store: "env", to: ".env: DEEPGRAM_API_KEY in project p-1 (.env)", path: "/work/app/.env" },
        ],
        pending: [],
        human: null,
        error: null,
      };
    },
    readKey: async () => KEY,
    fetch: apis.fetchFn,
    helper: async (m, p, b) => {
      helperCalls.push([m, p, b as Obj | undefined]);
      return [200, { ok: true }];
    },
    now: () => new Date("2026-12-14T10:00:00Z"),
    ...overIO,
  };
  return { apis, out, err, helperCalls, getCalls, io, ctxFor };
  function ctxFor(home: string) {
    // deno-lint-ignore no-explicit-any
    return {
      home,
      places: { userRecipes: `${home}/recipes`, devRecipes: null, feedDir: `${home}/feed`, bundled: null },
      repo: null,
      registry: null,
      out: (s = "") => out.push(s),
      err: (s: string) => err.push(s),
    } as any;
  }
}
async function home(): Promise<string> {
  const h = await Deno.makeTempDir({ prefix: "keystand-deno-tour-" });
  allowTestRoots(h);
  return `${h}/.keystand`;
}
const everything = (h: ReturnType<typeof harness>) => [...h.out, ...h.err, JSON.stringify(h.helperCalls)].join("\n");

// ---------------------------------------------------------------- state
Deno.test("tour state: written under `tour`, every other setup.json field kept, junk reads as not started", async () => {
  const h = await home();
  await Deno.mkdir(h, { recursive: true });
  await Deno.writeTextFile(
    `${h}/setup.json`,
    JSON.stringify({ schema: "keystand.setup/1", at: "2026-12-01T00:00:00.000Z", version: "1.0.0", autostart: "on" }),
  );
  assertEquals((await readTour(h)).state, "not-started");
  const t = await writeTour(
    h,
    { state: "in-progress", stage: "getting-key", site: "deepgram" },
    new Date("2026-12-14T10:00:00Z"),
  );
  assertEquals(t, { state: "in-progress", stage: "getting-key", site: "deepgram", at: "2026-12-14T10:00:00.000Z" });
  const d = JSON.parse(await Deno.readTextFile(`${h}/setup.json`));
  assertEquals([d.schema, d.at, d.version, d.autostart], [
    "keystand.setup/1",
    "2026-12-01T00:00:00.000Z",
    "1.0.0",
    "on",
  ]);
  assertEquals(d.tour.state, "in-progress");
  assertEquals(tourOf({ tour: { state: "weird", stage: "<script>", site: "evil" } }), {
    state: "not-started",
    stage: null,
    site: null,
    at: null,
  });
  assertEquals(tourOf(null).state, "not-started");
});

Deno.test("tour state: first time = not done and no active key", () => {
  const nd = tourOf({});
  assert(isFirstTime(nd, 0));
  assert(!isFirstTime(nd, 1));
  assert(!isFirstTime({ ...nd, state: "done" }, 0));
});

// ---------------------------------------------------------------- the two calls
Deno.test("deepgram: key only in the Authorization header, JSON body is the one line, mp3 comes back", async () => {
  const a = fakeApis();
  try {
    const r = await deepgramSpeak(KEY, a.fetchFn);
    assert(r.ok && looksLikeMp3(r.audio));
    const s = a.seen[0];
    assertEquals(s.authorization, `Token ${KEY}`);
    assert(!s.query.includes(KEY) && !s.path.includes(KEY) && !s.body.includes(KEY));
    assertEquals(JSON.parse(s.body), { text: TOUR_LINE });
    assert(s.query.includes("model=aura-2-thalia-en") && s.query.includes("encoding=mp3"));
    assertEquals(TOUR_LINE, "Welcome to Keystand. Autofetch hundreds of API keys in a fast and secure way.");
  } finally {
    await a.stop();
  }
});

Deno.test("deepgram: 401 / 402 / 429 / 500 are one plain line each; none carries the key or a body", async () => {
  const a = fakeApis();
  try {
    for (
      const [status, word] of [[401, "didn't accept"], [402, "credit"], [429, "rate limiting"], [
        503,
        "problem on its side",
      ]]
    ) {
      a.cfg.dg.status = status as number;
      const r = await deepgramSpeak(KEY, a.fetchFn);
      assert(!r.ok);
      if (!r.ok) {
        assert(r.message.includes(word as string), `${status}: ${r.message}`);
        assert(!r.message.includes(KEY) && !r.message.includes("nope"));
        assertEquals(r.status, status);
      }
    }
  } finally {
    await a.stop();
  }
});

Deno.test("deepgram: a slow answer times out with a plain line; a non-mp3 answer is refused", async () => {
  const a = fakeApis();
  try {
    a.cfg.dg.delay = 1500;
    const r = await deepgramSpeak(KEY, a.fetchFn, TOUR_LINE, 200);
    assert(!r.ok && r.kind === "timeout" && r.message.includes("too long"));
    const bad = await deepgramSpeak(KEY, () => Promise.resolve(new Response("<html>")), TOUR_LINE);
    assert(!bad.ok && bad.kind === "other");
  } finally {
    await a.stop();
  }
});

Deno.test("weather: key in the `key` header only, q=auto:ip, the friendly line", async () => {
  const a = fakeApis();
  try {
    const r = await weatherNow(KEY, null, a.fetchFn);
    assert(r.ok);
    if (r.ok) {
      assertEquals(
        r.line,
        "It's 11°C and cloudy in Chicago. (Found you by your IP; this is what your key just did.)",
      );
    }
    const s = a.seen[0];
    assertEquals(s.keyHeader, KEY);
    assertEquals(new URLSearchParams(s.query).get("q"), "auto:ip");
    assert(!s.query.includes(KEY) && !s.path.includes(KEY));
    assertEquals(s.authorization, null);
  } finally {
    await a.stop();
  }
});

Deno.test("weather: --city, no usable location, and the status lines", async () => {
  const a = fakeApis();
  try {
    const c = await weatherNow(KEY, "Paris", a.fetchFn);
    assert(c.ok && c.line.includes("in Paris") && c.line.includes("Looked up Paris"));
    assertEquals(new URLSearchParams(a.seen[0].query).get("q"), "Paris");
    const odd = await weatherNow(KEY, "Paris; rm -rf /", a.fetchFn);
    assert(!odd.ok, "a city with odd characters is never sent");
    assertEquals(a.seen.length, 1);
    a.cfg.wx.json = { location: { name: "" }, current: { temp_c: 3 } };
    const nl = await weatherNow(KEY, null, a.fetchFn);
    assert(!nl.ok && nl.kind === "location");
    a.cfg.wx.json = null;
    for (
      const [status, code, word] of [
        [401, 2006, "didn't accept"],
        [403, 2007, "free monthly limit"],
        [403, 2008, "disabled"],
        [429, 2012, "free tier"],
        [500, 0, "problem on its side"],
        [400, 1006, "where you are"],
      ]
    ) {
      a.cfg.wx.status = status as number;
      a.cfg.wx.code = code as number;
      const r = await weatherNow(KEY, null, a.fetchFn);
      assert(!r.ok && r.message.includes(word as string), `${status}/${code}: ${!r.ok && r.message}`);
    }
    assertEquals(weatherLine({ location: { name: "X" }, current: {} }, true), null);
  } finally {
    await a.stop();
  }
});

Deno.test("failure lines: a network error never says the key is bad; every fallback says setup worked", () => {
  const n = failure("deepgram", null);
  assert(n.kind === "network" && !n.message.includes("key"));
  assert(
    fallbackLine("deepgram", failure("deepgram", 402)).startsWith("Setup worked: your Deepgram key was delivered"),
  );
  assert(fallbackLine("weatherapi", failure("weatherapi", 429)).includes("(it works)"));
  assert(!fallbackLine("weatherapi", failure("weatherapi", null)).includes("(it works)"));
});

// ---------------------------------------------------------------- choosing
const A = (site: "deepgram" | "weatherapi", o: Partial<Assess> = {}): Assess => ({
  site,
  instant: null,
  group: "ready",
  firstStep: null,
  signedOut: false,
  signUp: false,
  ...o,
});

Deno.test("choose: an existing key wins (instant), else deepgram first, and it says why", () => {
  assertEquals(choose([A("deepgram"), A("weatherapi", { instant: { id: "x" } })], null).site, "weatherapi");
  assert(choose([A("deepgram"), A("weatherapi", { instant: { id: "x" } })], null).why.includes("instant"));
  const p = choose([A("deepgram"), A("weatherapi")], null);
  assertEquals(p.site, "deepgram");
  assert(p.why.includes("no card"));
  assertEquals(choose([A("deepgram", { group: "you_first" }), A("weatherapi")], null).site, "weatherapi");
  assertEquals(choose([A("deepgram"), A("weatherapi")], "weatherapi").site, "weatherapi");
});

Deno.test("choose: no recipe says so, not 'sign in'", () => {
  const p = choose([A("deepgram", { group: "not_learned" }), A("weatherapi", { group: "not_learned" })], null);
  assertEquals(p.site, null);
  assert(p.needs!.includes("no recipe") && !p.needs!.includes("sign_up"), p.needs!);
});

Deno.test("choose: signed out with sign_up off gives needs_human with the exact sentence; sign_up on allows it", () => {
  const out = [A("deepgram", { signedOut: true }), A("weatherapi", { signedOut: true })];
  const p = choose(out, null);
  assertEquals(p.site, null);
  assert(p.needs!.includes("Deepgram (deepgram.com)") && p.needs!.includes("sign_up"));
  assertEquals(choose([A("deepgram", { signedOut: true, signUp: true })], null).site, "deepgram");
  const step = choose(
    [A("deepgram", { group: "you_first", firstStep: "Set up your deepgram account first" })],
    "deepgram",
  );
  assertEquals(step.needs, "Set up your deepgram account first");
});

// ---------------------------------------------------------------- the command
Deno.test("tour deepgram: key made, one call, audio saved and handed to the helper, state done, no key anywhere", async () => {
  const h = harness();
  const home_ = await home();
  try {
    await Deno.mkdir(home_, { recursive: true });
    await Deno.writeTextFile(`${home_}/setup.json`, JSON.stringify({ schema: "keystand.setup/1", autostart: "on" }));
    const code = await cmdTour(h.ctxFor(home_), ["deepgram"], {}, h.io);
    assertEquals(code, 0, h.err.join("\n"));
    assertEquals(h.getCalls, ["deepgram"]);
    assertEquals(h.apis.seen.length, 1);
    assertEquals(h.apis.seen[0].authorization, `Token ${KEY}`);
    const saved = await Deno.readFile(`${home_}/tour/welcome.mp3`);
    assertEquals(saved.length, MP3.length);
    const post = h.helperCalls.find((c) => c[1] === "/tour/audio")!;
    assertEquals(post[2]!.type, "audio/mpeg");
    assertEquals(Uint8Array.from(atob(post[2]!.audio), (c) => c.charCodeAt(0)).length, MP3.length);
    assert(!everything(h).includes(KEY));
    assert(h.out.join("\n").includes("Press Play"));
    const d = JSON.parse(await Deno.readTextFile(`${home_}/setup.json`));
    assertEquals([d.tour.state, d.tour.stage, d.tour.site, d.autostart], ["done", "done", "deepgram", "on"]);
  } finally {
    await h.apis.stop();
  }
});

Deno.test("tour weather: --json runs it; line, state done, the line goes to the helper, no key in the output", async () => {
  const h = harness();
  const home_ = await home();
  try {
    const code = await cmdTour(h.ctxFor(home_), ["weather"], { "--json": true }, h.io);
    assertEquals(code, 0);
    const r = JSON.parse(h.out.join("\n"));
    assertEquals([r.schema, r.status, r.site, r.exit], ["keystand.tour/1", "ok", "weatherapi", 0]);
    assert(r.line.startsWith("It's 11°C and cloudy in Chicago."));
    // the run isn't listed back to the agent; what's left is telling the user, with the full .env path
    assertEquals(r.steps.map((s: Obj) => s.id), ["tell-user"]);
    assertEquals(r.instant, false);
    assertEquals(r.delivered_to, ".env: DEEPGRAM_API_KEY in project p-1 (.env) at /work/app/.env");
    assert(
      r.tell_user.startsWith("Your WeatherAPI key is in the .env file at /work/app/.env and macOS Keychain"),
      r.tell_user,
    );
    assert(r.tell_user.includes(r.line) && r.steps[0].say.includes(r.tell_user));
    assertEquals(h.apis.seen[0].keyHeader, KEY);
    assert(h.helperCalls.some((c) => c[1] === "/tour/result" && c[2]!.kind === "weather" && c[2]!.line === r.line));
    assert(!everything(h).includes(KEY));
    assertEquals((await readTour(home_)).state, "done");
  } finally {
    await h.apis.stop();
  }
});

Deno.test("tour weather --city NAME asks for that city; a bad city is a usage error", async () => {
  const h = harness();
  const home_ = await home();
  try {
    assertEquals(await cmdTour(h.ctxFor(home_), [], { "--city": "Paris" }, h.io), 0);
    assertEquals(new URLSearchParams(h.apis.seen[0].query).get("q"), "Paris");
    assert(h.out.join("\n").includes("in Paris"));
    let threw = false;
    try {
      await cmdTour(h.ctxFor(home_), ["weather"], { "--city": "a;b" }, h.io);
    } catch (e) {
      threw = e instanceof UsageError;
    }
    assert(threw);
    threw = false;
    try {
      await cmdTour(h.ctxFor(home_), ["deepgram"], { "--city": "Paris" }, h.io);
    } catch (e) {
      threw = e instanceof UsageError;
    }
    assert(threw, "--city goes with weather");
  } finally {
    await h.apis.stop();
  }
});

Deno.test("tour: weather with no usable location offers --city; the key is fine and the tour isn't done", async () => {
  const h = harness();
  const home_ = await home();
  try {
    h.apis.cfg.wx.json = { location: {}, current: { temp_c: 3 } };
    const code = await cmdTour(h.ctxFor(home_), ["weather"], { "--json": true }, h.io);
    assertEquals(code, 3);
    const r = JSON.parse(h.out.join("\n"));
    assertEquals([r.status, r.city_needed], ["partial", true]);
    assert(r.message.includes("keystand tour weather --city NAME") && r.message.includes("works"));
    const t = await readTour(home_);
    assertEquals([t.state, t.stage], ["in-progress", "demo-failed"]);
  } finally {
    await h.apis.stop();
  }
});

Deno.test("tour: a 402 / 429 / timeout on the demo says the key was delivered and never shows a stack or the key", async () => {
  const home_ = await home();
  for (const [status, word] of [[402, "no credit"], [429, "free tier"]] as const) {
    const h = harness();
    try {
      h.apis.cfg.dg.status = status;
      const code = await cmdTour(h.ctxFor(home_), ["deepgram"], {}, h.io);
      assertEquals(code, 3);
      const text = everything(h);
      assert(text.includes("Setup worked") && text.includes("delivered") && text.includes(word), text);
      assert(!text.includes(KEY) && !text.includes("at file:") && !text.includes("Error:"));
      assertEquals((await readTour(home_)).stage, "demo-failed");
    } finally {
      await h.apis.stop();
    }
  }
  const h = harness({ fetch: () => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" })) });
  try {
    assertEquals(await cmdTour(h.ctxFor(home_), ["weather"], {}, h.io), 3);
    assert(everything(h).includes("took too long"));
  } finally {
    await h.apis.stop();
  }
});

Deno.test("tour: an existing key is used without calling get (instant); an unreadable key is a partial, not a crash", async () => {
  const home_ = await home();
  const h = harness({ assess: { weatherapi: { instant: { id: "abcd1234" } } } });
  try {
    assertEquals(await cmdTour(h.ctxFor(home_), [], {}, h.io), 0);
    assertEquals(h.getCalls, []);
    assert(h.out.join("\n").includes("instant") && h.out.join("\n").includes("already here"));
    assertEquals(h.apis.seen[0].path.startsWith("/wx"), true);
  } finally {
    await h.apis.stop();
  }
  // --json on the instant path: delivered_to comes from the ledger (was null on the Windows run), instant is true
  const hj = harness({
    assess: { deepgram: { instant: { id: "abcd1234" } } },
    places: async () => [
      { store: "wincred", to: "Credential Manager: keystand/deepgram:abcd1234" },
      { store: "env", to: ".env: DEEPGRAM_API_KEY in project p-1 (.env)", path: "C:/proj/.env" },
    ],
  });
  try {
    assertEquals(await cmdTour(hj.ctxFor(home_), ["deepgram"], { "--json": true }, hj.io), 0);
    const r = JSON.parse(hj.out.join("\n"));
    assertEquals([r.instant, r.delivered_to], [true, ".env: DEEPGRAM_API_KEY in project p-1 (.env) at C:/proj/.env"]);
    assert(r.why.includes("instant"));
    assert(
      r.tell_user.startsWith("Your Deepgram key is in the .env file at C:/proj/.env and Windows Credential Manager"),
      r.tell_user,
    );
    assert(r.tell_user.includes("press Play") && r.tell_user.includes(r.audio.path), r.tell_user);
    assert(!r.steps.some((x: Obj) => String(x.run ?? "").startsWith("keystand tour")), "no self-referential step");
  } finally {
    await hj.apis.stop();
  }
  const h2 = harness({ readKey: async () => null });
  try {
    assertEquals(await cmdTour(h2.ctxFor(home_), ["deepgram"], {}, h2.io), 3);
    assert(everything(h2).includes("couldn't read the key back"));
    assertEquals(h2.apis.seen.length, 0);
  } finally {
    await h2.apis.stop();
  }
});

Deno.test("tour: get needs a human (popup approval, sign-in): exit 2 with the sentence, state in-progress/needs-human", async () => {
  const home_ = await home();
  const h = harness({
    get: async () => ({
      status: "needs_human",
      key_id: null,
      human: { who: "human", action: "Approve the new deepgram key in the Keystand popup when asked." },
    }),
  });
  try {
    assertEquals(await cmdTour(h.ctxFor(home_), ["deepgram"], { "--json": true }, h.io), 2);
    const r = JSON.parse(h.out.join("\n"));
    assertEquals(r.status, "needs_human");
    assert(r.human.action.includes("Approve the new deepgram key"));
    assertEquals(h.apis.seen.length, 0);
    const t = await readTour(home_);
    assertEquals([t.state, t.stage], ["in-progress", "needs-human"]);
  } finally {
    await h.apis.stop();
  }
});

Deno.test("tour: no account (signed out, sign_up off) is needs_human with the exact sentence and nothing is made", async () => {
  const home_ = await home();
  const h = harness({
    assess: { deepgram: { signedOut: true }, weatherapi: { signedOut: true } },
  });
  try {
    assertEquals(await cmdTour(h.ctxFor(home_), [], { "--json": true }, h.io), 2);
    const r = JSON.parse(h.out.join("\n"));
    assertEquals(r.status, "needs_human");
    assert(r.human.action.includes("Sign in to Deepgram (deepgram.com) or WeatherAPI (weatherapi.com)"));
    assertEquals(h.getCalls, []);
  } finally {
    await h.apis.stop();
  }
});

Deno.test("tour --json with no site (or no terminal): keystand.tour/1 steps an agent follows; nothing is run or written", async () => {
  const home_ = await home();
  for (const [flags, tty] of [[{ "--json": true }, true], [{}, false]] as const) {
    const h = harness({ stdinTty: () => tty });
    try {
      assertEquals(await cmdTour(h.ctxFor(home_), [], flags, h.io), 0);
      const r = JSON.parse(h.out.join("\n"));
      assertEquals([r.schema, r.status, r.site], ["keystand.tour/1", "ok", "deepgram"]);
      assert(r.why.length > 10);
      // one command (it gets the key itself), then one sentence; a needs_human is relayed and rerun once, never a loop
      assertEquals(r.steps.map((s: Obj) => s.id), ["tour", "tell-user"]);
      for (const s of r.steps) assert(typeof s.say === "string" && typeof s.expect === "string");
      assertEquals(r.steps[0].run, "keystand tour deepgram --json");
      assert(r.steps[0].expect.includes("wait until they say it's done, then run human.then once"), r.steps[0].expect);
      assert(r.steps[0].expect.includes("don't retry in a loop"));
      assert(!("run" in r.steps[1]) && r.steps[1].say.includes("tell_user"));
      assertEquals(r.instant, false);
      assertEquals([h.getCalls.length, h.apis.seen.length], [0, 0]);
      assertEquals((await readTour(home_)).state, "not-started");
    } finally {
      await h.apis.stop();
    }
  }
  assertEquals(planSteps("weatherapi", true, "Paris").map((s) => s.id), ["tour", "tell-user"]);
  assert(planSteps("weatherapi", true, null)[0].say.includes("already has"));
  assertEquals(planSteps("weatherapi", true, "Paris")[0].run, 'keystand tour weather --city "Paris" --json');
});

Deno.test("tour --reset starts over and clears the helper's result; a bad site name is a usage error", async () => {
  const home_ = await home();
  await writeTour(home_, { state: "done", stage: "done", site: "deepgram" });
  const h = harness();
  try {
    await cmdTour(h.ctxFor(home_), [], { "--reset": true, "--json": true }, h.io);
    assert(h.helperCalls.some((c) => c[1] === "/tour/result" && c[2]!.kind === "none"));
    let threw = false;
    try {
      await cmdTour(h.ctxFor(home_), ["nonsense"], {}, h.io);
    } catch (e) {
      threw = e instanceof UsageError;
    }
    assert(threw);
  } finally {
    await h.apis.stop();
  }
});

// ---------------------------------------------------------------- the helper's side
async function boot() {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-tourhelper-" });
  allowTestRoots(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(kr, { recursive: true });
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 1,
    jobSeconds: 5,
    feedEverySeconds: null,
    log: () => {},
  });
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const base = `http://127.0.0.1:${h.port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { "X-Keystand": "1", "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null };
  };
  const EXT = { Origin: "chrome-extension://fakeextensionid" };
  const token = "cd".repeat(32);
  await call(
    "POST",
    "/pair/request",
    { code: "246810", token, profile: "me@example.com", engine: 8, version: "1.0.0" },
    EXT,
  );
  assertEquals((await call("POST", "/pair/confirm", { code: "246810" }, { "X-Keystand-Token": cli })).status, 200);
  const asCli = (m: string, p: string, b?: unknown) => call(m, p, b, { "X-Keystand-Token": cli });
  const asExt = (m: string, p: string, b?: unknown) => call(m, p, b, { ...EXT, "X-Keystand-Token": token });
  return { h, kr, cli, token, call, asCli, asExt, EXT };
}
const b64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
};

Deno.test("helper: POST /tour/audio is CLI-only, mp3 only, size-capped; the paired extension (only) can fetch it back", async () => {
  const t = await boot();
  try {
    const body = { type: "audio/mpeg", audio: b64(MP3) };
    assertEquals((await t.call("POST", "/tour/audio", body)).status, 401, "no token");
    assertEquals(
      (await t.call("POST", "/tour/audio", body, { ...t.EXT, "X-Keystand-Token": t.token })).status,
      401,
      "the extension can't post",
    );
    assertEquals((await t.asCli("POST", "/tour/audio", { ...body, type: "audio/wav" })).status, 415);
    assertEquals(
      (await t.asCli("POST", "/tour/audio", { type: "audio/mpeg", audio: b64(new Uint8Array(500).fill(7)) })).status,
      415,
      "not an mp3",
    );
    assertEquals((await t.asCli("POST", "/tour/audio", { type: "audio/mpeg", audio: "***" })).status, 400);
    const big = new Uint8Array(AUDIO_MAX + 10);
    big.set([0x49, 0x44, 0x33]);
    const over = await t.asCli("POST", "/tour/audio", { type: "audio/mpeg", audio: b64(big) });
    assertEquals(over.status, 413);
    // before any audio: nothing to fetch
    assertEquals((await t.asExt("GET", "/ext/tour/audio")).status, 404);
    assertEquals((await t.asCli("POST", "/tour/audio", body)).status, 200);
    // the audio route: extension origin and pairing, not the CLI, not a web origin, not unpaired
    assertEquals((await t.asCli("GET", "/ext/tour/audio")).status, 403);
    assertEquals(
      (await t.call("GET", "/ext/tour/audio", undefined, { "X-Keystand-Token": t.token })).status,
      403,
      "no origin",
    );
    assertEquals(
      (await t.call("GET", "/ext/tour/audio", undefined, {
        Origin: "https://evil.example",
        "X-Keystand-Token": t.token,
      })).status,
      403,
    );
    const got = await t.asExt("GET", "/ext/tour/audio");
    assertEquals([got.status, got.body.type], [200, "audio/mpeg"]);
    assertEquals(Uint8Array.from(atob(got.body.audio), (c) => c.charCodeAt(0)), MP3);
  } finally {
    await t.h.stop();
  }
});

Deno.test("helper: GET /ext/settings carries tour, keys and the result; the weather line is cleaned; reset clears it", async () => {
  const t = await boot();
  try {
    const s0 = await t.asExt("GET", "/ext/settings");
    assertEquals(s0.status, 200);
    assertEquals(s0.body.tour, { state: "not-started", stage: null, site: null, at: null });
    assertEquals([s0.body.keys, s0.body.tourResult], [0, null]);
    // the CLI keeps the record in setup.json; the helper reads it
    await writeTour(t.kr, { state: "in-progress", stage: "getting-key", site: "weatherapi" });
    assertEquals((await t.asExt("GET", "/ext/settings")).body.tour.stage, "getting-key");
    assertEquals((await t.asCli("POST", "/tour/result", { kind: "weather" })).status, 400);
    assertEquals((await t.asCli("POST", "/tour/result", { kind: "audio", line: "x" })).status, 400);
    assertEquals(
      (await t.asCli("POST", "/tour/result", { kind: "weather", line: "It's 11°C\u0007 and cloudy in Chicago." }))
        .status,
      200,
    );
    assertEquals((await t.call("POST", "/tour/result", { kind: "weather", line: "x" })).status, 401);
    const s1 = await t.asExt("GET", "/ext/settings");
    assertEquals(s1.body.tourResult, { kind: "weather", line: "It's 11°C and cloudy in Chicago.", audio: false });
    await t.asCli("POST", "/tour/result", { kind: "none" });
    assertEquals((await t.asExt("GET", "/ext/settings")).body.tourResult, null);
    // done + a saved mp3 on disk (after a helper restart): the page still gets its Play button
    await Deno.mkdir(`${t.kr}/tour`, { recursive: true });
    await Deno.writeFile(`${t.kr}/tour/welcome.mp3`, MP3);
    await writeTour(t.kr, { state: "done", stage: "done", site: "deepgram" });
    const s2 = await t.asExt("GET", "/ext/settings");
    assertEquals([s2.body.tour.state, s2.body.tourResult], ["done", { kind: "audio", audio: true }]);
    assertEquals((await t.asExt("GET", "/ext/tour/audio")).status, 200);
    // a file that isn't an mp3 is never served
    await Deno.writeFile(`${t.kr}/tour/welcome.mp3`, new Uint8Array(100).fill(1));
    assertEquals((await t.asExt("GET", "/ext/tour/audio")).status, 404);
  } finally {
    await t.h.stop();
  }
});

// ---------------------------------------------------------------- whose key
const row = (id: string, more: Obj) => ({
  id,
  site: "deepgram",
  status: "active",
  label: `k-${id}`,
  var: "DEEPGRAM_API_KEY",
  pointers: [],
  ...more,
});
const OTHERS = [
  row("aaaa11112222", { account: "old@example.com", profile: "Default" }),
  row("bbbb11112222", { account: "work@example.com", profile: "Profile 1" }),
  row("cccc11112222", { account: "third@example.com" }),
  row("dddd11112222", {}),
];
async function tourAs(rows: Obj[], profile: string | null, browser: Obj | null) {
  const d = await home();
  await Deno.mkdir(d, { recursive: true });
  await Deno.writeTextFile(`${d}/ledger.json`, JSON.stringify(rows));
  if (browser) await Deno.writeTextFile(`${d}/browser.json`, JSON.stringify(browser));
  const gets: Array<boolean | undefined> = [];
  const h = harness({
    get: async (_s, _q, fresh) => {
      gets.push(fresh);
      return { status: "ok", action: "minted", key_id: "eeee11112222", delivered: [], pending: [] };
    },
  });
  const c = h.ctxFor(d);
  const real = realIO(c, profile, { helper: async () => null });
  const seen: Assess[] = [];
  const io: TourIO = {
    ...h.io,
    assess: async (s) => {
      const a = { ...await real.assess(s), group: "ready" };
      seen.push(a);
      return a;
    },
  };
  try {
    const code = await cmdTour(c, ["deepgram"], profile ? { "--profile": profile } : {}, io);
    assertEquals(code, 0);
    return { gets, a: seen[0], out: h.out.join("\n") };
  } finally {
    await h.apis.stop();
  }
}
const PW = {
  backend: "playwright",
  playwright: { profile: "Profile 2", at: "2026-12-14T10:00:00Z", where: "user", account: "new@example.com" },
};

Deno.test("tour: several active keys from other accounts + a new --profile mints for it, never asks to pick", async () => {
  for (const b of [PW, null]) {
    const r = await tourAs(OTHERS, "new@example.com", b);
    assertEquals(r.gets, [true]); // one get, as --new
    assertEquals(r.a.instant, null);
    assert(r.out.includes("Account: new@example.com"));
  }
});

Deno.test("tour: no --profile uses the default Playwright pairing's account, not another account's one key", async () => {
  for (const k of [OTHERS[0], OTHERS[3]]) {
    const r = await tourAs([k], null, PW);
    assertEquals(r.gets, [true]);
    assert(r.out.includes("Account: new@example.com"));
  }
});

Deno.test("tour: reuses the run's own key, by Chrome profile or by account", async () => {
  for (const own of [{ profile: "Profile 2" }, { account: "New@Example.com" }]) {
    const r = await tourAs([...OTHERS, row("ffff11112222", own)], null, PW);
    assertEquals(r.gets, []);
    assertEquals(r.a.instant, { id: "ffff11112222" });
  }
});

Deno.test("tour: no keys at all is a normal get; no profile and no pairing reuses as before", async () => {
  assertEquals((await tourAs([], null, PW)).gets, [false]);
  assertEquals((await tourAs([OTHERS[3]], null, null)).a.instant, { id: "dddd11112222" });
});

Deno.test("tour: another account's ledger rows don't hide that this profile is signed out", async () => {
  const d = await home();
  await Deno.mkdir(d, { recursive: true });
  await Deno.writeTextFile(`${d}/ledger.json`, JSON.stringify(OTHERS));
  await Deno.writeTextFile(
    `${d}/sites.json`,
    JSON.stringify({
      sites: { deepgram: [{ profile: "new@example.com", state: "signed-out", at: "2026-12-14T10:00:00Z" }] },
    }),
  );
  await Deno.writeTextFile(`${d}/browser.json`, JSON.stringify(PW));
  const deps = { helper: async () => null };
  const h = harness();
  try {
    const a = await realIO(h.ctxFor(d), null, deps).assess("deepgram");
    assertEquals(a.signedOut, true);
  } finally {
    await h.apis.stop();
  }
});

// The real readiness check, not a forced "ready": 1.0.13 passed the tests above and still said "Say which of the 4".
Deno.test("tour: other accounts' keys don't change whether the site is ready for this account", async () => {
  const look = async (rows: Obj[]) => {
    const d = await home();
    await Deno.mkdir(d, { recursive: true });
    await Deno.writeTextFile(`${d}/ledger.json`, JSON.stringify(rows));
    const h = harness();
    try {
      return await realIO(h.ctxFor(d), "new@example.com", { helper: async () => null }).assess("deepgram");
    } finally {
      await h.apis.stop();
    }
  };
  const none = await look([]);
  const four = await look(OTHERS);
  assert(!JSON.stringify(four.firstStep ?? "").includes("Say which"));
  assertEquals([four.group, four.firstStep, four.instant], [none.group, none.firstStep, null]);
});

Deno.test("tour deepgram: the mp3 is saved in test_keystand/ in the folder the tour runs in", async () => {
  const h = harness();
  const dir = await Deno.makeTempDir({ prefix: "keystand-deno-tourfolder-" });
  const hm = await home();
  try {
    h.io.folder = () => dir;
    await cmdTour(h.ctxFor(hm), ["deepgram"], { "--json": true }, h.io);
    const r = JSON.parse(h.out.join("\n"));
    assertEquals(r.audio.path, `${dir}/test_keystand/deepgram.mp3`);
    assertEquals(await Deno.readFile(r.audio.path), MP3);
  } finally {
    await h.apis.stop();
    await Deno.remove(dir, { recursive: true });
  }
});
