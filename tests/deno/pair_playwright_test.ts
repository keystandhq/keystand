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
  assert(/your own terminal/.test(text()));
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

// ---- the wait: the Copy click and a hidden paste prompt at the same time (the real tokenFromCopy over a fake clipboard) ----
function waitIO(o: { clips: (string | null)[]; typed?: string | null | "never"; tty?: boolean; piped?: string }) {
  const f = fakeIO({ tty: o.tty, piped: o.piped });
  let t = 0;
  const s = { prompts: [] as string[], released: 0, cleared: 0, opened: 0, clipReads: 0, events: [] as string[] };
  const clip: ClipIO = {
    open: () => Promise.resolve((s.opened++, true)),
    read: () => (s.clipReads++, Promise.resolve(o.clips.length > 1 ? o.clips.shift()! : o.clips[0])),
    clear: () => Promise.resolve(void s.cleared++),
    sleep: (ms) => Promise.resolve(void (t += ms)),
    now: () => t,
  };
  f.io.copyClick = (p, _dir, say, paste) =>
    tokenFromCopy(p, (x) => (s.events.push("say"), say(x)), clip, undefined, paste);
  f.io.term.hidden = (p) => {
    s.prompts.push(p);
    s.events.push("prompt");
    return o.typed === "never" ? new Promise<string | null>(() => {}) : Promise.resolve(o.typed ?? null);
  };
  f.io.term.release = () => void s.released++;
  return { ...f, s };
}
const COPIED_LINE = `PLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}`;

Deno.test("pair playwright wait: the click path, then the paste prompt at once; the Copy click ends it while the prompt is open", async () => {
  const { c, home, out, text } = await ctx();
  const w = waitIO({ clips: ["x", "x", "x", COPIED_LINE], typed: "never" });
  assertEquals(await cmdPairPlaywright(c, {}, w.io), 0, text());
  assertEquals(out.slice(0, 3), [
    "In Chrome, click Copy next to the token.",
    "Can't see it? In Chrome: puzzle-piece icon > Playwright Extension > Copy.",
    "Waiting for your click or your paste (up to 3 minutes, Ctrl+C to stop)...",
  ]);
  assertEquals(w.s.prompts, ["Or paste the token here and press Enter (it won't show): "]);
  assertEquals(w.s.events, ["say", "prompt"]); // offered from the start, not after a failure
  assertEquals(w.s.released, 1); // the terminal is given back
  assertEquals(w.s.cleared, 1);
  assert(/Got it from your Copy click/.test(text()));
  assertEquals(w.kc.get("Default"), TOKEN);
  assert(!text().includes(TOKEN) && !text().includes(TOKEN.slice(0, 8)), "no part of the token is printed");
  assert(!(await Deno.readTextFile(`${home}/browser.json`)).includes(TOKEN));
});

Deno.test("pair playwright wait: a paste ends the wait at once (the bare token or the copied line), whatever the clipboard holds", async () => {
  for (const typed of [TOKEN, COPIED_LINE, `  ${TOKEN}\n`]) {
    const { c, text } = await ctx();
    const w = waitIO({ clips: ["unrelated"], typed });
    assertEquals(await cmdPairPlaywright(c, {}, w.io), 0, text());
    assertEquals(w.s.prompts.length, 1);
    assert(w.s.clipReads <= 3, "no waiting on the clipboard after the paste"); // the first look, at most one poll
    assertEquals(w.s.cleared, 0); // the clipboard is the person's: only a token Keystand took off it is cleared
    assertEquals(w.kc.get("Default"), TOKEN);
    assert(!/Got it from your Copy click/.test(text()));
    assert(!text().includes(TOKEN));
  }
});

Deno.test("pair playwright wait: nothing in 3 minutes says so and saves nothing", async () => {
  const { c, home, text } = await ctx();
  const w = waitIO({ clips: ["unrelated"], typed: "never" });
  assertEquals(await cmdPairPlaywright(c, {}, w.io), 1);
  assert(/Not paired: no token came in within 3 minutes\. Nothing was saved/.test(text()), text());
  assert(/Next: keystand pair playwright/.test(text()));
  assertEquals(w.s.released, 1);
  assertEquals(w.kc.size, 0);
  assertEquals((await readBrowser(home)).playwright, undefined);
  assertEquals(await fs.exists(`${home}/playwright.json`), false);
});

Deno.test("pair playwright wait: Ctrl+C or an empty Enter at the prompt stops, a wrong or short paste is refused; nothing saved, nothing echoed", async () => {
  const short = TOKEN.slice(0, 42);
  for (
    const [typed, re] of [[null, /stopped before a token came in/], [short, /what you pasted isn't the token/], [
      "hunter2 hunter2",
      /what you pasted isn't the token/,
    ]] as const
  ) {
    const { c, home, text } = await ctx();
    const w = waitIO({ clips: ["unrelated"], typed });
    assertEquals(await cmdPairPlaywright(c, {}, w.io), 1);
    assert(re.test(text()), text());
    assert(!/within 3 minutes/.test(text()));
    if (typed) assert(!text().includes(typed), "what was pasted is never echoed");
    assertEquals(w.kc.size, 0);
    assertEquals((await readBrowser(home)).playwright, undefined);
  }
});

Deno.test("pair playwright wait: with no terminal nothing is read: no prompt, no clipboard, no page opened; --stdin reads the pipe only", async () => {
  const a = await ctx();
  const w = waitIO({ clips: [COPIED_LINE], typed: TOKEN, tty: false });
  assertEquals(await cmdPairPlaywright(a.c, {}, w.io), 2);
  assertEquals([w.s.prompts.length, w.s.clipReads, w.s.opened, w.kc.size], [0, 0, 0, 0]);
  assert(/your own terminal/.test(a.text()));
  const b = await ctx();
  const p = waitIO({ clips: [COPIED_LINE], typed: "A".repeat(43), tty: false, piped: TOKEN + "\n" });
  assertEquals(await cmdPairPlaywright(b.c, { "--stdin": true }, p.io), 0, b.text());
  assertEquals([p.s.prompts.length, p.s.clipReads, p.s.opened], [0, 0, 0]);
  assertEquals(p.kc.get("Default"), TOKEN);
  assert(!b.text().includes(TOKEN));
});
