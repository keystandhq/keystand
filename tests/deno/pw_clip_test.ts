// Pairing by the Copy click: only the extension's own copied line is taken, and the clipboard is cleared after.
import { assertEquals } from "./_assert.ts";
import { type ClipIO, tokenFromCopy, waitLines } from "../../src/helper/pwclip.ts";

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
  assertEquals(/Copy/.test(said[0]) && /Waiting for your click or your paste/.test(said[0]), true);
});

Deno.test("clipboard and paste at once: a paste wins", async () => {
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
  assertEquals(/Waiting/.test(said[0]), false);
});

Deno.test("Ctrl-C at the prompt: null, nothing more asked", async () => {
  assertEquals(await tokenFromCopy("Default", quiet, fake(["a"]).io, 2000, () => Promise.resolve(null)), null);
});

Deno.test("the wait lines name the click path, say a paste works too, and how long the wait is", () => {
  const both = waitLines(true, true, true).split("\n");
  assertEquals(both, [
    "In Chrome, click Copy next to the token.",
    "Can't see it? In Chrome: puzzle-piece icon > Playwright Extension > Copy.",
    "Waiting for your click or your paste (up to 3 minutes, Ctrl+C to stop)...",
  ]);
  // the page didn't open: the path is the first line
  assertEquals(
    waitLines(false, true, true).split("\n")[0],
    "In Chrome: puzzle-piece icon > Playwright Extension > Copy.",
  );
  // no clipboard to watch: no "waiting for your click", the paste is the way
  assertEquals(/Waiting/.test(waitLines(true, false, true)), false);
  assertEquals(/paste the token below/.test(waitLines(true, false, true)), true);
  assertEquals(/or your paste/.test(waitLines(true, true, false)), false);
});

Deno.test("the prompt is told whether the clipboard is watched too, and is opened before the first clipboard poll", async () => {
  const order: string[] = [];
  const f = fake(["a"]);
  const read = f.io.read;
  let first = true;
  f.io.read = () => (first ? (first = false) : order.push("poll"), read());
  const seen: boolean[] = [];
  const paste = (both: boolean) => (seen.push(both), order.push("prompt"), Promise.resolve(LINE));
  assertEquals(await tokenFromCopy("Default", quiet, f.io, 2000, paste), LINE);
  assertEquals(seen, [true]);
  assertEquals(order[0], "prompt");
  const none: boolean[] = [];
  await tokenFromCopy("Default", quiet, fake([null]).io, 2000, (b) => (none.push(b), Promise.resolve(LINE)));
  assertEquals(none, [false]);
});

Deno.test("clipboard and paste at once: nothing in time ends the wait with null, the clipboard untouched", async () => {
  const f = fake(["unrelated"]);
  const never = () => new Promise<string | null>(() => {});
  assertEquals(await tokenFromCopy("Default", quiet, f.io, 2000, never), null);
  assertEquals(f.cleared(), 0);
});
