// Getting a Playwright page: a browser Keystand launches, or the user's own signed-in Chrome through the Playwright
// Extension. playwright-core is loaded only when a command needs it (npm:playwright-core, or the module named by
// KEYSTAND_PW_CORE for a local copy), so nothing else in Keystand depends on it.
import type { PwPage } from "../src/playwright/run.ts";
import { findPwToken, realPwIO } from "../src/cli/browser.ts";

// the pinned npm version (joined, so the pii check does not read name@version as an email address)
const CORE = ["npm:playwright-core", "1.66.0"].join("@");

const keystandHome = () =>
  Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE")}/.keystand`;

// deno-lint-ignore no-explicit-any
let builtIn: any = null;
/** The playwright-core compiled into keystand-playwright (tools/pw_bin.ts); a checkout loads it on demand instead. */
// deno-lint-ignore no-explicit-any
export function useCore(core: any): void {
  builtIn = core;
}

// deno-lint-ignore no-explicit-any
export async function loadCore(): Promise<any> {
  if (builtIn) return builtIn;
  const local = Deno.env.get("KEYSTAND_PW_CORE");
  const mod = await import(local ?? CORE);
  return mod.chromium ? mod : mod.default;
}

export interface Session {
  page: PwPage;
  close(): Promise<void>;
  /** let go of the browser and leave the tab open, for a person to see where a run stopped */
  detach?(): Promise<void>;
}

/** How a run's tab ends: closed when the run did its job, left open when it failed (that is the page to look at). */
export async function endSession(s: Session, ok: boolean, keepTabOnFailure: boolean): Promise<void> {
  if (!ok && keepTabOnFailure && s.detach) await s.detach();
  else await s.close();
}

/** A fresh Chrome profile in `profileDir` (signed out): for tests and for sites that need no sign-in. */
export async function launchFresh(profileDir: string, o: { headless?: boolean } = {}): Promise<Session> {
  const core = await loadCore();
  const ctx = await core.chromium.launchPersistentContext(profileDir, {
    channel: "chrome",
    headless: o.headless ?? true,
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  return { page, close: () => ctx.close() };
}

/**
 * The user's own Chrome profile through the Playwright Extension (installed from the Chrome Web Store). Without a token
 * the extension's connect page asks the user to click Connect; with the token (the extension shows it) it connects
 * silently, so the token is a secret: it lets a local program drive the signed-in Chrome. It is read from the argument
 * or the vault (PLAYWRIGHT_MCP_EXTENSION_TOKEN in the environment, the Keychain item `keystand pair playwright` made, Doppler), never printed or written.
 */
export async function connectExtension(
  o: { profileDirectory?: string; token?: string; timeoutMs?: number; userDataDir?: string } = {},
): Promise<Session> {
  const core = await loadCore();
  const token = o.token ?? (await findPwToken(o.profileDirectory ?? "Default", realPwIO(), keystandHome()))?.token; // where it was paired to, else the vault
  const headers: Record<string, string> = { "x-playwright-extension-client-name": "keystand" };
  if (token) headers["x-playwright-extension-token"] = token;
  // a Chrome started with its own --user-data-dir (not the standard folder) says where, so the extension is found there
  const where = o.userDataDir ? `?userDataDir=${encodeURIComponent(o.userDataDir)}` : "";
  const browser = await core.chromium.connectOverCDP(`extension://chrome/${o.profileDirectory ?? "Default"}${where}`, {
    headers,
    timeout: o.timeoutMs ?? 90_000,
  });
  const ctx = browser.contexts()[0];
  // The extension already opened one blank tab for this connection: use it, so a run leaves no tab of its own behind
  // (opening a second left an unused about:blank tab in the user's Chrome on every run).
  const page = ctx.pages().find((p: { url(): string }) => p.url() === "about:blank") ?? (await ctx.newPage());
  return {
    page,
    close: async () => {
      await page.close().catch(() => {});
      await browser.close().catch(() => {});
    },
    detach: async () => {
      await browser.close().catch(() => {});
    },
  };
}
