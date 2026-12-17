import { recordTerminalConsent } from "../../src/helper/consent.ts";
// keystand pair playwright --to: the token goes where the human said, and the runner finds it there.
import { assert, assertEquals } from "./_assert.ts";
import { cmdPairPlaywright, findPwToken, type PwIO, readBrowser } from "../../src/cli/browser.ts";
import { parsePlace, readPlace, writePlace } from "../../src/helper/pwplace.ts";
import * as fs from "../../src/core/fs.ts";

const TOKEN = "x".repeat(43);

Deno.test("--to parses keychain, doppler and file, and nothing else", () => {
  assertEquals(parsePlace("keychain", "/p"), "keychain");
  assertEquals(parsePlace("file:.env.pw", "/p"), { kind: "file", path: "/p/.env.pw" });
  assertEquals(parsePlace("doppler:project=web,config=dev", "/p"), { kind: "doppler", project: "web", config: "dev" });
  for (const bad of ["", "file:", "doppler:project=web", "doppler:project=-x,config=dev", "webhook:https://x"]) {
    assert("error" in (parsePlace(bad, "/p") as object), bad);
  }
});

Deno.test("a file keeps its other lines, is 0600, and reads back", async () => {
  const dir = await Deno.makeTempDir(), path = `${dir}/.env.pw`;
  await Deno.writeTextFile(path, "OTHER=1\nPLAYWRIGHT_MCP_EXTENSION_TOKEN=old\n");
  assertEquals(await writePlace({ kind: "file", path }, TOKEN), null);
  assertEquals(await Deno.readTextFile(path), `OTHER=1\nPLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}\n`);
  assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
  assertEquals(await readPlace({ kind: "file", path }), TOKEN);
  await Deno.remove(dir, { recursive: true });
});

Deno.test("a file git would commit is refused", async () => {
  const dir = await Deno.makeTempDir();
  await new Deno.Command("git", { args: ["init", "-q", dir] }).output();
  const why = await writePlace({ kind: "file", path: `${dir}/token.txt` }, TOKEN);
  assert(why?.includes("not gitignored"), String(why));
  assertEquals(await Deno.stat(`${dir}/token.txt`).then(() => true, () => false), false);
  await Deno.remove(dir, { recursive: true });
});

Deno.test("pair --to: the token goes there and not to the Keychain, is never printed, and the runner finds it", async () => {
  const home = await Deno.makeTempDir(), path = `${home}/tok.env`;
  fs.allow(home);
  await recordTerminalConsent(home, "2026-12-16");
  let kept = 0;
  const io: PwIO = {
    kind: "keychain",
    env: () => undefined,
    keychain: {
      get: () => Promise.resolve(null),
      has: () => Promise.resolve(false),
      set: () => Promise.resolve(!!++kept),
      del: () => Promise.resolve(true),
    },
    doppler: () => Promise.resolve(null),
    place: { read: readPlace, write: writePlace },
    term: { stdinTty: () => false, hidden: () => Promise.resolve(null), stdin: () => Promise.resolve(TOKEN) },
    now: () => new Date(),
  };
  const said: string[] = [];
  const c = { home, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  // deno-lint-ignore no-explicit-any
  const code = await cmdPairPlaywright(c as any, { "--stdin": true, "--to": `file:${path}` }, io);
  assertEquals(code, 0, said.join("\n"));
  assertEquals(kept, 0);
  assert(!said.join("\n").includes(TOKEN));
  assertEquals((await readBrowser(home)).playwright?.place, { kind: "file", path });
  assert(!(await Deno.readTextFile(`${home}/browser.json`)).includes(TOKEN));
  assertEquals(await findPwToken("Default", io, home), { token: TOKEN, where: "file" });
  assertEquals(await findPwToken("Profile 9", io, home), null);
  await Deno.remove(home, { recursive: true });
});

import { defaultPlace } from "../../src/helper/pwplace.ts";

Deno.test("default place: .env.pw in a project that ignores it, else a file under the home folder", async () => {
  const git = (d: string, ...a: string[]) => new Deno.Command("git", { args: ["-C", d, ...a] }).output();
  const home = await Deno.makeTempDir(), proj = await Deno.makeTempDir();
  fs.allow(home);
  fs.allow(proj);
  await git(proj, "init", "-q");
  // not ignored: the home folder, never the project
  const a = await defaultPlace("Profile 2", proj, home);
  assertEquals(a, { kind: "file", path: `${home}/playwright/Profile-2.env` });
  assertEquals((await Deno.stat(`${home}/playwright`)).mode! & 0o777, 0o700);
  // ignored: the project's .env.pw
  await Deno.writeTextFile(`${proj}/.gitignore`, ".env.pw\n");
  const real = await Deno.realPath(proj);
  assertEquals(await defaultPlace("Default", proj, home), { kind: "file", path: `${real}/.env.pw` });
  // no project at all: the home folder
  const bare = await Deno.makeTempDir();
  fs.allow(bare);
  assertEquals((await defaultPlace("Default", bare, home) as { path: string }).path, `${home}/playwright/Default.env`);
  for (const d of [home, proj, bare]) await Deno.remove(d, { recursive: true });
});

Deno.test("pair without --to saves to the default file, not the Keychain, and the runner finds it", async () => {
  const home = await Deno.makeTempDir();
  fs.allow(home);
  await recordTerminalConsent(home, "2026-12-16");
  const kc = new Map<string, string>();
  const io: PwIO = {
    kind: "none",
    env: () => undefined,
    keychain: {
      get: (a) => Promise.resolve(kc.get(a) ?? null),
      has: () => Promise.resolve(false),
      set: (a, t) => Promise.resolve(!!kc.set(a, t)),
      del: () => Promise.resolve(true),
    },
    doppler: () => Promise.resolve(null),
    place: { read: readPlace, write: writePlace },
    defaultPlace: (profile, _cwd, h) => defaultPlace(profile, home, h), // home has no project: the home folder
    term: { stdinTty: () => false, hidden: () => Promise.resolve(null), stdin: () => Promise.resolve(TOKEN) },
    now: () => new Date(),
  };
  const said: string[] = [];
  const c = { home, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  // deno-lint-ignore no-explicit-any
  assertEquals(await cmdPairPlaywright(c as any, { "--stdin": true }, io), 0);
  assertEquals(kc.size, 0);
  const file = `${home}/playwright/Default.env`;
  assertEquals(await Deno.readTextFile(file), `PLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}\n`);
  assertEquals((await Deno.stat(file)).mode! & 0o777, 0o600);
  assert(!said.join("\n").includes(TOKEN));
  const b = await readBrowser(home);
  assertEquals(b.playwright?.where, "file");
  assertEquals(b.playwright?.place, { kind: "file", path: file });
  assertEquals((await findPwToken("Default", io, home))?.token, TOKEN);
  // a token kept in the Keychain by an older pairing is still found
  const old = fakeLegacy(io, "Profile 9", "k".repeat(43));
  assertEquals((await findPwToken("Profile 9", old, home))?.where, "keychain");
  await Deno.remove(home, { recursive: true });
});

function fakeLegacy(io: PwIO, profile: string, token: string): PwIO {
  return { ...io, keychain: { ...io.keychain, get: (a) => Promise.resolve(a === profile ? token : null) } };
}
