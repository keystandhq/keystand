// Pairing by the Copy click: only the extension's own copied line is taken, and the clipboard is cleared after.
import { assertEquals } from "./_assert.ts";
import { type ClipIO, copyWaitText, tokenFromCopy } from "../../src/helper/pwclip.ts";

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
  // what it waits for, where to click, and that a paste works too
  assertEquals(
    said[0].split("\n"),
    [
      "Keystand is waiting for you to copy the Playwright Extension's token.",
      "A Chrome tab just opened: click Copy there (the button next to the token).",
      "No tab? In Chrome: puzzle-piece icon > Playwright Extension > Copy (the button next to the token).",
      "Keystand sees the copy by itself and goes on. Pasting works too, whichever comes first. (Ctrl+C to stop)",
    ],
  );
});

Deno.test("the prompt is told whether the clipboard is watched too, so it can say 'Or paste'", async () => {
  const both: boolean[] = [];
  const paste = (b: boolean) => (both.push(b), Promise.resolve(LINE));
  await tokenFromCopy("Default", quiet, fake(["a"]).io, 2000, paste);
  await tokenFromCopy("Default", quiet, fake([null]).io, 2000, paste);
  assertEquals(both, [true, false]);
});

Deno.test("the wait lines: the click path when no tab opened, and a time limit only when nothing can be pasted", () => {
  const path = "In Chrome: puzzle-piece icon > Playwright Extension > Copy (the button next to the token).";
  assertEquals(copyWaitText(false, true, true).split("\n")[1], path);
  assertEquals(/No tab\?/.test(copyWaitText(false, true, true)), false);
  assertEquals(/It waits 2 minutes/.test(copyWaitText(true, true, false)), true);
  assertEquals(/Pasting works too/.test(copyWaitText(true, true, false)), false);
  // no clipboard: nothing is being waited for but the paste
  assertEquals(copyWaitText(false, false, true).split("\n"), [
    "Keystand needs the Playwright Extension's token.",
    path,
  ]);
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
  assertEquals(/Waiting/.test(said[0]), false);
});

Deno.test("Ctrl-C at the prompt: null, nothing more asked", async () => {
  assertEquals(await tokenFromCopy("Default", quiet, fake(["a"]).io, 2000, () => Promise.resolve(null)), null);
});
