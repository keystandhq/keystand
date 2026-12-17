// keystand pair playwright with more than one Chrome on the computer: fake user-data folders and a fake process list.
import { assert, assertEquals } from "./_assert.ts";
import { recordTerminalConsent } from "../../src/helper/consent.ts";
import { cmdPairPlaywright, findPwToken, type PwIO, readBrowser } from "../../src/cli/browser.ts";
import { type ChromeFound, findPlaywrightChromes, PW_EXTENSION_ID, userDataDirsIn } from "../../src/cli/chromes.ts";
import { readPlace, writePlace } from "../../src/helper/pwplace.ts";
import { openArgs } from "../../src/helper/pwclip.ts";
import { pwMint, pwRevoke, pwRows } from "../../src/helper/pwjob.ts";
import type { Ctx } from "../../src/cli/next.ts";
import * as fs from "../../src/core/fs.ts";

const TOKEN = "a".repeat(43), STALE = "b".repeat(43);

async function userDataDir(dir: string, profiles: Record<string, { email: string; ext: boolean }>) {
  await Deno.mkdir(dir, { recursive: true });
  const info_cache: Record<string, unknown> = {};
  for (const [p, v] of Object.entries(profiles)) {
    info_cache[p] = { user_name: v.email };
    await Deno.mkdir(v.ext ? `${dir}/${p}/Extensions/${PW_EXTENSION_ID}` : `${dir}/${p}/Extensions`, {
      recursive: true,
    });
  }
  await Deno.writeTextFile(`${dir}/Local State`, JSON.stringify({ profile: { info_cache } }));
}

Deno.test("--user-data-dir is read from mac, Linux and Windows command lines", () => {
  assertEquals(
    userDataDirsIn(
      [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/x/My Chromes/work --no-first-run",
        "/opt/google/chrome/chrome --type=renderer --user-data-dir=/home/x/.alt",
        "/usr/bin/vim --user-data-dir=/not/a/browser",
        '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir=C:\\kstest\\chrome-ember --flag',
        '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" "--user-data-dir=C:\\two words\\ud"',
        '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="C:\\three\\u d" about:blank',
      ].join("\r\n"),
    ),
    ["/Users/x/My Chromes/work", "/home/x/.alt", "C:\\kstest\\chrome-ember", "C:\\two words\\ud", "C:\\three\\u d"],
  );
});

Deno.test("discovery: standard folders of each channel plus a running Chrome's own, only profiles with the extension", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-chromes-" });
  const sup = `${home}/Library/Application Support`;
  await userDataDir(`${sup}/Google/Chrome`, {
    Default: { email: "stock@example.com", ext: true },
    "Profile 2": { email: "no-ext@example.com", ext: false },
  });
  await userDataDir(`${sup}/Google/Chrome Canary`, { Default: { email: "canary@example.com", ext: true } });
  await userDataDir(`${sup}/Chromium`, { Default: { email: "plain@example.com", ext: false } });
  await userDataDir(`${home}/ember`, { "Profile 1": { email: "ember@example.com", ext: true } });
  const sys = {
    os: "darwin",
    env: (n: string) => (n === "HOME" ? home : undefined),
    processes: () =>
      Promise.resolve(
        `Google Chrome --user-data-dir=${home}/ember --x\nGoogle Chrome --user-data-dir=${sup}/Google/Chrome\n`,
      ),
  };
  const got = await findPlaywrightChromes(null, sys);
  assertEquals(got.map((f) => [f.account, f.profile, f.stock]), [
    ["stock@example.com", "Default", true],
    ["canary@example.com", "Default", false],
    ["ember@example.com", "Profile 1", false],
  ]);
  assertEquals((await findPlaywrightChromes(`${home}/ember`, sys)).length, 1);
  assertEquals(await findPlaywrightChromes(`${home}/nope`, sys), []);
  await Deno.remove(home, { recursive: true });
});

const stock: ChromeFound = { dir: "/fake/stock", stock: true, profile: "Default", account: "me@example.com" };
const ember: ChromeFound = { dir: "/fake/ember", stock: false, profile: "Default", account: "ember@example.com" };

async function setup(
  found: ChromeFound[],
  o: { env?: string; tty?: boolean; answer?: string; copied?: string; ping?: boolean | null } = {},
) {
  const home = await Deno.makeTempDir({ prefix: "keystand-pwany-" });
  fs.allow(home);
  await recordTerminalConsent(home, "2026-12-16");
  const out: string[] = [], err: string[] = [], kc = new Map<string, string>();
  const calls = { copy: [] as (string | null)[], ping: [] as [string, string | null, boolean][] };
  const c = { home, out: (s = "") => out.push(s), err: (s: string) => err.push(s) } as unknown as Ctx;
  const io: PwIO = {
    kind: "keychain",
    discover: (dir) => Promise.resolve(dir ? found.filter((f) => f.dir === dir) : found),
    account: (p, dir) =>
      Promise.resolve(found.find((f) => f.profile === p && (f.stock ? !dir : f.dir === dir))?.account ?? null),
    env: (n) => (n === "PLAYWRIGHT_MCP_EXTENSION_TOKEN" ? o.env : undefined),
    keychain: {
      get: (a) => Promise.resolve(kc.get(a) ?? null),
      has: (a) => Promise.resolve(kc.has(a)),
      set: (a, t) => Promise.resolve(!!kc.set(a, t)),
      del: (a) => Promise.resolve(kc.delete(a)),
    },
    doppler: () => Promise.resolve(null),
    place: { read: () => Promise.resolve(null), write: () => Promise.resolve(null) },
    copyClick: (_p, dir) => {
      calls.copy.push(dir);
      return Promise.resolve(o.copied ?? null);
    },
    ping: (_r, p, dir, token) => {
      calls.ping.push([p, dir, token !== null]);
      return Promise.resolve(o.ping ?? null);
    },
    term: {
      stdinTty: () => o.tty ?? true,
      hidden: () => Promise.resolve(null),
      stdin: () => Promise.resolve(""),
      ask: () => o.answer ?? null,
    },
    now: () => new Date("2026-12-17T00:00:00Z"),
  };
  return { c, home, io, kc, calls, text: () => [...out, ...err].join("\n") };
}

Deno.test("one Chrome has the extension: it is used, named, and its folder and account are recorded", async () => {
  const t = await setup([ember], { copied: TOKEN });
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  assert(t.text().includes("Pairing with ember@example.com"));
  assertEquals(t.calls.copy, ["/fake/ember"]);
  const p = (await readBrowser(t.home)).playwright!;
  assertEquals([p.profile, p.chromeDir, p.account, p.where], [
    "Default",
    "/fake/ember",
    "ember@example.com",
    "keychain",
  ]);
  assert(!t.text().includes(TOKEN));
});

Deno.test("a dev checkout's runner stays with its own pairing: another Chrome's pairing doesn't inherit it", async () => {
  const t = await setup([ember], { copied: TOKEN });
  const runner = { dir: "/opt/ks", deno: "/opt/deno" };
  await Deno.writeTextFile(
    `${t.home}/browser.json`,
    JSON.stringify({
      backend: "playwright",
      playwright: { profile: "Profile 5", at: "2026-12-15T00:00:00Z", where: "environment", runner },
    }),
  );
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  let b = await readBrowser(t.home);
  assertEquals(b.playwright?.runner, runner);
  assertEquals(b.others?.map((p) => [p.profile, p.runner]), [["Default", undefined]]);
  // the same Chrome profile paired again keeps the runner it was given
  await Deno.writeTextFile(
    `${t.home}/browser.json`,
    JSON.stringify({ backend: "playwright", playwright: { ...b.others![0], runner } }),
  );
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  b = await readBrowser(t.home);
  assertEquals(b.playwright?.runner, runner);
});

Deno.test("several at a terminal: a numbered choice; a wrong number pairs nothing", async () => {
  const t = await setup([stock, ember], { answer: "2", copied: TOKEN });
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  assert(t.text().includes("1. me@example.com") && t.text().includes("2. ember@example.com"));
  assertEquals((await readBrowser(t.home)).playwright?.chromeDir, "/fake/ember");
  const bad = await setup([stock, ember], { answer: "7", copied: TOKEN });
  assertEquals(await cmdPairPlaywright(bad.c, {}, bad.io), 2);
  assertEquals((await readBrowser(bad.home)).playwright, undefined);
  const twins = await setup([stock, { ...ember, account: "me@example.com" }], { answer: "1", copied: TOKEN });
  await cmdPairPlaywright(twins.c, {}, twins.io);
  assert(twins.text().includes("me@example.com  (Default in /fake/ember)"));
});

Deno.test("several without a terminal: refused with the exact flags", async () => {
  const t = await setup([stock, ember], { tty: false });
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 2);
  assert(t.text().includes('keystand pair playwright --profile "Default" --chrome-dir "/fake/ember"'));
  assert(t.text().includes('--chrome-dir "/fake/stock"'));
  assertEquals((await readBrowser(t.home)).playwright, undefined);
});

Deno.test("none: said so, with the Web Store link", async () => {
  const t = await setup([]);
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 2);
  assert(t.text().includes(`https://chromewebstore.google.com/detail/playwright-extension/${PW_EXTENSION_ID}`));
});

Deno.test("--profile <email> picks that Chrome; --chrome-dir picks the one in it; the standard Chrome records no folder", async () => {
  const a = await setup([stock, ember], { copied: TOKEN });
  assertEquals(await cmdPairPlaywright(a.c, { "--profile": "EMBER@example.com" }, a.io), 0, a.text());
  assertEquals((await readBrowser(a.home)).playwright?.chromeDir, "/fake/ember");
  const b = await setup([stock, ember], { copied: TOKEN });
  assertEquals(await cmdPairPlaywright(b.c, { "--chrome-dir": "/fake/ember" }, b.io), 0, b.text());
  assertEquals((await readBrowser(b.home)).playwright?.account, "ember@example.com");
  const s = await setup([stock, ember], { copied: TOKEN });
  assertEquals(await cmdPairPlaywright(s.c, { "--profile": "me@example.com" }, s.io), 0, s.text());
  assertEquals((await readBrowser(s.home)).playwright?.chromeDir, undefined);
});

Deno.test("a token in the environment is not bound to a Chrome that doesn't answer to it: that Chrome's Copy is used", async () => {
  for (const ping of [false, null]) {
    const t = await setup([ember], { env: STALE, ping, copied: TOKEN });
    assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
    assertEquals(t.calls.ping[0], ["Default", "/fake/ember", true]);
    assertEquals(t.calls.copy, ["/fake/ember"]);
    assertEquals(t.kc.get("Default"), TOKEN);
    assertEquals((await readBrowser(t.home)).playwright?.where, "keychain");
    assert(!t.text().includes(STALE) && !t.text().includes(TOKEN));
    // and a run uses the paired token, not the stale one still in the environment
    assertEquals(await findPwToken("Default", t.io, t.home), { token: TOKEN, where: "keychain" });
  }
  const none = await setup([ember], { env: STALE, ping: false });
  assertEquals(await cmdPairPlaywright(none.c, {}, none.io), 1);
  assertEquals((await readBrowser(none.home)).playwright, undefined);
});

Deno.test("a token in the environment that the Chrome answers to is used without asking", async () => {
  const t = await setup([ember], { env: TOKEN, ping: true });
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  assertEquals(t.calls.copy, []);
  assertEquals((await readBrowser(t.home)).playwright?.where, "environment");
});

Deno.test("another Chrome's saved Default token is not taken for this Chrome's Default", async () => {
  const t = await setup([ember], { ping: false, copied: TOKEN });
  t.kc.set("Default", STALE);
  await Deno.writeTextFile(
    `${t.home}/browser.json`,
    JSON.stringify({ backend: "playwright", playwright: { profile: "Default", at: "x", where: "keychain" } }),
  );
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  assertEquals(t.calls.copy, ["/fake/ember"]);
  assertEquals(t.kc.get("Default"), TOKEN);
  assert(t.text().includes("This replaces the other Chrome you had paired in that spot."));
});

Deno.test("two Chromes that both have a Default keep their own tokens in the user file", async () => {
  const t = await setup([stock, ember], { env: STALE, ping: false, answer: "1", copied: STALE.replace(/b/g, "c") });
  const first = STALE.replace(/b/g, "c");
  t.io.kind = "none";
  t.io.userFile = true;
  t.io.place = { read: readPlace, write: writePlace };
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  assertEquals((await findPwToken("Default", t.io, t.home))?.token, first);
  t.io.copyClick = () => Promise.resolve(TOKEN);
  t.io.term.ask = () => "2";
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  assertEquals(JSON.parse(await Deno.readTextFile(`${t.home}/playwright.json`)), {
    Default: first,
    "Default @ /fake/ember": TOKEN,
  });
  assertEquals(await findPwToken("Default", t.io, t.home), { token: TOKEN, where: "user" });
  // back to the standard Chrome: its own saved token, not ember's, and nothing to copy again
  t.io.copyClick = () => Promise.reject(new Error("no copy expected"));
  t.io.ping = () => Promise.resolve(true);
  t.io.term.ask = () => "1";
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 0, t.text());
  assertEquals((await findPwToken("Default", t.io, t.home))?.token, first);
});

Deno.test("get, revoke and rows hand the runner the paired chromeDir", async () => {
  const t = await setup([ember], { copied: TOKEN });
  await cmdPairPlaywright(t.c, {}, t.io);
  const seen: unknown[] = [];
  const o = {
    findBin: () => Promise.resolve("/fake/keystand-playwright"),
    spawn: (_c: string, _a: string[], x: { stdin: string }) => {
      seen.push(JSON.parse(x.stdin).chromeDir);
      return Promise.resolve({ out: '{"ok":false}', err: "", code: 0, timedOut: false });
    },
  };
  await pwMint(t.home, { site: "x", label: "l", recipe: { steps: [] } }, o);
  await pwRevoke(t.home, {}, o);
  await pwRows(t.home, { url: "https://x.example", domains: [] }, o);
  assertEquals(seen, ["/fake/ember", "/fake/ember", "/fake/ember"]);
});

Deno.test("the token page is opened in that Chrome, on macOS and Windows", () => {
  const mac = openArgs("darwin", "Default", "/fake/ember");
  assert(mac.includes("--user-data-dir=/fake/ember") && mac.includes("--profile-directory=Default"));
  assertEquals(openArgs("darwin", "Default", "/x/Google/Chrome Canary")[1], "Google Chrome Canary");
  const win = openArgs("windows", "Default", "C:\\kstest\\chrome-ember").at(-1)!;
  assert(win.startsWith("Start-Process chrome.exe -ArgumentList '--user-data-dir=\"C:\\kstest\\chrome-ember\"'"), win);
});

// the extension is not installed: a fake Web Store opener and fake profiles
async function missing(
  all: ChromeFound[],
  o: { installs?: boolean; tty?: boolean; answer?: string; env?: string; ping?: boolean } = {},
) {
  const has = new Set<string>();
  const t = await setup([], { copied: TOKEN, tty: o.tty, answer: o.answer, env: o.env, ping: o.ping });
  const opened: [string, string | null][] = [];
  const list = () => all.map((f) => ({ ...f, ext: has.has(f.dir) }));
  t.io.profiles = (dir) => Promise.resolve(list().filter((f) => !dir || f.dir === dir));
  t.io.discover = (dir) => Promise.resolve(all.filter((f) => has.has(f.dir) && (!dir || f.dir === dir)));
  t.io.openStore = (p, dir) => {
    opened.push([p, dir]);
    if (o.installs ?? true) has.add(dir ?? stock.dir);
    return Promise.resolve(true);
  };
  t.io.sleep = () => Promise.resolve();
  return { ...t, opened };
}

Deno.test("not installed, --profile: the store opens in that profile, then the Copy flow runs by itself", async () => {
  const t = await missing([stock, ember]);
  assertEquals(
    await cmdPairPlaywright(t.c, { "--profile": "Default", "--chrome-dir": "/fake/ember" }, t.io),
    0,
    t.text(),
  );
  assertEquals(t.opened, [["Default", "/fake/ember"]]);
  assertEquals(t.calls.copy, ["/fake/ember"]);
  assert(
    t.text().includes('In the Chrome window that just opened, click "Add to Chrome".') &&
      t.text().includes("Installed."),
    t.text(),
  );
  const s = await missing([stock]);
  assertEquals(await cmdPairPlaywright(s.c, { "--profile": "Default" }, s.io), 0, s.text());
  assertEquals(s.opened, [["Default", null]]);
});

Deno.test("not installed, no --profile: the only profile is used; several are a numbered choice", async () => {
  const one = await missing([ember]);
  assertEquals(await cmdPairPlaywright(one.c, {}, one.io), 0, one.text());
  assertEquals(one.opened, [["Default", "/fake/ember"]]);
  const two = await missing([stock, ember], { answer: "2" });
  assertEquals(await cmdPairPlaywright(two.c, {}, two.io), 0, two.text());
  assert(two.text().includes("1. me@example.com") && two.text().includes("2. ember@example.com"));
  assertEquals(two.opened, [["Default", "/fake/ember"]]);
  const bad = await missing([stock, ember], { answer: "9" });
  assertEquals(await cmdPairPlaywright(bad.c, {}, bad.io), 2);
  assertEquals(bad.opened, []);
});

Deno.test("not installed: times out with the URL and exit 2, nothing paired", async () => {
  const t = await missing([ember], { installs: false });
  let waited = 0;
  t.io.sleep = (ms) => Promise.resolve(void (waited += ms));
  assertEquals(await cmdPairPlaywright(t.c, {}, t.io), 2);
  assertEquals(waited, 180_000);
  assert(t.text().includes("Next: keystand pair playwright") && t.text().includes(PW_EXTENSION_ID));
  assertEquals(t.calls.copy, []);
  assertEquals((await readBrowser(t.home)).playwright, undefined);
});

Deno.test("not installed: --json and non-TTY open nothing and report the URL; --stdin opens nothing", async () => {
  for (
    const flags of <Record<string, string | true>[]> [{ "--json": true }, { "--json": true, "--profile": "Default" }, {
      "--profile": "Default",
    }]
  ) {
    const t = await missing([stock], { tty: "--json" in flags });
    assertEquals(await cmdPairPlaywright(t.c, flags, t.io), 2);
    assertEquals(t.opened, []);
    assert(t.text().includes(PW_EXTENSION_ID), t.text());
  }
  const s = await missing([stock]);
  s.io.term.stdin = () => Promise.resolve(TOKEN);
  assertEquals(await cmdPairPlaywright(s.c, { "--stdin": true, "--profile": "Default" }, s.io), 0, s.text());
  assertEquals(s.opened, []);
  assert(s.text().includes("doesn't have the Playwright Extension"));
});

Deno.test("no page needed for a valid token; a profile that can't be inspected is not blocked", async () => {
  const t = await missing([stock], { env: TOKEN, ping: true, installs: false });
  assertEquals(await cmdPairPlaywright(t.c, { "--profile": "Default" }, t.io), 0, t.text());
  assertEquals(t.opened, []);
  const u = await missing([stock]);
  assertEquals(await cmdPairPlaywright(u.c, { "--profile": "Profile 9" }, u.io), 0, u.text());
  assertEquals(u.opened, []);
});

Deno.test("the store page opens in that same Chrome profile", () => {
  const a = openArgs("darwin", "Profile 2", "/fake/ember", "https://store.example/x");
  assert(a.includes("--user-data-dir=/fake/ember") && a.includes("--profile-directory=Profile 2"));
  assertEquals(a.at(-1), "https://store.example/x");
  assert(openArgs("windows", "Default", null, "https://store.example/x").at(-1)!.includes("'https://store.example/x'"));
});

// Windows, a Chrome with its own --user-data-dir: the runner asked for "Default" and never saw "Default @ <dir>".
Deno.test("a run in a Chrome with its own folder finds that folder's token, record or no record", async () => {
  const t = await setup([ember]);
  t.io.userFile = true;
  t.io.place = { read: readPlace, write: writePlace };
  t.io.env = () => undefined;
  const dir = "C:\\kstest\\chrome-ember";
  const file = `${t.home}/playwright.json`;
  await Deno.writeTextFile(file, JSON.stringify({ "Default @ c:\\kstest\\chrome-ember": TOKEN }));
  assertEquals(await findPwToken("Default", t.io, t.home, false, dir), { token: TOKEN, where: "user" });
  assertEquals(await findPwToken("Default", t.io, t.home, false, "C:\\kstest\\other"), null);
  // the standard Chrome's Default is paired too, with its own token: still the named folder's
  await Deno.writeTextFile(file, JSON.stringify({ Default: STALE, "Default @ c:\\kstest\\chrome-ember": TOKEN }));
  await Deno.writeTextFile(
    `${t.home}/browser.json`,
    JSON.stringify({
      backend: "playwright",
      playwright: {
        profile: "Default",
        at: "",
        where: "user",
        place: { kind: "user", path: file, profile: "Default" },
      },
    }),
  );
  assertEquals((await findPwToken("Default", t.io, t.home, false, dir))?.token, TOKEN);
  assertEquals((await findPwToken("Default", t.io, t.home))?.token, STALE);
});
