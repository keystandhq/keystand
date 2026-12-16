// Playwright with no Keystand extension: an approval that would be a popup click becomes a yes at the terminal, never a pass.
import { assert, assertEquals } from "./_assert.ts";
import { gatedApprove } from "../../src/helper/phase3.ts";
import * as fs from "../../src/core/fs.ts";

async function ask(o: { pw: boolean; connected: string[]; yes?: boolean; hostile?: boolean }) {
  const home = await Deno.makeTempDir();
  fs.allow(home);
  const h = {
    o: { home },
    log: () => {},
    connected: () => o.connected,
    route: () => Promise.resolve(o.connected.length ? { target: o.connected[0] } : { error: "no extension" }),
    dispatch: () => Promise.resolve({ data: { approved: false } }),
  };
  // deno-lint-ignore no-explicit-any
  const r = await gatedApprove(h as any, { kind: "get-mint", site: "example", title: "t", detail: "d" }, {
    setting: "mint_approval",
    trusted: (m) => m === "trusted",
    pw: o.pw,
    terminalYes: o.yes,
    hostile: o.hostile,
  });
  await Deno.remove(home, { recursive: true });
  return r;
}

Deno.test("no extension + Playwright: not approved until a person types yes", async () => {
  const r = await ask({ pw: true, connected: [] });
  assertEquals([r.ok, r.terminal], [false, true]);
});

Deno.test("no extension + Playwright + yes at the terminal: approved", async () => {
  assert((await ask({ pw: true, connected: [], yes: true })).ok);
});

Deno.test("without Playwright a claimed terminal yes does not replace the popup", async () => {
  assert(!(await ask({ pw: false, connected: [], yes: true })).ok);
});

Deno.test("with an extension connected the popup still decides", async () => {
  assert(!(await ask({ pw: true, connected: ["a@example.com"], yes: true })).ok);
});

Deno.test("a session that saw hidden instructions never gets the terminal way", async () => {
  assert(!(await ask({ pw: true, connected: [], yes: true, hostile: true })).ok);
});
