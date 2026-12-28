// An open Intercom messenger over the keys list (Currents, on a new account: "Intercom live chat", 400 px wide at the
// right of the view) covers the rows' delete controls, and the revoke's one press would time out on it. Before the list
// is read, the messenger is closed with its own launcher, and only while the launcher says it closes the messenger
// (Intercom titles it "Close Intercom Messenger" while open, "Open Intercom Messenger" while closed). Nothing else is
// pressed: no control inside the messenger, no message, nothing that opens it. At most one press; Intercom keeps it
// closed on later loads.

/** the launcher of an open Intercom messenger (its title is "Close Intercom Messenger" only while the messenger is open) */
export const INTERCOM_OPEN_LAUNCHER = 'iframe[name^="intercom-launcher"][title^="Close Intercom" i]';

/** The little of a Playwright page this needs (tests pass a fake). */
export interface ChatClosePage {
  locator(sel: string): {
    count(): Promise<number>;
    first(): { isVisible(): Promise<boolean>; click(o?: { timeout?: number }): Promise<unknown> };
  };
  waitForTimeout(ms: number): Promise<unknown>;
  evaluate?<T, A>(fn: (a: A) => T, a: A): Promise<T>;
}

/** Close an open Intercom messenger by its launcher, once. True when the launcher was pressed. */
export async function closeChatMessenger(page: ChatClosePage): Promise<boolean> {
  let l: ReturnType<ChatClosePage["locator"]> | undefined;
  try {
    l = page.locator?.(INTERCOM_OPEN_LAUNCHER);
  } catch {
    return false;
  }
  if (!l || (await l.count().catch(() => 0)) !== 1) return false;
  const one = l.first();
  if (!await one.isVisible().catch(() => false)) return false;
  const ok = await one.click({ timeout: 3000 }).then(() => true, () => false);
  if (ok) await page.waitForTimeout(1000).catch(() => {});
  return ok;
}

// CHAT_NOTES (nav flag, on since 1.1.9; Kong Konnect on a new account): Intercom's welcome message is drawn in its own
// "notification stack" iframe at the bottom right, outside the messenger and with no launcher saying "Close". On a short
// window it lies over the row menu's Delete, and the revoke's press times out on it (the press counted, nothing deleted).
// Before each revoke press, only Intercom's notification frames (their name starts "intercom-notification") are hidden
// in our own tab: visibility hidden and pointer-events none, set on the frame element. Nothing inside a frame is touched,
// nothing is pressed, no message is read or answered, and the launcher and the messenger stay as they are.

/** Intercom's notification frames only: never the launcher, never the messenger. */
export const INTERCOM_NOTE_FRAMES = 'iframe[name^="intercom-notification"]';

/** in-page, self-contained: hide the matching frames; how many were hidden now */
export function hideFrames(sel: string): number {
  let n = 0;
  for (const f of Array.from(document.querySelectorAll(sel))) {
    if (f.tagName !== "IFRAME") continue;
    const st = (f as HTMLElement).style;
    if (st.visibility === "hidden" && st.pointerEvents === "none") continue;
    st.setProperty("visibility", "hidden", "important");
    st.setProperty("pointer-events", "none", "important");
    n++;
  }
  return n;
}

/** Hide Intercom's notification frames in our tab before a revoke press. The number hidden; 0 on any error. */
export async function hideChatNotes(page: ChatClosePage): Promise<number> {
  if (typeof page.evaluate !== "function") return 0;
  return await page.evaluate(hideFrames, INTERCOM_NOTE_FRAMES).then((n) => Number(n) || 0, () => 0);
}
