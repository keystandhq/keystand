import { recordTerminalConsent } from "../../src/helper/consent.ts";
import { assert, assertEquals } from "./_assert.ts";
import { parsePwToken } from "../../src/core/pwtoken.ts";
import {
  chromeAccount,
  cmdPairPlaywright,
  findPwToken,
  pairListPlaywright,
  type PwIO,
  readBrowser,
  revokePlaywright,
} from "../../src/cli/browser.ts";
import type { Ctx } from "../../src/cli/next.ts";
import * as fs from "../../src/core/fs.ts";
import { type ClipIO, tokenFromCopy } from "../../src/helper/pwclip.ts";

const TOKEN = "Zq8_Hk3-Lm5Np7Rs9Tv1Wx2Yz4Ab6Cd8Ef0Gh2Ij4Kx"; // 43 characters, a stand-in
assertEquals(TOKEN.length, 43);

Deno.test("playwright token: bare, the extension's copied env line, export form; wrong shapes refused", () => {
  assertEquals(parsePwToken(TOKEN), TOKEN);
  assertEquals(parsePwToken(`PLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}\n`), TOKEN);
  assertEquals(parsePwToken(`export PLAYWRIGHT_MCP_EXTENSION_TOKEN="${TOKEN}"`), TOKEN);
  assertEquals(parsePwToken(TOKEN.slice(1)), null); // 42
  assertEquals(parsePwToken(TOKEN + "x"), null); // 44
  assertEquals(parsePwToken(TOKEN.replace("_", "$")), null);
  assertEquals(parsePwToken(""), null);
});

function fakeIO(
  o: { env?: string; keychain?: string; doppler?: string; tty?: boolean; typed?: string; piped?: string } = {},
) {
  const kc = new Map<string, string>();
  if (o.keychain) kc.set("Default", o.keychain);
  const asked: string[] = [];
  const io: PwIO = {
    env: (n) => (n === "PLAYWRIGHT_MCP_EXTENSION_TOKEN" ? o.env : undefined),
    keychain: {
      get: (a) => Promise.resolve(kc.get(a) ?? null),
      has: (a) => Promise.resolve(kc.has(a)),
      set: (a, t) => {
        kc.set(a, t);
        return Promise.resolve(true);
      },
      del: (a) => Promise.resolve(kc.delete(a)),
    },
    doppler: () => Promise.resolve(o.doppler ?? null),
    place: { read: () => Promise.resolve(null), write: () => Promise.resolve(null) },
    term: {
      stdinTty: () => o.tty ?? true,
      hidden: (p) => {
        asked.push(p);
        return Promise.resolve(o.typed ?? null);
      },
      stdin: () => Promise.resolve(o.piped ?? ""),
    },
    now: () => new Date("2026-12-15T12:00:00Z"),
  };
  return { io, kc, asked };
}
async function ctx(consented = true) {
  const home = await Deno.makeTempDir({ prefix: "keystand-pwpair-" });
  fs.allow(home);
  const out: string[] = [], err: string[] = [];
  const c = { home, out: (s = "") => out.push(s), err: (s: string) => err.push(s) } as unknown as Ctx;
  if (consented) await recordTerminalConsent(home, "2026-12-14"); // the terminal consent (keystand consent) comes first
  return { c, home, out, err, text: () => out.join("\n") + "\n" + err.join("\n") };
}

Deno.test("pair playwright: no terminal and no pipe is refused and stores nothing", async () => {
  const { c, home, text } = await ctx();
  const { io, kc } = fakeIO({ tty: false });
  assertEquals(await cmdPairPlaywright(c, {}, io), 2);
  assertEquals(kc.size, 0);
  assertEquals((await readBrowser(home)).playwright, undefined);
  assert(/runs at a terminal|your own terminal/.test(text()), text());
});

Deno.test("pair playwright: typed at the hidden prompt (the copied env line is fine), kept in the Keychain, never printed or written to a file", async () => {
  const { c, home, text } = await ctx();
  const { io, kc, asked } = fakeIO({ typed: `PLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}` });
  assertEquals(await cmdPairPlaywright(c, {}, io), 0);
  assertEquals(asked.length, 1);
  assertEquals(kc.get("Default"), TOKEN);
  assert(!text().includes(TOKEN), "the token must not be printed");
  assert(!(await Deno.readTextFile(`${home}/browser.json`)).includes(TOKEN), "the token must not be in the record");
  const b = await readBrowser(home);
  assertEquals(b.backend, "playwright"); // the last pairing decides the browser
  assertEquals(b.playwright?.where, "keychain");
  const j = await ctx();
  assertEquals(await cmdPairPlaywright(j.c, { "--json": true, "--use": true }, fakeIO({ typed: TOKEN }).io), 0);
  assert(!j.text().includes(TOKEN));
  assertEquals((await readBrowser(j.home)).backend, "playwright");
  // --keep pairs it without changing the browser: the Keystand extension stays (both = the extension is the default)
  const k = await ctx();
  assertEquals(await cmdPairPlaywright(k.c, { "--keep": true }, fakeIO({ typed: TOKEN }).io), 0);
  assertEquals((await readBrowser(k.home)).backend, "both");
});

Deno.test("pair playwright: a token already in the vault is used without asking (environment, Keychain, Doppler, in that order)", async () => {
  for (
    const [o, where] of [[{ env: TOKEN }, "environment"], [{ keychain: TOKEN }, "keychain"], [
      { doppler: TOKEN },
      "doppler",
    ]] as const
  ) {
    const { c, home } = await ctx();
    const { io, asked } = fakeIO(o);
    io.ping = () => Promise.resolve(true); // Chrome answers to it: a token from the environment or Doppler is only used then
    assertEquals(await cmdPairPlaywright(c, {}, io), 0);
    assertEquals(asked.length, 0, `${where}: no prompt`);
    assertEquals((await readBrowser(home)).playwright?.where, where);
  }
  const other = "A".repeat(43);
  const both = await findPwToken("Default", fakeIO({ env: TOKEN, keychain: other }).io);
  assertEquals(both?.token, TOKEN);
  assertEquals(await findPwToken("Default", fakeIO({ env: "not-a-token" }).io), null);
});

Deno.test("pair playwright: a wrong token, a bad profile name and an empty pipe store nothing and never echo the input", async () => {
  const bad = "SECRETSHAPEDBUTWRONG";
  const { c, home, text } = await ctx();
  const { io, kc } = fakeIO({ typed: bad });
  assertEquals(await cmdPairPlaywright(c, {}, io), 1);
  assertEquals(kc.size, 0);
  assert(!text().includes(bad));
  assertEquals((await readBrowser(home)).playwright, undefined);
  assertEquals(await cmdPairPlaywright((await ctx()).c, { "--profile": "../etc" }, fakeIO().io), 2);
  assertEquals(await cmdPairPlaywright((await ctx()).c, { "--stdin": true }, fakeIO({ tty: false, piped: "" }).io), 1);
  const piped = fakeIO({ tty: false, piped: TOKEN + "\n" });
  assertEquals(await cmdPairPlaywright((await ctx()).c, { "--stdin": true }, piped.io), 0);
  assertEquals(piped.kc.get("Default"), TOKEN);
});

Deno.test("pair list shows the Playwright pairing and pair revoke playwright forgets the token", async () => {
  const { c, home } = await ctx();
  const { io, kc } = fakeIO({ typed: TOKEN });
  await cmdPairPlaywright(c, { "--use": true }, io);
  const l = await pairListPlaywright(c, io);
  assertEquals(l.lines.length, 1);
  assert(/playwright\s+Default\s+token in the Keychain/.test(l.lines[0]) && !l.lines[0].includes(TOKEN));
  assertEquals(await revokePlaywright(c, io), 1);
  assertEquals(kc.size, 0);
  const b = await readBrowser(home);
  assertEquals(b.playwright, undefined);
  assertEquals(b.backend, "keystand"); // nothing left to drive Playwright with
  assertEquals((await pairListPlaywright(c, io)).lines, []);
});

Deno.test("pair playwright: the Chrome profile is named by its account, from Chrome's Local State", async () => {
  const dir = await Deno.makeTempDir({ prefix: "keystand-chrome-" });
  await Deno.writeTextFile(
    `${dir}/Local State`,
    JSON.stringify({
      profile: { info_cache: { Default: { user_name: "jane.doe@example.com" }, "Profile 2": { name: "Work" } } },
    }),
  );
  assertEquals(await chromeAccount("Default", dir), "jane.doe@example.com");
  assertEquals(await chromeAccount("Profile 2", dir), "Work");
  assertEquals(await chromeAccount("Profile 9", dir), null);
  assertEquals(await chromeAccount("Default", `${dir}/nope`), null);
});

Deno.test("pair playwright --stdin: the token piped in replaces one that is already saved", async () => {
  const right = "B".repeat(43);
  const f = fakeIO({ tty: false, piped: right });
  const written: string[] = [];
  f.io.keychain.set = (_p: string, t: string) => Promise.resolve(written.push(t) > 0);
  const place = f.io.place.write;
  f.io.place.write = (d, t) => (written.push(t), place(d, t));
  f.io.ping = () => Promise.resolve(null); // no runner to ask: the saved token used to be kept
  const { c } = await ctx();
  assertEquals(await cmdPairPlaywright(c, { "--stdin": true }, f.io), 0);
  assertEquals(written.at(-1), right);
});

Deno.test("Keystand's own Playwright connection errors reach the person, not the AI-text filter", async () => {
  const { runErrorText } = await import("../../src/helper/runerror.ts");
  const src = await Deno.readTextFile(new URL("../../tools/pw_connect.ts", import.meta.url));
  const own = [...src.matchAll(/"((?:Keystand|Chrome)[^"\n]*run {2}keystand pair playwright)"/g)].map((m) => m[1]);
  assertEquals(own.length, 3);
  for (const m of own) assertEquals(runErrorText(m), m);
});

// ---- what a person sees while Keystand waits (the real pair command and the real Copy wait, fake terminal and clipboard) ----
const LINE = `PLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}`;
const STORE = "https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm";
const WAIT = [
  "Keystand is waiting for you to copy the Playwright Extension's token.",
  "A Chrome tab just opened: click Copy there (the button next to the token).",
  "No tab? In Chrome: puzzle-piece icon > Playwright Extension > Copy (the button next to the token).",
  "Keystand sees the copy by itself and goes on. Pasting works too, whichever comes first. (Ctrl+C to stop)",
  "[prompt] Or paste the token here and press Enter (it won't show): ",
];
const PAIRED = ['✓ Paired with your Chrome profile "Default"', "Next: keystand init   (in your project folder)"];

/** One run on a fake screen: every line in the order it is printed, the hidden prompt included.
 * clip: what the clipboard holds on each look (null = no clipboard). paste: what the prompt answers after that many
 * milliseconds (absent = nobody ever types). ext: the extension is there (true), never (false), or after n looks. */
async function screen(
  o: {
    tty?: boolean;
    clip?: (string | null)[];
    opened?: boolean;
    paste?: [number, string | null];
    ext?: boolean | number;
    storeOpens?: boolean;
    piped?: string;
    watch?: boolean;
    flags?: Record<string, string | true>;
  } = {},
) {
  const { c, home } = await ctx();
  const lines: string[] = [];
  const put = (s = "") => lines.push(...s.split("\n"));
  c.out = put;
  c.err = put;
  const f = fakeIO({ tty: o.tty ?? true, piped: o.piped });
  const n = { read: 0, released: 0, cleared: 0, looks: 0 };
  f.io.kind = "keychain";
  f.io.ping = () => Promise.resolve(true);
  f.io.profiles = () =>
    Promise.resolve([{
      dir: "/fake",
      stock: true,
      profile: "Default",
      account: null,
      ext: typeof o.ext === "number" ? ++n.looks > o.ext : o.ext ?? true,
    }]);
  f.io.openStore = () => Promise.resolve(o.storeOpens ?? true);
  f.io.sleep = () => Promise.resolve();
  f.io.term.hidden = (p) => {
    n.read++;
    lines.push(`[prompt] ${p}`);
    const a = o.paste;
    return a ? new Promise((r) => setTimeout(() => r(a[1]), a[0])) : new Promise(() => {});
  };
  f.io.term.stdin = () => (n.read++, Promise.resolve(o.piped ?? ""));
  f.io.term.release = () => void n.released++;
  const clips = o.clip ?? ["something else"];
  let t = 0;
  const clip: ClipIO = {
    open: () => Promise.resolve(o.opened ?? true),
    read: () => Promise.resolve(clips.length > 1 ? clips.shift()! : clips[0]),
    clear: () => Promise.resolve(void n.cleared++),
    sleep: (ms) => new Promise((r) => setTimeout(() => r(void (t += ms)), 0)),
    now: () => t,
  };
  if (o.watch ?? true) f.io.copyClick = (p, _d, say, paste) => tokenFromCopy(p, say, clip, 120_000, paste);
  const code = await cmdPairPlaywright(c, o.flags ?? {}, f.io);
  assert(!lines.join("\n").includes(TOKEN), "the token is never printed");
  return { code, lines: lines.filter((l) => l !== ""), n, kc: f.kc, paired: (await readBrowser(home)).playwright };
}

Deno.test("pair wait: it says what it waits for and where to click, and the prompt under it offers the paste", async () => {
  const r = await screen({ clip: ["something else", "something else", LINE] });
  assertEquals(r.code, 0);
  assertEquals(r.lines, [
    ...WAIT,
    "Got the token from your copy.",
    "Checking that Chrome answers...",
    "Keystand can now work in this Chrome. To stop that: keystand pair revoke playwright",
    ...PAIRED,
  ]);
  assertEquals([r.n.released, r.n.cleared, r.kc.get("Default")], [1, 1, TOKEN]); // terminal given back, clipboard cleared
});

Deno.test("pair wait: a paste while it waits for Copy ends the wait at once", async () => {
  for (const pasted of [TOKEN, LINE]) {
    const r = await screen({ paste: [5, pasted] }); // the clipboard never gets the token
    assertEquals(r.code, 0);
    assertEquals(r.lines.slice(0, 6), [...WAIT, "Checking that Chrome answers..."]);
    assert(!r.lines.includes("Got the token from your copy."));
    assertEquals([r.n.read, r.n.cleared, r.kc.get("Default")], [1, 0, TOKEN]); // asked once; their clipboard is left alone
  }
});

Deno.test("pair wait: a wrong paste, or Enter or Ctrl+C at the prompt, saves nothing and says what to do next", async () => {
  const bad = "not-the-token-at-all";
  let r = await screen({ paste: [5, bad] });
  assertEquals(r.code, 1);
  assertEquals(r.lines, [
    ...WAIT,
    "✗ Not paired: what you pasted isn't the token. Nothing was saved",
    "Next: keystand pair playwright   (then click Copy in Chrome, or paste the token)",
  ]);
  assert(!r.lines.join("\n").includes(bad), "what was pasted is never echoed");
  assertEquals([r.kc.size, r.paired], [0, undefined]);
  r = await screen({ paste: [5, null] });
  assertEquals(r.code, 1);
  assertEquals(r.lines.slice(-2), [
    "✗ Not paired: stopped before a token came in. Nothing was saved",
    "Next: keystand pair playwright   (then click Copy in Chrome, or paste the token)",
  ]);
  assertEquals([r.kc.size, r.paired], [0, undefined]);
});

Deno.test("pair wait: no tab opened gives the click path alone; no clipboard asks only for the paste", async () => {
  let r = await screen({ opened: false, clip: ["x", LINE] });
  assertEquals(r.lines.slice(0, 4), [
    WAIT[0],
    "In Chrome: puzzle-piece icon > Playwright Extension > Copy (the button next to the token).",
    WAIT[3],
    WAIT[4],
  ]);
  r = await screen({ clip: [null], paste: [5, TOKEN] });
  assertEquals(r.code, 0);
  assertEquals(r.lines.slice(0, 4), [
    "Keystand needs the Playwright Extension's token.",
    WAIT[1],
    WAIT[2],
    "[prompt] Paste the token and press Enter (it won't show): ",
  ]);
  // where the clipboard can't be watched at all (Linux): the same two lines and the plain prompt
  r = await screen({ watch: false, paste: [5, TOKEN] });
  assertEquals(r.code, 0);
  assertEquals(r.lines.slice(0, 3), [
    "Keystand needs the Playwright Extension's token.",
    "In Chrome: puzzle-piece icon > Playwright Extension > Copy (the button next to the token).",
    "[prompt] Paste the token and press Enter (it won't show): ",
  ]);
});

Deno.test("pair wait: without a terminal nothing is read, watched or opened; --stdin reads the pipe and never prompts", async () => {
  let r = await screen({ tty: false, clip: [LINE] }); // even with the token sitting on the clipboard
  assertEquals(r.code, 2);
  assertEquals(r.lines, [
    "✗ Not paired: pairing runs at a terminal, and you press Copy in Chrome (your agent may run it with you there)",
    "Next: keystand pair playwright   (in your terminal)",
  ]);
  assertEquals([r.n.read, r.n.cleared, r.kc.size, r.paired], [0, 0, 0, undefined]);
  r = await screen({ tty: false, piped: TOKEN + "\n", flags: { "--stdin": true }, clip: ["x"] });
  assertEquals(r.code, 0);
  assertEquals(r.lines[0], "Checking that Chrome answers...");
  assert(!r.lines.some((l) => /\[prompt\]|waiting|Copy/.test(l)), r.lines.join("\n"));
  assertEquals(r.kc.get("Default"), TOKEN);
  r = await screen({ tty: false, piped: "nope\n", flags: { "--stdin": true } });
  assertEquals(r.code, 1);
  assertEquals(r.lines, [
    "✗ Not paired: what you pasted isn't the token. Nothing was saved",
    "Next: keystand pair playwright   (in your own terminal: it takes the token from Chrome)",
  ]);
  assertEquals(r.kc.size, 0);
});

Deno.test("pair wait: no extension yet. It says it waits 3 minutes for Add to Chrome, then goes on to the token", async () => {
  const r = await screen({ ext: 3, clip: ["x", LINE] });
  assertEquals(r.code, 0);
  assertEquals(r.lines.slice(0, 9), [
    "First, Chrome needs a free extension called Playwright Extension.",
    'In the Chrome window that just opened, click "Add to Chrome".',
    "Keystand is waiting for that click and goes on by itself. It waits 3 minutes. (Ctrl+C to stop)",
    "Installed.",
    ...WAIT,
  ]);
});

Deno.test("pair wait: the 3 minutes run out. It counted down, saved nothing, never asked for a token, and says what to do next", async () => {
  for (const storeOpens of [true, false]) {
    const r = await screen({ ext: false, storeOpens, clip: [LINE] });
    assertEquals(r.code, 2);
    assertEquals(r.lines, [
      "First, Chrome needs a free extension called Playwright Extension.",
      storeOpens
        ? 'In the Chrome window that just opened, click "Add to Chrome".'
        : `Open this in Chrome and click "Add to Chrome": ${STORE}`,
      "Keystand is waiting for that click and goes on by itself. It waits 3 minutes. (Ctrl+C to stop)",
      'Still waiting for "Add to Chrome": 2 minutes left.',
      'Still waiting for "Add to Chrome": 1 minute left.',
      `Add the extension here, in that Chrome: ${STORE}`,
      "✗ Not paired: the extension wasn't added within 3 minutes. Nothing was saved",
      'Next: keystand pair playwright   (after you click "Add to Chrome" on that page)',
    ]);
    assertEquals([r.n.read, r.n.cleared, r.kc.size, r.paired], [0, 0, 0, undefined]);
  }
});

Deno.test("pair wait: checking a saved token says so before the check, which can take a minute", async () => {
  const { c, text } = await ctx();
  const f = fakeIO({ keychain: TOKEN });
  const seen: string[] = [];
  f.io.ping = () => (seen.push(text()), Promise.resolve(true));
  assertEquals(await cmdPairPlaywright(c, {}, f.io), 0);
  assert(seen[0].includes("Checking the token Keystand already has for this Chrome. This can take a minute..."));
  assertEquals(f.asked.length, 0);
});
