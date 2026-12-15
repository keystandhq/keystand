// The extension's consent record (src/helper/consent.ts): POST /consent from the paired extension only (extension
// origin + pairing token), validated, stored in ~/.keystand/consents.json (0600) with the profile from the pairing
// and nothing else; GET /ext/settings (the popup's read-only autonomy line); `keystand doctor` shows the record.
// The helper runs in process on a random port; temp HOME only.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { startHelper } from "../../src/helper/server.ts";
import { autonomyOf, consentRow } from "../../src/helper/consent.ts";
import * as P from "../../src/core/policy.ts";

allowTestRoots();
const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
const EXT = { Origin: "chrome-extension://fakeextensionid" };
const PROFILE = "me@example.com";

async function boot() {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-consent-" });
  allowTestRoots(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(kr, { recursive: true });
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: REG,
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 1,
    jobSeconds: 5,
    feedEverySeconds: null,
    log: () => {},
  });
  const cli = (await Deno.readTextFile(`${kr}/next/cli.token`)).trim();
  const base = `http://127.0.0.1:${h.port}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { "X-Keystand": "1", "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null };
  };
  const token = "cd".repeat(32);
  await call("POST", "/pair/request", { code: "246810", token, profile: PROFILE, engine: 8, version: "1.0.0" }, EXT);
  assertEquals((await call("POST", "/pair/confirm", { code: "246810" }, { "X-Keystand-Token": cli })).status, 200);
  return { h, kr, cli, call, token };
}

const GOOD = { version: "automation-2", at: "2026-12-07T10:00:00.000Z", termsVersion: "2026-12-07" };

Deno.test("consent: POST /consent needs the paired extension (origin + token); the record is validated and minimal", async () => {
  const t = await boot();
  try {
    const paired = { ...EXT, "X-Keystand-Token": t.token };
    // who may record it: not unpaired, not the CLI, not a web origin, not without the extension origin
    assertEquals((await t.call("POST", "/consent", GOOD, EXT)).status, 403, "unpaired");
    assertEquals((await t.call("POST", "/consent", GOOD, { "X-Keystand-Token": t.token })).status, 403, "no origin");
    assertEquals((await t.call("POST", "/consent", GOOD, { "X-Keystand-Token": t.cli })).status, 403, "the CLI");
    assertEquals(
      (await t.call("POST", "/consent", GOOD, { Origin: "https://evil.example", "X-Keystand-Token": t.token })).status,
      403,
    );
    // validation
    for (
      const bad of [
        { ...GOOD, version: "Automation 1" },
        { ...GOOD, version: "x".repeat(40) },
        { ...GOOD, at: "yesterday" },
        { ...GOOD, at: "2019-01-01T00:00:00.000Z" },
        { ...GOOD, at: "2099-01-01T00:00:00.000Z" },
        { ...GOOD, termsVersion: "<script>" },
        {},
      ]
    ) assertEquals((await t.call("POST", "/consent", bad, paired)).status, 400, JSON.stringify(bad));
    // the body can't choose the profile or add fields
    const ok = await t.call("POST", "/consent", { ...GOOD, profile: "other@example.com", note: "hi" }, paired);
    assertEquals(ok.status, 200, JSON.stringify(ok.body));
    const file = `${t.kr}/consents.json`;
    const d = JSON.parse(await Deno.readTextFile(file));
    assertEquals(d.schema, "keystand.consents/1");
    assertEquals(d.consents.length, 1);
    const row = d.consents[0];
    assertEquals(Object.keys(row).sort(), ["agreedAt", "profile", "recordedAt", "termsVersion", "version"]);
    assertEquals([row.profile, row.version, row.termsVersion, row.agreedAt], [
      PROFILE,
      "automation-2",
      "2026-12-07",
      "2026-12-07T10:00:00.000Z",
    ]);
    assertEquals((await Deno.stat(file)).mode! & 0o777, 0o600);
    // agreeing again replaces the row for that profile and version
    await t.call("POST", "/consent", { ...GOOD, at: "2026-12-07T11:00:00.000Z" }, paired);
    const d2 = JSON.parse(await Deno.readTextFile(file));
    assertEquals(d2.consents.map((r: { agreedAt: string }) => r.agreedAt), ["2026-12-07T11:00:00.000Z"]);
    // the popup's autonomy line: the defaults ask before new keys; the record comes back too
    const s = await t.call("GET", "/ext/settings", undefined, { "X-Keystand-Token": t.token });
    assertEquals([s.status, s.body.autonomy, s.body.consent.version], [200, "ask", "automation-2"]);
    assertEquals((await t.call("GET", "/ext/settings")).status, 403, "paired extension only");
  } finally {
    await t.h.stop();
  }
});

Deno.test("consent: autonomyOf reads the effective policy (full = every trusted-defaults value; ask = new keys wait)", () => {
  assertEquals(autonomyOf(P.DEFAULTS), "ask");
  assertEquals(autonomyOf(P.deny()), "ask");
  const full = { ...P.DEFAULTS, ...P.PRESETS["trusted-defaults"] } as P.Policy;
  assertEquals(autonomyOf(full), "full");
  assertEquals(autonomyOf({ ...full, consent: "any" }), "full", "looser than the preset still counts");
  assertEquals(autonomyOf({ ...full, sign_up: false }), "custom");
  assertEquals(autonomyOf({ ...full, mint_approval: "terminal" }), "ask");
  assert(typeof consentRow("p", { version: "automation-2", at: "2026-12-07T10:00:00Z" }) === "object");
});
