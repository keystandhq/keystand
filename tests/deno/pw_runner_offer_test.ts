// `keystand pair playwright` when keystand-playwright is missing or left behind by an old update (src/cli/pwrunner.ts).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots } from "./_helpers.ts";
import { ensureRunner, type RunnerDeps, runnerState } from "../../src/cli/pwrunner.ts";

allowTestRoots();

const at = (files: Record<string, number>, answer: string | null = "n") => {
  const said: string[] = [], asked: string[] = [], fetched: string[] = [];
  const d: RunnerDeps = {
    compiled: true,
    binDir: "/bin-dir",
    version: "9.9.9",
    target: "darwin-arm64",
    windows: false,
    fetchBytes: (url) => {
      fetched.push(url);
      return Promise.reject(new Error("offline in this test"));
    },
    mtime: (p) => Promise.resolve(files[p] ?? null),
    onPath: () => Promise.resolve(null),
    ask: (q) => (asked.push(q), answer),
    say: (s) => void said.push(s),
  };
  return { d, said, asked, fetched };
};
const K = "/bin-dir/keystand", P = "/bin-dir/keystand-playwright", HOUR = 3600_000;

Deno.test("runner: present and as new as keystand is ok; absent is missing; much older is old", async () => {
  assertEquals(await runnerState(at({ [K]: 5 * HOUR, [P]: 5 * HOUR }).d), "ok");
  assertEquals(await runnerState(at({ [K]: 5 * HOUR }).d), "missing");
  assertEquals(await runnerState(at({ [K]: 5 * HOUR, [P]: HOUR }).d), "old");
  assertEquals(await runnerState({ ...at({}).d, compiled: false }), "ok");
});

Deno.test("runner: nothing is downloaded without a yes", async () => {
  for (const answer of ["n", "no", null]) {
    const t = at({ [K]: HOUR }, answer);
    assertEquals(await ensureRunner(t.d), false);
    assertEquals([t.asked.length, t.fetched.length], [1, 0]);
  }
});

Deno.test("runner: a yes downloads this version's release, and a failure says what to do", async () => {
  const t = at({ [K]: HOUR }, "");
  assertEquals(await ensureRunner(t.d), false);
  assert(t.fetched[0].endsWith("/download/v9.9.9/SHA256SUMS"), t.fetched[0]);
  assert(t.said.some((s) => s.includes("install.sh")), t.said.join("\n"));
});

Deno.test("runner: on Windows the answer is the installer, with no download", async () => {
  const t = at({}, "y");
  assertEquals(await ensureRunner({ ...t.d, windows: true, target: null }), false);
  assertEquals(t.fetched.length, 0);
  assert(t.said.some((s) => s.includes("install.ps1")));
});

Deno.test("runner: `keystand update` with nothing newer to install still adds it, and --check never does", async () => {
  const { cmdUpdate } = await import("../../src/cli/update.ts");
  const home = await Deno.makeTempDir();
  const fs = await import("../../src/core/fs.ts");
  fs.allow(home);
  let asked = 0;
  const deps = {
    report: () =>
      Promise.resolve({
        channel: "curl",
        command: "keystand update",
        cli: { current: "9.9.9", latest: "9.9.9", updateAvailable: false, required: false },
        extension: { latest: null },
      }),
    helper: () => Promise.resolve(null),
    fixRunner: () => Promise.resolve(void asked++),
  };
  const c = { home, out: () => {}, err: () => {} };
  // deno-lint-ignore no-explicit-any
  await cmdUpdate(c as any, {}, deps as any);
  assertEquals(asked, 1);
  // deno-lint-ignore no-explicit-any
  await cmdUpdate(c as any, { "--check": true }, deps as any);
  assertEquals(asked, 1);
  await Deno.remove(home, { recursive: true });
});
