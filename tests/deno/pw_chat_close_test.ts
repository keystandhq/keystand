// An open Intercom messenger over the keys list is closed by its own launcher before the revoke's press (Currents, a new
// account). Fake pages only: no browser, no keys.
import { assertEquals } from "./_assert.ts";
import { type ChatClosePage, closeChatMessenger, INTERCOM_OPEN_LAUNCHER } from "../../src/playwright/chat_close.ts";

function fake(o: { count: number; visible?: boolean; clickFails?: boolean }) {
  const seen: string[] = [];
  let clicks = 0;
  const page: ChatClosePage = {
    locator(sel: string) {
      seen.push(sel);
      return {
        count: () => Promise.resolve(o.count),
        first: () => ({
          isVisible: () => Promise.resolve(o.visible ?? true),
          click: () => {
            clicks++;
            return o.clickFails ? Promise.reject(new Error("covered")) : Promise.resolve();
          },
        }),
      };
    },
    waitForTimeout: () => Promise.resolve(),
  };
  return { page, seen, clicks: () => clicks };
}

Deno.test("chat close: the open messenger's launcher is pressed once", async () => {
  const f = fake({ count: 1 });
  assertEquals(await closeChatMessenger(f.page), true);
  assertEquals(f.clicks(), 1);
  assertEquals(f.seen, [INTERCOM_OPEN_LAUNCHER]);
});

Deno.test("chat close: no open messenger, a hidden launcher or two launchers: nothing pressed", async () => {
  for (const o of [{ count: 0 }, { count: 2 }, { count: 1, visible: false }]) {
    const f = fake(o);
    assertEquals(await closeChatMessenger(f.page), false);
    assertEquals(f.clicks(), 0);
  }
});

Deno.test("chat close: a failed press is not retried and does not throw", async () => {
  const f = fake({ count: 1, clickFails: true });
  assertEquals(await closeChatMessenger(f.page), false);
  assertEquals(f.clicks(), 1);
});

Deno.test("chat close: a page without locator (a test fake) is left alone", async () => {
  assertEquals(
    await closeChatMessenger({ waitForTimeout: () => Promise.resolve() } as unknown as ChatClosePage),
    false,
  );
});

Deno.test("chat close: only the launcher of an open Intercom messenger matches, never one that would open it", () => {
  const re = /title\^="Close Intercom" i/;
  assertEquals(re.test(INTERCOM_OPEN_LAUNCHER), true);
  assertEquals(INTERCOM_OPEN_LAUNCHER.includes("Open"), false);
});

// CHAT_NOTES (1.1.9): only Intercom's notification frames are hidden, by style; the launcher and the messenger never.
import { hideChatNotes, hideFrames, INTERCOM_NOTE_FRAMES } from "../../src/playwright/chat_close.ts";

function fakeFrame(tag: string, name: string) {
  const props = new Map<string, string>();
  return {
    tagName: tag,
    name,
    style: {
      get visibility() {
        return props.get("visibility") ?? "";
      },
      get pointerEvents() {
        return props.get("pointer-events") ?? "";
      },
      setProperty: (k: string, v: string) => props.set(k, v),
    },
    props,
  };
}

Deno.test("chat notes: the selector names Intercom's notification frames only", () => {
  assertEquals(INTERCOM_NOTE_FRAMES, 'iframe[name^="intercom-notification"]');
  assertEquals(/launcher|messenger/.test(INTERCOM_NOTE_FRAMES), false);
});

Deno.test("chat notes: hideFrames hides each matching iframe once, by style only", () => {
  const note = fakeFrame("IFRAME", "intercom-notification-stack-frame");
  const notIframe = fakeFrame("DIV", "intercom-notification-x");
  const g = globalThis as unknown as { document?: unknown };
  const had = g.document;
  g.document = {
    querySelectorAll: (sel: string) => {
      assertEquals(sel, INTERCOM_NOTE_FRAMES);
      return [note, notIframe];
    },
  };
  try {
    assertEquals(hideFrames(INTERCOM_NOTE_FRAMES), 1);
    assertEquals(note.props.get("visibility"), "hidden");
    assertEquals(note.props.get("pointer-events"), "none");
    assertEquals(notIframe.props.size, 0);
    assertEquals(hideFrames(INTERCOM_NOTE_FRAMES), 0); // already hidden: nothing again
  } finally {
    g.document = had;
  }
});

Deno.test("chat notes: hideChatNotes passes the fixed selector, survives a failing page and a page without evaluate", async () => {
  const seen: unknown[] = [];
  const ok = {
    waitForTimeout: () => Promise.resolve(),
    evaluate: (_f: unknown, a: unknown) => (seen.push(a), Promise.resolve(2)),
  } as unknown as ChatClosePage;
  assertEquals(await hideChatNotes(ok), 2);
  assertEquals(seen, [INTERCOM_NOTE_FRAMES]);
  const bad = {
    waitForTimeout: () => Promise.resolve(),
    evaluate: () => Promise.reject(new Error("detached")),
  } as unknown as ChatClosePage;
  assertEquals(await hideChatNotes(bad), 0);
  assertEquals(await hideChatNotes({ waitForTimeout: () => Promise.resolve() } as unknown as ChatClosePage), 0);
});
