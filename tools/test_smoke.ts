// The browser smoke set (tests/deno/_pw_tier.ts), one `deno test` process per test, several at a time. A test that
// doesn't run exactly once and pass is a failure, so a renamed test can't drop out of the gate.
//   KEYSTAND_PW_CORE=<playwright-core/index.mjs> deno run --no-prompt --allow-read --allow-write --allow-run --allow-env tools/test_smoke.ts
import { SMOKE } from "../tests/deno/_pw_tier.ts";

if (!Deno.env.get("KEYSTAND_PW_CORE") && !Deno.env.get("KEYSTAND_PW_LIVE")) {
  console.error("browser smoke: set KEYSTAND_PW_CORE=<path to playwright-core/index.mjs>");
  Deno.exit(1);
}
const jobs = Math.max(1, Number(Deno.env.get("KEYSTAND_PW_JOBS")) || 4);
const queue = [...SMOKE];
const failed: string[] = [];
const t0 = Date.now();
const dec = new TextDecoder();
async function worker() {
  for (let j = queue.shift(); j; j = queue.shift()) {
    const [file, name] = j;
    const t = Date.now();
    const sandbox = await Deno.makeTempDir({ prefix: "keystand-testrun-" });
    let o: Deno.CommandOutput;
    try {
      o = await new Deno.Command(Deno.execPath(), {
        // -A as `deno task test-pw`: Playwright starts Chrome and talks to it
        args: ["test", "-A", "--filter", `/^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`, `tests/deno/${file}`],
        // anonymous telemetry off (docs/telemetry.md): a smoke run is ours, never a user's
        env: { TMPDIR: sandbox, KEYSTAND_DEV: "1", DO_NOT_TRACK: "1", KEYSTAND_TELEMETRY: "0" },
        stdout: "piped",
        stderr: "piped",
      }).output();
    } finally {
      await Deno.remove(sandbox, { recursive: true }).catch(() => {});
    }
    const out = dec.decode(o.stdout) + dec.decode(o.stderr);
    // deno-lint-ignore no-control-regex
    const ok = o.code === 0 && /\b1 passed[^|\n]*\| 0 failed/.test(out.replace(/\x1b\[[0-9;]*m/g, ""));
    console.log(`${ok ? "ok    " : "FAILED"} ${String(Math.round((Date.now() - t) / 1000)).padStart(3)}s  ${name}`);
    if (!ok) {
      failed.push(name);
      console.log(out);
    }
  }
}
await Promise.all(Array.from({ length: jobs }, worker));
console.log(
  `browser smoke: ${SMOKE.length - failed.length}/${SMOKE.length} passed in ${Math.round((Date.now() - t0) / 1000)}s` +
    (failed.map((n) => `\n  failed: ${n}`).join("")),
);
Deno.exit(failed.length ? 1 : 0);
