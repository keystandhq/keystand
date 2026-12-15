// The maintainers' dev test log (src/core/devlog.ts; uploading it: keystand-internal docs/devlog.md): off unless its
// file exists, local only, allowlisted fields, and fed by every command telemetry follows (even with telemetry off).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, tempHome } from "./_helpers.ts";
import * as DL from "../../src/core/devlog.ts";
import * as T from "../../src/core/telemetry.ts";

allowTestRoots();

const lines = async (home: string) => {
  try {
    return (await Deno.readTextFile(`${home}/${DL.FILE}`)).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const on = async (home: string, cfg: Record<string, unknown> = {}) => {
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify(cfg));
  await Deno.writeTextFile(`${home}/${DL.FILE}`, "", { mode: 0o600 }); // the switch: the file exists
};
const base = {
  at: "2026-12-15T10:00:00Z",
  source: "cli",
  subject: "site",
  target: "openai",
  action: "get",
  outcome: "ok",
  version: "0.3.0-dev",
};

Deno.test("devlog: off unless the file exists (a regular file, never a link); no config key needed", async () => {
  const home = await tempHome();
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ devlog: true }));
  assertEquals(await DL.append(home, base), false);
  assert(!(await Deno.stat(`${home}/${DL.FILE}`).catch(() => null)), "never creates the file itself");
  const elsewhere = await tempHome();
  await Deno.writeTextFile(`${elsewhere}/x.jsonl`, "");
  await Deno.symlink(`${elsewhere}/x.jsonl`, `${home}/${DL.FILE}`);
  assertEquals(await DL.append(home, base), false);
  assertEquals(await Deno.readTextFile(`${elsewhere}/x.jsonl`), "");
});

Deno.test("devlog: on, a 0600 line of allowlisted fields; anything else dropped", async () => {
  const home = await tempHome();
  await on(home, { machine_label: "dev-mac" });
  assert(await DL.append(home, { ...base, key_id: "a1b2c3d4", hint: "sk-abcd…wxyz", account: "me@example.com" }));
  assert(await DL.append(home, { ...base, kind: "has space", detail: "https://example.com/x?y", key_id: "../x" }));
  assertEquals(await DL.append(home, { ...base, target: "../etc" }), false); // a bad required field: no line
  assertEquals(await DL.append(home, { ...base, outcome: "great" }), false);
  const [a, b] = await lines(home);
  assertEquals(Object.keys(a).sort(), [
    "action",
    "at",
    "detail",
    "id",
    "key_id",
    "kind",
    "machine",
    "minted",
    "ms",
    "outcome",
    "route",
    "schema",
    "source",
    "step",
    "stop",
    "store",
    "subject",
    "target",
    "version",
  ]);
  assertEquals([a.schema, a.target, a.key_id, a.machine, a.at], [
    DL.SCHEMA,
    "openai",
    "a1b2c3d4",
    "dev-mac",
    "2026-12-15T10:00:00.000Z",
  ]);
  assertEquals([b.kind, b.detail, b.key_id], [null, null, null]);
  assertEquals((await Deno.stat(`${home}/${DL.FILE}`)).mode! & 0o777, 0o600);
  assertEquals((await lines(home)).length, 2);
});

Deno.test("devlog: a command's result is logged with its site, ledger id and mint, telemetry off or on", async () => {
  const home = await tempHome();
  await on(home);
  const noTelemetry = (k: string) => (k === "KEYSTAND_TELEMETRY" ? "0" : undefined);
  T.begin("get");
  T.noteResult({
    schema: "keystand.result/1",
    status: "ok",
    action: "minted",
    site: "my-private-site",
    key_id: "0f1e2d3c",
    delivered: [{ store: "env", to: "/Users/me/app/.env" }],
    pending: [],
  });
  await T.finish({ home, version: "0.3.0-dev", env: noTelemetry, os: "darwin" }, 0, 4_200);
  T.begin("list"); // names no site or store: no line
  await T.finish({ home, version: "0.3.0-dev", env: noTelemetry, os: "darwin" }, 0, 10);
  const [r, ...rest] = await lines(home);
  assertEquals(rest, []);
  assertEquals([r.source, r.subject, r.target, r.action, r.outcome, r.step, r.key_id, r.minted, r.store, r.ms], [
    "cli",
    "site",
    "my-private-site",
    "get",
    "ok",
    "mint",
    "0f1e2d3c",
    true,
    "env",
    4200,
  ]);
  assert(!JSON.stringify(r).includes("/Users/me"), "no path");
});

Deno.test("devlog: tools/devlog_live.ts turns live store summaries into store lines", async () => {
  const home = await tempHome();
  await on(home);
  const out = [
    "onecli ...",
    "  onecli: status=ok store=ok delete=ok",
    "  authsome: status=ok store=FAIL argv_clean=ok",
    "  skipped: no doppler",
    "  bogus line: with text",
  ].join("\n");
  const p = new Deno.Command(Deno.execPath(), {
    args: ["run", "--no-prompt", "--allow-read", "--allow-write", `${ROOT}/tools/devlog_live.ts`, home],
    stdin: "piped",
    stdout: "null",
    stderr: "null",
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(out));
  await w.close();
  assertEquals((await p.status).code, 0);
  const rs = await lines(home);
  assertEquals(rs.map((r) => [r.source, r.subject, r.target, r.action, r.outcome, r.step, r.detail]), [
    ["live_stores", "store", "onecli", "live", "ok", null, "3 steps"],
    ["live_stores", "store", "authsome", "live", "error", "store", "failed: store"],
  ]);
});
