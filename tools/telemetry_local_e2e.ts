// The anonymous telemetry end to end, on this machine only (docs/telemetry.md "Try it locally"): the real Worker under
// `wrangler dev --local` with a throwaway local D1, the real CLI code (src/core/telemetry.ts) sending real batches to
// it through the test-only transport (the production URL stays baked in; nothing here changes it), then the stored
// rows checked field by field. Never touches the remote D1 or deploys anything.
//
//   deno run -A tools/telemetry_local_e2e.ts [--keep] [--port N]
//
// Checks: migrations 0001-0003 apply (and 0003 cleans rows an older Worker stored); a batch is stored with exactly the
// documented columns; a bad batch is refused (400) and stores nothing; unknown fields and an older client's run id,
// hour and version tag are dropped; a private site is "other"; the 180-day purge (the cron, via /__scheduled) deletes
// only old rows; tools/telemetry_report.ts reads the result. Needs node/npx (wrangler@4 is fetched by npx).
import * as fs from "../src/core/fs.ts";
import * as S from "../src/core/telemetry_schema.ts";
import * as T from "../src/core/telemetry.ts";
import { report } from "./telemetry_report.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const WORKER = `${ROOT}telemetry/worker`;
const args = Deno.args;
const keep = args.includes("--keep");
const port = Number(args[args.indexOf("--port") + 1] || 0) || 8790 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${port}`;
const DAY = T.DAY_MS;

/** Exactly the columns docs/telemetry.md says a stored event has. */
export const EVENT_COLUMNS = [
  "id",
  "received_day",
  "ts",
  "action",
  "step",
  "outcome",
  "kind",
  "site",
  "store",
  "duration",
  "version",
  "os",
  "browser",
  "install_age",
  "first_key",
  "pages",
  "route",
  "stop",
  "t_run",
  "t_signin",
  "t_mail",
  "t_human",
  "steps",
  "retries",
  "failed_step",
  "account",
  "test",
];
export const BATCH_COLUMNS = ["id", "received_day", "version", "os", "install_age", "events"];

let failures = 0;
function check(ok: boolean, what: string) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
}

async function sh(cmd: string[], cwd = WORKER): Promise<string> {
  const p = await new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    cwd,
    env: { CI: "1" },
    stdout: "piped",
    stderr: "piped",
  })
    .output();
  const out = new TextDecoder().decode(p.stdout) + new TextDecoder().decode(p.stderr);
  if (!p.success) throw new Error(`${cmd.slice(0, 6).join(" ")} failed:\n${out}`);
  return out;
}
const wrangler = (a: string[], cwd = WORKER) => sh(["npx", "-y", "wrangler@4", ...a], cwd);

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
async function sql(persist: string, command: string, config = "wrangler.toml", cwd = WORKER): Promise<Row[]> {
  const out = await wrangler(
    [
      "d1",
      "execute",
      "keystand_telemetry",
      "--local",
      "--persist-to",
      persist,
      "--config",
      config,
      "--json",
      "--command",
      command,
    ],
    cwd,
  );
  const j = JSON.parse(out.slice(out.indexOf("[")));
  return j[j.length - 1].results as Row[];
}

const post = (body: string, ct = "application/json") =>
  fetch(`${BASE}/v1/events`, { method: "POST", headers: { "content-type": ct }, body });

// ---------------------------------------------------------------- 1. 0003 on rows an older Worker stored
async function legacyMigration(tmp: string) {
  const dir = `${tmp}/legacy`;
  await Deno.mkdir(`${dir}/mig`, { recursive: true });
  for (const f of ["0001_init.sql", "0002_run_details.sql"]) {
    await Deno.copyFile(`${WORKER}/migrations/${f}`, `${dir}/mig/${f}`);
  }
  const cfg = `name = "legacy"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "keystand_telemetry"\n` +
    `database_id = "00000000-0000-0000-0000-000000000000"\nmigrations_dir = "mig"\n`;
  await Deno.writeTextFile(`${dir}/wrangler.toml`, cfg);
  const persist = `${dir}/state`;
  await wrangler(["d1", "migrations", "apply", "keystand_telemetry", "--local", "--persist-to", persist], dir);
  await sql(
    persist,
    "INSERT INTO events (received_day, ts, action, step, outcome, kind, site, store, duration, version, os, browser, run, install_age, first_key) VALUES " +
      "('2026-12-07','2026-12-07T13:00:00Z','get','mint','ok',NULL,'acme-admin','env','<10s','2.0.0-phase4','macos','brave','0123456789abcdef','0',1)," +
      "('2026-12-07','2026-12-07T14:00:00Z','get','mint','ok',NULL,'openai','env','<10s','2.0.0','macos','chrome','fedcba9876543210','0',0);" +
      "INSERT INTO batches (received_day, version, os, install_age, events) VALUES ('2026-12-07','2.0.0-phase4','macos','0',2);",
    "wrangler.toml",
    dir,
  );
  await Deno.copyFile(`${WORKER}/migrations/0003_anonymous.sql`, `${dir}/mig/0003_anonymous.sql`);
  await wrangler(["d1", "migrations", "apply", "keystand_telemetry", "--local", "--persist-to", persist], dir);
  const rows = await sql(persist, "SELECT * FROM events ORDER BY site", "wrangler.toml", dir);
  const b = await sql(persist, "SELECT * FROM batches", "wrangler.toml", dir);
  check(rows.length === 2 && !("run" in rows[0]), "0003: the run column is gone from rows an older Worker stored");
  check(
    rows.every((r) => r.ts === "2026-12-07" && r.version === "2.0.0") && b[0].version === "2.0.0",
    "0003: day only, release version",
  );
  check(rows.map((r) => r.site).join() === "openai,other", "0003: a private site already stored became other");
  check(rows.every((r) => r.browser === "chrome"), "0003: brave stored as chrome");
  check(rows.every((r) => r.id > 2) && b[0].id > 1, "0003: old sequential ids replaced by random ones");
}

// ---------------------------------------------------------------- 2. the real CLI code -> the local Worker
async function oneInstall(sends: number[], plan: [number, string, Record<string, unknown>, number][]) {
  const home = Deno.realPathSync(await Deno.makeTempDir({ prefix: "ks-tel-home-" }));
  fs.allow(home); // a throwaway home, never the real ~/.keystand
  T.setTransportForTests(async (body) => {
    const r = await post(body);
    await r.body?.cancel();
    sends.push(r.status);
  });
  const now0 = Date.now() - 2 * DAY;
  try {
    for (const [day, action, notes, code] of plan) {
      T.begin(action);
      if (notes.result) T.noteResult(notes.result);
      else T.note(notes);
      await T.finish(
        {
          home,
          version: "2.0.0-phase4",
          now: now0 + day * DAY + 60_000,
          env: () => undefined,
          os: "darwin",
          warn: () => {},
        },
        code,
        notes.ms as number ?? 4000,
      );
    }
  } finally {
    T.setTransportForTests(null);
    await Deno.remove(home, { recursive: true });
  }
}

async function main() {
  const tmp = await Deno.makeTempDir({ prefix: "ks-tel-e2e-" });
  const persist = `${tmp}/state`;
  console.log(`local D1: ${persist}; worker: ${BASE}`);
  let dev: Deno.ChildProcess | null = null;
  try {
    await legacyMigration(tmp);
    await wrangler(["d1", "migrations", "apply", "keystand_telemetry", "--local", "--persist-to", persist]);
    check(true, "migrations 0001-0004 apply to an empty local D1");

    dev = new Deno.Command("npx", {
      args: [
        "-y",
        "wrangler@4",
        "dev",
        "--local",
        "--persist-to",
        persist,
        "--port",
        String(port),
        "--ip",
        "127.0.0.1",
        "--test-scheduled",
      ],
      cwd: WORKER,
      env: { CI: "1" },
      stdout: "null",
      stderr: "null",
    }).spawn();
    let up = false;
    for (let i = 0; i < 120 && !up; i++) {
      try {
        const r = await fetch(`${BASE}/`);
        await r.body?.cancel();
        up = r.status === 404;
      } catch { /* not yet */ }
      if (!up) await new Promise((r) => setTimeout(r, 500));
    }
    if (!up) throw new Error("wrangler dev did not come up");
    check(true, "wrangler dev --local is up (GET / -> 404)");

    // install A: a mint with sign-in details, a private recipe that hit a captcha, a list; the next day a failure
    // (which sends the day's batch). install B: a revoke, then the next day a list.
    const sends: number[] = [];
    const mint = {
      status: "ok",
      action: "minted",
      site: "openai",
      delivered: [{ store: "keychain" }, { store: "env", to: "/Users/someone/app/.env" }],
    };
    await oneInstall(sends, [
      [0, "get", {
        site: "openai",
        trace: {
          pages: ["login", "provider-chooser", "signed-in", "keys-page", "create-dialog", "key-revealed"],
          route: "sso-google",
          signin_ms: 5000,
          steps: 9,
          retries: 0,
        },
        ms: 45_000,
      }, 0],
      [0, "get", { result: mint }, 0],
      [0, "get", {
        site: "acme-admin",
        trace: {
          pages: ["login", "email-code-form", "captcha"],
          route: "email-code",
          stop: "captcha",
          mail_ms: 12_000,
          human_ms: 200_000,
        },
      }, 2],
      [0, "list", {}, 0],
      [
        1,
        "get",
        { site: "anthropic", kind: "needs-login", trace: { pages: ["login", "passkey"], stop: "passkey" } },
        2,
      ],
    ]);
    await oneInstall(sends, [
      [0, "revoke", { site: "groq", trace: { pages: ["keys-page", "revoke-dialog"], steps: 3 } }, 0],
      [1, "list", {}, 0],
    ]);
    check(sends.join() === "204,204", `two installs, one batch each, both accepted (${sends.join()})`);

    // a bad batch is refused whole; unknown fields and an older client's extras are dropped
    const good = JSON.parse(JSON.stringify({ schema: S.SCHEMA, events: [] }));
    const ev = {
      ts: "2026-12-07",
      action: "doctor",
      step: null,
      outcome: "ok",
      kind: null,
      site: null,
      store: null,
      duration: "<10s",
      version: "2.0.0",
      os: "linux",
      browser: "none",
      install_age: "30+",
      first_key: false,
      pages: [],
      route: null,
      stop: null,
      t_run: "<1s",
      t_signin: null,
      t_mail: null,
      t_human: null,
      steps: null,
      retries: null,
      failed_step: null,
      account: null,
      test: false,
    };
    const bad = await post(JSON.stringify({ ...good, events: [ev, { ...ev, site: "someone@example.com" }] }));
    check(bad.status === 400, `a batch with one bad event is refused whole (${bad.status})`);
    const bad2 = await post("{not json");
    const bad3 = await post(JSON.stringify({ ...good, events: [ev] }), "text/plain");
    check(
      bad2.status === 400 && bad3.status === 415,
      `not JSON -> 400, wrong type -> 415 (${bad2.status}, ${bad3.status})`,
    );
    const extra = await post(JSON.stringify({
      ...good,
      install_id: "SHOULD-NOT-BE-STORED",
      events: [{
        ...ev,
        ts: "2026-12-07T13:00:00Z",
        version: "2.0.0-acmecorp",
        run: "0123456789abcdef",
        ip: "203.0.113.7",
        email: "someone@example.com",
        site: "acme-internal",
        pages: ["login", "https://evil.example/"],
      }],
    }));
    check(
      extra.status === 204,
      `unknown fields and an older client's extras: accepted after dropping them (${extra.status})`,
    );
    for (const r of [bad, bad2, bad3, extra]) await r.body?.cancel();

    const events = await sql(persist, "SELECT * FROM events");
    const batches = await sql(persist, "SELECT * FROM batches");
    console.log(`stored: ${events.length} events, ${batches.length} batches`);
    check(
      events.length === 8 && batches.length === 3,
      "8 events (5 + 2 + 1) and 3 batch rows; nothing from the refused batches",
    );
    check(
      JSON.stringify(Object.keys(events[0])) === JSON.stringify(EVENT_COLUMNS),
      `event columns exactly: ${Object.keys(events[0]).join(", ")}`,
    );
    check(
      JSON.stringify(Object.keys(batches[0])) === JSON.stringify(BATCH_COLUMNS),
      `batch columns exactly: ${Object.keys(batches[0]).join(", ")}`,
    );
    const all = JSON.stringify([events, batches]);
    for (
      const s of [
        "acme",
        "SHOULD-NOT",
        "203.0.113.7",
        "example.com",
        "0123456789abcdef",
        "phase4",
        "evil",
        "/Users",
        "T13:",
      ]
    ) {
      check(!all.includes(s), `nothing stored contains ${JSON.stringify(s)}`);
    }
    check(
      events.every((e) => S.DAY_RE.test(e.ts) && S.VERSION_RE.test(e.version)),
      "every ts is a day, every version a release",
    );
    check(events.filter((e) => e.site === "other").length === 2, "the two private sites are stored as other");
    const ids = events.map((e) => e.id as number);
    check(
      ids.every((x) => x > 1000) && Math.max(...ids) - Math.min(...ids) > 1e9,
      "row ids are random, not a sequence",
    );
    const today = new Date().toISOString().slice(0, 10);
    check(
      events.every((e) => e.received_day === today) && batches.every((b) => b.received_day === today),
      "the only arrival time is the day",
    );
    check(events.filter((e) => e.first_key === 1).length === 1, "first_key once");

    // the 180-day purge: the daily cron (wrangler dev --test-scheduled exposes it at /__scheduled)
    await sql(
      persist,
      "INSERT INTO events (id, received_day, ts, action, outcome, duration, version, os, browser, install_age, first_key) VALUES " +
        "(11, date('now','-181 days'), date('now','-181 days'), 'list', 'ok', '<10s', '2.0.0', 'macos', 'none', '30+', 0)," +
        "(12, date('now','-179 days'), date('now','-179 days'), 'list', 'ok', '<10s', '2.0.0', 'macos', 'none', '30+', 0);" +
        "INSERT INTO batches (id, received_day, version, os, install_age, events) VALUES (13, date('now','-200 days'), '2.0.0', 'macos', '30+', 1);",
    );
    const cron = await fetch(`${BASE}/__scheduled?cron=17+3+*+*+*`);
    await cron.body?.cancel();
    const left = await sql(persist, "SELECT id FROM events WHERE id IN (11, 12)");
    const leftB = await sql(persist, "SELECT id FROM batches WHERE id = 13");
    const after = await sql(persist, "SELECT COUNT(*) AS n FROM events");
    check(
      cron.ok && left.map((r) => r.id).join() === "12" && leftB.length === 0,
      "the purge deleted the rows older than 180 days only",
    );
    check(after[0].n === 9, `the recent rows stay (${after[0].n} events)`);

    console.log("\n---- deno run -A tools/telemetry_report.ts --persist-to <the local D1>\n");
    const rep = await report({ remote: false, days: 30, persist });
    console.log(rep);
    check(rep.includes("Daily active installs") && rep.includes("captcha"), "the report reads the local D1");
  } finally {
    if (dev) {
      try {
        dev.kill("SIGTERM");
        await dev.status;
      } catch { /* gone */ }
      // npx leaves wrangler's own children (workerd) behind: stop the ones on this port
      await new Deno.Command("pkill", { args: ["-f", `--port ${port}`] }).output().catch(() => {});
    }
    if (!keep) await Deno.remove(tmp, { recursive: true }).catch(() => {});
  }
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
  Deno.exit(failures ? 1 : 0);
}

if (import.meta.main) await main();
