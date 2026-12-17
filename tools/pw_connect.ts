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
  /** end the run: every tab it opened is closed, popups and tabs those opened included */
  close(): Promise<void>;
  /** end a run that stopped: every tab it opened is closed but the one it stopped on, left for a person to see */
  detach?(): Promise<void>;
}

/** How a run's tabs end: all closed when the run did its job; when it failed, the one it stopped on is left open. */
export async function endSession(s: Session, ok: boolean, keepTabOnFailure: boolean): Promise<void> {
  if (!ok && keepTabOnFailure && s.detach) await s.detach();
  else await s.close();
}

// deno-lint-ignore no-explicit-any
type TabPage = any;

const openOf = (pages: TabPage[]): TabPage[] => pages.filter((p) => p.isClosed?.() !== true);

/** The tab a run stopped on: the newest one that shows something (a provider's popup waiting for a password, a page a
 * click opened), else the newest. */
export function stoppedOn(pages: TabPage[]): TabPage | null {
  const open = openOf(pages);
  const shown = open.filter((p) => !/^(about:blank.*)?$/.test(String(p.url?.() ?? "")));
  return shown.at(-1) ?? open.at(-1) ?? null;
}

/** Close the run's tabs but `keep`. `pages` is asked again after a pass: closing a page can let a late popup show. */
export async function closeTabs(pages: () => TabPage[], keep: TabPage | null): Promise<void> {
  for (let pass = 0; pass < 3; pass++) {
    const left = openOf(pages()).filter((p) => p !== keep);
    if (!left.length) return;
    await Promise.all(left.map((p) => Promise.resolve(p.close?.()).catch(() => {}) // already gone
    ));
  }
}

/** Would closing our last tab quit the user's Chrome? On macOS never (Chrome stays running without windows). Elsewhere
 * Chrome quits with its last tab, and a Chrome that wasn't running before we connected has only our tabs in it. Chrome
 * holds a lock file in its user-data folder while it runs. */
export function chromeRunning(userDataDir?: string, os: string = Deno.build.os): boolean {
  if (os === "darwin") return true;
  const env = (n: string) => Deno.env.get(n) ?? "";
  const dir = userDataDir ??
    (os === "windows" ? `${env("LOCALAPPDATA")}/Google/Chrome/User Data` : `${env("HOME")}/.config/google-chrome`);
  try {
    Deno.lstatSync(`${dir}/${os === "windows" ? "lockfile" : "SingletonLock"}`);
    return true;
  } catch {
    return false;
  }
}

// A token Chrome refused. Every try with it opens one more "Invalid token provided" tab in the person's Chrome and
// waits out the timeout, so after one refusal that token is not tried again until it changes or a ping succeeds.
const refusedFile = () => `${keystandHome()}/playwright-refused`;
async function fingerprint(profile: string, token: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${profile}\0${token}`));
  return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
}
function refusedBefore(print: string): boolean {
  try {
    return Deno.readTextFileSync(refusedFile()).split("\n").includes(print);
  } catch {
    return false;
  }
}
function setRefused(print: string, on: boolean): void {
  try {
    let had: string[] = [];
    try {
      had = Deno.readTextFileSync(refusedFile()).split("\n").filter((l) => l && l !== print);
    } catch { /* none yet */ }
    if (on) had.push(print);
    Deno.writeTextFileSync(refusedFile(), had.slice(-20).map((l) => `${l}\n`).join(""), { mode: 0o600 });
  } catch { /* no home to write in: the next run just tries again */ }
}

/** What a ping is for, from its stdin: a profile folder, or JSON naming the Chrome and the token to try. */
export function pingJob(stdin: string): { profileDirectory: string; userDataDir?: string; token?: string } {
  const t = stdin.trim();
  if (!t.startsWith("{")) return { profileDirectory: t };
  const o = JSON.parse(t);
  return {
    profileDirectory: String(o.profile),
    ...(typeof o.chromeDir === "string" ? { userDataDir: o.chromeDir } : {}),
    ...(typeof o.token === "string" ? { token: o.token } : {}),
  };
}

/** The tab group a site's runs use. A group left behind by a run that stopped is found again by this name. */
export const groupTitle = (site: string): string => `keystand: ${site}`;

// a process that is told to stop (the helper's deadline, Ctrl-C, a runner's alarm) still ends its sessions' tabs
const live = new Set<() => Promise<void>>();
const listeners: [Deno.Signal, () => void][] = [];
function onStopSignals(): void {
  if (listeners.length) return;
  const signals: Deno.Signal[] = Deno.build.os === "windows" ? ["SIGINT"] : ["SIGINT", "SIGTERM", "SIGALRM"];
  for (const sig of signals) {
    const h = () => {
      const code = sig === "SIGINT" ? 130 : 143;
      const all = Promise.allSettled([...live].map((end) => end()));
      Promise.race([all, new Promise((r) => setTimeout(r, 6000))]).then(() => Deno.exit(code));
    };
    try {
      Deno.addSignalListener(sig, h);
      listeners.push([sig, h]);
    } catch { /* not on this OS */ }
  }
}
function offStopSignals(): void {
  if (live.size) return;
  for (const [sig, h] of listeners.splice(0)) Deno.removeSignalListener(sig, h);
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

/** How long after the extension hung up on a connect the one retry waits: its tab and group changes settle. */
const CONNECT_RETRY_MS = 750;

/**
 * The user's own Chrome profile through the Playwright Extension (installed from the Chrome Web Store). Without a token
 * the extension's connect page asks the user to click Connect; with the token (the extension shows it) it connects
 * silently, so the token is a secret: it lets a local program drive the signed-in Chrome. It is read from the argument
 * or the vault (PLAYWRIGHT_MCP_EXTENSION_TOKEN in the environment, the Keychain item `keystand pair playwright` made, Doppler), never printed or written.
 */
export async function connectExtension(
  o: {
    profileDirectory?: string;
    token?: string;
    timeoutMs?: number;
    userDataDir?: string;
    /** the site this run is for: its tabs are grouped under it, and the tab an earlier run for it stopped on (same
     * Chrome profile) is closed before this one starts */
    site?: string;
    os?: string;
    /** try the token even if Chrome refused it before (a ping: the person is pairing or asked for a test) */
    retry?: boolean;
  } = {},
): Promise<Session> {
  const core = await loadCore();
  const token = o.token ?? (await findPwToken(o.profileDirectory ?? "Default", realPwIO(), keystandHome()))?.token; // where it was paired to, else the vault
  const headers: Record<string, string> = { "x-playwright-extension-client-name": "keystand" };
  if (token) {
    headers["x-playwright-extension-token"] = token;
    // Chrome opens the run's tabs behind whatever the person is doing (only possible with a token: without one they
    // have to see the connect page to press Connect)
    headers["x-playwright-extension-background"] = "true";
  }
  if (o.site) {
    // The extension gives a run only its own tabs (the connect tab, tabs it opens, tabs those open). When a run lets go
    // of a tab, the extension greys its group; asking to resume that title hands the tab to the next run, to close.
    headers["x-playwright-extension-tab-group-title"] = groupTitle(o.site);
    if (token) headers["x-playwright-extension-resume-session"] = "true";
  }
  const print = token ? await fingerprint(o.profileDirectory ?? "Default", token) : null;
  if (print && !o.retry && refusedBefore(print)) {
    throw new Error(
      "Chrome refused this Playwright Extension token last time, so Keystand didn't open Chrome again. Run  keystand pair playwright",
    );
  }
  const wasRunning = chromeRunning(o.userDataDir, o.os);
  // a Chrome started with its own --user-data-dir (not the standard folder) says where, so the extension is found there
  const where = o.userDataDir ? `?userDataDir=${encodeURIComponent(o.userDataDir)}` : "";
  const attempt = () =>
    core.chromium.connectOverCDP(`extension://chrome/${o.profileDirectory ?? "Default"}${where}`, {
      headers,
      timeout: o.timeoutMs ?? 90_000,
    });
  let retried = false;
  // The extension opens its socket to us first and only then claims the run's tabs (the grey group to resume, the blank
  // tab). When that claim loses a race, say to the previous run's tabs still closing, it hangs up and the connect fails
  // with "Target … has been closed"; the same connect works a moment later. So the connect, and nothing else, gets one
  // more try: there is no page yet, so no step, mint or revoke can have run. The second try resumes the group by the
  // same title, which takes over a blank tab the first one left. Never without a token: there, a hang-up is a person
  // closing the connect page.
  const browser = await attempt().catch(async (e: unknown) => {
    if (!token || !/Target page, context or browser has been closed/.test(String((e as Error)?.message ?? e))) throw e;
    retried = true;
    await new Promise((r) => setTimeout(r, CONNECT_RETRY_MS));
    return await attempt();
  }).catch((e: unknown) => {
    if (!/did not connect|Timeout .*exceeded/i.test(String((e as Error)?.message ?? e))) throw e;
    // a first try that got as far as the socket says nothing against the token
    if (print && !retried) setRefused(print, true);
    if (retried) throw e;
    throw new Error(
      token
        ? "Chrome didn't let Keystand in. Usually the Playwright Extension's token changed: run  keystand pair playwright"
        : "Keystand has no token for this Chrome's Playwright Extension: run  keystand pair playwright",
    );
  });
  if (print && refusedBefore(print)) setRefused(print, false);
  const ctx = browser.contexts()[0];
  // every page of this context is the run's own: the extension shows it no other tab
  const pages = (): TabPage[] => ctx.pages();
  // The extension turned its connect tab into one blank tab: use it. Anything else here is what an earlier run for this
  // site left behind: a new tab first (so the window never empties), then those are closed.
  const had = openOf(pages());
  let page = had.length === 1 && had[0].url() === "about:blank" ? had[0] : null;
  if (!page) {
    page = await ctx.newPage();
    await closeTabs(() => had, page);
  }
  let ended: Promise<void> | null = null;
  const end = (keepOne: boolean): Promise<void> =>
    ended ??= (async () => {
      try {
        let keep = keepOne ? stoppedOn(pages()) : null;
        if (!keep && !wasRunning) {
          // closing everything would quit this Chrome: one blank tab stays
          keep = openOf(pages())[0] ?? null;
          await Promise.resolve(keep?.goto?.("about:blank")).catch(() => {});
        }
        await closeTabs(pages, keep);
      } finally {
        await browser.close().catch(() => {});
        live.delete(onSignal);
        offStopSignals();
      }
    })();
  const onSignal = () => end(true);
  live.add(onSignal);
  onStopSignals();
  return { page, close: () => end(false), detach: () => end(true) };
}
