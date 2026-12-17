// A Playwright get whose runner can't be started made nothing, so it leaves no pending row; a run that started keeps its
// row unless it says it stopped before the create step. And Playwright has no Keystand popup: nothing points at one.
// Placeholder values; no browser, no 8798, no ~/.keystand.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { fakeTest } from "./_fakes.ts";
import * as fs from "../../src/core/fs.ts";
import { revokePopupAdvice } from "../../src/cli/phase4.ts";
import { flowFor, getRoute } from "../../src/helper/phase4.ts";
import type { Spawn } from "../../src/helper/pwjob.ts";
import { startHelper } from "../../src/helper/server.ts";
import { recordTerminalConsent } from "../../src/helper/consent.ts";

allowTestRoots();
type Obj = Record<string, any>;
const PW = { profile: "Default", at: "2026-12-17T00:00:00Z", where: "environment" };

/** One get through the helper with `spawn` as the runner: the answer and the ledger rows it left. */
async function getWith(home: string, spawn: Spawn, times = 1) {
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(
    `${kr}/browser.json`,
    JSON.stringify({ backend: "playwright", playwright: { ...PW, runner: { dir: home, deno: "/fake/deno" } } }),
  );
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ policy: { mint_approval: "trusted" } }));
  await recordTerminalConsent(kr, "2026-12-14");
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`)),
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
    pwSpawn: spawn,
  } as any);
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
  try {
    let body: Obj = {};
    for (let i = 0; i < times; i++) {
      try {
        [, body] = await getRoute(h, { site: "maptiler", env: `${proj}/.env`, cwd: proj }) as [number, Obj];
      } catch (x) {
        body = { threw: String(x) }; // the server answers 500; the ledger is what is asserted
      }
    }
    const fl = await flowFor(kr);
    try {
      return { body, rows: await fl.ledger.load() as Obj[] };
    } finally {
      (fl.ledger.inner as any).close?.();
    }
  } finally {
    await h.stop();
  }
}

const says = (o: Obj): Spawn => () =>
  Promise.resolve({ out: JSON.stringify(o) + "\n", err: "", code: 1, timedOut: false });

fakeTest("get: a runner that can't be started leaves no pending row, however often it is tried", async (f) => {
  // every start is refused by the OS: the recorded checkout, and keystand-playwright if this machine has one
  const { body, rows } = await getWith(f.home, () => Promise.reject(new Deno.errors.NotFound("no such file")), 3);
  assert(JSON.stringify(body).includes("keystand-playwright"), JSON.stringify(body));
  assertEquals(rows, []);
});

for (
  const [name, spawn] of [
    ["a runner that claims no-runner itself", says({ error: "x", errorInfo: { kind: "no-runner", step: null } })],
    [
      "a runner that claims it never ran",
      says({ neverRan: true, error: "x", errorInfo: { kind: "no-runner", step: null } }),
    ],
    ["a runner that failed with no step", says({ error: "x", errorInfo: { kind: "step-failed", step: null } })],
    ["a runner that gave no answer", () => Promise.resolve({ out: "", err: "", code: 137, timedOut: false })],
    ["a runner that ran out of time", () => Promise.resolve({ out: "", err: "", code: 1, timedOut: true })],
    ["a runner lost after it started", () => Promise.reject(new Error("lost the child"))],
  ] as [string, Spawn][]
) {
  fakeTest(`get: ${name} may have made a key, so its pending row stays`, async (f) => {
    let calls = 0;
    const { rows } = await getWith(f.home, (...a) => (calls++, spawn(...a)));
    assertEquals(calls, 1); // never retried
    assertEquals(rows.map((e) => [e.site, e.status]), [["maptiler", "pending"]]);
    assert(String(rows[0].note).includes("may have minted"));
  });
}

fakeTest("get: a Playwright run that stopped after the create click is finished by hand without a popup", async (f) => {
  const { body } = await getWith(f.home, says({ error: "x", errorInfo: { kind: "no-key", step: 999 } }));
  const said = String(body.result?.human?.action);
  assert(said.startsWith("Finish by hand:") && said.includes("keystand add maptiler"), JSON.stringify(body));
  assert(!/popup/i.test(said), said);
});

Deno.test("revoke: no popup advice on Playwright, except for a key discover found", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-advice-" });
  allowTestRoots(home);
  try {
    const ours = { id: "a", origin: "created" };
    assert((await revokePopupAdvice(home, home, ours))?.includes("Keystand popup"));
    await fs.writeAtomic0600(`${home}/browser.json`, JSON.stringify({ backend: "playwright", playwright: PW }));
    assertEquals(await revokePopupAdvice(home, home, ours), null);
    const found = { id: "b", origin: "discovered", valueKnown: false, matchedBy: "discover" };
    assert((await revokePopupAdvice(home, home, found))?.includes("Keystand popup"));
    await Deno.writeTextFile(`${home}/.keystand.json`, JSON.stringify({ browser: "keystand" }));
    assert((await revokePopupAdvice(home, home, ours))?.includes("Keystand popup"));
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});
