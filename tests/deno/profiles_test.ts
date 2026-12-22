// `keystand profiles` (list, scan, set, unset) and `doctor` (src/cli/profiles.ts) and the sites.json learning
// in keystand's helper (poll, probe, canary). Differential against the Python `keyrack` for everything that
// needs no live helper (tests/deno/_diff4kit.ts), and against a real keystand helper on a random port with a
// scripted fake extension for scan/learning. Temp HOME only; fake `security` first on PATH; never the live 8798.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, fakeTools, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { both, compare, type Step } from "./_diff4kit.ts";
import { startHelper } from "../../src/helper/server.ts";
import { recordTerminalConsent } from "../../src/helper/consent.ts";
import { extUpdateHow } from "../../src/cli/chromes.ts";

allowTestRoots();

const A = "alice@example.com", B = "bob@example.com", C = "carol@example.net";

// ---------------------------------------------------------------- differential (helper down on both sides)
const SITES = {
  schema: "keyrack.sites/1",
  profiles: {
    [A]: { firstSeen: "2026-11-01T10:00:00Z", lastSeen: "2026-12-01T10:00:00Z" },
    [B]: { firstSeen: "2026-11-02T10:00:00Z", lastSeen: "2026-12-01T09:00:00Z" },
  },
  sites: {
    groq: [
      {
        profile: A,
        account: "work@groq.example.com",
        state: "signed-in",
        checkedAt: "2026-12-01T10:00:00Z",
        source: "scan",
      },
      { profile: B, account: null, state: "signed-out", checkedAt: "2026-12-01T09:00:00Z", source: "scan" },
    ],
    openrouter: [
      {
        profile: B,
        account: "me@openrouter.example.com",
        state: "signed-in",
        checkedAt: "2026-11-20T09:00:00Z",
        source: "mint",
      },
    ],
  },
};
const SEED = {
  "sites.json": JSON.stringify(SITES, null, 2) + "\n",
  "profiles.json": JSON.stringify({ openrouter: A }) + "\n",
};

Deno.test("diff: profiles (json and text) with sites.json + profiles.json, helper down", async () => {
  const steps: Step[] = [{ args: ["profiles", "--json"] }, { args: ["profiles"] }];
  const r = await both(steps, [], { seed: SEED });
  // ageSeconds depends on the clock of each run: the rest must be equal
  const strip = (s: string) => s.replace(/"ageSeconds": \d+/g, '"ageSeconds": 0');
  // the age's width (3d ago, 12d ago) moves the later columns, so runs of spaces are folded as well
  const stripText = (s: string) => s.replace(/\b\d+[dhm] ago\b/g, "T ago").replace(/ {2,}/g, " ");
  for (const x of [r.py, r.ts]) {
    x.runs[0].stdout = strip(x.runs[0].stdout);
    x.runs[1].stdout = stripText(x.runs[1].stdout);
  }
  compare(steps, r);
  const j = JSON.parse(r.ts.runs[0].stdout);
  assertEquals(j.schema, "keyrack.profiles/1");
  assertEquals(j.helper, "not running");
  assertEquals(j.sites.find((x: any) => x.site === "openrouter" && x.profile === A).source, "manual");
});

Deno.test("diff: profiles set / unset: matching, errors and the profiles.json they write", async () => {
  const steps: Step[] = [
    { args: ["profiles", "set", "groq", "bob"] },
    { args: ["profiles", "set", "groq", "zzz"] },
    { args: ["profiles", "set", "groq", "example.com"] }, // two profiles contain it
    { args: ["profiles", "set", "Bad Site", "alice"] },
    { args: ["profiles", "unset", "groq", "alice"] }, // saved as bob
    { args: ["profiles", "unset", "groq", "BOB"] },
    { args: ["profiles", "unset", "groq"] },
    { args: ["profiles", "unset", "openrouter"] },
    { args: ["profiles", "--json"] },
  ];
  const r = await both(steps, [".keyrack/profiles.json", ".keyrack/sites.json"], { seed: SEED });
  for (const x of [r.py, r.ts]) x.runs[8].stdout = x.runs[8].stdout.replace(/"ageSeconds": \d+/g, '"ageSeconds": 0');
  compare(steps, r);
  assertEquals(JSON.parse(r.ts.files[".keyrack/profiles.json"]), {});
});

Deno.test("diff: profiles scan with no helper (text and json): the same refusal", async () => {
  const steps: Step[] = [{ args: ["profiles", "scan"] }, { args: ["profiles", "scan", "groq", "--json"] }];
  const r = await both(steps, [], { seed: SEED });
  compare(steps, r);
  assertEquals(r.ts.runs[0].code, 1);
});

Deno.test("diff: doctor (json and text) with no helper: config, stores, ledger", async () => {
  const steps: Step[] = [{ args: ["doctor", "--json"] }, { args: ["doctor"] }];
  const r = await both(steps, [], { seed: SEED });
  // the ledger lines changed on purpose (D-doctor-ledger, 2026-12-15): keys are counted without pending rows, and the
  // interrupted mint names its site, date and row id with `forget`; the rest is still the frozen answer
  const ledgerLine = (t: string) => /^(ledger: |\d+ interrupted mint)/.test(t);
  // the one consent line is newer than the frozen answer (setup UX, 2026-12-20): left out of the comparison and
  // asserted on its own below (a throwaway home has no consent: a fail with the command)
  const consentText = (t: string) => /^(Consent: |You haven't allowed Key(stand|rack) to use your Chrome)/.test(t);
  // store lines gained a ` [verified]`/` [beta]` label (2026-12-17, src/helper/stores/verified.ts); the label is dropped here
  const noLabel = (t: string) =>
    t.replace(/^(\s*(?:(?:ok|warn|fail)\s+)?store [\w-]+(?: \(recovery store\))?) \[(?:verified|beta)\]:/, "$1:");
  const cut = (run: { code: number; stdout: string; stderr: string }, json: boolean) => ({
    ...run,
    stdout: json
      ? JSON.stringify({
        ...JSON.parse(run.stdout),
        checks: JSON.parse(run.stdout).checks.filter((c: { text: string }) =>
          !ledgerLine(c.text) && !consentText(c.text)
        ).map((
          c: { text: string },
        ) => ({ ...c, text: noLabel(c.text) })),
      })
      : run.stdout.split("\n").filter((l) => {
        const t = l.replace(/^ {2}(ok|warn|fail) +/, "");
        return !ledgerLine(t) && !consentText(t);
      }).map(noLabel)
        .join("\n"),
  });
  compare(steps, {
    ...r,
    py: { ...r.py, runs: [cut(r.py.runs[0], true), cut(r.py.runs[1], false)] },
    ts: { ...r.ts, runs: [cut(r.ts.runs[0], true), cut(r.ts.runs[1], false)] },
  }, { ledger: false });
  const j = JSON.parse(r.ts.runs[0].stdout);
  assertEquals(j.schema, "keyrack.doctor/1");
  assertEquals(j.checks[0].level, "fail");
  assertEquals(r.ts.runs[0].code, 1);
  const con = j.checks.find((c: { text: string }) => consentText(c.text));
  assertEquals(con.level, "fail", "a home with no consent: missing consent is a fail");
  assert(/^key(stand|rack) setup/.test(con.next), con.next);
  const led = j.checks.filter((c: { text: string }) => ledgerLine(c.text));
  assertEquals(led[0].text, "ledger: 11 keys, 2 pending deliveries/deletions", "12 entries, one a pending row");
  assert(/^1 interrupted mint, .*mistral \(2026-11-01, /.test(led[1].text), led[1].text);
  assert(/forget [0-9a-f]{12}$/.test(led[1].next), led[1].next);
});

// ---------------------------------------------------------------- a real keystand helper + a fake extension
async function boot() {
  const home = await tempHome();
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(kr, { recursive: true });
  await Deno.writeTextFile(
    `${kr}/config.json`,
    JSON.stringify({ version: 1, install_salt: "0123456789abcdef0123456789abcdef", recovery: "keychain" }),
  );
  await Deno.chmod(`${kr}/config.json`, 0o600);
  const tools = await fakeTools(home);
  const oldPath = Deno.env.get("PATH")!;
  Deno.env.set("PATH", tools.path);
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: null,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 1,
    jobSeconds: 5,
    feedEverySeconds: null,
    log: () => {},
  });
  const base = `http://127.0.0.1:${h.port}`;
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { "X-Keyrack": "1", "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null };
  };
  const asCli = (m: string, p: string, b?: unknown) => call(m, p, b, { "X-Keyrack-Token": cli });
  const env = { PATH: tools.path, KEYRACK_NEXT_PORT: String(h.port) };
  return {
    h,
    home,
    kr,
    base,
    call,
    asCli,
    env,
    stop: async () => {
      await h.stop();
      Deno.env.set("PATH", oldPath);
    },
  };
}

const EXT = { Origin: "chrome-extension://fakeextensionid" };

/** A paired fake extension polling /next; answer(job) is its result. */
async function pairFake(
  t: Awaited<ReturnType<typeof boot>>,
  profile: string,
  engine: number,
  answer: (job: any) => any,
) {
  const token = (profile.charCodeAt(0).toString(16).padStart(2, "0")).repeat(32);
  const code = String(100000 + Math.floor(Math.random() * 899999));
  await t.call("POST", "/pair/request", { code, token, profile, engine, version: "0.2.0" }, EXT);
  assertEquals((await t.asCli("POST", "/pair/confirm", { code })).status, 200);
  const jobs: any[] = [];
  let stop = false;
  const hdr = { "X-Keyrack": "1", "X-Keyrack-Token": token, "Content-Type": "application/json", ...EXT };
  const loop = (async () => {
    while (!stop) {
      const n = await fetch(`${t.base}/next`, {
        headers: { ...hdr, "X-Keyrack-Profile": profile, "X-Keyrack-Engine": String(engine) },
      });
      if (n.status !== 200) {
        await n.body?.cancel();
        continue;
      }
      const job = await n.json();
      jobs.push(job);
      await (await fetch(`${t.base}/ack`, { method: "POST", headers: hdr, body: JSON.stringify({ id: job.id }) })).body
        ?.cancel();
      let res: any;
      try {
        res = await answer(job);
      } catch (e) {
        res = { error: String((e as Error).message) };
      }
      await (await fetch(`${t.base}/result`, {
        method: "POST",
        headers: hdr,
        body: JSON.stringify({ id: job.id, ...res }),
      })).body?.cancel();
    }
  })();
  return {
    jobs,
    stop: async () => {
      stop = true;
      await loop;
    },
  };
}

const readJson = async (p: string) => JSON.parse(await Deno.readTextFile(p));
const exists = (p: string) => Deno.stat(p).then(() => true, () => false);

Deno.test("helper: a poll records the profile (firstSeen/lastSeen); profiles.json is never written", async () => {
  const t = await boot();
  const ext = await pairFake(t, A, 6, () => ({ data: {} }));
  try {
    await new Promise((r) => setTimeout(r, 300));
    const d = await readJson(`${t.kr}/sites.json`);
    assertEquals(d.schema, "keyrack.sites/1");
    assertEquals(Object.keys(d.profiles), [A]);
    assert(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(d.profiles[A].firstSeen));
    assertEquals(await exists(`${t.kr}/profiles.json`), false);
    assertEquals(((await Deno.stat(`${t.kr}/sites.json`)).mode ?? 0) & 0o777, 0o600);
  } finally {
    await ext.stop();
    await t.stop();
  }
});

Deno.test("helper: a probe is recorded (scan) and normalised; signed-out drops the account; junk state -> unknown", async () => {
  const t = await boot();
  const answers: any[] = [
    { data: { state: "signed-in", account: "a@groq.example.com", why: "cookie" } },
    { data: { state: "signed-out", account: "ignored@groq.example.com" } },
    { data: { state: "banana", account: 5 } },
  ];
  const ext = await pairFake(t, A, 6, () => answers.shift());
  try {
    const ask = async () => await t.asCli("POST", "/request", { cmd: "probe", site: "groq", profile: A });
    let r = await ask();
    assertEquals(r.status, 200);
    assertEquals(r.body.data, {
      site: "groq",
      profile: A,
      state: "signed-in",
      account: "a@groq.example.com",
      why: "cookie",
    });
    let d = await readJson(`${t.kr}/sites.json`);
    assertEquals(d.sites.groq.length, 1);
    assertEquals([d.sites.groq[0].state, d.sites.groq[0].account, d.sites.groq[0].source], [
      "signed-in",
      "a@groq.example.com",
      "scan",
    ]);
    r = await ask();
    assertEquals(r.body.data.account, null);
    assertEquals(r.body.data.state, "signed-out");
    r = await ask();
    assertEquals([r.body.data.state, r.body.data.account], ["unknown", null]);
    d = await readJson(`${t.kr}/sites.json`);
    assertEquals([d.sites.groq[0].state, d.sites.groq[0].account], ["unknown", null]); // one row per (site, profile)
    assertEquals(await exists(`${t.kr}/profiles.json`), false);
    assertEquals(ext.jobs.every((j) => j.cmd === "probe"), true);
  } finally {
    await ext.stop();
    await t.stop();
  }
});

Deno.test("helper: a canary's login state is learned (status ok / needs-login), nothing else is", async () => {
  const t = await boot();
  const answers: any[] = [
    { data: { status: "ok", account: "me@groq.example.com" } },
    { data: { status: "needs-login" } },
    { data: { status: "step-failed" } },
  ];
  const ext = await pairFake(t, B, 6, () => answers.shift());
  try {
    const run = async () => await t.asCli("POST", "/request", { cmd: "canary", site: "groq" });
    assertEquals((await run()).status, 200);
    let d = await readJson(`${t.kr}/sites.json`);
    assertEquals([d.sites.groq[0].state, d.sites.groq[0].account], ["signed-in", "me@groq.example.com"]);
    await run();
    d = await readJson(`${t.kr}/sites.json`);
    assertEquals([d.sites.groq[0].state, d.sites.groq[0].account], ["signed-out", null]);
    await run();
    d = await readJson(`${t.kr}/sites.json`);
    assertEquals(d.sites.groq[0].state, "signed-out"); // a failed step says nothing about the login
  } finally {
    await ext.stop();
    await t.stop();
  }
});

Deno.test("helper: a probe for an extension older than engine 5 is refused (409 kind engine)", async () => {
  const t = await boot();
  const ext = await pairFake(t, C, 4, () => ({ data: {} }));
  try {
    await new Promise((r) => setTimeout(r, 200));
    const r = await t.asCli("POST", "/request", { cmd: "probe", site: "groq", profile: C });
    assertEquals(r.status, 409);
    assertEquals(r.body.kind, "engine");
  } finally {
    await ext.stop();
    await t.stop();
  }
});

Deno.test("cli: profiles (live), scan, set, unset and doctor against a real keystand helper", async () => {
  const t = await boot();
  const ea = await pairFake(t, A, 6, (j) => ({
    data: {
      state: j.site === "groq" ? "signed-in" : "unknown",
      account: j.site === "groq" ? "a@groq.example.com" : null,
    },
  }));
  const eb = await pairFake(t, B, 6, () => ({ data: { state: "signed-out" } }));
  const old = await pairFake(t, C, 3, () => ({ data: {} }));
  const kr = (args: string[]) => tsCli(args, t.home, ROOT, { env: t.env });
  try {
    await new Promise((r) => setTimeout(r, 400));
    // profiles --json: three connected profiles, engines, no recorded sites yet
    let r = await kr(["profiles", "--json"]);
    assertEquals(r.code, 0, r.stderr);
    let j = JSON.parse(r.stdout);
    assertEquals(j.helper, "running");
    assertEquals(j.profiles.map((p: any) => [p.profile, p.connected, p.engine]), [[A, true, 6], [B, true, 6], [
      C,
      true,
      3,
    ]]);
    assertEquals(j.sites, []);
    r = await kr(["profiles"]);
    assert(r.stdout.includes(A) && r.stdout.includes("idle (polled") && r.stdout.includes("engine 3"), r.stdout);
    assert(r.stdout.includes("keystand profiles scan"), r.stdout);
    // the default view is profiles only: no per-site table to bury them
    assert(!r.stdout.includes("SITE ACCOUNT"), r.stdout);
    r = await kr(["profiles", "bob"]);
    assert(r.stdout.includes(B) && !r.stdout.includes(A) && !r.stdout.includes("PROFILE"), r.stdout);
    r = await kr(["profiles", "zzz"]);
    assert(r.code === 1 && r.stderr.includes("doesn't name one known Chrome profile"), r.stderr);
    r = await kr(["profiles", "--site", "nothinghere"]);
    assert(r.stdout.includes("nothing recorded for nothinghere"), r.stdout);

    // scan one site: A signed in, B signed out, C too old (an error row, others fine -> exit 0)
    r = await kr(["profiles", "scan", "groq", "--json"]);
    assertEquals(r.code, 0, r.stderr);
    j = JSON.parse(r.stdout);
    assertEquals(j.schema, "keyrack.profiles.scan/1");
    const byP = Object.fromEntries(j.results.map((x: any) => [x.profile, x]));
    assertEquals([byP[A].state, byP[A].account], ["signed-in", "a@groq.example.com"]);
    assertEquals(byP[B].state, "signed-out");
    assert(String(byP[C].error).includes("can't scan (needs 5)"), JSON.stringify(byP[C]));
    // the text form prints the table for what was scanned; an unknown site is refused up front
    r = await kr(["profiles", "scan", "groq"]);
    assert(r.stdout.startsWith("SITE") && r.stdout.includes("a@groq.example.com"), r.stdout);
    assert(r.stderr.includes("scanning groq in " + A), r.stderr);
    r = await kr(["profiles", "scan", "nosuchsite"]);
    assertEquals(r.code, 1);
    assert(r.stderr.includes("no recipe for nosuchsite"), r.stderr);
    r = await kr(["profiles", "scan", "groq", "--profile", "zzz"]);
    assertEquals(r.code, 1);
    assert(r.stderr.includes("matching 'zzz'"), r.stderr);
    r = await kr(["profiles", "scan", "groq", "--profile", "bob"]);
    assertEquals(r.code, 0, r.stderr);
    assert(!r.stdout.includes(A), "a scan limited to bob shows only bob's rows");

    // the scan filled sites.json; routing now sees A as the one signed in to groq
    r = await kr(["profiles", "--json"]);
    j = JSON.parse(r.stdout);
    assertEquals(j.sites.map((x: any) => [x.site, x.profile, x.state, x.source]), [
      ["groq", A, "signed-in", "scan"],
      ["groq", B, "signed-out", "scan"],
    ]);
    assertEquals(await exists(`${t.kr}/profiles.json`), false); // a scan never writes profiles.json

    // set / unset write profiles.json only
    r = await kr(["profiles", "set", "groq", "bob"]);
    assertEquals(r.code, 0, r.stderr);
    assert(r.stdout.includes(`groq will use ${B}`), r.stdout);
    assertEquals(await readJson(`${t.kr}/profiles.json`), { groq: B });
    r = await kr(["profiles", "--json"]);
    assertEquals(JSON.parse(r.stdout).sites.find((x: any) => x.profile === B).source, "manual");
    r = await kr(["profiles", "unset", "groq"]);
    assertEquals(r.code, 0, r.stderr);
    assertEquals(await readJson(`${t.kr}/profiles.json`), {});

    // the person said yes in a terminal (keystand setup): without it doctor fails on the consent line
    await recordTerminalConsent(t.kr, "2026-12-07");
    // doctor: helper up, three profiles connected; the engine-3 one is flagged; the pairing line is absent (3 paired)
    r = await kr(["doctor", "--json"]);
    j = JSON.parse(r.stdout);
    assertEquals(r.code, 0, r.stdout + r.stderr);
    assertEquals(j.checks[0], { level: "ok", text: `Keystand is running on 127.0.0.1:${t.h.port}`, next: null });
    assertEquals(j.checks[1].text, "extension connected (3 Chrome profile(s))");
    const eng = j.checks.find((x: any) => x.text.includes("is out of date (engine 3;"));
    assertEquals(eng.level, "warn");
    // the stale profile is named in the text; the fix is how to update it (a developer copy: pull and reload; a Web
    // Store copy: Chrome's update), src/cli/chromes.ts extUpdateHow (setup UX, 2026-12-20)
    assert(eng.text.includes(`in ${C} is out of date`), eng.text);
    assert([extUpdateHow(true), extUpdateHow(false)].includes(eng.next), eng.next);
    assert(j.checks.some((x: any) => x.text.startsWith("store keychain (recovery store) [") && x.level === "ok"));
    assert(j.checks.some((x: any) => x.text.startsWith("ledger: ")));
    assert(j.checks.some((x: any) => /^Consent: agreed \S+ in your terminal/.test(x.text) && x.level === "ok"));
  } finally {
    await ea.stop();
    await eb.stop();
    await old.stop();
    await t.stop();
  }
});

Deno.test("doctor: an unpaired helper says so; a broken config and a pending ledger are reported, exit 1 only on fail", async () => {
  const t = await boot();
  try {
    let r = await tsCli(["doctor", "--json"], t.home, ROOT, { env: t.env });
    let j = JSON.parse(r.stdout);
    // no consent recorded: one fail line with the command, so exit 1
    assertEquals(r.code, 1, r.stdout + r.stderr);
    assertEquals(j.checks[1].level, "warn");
    assert(j.checks.some((x: any) => x.text === "no Chrome is paired yet" && x.level === "warn"));
    const none = j.checks.filter((x: any) => x.level === "fail");
    assertEquals(none.map((x: any) => [x.text, x.next]), [[
      "You haven't allowed Keystand to use your Chrome",
      "keystand setup   (or keystand consent)",
    ]]);
    // the extension's consent, recorded by the helper once paired (src/helper/consent.ts). An older text (before
    // automation-4, 2026-12-21), in a file written under the old name: read, and said to need renewing
    const ext = (version: string, schema = "keystand.consents/1") =>
      Deno.writeTextFile(
        `${t.kr}/consents.json`,
        JSON.stringify({
          schema,
          consents: [{
            profile: "me@example.com",
            version,
            termsVersion: "2026-12-07",
            agreedAt: "2026-12-07T10:00:00.000Z",
            recordedAt: "2026-12-07T10:01:00.000Z",
          }],
        }),
      );
    await ext("automation-3", "keyrack.consents/1");
    r = await tsCli(["doctor"], t.home, ROOT, { env: t.env });
    assertEquals(r.code, 0, r.stdout + r.stderr);
    assert(
      r.stdout.includes("warn  Consent needs renewing on the Keystand extension's page (me@example.com)") &&
        r.stdout.includes("Allow automation"),
      r.stdout,
    );
    await ext("automation-4");
    r = await tsCli(["doctor"], t.home, ROOT, { env: t.env });
    assertEquals(r.code, 0, r.stdout + r.stderr); // unpaired is a warning, not a fail
    assert(
      r.stdout.includes("ok    Consent: agreed 2026-12-07 on the Keystand extension's page (me@example.com)"),
      r.stdout,
    );
    // a wide-open config file is a warning with the fix
    await Deno.chmod(`${t.kr}/config.json`, 0o644);
    r = await tsCli(["doctor", "--json"], t.home, ROOT, { env: t.env });
    j = JSON.parse(r.stdout);
    const cfg = j.checks.find((x: any) => x.text.startsWith("config ok"));
    assertEquals([cfg.level, cfg.text, cfg.next], [
      "warn",
      "config ok (config.json, mode 0o644)",
      "chmod 600 ~/.keyrack/config.json",
    ]);
    assertEquals(r.code, 0);
    // a config that fails to load is a failure
    await Deno.writeTextFile(`${t.kr}/config.json`, "{nope");
    r = await tsCli(["doctor"], t.home, ROOT, { env: t.env });
    assertEquals(r.code, 1);
    assert(r.stdout.includes("fail  config: config.json is not valid JSON  -> fix ~/.keystand/config.json"), r.stdout);
  } finally {
    await t.stop();
  }
});
