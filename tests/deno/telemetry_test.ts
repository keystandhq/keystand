// Anonymous telemetry (docs/telemetry.md): the setting (default on, off by anyone, on only at a TTY, env only turns
// it off), event and batch validation (shared with the Worker), one send as each command finishes (also when it throws
// or is stopped; never blocks or throws),
// redaction (nothing free-form gets in: fuzzed), the first-run notice, --json stdout, and the Worker as pure
// functions. Never touches the network: every send goes to an injected transport.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome, tsCli } from "./_helpers.ts";
import * as P from "../../src/core/policy.ts";
import * as S from "../../src/core/telemetry_schema.ts";
import * as T from "../../src/core/telemetry.ts";
import { cmdSettings, type Term } from "../../src/cli/settings.ts";
import { PHASE4_CLI, PHASE4_HELPER, TELEMETRY_HOST } from "../../src/permissions.ts";
import * as W from "../../telemetry/worker/src/receiver.ts";

allowTestRoots();
// these tests run telemetry in temp homes (off by default there) and catch what is sent with their own transport;
// while this is on, nothing in this process goes to the real endpoint
T.allowTempHomeForTests(true);

const DAY = T.DAY_MS;
const T0 = Date.UTC(2026, 11, 7, 12, 34, 56);
const noEnv = () => undefined;

const good = (o: Partial<S.Event> = {}): S.Event => ({
  ts: "2026-12-07",
  action: "get",
  step: "mint",
  outcome: "ok",
  kind: null,
  site: "openai",
  store: "env",
  duration: "<10s",
  version: "2.0.0",
  os: "macos",
  browser: "chrome",
  install_age: "1-7",
  first_key: false,
  pages: ["login", "provider-chooser", "signed-in", "keys-page", "create-dialog", "key-revealed"],
  route: "sso-google",
  stop: null,
  t_run: "10-30s",
  t_signin: "3-10s",
  t_mail: null,
  t_human: null,
  steps: 9,
  retries: 0,
  failed_step: null,
  account: null,
  test: false,
  recipe: "2026-12-05",
  first: false,
  ...o,
});

// ---------------------------------------------------------------- schema (CLI and Worker)
Deno.test("schema: a good event passes; every forbidden or extra field rejects it", () => {
  assertEquals(S.eventProblem(good()), null);
  for (
    const extra of [
      "ip",
      "install_id",
      "user_id",
      "machine_id",
      "batch",
      "run",
      "key",
      "email",
      "url",
      "path",
      "args",
      "profile",
      "country",
      "user_agent",
    ]
  ) {
    assert(S.eventProblem({ ...good(), [extra]: "x" }) !== null, `extra field ${extra} refused`);
  }
  for (const f of S.FIELDS) {
    const e = { ...good() } as Record<string, unknown>;
    delete e[f];
    assert(S.eventProblem(e) !== null, `missing ${f} refused`);
  }
});

Deno.test("schema: every field takes only its allowlist or grammar", () => {
  const bad: [keyof S.Event, unknown][] = [
    ["ts", "2026-12-07T12:34:00Z"],
    ["ts", "2026-12-07T12:00:00Z"],
    ["ts", "2026-12-7"],
    ["ts", 1765110896000],
    ["action", "serve"],
    ["action", "get --to op"],
    ["step", "minting"],
    ["outcome", "success"],
    ["kind", "step failed at https://x"],
    ["site", "sk-live-" + "9".repeat(16)],
    ["site", "me@example.com"],
    ["site", "../etc"],
    ["site", "OpenAI"],
    ["store", "op://Private/openai"],
    ["store", "/Users/me/.env"],
    ["duration", "12s"],
    ["version", "2.0.0 (deno)"],
    ["version", "v2"],
    ["version", "2.0.0-phase4"],
    ["version", "2.0.0-acme"],
    ["os", "darwin"],
    ["browser", "firefox"],
    ["browser", "brave"],
    ["install_age", "5"],
    ["first_key", "true"],
    ["pages", "login"],
    ["pages", ["login", "https://evil.example/login"]],
    ["pages", ["Login"]],
    ["pages", Array(S.MAX_PAGES + 1).fill("login")],
    ["route", "sso"],
    ["route", "sso-google "],
    ["stop", "stopped at https://x"],
    ["stop", "Captcha"],
    ["t_run", "12s"],
    ["t_signin", "<10s"],
    ["t_mail", 4000],
    ["t_human", "2 minutes"],
    ["steps", S.MAX_STEPS + 1],
    ["steps", 1.5],
    ["steps", "3"],
    ["retries", -1],
    ["retries", S.MAX_RETRIES + 1],
  ];
  for (const [f, v] of bad) assert(S.eventProblem(good({ [f]: v } as Partial<S.Event>)) !== null, `${f}=${v}`);
  for (const a of S.ACTIONS) assertEquals(S.eventProblem(good({ action: a })), null);
  for (const k of S.KINDS) assertEquals(S.eventProblem(good({ kind: k })), null);
  for (const s of S.STORES) assertEquals(S.eventProblem(good({ store: s })), null);
  for (const n of ["step", "kind", "site", "store"] as const) assertEquals(S.eventProblem(good({ [n]: null })), null);
  for (const n of ["route", "stop", "t_run", "t_signin", "t_mail", "t_human", "steps", "retries"] as const) {
    assertEquals(S.eventProblem(good({ [n]: null })), null, n);
  }
  for (const k of S.PAGE_KINDS) assertEquals(S.eventProblem(good({ pages: [k] })), null);
  for (const r of S.ROUTES) assertEquals(S.eventProblem(good({ route: r })), null);
  for (const r of S.STOPS) assertEquals(S.eventProblem(good({ stop: r })), null);
  for (const t of S.TIMES) assertEquals(S.eventProblem(good({ t_run: t, t_signin: t, t_mail: t, t_human: t })), null);
  assertEquals(S.eventProblem(good({ pages: [] })), null);
  assertEquals(S.eventProblem(good({ site: "other" })), null);
});

Deno.test("schema: batches are exact, non-empty and capped; one bad event rejects the whole batch", () => {
  const b = (events: unknown[], o: Record<string, unknown> = {}) => ({ schema: S.SCHEMA, events, ...o });
  assertEquals(S.batchProblem(b([good()])), null);
  assert(S.batchProblem(b([])) !== null);
  assert(S.batchProblem(b(Array(S.MAX_EVENTS + 1).fill(good()))) !== null);
  assertEquals(S.batchProblem(b(Array(S.MAX_EVENTS).fill(good()))), null);
  assert(S.batchProblem(b([good(), { ...good(), ip: "1.2.3.4" }])) !== null);
  assert(S.batchProblem(b([good()], { install_id: "x" })) !== null);
  // the Worker's first pass drops what it doesn't know (cleanBatch); the CLI never sends it
  assertEquals(S.batchProblem(S.cleanBatch(b([good(), { ...good(), ip: "1.2.3.4" }], { install_id: "x" }))), null);
  assert(S.batchProblem({ schema: "keystand.telemetry/2", events: [good()] }) !== null);
});

Deno.test("schema: the store list is the store table's; the host is the baked one", async () => {
  const t = JSON.parse(await Deno.readTextFile(`${ROOT}/src/core/stores_table.json`));
  assertEquals([...S.STORES], t.order);
  assertEquals(S.HOST, TELEMETRY_HOST);
  assert(PHASE4_CLI.flags.some((f) => f.startsWith("--allow-net=") && f.split(/[=,]/).includes(S.HOST)));
  assert(!PHASE4_HELPER.flags.some((f) => f.includes(S.HOST)), "the helper never sends telemetry");
  assert(PHASE4_CLI.flags.some((f) => f.startsWith("--allow-env=") && f.includes("DO_NOT_TRACK")));
  assertEquals(S.ENDPOINT, "https://telemetry.keystand.dev/v1/events");
});

Deno.test("schema: every real site slug fits and is official; key-like and private names are other", async () => {
  for (const f of Deno.readDirSync(`${ROOT}/recipes`)) {
    if (f.name.endsWith(".json")) assert(S.siteOk(f.name.slice(0, -5)), f.name);
  }
  const reg = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
  for (const s of Object.keys(reg.sites ?? reg).filter((x) => S.SITE_RE.test(x))) {
    assert(S.siteOk(s), s);
    assertEquals(S.siteName(s), s, `${s} is in the binary's official list (src/generated/sites.ts)`);
  }
  for (const f of Deno.readDirSync(`${ROOT}/recipes`)) {
    if (f.name.endsWith(".json")) assert(S.OFFICIAL_SITES.has(f.name.slice(0, -5)), `${f.name} is official`);
  }
  // a recipe someone taught privately (an internal tool) never goes out under its name
  for (const k of ["acme-admin", "internal-billing", "mycorp", "jane-smith"]) assertEquals(S.siteName(k), "other", k);
  assertEquals(S.siteName("acme-admin", new Set(["acme-admin"])), "acme-admin", "unless the official set has it");
  for (const x of [null, undefined, ""]) assertEquals(S.siteName(x), null);
  for (
    const k of [
      "sk-proj-" + "a".repeat(21),
      "ghp_" + "b".repeat(30),
      "hf_abcdwxyz12345678",
      "a1b2c3d4",
    ]
  ) {
    assertEquals(S.siteName(k), "other", k);
  }
});

// ---------------------------------------------------------------- the setting
async function ctx(home?: string) {
  home ??= await tempHome();
  const outs: string[] = [], errs: string[] = [];
  // deno-lint-ignore no-explicit-any
  const c: any = {
    home,
    places: null,
    repo: null,
    registry: null,
    out: (s = "") => outs.push(s),
    err: (s: string) => errs.push(s),
  };
  return { c, home, outs, errs };
}
const term = (tty: boolean, answer: string | null = null): Term => ({
  stdinTty: () => tty,
  stdoutTty: () => tty,
  ask: () => answer,
});

Deno.test("setting: on by default; off by anyone (no TTY, --json); on only by a human at a TTY typing yes", async () => {
  const { c, home, errs } = await ctx();
  assertEquals((await T.status(home, null, noEnv)).on, true);
  assertEquals(P.SETTINGS_DEFAULTS.anonymous_telemetry, true);
  assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "off"], { "--json": true }, term(false)), 0);
  assertEquals((await T.status(home, null, noEnv)).on, false);
  assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "on"], {}, term(false)), 2, "no TTY");
  assert(errs.join("\n").includes("needs you at a terminal"));
  assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "on"], { "--json": true }, term(true, "yes")), 2);
  assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "on"], {}, term(true, "y")), 1, "only yes");
  assertEquals((await T.status(home, null, noEnv)).on, false);
  assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "on"], {}, term(true, "yes")), 0);
  assertEquals((await T.status(home, null, noEnv)).on, true);
  // per machine: never per Chrome profile
  assertEquals(
    await cmdSettings(
      c,
      ["set", "anonymous_telemetry", "off", "--profile", "a@example.com"],
      { "--profile": "a@example.com" },
      term(false),
    ),
    2,
  );
  assertEquals(
    P.forConfig({ profilePolicy: { "a@example.com": { anonymous_telemetry: false } } }, null, null),
    P.deny(),
  );
});

Deno.test("setting: env and projects only turn it off; a job's policy never carries it; a broken config is off", async () => {
  const home = await tempHome();
  for (
    const [k, v] of [["KEYSTAND_TELEMETRY", "0"], ["KEYSTAND_TELEMETRY", "off"], ["DO_NOT_TRACK", "1"], [
      "DO_NOT_TRACK",
      "true",
    ], ["KEYRACK_TELEMETRY", "0"]]
  ) {
    const st = await T.status(home, null, (n) => n === k ? v : undefined);
    assertEquals(st.on, false, `${k}=${v}`);
  }
  for (const [k, v] of [["KEYSTAND_TELEMETRY", "1"], ["DO_NOT_TRACK", "0"], ["DO_NOT_TRACK", ""]]) {
    assertEquals(
      (await T.status(home, null, (n) => n === k ? v : undefined)).on,
      true,
      `${k}=${v} doesn't turn it off`,
    );
  }
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ policy: { anonymous_telemetry: false } }));
  for (const [k, v] of [["KEYSTAND_TELEMETRY", "1"], ["DO_NOT_TRACK", "0"]]) {
    assertEquals((await T.status(home, null, (n) => n === k ? v : undefined)).on, false, "env never turns it on");
  }
  assertEquals((await T.status(home, { anonymous_telemetry: true }, noEnv)).on, false, "a project can't turn it on");
  await Deno.writeTextFile(`${home}/config.json`, "{}");
  assertEquals((await T.status(home, { anonymous_telemetry: false }, noEnv)).on, false, "a project turns it off");
  assertEquals((await T.status(home, "broken", noEnv)).on, false, "a broken project file: off");
  await Deno.writeTextFile(`${home}/config.json`, "{nope");
  assertEquals((await T.status(home, null, noEnv)).on, false, "a broken config: off");
  assert(!("anonymous_telemetry" in P.forConfig({}, null, null)));
  assert(!("anonymous_telemetry" in P.strictest({}, null)));
});

// ---------------------------------------------------------------- queue and batch
interface Sent {
  body: string;
}
function capture(): { sent: Sent[]; restore: () => void } {
  const sent: Sent[] = [];
  T.setTransportForTests((body) => {
    sent.push({ body });
    return Promise.resolve();
  });
  return { sent, restore: () => T.setTransportForTests(null) };
}
/** The events sent by `fn`, in order. */
async function sending(fn: () => Promise<unknown>): Promise<S.Event[]> {
  const { sent, restore } = capture();
  try {
    await fn();
  } finally {
    restore();
  }
  return sent.flatMap((x) => JSON.parse(x.body).events as S.Event[]);
}
async function runCmd(home: string, action: string, now: number, code = 0, o: Partial<T.Ctx> = {}, notes = {}) {
  T.begin(action);
  T.note(notes);
  const warns: string[] = [];
  await T.finish(
    { home, version: "2.0.0-phase4", now, env: noEnv, os: "darwin", warn: (s) => warns.push(s), ...o },
    code,
    1500,
  );
  return warns;
}

Deno.test("send: every command sends its own event as it finishes, from the first run, after the notice", async () => {
  const home = await tempHome();
  const log: string[] = [];
  const sent: { body: string; now: boolean }[] = [];
  T.setTransportForTests((body, now) => {
    log.push("sent");
    sent.push({ body, now });
    return Promise.resolve();
  });
  const warn = (s: string) => void log.push(s);
  try {
    T.begin("get");
    T.note({ site: "openai" });
    await T.announce({ home, version: "2.0.0", now: T0, env: noEnv });
    assertEquals(log.length, 0, "announce without a warn stream of its own prints to stderr");
    await T.finish({ home, version: "2.0.0-phase4", now: T0, env: noEnv, os: "darwin", warn }, 0, 1500);
    assertEquals(sent.length, 1, "the first run's event goes out, on the first day");
    assertEquals((await Deno.stat(`${home}/${T.FILE}`)).mode! & 0o777, 0o600);
    await runCmd(home, "list", T0 + 1000);
    await runCmd(home, "doctor", T0 + 2000, 1);
    await runCmd(home, "tour", T0 + DAY + 5);
    const events = sent.map((x) => JSON.parse(x.body).events);
    assertEquals(events.map((e) => e.length), [1, 1, 1, 1], "one event per send, nothing waits");
    assertEquals(events.map((e) => e[0].action), ["get", "list", "doctor", "tour"]);
    assertEquals(events[2][0].outcome, "error");
    assertEquals(events.map((e) => e[0].version), ["2.0.0", "2.0.0", "2.0.0", "2.0.0"], "the release, never a tag");
    assertEquals(events[3][0].ts, "2026-12-08", "the day only");
    for (const e of events) assertEquals(Object.keys(e[0]), [...S.FIELDS], "no id of any kind");
    assertEquals(sent.map((x) => x.now), [false, true, true, false], "the first send of a day is the counted one");
    assertEquals((await T.preview(home, T0)).queued, []);
    assertEquals((await T.preview(home, T0)).last, sent[3].body, "telemetry show has the last one, exactly");
    const st = JSON.parse(await Deno.readTextFile(`${home}/${T.FILE}`));
    assert(!JSON.stringify(sent).includes(String(st.installed)), "the install date is never sent");
  } finally {
    T.setTransportForTests(null);
  }
});

Deno.test("send: the notice is printed before the command runs, and before the first send", async () => {
  const home = await tempHome();
  const log: string[] = [];
  T.setTransportForTests(() => Promise.resolve(void log.push("sent")));
  const warn = (s: string) => void log.push(s);
  try {
    T.begin("get");
    await T.announce({ home, version: "2.0.0", now: T0, env: noEnv, warn });
    assertEquals(log, [T.NOTICE]);
    log.push("the command runs");
    await T.finish({ home, version: "2.0.0", now: T0, env: noEnv, os: "darwin", warn }, 0, 10);
    assertEquals(log, [T.NOTICE, "the command runs", "sent"]);
  } finally {
    T.setTransportForTests(null);
  }
});

Deno.test("send: a failing or hanging transport, or a broken file, never throws or holds the command up", async () => {
  const home = await tempHome();
  try {
    T.setTransportForTests(() => Promise.reject(new Error("offline")));
    await runCmd(home, "list", T0);
    T.setTransportForTests(() => new Promise<void>(() => {}));
    const t0 = performance.now();
    await runCmd(home, "get", T0 + 1);
    assert(performance.now() - t0 < T.SEND_TIMEOUT_MS + 700, "bounded by the timeout");
    assertEquals((await T.preview(home, T0)).queued, [], "never retried");
  } finally {
    T.setTransportForTests(null);
  }
  await Deno.writeTextFile(`${home}/${T.FILE}`, "{not json");
  assertEquals((await sending(() => runCmd(home, "list", T0))).length, 1); // repaired, never thrown
  await T.finish({ home: "/nonexistent/dir/that/is/not/allowed", version: "2.0.0-phase4" }, 0, 1); // no begin: no-op
  T.begin("list");
  await T.finish({ home: "/nonexistent/dir/that/is/not/allowed", version: "2.0.0-phase4", env: noEnv }, 0, 1);
});

Deno.test("send: off means nothing recorded, written or sent (env, setting, project, a broken config)", async () => {
  const { c, home } = await ctx();
  const off: Partial<T.Ctx>[] = [
    { env: (n) => n === "DO_NOT_TRACK" ? "1" : undefined },
    { env: (n) => n === "KEYSTAND_TELEMETRY" ? "0" : undefined },
    { projectPolicy: { anonymous_telemetry: false } },
    { projectPolicy: "broken" },
  ];
  for (const o of off) {
    for (const a of ["get", "revoke", "rotate", "list", "setup", "tour"]) {
      const sent = await sending(async () => {
        T.begin(a);
        const x = { home, version: "2.0.0", now: T0, env: noEnv, os: "darwin", warn: () => {}, ...o };
        await T.announce(x);
        await T.finish(x, 1, 10);
      });
      assertEquals(sent, [], a);
    }
    assert(!(await exists(`${home}/${T.FILE}`)), "no file at all");
  }
  assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "off"], {}, term(false)), 0);
  assertEquals(await sending(() => runCmd(home, "get", T0)), []);
  assert(!(await exists(`${home}/${T.FILE}`)));
  T.begin("serve"); // not an action: nothing recorded even when on
  assert(!T.active());
  for (const a of ["serve", "telemetry", "mcp", "open", "click", "fill"]) {
    assert(!(S.ACTIONS as readonly string[]).includes(a), a);
  }
  for (const a of ["tour", "setup", "init", "consent", "update"]) {
    assert((S.ACTIONS as readonly string[]).includes(a), a);
  }
});

Deno.test("send: what an older version queued goes once, after the day it promised; turning it off drops it", async () => {
  const { c, home } = await ctx();
  const old = () =>
    Deno.writeTextFile(
      `${home}/${T.FILE}`,
      JSON.stringify({ format: 1, installed: T0, lastSent: T0, notified: true, queue: [good({ action: "doctor" })] }),
    );
  await old();
  assertEquals((await sending(() => runCmd(home, "list", T0 + 1000))).map((e) => e.action), ["list"]);
  assertEquals((await T.preview(home, T0)).queued.length, 1);
  assertEquals((await sending(() => runCmd(home, "list", T0 + DAY))).map((e) => e.action), ["doctor", "list"]);
  assertEquals((await T.preview(home, T0)).queued.length, 0);
  await old();
  assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "off"], {}, term(false)), 0);
  assertEquals((await T.preview(home, T0)).queued.length, 0, "turning it off drops what was queued");
});

Deno.test("send: a teardown that removed Keystand's files sends without writing them back", async () => {
  const home = await tempHome();
  assertEquals(await sending(() => runCmd(home, "teardown", T0)), [], "no notice was ever shown: nothing is sent");
  assert(!(await exists(`${home}/${T.FILE}`)));
});

async function exists(p: string) {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
}

Deno.test("first run notice: once, to the warn stream; first_key only on the first delivered mint", async () => {
  const home = await tempHome();
  const { restore } = capture();
  try {
    assertEquals(await runCmd(home, "list", T0), [T.NOTICE]);
    assert(T.NOTICE.includes("keystand telemetry show") && T.NOTICE.includes("settings set anonymous_telemetry off"));
    assertEquals(await runCmd(home, "list", T0 + 1), []);
  } finally {
    restore();
  }
  const mint = {
    schema: "keystand.result/1",
    status: "ok",
    action: "minted",
    site: "openai",
    delivered: [{ store: "keychain", to: "Keychain" }, { store: "env", to: "/Users/me/app/.env" }],
    pending: [],
  };
  const q = await sending(async () => {
    for (let i = 0; i < 2; i++) {
      T.begin("get");
      T.noteResult(mint);
      await T.finish({ home, version: "2.0.0-phase4", now: T0 + 2 + i, env: noEnv, os: "linux" }, 0, 70_000);
    }
  });
  assertEquals(q.map((e) => e.first_key), [true, false]);
  assertEquals([q[0].step, q[0].store, q[0].site, q[0].os, q[0].duration], [
    "mint",
    "keychain",
    "openai",
    "linux",
    ">60s",
  ]);
  assert(!JSON.stringify(q).includes("/Users/me"), "a delivered location never gets in");
});

// ---------------------------------------------------------------- the status page's two fields
Deno.test("status fields: first is the day's first failure of a site, page faults apart; only get/revoke/rotate have it", async () => {
  const home = await tempHome();
  const fail = (action: string, now: number, site: string, kind: string) =>
    runCmd(home, action, now, 1, {}, { site, kind });
  const q = await sending(async () => {
    await fail("get", T0, "openai", "needs-login");
    await fail("get", T0 + 1, "openai", "step-failed"); // the first page fault, after a sign-in failure
    await fail("get", T0 + 2, "openai", "step-failed"); // a retry
    await fail("rotate", T0 + 3, "openai", "selector-miss"); // same site, same day, another command
    await fail("revoke", T0 + 4, "groq", "selector-miss"); // another site
    await runCmd(home, "get", T0 + 5, 0, {}, { site: "openai" }); // a success
    await fail("get", T0 + DAY, "openai", "step-failed"); // the next day
    await fail("check", T0 + DAY + 1, "openai", "step-failed"); // not a status command
  });
  assertEquals(q.map((e) => e.first), [true, true, false, false, true, false, true, null]);
});

Deno.test("status fields: recipe is the official recipe's verified date; never for a user's recipe or a private site", async () => {
  const dir = await tempHome();
  const places = { userRecipes: `${dir}/recipes`, devRecipes: null, feedDir: `${dir}/feed`, bundled: null };
  assertEquals(await T.recipeDate("openai", places), null, "no recipe at all");
  assertEquals(await T.recipeDate("other", places), null);
  assertEquals(await T.recipeDate(null, places), null);
  await Deno.mkdir(places.userRecipes);
  await Deno.copyFile(`${ROOT}/recipes/openai.json`, `${places.userRecipes}/openai.json`);
  assertEquals(await T.recipeDate("openai", places), null, "the person's own recipe wins and gives no date");
  assertEquals(
    await T.recipeDate("openai", { ...places, userRecipes: `${dir}/none`, devRecipes: `${ROOT}/recipes` }),
    null,
  );
  const o = { code: 0, ms: 5, now: T0, version: "1.0.19", os: "macos", browser: "chrome", installed: T0 };
  const notes = (site: string): T.Notes => ({
    site,
    step: null,
    store: null,
    kind: null,
    delivered: false,
    trace: null,
  });
  assertEquals(T.buildEvent("get", notes("openai"), { ...o, recipe: "2026-12-05" }, false)?.recipe, "2026-12-05");
  assertEquals(T.buildEvent("get", notes("acme-admin"), { ...o, recipe: "2026-12-05" }, false)?.recipe, null);
  assertEquals(T.buildEvent("list", notes("openai"), { ...o, recipe: "2026-12-05" }, false)?.recipe, null);
  assertEquals(T.buildEvent("get", notes("openai"), { ...o, recipe: "v2 of my recipe" }, false), null);
});

// ---------------------------------------------------------------- however a command ends
Deno.test("ending: a command that threw or timed out sends its event with the fixed kind", async () => {
  const home = await tempHome();
  const q = await sending(async () => {
    for (const kind of ["exception", "timeout"]) {
      await runCmd(home, "get", T0, 1, {}, { site: "openai", kind });
    }
    await runCmd(home, "setup", T0, 0, {}, { kind: "cancelled" }); // said no to consent: exits 0, still cancelled
  });
  assertEquals(q.map((e) => [e.action, e.outcome, e.kind]), [
    ["get", "error", "exception"],
    ["get", "error", "timeout"],
    ["setup", "needs_human", "cancelled"],
  ]);
  for (const e of q) assert(!S.pageFault(e), "none of these counts against a site");
});

Deno.test("ending: saying no to the consent question is noted as cancelled", async () => {
  const { askConsent } = await import("../../src/cli/consent.ts");
  const { c } = await ctx();
  T.begin("setup");
  assertEquals(await askConsent(c, term(true, "n")), false);
  assertEquals(T.notesForTests()?.kind, "cancelled");
  T.begin("serve");
});

for (const hang of [false, true]) {
  Deno.test({
    name: `ending: Ctrl-C sends the event as cancelled and exits at once${hang ? ", also when the network hangs" : ""}`,
    ignore: Deno.build.os === "windows",
    fn: async () => {
      const home = await tempHome();
      const out = `${home}/sent.txt`;
      const script = `${home}/driver.ts`;
      const src = new URL("../../src/core/", import.meta.url).href;
      await Deno.writeTextFile(
        script,
        `import * as fs from ${JSON.stringify(src + "fs.ts")};
import * as T from ${JSON.stringify(src + "telemetry.ts")};
fs.allow(${JSON.stringify(home)});
T.allowTempHomeForTests(true);
T.setTransportForTests(async (body) => {
  Deno.writeTextFileSync(${JSON.stringify(out)}, body);
  ${hang ? "await new Promise(() => {});" : ""}
});
const ctx = () => Promise.resolve({ home: ${
          JSON.stringify(home)
        }, version: "1.0.19", env: () => undefined, warn: () => {} });
T.begin("get");
T.note({ site: "openai", kind: "step-failed" });
T.watchStop(ctx, Date.now());
console.log("ready");
setInterval(() => {}, 1000); // a get that hangs
`,
      );
      const p = new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", "--config", `${ROOT}/deno.json`, script],
        stdout: "piped",
        stderr: "null",
      }).spawn();
      const reader = p.stdout.getReader();
      await reader.read(); // "ready"
      const t0 = performance.now();
      p.kill("SIGINT");
      const st = await p.status;
      await reader.cancel();
      assertEquals(st.code, 130);
      assert(performance.now() - t0 < 2500, `took ${Math.round(performance.now() - t0)} ms to exit`);
      const [e] = JSON.parse(await Deno.readTextFile(out)).events as S.Event[];
      assertEquals([e.action, e.site, e.outcome, e.kind], ["get", "openai", "error", "cancelled"]);
      assert(!S.pageFault(e), "a cancel doesn't count against the site");
    },
  });
}

// ---------------------------------------------------------------- redaction fuzz
Deno.test("redaction: no secret, path, email or URL can enter an event (fuzzed)", async () => {
  const home = await tempHome();
  const pieces = [
    "sk-proj-",
    "sk_live_",
    "ghp_",
    "hf_",
    "AKIA",
    "xoxb-",
    "/Users/me/",
    "C:\\Users\\",
    "~/.env",
    "me@example.com",
    "https://evil.example/",
    "op://Private/",
    "OPENAI_API_KEY",
    "Bearer ",
    "../",
    " ",
    "\n",
    "\u0000",
  ];
  const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./@:";
  const rnd = (n: number) => Array.from({ length: n }, () => alpha[Math.floor(Math.random() * alpha.length)]).join("");
  const secrets: string[] = [];
  const { sent, restore } = capture();
  for (let i = 0; i < 300; i++) {
    const s = pieces[i % pieces.length] + rnd(8 + (i % 40));
    secrets.push(s);
    T.begin(["check", "import", "sync", "copy"][i % 4]);
    T.note({ site: s, store: s, kind: s, step: s });
    T.noteResult({
      status: "error",
      action: s,
      site: s,
      error: s,
      delivered: [{ store: s, to: s }],
      pending: [{ store: s, kind: s, message: s }],
      errorInfo: { kind: s },
      notes: [s],
    });
    await T.finish({ home, version: "2.0.0-phase4", now: T0 + i, env: noEnv, os: "darwin", warn: () => {} }, 1, 10);
  }
  restore();
  const q: S.Event[] = sent.flatMap((x) => JSON.parse(x.body).events);
  assertEquals(q.length, 300);
  const all = JSON.stringify(sent);
  for (const s of secrets) assert(!all.includes(s), "a fuzzed value got into the batch");
  for (const e of q) {
    assertEquals(S.eventProblem(e), null);
    assert(e.site === null || e.site === "other");
    assert(e.store === null && e.step === null && e.kind === "other" && e.recipe === null);
  }
  for (const e of q) {
    for (const [k, v] of Object.entries(e)) {
      if (k !== "ts" && typeof v === "string") assert(/^[a-z0-9_<>+.-]*$/.test(v), `${k} holds only plain words`);
    }
  }
});

// ---------------------------------------------------------------- run details (page kinds, route, stop, times, counts)
Deno.test("run details: the lists match the extension's and the sign-in routine's; times bucket as documented", async () => {
  const src = await Deno.readTextFile(`${ROOT}/extension/trace.js`);
  const m = src.match(/const TRACE_PAGES = \[([^\]]*)\]/);
  assert(m, "TRACE_PAGES in extension/trace.js");
  assertEquals(JSON.parse(`[${m![1].trim().replace(/,$/, "")}]`), [...S.PAGE_KINDS]);
  const { REASONS } = await import("../../src/core/signin.ts");
  assertEquals([...S.STOPS], REASONS);
  const b = (ms: number) => S.timeBucket(ms);
  assertEquals([b(0), b(999), b(1000), b(2999), b(3000), b(9999), b(10_000), b(29_999), b(30_000), b(120_000)], [
    "<1s",
    "<1s",
    "1-3s",
    "1-3s",
    "3-10s",
    "3-10s",
    "10-30s",
    "10-30s",
    "30-120s",
    "30-120s",
  ]);
  assertEquals(b(120_001), ">120s");
  for (const x of [-1, NaN, Infinity, "5", null, undefined]) assertEquals(S.timeBucket(x), null);
});

Deno.test("run details: cleanTrace keeps only listed words, buckets the times, caps the counts", () => {
  const t = S.cleanTrace({
    pages: ["login", "login", "https://evil.example/", "provider-chooser", "me@example.com", "signed-in", 7, null],
    route: "sso-google",
    stop: "captcha",
    signin_ms: 4200,
    mail_ms: 61_000,
    human_ms: 500_000,
    steps: 99,
    retries: 3.7,
    url: "https://evil.example/",
    title: "Sign in",
  })!;
  assertEquals(t, {
    pages: ["login", "provider-chooser", "signed-in"],
    route: "sso-google",
    stop: "captcha",
    t_signin: "3-10s",
    t_mail: "30-120s",
    t_human: ">120s",
    steps: S.MAX_STEPS,
    retries: 3,
    account: "signed_in",
  });
  assertEquals(S.cleanTrace({ pages: Array(50).fill(["login", "keys-page"]).flat() })!.pages.length, S.MAX_PAGES);
  assertEquals(S.cleanTrace({ route: "sso", stop: "Captcha", steps: -2, retries: "4", signin_ms: "4200" }), {
    pages: [],
    route: null,
    stop: null,
    t_signin: null,
    t_mail: null,
    t_human: null,
    steps: null,
    retries: null,
    account: null,
  });
  for (const x of [null, "login", ["login"], 4]) assertEquals(S.cleanTrace(x), null);
  // what the helper already cleaned passes through unchanged (the CLI checks it again)
  assertEquals(S.cleanTrace(t), t);
});

Deno.test("run details (fuzzed): a value outside a list is dropped; no string field accepts free text", async () => {
  const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./@:<> ";
  const rnd = (n: number) => Array.from({ length: n }, () => alpha[Math.floor(Math.random() * alpha.length)]).join("");
  const free = ["https://evil.example/login?x=1", "me@example.com", "sk-proj-" + "a".repeat(24), "/Users/me/.env"];
  // Every allowlisted value any field takes: a random string that happens to be one (e.g. "0", an install_age
  // bucket) is a valid value, not free text, so it is left out of the fuzz. Same for the version/day grammars.
  const known: string[] = [
    ...S.PAGE_KINDS,
    ...S.ROUTES,
    ...S.STOPS,
    ...S.TIMES,
    ...S.ACTIONS,
    ...S.STEPS,
    ...S.OUTCOMES,
    ...S.KINDS,
    ...S.STORES,
    ...S.DURATIONS,
    ...S.OSES,
    ...S.BROWSERS,
    ...S.INSTALL_AGES,
  ];
  // every single character too, so a one-character list value missing from `known` fails every run, not 1 in 8
  const strs = [...free, ...alpha, ...Array.from({ length: 300 }, (_, i) => rnd(1 + (i % 30)))]
    .filter((x) => !known.includes(x) && !S.VERSION_RE.test(x) && !S.DAY_RE.test(x));
  // every string field of an event refuses free text (site takes the slug grammar, so only non-slugs there)
  const g = good() as unknown as Record<string, unknown>;
  const stringFields = S.FIELDS.filter((f) => typeof g[f] === "string" || f === "pages" || g[f] === null);
  for (const v of strs) {
    for (const f of stringFields) {
      if (f === "site" && S.siteOk(v)) continue;
      const val = f === "pages" ? [v] : v;
      assert(S.eventProblem({ ...g, [f]: val }) !== null, `${f} took ${JSON.stringify(v)}`);
    }
    // the extension's trace: dropped, never passed on
    const t = S.cleanTrace({ pages: [v, "login"], route: v, stop: v, t_signin: v, t_mail: v, t_human: v });
    assertEquals(t!.pages, ["login"]);
    assertEquals([t!.route, t!.stop, t!.t_signin, t!.t_mail, t!.t_human], [null, null, null, null, null]);
    // the Worker: a run detail outside its list is dropped (set empty), an unknown field is dropped
    const w = S.cleanEvent({
      ...good(),
      pages: ["login", v],
      route: v,
      stop: v,
      t_run: v,
      t_signin: v,
      t_mail: v,
      t_human: v,
      steps: v,
      retries: v,
      [`x_${v}`]: v,
    }) as Record<string, unknown>;
    assertEquals(S.eventProblem(w), null);
    assertEquals(Object.keys(w).sort(), [...S.FIELDS].sort());
    const vals = Object.values(w).flatMap((x) => Array.isArray(x) ? x : [x]);
    assert(!vals.includes(v), `${JSON.stringify(v)} survived the Worker's first pass`);
  }
  // and through the CLI: note() -> the queued event
  const home = await tempHome();
  const fz = capture();
  for (let i = 0; i < 40; i++) {
    T.begin("signin");
    T.note({
      trace: { pages: [strs[i], "captcha"], route: strs[i], stop: strs[i], signin_ms: strs[i], steps: strs[i] },
    });
    await T.finish({ home, version: "2.0.0-phase4", now: T0 + i, env: noEnv, os: "darwin", warn: () => {} }, 2, 10);
  }
  fz.restore();
  const events: S.Event[] = fz.sent.flatMap((x) => JSON.parse(x.body).events);
  assertEquals(events.length, 40);
  const sent = events.flatMap((e) => Object.values(e).flatMap((x) => Array.isArray(x) ? x : [x]));
  for (let i = 0; i < 40; i++) assert(!sent.includes(strs[i]), strs[i]);
  for (const e of events) {
    assertEquals([e.pages, e.route, e.stop, e.t_signin, e.steps], [["captcha"], null, null, null, null]);
  }
});

Deno.test("run details: a get's trace goes into its event; old queued events and old clients read as empty", async () => {
  const home = await tempHome();
  const rd = capture();
  T.begin("signin");
  T.note({ site: "openai" });
  T.note({
    trace: {
      pages: ["login", "provider-chooser", "popup-opened", "signed-in", "keys-page", "key-revealed"],
      route: "sso-github",
      stop: null,
      signin_ms: 12_000,
      mail_ms: null,
      human_ms: 0,
      steps: 11,
      retries: 1,
    },
  });
  T.noteResult({ status: "ok", action: "minted", site: "openai", delivered: [{ store: "env" }] });
  await T.finish({ home, version: "2.0.0-phase4", now: T0, env: noEnv, os: "darwin", warn: () => {} }, 0, 45_000);
  const e = JSON.parse(rd.sent[0].body).events[0] as S.Event;
  assertEquals(
    [e.pages, e.route, e.stop, e.t_run, e.t_signin, e.t_mail, e.t_human, e.steps, e.retries, e.duration],
    [
      ["login", "provider-chooser", "popup-opened", "signed-in", "keys-page", "key-revealed"],
      "sso-github",
      null,
      "30-120s",
      "10-30s",
      null,
      "<1s",
      11,
      1,
      "10-60s",
    ],
  );
  // a command with no browser job: empty run details, its own time only
  T.begin("list");
  await T.finish({ home, version: "2.0.0-phase4", now: T0, env: noEnv, os: "darwin", warn: () => {} }, 0, 200);
  rd.restore();
  const l = JSON.parse(rd.sent[1].body).events[0] as S.Event;
  assertEquals([l.pages, l.route, l.stop, l.t_run, l.t_signin, l.steps], [[], null, null, "<1s", null, null]);
  // an event an older version queued (no run details) is kept, read as empty
  const f = `${home}/${T.FILE}`;
  const st = JSON.parse(await Deno.readTextFile(f));
  const old: Record<string, unknown> = { ...e };
  for (const k of S.RUN_FIELDS) delete old[k];
  st.queue = [old];
  await Deno.writeTextFile(f, JSON.stringify(st));
  const q = (await T.preview(home, T0)).queued;
  assertEquals(q.length, 1);
  assertEquals([q[0].pages, q[0].route, q[0].t_run], [[], null, null]);
  // the Worker takes an older client's event the same way
  const db = new FakeDb();
  const r = await W.handle(post(JSON.stringify({ schema: S.SCHEMA, events: [old] })), { DB: db }, T0);
  assertEquals(r.status, 204);
  // (the last three: this event was queued with an account word and test, which are kept)
  assertEquals(db.rows[0].args.slice(15), [
    ...Array(10).fill(null),
    "signed_in",
    0,
    null, // recipe
    null, // first: not a get, revoke or rotate
    null, // no arrival hour
  ]);
});

Deno.test("run details: the CLI takes the trace off the helper's answer before printing", async () => {
  const { noteTrace } = await import("../../src/cli/phase4.ts");
  T.begin("signin");
  const body: Record<string, unknown> = {
    status: "ok",
    trace: { pages: ["keys-page", "revoke-dialog"], route: null, stop: null, steps: 3, retries: 0 },
  };
  noteTrace(body);
  assert(!("trace" in body), "never printed");
  const home = await tempHome();
  const [e] = await sending(() =>
    T.finish({ home, version: "2.0.0-phase4", now: T0, env: noEnv, os: "darwin", warn: () => {} }, 0, 5000)
  );
  assertEquals([e.pages, e.steps, e.t_run], [["keys-page", "revoke-dialog"], 3, "3-10s"]);
  // the helper puts it on the answer's top level only after checking it
  const { withTrace } = await import("../../src/helper/phase4.ts");
  const [, out] = withTrace([200, { ok: true }], { pages: ["login", "https://x.example/"], route: "sso", steps: 2 });
  assertEquals((out as Record<string, unknown>).trace, {
    pages: ["login"],
    route: null,
    stop: null,
    t_signin: null,
    t_mail: null,
    t_human: null,
    steps: 2,
    retries: null,
    account: null,
  });
});

// ---------------------------------------------------------------- the CLI: notice on stderr, --json stdout clean
/** The CLI from source in `home`, through a driver that lets telemetry run in a temp home and catches each batch in
 * `<home>/sent.jsonl` instead of the network (a plain CLI in a temp home records and sends nothing: see below). */
async function cliCatching(args: string[], home: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const src = new URL("../../src/", import.meta.url).href;
  const driver = `${home}/driver.ts`;
  await Deno.writeTextFile(
    driver,
    `import * as T from ${JSON.stringify(src + "core/telemetry.ts")};
import { main } from ${JSON.stringify(src + "cli/main.ts")};
T.allowTempHomeForTests(true);
T.setTransportForTests(async (body) => Deno.writeTextFileSync(${
      JSON.stringify(`${home}/sent.jsonl`)
    }, body + "\\n", { append: true }));
Deno.exit(await main(Deno.args));
`,
  );
  const env: Record<string, string> = {
    HOME: home,
    PATH: Deno.env.get("PATH") ?? "",
    KEYSTAND_DEV: "1",
    NO_COLOR: "1",
  };
  if (Deno.env.get("TMPDIR")) env.TMPDIR = Deno.env.get("TMPDIR")!;
  const o = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "--quiet", "--config", `${ROOT}/deno.json`, driver, ...args],
    cwd: ROOT,
    env,
    clearEnv: true,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const d = new TextDecoder();
  return { code: o.code, stdout: d.decode(o.stdout), stderr: d.decode(o.stderr) };
}

// ---------------------------------------------------------------- the CLI: notice on stderr, --json stdout clean
Deno.test("cli: the notice goes to stderr once; --json stdout stays JSON; telemetry show prints the exact event", async () => {
  const home = await tempHome();
  await Deno.mkdir(`${home}/.keystand`);
  const r1 = await cliCatching(["list", "--json"], home);
  assertEquals(r1.code, 0, r1.stderr);
  JSON.parse(r1.stdout);
  assert(r1.stderr.includes(T.NOTICE), r1.stderr);
  assert(!r1.stdout.includes("anonymous"));
  const r2 = await cliCatching(["list", "--json"], home);
  assert(!r2.stderr.includes(T.NOTICE), "only once");
  const sent = (await Deno.readTextFile(`${home}/sent.jsonl`)).trim().split("\n");
  assertEquals(sent.length, 2, "one batch per command, to the test's transport");
  const show = await cliCatching(["telemetry", "show", "--json"], home);
  const d = JSON.parse(show.stdout);
  assertEquals(d.queued, []);
  assertEquals(d.last, sent[1], "show prints exactly what was sent");
  assertEquals(S.batchProblem(JSON.parse(d.last)), null);
  assertEquals(Object.keys(JSON.parse(d.last).events[0]), [...S.FIELDS], "every field that is sent, in order");
  const plain = await cliCatching(["telemetry", "show"], home);
  assert(plain.stdout.includes(d.last), "the exact JSON");
  const st = await tsCli(["telemetry", "status"], home, ROOT, { env: { DO_NOT_TRACK: "1" } });
  assert(st.stdout.includes("off: DO_NOT_TRACK=1 is set"), st.stdout);
  const quiet = await tempHome();
  await Deno.mkdir(`${quiet}/.keystand`);
  const r3 = await tsCli(["list", "--json"], quiet, ROOT); // the harness default: DO_NOT_TRACK=1
  assert(!r3.stderr.includes(T.NOTICE));
  assert(!(await exists(`${quiet}/.keystand/${T.FILE}`)));
});

Deno.test("cli: in a home under the temp folder telemetry is off with no env var: nothing recorded, written or sent", async () => {
  const home = await tempHome();
  await Deno.mkdir(`${home}/.keystand`);
  const env = { DO_NOT_TRACK: "" }; // no env off switch at all: the temp folder alone turns it off
  const r = await tsCli(["list", "--json"], home, ROOT, { env });
  assertEquals(r.code, 0, r.stderr);
  assert(!r.stderr.includes(T.NOTICE), r.stderr);
  assert(!(await exists(`${home}/.keystand/${T.FILE}`)), "nothing recorded");
  const st = await tsCli(["telemetry", "status", "--json"], home, ROOT, { env });
  const j = JSON.parse(st.stdout);
  assertEquals(j.on, false);
  assert(j.why.includes("temp folder"), j.why);
});

Deno.test("temp homes: which folders count; off there unless a test allows it, and then never the real network", async () => {
  for (
    const p of [
      "/tmp/x/.keystand",
      "/private/tmp/x",
      "/var/folders/ab/cd/T/keyrack-deno-test-home-1/.keystand",
      "/private/var/folders/ab/cd/T/h/.keystand",
      "/var/tmp/h",
      "/dev/shm/h",
      "/tmp",
      "C:\\Users\\ann\\AppData\\Local\\Temp\\keystand-x\\.keystand",
      "c:/windows/temp/h",
    ]
  ) assert(T.inTempDir(p), p);
  for (
    const p of [
      "/Users/ann/.keystand",
      "/home/ann/.keystand",
      "/tmpx/.keystand",
      "/Users/ann/tmp/.keystand",
      "/srv/var/folders/x",
      "C:\\Users\\ann\\.keystand",
      "C:\\Users\\ann\\AppData\\Local\\TempStuff\\.keystand",
      "",
    ]
  ) assert(!T.inTempDir(p), p);
  const home = await tempHome();
  T.allowTempHomeForTests(false);
  try {
    const st = await T.status(home, null, noEnv);
    assertEquals(st.on, false);
    assert(st.why.includes("temp folder"), st.why);
    const warns: string[] = [];
    const sent = await sending(() => runCmd(home, "list", T0, 0, { warn: (s) => warns.push(s) }));
    assertEquals(sent, [], "nothing sent");
    assertEquals(warns, [], "no notice");
    assert(!(await exists(`${home}/${T.FILE}`)), "nothing written");
  } finally {
    T.allowTempHomeForTests(true);
  }
  // allowed (this file): with no transport of the test's own, the batch goes nowhere, never to the real endpoint
  const real = globalThis.fetch;
  const hits: string[] = [];
  globalThis.fetch = (i: RequestInfo | URL) => {
    hits.push(String(i));
    return Promise.resolve(new Response(null, { status: 204 }));
  };
  try {
    T.setTransportForTests(null);
    await runCmd(home, "list", T0);
    assert(await exists(`${home}/${T.FILE}`), "recorded");
    assertEquals(hits, [], "no request to the real endpoint");
  } finally {
    globalThis.fetch = real;
  }
});

// ---------------------------------------------------------------- the Worker (pure)
class FakeDb implements W.D1 {
  rows: { sql: string; args: unknown[] }[] = [];
  prepare(sql: string): W.D1Stmt {
    const st = {
      sql,
      args: [] as unknown[],
      bind(...v: unknown[]) {
        return { ...st, args: v, bind: st.bind } as unknown as W.D1Stmt;
      },
    };
    return st as unknown as W.D1Stmt;
  }
  batch(stmts: W.D1Stmt[]): Promise<unknown> {
    for (const s of stmts) this.rows.push(s as unknown as { sql: string; args: unknown[] });
    return Promise.resolve([]);
  }
}
const post = (body: string, headers: Record<string, string> = {}, path = "/v1/events", method = "POST") =>
  new Request(`https://telemetry.keystand.dev${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: method === "GET" ? undefined : body,
  });

Deno.test("worker: valid batch -> 204 and rows; anything bad -> refused whole; other paths 404; caps", async () => {
  const db = new FakeDb();
  const env = { DB: db };
  const batch = { schema: S.SCHEMA, events: [good(), good({ action: "doctor", site: null, store: null, step: null })] };
  const r = await W.handle(post(JSON.stringify(batch)), env, T0);
  assertEquals(r.status, 204);
  assertEquals(db.rows.length, 3);
  assertEquals(db.rows[0].args[1], "2026-12-07");
  assertEquals(db.rows[0].args.length, 30);
  assert(db.rows[0].sql.startsWith("INSERT INTO events (id, received_day, ts,"));
  assert(!/\brun\b/.test(db.rows[0].sql), "no run column");
  assertEquals(db.rows[0].args.slice(15, 24), [
    "login,provider-chooser,signed-in,keys-page,create-dialog,key-revealed",
    "sso-google",
    null,
    "10-30s",
    "3-10s",
    null,
    null,
    9,
    0,
  ]);
  assert(db.rows[2].sql.startsWith("INSERT INTO batches"));
  assertEquals(db.rows[2].args.slice(1), ["2026-12-07", "2.0.0", "macos", "1-7", 2, 0]);
  // the batch row's `test` is its last event's own flag (no new field on the wire); an older client's batch: NULL
  for (const [t, want] of [[true, 1], [false, 0], [null, null]] as const) {
    const d2 = new FakeDb();
    const b2 = { schema: S.SCHEMA, events: [good({ test: !t }), good({ test: t })] };
    assertEquals((await W.handle(post(JSON.stringify(b2)), { DB: d2 }, T0)).status, 204);
    assertEquals(d2.rows[2].args.at(-1), want, `test=${t}`);
  }
  const legacy: Record<string, unknown> = { ...good() };
  delete legacy.test;
  const d3 = new FakeDb();
  assertEquals(
    (await W.handle(post(JSON.stringify({ schema: S.SCHEMA, events: [legacy] })), { DB: d3 }, T0)).status,
    204,
  );
  assertEquals(d3.rows[1].args.at(-1), null, "a batch without the flag is accepted, its row's test NULL");
  const ids = db.rows.map((x) => x.args[0] as number);
  assert(ids.every((i) => Number.isSafeInteger(i) && i > 0), "random positive row ids");
  assertEquals(new Set(ids).size, ids.length);
  // unknown fields (in an event or the batch) and run details outside their lists are dropped, never stored
  const extra = await W.handle(
    post(JSON.stringify({
      ...batch,
      extra: 1,
      events: [{ ...good(), ip: "1.2.3.4", pages: ["login", "https://evil.example/"], stop: "free text" }],
    })),
    env,
    T0,
  );
  assertEquals(extra.status, 204);
  const row = db.rows[db.rows.length - 2].args;
  assert(!JSON.stringify(row).includes("1.2.3.4") && !JSON.stringify(row).includes("evil"));
  assertEquals([row[15], row[17]], ["login", null]);
  const n = db.rows.length;
  for (
    const bad of [
      { ...batch, events: [good({ site: "me@example.com" })] },
      { ...batch, events: [good({ action: "get --to op" })] },
      { ...batch, events: Array(S.MAX_EVENTS + 1).fill(good()) },
      { schema: S.SCHEMA, events: [] },
    ]
  ) {
    assertEquals((await W.handle(post(JSON.stringify(bad)), env, T0)).status, 400);
  }
  assertEquals((await W.handle(post("{nope"), env, T0)).status, 400);
  assertEquals((await W.handle(post(JSON.stringify(batch), { "content-type": "text/plain" }), env, T0)).status, 415);
  assertEquals((await W.handle(post("x".repeat(S.MAX_BODY + 1)), env, T0)).status, 413);
  assertEquals((await W.handle(post("", {}, "/", "GET"), env, T0)).status, 404);
  assertEquals((await W.handle(post("", {}, "/v1/events", "GET"), env, T0)).status, 404);
  assertEquals((await W.handle(post(JSON.stringify(batch), {}, "/v1/other"), env, T0)).status, 404);
  assertEquals(db.rows.length, n, "nothing inserted for a refused batch");
  const cl = W.cleanupStatements(db, T0) as unknown as { sql: string; args: unknown[] }[];
  assertEquals(cl.slice(0, 2).map((s) => s.args[0]), ["2026-06-10", "2026-06-10"]);
  assert(cl.slice(0, 2).every((s) => s.sql.startsWith("DELETE FROM")));
});

/** Every source file of the Worker, joined. */
async function workerSource(): Promise<string> {
  const dir = `${ROOT}/telemetry/worker/src`;
  const out: string[] = [];
  for (const f of Deno.readDirSync(dir)) if (f.isFile) out.push(await Deno.readTextFile(`${dir}/${f.name}`));
  return out.join("\n");
}

Deno.test("worker: the entry point exports the handlers only (the Workers runtime refuses any other export)", async () => {
  const src = await Deno.readTextFile(`${ROOT}/telemetry/worker/src/index.ts`);
  const exports = src.split("\n").filter((l) => /^export\b/.test(l));
  assertEquals(exports, ["export default worker;"]);
  const toml = await Deno.readTextFile(`${ROOT}/telemetry/worker/wrangler.toml`);
  assert(toml.includes('main = "src/index.ts"'));
  assertEquals(typeof W.worker.fetch, "function");
  assertEquals(typeof W.worker.scheduled, "function");
});

Deno.test("worker: never reads the IP or other headers", async () => {
  const src = await workerSource();
  const headers = [...new Set([...src.matchAll(/headers\.get\("([^"]+)"\)/g)].map((m) => m[1].toLowerCase()))].sort();
  assertEquals(headers, ["content-length", "content-type"]);
  assert(!/cf-connecting-ip|x-forwarded-for|request\.cf|req\.cf/i.test(src));
  const toml = await Deno.readTextFile(`${ROOT}/telemetry/worker/wrangler.toml`);
  assert(
    toml.includes('database_id = "00000000-0000-0000-0000-000000000000"'),
    "the committed config holds no real id",
  );
  assert(!/account_id/.test(toml.replace(/^#.*$/gm, "")), "no account id committed");
});

// ---------------------------------------------------------------- anonymous in fact (2026-12-08)
Deno.test("anonymity: a private recipe's site goes out as other; official and verified-feed sites by name", async () => {
  const home = await tempHome();
  const q = await sending(async () => {
    for (const site of ["acme-admin", "openai", "newsite"]) {
      T.begin("check");
      T.note({ site });
      await T.finish({ home, version: "2.0.0-phase4", now: T0, env: noEnv, os: "darwin", warn: () => {} }, 0, 10);
    }
  });
  assertEquals(q.map((e) => e.site), ["other", "openai", "other"]);
  // a site the verified feed added (not yet in this binary's registry) is official too
  const h2 = await tempHome();
  T.begin("check");
  T.note({ site: "newsite" });
  const official = new Set([...S.OFFICIAL_SITES, "newsite"]);
  const q2 = await sending(() =>
    T.finish({ home: h2, version: "2.0.0", now: T0, env: noEnv, os: "darwin", official, warn: () => {} }, 0, 10)
  );
  assertEquals(q2.map((e) => e.site), ["newsite"]);
  // no places: the registry alone (the user's own recipes never count)
  assertEquals(await T.officialSites(null), S.OFFICIAL_SITES);
  // an event an older version queued with a private site, an hour, a tagged version and a run id is cleaned on load
  const f = `${home}/${T.FILE}`;
  const st = JSON.parse(await Deno.readTextFile(f));
  st.queue = [{
    ...good({ site: "acme-admin" }),
    ts: "2026-12-07T13:00:00Z",
    version: "2.0.0-phase4",
    run: "ab".repeat(8),
  }];
  await Deno.writeTextFile(f, JSON.stringify(st));
  const [e] = (await T.preview(home, T0)).queued;
  assertEquals([e.site, e.ts, e.version, "run" in e], ["other", "2026-12-07", "2.0.0", false]);
});

Deno.test("anonymity: two installs' events for the same thing are byte-identical (no id, no finer time)", async () => {
  const one = async () => {
    const home = await tempHome();
    T.begin("copy");
    T.noteResult({ status: "ok", action: "minted", site: "openai", delivered: [{ store: "op" }] });
    const { sent, restore } = capture();
    try {
      await T.finish(
        {
          home,
          version: "2.0.0-rc.1",
          now: T0 + Math.floor(Math.random() * 3_600_000),
          env: noEnv,
          os: "darwin",
          warn: () => {},
        },
        0,
        4000,
      );
    } finally {
      restore();
    }
    return sent[0].body;
  };
  const a = await one(), b = await one();
  assertEquals(a, b);
  assert(!/"(run|id|install|user|machine|batch)"/.test(a!), a!);
});

Deno.test("anonymity: the Worker stores an older client's batch with only today's fields", async () => {
  const db = new FakeDb();
  const old = {
    ...good({ site: "acme-admin" }),
    ts: "2026-12-07T13:00:00Z",
    version: "2.0.0-phase4",
    run: "0123456789abcdef",
  };
  const r = await W.handle(post(JSON.stringify({ schema: S.SCHEMA, batch: "x", events: [old] })), { DB: db }, T0);
  assertEquals(r.status, 204);
  const row = db.rows[0].args;
  assertEquals(row.slice(1, 11), [
    "2026-12-07",
    "2026-12-07",
    "get",
    "mint",
    "ok",
    null,
    "other",
    "env",
    "<10s",
    "2.0.0",
  ]);
  assert(!JSON.stringify(db.rows).includes("0123456789abcdef"), "the run id is never stored");
  assert(!JSON.stringify(db.rows).includes("acme"), "a private site name is never stored");
  // row ids: random, not in arrival order
  const ids = Array.from({ length: 200 }, () => W.randomId());
  assert(ids.every((i) => Number.isSafeInteger(i) && i > 0));
  assertEquals(new Set(ids).size, ids.length);
  assert(ids.some((x, i) => i > 0 && x < ids[i - 1]), "not increasing");
});

Deno.test("anonymity: the Worker never logs; the CLI's request carries no version; migration 0003 is right", async () => {
  const src = await workerSource();
  const code = src.replace(/^\s*\/\/.*$/gm, "");
  assert(!/console\.|analytics_engine|writeDataPoint|\.cf\b|user-agent/i.test(code));
  const toml = await Deno.readTextFile(`${ROOT}/telemetry/worker/wrangler.toml`);
  const top = toml.slice(0, toml.indexOf("\n["));
  assert(/^logpush = false$/m.test(top), "logpush off, at the top level");
  assert(/\[observability\]\nenabled = false/.test(toml));
  assert(!/analytics_engine|tail_consumers/.test(toml.replace(/^#.*$/gm, "")));
  const cli = await Deno.readTextFile(`${ROOT}/src/core/telemetry.ts`);
  assert(cli.includes(`"user-agent": "keystand" }`), "the user agent names no version");
  assert(cli.includes('fetch(S.ENDPOINT + (now ? S.NOW_SUFFIX : ""), {'), "the only two addresses");
  const m = await Deno.readTextFile(`${ROOT}/telemetry/worker/migrations/0003_anonymous.sql`);
  assert(m.includes("ALTER TABLE events DROP COLUMN run;"));
  const listed = [...m.slice(m.indexOf("NOT IN (")).matchAll(/'([a-z0-9-]+)'/g)].map((x) => x[1]);
  assert(listed.length > 50 && listed.every((x) => S.OFFICIAL_SITES.has(x)), "0003's site list is the registry's");
});

Deno.test("get health: kind is never empty on a stopped get, revoke or rotate; step and account only where they belong", () => {
  const o = { code: 2, ms: 5, now: T0, version: "1.0.17", os: "macos", browser: "chrome", installed: T0 };
  const notes = (res: unknown, action = "get", trace: unknown = null): T.Notes => {
    T.begin(action);
    const n: T.Notes = { site: null, step: null, store: null, kind: null, delivered: false, trace: null };
    T.note({ trace });
    T.noteResult(res);
    return Object.assign(n, T.notesForTests());
  };
  const cases: [string, unknown, string][] = [
    ["get", { status: "needs_human", action: "label_taken" }, "label-taken"],
    ["get", { status: "needs_human", action: "store_not_ready", reason: "locked" }, "locked"],
    ["get", { status: "needs_human", action: "mint_needed" }, "mint-needed"],
    ["revoke", { status: "needs_human", action: "refused", reason: "needs_confirmation" }, "needs-confirmation"],
    ["revoke", { status: "error", reason: "not_confirmed" }, "not-confirmed"],
    [
      "revoke",
      { status: "error", reason: "site_failed", errorInfo: { kind: "selector-miss", step: 3 } },
      "selector-miss",
    ],
    ["rotate", { status: "needs_human", reason: "locked_store" }, "locked"],
    ["rotate", { status: "error", error: "something went wrong at https://x" }, "other"],
  ];
  for (const [action, res, kind] of cases) {
    assertEquals(T.buildEvent(action, notes(res, action), o, false)?.kind, kind, JSON.stringify(res));
  }
  assertEquals(T.buildEvent("get", notes(null), { ...o, code: 1 }, false)?.kind, "other");
  assertEquals(T.buildEvent("get", notes(null), { ...o, code: 0 }, false)?.kind, null);
  assertEquals(T.buildEvent("list", notes(null, "list"), o, false)?.kind, null);
  const failed = { status: "error", errorInfo: { kind: "step-failed", step: 99 } };
  assertEquals(T.buildEvent("get", notes(failed), o, false)?.failed_step, S.MAX_STEPS);
  assertEquals(T.buildEvent("get", notes(failed), { ...o, code: 3 }, false)?.failed_step, null);
  for (const bad of [null, -1, 1.5, "3", "https://x"]) {
    const n = notes({ status: "error", errorInfo: { kind: "step-failed", step: bad } });
    assertEquals(T.buildEvent("get", n, o, false)?.failed_step, null);
  }
  const t = { account: "signed_up" };
  assertEquals(T.buildEvent("get", notes(failed, "get", t), o, false)?.account, "signed_up");
  assertEquals(T.buildEvent("signin", notes(null, "signin", t), o, false)?.account, "signed_up");
  assertEquals(T.buildEvent("revoke", notes(null, "revoke", t), o, false)?.account, null);
});

Deno.test("get health: the account word comes from the runner or the page kinds, nothing else", () => {
  const of = (raw: unknown) => S.cleanTrace(raw)?.account;
  assertEquals(of({ account: "already_in" }), "already_in");
  assertEquals(of({ account: "me@example.com" }), null);
  assertEquals(of({ pages: ["login", "provider-chooser", "signed-in", "keys-page"] }), "signed_in");
  assertEquals(of({ pages: ["signup", "signed-in"] }), "signed_up");
  assertEquals(of({ pages: ["login", "provider-consent", "signed-in"] }), "signed_up");
  assertEquals(of({ pages: ["keys-page", "create-dialog"] }), "already_in");
  assertEquals(of({ pages: ["login", "captcha"] }), null);
  assertEquals(of({ pages: [] }), null);
  assertEquals(["session", "signed_up", "signed_in", "unknown", "x"].map(S.accountWord), [
    "already_in",
    "signed_up",
    "signed_in",
    null,
    null,
  ]);
});

Deno.test("get health: test is true only while the dev test log file exists", async () => {
  const home = await tempHome();
  const official = S.OFFICIAL_SITES;
  const run = async () => {
    const [e] = await sending(async () => {
      T.begin("list");
      await T.finish({ home, version: "1.0.17", now: T0, env: noEnv, os: "darwin", official, warn: () => {} }, 0, 5);
    });
    return e.test;
  };
  assertEquals(await run(), false);
  await Deno.writeTextFile(`${home}/devlog.jsonl`, "");
  assertEquals(await run(), true);
  await Deno.remove(`${home}/devlog.jsonl`);
  assertEquals(await run(), false);
});

Deno.test("get health: the Worker stores an older client's event with the three new fields empty, and cleans bad ones", async () => {
  const db = new FakeDb();
  const old = { ...good() } as Record<string, unknown>;
  for (const f of S.LATE_FIELDS) delete old[f];
  const bad = { ...good(), failed_step: "at https://x", account: "me@example.com", test: "yes" };
  const now = good({ outcome: "error", kind: "step-failed", failed_step: 4, account: "already_in", test: true });
  const r = await W.handle(post(JSON.stringify({ schema: S.SCHEMA, events: [old, bad, now] })), { DB: db }, T0);
  assertEquals(r.status, 204);
  assertEquals(db.rows.slice(0, 3).map((x) => x.args.slice(-6, -3)), [
    [null, null, null],
    [null, null, null],
    [4, "already_in", 1],
  ]);
  assert(W.INSERT_EVENT.includes("failed_step, account, test, recipe, first, received_hour)"));
  const m = await Deno.readTextFile(`${ROOT}/telemetry/worker/migrations/0004_get_health.sql`) +
    await Deno.readTextFile(`${ROOT}/telemetry/worker/migrations/0005_status.sql`);
  for (const f of S.LATE_FIELDS) assert(m.includes(`ALTER TABLE events ADD COLUMN ${f} `), f);
});

Deno.test("anonymity: the docs and the privacy policy list exactly the fields sent", async () => {
  const doc = await Deno.readTextFile(`${ROOT}/docs/telemetry.md`);
  const table = doc.slice(doc.indexOf("## What is sent"), doc.indexOf("The run details ("));
  const rows = [...table.matchAll(/^\| `([a-z_]+)` +\|/gm)].map((m) => m[1]);
  assertEquals(rows, [...S.FIELDS]);
  const ex = doc.slice(doc.indexOf("```json\n") + 8);
  const b = JSON.parse(ex.slice(0, ex.indexOf("\n```")));
  assertEquals(S.batchProblem(b), null, "the documented example is a valid batch");
  for (const e of b.events) assertEquals(Object.keys(e), [...S.FIELDS]);
  for (const f of ["legal/privacy.md", "extension/privacy.html"]) {
    const t = await Deno.readTextFile(`${ROOT}/${f}`);
    const s4 = t.slice(t.indexOf("### Anonymous usage events"), t.indexOf("5. When you choose")).replace(/\s+/g, " ");
    assert(s4.includes("the day it ran (UTC)") && s4.includes("finer than the day"), f);
    assert(!/random id|the hour it ran|finer than the hour/.test(s4), `${f} no longer mentions a run id or the hour`);
    assert(s4.includes("`other`") || s4.includes("<code>other</code>"), `${f}: a private site is other`);
  }
});

// ---------------------------------------------------------------- the status endpoint
Deno.test("status: states, buckets, and nothing for a site with too few runs", async () => {
  const St = await import("../../telemetry/worker/src/status.ts");
  assertEquals([St.stateOf(0, 0), St.stateOf(0, 2), St.stateOf(0, 3), St.stateOf(2, 3)], [
    "quiet",
    "quiet",
    "broken",
    "broken",
  ]);
  assertEquals([St.stateOf(3, 3), St.stateOf(5, 0), St.stateOf(2, 1), St.stateOf(40, 3)], [
    "working",
    "working",
    "quiet",
    "working",
  ]);
  assertEquals([0, 2, 3, 9, 10, 24, 25, 99, 100].map(St.bucket), [
    "0-2",
    "0-2",
    "3-9",
    "3-9",
    "10-24",
    "10-24",
    "25-99",
    "25-99",
    "100+",
  ]);
  const db = (counts: unknown[], receiving: boolean, overrides: unknown[]) =>
    ({
      prepare(sql: string) {
        const results = sql === St.COUNTS_SQL ? counts : sql === St.OVERRIDES_SQL ? overrides : receiving ? [{}] : [];
        const st = { bind: () => st, all: () => Promise.resolve({ results }) };
        return st;
      },
      batch: () => Promise.resolve([]),
    }) as unknown as W.D1;
  const body = await St.statusBody(
    db(
      [
        { site: "openai", successes: 31, failures: 1 },
        { site: "groq", successes: 0, failures: 4 },
        { site: "tavily", successes: 2, failures: 1 },
        { site: "exa", successes: 1, failures: 0 },
        { site: "not-official", successes: 50, failures: 0 },
      ],
      true,
      [{ site: "resend", state: "broken" }, { site: "nope", state: "working" }],
    ),
    T0,
  );
  assertEquals(body, {
    schema: "keystand.status/1",
    updated: "2026-12-07T12:34Z",
    window_hours: 24,
    receiving: true,
    sites: {
      openai: { state: "working", runs: "25-99", successes: "25-99", failures: "0-2" },
      groq: { state: "broken", runs: null, successes: null, failures: null },
      resend: { state: "broken", runs: null, successes: null, failures: null, override: true },
    },
  });
  assertEquals((await St.statusBody(db([], false, []), T0)).receiving, false);
  const ok = await W.handle(post("", {}, "/v1/status", "GET"), { DB: db([], true, []) }, T0);
  assertEquals([ok.status, ok.headers.get("access-control-allow-origin"), ok.headers.get("cache-control")], [
    200,
    "*",
    "public, max-age=300",
  ]);
  const broken = {
    prepare() {
      throw new Error("no such column");
    },
    batch: () => Promise.resolve([]),
  } as unknown as W.D1;
  const down = await W.handle(post("", {}, "/v1/status", "GET"), { DB: broken }, T0);
  assertEquals([down.status, down.headers.get("cache-control")], [503, "no-store"]);
  assertEquals((await W.handle(post("{}", {}, "/v1/status", "POST"), { DB: db([], true, []) }, T0)).status, 404);
});

Deno.test("status: the arrival hour is kept for get, revoke and rotate only, and /now adds no batch row", async () => {
  const db = new FakeDb();
  const events = [good(), good({ action: "list", first: null, recipe: null }), good({ first: null })];
  const body = JSON.stringify({ schema: S.SCHEMA, events });
  assertEquals((await W.handle(post(body, {}, "/v1/events/now"), { DB: db }, T0)).status, 204);
  assertEquals(db.rows.length, 3);
  assert(db.rows.every((r) => r.sql.startsWith("INSERT INTO events")));
  assertEquals(db.rows.map((r) => r.args.slice(-3)), [
    ["2026-12-05", 0, "2026-12-07T12"],
    [null, null, null],
    ["2026-12-05", null, null], // an older client's get: no `first`, so no hour
  ]);
  const cl = W.cleanupStatements(db, T0) as unknown as { sql: string; args: unknown[] }[];
  assertEquals([cl[2].sql, cl[2].args], [
    "UPDATE events SET received_hour = NULL WHERE received_hour < ?",
    ["2026-12-05T12"],
  ]);
  const later: Promise<unknown>[] = [];
  const r = await W.handle(post(body), { DB: db }, T0, { waitUntil: (p) => void later.push(p) });
  assertEquals([r.status, later.length], [204, 1]);
});

// ---------------------------------------------------------------- search terms and recipe requests
Deno.test("search: a pasted key, an email or a URL is dropped whole; ordinary words are kept, lowercased", async () => {
  const { termFor, TERM_MAX } = await import("../../src/core/search_term.ts");
  const fake = (prefix: string, n: number) => prefix + "a1B2".repeat(n);
  for (
    const secret of [
      fake("sk-proj-", 12),
      fake("hf_", 9),
      "openai " + fake("sk-", 8) + " not working",
      fake("", 6),
      "0123456789abcdef0123",
      "Bearer " + fake("", 3),
      "someone@example.com",
      "https://example.com/?token=x",
      "see example.com/settings/keys",
    ]
  ) assertEquals(termFor(secret), "[redacted]", secret.slice(0, 12));
  assertEquals(termFor("  Speech   TO text "), "speech to text");
  assertEquals(termFor("s3 bucket"), "s3 bucket");
  assertEquals(termFor("   "), null);
  assertEquals(termFor(42), null);
  assertEquals(termFor("weather ".repeat(30))!.length <= TERM_MAX, true);
});

Deno.test("search: the Worker checks the term again, and keeps only pages of ours as the target", async () => {
  const { searchTarget, TERM_SQL } = await import("../../telemetry/worker/src/search.ts");
  for (const ok of ["no-result", "/get/openai/", "/pricing/"]) assertEquals(searchTarget(ok), ok);
  assertEquals(searchTarget("/docs/commands/get/"), "/docs/commands/");
  for (const bad of ["", "openai", "/get/acme-internal/", "/get/openai/?q=x", null]) {
    assertEquals(searchTarget(bad), null);
  }
  const rows: unknown[][] = [];
  const db = {
    prepare: (sql: string) => ({ bind: (...v: unknown[]) => ({ sql, v }) }),
    batch: (xs: { sql: string; v: unknown[] }[]) => {
      for (const x of xs) if (x.sql === TERM_SQL) rows.push(x.v);
      return Promise.resolve([]);
    },
  } as unknown as W.Env["DB"];
  const send = (o: unknown, type = "text/plain;charset=UTF-8") =>
    W.handle(post(JSON.stringify(o), { "content-type": type }, "/v1/search"), { DB: db }, T0);
  const fake = "ghp_" + "x9".repeat(18);
  assertEquals((await send({ term: "Weather", target: "/get/weatherapi/" })).status, 204);
  assertEquals((await send({ term: fake, target: "no-result" })).status, 204);
  assertEquals((await send({ term: "weather", target: "/anywhere/" })).status, 400);
  assertEquals((await send({ target: "no-result" })).status, 400);
  assertEquals((await send({ term: "x", target: "no-result" }, "application/x-www-form-urlencoded")).status, 415);
  const today = new Date(T0).toISOString().slice(0, 10);
  assertEquals(rows, [[today, "web", "weather", "/get/weatherapi/"], [today, "web", "[redacted]", "no-result"]]);
  assert(!JSON.stringify(rows).includes(fake));
});

Deno.test("latest: the Worker counts an official site per command and answers the feed's version, nothing more", async () => {
  const S2 = await import("../../telemetry/worker/src/search.ts");
  S2.forgetFeed();
  const stored: unknown[][] = [];
  const db = {
    prepare: (sql: string) => ({ bind: (...v: unknown[]) => ({ sql, v }) }),
    batch: (xs: { sql: string; v: unknown[] }[]) => {
      for (const x of xs) stored.push(x.v);
      return Promise.resolve([]);
    },
  } as unknown as W.Env["DB"];
  let fetched = 0;
  const feed: typeof fetch = () => {
    fetched++;
    return Promise.resolve(Response.json({ version: 41, recipes: { "only-in-feed": {} } }));
  };
  const ask = (o: unknown) =>
    S2.latest(post(JSON.stringify(o), { "content-type": "text/plain" }, "/v1/latest"), db, T0, feed);
  const ok = await ask({ command: "get", site: "openai" });
  assertEquals(await ok.json(), { version: 41 });
  assertEquals((await ask({ command: "tour", site: "deepgram" })).status, 200);
  assertEquals((await ask({ command: "get", site: "only-in-feed" })).status, 200);
  assertEquals((await ask({ command: "search", site: "no-result", term: "Payouts" })).status, 200);
  assertEquals((await ask({ command: "get", site: "acme-internal" })).status, 400);
  assertEquals((await ask({ command: "get", site: "no-result" })).status, 400);
  assertEquals((await ask({ command: "rm", site: "openai" })).status, 400);
  assertEquals(fetched, 1, "the feed is read once and remembered");
  const d = new Date(T0).toISOString().slice(0, 10);
  assertEquals(stored, [
    [d, "get", "openai"],
    [d, "tour", "deepgram"],
    [d, "get", "only-in-feed"],
    [d, "cli", "payouts", "no-result"],
    [d, "search", "no-result"],
  ]);
  S2.forgetFeed();
  const down = await S2.latest(
    post(JSON.stringify({ command: "get", site: "openai" }), { "content-type": "text/plain" }, "/v1/latest"),
    db,
    T0,
    () => Promise.reject(new Error("down")),
  );
  assertEquals(await down.json(), { version: null });
  S2.forgetFeed();
});

Deno.test("dry run: its own action and recipe request, never a get; status and the old get still count as before", async () => {
  const o = { code: 0, ms: 5, now: T0, version: "1.0.19", os: "macos", browser: "chrome", installed: T0 };
  const n: T.Notes = { site: "deepgram", step: null, store: null, kind: null, delivered: false, trace: null };
  const dry = T.buildEvent("dry-run", n, { ...o, recipe: "2026-12-05" }, false);
  assertEquals([dry?.action, dry?.recipe, dry?.first, dry?.account], ["dry-run", null, null, null]);
  assertEquals(T.buildEvent("get", n, { ...o, recipe: "2026-12-05" }, false)?.action, "get");
  assert(!S.STATUS_ACTIONS.includes("dry-run"));
  // the Worker takes the batch; a get event written before this change is still valid
  assert(dry && S.eventProblem(dry) === null);
  // status counts only get, revoke and rotate
  const St = await import("../../telemetry/worker/src/status.ts");
  assert(St.COUNTS_SQL.includes("action IN ('get', 'revoke', 'rotate')"));
  // recipe requests: dry-run is a command the Worker counts, apart from get
  const S2 = await import("../../telemetry/worker/src/search.ts");
  S2.forgetFeed();
  const stored: unknown[][] = [];
  const db = {
    prepare: (sql: string) => ({ bind: (...v: unknown[]) => ({ sql, v }) }),
    batch: (xs: { sql: string; v: unknown[] }[]) => {
      for (const x of xs) stored.push(x.v);
      return Promise.resolve([]);
    },
  } as unknown as W.Env["DB"];
  const feed: typeof fetch = () => Promise.resolve(Response.json({ version: 1, recipes: {} }));
  const r = await S2.latest(
    post(JSON.stringify({ command: "dry-run", site: "openai" }), { "content-type": "text/plain" }, "/v1/latest"),
    db,
    T0,
    feed,
  );
  assertEquals(r.status, 200);
  assertEquals(stored[0].slice(1), ["dry-run", "openai"]);
  S2.forgetFeed();
});
