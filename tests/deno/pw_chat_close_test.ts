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
