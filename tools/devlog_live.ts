// tools/live_stores.sh pipes its test output here: one keystand.devlog/1 line per store tested, in the maintainer's
// own ~/.keystand/devlog.jsonl, only when that file exists (src/core/devlog.ts). Reads the
// lifecycle's summary lines ("  <store>: step=ok step=FAIL ..."), so nothing but store and step names is kept.
//   deno run --allow-read --allow-write --allow-env tools/devlog_live.ts <data dir> < test-output
import * as DL from "../src/core/devlog.ts";
import * as fs from "../src/core/fs.ts";

const home = Deno.args[0];
if (!home) Deno.exit(2);
fs.allow(home); // the file guard (src/core/fs.ts): this one data dir
const version = JSON.parse(Deno.readTextFileSync(new URL("../deno.json", import.meta.url))).version + "-dev";
const text = new TextDecoder().decode(await new Response(Deno.stdin.readable).arrayBuffer());
const now = new Date().toISOString();
let n = 0;
for (const line of text.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
  const m = line.match(/^\s{2}([a-z0-9_-]+): ((?:[a-z0-9_]+=(?:ok|FAIL)\s*)+)$/);
  if (!m) continue;
  const steps = m[2].trim().split(/\s+/).map((x) => x.split("="));
  const failed = steps.filter(([, v]) => v === "FAIL").map(([k]) => k);
  const ok = await DL.append(home, {
    at: now,
    source: "live_stores",
    subject: "store",
    target: m[1].replace(/_/g, "-"),
    action: "live",
    outcome: failed.length ? "error" : "ok",
    kind: failed.length ? "step-failed" : null,
    step: failed[0] ?? null,
    version,
    detail: failed.length ? `failed: ${failed.join(",")}` : `${steps.length} steps`,
  });
  if (ok) n++;
}
if (n) console.log(`live: ${n} result(s) added to the dev log`);
