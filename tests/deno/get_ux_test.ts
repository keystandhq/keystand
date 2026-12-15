// What a get prints for an agent and a person (UX review of the Windows first run, 2026-12-15): no masked hint in
// --json, the recovery store under `backup` (not read_with), real .env loading advice per project kind, the .env's
// absolute path in the CLI output only, a progress line on stderr while a get waits, and every delivery marked
// written | already. No browser, no helper, no real store.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { forAgent, result } from "../../src/core/result.ts";
import { type ReadWith, splitBackup } from "../../src/helper/readwith.ts";
import { envHow, projectKind, runCommand } from "../../src/helper/projectplan.ts";
import { elapsedText, progress, withEnvPath, withProgress } from "../../src/cli/phase4.ts";
import { listJson } from "../../src/core/ledger.ts";
import { allowTestRoots } from "./_helpers.ts";
import { both, flowOf } from "./_flowkit.ts";

allowTestRoots();

Deno.test("--json: the masked hint is null in the envelope, its candidates and list --json; the rest is kept", () => {
  const e = { id: "abcd1234", label: "keystand-x", hint: "hf_abcd…wxyz", perms: null };
  const r = result("ok", { site: "x", entry: e, candidates: [{ key_id: "a", hint: "hf_abcd…wxyz", label: "l" }] });
  const a = forAgent(r);
  assertEquals([a.hint, a.candidates[0].hint, a.candidates[0].label, a.key_id], [null, null, "l", "abcd1234"]);
  assert("hint" in a, "the field stays (keystand.result/1 readers)");
  assertEquals(r.hint, "hf_abcd…wxyz", "the human text still has it");
  const doc = listJson([{ ...e, site: "x", status: "active", pointers: [] }]);
  assertEquals(doc.keys[0].hint, null);
  assertEquals(forAgent(null), null);
});

Deno.test("read_with: the recovery store goes under backup; alone, it stays (nothing reaches the app)", () => {
  const env: ReadWith = { store: "env", kind: "env_file", app_reads: true, file: ".env" };
  const net: ReadWith = {
    store: "wincred",
    kind: "none",
    app_reads: false,
    note: "Keystand cannot make your app read this",
  };
  const s = splitBackup([net, env]);
  assertEquals(s.read_with, [env]);
  assertEquals(s.backup, [{ store: "wincred", note: net.note! }]);
  const only = splitBackup([net]);
  assertEquals([only.read_with, only.backup], [[net], []]);
  const vault: ReadWith = { store: "bw", kind: "none", app_reads: false, note: "x" };
  assertEquals(splitBackup([vault, net]).read_with, [vault], "another store that doesn't reach the app stays");
});

Deno.test(".env advice: real commands per project kind, never `dotenv run`", async () => {
  for (const k of [null, "node", "deno", "python", "ruby", "go"] as const) {
    const h = envHow(".env", k);
    assert(!h.includes("dotenv run"), h);
    assert(h.includes(".env"), h);
  }
  assert(envHow(".env", "node").includes("node --env-file=.env"));
  assert(envHow(".env", "python").includes("load_dotenv()"));
  assert(envHow(".env", null).includes("many frameworks load .env themselves"));
  assertEquals(runCommand(["env"], { cmd: null, from: null, loads_env: "next" }).how, "next loads .env for you");
  const root = await Deno.makeTempDir();
  allowTestRoots(root);
  try {
    assertEquals(await projectKind(root), null);
    await Deno.writeTextFile(`${root}/requirements.txt`, "requests\n");
    assertEquals(await projectKind(root), "python");
    await Deno.writeTextFile(`${root}/package.json`, "{}");
    assertEquals(await projectKind(root), "node");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("get output: the env delivery carries the .env's absolute path (output only)", () => {
  const r = withEnvPath({
    delivered: [{ store: "keychain", to: "Keychain" }, { store: "env", to: ".env: X in project p-1 (.env)" }],
  }, "/work/app/.env");
  assertEquals(r.delivered.map((d: any) => d.path ?? null), [null, "/work/app/.env"]);
});

Deno.test("get progress: one stderr line per interval while it waits, none after", async () => {
  const lines: string[] = [];
  const c: any = { err: (s: string) => lines.push(s) };
  const was = progress.everyMs;
  progress.everyMs = 20;
  try {
    // the call ends once two lines are out (however slow the machine), then nothing more is said
    const v = await withProgress(c, "groq", async () => {
      while (lines.length < 2) await new Promise((r) => setTimeout(r, 5));
      return 7;
    });
    assertEquals(v, 7);
    const n = lines.length;
    assert(lines[0].startsWith("keystand: still working on the groq key in Chrome ("), lines[0]);
    await new Promise((r) => setTimeout(r, 60));
    assertEquals(lines.length, n, "stopped when the call returned");
  } finally {
    progress.everyMs = was;
  }
  assertEquals([elapsedText(30_000), elapsedText(90_000), elapsedText(120_000)], ["30 s", "1 min 30 s", "2 min"]);
});

// A reuse rewrote .env but said nothing, while the Keychain row had already: true (E/101-get2). Every row says which.
both("get: every delivery is marked write written | already; the recovery copy is under backup", async (w) => {
  const KEY = "ex_" + crypto.randomUUID().replaceAll("-", "") + "Zz".repeat(15);
  const fl = await flowOf(w);
  const get = () =>
    fl.get("example", {
      varName: "EXAMPLE_API_KEY",
      envFile: `${w.proj}/.env`,
      recipe: null,
      check: null,
      mint: () => Promise.resolve({ key: KEY, account: "user@example.com" }),
      label: "l1",
      prefix: "ex_",
    });
  const a = await get();
  assertEquals(a.action, "minted", JSON.stringify(a));
  assertEquals(a.delivered.map((d: any) => [d.store, d.write]), [["keychain", "written"], ["env", "written"]]);
  assertEquals(a.read_with.map((r: any) => r.store), ["env"]);
  assertEquals(a.backup.map((r: any) => r.store), ["keychain"]);
  const b = await get();
  assertEquals(b.action, "reused");
  assertEquals(b.delivered.map((d: any) => [d.store, d.write, d.already ?? false]), [
    ["keychain", "already", true],
    ["env", "written", false],
  ]);
});
