// `keystand consent` and its place in setup and in the Playwright way (src/cli/consent.ts, src/helper/consent.ts).
import { assert, assertEquals } from "./_assert.ts";
import * as fs from "../../src/core/fs.ts";
import { cmdConsent, DISCLOSURE, keysLine, TERMS_VERSION } from "../../src/cli/consent.ts";
import {
  readConsents,
  TERMINAL_CONSENT_REQUIRED,
  TERMINAL_PROFILE,
  TERMINAL_VERSION,
  terminalConsent,
} from "../../src/helper/consent.ts";
import type { Term } from "../../src/cli/settings.ts";
import type { Ctx } from "../../src/cli/next.ts";
import { cmdPairPlaywright } from "../../src/cli/browser.ts";
import { cmdSetup, type SetupIO } from "../../src/cli/setup.ts";
import { HelperDown } from "../../src/cli/next.ts";

async function ctx() {
  const home = await Deno.realPath(await Deno.makeTempDir({ prefix: "keystand-consent-" }));
  await Deno.mkdir(`${home}/proj/.git`, { recursive: true });
  fs.allow(home);
  const out: string[] = [], err: string[] = [];
  const c = { home, out: (s = "") => out.push(s), err: (s: string) => err.push(s) } as unknown as Ctx;
  return { c, home, out, err, text: () => out.join("\n") + "\n" + err.join("\n") };
}
function term(tty: boolean, answer: string, asked: string[] = []): Term {
  return { stdinTty: () => tty, stdoutTty: () => tty, ask: (q) => (asked.push(q), answer) };
}

Deno.test("consent: a typed yes at a terminal is recorded once, with the version and the terms date", async () => {
  const { c, home, text } = await ctx();
  assertEquals(await terminalConsent(home), null);
  const asked: string[] = [];
  assertEquals(await cmdConsent(c, [], {}, term(true, "yes", asked), () => Date.parse("2026-12-16T10:00:00Z")), 0);
  assertEquals(asked.length, 1);
  assert(text().includes("Let Keystand use your Chrome?"), text());
  assert(text().includes("Terms: https://keystand.dev/terms/"), text());
  for (const l of DISCLOSURE) assert(text().includes(l), l);
  const row = await terminalConsent(home);
  assertEquals(row?.profile, TERMINAL_PROFILE);
  assertEquals(row?.version, TERMINAL_VERSION);
  assertEquals(row?.termsVersion, TERMS_VERSION);
  assertEquals(row?.agreedAt, "2026-12-16T10:00:00.000Z");
  // asked again: it says when, and records nothing more
  assertEquals(await cmdConsent(c, [], {}, term(true, "yes", asked)), 0);
  assertEquals(asked.length, 1);
  assertEquals((await readConsents(home)).length, 1);
});

Deno.test("consent: Enter and y are yes", async () => {
  for (const a of ["", "y", "YES"]) {
    const { c, home } = await ctx();
    assertEquals(await cmdConsent(c, [], {}, term(true, a)), 0, a);
    assert(await terminalConsent(home), a);
  }
});

Deno.test("consent: Ctrl-D (no answer at all) records nothing", async () => {
  const { c, home } = await ctx();
  assertEquals(await cmdConsent(c, [], {}, { ...term(true, ""), ask: () => null }), 2);
  assertEquals(await terminalConsent(home), null);
});

Deno.test("consent: n or anything unclear records nothing and exits 2", async () => {
  for (const a of ["n", "no", "what", "YES please"]) {
    const { c, home } = await ctx();
    assertEquals(await cmdConsent(c, [], {}, term(true, a)), 2, a);
    assertEquals(await terminalConsent(home), null, a);
  }
});

Deno.test("consent: with no terminal or --json it reports and records nothing, even if answers are on offer", async () => {
  for (const [tty, flags] of [[false, {}], [true, { "--json": true }]] as const) {
    const { c, home, out } = await ctx();
    const asked: string[] = [];
    assertEquals(await cmdConsent(c, [], flags, term(tty, "yes", asked)), 2);
    assertEquals(asked, [], "never asks");
    assertEquals(await terminalConsent(home), null);
    if (flags["--json" as keyof typeof flags]) {
      const j = JSON.parse(out.join("\n"));
      assertEquals(j.consented, false);
      assert(String(j.human).includes("keystand consent"));
    }
  }
});

Deno.test("consent withdraw: only at a terminal, and it removes only the terminal row", async () => {
  const { c, home } = await ctx();
  await cmdConsent(c, [], {}, term(true, "yes"));
  assertEquals(await cmdConsent(c, ["withdraw"], {}, term(false, "")), 2);
  assert(await terminalConsent(home));
  assertEquals(await cmdConsent(c, ["withdraw"], {}, term(true, "")), 0);
  assertEquals(await terminalConsent(home), null);
  assertEquals(await cmdConsent(c, ["bogus"], {}, term(true, "")), 2);
});

Deno.test("pair playwright refuses until the terminal consent is given", async () => {
  if (!TERMINAL_CONSENT_REQUIRED) return;
  const { c, home, text } = await ctx();
  const io = {
    term: { stdinTty: () => true, hidden: () => Promise.resolve("x"), stdin: () => Promise.resolve("") },
  } as unknown as Parameters<typeof cmdPairPlaywright>[2];
  assertEquals(await cmdPairPlaywright(c, {}, io), 2);
  assert(text().includes("keystand consent"), text());
  assertEquals(await terminalConsent(home), null, "pairing never gives the consent for you");
});

Deno.test("the terms version in the consent text is legal/terms.md's", async () => {
  const t = await Deno.readTextFile(new URL("../../legal/terms.md", import.meta.url));
  assertEquals(/^Version:\s*(\S+)/m.exec(t)?.[1], TERMS_VERSION);
});

Deno.test("setup asks for the consent as its own step, and a no leaves it off", async () => {
  for (const [answer, recorded] of [["", true], ["n", false]] as const) {
    const { c, home, out } = await ctx();
    const asked: string[] = [];
    const io: SetupIO = {
      term: {
        stdinTty: () => true,
        stdoutTty: () => true,
        ask: (q) => (asked.push(q), q.includes("Press Enter for yes") ? answer : ""),
      },
      home,
      cwd: `${home}/proj`,
      which: () => Promise.resolve(null),
      call: () => Promise.reject(new HelperDown()),
      now: () => new Date("2026-12-16T10:00:00Z"),
    };
    await cmdSetup(c, [], {}, io);
    assert(out.join("\n").includes("Let Keystand use your Chrome?"), out.join("\n"));
    assert(asked.some((q) => q.includes("Press Enter for yes")));
    assertEquals(!!(await terminalConsent(home)), recorded, answer);
  }
});

Deno.test("setup without a terminal reports the consent as missing and gives none", async () => {
  const { c, home, out } = await ctx();
  const io: SetupIO = {
    term: { stdinTty: () => false, stdoutTty: () => false, ask: () => "yes" },
    home,
    cwd: `${home}/proj`,
    which: () => Promise.resolve(null),
    call: () => Promise.reject(new HelperDown()),
    now: () => new Date("2026-12-16T10:00:00Z"),
  };
  const code = await cmdSetup(c, [], { "--json": true }, io);
  assertEquals(code, 2, "exit 2 here is the helper not running");
  assertEquals(JSON.parse(out.join("\n")).consent, null);
  assertEquals(await terminalConsent(home), null);
});

Deno.test("consent: it says where keys will go: the vault in use, a vault it can see, or .env", async () => {
  const { home } = await ctx();
  const none = () => Promise.resolve(null);
  const op = (b: string) => Promise.resolve(b === "op" ? "/usr/local/bin/op" : null);
  assertEquals(await keysLine(home, none), "Keys go to   .env, or your password manager");
  assertEquals(await keysLine(home, op), "Keys go to   .env  (1Password detected, if you'd rather)");
  await Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ default: ["env", "doppler"] }));
  assertEquals(await keysLine(home, op), "Keys go to   Doppler");
});
