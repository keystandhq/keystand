// `keystand get` before setup: no consent says `keystand setup` (reason no_consent), consent with nothing paired says the
// pair commands (reason not_paired); never "approve in the Keystand popup" to someone with no popup (src/helper/phase4.ts).
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, tempHome } from "./_helpers.ts";
import { NO_CONSENT, notPaired, setupGap } from "../../src/helper/phase4.ts";
import { EXT_RENEW_TEXT, recordConsent, recordTerminalConsent } from "../../src/helper/consent.ts";
import { PAIR_EXT_CMD, PAIR_PW_CMD } from "../../src/cli/chromes.ts";
import type { Helper } from "../../src/helper/server.ts";

const fake = (home: string, paired = 0, connected = 0) =>
  ({
    o: { home },
    paired: Array.from({ length: paired }, (_, i) => ({ profile: `p${i}` })),
    connected: () => Array.from({ length: connected }, (_, i) => `p${i}`),
  }) as unknown as Helper;

async function home(): Promise<string> {
  const h = await Deno.realPath(await tempHome());
  allowTestRoots(h);
  return h;
}

Deno.test("get before setup: no consent anywhere -> no_consent, with keystand setup", async () => {
  const h = await home();
  const gap = await setupGap(fake(h), false);
  assertEquals(gap?.reason, "no_consent");
  assert(String(gap?.error).includes("Run `keystand setup`") && !/popup/i.test(String(gap?.error)), gap?.error);
  assertEquals(gap, NO_CONSENT);
  // an api recipe (no browser step) still needs the consent
  assertEquals((await setupGap(fake(h), false, true))?.reason, "no_consent");
});

Deno.test("get with the consent but nothing paired -> not_paired, both pair commands; api recipes go on", async () => {
  const h = await home();
  await recordTerminalConsent(h, "2026-12-17", Date.parse("2026-12-20T10:00:00Z"));
  const gap = await setupGap(fake(h), false);
  assertEquals(gap?.reason, "not_paired");
  assert(String(gap?.error).includes(PAIR_EXT_CMD), gap?.error);
  assertEquals(await setupGap(fake(h), false, true), null, "no browser step, nothing to pair");
  assert(String(notPaired("darwin").error).includes(PAIR_PW_CMD));
  assert(!String(notPaired("linux").error).includes(PAIR_PW_CMD));
});

Deno.test("get with an extension's consent and a pairing, or the Playwright browser: nothing in the way", async () => {
  const h = await home();
  await recordConsent(h, {
    profile: "me@example.com",
    version: "automation-4",
    termsVersion: null,
    agreedAt: "2026-12-20T10:00:00.000Z",
    recordedAt: "2026-12-20T10:00:00.000Z",
  });
  assertEquals((await setupGap(fake(h), false))?.reason, "not_paired");
  assertEquals(await setupGap(fake(h, 1), false), null);
  assertEquals(await setupGap(fake(h, 0, 1), false), null, "a connected extension");
  assertEquals(await setupGap(fake(await home()), true), null, "Playwright: its own consent check runs first");
  // paired but no consent row at all (an older pairing): the pairing stands for the extension's page
  assertEquals(await setupGap(fake(await home(), 1), false), null);
});

// automation-4 (2026-12-21, decided by the maintainer): the extension's text now names the Gmail read. A paired
// extension that agreed only to an older text takes no job until the person agrees again; `get` says so (reason
// consent_renew) instead of waiting, and works again once the extension reports the new version.
Deno.test("get with the paired extension's consent on an older text -> consent_renew until renewed", async () => {
  const h = await home();
  const row = (version: string, profile = "p0") =>
    recordConsent(h, {
      profile,
      version,
      termsVersion: "2026-12-17",
      agreedAt: "2026-12-20T10:00:00.000Z",
      recordedAt: "2026-12-20T10:00:00.000Z",
    });
  await row("automation-3");
  const gap = await setupGap(fake(h, 1), false);
  assertEquals(gap?.reason, "consent_renew");
  assert(String(gap?.error).includes(EXT_RENEW_TEXT) && String(gap?.error).includes("p0"), gap?.error);
  assert(/Gmail/.test(String(gap?.error)) && /Allow automation/.test(String(gap?.error)), gap?.error);
  // a terminal consent doesn't renew the extension's own (it is what takes the jobs)
  await recordTerminalConsent(h, "2026-12-17", Date.parse("2026-12-20T10:00:00Z"));
  assertEquals((await setupGap(fake(h, 1), false))?.reason, "consent_renew");
  // an api recipe has no browser step: nothing in the way
  assertEquals(await setupGap(fake(h, 1), false, true), null);
  // an unpaired profile's old row is not this computer's extension
  const other = await home();
  await recordConsent(other, {
    profile: "elsewhere",
    version: "automation-3",
    termsVersion: null,
    agreedAt: "2026-12-20T10:00:00.000Z",
    recordedAt: "2026-12-20T10:00:00.000Z",
  });
  assertEquals(await setupGap(fake(other, 1), false), null);
  // renewed (the extension reported automation-4): works
  await row("automation-4");
  assertEquals(await setupGap(fake(h, 1), false), null);
});
