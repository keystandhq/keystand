// Getting a Playwright page: a browser Keystand launches, or the user's own signed-in Chrome through the Playwright
// Extension. playwright-core is loaded only when a command needs it (npm:playwright-core, or the module named by
// KEYSTAND_PW_CORE for a local copy), so nothing else in Keystand depends on it.
import type { PwPage } from "../src/playwright/run.ts";
import { findPwToken, realPwIO } from "../src/cli/browser.ts";
import { backgroundTabs } from "../src/core/backgroundtabs.ts";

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
  /** end a run a person has to finish: every tab it opened is closed but the one it stopped on */
  detach?(): Promise<void>;
  /** from here the page may be needed by a person whatever happens (the create click: a key can be on it, shown once),
   * so a run that is told to stop keeps the tab it is on */
  hold?(): void;
}

/** How a run's tabs end: all closed, unless it did not do its job AND a person has something to do in the page (a
 * sign-in, a native prompt, a key that may be showing). Then the one tab it stopped on is left open. An error or a
 * timeout with nothing for a person to do leaves nothing. */
export async function endSession(s: Session, ok: boolean, forPerson: boolean): Promise<void> {
  if (!ok && forPerson && s.detach) await s.detach();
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

// When the extension never calls back, its connect page stays behind with an error on it: "Invalid token provided", or
// "Failed to connect to MCP relay: Connection timeout" (the extension gives our relay 5 seconds, and a busy computer can
// miss that). From here the two look the same, so a connect gets one more try, and only after both fail is that token
// left alone for a while, so a really wrong token doesn't open tabs forever.
const REFUSED_FOR_MS = 10 * 60 * 1000;
const refusedFile = () => `${keystandHome()}/playwright-refused`;
async function fingerprint(profile: string, token: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${profile}\0${token}`));
  return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
}
function refusals(): string[] {
  try {
    return Deno.readTextFileSync(refusedFile()).split("\n").filter((l) =>
      Date.now() - Number(l.split(" ")[1]) < REFUSED_FOR_MS
    );
  } catch {
    return [];
  }
}
const refusedBefore = (print: string): boolean => refusals().some((l) => l.startsWith(`${print} `));
function setRefused(print: string, on: boolean): void {
  try {
    const had = refusals().filter((l) => !l.startsWith(`${print} `));
    if (on) had.push(`${print} ${Date.now()}`);
    Deno.writeTextFileSync(refusedFile(), had.slice(-20).map((l) => `${l}\n`).join(""), { mode: 0o600 });
  } catch { /* no home to write in: the next run just tries again */ }
}

const notReached = (e: unknown): boolean =>
  /did not connect|Timeout .*exceeded/i.test(String((e as Error)?.message ?? e));

/** The id in the relay address of a connect that failed: it is in that connect page's URL and in no other tab's. */
export function relayId(e: unknown): string | null {
  return String((e as Error)?.message ?? e).match(/\/extension\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/)?.[1] ??
    null;
}

/** Close the one connect page a failed try left in Chrome. macOS only (Chrome is scriptable there); best effort. */
async function closeConnectTab(id: string): Promise<void> {
  if (Deno.build.os !== "darwin") return;
  const script = `on run argv
tell application "Google Chrome"
repeat with w in windows
repeat with i from (count of tabs of w) to 1 by -1
set u to URL of tab i of w
if u contains "mmlmfjhmonkocbjadbfplnigmagldckm/connect.html" and u contains (item 1 of argv) then close tab i of w
end repeat
end repeat
end tell
end run`;
  try {
    await new Deno.Command("/usr/bin/osascript", {
      args: ["-e", script, id],
      stdin: "null",
      stdout: "null",
      stderr: "null",
      signal: AbortSignal.timeout(5000),
    }).output();
  } catch { /* not allowed to, or too slow: the tab stays */ }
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

/** The tab group one run uses. The extension gives a later connect a left-behind (grey) group only when EXACTLY ONE grey
 * group has the title it asks for, so every run's title is its own: with one title per site, two runs that both left a
 * tab made that site's tabs unreachable for good, and every later one piled up beside them. */
export const groupTitle = (site: string, id: string): string => `keystand: ${site} ${id}`;
/** What builds before per-run titles called the group: asked for once per site and profile, to close what they left. */
const oldGroupTitle = (site: string): string => `keystand: ${site}`;

// One small file per run that has, or may have left, tabs: whose it is, its group's title and the process that owns it
// (0: nobody, a tab was left for a person). It is written before the connect, so a run that is killed is still known.
interface Left {
  profile: string;
  site: string;
  title: string;
  pid: number;
  at: number;
}
const leftDir = () => `${keystandHome()}/playwright-tabs`;
function writeLeft(name: string, l: Left): void {
  try {
    Deno.mkdirSync(leftDir(), { recursive: true });
    Deno.writeTextFileSync(`${leftDir()}/${name}`, JSON.stringify(l), { mode: 0o600 });
  } catch { /* no home to write in: a tab this run leaves won't be found again */ }
}
function dropLeft(name: string): void {
  try {
    Deno.removeSync(`${leftDir()}/${name}`);
  } catch { /* gone */ }
}
function alive(pid: number): boolean {
  if (pid === Deno.pid) return true;
  if (pid <= 0 || Deno.build.os === "windows") return false;
  try {
    Deno.kill(pid, "SIGCONT"); // does nothing to a running process
    return true;
  } catch {
    return false;
  }
}
/** The runs for this site and profile that are over and may have left tabs. A run still going is not among them. */
function leftBy(profile: string, site: string): { name: string; title: string }[] {
  const out: { name: string; title: string }[] = [];
  try {
    for (const f of Deno.readDirSync(leftDir())) {
      try {
        const l = JSON.parse(Deno.readTextFileSync(`${leftDir()}/${f.name}`)) as Left;
        if (Date.now() - l.at > 30 * 86400_000) dropLeft(f.name);
        else if (l.profile === profile && l.site === site && !alive(l.pid) && typeof l.title === "string") {
          out.push({ name: f.name, title: l.title });
        }
      } catch { /* half written, or not ours */ }
    }
  } catch { /* none yet */ }
  return out;
}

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

/** Which app is in front, and bringing one back. macOS only; tests pass a fake. */
export interface FrontIO {
  /** the frontmost app's bundle id, or null when it can't be told */
  front(): Promise<string | null>;
  activate(bundleId: string): Promise<void>;
}

const run = async (cmd: string, args: string[]): Promise<string> =>
  new TextDecoder().decode(
    (await new Deno.Command(cmd, { args, stdin: "null", stderr: "null", signal: AbortSignal.timeout(3000) }).output())
      .stdout,
  );
export const macFront: FrontIO = {
  async front() {
    try {
      const asn = (await run("/usr/bin/lsappinfo", ["front"])).trim();
      if (!asn) return null;
      return (await run("/usr/bin/lsappinfo", ["info", "-only", "bundleid", asn])).match(/="([^"]+)"/)?.[1] ?? null;
    } catch {
      return null;
    }
  },
  async activate(bundleId) {
    await run("/usr/bin/open", ["-b", bundleId]).catch(() => {});
  },
};

/**
 * Keep the person's app in front while a connect page opens. The extension's background mode and Chrome's
 * --open-in-background hold only while the profile has a window open: with none, Chrome makes a new window for the page
 * and activates itself, and no flag or header stops that (Chromium's StartupBrowserCreatorImpl::OpenTabsInBrowser). So
 * the front is watched, and given back the moment the browser takes it. Nothing is done when the browser was in front
 * already. `release` keeps watching a little longer (the window can come up late), then stops.
 */
export async function holdFront(
  io: FrontIO,
  browser = "com.google.Chrome",
): Promise<{ release(afterMs?: number): Promise<void> }> {
  let back = await io.front();
  if (!back || back === browser) return { release: () => Promise.resolve() };
  let until = Date.now() + 120_000;
  const watching = (async () => {
    while (Date.now() < until) {
      const now = await io.front();
      if (now === browser) await io.activate(back!);
      else if (now) back = now; // the person went to another app meanwhile: that is the one to keep
      await new Promise((r) => setTimeout(r, 30));
    }
  })();
  return {
    release(afterMs = 1500) {
      until = Math.min(until, Date.now() + afterMs);
      return watching;
    },
  };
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
    /** closes the connect page a failed try left behind (tests pass a fake) */
    closeTab?: (relayId: string) => Promise<void>;
    /** work in background tabs; the `background_tabs` setting when not given */
    background?: boolean;
    /** how the front app is watched during a background connect (macOS; tests pass a fake, or their own browser's id) */
    front?: { io: FrontIO; browser?: string };
  } = {},
): Promise<Session> {
  const core = await loadCore();
  const token = o.token ??
    (await findPwToken(o.profileDirectory ?? "Default", realPwIO(), keystandHome(), false, o.userDataDir ?? null))
      ?.token; // where it was paired to, else the vault
  const headers: Record<string, string> = { "x-playwright-extension-client-name": "keystand" };
  const profile = `${o.userDataDir ?? ""}|${o.profileDirectory ?? "Default"}`;
  const site = o.site ?? "no-site";
  const runId = crypto.randomUUID().slice(0, 8);
  // Only with the `background_tabs` setting on (and a token: without one the person has to see the connect page to press
  // Connect): Chrome opens the run's tabs behind whatever they are doing. Otherwise a run works in the foreground.
  const background = !!token && (o.background ?? backgroundTabs());
  if (token) headers["x-playwright-extension-token"] = token;
  if (background) headers["x-playwright-extension-background"] = "true";
  // The extension gives a run only its own tabs (the connect tab, tabs it opens, tabs those open). When a run lets go
  // of a tab, or is killed, the extension greys its group; asking to resume that title hands the tabs to the next run
  // for the site, to close.
  headers["x-playwright-extension-tab-group-title"] = groupTitle(site, runId);
  if (token) headers["x-playwright-extension-resume-session"] = "true";
  const print = token ? await fingerprint(o.profileDirectory ?? "Default", token) : null;
  if (print && !o.retry && refusedBefore(print)) {
    throw new Error(
      "Keystand couldn't connect to your Chrome a few minutes ago, so it isn't opening more tabs for now. Try again in 10 minutes, or run  keystand pair playwright",
    );
  }
  const wasRunning = chromeRunning(o.userDataDir, o.os);
  // a Chrome started with its own --user-data-dir (not the standard folder) says where, so the extension is found there
  const where = o.userDataDir ? `?userDataDir=${encodeURIComponent(o.userDataDir)}` : "";
  const closeTab = o.closeTab ?? closeConnectTab;
  const attemptAs = (title: string) => {
    headers["x-playwright-extension-tab-group-title"] = title;
    return core.chromium.connectOverCDP(`extension://chrome/${o.profileDirectory ?? "Default"}${where}`, {
      headers,
      // without a token a person has to find the page and press Connect; with one it takes a second or it won't happen
      timeout: o.timeoutMs ?? (token ? 25_000 : 90_000),
    }).catch(async (e: unknown) => {
      const id = token && notReached(e) ? relayId(e) : null;
      if (id) await closeTab(id);
      throw e;
    });
  };
  // What earlier runs for this site and profile left. This run takes over the first one's group (closing its tabs as
  // it starts); any others are each connected to for a moment and closed. A live run's group is never asked for.
  const left = token ? leftBy(profile, site) : [];
  const oldMark = `.asked-${site}-${(await fingerprint(profile, site)).slice(0, 16)}`;
  if (token && o.site) {
    let asked = true;
    try {
      Deno.statSync(`${leftDir()}/${oldMark}`);
    } catch {
      asked = false;
    }
    if (!asked) left.push({ name: "", title: oldGroupTitle(site) });
  }
  const first = left.shift();
  const title = first?.title ?? groupTitle(site, runId);
  const mine = first?.name || runId;
  const record = (pid: number) => writeLeft(mine, { profile, site, title, pid, at: Date.now() });
  if (token) record(Deno.pid);
  const asked = (name: string) => {
    if (!name && o.site) writeLeft(oldMark, { profile: "", site: "", title: "", pid: 0, at: Date.now() });
  };
  const attempt = () => attemptAs(title);
  // told to stop while still connecting: the connect page may be open, and nothing else would ever close it
  const onStopWhileConnecting = async () => {
    if (token) await closeTab(encodeURIComponent(title).replaceAll("%20", "+"));
  };
  live.add(onStopWhileConnecting);
  onStopSignals();
  // One more try, for the connect and nothing else: there is no page yet, so no step, mint or revoke can have run. It
  // covers the extension hanging up while it claims the run's tabs ("Target … has been closed", a race with the last
  // run's tabs still closing) and the extension never reaching us in time. Never without a token: there, a hang-up is a
  // person closing the connect page. A ping that just times out is not repeated: the person is waiting for the answer.
  let hungUp = false;
  const watch = o.front ?? (!o.os && Deno.build.os === "darwin" ? { io: macFront } : null);
  const held = background && watch ? await holdFront(watch.io, watch.browser) : null;
  const browser = await attempt().catch(async (e: unknown) => {
    hungUp = /Target page, context or browser has been closed/.test(String((e as Error)?.message ?? e));
    if (!token || !(hungUp || (notReached(e) && !o.retry))) throw e;
    await new Promise((r) => setTimeout(r, CONNECT_RETRY_MS));
    return await attempt();
  }).catch((e: unknown) => {
    if (mine === runId) dropLeft(mine); // no connection, so no group of this run's
    if (!notReached(e)) throw e;
    // a try that got as far as the socket says nothing against the token
    if (print && !hungUp) setRefused(print, true);
    throw new Error(
      token
        ? "Keystand couldn't connect to your Chrome. Try again. If it keeps happening, run  keystand pair playwright"
        : "Keystand has no token for this Chrome's Playwright Extension: run  keystand pair playwright",
    );
  }).finally(() => {
    void held?.release();
    live.delete(onStopWhileConnecting);
    offStopSignals();
  });
  if (first) asked(first.name);
  // (not in a Chrome that wasn't running: closing the last tab of one of these would quit it)
  for (const l of wasRunning ? left : []) {
    // best effort: one that can't be reached now is asked again by the next run
    const b = await attemptAs(l.title).catch(() => null);
    if (!b) continue;
    const c = b.contexts()[0];
    await closeTabs(() => c.pages(), null);
    const clean = !openOf(c.pages()).length;
    await b.close().catch(() => {});
    if (!clean) continue;
    if (l.name) dropLeft(l.name);
    else asked("");
  }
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
  let keepOnStop = false;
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
        if (token) {
          if (openOf(pages()).length) record(0);
          else dropLeft(mine);
        }
      } finally {
        await browser.close().catch(() => {});
        live.delete(onSignal);
        offStopSignals();
      }
    })();
  const onSignal = () => end(keepOnStop);
  live.add(onSignal);
  onStopSignals();
  return { page, close: () => end(false), detach: () => end(true), hold: () => void (keepOnStop = true) };
}
