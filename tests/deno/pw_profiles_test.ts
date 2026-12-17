// Several Chrome profiles paired with the Playwright Extension (docs/browser-backend.md).
import { recordTerminalConsent } from "../../src/helper/consent.ts";
import { assert, assertEquals } from "./_assert.ts";
import {
  cmdPairPlaywright,
  findPwToken,
  pairListPlaywright,
  type PwIO,
  readBrowser,
  revokePlaywright,
} from "../../src/cli/browser.ts";
import { pwProfileFor, pwRows } from "../../src/helper/pwjob.ts";
import type { Ctx } from "../../src/cli/next.ts";
import * as fs from "../../src/core/fs.ts";

const WORK = "W".repeat(43), HOME_TOKEN = "H".repeat(43);
const EMAILS: Record<string, string> = { "Default": "jane@example.com", "Profile 2": "jane@work.example" };

function setup(env?: string) {
  const kc = new Map<string, string>();
  let typed: string | null = null;
  const io: PwIO = {
    account: (p) => Promise.resolve(EMAILS[p] ?? null),
    folderOf: (e) => Promise.resolve(Object.keys(EMAILS).find((k) => EMAILS[k] === e) ?? null),
    env: () => env,
    keychain: {
      get: (a) => Promise.resolve(kc.get(a) ?? null),
      has: (a) => Promise.resolve(kc.has(a)),
      set: (a, t) => (kc.set(a, t), Promise.resolve(true)),
      del: (a) => Promise.resolve(kc.delete(a)),
    },
    doppler: () => Promise.resolve(null),
    place: { read: () => Promise.resolve(null), write: () => Promise.resolve(null) },
    term: {
      stdinTty: () => true,
      hidden: () => Promise.resolve(typed),
      stdin: () => Promise.resolve(""),
    },
    now: () => new Date("2026-12-16T12:00:00Z"),
  };
  return { io, kc, type: (t: string | null) => void (typed = t) };
}
async function ctx() {
  const home = await Deno.makeTempDir({ prefix: "keystand-pwprofiles-" });
  fs.allow(home);
  const out: string[] = [];
  const c = { home, out: (s = "") => out.push(s), err: (s: string) => out.push(s) } as unknown as Ctx;
  await recordTerminalConsent(home, "2026-12-14");
  return { c, home, out };
}
async function two() {
  const x = await ctx();
  const s = setup();
  s.type(HOME_TOKEN);
  assertEquals(await cmdPairPlaywright(x.c, {}, s.io), 0);
  s.type(WORK);
  assertEquals(await cmdPairPlaywright(x.c, { "--profile": "jane@work.example" }, s.io), 0);
  return { ...x, ...s };
}

Deno.test("a second profile is paired beside the first, by its email, with its own token", async () => {
  const { home, kc, out } = await two();
  const b = await readBrowser(home);
  assertEquals(b.playwright?.profile, "Default");
  assertEquals(b.others?.map((p) => [p.profile, p.account]), [["Profile 2", "jane@work.example"]]);
  assertEquals([kc.get("Default"), kc.get("Profile 2")], [HOME_TOKEN, WORK]);
  assert(out.join("\n").includes("stays the default"));
});

Deno.test("--use makes a paired profile the default and keeps the other", async () => {
  const { c, home, io } = await two();
  assertEquals(await cmdPairPlaywright(c, { "--profile": "Profile 2", "--use": true }, io), 0);
  const b = await readBrowser(home);
  assertEquals(b.playwright?.profile, "Profile 2");
  assertEquals(b.others?.map((p) => p.profile), ["Default"]);
});

Deno.test("the token in the environment is never paired or stored as another profile's", async () => {
  const x = await ctx();
  const s = setup(HOME_TOKEN);
  // only the Default profile's Chrome answers to the token in the environment
  s.io.ping = (_r, p) => Promise.resolve(p === "Default");
  assertEquals(await cmdPairPlaywright(x.c, {}, s.io), 0);
  assertEquals((await findPwToken("Default", s.io, x.home))?.where, "environment");
  assertEquals(await findPwToken("Profile 2", s.io, x.home, true), null);
  // a run may still be handed one for a profile nobody paired
  assertEquals((await findPwToken("Profile 2", s.io, x.home))?.where, "environment");
  s.type(WORK);
  assertEquals(await cmdPairPlaywright(x.c, { "--profile": "Profile 2" }, s.io), 0);
  assertEquals(await findPwToken("Profile 2", s.io, x.home), { token: WORK, where: "keychain" });
  assertEquals((await findPwToken("Default", s.io, x.home))?.token, HOME_TOKEN);
});

Deno.test("which Chrome a run uses: the named one, else the one that made the key, else the default", async () => {
  const { home } = await two();
  const b = await readBrowser(home);
  assertEquals(pwProfileFor(b, {}), { profile: "Default" });
  assertEquals(pwProfileFor(b, { named: "JANE@work.example" }), { profile: "Profile 2" });
  assertEquals(pwProfileFor(b, { named: "Profile 2" }), { profile: "Profile 2" });
  assertEquals(pwProfileFor(b, { made: "Profile 2" }), { profile: "Profile 2" });
  assertEquals(pwProfileFor(b, { made: null }), { profile: "Default" });
  assert("error" in pwProfileFor(b, { named: "someone@else.example" }));
  assert("error" in pwProfileFor(b, { made: "Profile 9" }));
});

Deno.test("the runner is told the profile folder", async () => {
  const { home } = await two();
  const seen: unknown[] = [];
  const spawn = (_b: string, _a: string[], o: { stdin: string }) => {
    seen.push(JSON.parse(o.stdin).profileDirectory);
    return Promise.resolve({ out: '{"ok":true,"data":{}}', err: "", code: 0, timedOut: false });
  };
  const o = { spawn, findBin: () => Promise.resolve("/bin/runner") };
  const args = { url: "https://example.com/keys", domains: ["example.com"] };
  await pwRows(home, args, { ...o, profile: "Profile 2" });
  await pwRows(home, args, o);
  assertEquals(seen, ["Profile 2", "Default"]);
  assert("error" in await pwRows(home, args, { ...o, profile: "Profile 9" }));
  assertEquals(seen.length, 2);
});

Deno.test("pair list shows both; revoking one leaves the other working", async () => {
  const { c, home, io, kc } = await two();
  const l = await pairListPlaywright(c, io);
  assertEquals(l.lines.length, 2);
  assert(/Default \(jane@example.com\).*default/.test(l.lines[0]) && /Profile 2 .*with --profile/.test(l.lines[1]));
  assertEquals(await revokePlaywright(c, io, "jane@example.com"), 1);
  assertEquals([...kc.keys()], ["Profile 2"]);
  const b = await readBrowser(home);
  assertEquals([b.backend, b.playwright?.profile, b.others], ["playwright", "Profile 2", undefined]);
  assertEquals(await revokePlaywright(c, io, "Profile 7"), 0);
  assertEquals(await revokePlaywright(c, io), 1);
  assertEquals((await readBrowser(home)).backend, "keystand");
});
