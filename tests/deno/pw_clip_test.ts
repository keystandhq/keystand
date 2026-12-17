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

Deno.test("clipboard and paste at once: the Copy click wins while the prompt waits, and the prompt says both", async () => {
  const said: string[] = [];
  const f = fake(["a", "a", LINE]);
  const never = () => new Promise<string | null>(() => {});
  assertEquals(await tokenFromCopy("Default", (s) => void said.push(s), f.io, 2000, never), TOKEN);
  assertEquals(said.length, 1);
  assertEquals(/click Copy/.test(said[0]) && /clears it from the clipboard/.test(said[0]), true);
});

Deno.test("clipboard and paste at once: a paste wins, and it isn't timed out", async () => {
  const f = fake(["unrelated"]);
  let ticks = 0;
  f.io.sleep = () => new Promise((r) => setTimeout(() => r(void ticks++), 1));
  const pasted = () => new Promise<string | null>((r) => setTimeout(() => r(LINE), 5));
  assertEquals(await tokenFromCopy("Default", quiet, f.io, 1, pasted), LINE);
  assertEquals(f.cleared(), 0);
});

Deno.test("no clipboard but a prompt: asks for the paste once", async () => {
  const said: string[] = [];
  assertEquals(
    await tokenFromCopy("Default", (s) => void said.push(s), fake([null]).io, 2000, () => Promise.resolve(LINE)),
    LINE,
  );
  assertEquals(said.length, 1);
  assertEquals(/clipboard/.test(said[0]), false);
});

Deno.test("Ctrl-C at the prompt: null, nothing more asked", async () => {
  assertEquals(await tokenFromCopy("Default", quiet, fake(["a"]).io, 2000, () => Promise.resolve(null)), null);
});
