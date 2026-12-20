// The Deno suite, one `deno test` process per test file, several at a time (deno task test / test:quick).
//
// Why processes and not `deno test --parallel`: --parallel runs the files as workers inside ONE process, and many
// tests set HOME, PATH or KEYSTAND_* with Deno.env.set or Deno.chdir for their duration (tests/deno/_fakes.ts
// withFakeEnv and others). Those are process-wide, so one file restoring the real HOME while another runs could
// point it at the real ~/.keystand. A process per file keeps every file's env, cwd and module state its own; the
// rest is already per test (temp HOMEs, ports picked by the OS, fake CLIs in the temp HOME).
//
//   deno task test                     every file (CI, before a push)
//   deno task test:quick               the quick tier: every file except SLOW below (the dev loop)
//   deno task test:quick tests/deno/rotate_test.ts   ... plus the files you touched
//   deno task test -- --jobs 4         fewer at a time (default: the CPU count, at most 8)
//   deno task test -- --serial         the old way: one `deno test` over the whole folder
//   deno task test -- --retry-flaky    a RETRY_FLAKY file that failed runs once more, alone (the release gate)

export const DIR = "tests/deno";

/** Files left out of the quick tier: the frozen-golden suites (what the removed Python build answered), end-to-end
 * runs through the real extension under Node, and suites that spawn hundreds of fake-CLI processes. Each rule they
 * guard has a fast test in the quick tier where one is named after the colon; the full tier runs them all. */
export const SLOW: Record<string, string> = {
  "diff_test.ts": "lint/ledger/CLI goldens (60 s; lint mutation corpus): lint rules are in lint_test",
  "diff4_test.ts": "every JSON command against the frozen Python run (16 s)",
  "differences_test.ts": "the recorded TS/Python differences (9 s)",
  "dryrun_test.ts": "get --dry-run goldens for every recipe (15 s)",
  "init_up_test.ts": "init/up/copy goldens on fixture repos (45 s): onboarding rules are in onboard_test",
  "phase3_e2e_test.ts": "MCP -> helper -> real background.js e2e (50 s; approval timeouts)",
  "phase4_e2e_test.ts": "get -> check -> revoke e2e through the real background.js (60 s)",
  "rotate_test.ts": "the rotate state machine on both ledgers (45 s)",
  "multi_machine_test.ts": "vault facts across machines (30 s): the row gate is in facts_test",
  "stores_contract_test.ts":
    "every store's contract via fake CLIs (50 s): Secret/runner/redaction are in stores_core_test",
  "facts_stores_test.ts": "facts in every store (12 s)",
  "profiles_test.ts": "profiles/doctor goldens (13 s): profilePolicy loosening is in policy_test",
  "carry_perms_test.ts": "perms through adoption on 4 stores x 2 ledgers (36 s; the perms rules are in it too)",
  "carry_labels_test.ts": "label picks through the CLI (13 s): label globs are in ledger_test",
  "trust_eval_test.ts": "every canary audited on its own tree copy (20 s): audit drift detection is in audit_test",
};

/** In the quick tier only, these files run just the tests matching the filter. flow_test runs every case on both
 * ledgers ([db], the default, and the legacy [json]); quick runs the [db] half. */
export const QUICK_FILTER: Record<string, string> = {
  "flow_test.ts": "/\\[db\\]$/",
  "rotate_opref_test.ts": "/^(?!.*\\[json\\]$)/",
};

/** Slowest first, so the long files don't start last (rough seconds from a serial run). */
const WEIGHT: Record<string, number> = {
  "phase4_e2e_test.ts": 62,
  "diff_test.ts": 60,
  "flow_test.ts": 55,
  "stores_contract_test.ts": 50,
  "phase3_e2e_test.ts": 50,
  "init_up_test.ts": 45,
  "rotate_test.ts": 45,
  "carry_perms_test.ts": 36,
  "multi_machine_test.ts": 30,
  "helper_test.ts": 26,
  "diff4_test.ts": 17,
  "learn_test.ts": 16,
  "profiles_test.ts": 10,
  "where_test.ts": 8,
};

/** With --retry-flaky (the release gate), a file on this list that failed in the pool runs once more, alone, after
 * the pool, and counts as passed if that run passes ("passed on retry: <file>", its first output kept in the log).
 * Only files seen failing under load (store readiness probes and fake-CLI starts timing out) belong here. A failure
 * of any other file (lint, audit, pii, recipes_lock, trust_eval, every revoke and store-rule file ...) is final. */
export const RETRY_FLAKY = new Set([
  "diff4_test.ts",
  "add_test.ts",
  "stores_contract_test.ts",
  "init_up_test.ts",
  "manual_test.ts",
  "get_timeout_test.ts",
  "where_test.ts",
  "binary_test.ts",
  "profiles_test.ts",
]);

const PERMS = [
  "--no-prompt",
  "--allow-read",
  "--allow-write",
  "--allow-env",
  "--allow-run",
  "--allow-net=127.0.0.1",
  "--allow-sys=hostname,osRelease",
];

/** Every test process (and every CLI it starts, unless it clears the env) has anonymous telemetry off: our own test
 * runs must never reach telemetry.keystand.dev (docs/telemetry.md). The documented off switches; env only turns it off. */
const QUIET = { DO_NOT_TRACK: "1", KEYSTAND_TELEMETRY: "0" };

function base(f: string): string {
  return f.split("/").pop()!;
}

async function allFiles(): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(DIR)) if (e.isFile && e.name.endsWith("_test.ts")) out.push(`${DIR}/${e.name}`);
  return out.sort();
}

async function main(argv: string[]): Promise<number> {
  let quick = false, serial = false, retryFlaky = false, jobs = Math.min(8, navigator.hardwareConcurrency || 4);
  const extra: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--quick") quick = true;
    else if (a === "--serial") serial = true;
    else if (a === "--retry-flaky") retryFlaky = true;
    else if (a === "--jobs" || a === "-j") jobs = Math.max(1, Number(argv[++i]) || 1);
    else if (a.startsWith("--jobs=")) jobs = Math.max(1, Number(a.slice(7)) || 1);
    else if (a === "--list-slow") {
      for (const [f, why] of Object.entries(SLOW)) console.log(`${f}: ${why}`);
      return 0;
    } else if (a.startsWith("-")) {
      console.error(`unknown option ${a}`);
      return 1;
    } else extra.push(a.startsWith("./") ? a.slice(2) : a);
  }
  const deno = Deno.execPath();
  if (serial) {
    const sandbox = await Deno.makeTempDir({ prefix: "keystand-testrun-" });
    try {
      const p = new Deno.Command(deno, {
        args: ["test", ...PERMS, ...(extra.length ? extra : [`${DIR}/`])],
        env: { TMPDIR: sandbox, ...QUIET },
      }).spawn();
      return (await p.status).code;
    } finally {
      await Deno.remove(sandbox, { recursive: true }).catch(() => {});
    }
  }
  let files = await allFiles();
  if (quick) files = files.filter((f) => !(base(f) in SLOW));
  else if (extra.length) files = [];
  for (const f of extra) if (!files.includes(f)) files.push(f);
  files.sort((a, b) => (WEIGHT[base(b)] ?? 0) - (WEIGHT[base(a)] ?? 0) || a.localeCompare(b));

  const t0 = performance.now();
  const queue = [...files];
  const failed: { file: string; out: string }[] = [];
  const counts = new Map<string, { passed: number; ignored: number; tests: number }>();
  const dec = new TextDecoder();
  async function runFile(f: string): Promise<{ ok: boolean; out: string; secs: string; filter: string | false }> {
    const t = performance.now();
    const filter = quick && !extra.includes(f) && QUICK_FILTER[base(f)];
    const args = ["test", ...PERMS, ...(filter ? ["--filter", filter] : []), f];
    // Each file gets its own TMPDIR, deleted afterwards, so whatever a test (or a CLI it spawned) leaves behind
    // is removed even when the test fails; nothing piles up in the user temp dir.
    const sandbox = await Deno.makeTempDir({ prefix: "keystand-testrun-" });
    let o: Deno.CommandOutput;
    try {
      o = await new Deno.Command(deno, { args, stdout: "piped", stderr: "piped", env: { TMPDIR: sandbox, ...QUIET } })
        .output();
    } finally {
      await Deno.remove(sandbox, { recursive: true }).catch(() => {});
    }
    const out = dec.decode(o.stdout) + dec.decode(o.stderr);
    // deno-lint-ignore no-control-regex
    const plain = out.replace(/\x1b\[[0-9;]*m/g, "");
    const m = plain.match(/(\d+) passed[^|\n]*\| (\d+) failed(?: \| (\d+) ignored)?/);
    if (m) {
      counts.set(f, {
        passed: Number(m[1]),
        ignored: Number(m[3] ?? 0),
        tests: Number(m[1]) + Number(m[2]),
      });
    }
    const secs = ((performance.now() - t) / 1000).toFixed(1).padStart(6);
    return { ok: o.code === 0, out, secs, filter };
  }
  async function worker() {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const r = await runFile(f);
      console.log(`${r.ok ? "ok    " : "FAILED"} ${r.secs}s  ${f}${r.filter ? ` (only ${r.filter})` : ""}`);
      if (!r.ok) failed.push({ file: f, out: r.out });
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, worker));
  // --retry-flaky: each listed file that failed in the pool runs once more, alone (nothing else running), in the
  // pool's order. Its first run's output stays in the log; a second failure is final and both outputs are shown.
  const retried: string[] = [];
  if (retryFlaky) {
    for (const x of [...failed]) {
      if (!RETRY_FLAKY.has(base(x.file))) continue;
      const r = await runFile(x.file);
      if (r.ok) {
        failed.splice(failed.indexOf(x), 1);
        retried.push(x.file);
        console.log(`passed on retry: ${x.file} (${r.secs.trim()}s alone)`);
        console.log(`\n========== ${x.file} (first run, failed; passed on retry) ==========\n${x.out}`);
      } else {
        console.log(`FAILED ${r.secs}s  ${x.file} (retry, alone): final`);
        x.out += `\n========== ${x.file} (retry, alone, failed again) ==========\n${r.out}`;
      }
    }
  }
  for (const { file, out } of failed) console.log(`\n========== ${file} ==========\n${out}`);
  let passed = 0, ignored = 0, tests = 0;
  for (const c of counts.values()) [passed, ignored, tests] = [passed + c.passed, ignored + c.ignored, tests + c.tests];
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  const tier = quick ? "quick tier" : extra.length ? "selected files" : "full suite";
  console.log(
    `\n${tier}: ${files.length} files, ${tests} tests, ${passed} passed, ${failed.length} file(s) failed, ` +
      `${ignored} ignored, ${secs}s with ${jobs} at a time` +
      (retried.length ? `\npassed on retry: ${retried.join(" ")}` : "") +
      (failed.length ? `\nfailed: ${failed.map((f) => f.file).join(" ")}` : ""),
  );
  return failed.length ? 1 : 0;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
