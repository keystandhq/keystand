// Pairing by the Copy click: only the extension's own copied line is taken, and the clipboard is cleared after.
import { assertEquals } from "./_assert.ts";
import { type ClipIO, tokenFromCopy } from "../../src/helper/pwclip.ts";

const TOKEN = "x".repeat(43);
const LINE = `PLAYWRIGHT_MCP_EXTENSION_TOKEN=${TOKEN}`;

function fake(clips: (string | null)[]) {
  let t = 0, cleared = 0;
  const io: ClipIO = {
    open: () => Promise.resolve(true),
    read: () => Promise.resolve(clips.length > 1 ? clips.shift()! : clips[0]),
    clear: () => Promise.resolve(void cleared++),
    sleep: (ms) => Promise.resolve(void (t += ms)),
    now: () => t,
  };
  return { io, cleared: () => cleared };
}
const quiet = () => {};

Deno.test("waits for the Copy click, takes the token and clears the clipboard", async () => {
  const f = fake(["something else", "something else", "something else", LINE]);
  assertEquals(await tokenFromCopy("Default", quiet, f.io), TOKEN);
  assertEquals(f.cleared(), 1);
});

Deno.test("anything that isn't the Copy button's line is left alone", async () => {
  for (const other of [TOKEN, "hunter2", `${LINE} and more`, `OTHER_TOKEN=${TOKEN}`]) {
    const f = fake([other]);
    assertEquals(await tokenFromCopy("Default", quiet, f.io, 2000), null, other);
    assertEquals(f.cleared(), 0);
  }
});

Deno.test("no clipboard here: null at once, so the caller asks for a paste", async () => {
  const said: string[] = [];
  assertEquals(await tokenFromCopy("Default", (s) => void said.push(s), fake([null]).io), null);
  assertEquals(said, []);
});

Deno.test("copied something else right after: the token is taken but the newer clipboard is not cleared", async () => {
  const f = fake(["a", LINE, "newer"]);
  assertEquals(await tokenFromCopy("Default", quiet, f.io), TOKEN);
  assertEquals(f.cleared(), 0);
});
