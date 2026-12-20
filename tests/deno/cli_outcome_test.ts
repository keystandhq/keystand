// What `consent`, `setup`, `pair` and `update` say to a person: each path ends with one outcome line (✓, ✗ or …) and
// one `Next:` line, ✓ on a pairing only when Chrome answered, and nobody reads about the other way of pairing.
import { assert, assertEquals } from "./_assert.ts";
import { cmdPairPlaywright, type PwIO } from "../../src/cli/browser.ts";
import { cmdConsent } from "../../src/cli/consent.ts";
import { cmdSetup, type SetupIO } from "../../src/cli/setup.ts";
import { cmdUpdate } from "../../src/cli/update.ts";
import { helpFor, lookup, refFor, renderHelp } from "../../src/cli/help.ts";
import { forThisBrowser } from "../../src/cli/profiles.ts";
import { shortHelp } from "../../src/cli/main.ts";
import { outcomeLines } from "../../src/cli/outcome.ts";
import * as next from "../../src/cli/next.ts";
import { versionReport } from "../../src/core/update.ts";
import { recordTerminalConsent, terminalConsent } from "../../src/helper/consent.ts";
import * as fs from "../../src/core/fs.ts";

const TOKEN = "Zq8_Hk3-Lm5Np7Rs9Tv1Wx2Yz4Ab6Cd8Ef0Gh2Ij4Kx";
const E = "jane.doe@example.com", W = "jane@work.example.com";

async function ctx(consented = true, pairs: string[] = []) {
  const home = await Deno.makeTempDir({ prefix: "keystand-outcome-" });
  fs.allow(home);
  fs.allow(await Deno.realPath(home));
  if (consented) await recordTerminalConsent(home, "2026-12-14");
  if (pairs.length) {
    const all = pairs.map((account, i) => ({
      profile: i ? `Profile ${i + 1}` : "Default",
      account,
      at: "2026-12-17",
      where: "keychain",
    }));
    await Deno.writeTextFile(
      `${home}/browser.json`,
      JSON.stringify({ backend: "playwright", playwright: all[0], others: all.slice(1) }),
    );
  }
  const lines: string[] = [];
  const c = { home, out: (s = "") => lines.push(s), err: (s: string) => lines.push(s) } as unknown as next.Ctx;
  return { c, home, text: () => lines.join("\n") };
}
function ends(text: string, outcome: RegExp, nextLine: RegExp) {
  const l = text.split("\n");
  assert(outcome.test(l.at(-2)!), text);
  assert(nextLine.test(l.at(-1)!), text);
  assertEquals(l.filter((x) => /^[✓✗…] /.test(x)).length, 1, text);
  assertEquals(l.filter((x) => x.startsWith("Next: ")).length, 1, text);
}
const term = (answer: string) => ({ stdinTty: () => true, stdoutTty: () => true, ask: () => answer });

Deno.test("outcome: consent yes, no, already, withdraw", async () => {
  let t = await ctx(false);
  assertEquals(await cmdConsent(t.c, [], {}, term("no")), 2);
  ends(t.text(), /^✗ Not allowed/, /^Next: keystand consent/);
  assertEquals(await terminalConsent(t.home), null);
  t = await ctx(false);
  assertEquals(await cmdConsent(t.c, [], {}, term("yes")), 0);
  ends(t.text(), /^✓ Done: Keystand is allowed/, /^Next: keystand /);
  t = await ctx();
  assertEquals(await cmdConsent(t.c, [], {}, term("")), 0);
  ends(t.text(), /^✓ You already said yes/, /^Next: keystand /);
  t = await ctx();
  assertEquals(await cmdConsent(t.c, ["withdraw"], {}, term("")), 0);
  ends(t.text(), /^✓ Done: you took back/, /^Next: keystand consent/);
});

const chrome = (profile: string, account: string) => ({ dir: "/fake/chrome", stock: true, profile, account });
function pio(
  o: { typed?: string | null; ping?: boolean | null; tty?: boolean; answer?: string; chromes?: number } = {},
) {
  const kc = new Map<string, string>();
  const chromes = [chrome("Default", E), chrome("Profile 2", W)].slice(0, o.chromes ?? 1);
  const io: PwIO = {
    env: () => undefined,
    keychain: {
      get: (a) => Promise.resolve(kc.get(a) ?? null),
      has: (a) => Promise.resolve(kc.has(a)),
      set: (a, t) => (kc.set(a, t), Promise.resolve(true)),
      del: (a) => Promise.resolve(kc.delete(a)),
    },
    doppler: () => Promise.resolve(null),
    place: { read: () => Promise.resolve(null), write: () => Promise.resolve(null) },
    account: (p) => Promise.resolve(p === "Default" ? E : W),
    discover: () => Promise.resolve(chromes),
    folderOf: () => Promise.resolve(null),
    ping: () => Promise.resolve(o.ping === undefined ? true : o.ping),
    term: {
      stdinTty: () => o.tty ?? true,
      hidden: () => Promise.resolve(o.typed === undefined ? TOKEN : o.typed),
      stdin: () => Promise.resolve(""),
      ask: () => o.answer ?? null,
    },
    now: () => new Date("2026-12-17T12:00:00Z"),
  };
  return { io, kc };
}
const pair = async (o: Parameters<typeof pio>[0], flags: Record<string, string | true> = {}, consented = true) => {
  const t = await ctx(consented);
  const code = await cmdPairPlaywright(t.c, flags, pio(o).io);
  assert(!t.text().includes(TOKEN), "the token is never printed");
  return { code, text: t.text(), home: t.home };
};

Deno.test("outcome: pair success says who, with no paths, folder names or storage", async () => {
  const r = await pair({});
  assertEquals(r.code, 0);
  ends(r.text, /^✓ Paired with jane\.doe@example\.com$/, /^Next: keystand init/);
  assert(!/Default|keychain|\/fake|\.json|43 characters|popup|reload|6-digit/i.test(r.text), r.text);
});
Deno.test("outcome: the paste prompt is one plain line, and success names the profile when there is no email", async () => {
  const t = await ctx();
  const { io } = pio();
  const prompts: string[] = [];
  io.term.hidden = (p) => (prompts.push(p), Promise.resolve(TOKEN));
  io.account = () => Promise.resolve(null);
  assertEquals(await cmdPairPlaywright(t.c, {}, io), 0, t.text());
  assertEquals(prompts, ["Paste the token and press Enter (it won't show): "]);
  ends(t.text(), /^✓ Paired with your Chrome profile "Default"$/, /^Next: keystand init/);
  assert(!t.text().includes(TOKEN));
  // the same line when the clipboard is being watched at the same time
  const u = await ctx();
  prompts.length = 0;
  io.copyClick = async (_p, _d, _s, paste) => await paste!();
  io.keychain.get = () => Promise.resolve(null);
  io.keychain.has = () => Promise.resolve(false);
  assertEquals(await cmdPairPlaywright(u.c, {}, io), 0, u.text());
  assertEquals(prompts, ["Paste the token and press Enter (it won't show): "]);
});
Deno.test("outcome: no ✓ unless Chrome answered", async () => {
  let r = await pair({ ping: false });
  assertEquals(r.code, 0);
  ends(r.text, /^✗ Not working yet/, /^Next: open that Chrome, then run {2}keystand pair playwright$/);
  r = await pair({ ping: null });
  ends(r.text, /^… Token saved .* not tested yet/, /^Next: keystand init/);
  assert(!/✓|can now work/.test(r.text), r.text);
});

Deno.test("a saved token that Chrome no longer answers to is not reported as paired: the Copy flow runs", async () => {
  const OLD = "a".repeat(43);
  const t = await ctx(true, [E]);
  const { io, kc } = pio();
  kc.set("Default", OLD);
  const tried: (string | null)[] = [];
  io.ping = (_r, p, _d, token) => (tried.push(token), Promise.resolve((token ?? kc.get(p)) === TOKEN));
  let asked = 0;
  io.copyClick = () => (asked++, Promise.resolve(TOKEN));
  assertEquals(await cmdPairPlaywright(t.c, {}, io), 0, t.text());
  assertEquals([asked, tried[0], kc.get("Default")], [1, OLD, TOKEN]);
  assert(t.text().includes("doesn't work any more. Let's get the new one."), t.text());
  ends(t.text(), /^✓ Paired with jane\.doe@example\.com$/, /^Next: keystand init/);
  assert(!t.text().includes(OLD) && !t.text().includes(TOKEN));
  // and one that does answer is used as it is: no Copy, one try
  tried.length = 0;
  const u = await ctx(true, [E]);
  assertEquals(await cmdPairPlaywright(u.c, {}, io), 0);
  assertEquals([asked, tried], [1, [TOKEN]]);
  // nothing copied: not paired
  kc.set("Default", OLD);
  io.copyClick = () => Promise.resolve(null);
  io.term.hidden = () => Promise.resolve(null);
  const v = await ctx(true, [E]);
  assertEquals(await cmdPairPlaywright(v.c, {}, io), 1);
  assert(!/✓/.test(v.text()), v.text());
});

Deno.test("re-pairing drops a recorded checkout runner when this build ships its own, and keeps it otherwise", async () => {
  const runner = { dir: "/old/checkout", deno: "/usr/bin/deno" };
  for (const ships of [true, false]) {
    const t = await ctx();
    await Deno.writeTextFile(
      `${t.home}/browser.json`,
      JSON.stringify({ backend: "playwright", playwright: { profile: "Default", at: "x", where: "keychain", runner } }),
    );
    const { io, kc } = pio();
    kc.set("Default", TOKEN);
    io.shipsRunner = () => Promise.resolve(ships);
    const ran: unknown[] = [];
    io.ping = (r) => (ran.push(r), Promise.resolve(true));
    assertEquals(await cmdPairPlaywright(t.c, {}, io), 0, t.text());
    assertEquals(ran, [ships ? null : runner]);
    const saved = JSON.parse(await Deno.readTextFile(`${t.home}/browser.json`)).playwright.runner;
    assertEquals(saved, ships ? undefined : runner);
  }
});
Deno.test("outcome: every way pair can refuse", async () => {
  let r = await pair({ typed: "hello123" });
  assertEquals(r.code, 1);
  ends(
    r.text,
    /^✗ Not paired: what you pasted isn't the token\. Nothing was saved$/,
    /^Next: keystand pair playwright/,
  );
  assert(!r.text.includes("hello123"));
  r = await pair({ typed: null });
  assertEquals(r.code, 1);
  ends(r.text, /^✗ Not paired: stopped before a token came in/, /^Next: keystand pair playwright/);
  r = await pair({}, {}, false);
  assertEquals(r.code, 2);
  ends(r.text, /^✗ Not paired: first you need to allow/, /^Next: keystand consent$/);
  r = await pair({ tty: false });
  assertEquals(r.code, 2);
  ends(r.text, /^✗ Not paired: pairing runs at a terminal/, /^Next: keystand pair playwright/);
  r = await pair({ chromes: 2, answer: "7" });
  assertEquals(r.code, 2);
  ends(r.text, /^✗ Not paired: that wasn't one of the numbers/, /^Next: keystand pair playwright$/);
  r = await pair({ chromes: 0 }, { "--profile": "nobody@example.com" });
  assertEquals(r.code, 2);
  ends(
    r.text,
    /^✗ Not paired: couldn't find one Chrome signed in as nobody@example\.com$/,
    /^Next: keystand pair playwright/,
  );
  r = await pair({ chromes: 0 });
  assertEquals(r.code, 2);
  ends(r.text, /^✗ Not paired: no Chrome here has the extension yet$/, /^Next: keystand pair playwright$/);
});
Deno.test("outcome: a second Chrome says which one is used and how to switch", async () => {
  const t = await ctx(true, [E]);
  const { io } = pio({ chromes: 2 });
  assertEquals(await cmdPairPlaywright(t.c, { "--profile": W }, io), 0, t.text());
  ends(
    t.text(),
    /^✓ Paired with jane@work\.example\.com$/,
    /^Next: keystand pair playwright --use --profile jane@work/,
  );
  assert(t.text().includes(`will still use ${E} by default`));
  const u = await ctx(true, [E]);
  assertEquals(await cmdPairPlaywright(u.c, { "--profile": W, "--use": true }, io), 0);
  assert(u.text().includes(`will use ${W} from now on`), u.text());
});

/** A helper that answers /pair/list, on a free port. */
async function withHelper(body: unknown, f: () => Promise<void>) {
  const srv = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, () => Response.json(body));
  const old = Deno.env.get("KEYSTAND_NEXT_PORT");
  Deno.env.set("KEYSTAND_NEXT_PORT", String((srv.addr as Deno.NetAddr).port));
  try {
    await f();
  } finally {
    if (old === undefined) Deno.env.delete("KEYSTAND_NEXT_PORT");
    else Deno.env.set("KEYSTAND_NEXT_PORT", old);
    await srv.shutdown();
  }
}
Deno.test({
  name: "outcome: pair list and pair revoke playwright",
  sanitizeResources: false,
  fn: () =>
    withHelper({ paired: [{ profile: "ext@example.com" }], pending: [{ profile: "ext2@example.com" }] }, async () => {
      const { io } = pio();
      let t = await ctx(true, [E, W]);
      assertEquals(await next.cmdPair(t.c, ["list"], {}, io), 0);
      // both kinds are listed, each with its kind; which one get uses, and how to switch
      ends(t.text(), /^✓ 3 Chromes are paired$/, /^Next: keystand init/);
      assert(/jane\.doe@example\.com +Playwright Extension +keystand get uses this/.test(t.text()), t.text());
      assert(/jane@work\.example\.com +Playwright Extension +paired/.test(t.text()), t.text());
      assert(/ext@example\.com +Keystand extension +paired/.test(t.text()), t.text());
      assert(t.text().includes("Switch to the Keystand extension: keystand pair revoke playwright"), t.text());
      const rows = await ctx(true, [E, W]);
      assertEquals(await next.cmdPair(rows.c, ["revoke", "playwright"], {}, io), 2);
      ends(rows.text(), /^✗ Nothing unpaired yet/, /^Next: keystand pair revoke playwright --profile jane\.doe/);
      t = await ctx(true, [E]);
      assertEquals(await next.cmdPair(t.c, ["revoke", "playwright"], {}, io), 0);
      ends(t.text(), /^✓ Unpaired from jane\.doe@example\.com$/, /^Next: keystand pair playwright/);
      t = await ctx(true);
      assertEquals(await next.cmdPair(t.c, ["revoke", "playwright"], {}, io), 0);
      ends(t.text(), /^✓ Nothing to unpair/, /^Next: keystand pair playwright/);
    }),
});
Deno.test({
  name: "outcome: pair list with nothing paired",
  sanitizeResources: false,
  fn: () =>
    withHelper({ paired: [], pending: [] }, async () => {
      const t = await ctx();
      assertEquals(await next.cmdPair(t.c, ["list"], {}, pio().io), 2);
      ends(
        t.text(),
        /^✗ No Chrome is paired yet$/,
        /^Next: keystand pair <the 6-digit code in the Keystand extension's popup> {3}\(Keystand extension, recommended\), or keystand pair playwright {3}\(Playwright Extension\)$/,
      );
      // nothing chosen yet: both ways, how to get each, the Keystand extension first
      assert(/1\. Keystand extension \(recommended/.test(t.text()), t.text());
      assert(t.text().includes("2. Playwright Extension") && t.text().includes("keystand.dev/setup/"), t.text());
    }),
});

Deno.test("outcome: setup fresh, said no, helper down, all done", async () => {
  const run = async (o: { consent?: boolean; yes?: boolean; up?: boolean; pairs?: string[] }, code = 0) => {
    const t = await ctx(o.consent ?? false, o.pairs);
    const io: SetupIO = {
      term: { stdinTty: () => true, stdoutTty: () => true, ask: (q) => (q.includes("for yes") && !o.yes ? "n" : "") },
      home: `${t.home}/user`,
      cwd: t.home,
      which: () => Promise.resolve(null),
      call: (_m, p) => {
        if (o.up === false) return Promise.reject(new next.HelperDown());
        return Promise.resolve([200, p === "/pair/list" ? { paired: [], pending: [] } : []]);
      },
      now: () => new Date("2026-12-17T12:00:00Z"),
      os: "darwin",
    };
    assertEquals(await cmdSetup(t.c, [], {}, io), code, t.text());
    return t.text();
  };
  // Enter at "which way": the Keystand extension, the documented default
  ends(
    await run({ yes: true }),
    /^… Not finished yet: Chrome still has to be paired$/,
    /^Next: add the Keystand extension to Chrome \(https:\/\/chromewebstore\.google\.com\/detail\/keystand\/kjnfpkchlpgdimenlbmpjmocgojcmlid\), then keystand pair <the 6-digit code in the Keystand extension's popup>$/,
  );
  // a no is said in words and ends with ✗ and exit 2
  const no = await run({}, 2);
  ends(no, /^✗ Not set up: you didn't allow/, /^Next: keystand consent$/);
  assert(no.includes("You didn't allow Keystand to use your Chrome, so it can't do anything yet."), no);
  // Keystand down: every step left, the Chrome step included, exit 2
  const down = await run({ consent: true, up: false }, 2);
  ends(down, /^✗ Not ready: 2 steps left$/, /^Next: keystand start$/);
  assert(down.includes("  1. start Keystand: keystand start\n  2. add the Keystand extension to Chrome ("), down);
  const all = await run({ consent: true, pairs: [E] });
  ends(all, /^✓ Keystand is set up$/, /^Next: keystand init/);
  assert(
    all.includes(
      'Need an API?  keystand search text to speech\nOr just ask your agent: "add text to speech to my app"',
    ),
  );
});

const oldExt = [{
  profile: E,
  engine: 12,
  incompatible: "extension-old" as const,
  current: "1.0.11",
  latest: "1.0.12",
  updateAvailable: true,
  required: false,
}];
const update = async (backend: unknown, latest: string, channel: "brew" | "checkout" = "brew") => {
  const t = await ctx();
  await Deno.writeTextFile(`${t.home}/browser.json`, JSON.stringify(backend));
  assertEquals(
    await cmdUpdate(t.c, {}, {
      report: () =>
        Promise.resolve(
          versionReport({ cli: "1.0.13", engine: 13, release: { cli: latest }, feedVersion: 1, channel }),
        ),
      helper: () => Promise.resolve({ version: null, extensions: oldExt }),
    }),
    0,
  );
  return t.text();
};
const PW = { backend: "playwright", playwright: { profile: "Default", at: "x", where: "user", account: E } };
Deno.test("outcome: update for a Playwright user never mentions the Keystand extension", async () => {
  for (const latest of ["1.0.13", "1.0.14"]) {
    const t = await update(PW, latest);
    assert(!/extension|popup|reload|git pull/i.test(t), t);
  }
  ends(await update(PW, "1.0.13"), /^✓ Keystand is up to date \(1\.0\.13\)$/, /^Next: nothing to do$/);
  ends(await update(PW, "1.0.14"), /^… A newer Keystand is out$/, /^Next: brew upgrade keystand$/);
});
Deno.test("outcome: update for an extension user; git pull and reload only for a checkout", async () => {
  const t = await update({ backend: "keystand" }, "1.0.13");
  ends(t, /^… The Keystand extension needs an update$/, /^Next: click Update now in the Keystand popup in Chrome$/);
  assert(!/git pull|keystand reload|playwright|token|Copy/i.test(t), t);
  ends(
    await update({ backend: "keystand" }, "1.0.13", "checkout"),
    /extension needs an update/,
    /^Next: git pull, then keystand reload$/,
  );
});

Deno.test("doctor text for a Playwright user drops the Keystand extension's checks; others keep them", async () => {
  type L = Parameters<typeof forThisBrowser>[1];
  const make = (): L => [
    ["ok", "Keystand is running on 127.0.0.1:8798", null],
    ["warn", "no Keystand extension connected", "open Chrome with the Keystand extension loaded"],
    ["warn", "no Chrome is paired yet", "keystand pair playwright"],
    ["warn", "the Keystand extension in x is out of date (engine 12)", "keystand reload"],
  ];
  const pw = make();
  await forThisBrowser((await ctx(true, [E])).home, pw);
  assertEquals(pw.map((l) => l[1]), [
    "Keystand is running on 127.0.0.1:8798",
    `Chrome is paired: Playwright Extension (${E}; not tested by doctor)`,
  ]);
  const none = make();
  await forThisBrowser((await ctx()).home, none);
  assertEquals(none, make());
});

Deno.test("help shows one way of pairing once a person has chosen", () => {
  const mine = (cmd: string) => renderHelp(cmd, refFor(cmd, lookup(cmd)!, "playwright"));
  for (const cmd of ["pair", "update", "setup", "doctor", "consent"]) {
    assert(!/Keystand extension|popup|6-digit|<code>|keystand reload/.test(mine(cmd)), mine(cmd));
  }
  for (const cmd of ["pair", "consent"]) {
    assert(!/playwright|Copy|token/i.test(renderHelp(cmd, refFor(cmd, lookup(cmd)!, "keystand"))));
  }
  assert(!helpFor(shortHelp(), "playwright").includes("pair <code>"));
  assert(!helpFor(shortHelp(), "keystand").includes("pair playwright "));
  assertEquals(helpFor(shortHelp(), null), shortHelp());
});

Deno.test("outcome: colour only with a terminal's ui (NO_COLOR and pipes get none)", () => {
  assertEquals(outcomeLines(null, "ok", "Paired", "keystand init"), ["", "✓ Paired", "Next: keystand init"]);
});
