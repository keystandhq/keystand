// Anonymous telemetry (docs/telemetry.md): the setting (default on, off by anyone, on only at a TTY, env only turns
// it off), event and batch validation (shared with the Worker), the queue (once a day, cap, never blocks or throws),
// redaction (nothing free-form gets in: fuzzed), the first-run notice, --json stdout, and the Worker as pure
// functions. Never touches the network: every send goes to an injected transport.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome, tsCli } from "./_helpers.ts";
import * as P from "../../src/core/policy.ts";
import * as S from "../../src/core/telemetry_schema.ts";
import * as T from "../../src/core/telemetry.ts";
import { cmdSettings, type Term } from "../../src/cli/settings.ts";
import { PHASE4_CLI, PHASE4_HELPER, TELEMETRY_HOST } from "../../src/permissions.ts";
import * as W from "../../telemetry/worker/src/index.ts";

allowTestRoots();

const DAY = T.DAY_MS;
const T0 = Date.UTC(2026, 11, 7, 12, 34, 56);
const noEnv = () => undefined;

const good = (o: Partial<S.Event> = {}): S.Event => ({
  ts: "2026-12-07T12:00:00Z",
  action: "get",
  step: "mint",
  outcome: "ok",
  kind: null,
  site: "openai",
  store: "env",
  duration: "<10s",
  version: "2.0.0-phase4",
  os: "macos",
  browser: "chrome",
  run: "0123456789abcdef",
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
  ...o,
});

// ---------------------------------------------------------------- schema (CLI and Worker)
Deno.test("schema: a good event passes; every forbidden or extra field rejects it", () => {
  assertEquals(S.eventProblem(good()), null);
  for (const extra of ["ip", "install_id", "user_id", "machine_id", "key", "account", "email", "url", "path", "args"]) {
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
    ["ts", "2026-12-07"],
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
    ["os", "darwin"],
    ["browser", "firefox"],
    ["run", "not-hex"],
    ["run", "0123456789abcdef0"],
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

Deno.test("schema: every real site slug fits; key-like strings don't", async () => {
  for (const f of Deno.readDirSync(`${ROOT}/recipes`)) {
    if (f.name.endsWith(".json")) assert(S.siteOk(f.name.slice(0, -5)), f.name);
  }
  const reg = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
  for (const s of Object.keys(reg.sites ?? reg).filter((x) => S.SITE_RE.test(x))) assert(S.siteOk(s), s);
  for (
    const k of [
      "sk-proj-" + "a".repeat(21),
      "ghp_" + "b".repeat(30),
      "hf_abcdwxyz12345678",
      "a1b2c3d4",
    ]
  ) {
    assertEquals(S.siteSlug(k), "other", k);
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
  version: string;
}
function capture(): { sent: Sent[]; restore: () => void } {
  const sent: Sent[] = [];
  T.setTransportForTests((body, version) => {
    sent.push({ body, version });
    return Promise.resolve();
  });
  return { sent, restore: () => T.setTransportForTests(null) };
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

Deno.test("queue: recorded locally (0600), the first batch a day after install, then at most once a day", async () => {
  const home = await tempHome();
  const { sent, restore } = capture();
  try {
    await runCmd(home, "list", T0);
    assertEquals((await Deno.stat(`${home}/${T.FILE}`)).mode! & 0o777, 0o600);
    await runCmd(home, "doctor", T0 + 3_600_000, 1);
    assertEquals(sent.length, 0, "nothing goes out on the first day");
    await runCmd(home, "get", T0 + DAY + 5, 0, {}, { site: "openai" });
    assertEquals(sent.length, 1);
    const b = JSON.parse(sent[0].body);
    assertEquals(S.batchProblem(b), null);
    assertEquals(b.events.map((e: S.Event) => e.action), ["list", "doctor", "get"]);
    assertEquals(b.events[1].outcome, "error");
    assertEquals(b.events[2].site, "openai");
    assertEquals(b.events[2].install_age, "1-7");
    assertEquals(sent[0].version, "2.0.0-phase4");
    assertEquals(new Set(b.events.map((e: S.Event) => e.run)).size, 3, "a new run id every command");
    await runCmd(home, "list", T0 + DAY + 3_600_000);
    assertEquals(sent.length, 1, "once a day at most");
    assertEquals((await T.preview(home, T0)).queued.length, 1);
    await runCmd(home, "list", T0 + 2 * DAY + 10);
    assertEquals(sent.length, 2);
    const st = JSON.parse(await Deno.readTextFile(`${home}/${T.FILE}`));
    assert(!JSON.stringify(sent).includes(String(st.installed)), "the install date is never sent");
  } finally {
    restore();
  }
});

Deno.test("queue: past the cap it is dropped; a failing transport or a broken file never throws", async () => {
  const home = await tempHome();
  for (let i = 0; i < T.QUEUE_MAX; i++) await runCmd(home, "list", T0 + i);
  assertEquals((await T.preview(home, T0)).queued.length, T.QUEUE_MAX);
  await runCmd(home, "list", T0 + T.QUEUE_MAX);
  assertEquals((await T.preview(home, T0)).queued.length, 1, "dropped, then the new one");
  T.setTransportForTests(() => Promise.reject(new Error("offline")));
  try {
    await runCmd(home, "list", T0 + DAY + 1000); // sends (and fails) without throwing
    assertEquals((await T.preview(home, T0)).queued.length, 0, "sent once or dropped: never retried");
    await runCmd(home, "list", T0 + DAY + 2000);
    assertEquals((await T.preview(home, T0)).queued.length, 1);
  } finally {
    T.setTransportForTests(null);
  }
  await Deno.writeTextFile(`${home}/${T.FILE}`, "{not json");
  await runCmd(home, "list", T0); // repaired, never thrown
  assertEquals((await T.preview(home, T0)).queued.length, 1);
  await T.finish({ home: "/nonexistent/dir/that/is/not/allowed", version: "2.0.0-phase4" }, 0, 1); // no begin: no-op
  T.begin("list");
  await T.finish({ home: "/nonexistent/dir/that/is/not/allowed", version: "2.0.0-phase4", env: noEnv }, 0, 1);
});

Deno.test("queue: off means nothing recorded, written or sent; turning it off drops the queue", async () => {
  const { c, home } = await ctx();
  const { sent, restore } = capture();
  try {
    await runCmd(home, "list", T0, 0, { env: (n) => n === "DO_NOT_TRACK" ? "1" : undefined });
    assert(!(await exists(`${home}/${T.FILE}`)), "DO_NOT_TRACK: no file at all");
    await runCmd(home, "list", T0);
    assertEquals((await T.preview(home, T0)).queued.length, 1);
    assertEquals(await cmdSettings(c, ["set", "anonymous_telemetry", "off"], {}, term(false)), 0);
    assertEquals((await T.preview(home, T0)).queued.length, 0, "turning it off drops what was queued");
    await runCmd(home, "list", T0 + 3 * DAY);
    assertEquals((await T.preview(home, T0)).queued.length, 0);
    assertEquals(sent.length, 0);
    T.begin("serve"); // not an action: nothing recorded even when on
    assert(!T.active());
  } finally {
    restore();
  }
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
  const w1 = await runCmd(home, "list", T0);
  assertEquals(w1, [T.NOTICE]);
  assert(T.NOTICE.includes("keystand telemetry show") && T.NOTICE.includes("settings set anonymous_telemetry off"));
  assertEquals(await runCmd(home, "list", T0 + 1), []);
  const mint = {
    schema: "keystand.result/1",
    status: "ok",
    action: "minted",
    site: "openai",
    delivered: [{ store: "keychain", to: "Keychain" }, { store: "env", to: "/Users/me/app/.env" }],
    pending: [],
  };
  for (let i = 0; i < 2; i++) {
    T.begin("get");
    T.noteResult(mint);
    await T.finish({ home, version: "2.0.0-phase4", now: T0 + 2 + i, env: noEnv, os: "linux" }, 0, 70_000);
  }
  const q = (await T.preview(home, T0)).queued;
  assertEquals(q.map((e) => e.first_key), [false, false, true, false]);
  assertEquals([q[2].step, q[2].store, q[2].site, q[2].os, q[2].duration], [
    "mint",
    "keychain",
    "openai",
    "linux",
    ">60s",
  ]);
  assert(!JSON.stringify(q).includes("/Users/me"), "a delivered location never gets in");
});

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
  for (let i = 0; i < 300; i++) {
    const s = pieces[i % pieces.length] + rnd(8 + (i % 40));
    secrets.push(s);
    T.begin(["get", "revoke", "sync", "copy"][i % 4]);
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
  const q = (await T.preview(home, T0)).queued;
  assertEquals(q.length, 300 - T.QUEUE_MAX, "the cap dropped the first 200");
  const all = (await T.preview(home, T0)).next ?? "";
  for (const s of secrets) assert(!all.includes(s), "a fuzzed value got into the batch");
  for (const e of q) {
    assertEquals(S.eventProblem(e), null);
    assert(e.site === null || e.site === "other");
    assert(e.store === null && e.step === null && e.kind === "other");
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
  });
  for (const x of [null, "login", ["login"], 4]) assertEquals(S.cleanTrace(x), null);
  // what the helper already cleaned passes through unchanged (the CLI checks it again)
  assertEquals(S.cleanTrace(t), t);
});

Deno.test("run details (fuzzed): a value outside a list is dropped; no string field accepts free text", async () => {
  const alpha = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./@:<> ";
  const rnd = (n: number) => Array.from({ length: n }, () => alpha[Math.floor(Math.random() * alpha.length)]).join("");
  const free = ["https://evil.example/login?x=1", "me@example.com", "sk-proj-" + "a".repeat(24), "/Users/me/.env"];
  const known: string[] = [...S.PAGE_KINDS, ...S.ROUTES, ...S.STOPS, ...S.TIMES, ...S.ACTIONS, ...S.KINDS, ...S.STORES];
  const strs = [...free, ...Array.from({ length: 300 }, (_, i) => rnd(1 + (i % 30)))].filter((x) => !known.includes(x));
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
  for (let i = 0; i < 40; i++) {
    T.begin("get");
    T.note({
      trace: { pages: [strs[i], "captcha"], route: strs[i], stop: strs[i], signin_ms: strs[i], steps: strs[i] },
    });
    await T.finish({ home, version: "2.0.0-phase4", now: T0 + i, env: noEnv, os: "darwin", warn: () => {} }, 2, 10);
  }
  const p = await T.preview(home, T0);
  const sent = JSON.parse(p.next!).events.flatMap((e: Record<string, unknown>) =>
    Object.values(e).flatMap((x) => Array.isArray(x) ? x : [x])
  );
  for (let i = 0; i < 40; i++) assert(!sent.includes(strs[i]), strs[i]);
  for (const e of p.queued) {
    assertEquals([e.pages, e.route, e.stop, e.t_signin, e.steps], [["captcha"], null, null, null, null]);
  }
});

Deno.test("run details: a get's trace goes into its event; old queued events and old clients read as empty", async () => {
  const home = await tempHome();
  T.begin("get");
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
  const [e] = (await T.preview(home, T0)).queued;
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
  const l = (await T.preview(home, T0)).queued[1];
  assertEquals([l.pages, l.route, l.stop, l.t_run, l.t_signin, l.steps], [[], null, null, "<1s", null, null]);
  // an event an older version queued (no run details) is kept, read as empty
  const f = `${home}/${T.FILE}`;
  const st = JSON.parse(await Deno.readTextFile(f));
  const old: Record<string, unknown> = { ...st.queue[0] };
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
  assertEquals(db.rows[0].args.slice(15), [null, null, null, null, null, null, null, null, null]);
});

Deno.test("run details: the CLI takes the trace off the helper's answer before printing", async () => {
  const { noteTrace } = await import("../../src/cli/phase4.ts");
  T.begin("revoke");
  const body: Record<string, unknown> = {
    status: "ok",
    trace: { pages: ["keys-page", "revoke-dialog"], route: null, stop: null, steps: 3, retries: 0 },
  };
  noteTrace(body);
  assert(!("trace" in body), "never printed");
  const home = await tempHome();
  await T.finish({ home, version: "2.0.0-phase4", now: T0, env: noEnv, os: "darwin", warn: () => {} }, 0, 5000);
  const [e] = (await T.preview(home, T0)).queued;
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
  });
});

// ---------------------------------------------------------------- the CLI: notice on stderr, --json stdout clean
Deno.test("cli: the notice goes to stderr once; --json stdout stays JSON; telemetry show prints the exact batch", async () => {
  const home = await tempHome();
  await Deno.mkdir(`${home}/.keystand`);
  const env = { DO_NOT_TRACK: "" }; // the harness sets it: this test is the one that wants telemetry on
  const r1 = await tsCli(["list", "--json"], home, ROOT, { env });
  assertEquals(r1.code, 0);
  JSON.parse(r1.stdout);
  assert(r1.stderr.includes(T.NOTICE), r1.stderr);
  assert(!r1.stdout.includes("anonymous"));
  const r2 = await tsCli(["list", "--json"], home, ROOT, { env });
  assert(!r2.stderr.includes(T.NOTICE), "only once");
  const show = await tsCli(["telemetry", "show", "--json"], home, ROOT, { env });
  const d = JSON.parse(show.stdout);
  assertEquals(d.queued.length, 2);
  assertEquals(S.batchProblem(JSON.parse(d.next)), null);
  assertEquals(Object.keys(d.queued[0]), [...S.FIELDS], "telemetry show prints every field that is sent, in order");
  const plain = await tsCli(["telemetry", "show"], home, ROOT, { env });
  assert(plain.stdout.includes(d.next), "the exact batch JSON");
  const st = await tsCli(["telemetry", "status"], home, ROOT, { env: { DO_NOT_TRACK: "1" } });
  assert(st.stdout.includes("off: DO_NOT_TRACK=1 is set"), st.stdout);
  const quiet = await tempHome();
  await Deno.mkdir(`${quiet}/.keystand`);
  const r3 = await tsCli(["list", "--json"], quiet, ROOT); // the harness default: DO_NOT_TRACK=1
  assert(!r3.stderr.includes(T.NOTICE));
  assert(!(await exists(`${quiet}/.keystand/${T.FILE}`)));
});

// ---------------------------------------------------------------- the Worker (pure)
class FakeDb implements W.D1 {
  rows: { sql: string; args: unknown[] }[] = [];
  prepare(sql: string): W.D1Stmt {
    const st = {
      sql,
      args: [] as unknown[],
      bind(...v: unknown[]) {
        return { ...st, args: v, bind: st.bind } as W.D1Stmt;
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
  assertEquals(db.rows[0].args[0], "2026-12-07");
  assertEquals(db.rows[0].args.length, 24);
  assertEquals(db.rows[0].args.slice(15), [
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
  assertEquals(db.rows[2].args, ["2026-12-07", "2.0.0-phase4", "macos", "1-7", 2]);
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
  assertEquals(cl.map((s) => s.args[0]), ["2026-06-10", "2026-06-10"]);
  assert(cl.every((s) => s.sql.startsWith("DELETE FROM")));
});

Deno.test("worker: never reads the IP or other headers", async () => {
  const src = await Deno.readTextFile(`${ROOT}/telemetry/worker/src/index.ts`);
  const headers = [...src.matchAll(/headers\.get\("([^"]+)"\)/g)].map((m) => m[1].toLowerCase()).sort();
  assertEquals(headers, ["content-length", "content-type"]);
  assert(!/cf-connecting-ip|x-forwarded-for|request\.cf|req\.cf/i.test(src));
  const toml = await Deno.readTextFile(`${ROOT}/telemetry/worker/wrangler.toml`);
  assert(
    toml.includes('database_id = "00000000-0000-0000-0000-000000000000"'),
    "the committed config holds no real id",
  );
  assert(!/account_id/.test(toml.replace(/^#.*$/gm, "")), "no account id committed");
});
