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
  await Deno.writeTextFile(
    `${home}/consents.json`,
    JSON.stringify([{ profile: "terminal", version: "terminal-1", agreedAt: "2026-12-16T00:00:00Z" }]),
  );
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
