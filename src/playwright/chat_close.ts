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
