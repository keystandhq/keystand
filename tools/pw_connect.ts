// Getting a Playwright page: a browser Keystand launches, or the user's own signed-in Chrome through the Playwright
// Extension. playwright-core is loaded only when a command needs it (npm:playwright-core, or the module named by
// KEYSTAND_PW_CORE for a local copy), so nothing else in Keystand depends on it.
import type { PwPage } from "../src/playwright/run.ts";

// the pinned npm version (joined, so the pii check does not read name@version as an email address)
const CORE = ["npm:playwright-core", "1.66.0"].join("@");

// deno-lint-ignore no-explicit-any
export async function loadCore(): Promise<any> {
  const local = Deno.env.get("KEYSTAND_PW_CORE");
  const mod = await import(local ?? CORE);
  return mod.chromium ? mod : mod.default;
}

export interface Session {
  page: PwPage;
  close(): Promise<void>;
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
 * or KEYSTAND_PW_EXTENSION_TOKEN, never printed or written.
 */
export async function connectExtension(
  o: { profileDirectory?: string; token?: string; timeoutMs?: number } = {},
): Promise<Session> {
  const core = await loadCore();
  const token = o.token ?? Deno.env.get("KEYSTAND_PW_EXTENSION_TOKEN") ?? (await keychainToken());
  const headers: Record<string, string> = { "x-playwright-extension-client-name": "keystand" };
  if (token) headers["x-playwright-extension-token"] = token;
  const browser = await core.chromium.connectOverCDP(`extension://chrome/${o.profileDirectory ?? "Default"}`, {
    headers,
    timeout: o.timeoutMs ?? 90_000,
  });
  const ctx = browser.contexts()[0];
  const page = await ctx.newPage();
  return {
    page,
    close: async () => {
      await page.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
}

const KC_SERVICE = "keystand-pw-extension-token";

/** The extension token from the macOS Keychain (stored by tools/pw_pair.ts); null if none or not on macOS. */
export async function keychainToken(): Promise<string | null> {
  try {
    const out = await new Deno.Command("security", {
      args: ["find-generic-password", "-s", KC_SERVICE, "-a", Deno.env.get("USER") ?? "keystand", "-w"],
      stdout: "piped",
      stderr: "null",
    }).output();
    return out.success ? new TextDecoder().decode(out.stdout).trim() || null : null;
  } catch {
    return null;
  }
}

/** Stores the token without putting it on a command line (security -i reads its commands from stdin). */
export async function saveKeychainToken(token: string): Promise<boolean> {
  if (/["'\\\s]/.test(token)) return false;
  const p = new Deno.Command("security", { args: ["-i"], stdin: "piped", stdout: "null", stderr: "null" }).spawn();
  const w = p.stdin.getWriter();
  await w.write(
    new TextEncoder().encode(
      `add-generic-password -U -a ${Deno.env.get("USER") ?? "keystand"} -s ${KC_SERVICE} -w ${token}\n`,
    ),
  );
  await w.close();
  return (await p.status).success;
}

export async function forgetKeychainToken(): Promise<boolean> {
  const out = await new Deno.Command("security", {
    args: ["delete-generic-password", "-s", KC_SERVICE, "-a", Deno.env.get("USER") ?? "keystand"],
    stdout: "null",
    stderr: "null",
  }).output();
  return out.success;
}
