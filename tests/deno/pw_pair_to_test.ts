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

import { removeUserToken, userPlace } from "../../src/helper/pwplace.ts";

Deno.test("user file: profiles side by side, 0600 in a 0700 folder, removable one at a time", async () => {
  const home = (await Deno.makeTempDir()) + "/ks";
  fs.allow(home);
  const a = userPlace(home, "Default"), b = userPlace(home, "Profile 2"), t2 = "y".repeat(43);
  assertEquals(await writePlace(a, TOKEN), null);
  assertEquals(await writePlace(b, t2), null);
  assertEquals(await readPlace(a), TOKEN);
  assertEquals(await readPlace(b), t2);
  assertEquals((await Deno.stat(`${home}/playwright.json`)).mode! & 0o777, 0o600);
  assertEquals((await Deno.stat(home)).mode! & 0o777, 0o700);
  assert(typeof (await writePlace(userPlace(home, "../x"), TOKEN)) === "string");
  await removeUserToken({ path: `${home}/playwright.json`, profile: "Default" });
  assertEquals(await readPlace(a), null);
  assertEquals(await readPlace(b), t2);
});

Deno.test("pair without --to and with no OS vault saves to the default file, and the runner finds it", async () => {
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
    userFile: true,
    term: { stdinTty: () => false, hidden: () => Promise.resolve(null), stdin: () => Promise.resolve(TOKEN) },
    now: () => new Date(),
  };
  const said: string[] = [];
  const c = { home, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  // deno-lint-ignore no-explicit-any
  assertEquals(await cmdPairPlaywright(c as any, { "--stdin": true }, io), 0);
  assertEquals(kc.size, 0);
  const file = `${home}/playwright.json`;
  assertEquals(JSON.parse(await Deno.readTextFile(file)), { Default: TOKEN });
  assertEquals((await Deno.stat(file)).mode! & 0o777, 0o600);
  assert(!said.join("\n").includes(TOKEN));
  const b = await readBrowser(home);
  assertEquals(b.playwright?.where, "user");
  assertEquals(b.playwright?.place, { kind: "user", path: file, profile: "Default" });
  assertEquals((await findPwToken("Default", io, home))?.token, TOKEN);
  // a token kept in the Keychain by an older pairing is still found
  const old = fakeLegacy(io, "Profile 9", "k".repeat(43));
  assertEquals((await findPwToken("Profile 9", old, home))?.where, "keychain");
  await Deno.remove(home, { recursive: true });
});

function fakeLegacy(io: PwIO, profile: string, token: string): PwIO {
  return { ...io, keychain: { ...io.keychain, get: (a) => Promise.resolve(a === profile ? token : null) } };
}

for (const had of [false, true]) {
  const name = had
    ? "re-pairing moves a token from the file into the OS vault"
    : "pair saves the token in the OS vault where there is one";
  Deno.test(name, async () => {
    const home = await Deno.makeTempDir();
    fs.allow(home);
    await recordTerminalConsent(home, "2026-12-16");
    if (had) assertEquals(await writePlace(userPlace(home, "Default"), TOKEN), null);
    const kc = new Map<string, string>();
    const io: PwIO = {
      kind: "wincred",
      env: () => undefined,
      keychain: {
        get: (a) => Promise.resolve(kc.get(a) ?? null),
        has: (a) => Promise.resolve(kc.has(a)),
        set: (a, t) => Promise.resolve(!!kc.set(a, t)),
        del: () => Promise.resolve(true),
      },
      doppler: () => Promise.resolve(null),
      place: { read: readPlace, write: writePlace },
      userFile: true,
      vaultToken: true,
      forget: (p) => p.kind === "user" ? removeUserToken(p) : Promise.resolve(),
      term: { stdinTty: () => false, hidden: () => Promise.resolve(null), stdin: () => Promise.resolve(TOKEN) },
      now: () => new Date(),
    };
    const c = { home, out: () => {}, err: () => {} };
    // deno-lint-ignore no-explicit-any
    assertEquals(await cmdPairPlaywright(c as any, { "--stdin": true }, io), 0);
    assertEquals(kc.get("Default"), TOKEN);
    assertEquals(await readPlace(userPlace(home, "Default")), null);
    assertEquals((await readBrowser(home)).playwright?.where, "keychain");
    assertEquals((await findPwToken("Default", io, home))?.where, "keychain");
    await Deno.remove(home, { recursive: true });
  });
}
