// The age statement in the consent (2026-12-17): "You are 18 or older. When a site asks during sign-up, Keystand confirms
// that for you." Old consents stay valid for what they allowed but carry no age flag; the job policy's age_confirmed is
// computed from the person's own recorded consent only.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots } from "./_helpers.ts";
import { cmdConsent, DISCLOSURE } from "../../src/cli/consent.ts";
import {
  consentRow,
  extensionAgeConfirmed,
  readConsents,
  recordConsent,
  TERMINAL_PROFILE,
  TERMINAL_VERSION,
  terminalAgeConfirmed,
  terminalConsent,
  withdrawTerminalConsent,
} from "../../src/helper/consent.ts";
import { jobPolicy } from "../../src/helper/policy.ts";
import { signinPart } from "../../src/helper/pwjob.ts";
import type { Ctx } from "../../src/cli/next.ts";
import type { Term } from "../../src/cli/settings.ts";

allowTestRoots();

async function home() {
  const h = await Deno.realPath(await Deno.makeTempDir({ prefix: "keystand-age-" }));
  allowTestRoots(h);
  return h;
}
async function put(h: string, profile: string, version: string) {
  const r = consentRow(profile, { version, at: "2026-12-17T10:00:00.000Z" }, Date.parse("2026-12-17T11:00:00Z"));
  assert(typeof r === "object");
  await recordConsent(h, r);
}
function ctx(h: string) {
  const out: string[] = [];
  return { c: { home: h, out: (s = "") => out.push(s), err: (s: string) => out.push(s) } as unknown as Ctx, out };
}
const term = (answer: string, asked: string[] = []): Term => ({
  stdinTty: () => true,
  stdoutTty: () => true,
  ask: (q) => (asked.push(q), answer),
});

Deno.test("terminal text carries the age line; the version is terminal-2", () => {
  assertEquals(TERMINAL_VERSION, "terminal-2");
  assert(DISCLOSURE.some((l) => l.includes("you are 18 or older")));
  assert(DISCLOSURE.some((l) => l.includes("Keystand confirms that for you")));
});

Deno.test("terminal-1 stays a valid consent but has no age statement; terminal-2 has it", async () => {
  const h = await home();
  assertEquals(await terminalAgeConfirmed(h), false);
  await put(h, TERMINAL_PROFILE, "terminal-1");
  assertEquals((await terminalConsent(h))?.version, "terminal-1", "still counts (Playwright gets keep working)");
  assertEquals(await terminalAgeConfirmed(h), false);
  await put(h, TERMINAL_PROFILE, "terminal-2");
  assertEquals(await terminalAgeConfirmed(h), true);
  assertEquals(await withdrawTerminalConsent(h), true);
  assertEquals(await terminalConsent(h), null);
  assertEquals((await readConsents(h)).length, 0, "withdraw takes both versions");
});

Deno.test("keystand consent with only terminal-1 says the text changed and offers the new yes", async () => {
  const h = await home();
  await put(h, TERMINAL_PROFILE, "terminal-1");
  const { c, out } = ctx(h);
  const asked: string[] = [];
  assertEquals(await cmdConsent(c, [], {}, term("yes", asked)), 0);
  assert(out.join("\n").includes("The text changed"), out.join("\n"));
  assertEquals(asked.length, 1);
  assertEquals(await terminalAgeConfirmed(h), true);
  // declining keeps the old consent, no age
  const h2 = await home();
  await put(h2, TERMINAL_PROFILE, "terminal-1");
  assertEquals(await cmdConsent(ctx(h2).c, [], {}, term("n")), 0);
  assertEquals([(await terminalConsent(h2))?.version, await terminalAgeConfirmed(h2)], ["terminal-1", false]);
  // --json reports the flag and never asks
  const h3 = await home();
  await put(h3, TERMINAL_PROFILE, "terminal-1");
  const j = ctx(h3);
  const none: string[] = [];
  assertEquals(await cmdConsent(j.c, [], { "--json": true }, term("yes", none)), 0);
  assertEquals(none, []);
  assertEquals(JSON.parse(j.out.join("\n")).age_confirmed, false);
});

Deno.test("extension: automation-4 sets the flag for that profile only; automation-2 and -3 do not", async () => {
  const h = await home();
  await put(h, "a@example.com", "automation-2");
  assertEquals(await extensionAgeConfirmed(h, "a@example.com"), false);
  await put(h, "a@example.com", "automation-3");
  assertEquals(await extensionAgeConfirmed(h, "a@example.com"), false, "an older text asks again (2026-12-21)");
  await put(h, "b@example.com", "automation-4");
  assertEquals(await extensionAgeConfirmed(h, "a@example.com"), false);
  assertEquals(await extensionAgeConfirmed(h, "b@example.com"), true);
  assertEquals(await extensionAgeConfirmed(h, null), false);
  await put(h, TERMINAL_PROFILE, "terminal-2");
  assertEquals(await extensionAgeConfirmed(h, "c@example.com"), false, "the terminal row is not another profile's");
});

Deno.test("job policy: age_confirmed from the matching consent only; nothing in config can set it", async () => {
  const h = await home();
  await Deno.writeTextFile(
    `${h}/config.json`,
    JSON.stringify({ policy: { age_confirmed: true }, profilePolicy: { "a@example.com": { age_confirmed: true } } }),
  );
  assertEquals((await jobPolicy(h, null, "a@example.com", true)).age_confirmed, false);
  assertEquals((await jobPolicy(h, null, null, false)).age_confirmed, false);
  await put(h, "a@example.com", "automation-2");
  assertEquals((await jobPolicy(h, null, "a@example.com", true)).age_confirmed, false);
  await put(h, "a@example.com", "automation-3");
  assertEquals((await jobPolicy(h, null, "a@example.com", true)).age_confirmed, false);
  await put(h, "a@example.com", "automation-4");
  assertEquals((await jobPolicy(h, null, "a@example.com", true)).age_confirmed, true);
  assertEquals((await jobPolicy(h, null, "b@example.com", true)).age_confirmed, false, "another profile");
  assertEquals((await jobPolicy(h, null, null, false)).age_confirmed, false, "the Playwright way needs terminal-2");
  await put(h, TERMINAL_PROFILE, "terminal-1");
  assertEquals((await jobPolicy(h, null, null, false)).age_confirmed, false);
  await put(h, TERMINAL_PROFILE, "terminal-2");
  assertEquals((await jobPolicy(h, null, null, false)).age_confirmed, true);
  assertEquals(
    signinPart(await jobPolicy(h, null, null, false) as unknown as Record<string, unknown>).age_confirmed,
    true,
  );
  assertEquals(signinPart({ sign_in: true }).age_confirmed, false);
});
