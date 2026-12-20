// `keystand setup [--json]`: the one-time first run on a machine (docs/setup.md). Then `keystand init` per project.
// At a terminal it is up to four one-screen questions, only the ones still open, numbered as shown: 1. the consent
// to automation, 2. which way drives Chrome (nothing paired yet, macOS/Windows, asked once): the Keystand extension
// (Enter, the documented default) or the Playwright Extension; it pairs nothing, the outcome names the pair command,
// 3. approvals (keep, or the trusted-defaults preset through `settings set --all` and its own TTY yes), 4. Claude Code:
// add exactly Bash(keystand:*) to permissions.allow of the user settings, only on a typed yes. A helper
// that isn't running, start at sign-in and an extension waiting to pair get one short question each before them.
// Without a terminal (an agent's shell) or with --json it changes nothing: it reports where the machine stands, prints
// the checklist an agent tells the user first, and exits 2 while something is left. With --yes too (decided
// 2026-12-20), the user's agent answers for them after explaining: the checklist is printed first, the consent and the
// 1/2/3 choice (--autonomy, default 1 like Enter) are recorded as answered by the agent. Letting Claude Code run
// keystand without asking stays at a terminal: an agent never grants itself that permission.
// Writes: ~/.keystand/setup.json (when it ran and which version; nothing personal), and, on yes, the user's Claude Code
// settings file (after a copy to settings.json.keystand-bak). Never the agent's other settings, never anything broader.
import { readBrowser } from "./browser.ts";
import {
  type ChromeWay,
  chromeWayLines,
  chromeWays,
  EXT_CODE,
  KEYSTAND_SETUP_URL,
  KEYSTAND_STORE_URL,
  PAIR_EXT_CMD,
  PAIR_PW_CMD,
  pairNext,
} from "./chromes.ts";
import * as fs from "../core/fs.ts";
import { dirname, join, resolve } from "../core/path.ts";
import { userHome } from "../core/compat.ts";
import { loadProject } from "../core/config.ts";
import * as P from "../core/policy.ts";
import * as T from "../core/telemetry.ts";
import { projectRoot } from "../helper/flow.ts";
import { resolveBin } from "../helper/stores/runner.ts";
import { VERSION } from "../generated/build_info.ts";
import { call as helperCall, type Ctx, HelperDown } from "./next.ts";
import { setAutonomy, type Term } from "./settings.ts";
import {
  recordTerminalConsent,
  TERMINAL_AGE_VERSIONS,
  TERMINAL_CONSENT_REQUIRED,
  terminalConsent,
} from "../helper/consent.ts";
import {
  AGENT_SETUP_CHECKLIST,
  AGENT_SETUP_EXPLAIN,
  askConsent,
  checklistLines,
  enterForYes,
  TERMS_VERSION,
} from "./consent.ts";
import { projectPolicy } from "./telemetry.ts";
import { done, failed } from "./outcome.ts";
import { paint, type Style } from "./ui.ts";
import { type AutostartApi, realAutostart } from "./autostart.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

export const SETUP_FILE = "setup.json";
export const SETUP_SCHEMA = "keystand.setup/1";
/** The only Claude Code rule setup ever adds. */
export const RULE = "Bash(keystand:*)";
export const BACKUP_SUFFIX = ".keystand-bak";

export interface SetupIO {
  term: Term;
  home: string; // the user's home folder (not ~/.keystand)
  cwd: string;
  which: (name: string) => Promise<string | null>;
  call: (method: string, path: string, body?: unknown, timeoutMs?: number) => Promise<[number, Obj]>;
  now: () => Date;
  /** start the helper at sign-in (src/cli/autostart.ts); absent in tests that don't exercise it */
  autostart?: AutostartApi | null;
  /** Deno.build.os unless a test says otherwise */
  os?: string;
  /** open a web page in the default browser; false when it couldn't. Absent: the address is only printed. */
  open?: (url: string) => Promise<boolean>;
}

/** The website's setup steps: where to get the extension and what to do with it. */
export const SETUP_URL = KEYSTAND_SETUP_URL;

async function openPage(url: string): Promise<boolean> {
  try {
    return (await new Deno.Command("open", { args: [url], stdin: "null", stdout: "null", stderr: "null" }).output())
      .success;
  } catch {
    return false;
  }
}

function realIO(c: Ctx): SetupIO {
  return {
    term: {
      stdinTty: () => Deno.stdin.isTerminal(),
      stdoutTty: () => Deno.stdout.isTerminal(),
      ask: (q) => prompt(q),
    },
    home: userHome(),
    cwd: Deno.cwd(),
    which: (n) => resolveBin(n),
    call: (m, p, b, t) => helperCall(c.home, m, p, b, t),
    now: () => new Date(),
    autostart: realAutostart(),
    ...(Deno.build.os === "darwin" ? { open: openPage } : {}),
  };
}

// ---------------------------------------------------------------- Claude Code settings (pure)
export class SettingsJsonError extends Error {}

/** Does this allow list already let every keystand command run? (our rule, its newer spelling, or all of Bash) */
export function coversKeystand(allow: unknown, bin = "keystand"): boolean {
  if (!Array.isArray(allow)) return false;
  const ok = new Set([`Bash(${bin}:*)`, `Bash(${bin} *)`, "Bash", "Bash(*)"]);
  return allow.some((x) => typeof x === "string" && ok.has(x.trim()));
}

function indentOf(text: string): string | number {
  const m = text.match(/\n([ \t]+)\S/);
  return m ? m[1] : 2;
}

/** Add `rules` to permissions.allow of a Claude Code settings.json text (null: the file doesn't exist yet).
 * Everything else is kept: same keys in the same order, the file's own indent, its trailing newline. Rules already
 * there are not added again. Throws SettingsJsonError on invalid JSON or a shape we won't touch. */
export function mergeAllow(text: string | null, rules: string[]): { text: string; added: string[] } {
  let d: unknown = {};
  if (text !== null && text.trim() !== "") {
    try {
      d = JSON.parse(text);
    } catch {
      throw new SettingsJsonError("it isn't valid JSON");
    }
  }
  if (typeof d !== "object" || d === null || Array.isArray(d)) throw new SettingsJsonError("it isn't a JSON object");
  const o = d as Obj;
  if (
    "permissions" in o && (typeof o.permissions !== "object" || o.permissions === null || Array.isArray(o.permissions))
  ) {
    throw new SettingsJsonError('"permissions" isn\'t an object');
  }
  const perms: Obj = o.permissions ?? {};
  if ("allow" in perms && (!Array.isArray(perms.allow) || perms.allow.some((x: unknown) => typeof x !== "string"))) {
    throw new SettingsJsonError('"permissions.allow" isn\'t a list of strings');
  }
  const allow: string[] = perms.allow ?? [];
  const added = rules.filter((r) => !allow.includes(r));
  if (!added.length && text !== null) return { text, added };
  perms.allow = [...allow, ...added];
  o.permissions = perms;
  const nl = text === null || text.endsWith("\n") || text.trim() === "" ? "\n" : "";
  return { text: JSON.stringify(o, null, text ? indentOf(text) : 2) + nl, added };
}

/** The snippet a human adds by hand (no terminal, --json). */
export function snippet(rules: string[]): string {
  return JSON.stringify({ permissions: { allow: rules } }, null, 2);
}

// ---------------------------------------------------------------- Claude Code on this machine
export interface ClaudeFile {
  scope: "user" | "project" | "local";
  path: string;
  exists: boolean;
  covers: boolean;
  broken: boolean;
}

async function gitTop(start: string): Promise<string | null> {
  for (let d = resolve(start);;) {
    const g = join(d, ".git");
    fs.allow(g); // only the .git entry of each parent, never the folder
    if (await fs.exists(g)) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** The repo Claude Code would treat as the project: the git top level, else the current folder. */
export async function projectDir(cwd: string): Promise<string> {
  return (await gitTop(cwd)) ?? resolve(cwd);
}

async function readFile(path: string): Promise<ClaudeFile & { text: string | null }> {
  fs.allow(path);
  const exists = await fs.exists(path);
  let text: string | null = null, covers = false, broken = false;
  if (exists) {
    try {
      text = await fs.readText(path);
      const d = JSON.parse(text);
      covers = coversKeystand(d?.permissions?.allow);
    } catch {
      broken = true;
    }
  }
  return { scope: "user", path, exists, covers, broken, text };
}

export const userSettings = (home: string) => join(home, ".claude", "settings.json");
export const projectSettings = (dir: string) => join(dir, ".claude", "settings.json");

/** Claude Code is here when ~/.claude exists or `claude` is on PATH. */
export async function claudeDetected(io: Pick<SetupIO, "home" | "which">): Promise<boolean> {
  const dir = join(io.home, ".claude");
  fs.allow(dir);
  return (await fs.isDir(dir)) || (await io.which("claude")) !== null;
}

/** Where Claude Code's allow rules for keystand stand: user settings, the project's shared and local settings. */
export async function claudeFiles(home: string, cwd: string): Promise<ClaudeFile[]> {
  const dir = await projectDir(cwd);
  const out: ClaudeFile[] = [];
  for (
    const [scope, path] of [
      ["user", userSettings(home)],
      ["project", projectSettings(dir)],
      ["local", join(dir, ".claude", "settings.local.json")],
    ] as const
  ) {
    const { text: _t, ...f } = await readFile(path);
    out.push({ ...f, scope });
  }
  return out;
}

/** Add the rules to one settings file: backup first, then an atomic write. Returns what was added. */
export async function writeAllow(path: string, rules: string[]): Promise<{ added: string[]; backup: string | null }> {
  fs.allow(path);
  if (await fs.isSymlink(path)) { // a dotfiles symlink: write the file it points to, keep the link
    path = await fs.realPath(path);
  }
  const f = await readFile(path);
  if (f.broken && f.text === null) throw new SettingsJsonError("it can't be read");
  const { text, added } = mergeAllow(f.exists ? f.text ?? "" : null, rules); // throws on invalid JSON: nothing written
  if (!added.length) return { added, backup: null };
  const dir = dirname(path);
  fs.allow(path + ".tmp");
  let backup: string | null = null;
  if (f.exists) {
    backup = path + BACKUP_SUFFIX;
    fs.allow(backup);
    await fs.writeText(backup, f.text ?? "");
  } else {
    fs.allow(dir);
    await fs.mkdirp(dir);
  }
  await fs.writeAtomic(path, text);
  return { added, backup };
}

/** The setup record (when, which version), or null if setup never ran here. */
export async function setupRecord(home: string): Promise<Obj | null> {
  try {
    const d = JSON.parse(await fs.readText(join(home, SETUP_FILE)));
    return d && typeof d === "object" && !Array.isArray(d) ? d : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the command
const PRESET = "trusted-defaults";

interface State {
  consent: Awaited<ReturnType<typeof terminalConsent>>;
  helper: "running" | "not running";
  paired: Obj[];
  pending: Obj[];
  profiles: string[];
  settings: Record<string, P.Value>;
  preset: boolean; // every trusted-defaults value already in effect
  telemetry: { on: boolean; why: string };
  claude: { detected: boolean; rules: string[]; files: ClaudeFile[]; allowed: boolean };
}

async function gather(c: Ctx, io: SetupIO): Promise<State> {
  let helper: State["helper"] = "not running";
  let paired: Obj[] = [], pending: Obj[] = [], profiles: string[] = [];
  try {
    const [code] = await io.call("GET", "/health", undefined, 3000);
    if (code === 200) {
      helper = "running";
      const [pc, pl] = await io.call("GET", "/pair/list", undefined, 3000);
      if (pc === 200 && pl) {
        paired = Array.isArray(pl.paired) ? pl.paired : [];
        pending = Array.isArray(pl.pending) ? pl.pending : [];
      }
      const [, live] = await io.call("GET", "/profiles", undefined, 3000);
      if (Array.isArray(live)) profiles = live.map((x: Obj) => String(x.profile));
    }
  } catch (e) {
    if (!(e instanceof HelperDown) && (e as Error).name !== "TimeoutError") throw e;
  }
  let settings: Record<string, P.Value> = {};
  try {
    const f = join(c.home, "config.json");
    const d = (await fs.exists(f)) ? JSON.parse(await fs.readText(f)) : {};
    const proj = (await loadProject(await projectRoot(io.cwd))).policy;
    settings = P.effective(d?.policy, proj)[0] as unknown as Record<string, P.Value>;
  } catch { /* broken config: `keystand settings` says why; shown as unknown here */ }
  const preset = Object.entries(P.PRESETS[PRESET]).every(([k, v]) => settings[k] === v);
  const detected = await claudeDetected(io);
  const rules = [RULE];
  const files = detected ? await claudeFiles(io.home, io.cwd) : [];
  return {
    consent: await terminalConsent(c.home),
    helper,
    paired,
    pending,
    profiles,
    settings,
    preset,
    telemetry: await T.status(c.home, await projectPolicy(io.cwd)),
    claude: { detected, rules, files, allowed: files.some((f) => f.covers) },
  };
}

const tilde = (p: string, home: string) => p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;

export async function cmdSetup(c: Ctx, rest: string[], flags: Flags, io: SetupIO = realIO(c)): Promise<number> {
  if (rest.length) {
    c.err("usage: keystand setup [--json]");
    return 2;
  }
  const asJson = !!flags["--json"];
  const tty = !asJson && io.term.stdinTty() && io.term.stdoutTty();
  if (!tty && flags["--yes"] === true) return await agentSetup(c, io, flags, asJson);
  const st = await gather(c, io);
  const os = io.os ?? Deno.build.os;
  const playwrightOs = os === "darwin" || os === "windows";
  const br = await readBrowser(c.home);
  const pw = br.backend === "playwright" && br.playwright ? br.playwright : null;
  const needChrome = !pw && !st.paired.length;
  const left = st.helper !== "running" || !st.paired.length || (TERMINAL_CONSENT_REQUIRED && !st.consent) ||
    (st.claude.detected && !st.claude.allowed);
  if (asJson) {
    c.out(JSON.stringify(
      {
        schema: SETUP_SCHEMA,
        ran: (await setupRecord(c.home))?.at ?? null,
        consent: st.consent ? { version: st.consent.version, agreedAt: st.consent.agreedAt } : null,
        helper: st.helper,
        paired: st.paired.map((p) => p.profile),
        profiles: st.profiles,
        settings: st.settings,
        trustedDefaults: st.preset,
        telemetry: st.telemetry,
        ...(needChrome ? { chromeWays: chromeWays(os) } : {}),
        claudeCode: {
          detected: st.claude.detected,
          allowed: st.claude.allowed,
          files: st.claude.files.map((f) => ({ ...f, path: tilde(f.path, io.home) })),
          snippet: JSON.parse(snippet(st.claude.rules)),
        },
        human: left
          ? "keystand setup needs the user's answers: ask them to run it, or, if they asked you to set Keystand up, " +
            `${AGENT_SETUP_EXPLAIN}, ask their 1/2/3 choice` +
            (needChrome && playwrightOs
              ? " and which way to drive Chrome (the Keystand extension, recommended, or the Playwright Extension), " +
                "then run keystand setup --yes --autonomy <1|2|3> --browser <extension|playwright>"
              : ", then run keystand setup --yes --autonomy <1|2|3>")
          : null,
        ...(left ? { checklist: [...AGENT_SETUP_CHECKLIST] } : {}),
      },
      null,
      2,
    ));
    return left ? 2 : 0;
  }
  const ask = (q: string) => {
    const raw = io.term.ask(q);
    if (raw === null) T.note({ kind: "cancelled" }); // Ctrl-C or Ctrl-D at the question
    return (raw ?? "").trim();
  };
  let s = st;
  let autostartChoice: string | undefined = (await setupRecord(c.home))?.autostart;
  // asked once: after an answer, a later `keystand setup` must not loosen it on a stray Enter
  let autonomy: string | undefined = (await setupRecord(c.home))?.autonomy;
  const autostart = io.autostart ? await io.autostart.status() : null;
  if (autostart === "on") autostartChoice = "on";

  if (!tty) {
    if (s.helper !== "running") c.out("- Keystand isn't running");
    if (!s.consent) c.out("- You haven't allowed Keystand to use your Chrome");
    if (needChrome) {
      c.out("- Chrome isn't paired");
      for (const l of chromeWayLines(os, "  ")) c.out(l);
    }
    if (s.claude.detected && !s.claude.allowed) c.out("- Claude Code asks before every keystand command");
    if (left) {
      for (const l of checklistLines()) c.out(l);
      failed(
        c,
        "Not set up yet, and nothing was changed: it needs your answers at a terminal",
        "keystand setup   (in your terminal; or your agent, after explaining each step: keystand setup --yes " +
          `--autonomy 1|2|3${needChrome && playwrightOs ? " --browser extension|playwright" : ""})`,
      );
    } else {
      c.out("Need an API?  keystand search text to speech");
      c.out('Or just ask your agent: "add text to speech to my app"');
      done(c, "Keystand is already set up", "keystand init   (in your project folder)");
    }
    return left ? 2 : 0;
  }

  c.out("Keystand setup");
  c.out("");
  if (s.helper !== "running") {
    if (ask("Keystand isn't running. Run keystand start, then press Enter (or n to skip):").toLowerCase() !== "n") {
      s = await gather(c, io);
    }
  }
  // start at sign-in: asked once (the answer is kept in setup.json), the default is yes
  if (io.autostart && autostart !== "on" && autostartChoice !== "declined" && autostartChoice !== "on") {
    c.out("Start Keystand when you log in?");
    if (!enterForYes(io.term, "     ", c.ui ?? null)) autostartChoice = "declined";
    else {
      try {
        await io.autostart.on();
        autostartChoice = "on";
      } catch (e) {
        c.out(`Couldn't (${(e as Error).message}). Later: keystand autostart on`);
      }
    }
  }
  // the Keystand extension, only when it is waiting to pair (its popup shows the code then)
  if (s.helper === "running" && !pw && !s.paired.length && s.pending.length) {
    c.out("The Keystand extension wants to connect.");
    for (let i = 0; i < 3; i++) {
      const code = ask(`Type ${EXT_CODE} (Enter to skip):`);
      if (!code) break;
      if (!/^\d{6}$/.test(code)) {
        c.out("That isn't 6 digits.");
        continue;
      }
      const [pc, r] = await io.call("POST", "/pair/confirm", { code }, 10000);
      if (pc === 200) {
        const who = r?.profile && r.profile !== "unknown" ? r.profile : "this Chrome (no Google account signed in)";
        c.out(`Connected: ${who}`);
        if (r?.extension) c.out(`Extension id ${r.extension} (it should be Keystand in chrome://extensions)`);
        c.out("");
        s = await gather(c, io);
        break;
      }
      c.out(String(r?.error ?? `the helper said ${pc}`));
    }
  }

  // the questions still open, numbered as they are shown
  const cl = s.claude;
  const ways = chromeWays(os);
  // which way drives Chrome: asked while nothing is paired and there is a choice (Linux has only the extension), and
  // asked once, like the 1/2/3 choice: a later setup keeps the answer (the pairing itself decides which one runs)
  const had = (await setupRecord(c.home))?.browser;
  let browser: ChromeWay | undefined = pw || s.paired.length
    ? undefined
    : ways.length === 1
    ? "keystand"
    : had === "keystand" || had === "playwright"
    ? had
    : undefined;
  const steps = [
    !s.consent,
    !pw && !s.paired.length && !browser,
    !s.preset && !autonomy,
    cl.detected && !cl.allowed,
  ];
  const total = steps.filter(Boolean).length;
  let n = 0;
  const head = () => `${++n}/${total}  `;
  const pad = "     ";
  const sty = (t: string, ...x: Style[]) => (c.ui ? paint(c.ui, t, ...x) : t);

  let declined = false;
  if (steps[0]) {
    if (!(await askConsent(c, io.term, () => io.now().getTime(), head()))) {
      // n, three answers it didn't understand, or Ctrl-D: said in words, and nothing else is asked
      declined = true;
      c.out(`${pad}You didn't allow Keystand to use your Chrome, so it can't do anything yet. Nothing else is`);
      c.out(`${pad}asked now. When you're ready: keystand consent (or keystand setup again)`);
    }
    c.out("");
  }
  if (steps[1] && !declined) {
    c.out(`${head()}${sty("Which way should Keystand drive your Chrome?", "bold")}`);
    c.out("");
    for (const [i, w] of ways.entries()) c.out(`${pad}${sty(String(i + 1), "cyan")}  ${w.name}: ${w.short}`);
    for (let i = 0; i < 3 && !browser; i++) {
      const raw = io.term.ask(`${pad}Press Enter for 1 (the Keystand extension), or type 2:`);
      if (raw === null) { // Ctrl-C or Ctrl-D: both ways are listed again at the end
        T.note({ kind: "cancelled" });
        break;
      }
      const a = raw.trim() || "1";
      if (a === "1") browser = "keystand";
      else if (a === "2") browser = "playwright";
      else c.out(`${pad}Type 1 or 2.`);
    }
    if (!browser) c.out(`${pad}Skipped: no way chosen. Both are listed at the end; later: keystand pair`);
    c.out("");
  }
  if (steps[2] && !declined) {
    c.out(`${head()}${sty("How much should Keystand do for you?", "bold")}`);
    c.out("");
    c.out(`${pad}Your yes means Keystand does the sign-up clicking for you: sign in, sign up, accept terms,`);
    c.out(`${pad}use emailed codes and magic links. It stops for passwords, CAPTCHAs, payment, phone codes,`);
    c.out(`${pad}passkeys and real personal data. This is about keys and deleting:`);
    c.out("");
    c.out(`${pad}${sty("1", "cyan")}  Everything: sign up and accept sites' terms, make keys, delete the keys it made`);
    c.out(`${pad}${sty("2", "cyan")}  Make keys, but ask me before deleting`);
    c.out(`${pad}${sty("3", "cyan")}  Ask me before every key and every delete`);
    c.out("");
    for (let i = 0; i < 3 && !autonomy; i++) {
      const raw = io.term.ask(`${pad}Press Enter for 1, or type 2 or 3:`);
      if (raw === null) { // Ctrl-C or Ctrl-D: nothing is changed, asked again next time
        T.note({ kind: "cancelled" });
        break;
      }
      const a = raw.trim() || "1";
      if ((a === "1" || a === "2" || a === "3") && (await setAutonomy(c, io.term, a)) === 0) autonomy = a;
    }
    if (autonomy) c.out(`${pad}Saved. Change it any time: keystand settings`);
    else c.out(`${pad}Skipped: nothing was changed. keystand setup asks again next time`);
    c.out("");
  }
  if (steps[3] && !declined) {
    const path = userSettings(io.home), shown = tilde(path, io.home);
    c.out(`${head()}${sty("Let Claude Code run keystand without asking you each time?", "bold")}`);
    c.out("");
    if (enterForYes(io.term, pad, c.ui ?? null)) {
      try {
        const r = await writeAllow(path, cl.rules);
        if (r.added.length) {
          c.out(`${pad}Claude Code won't ask before keystand commands now.`);
        }
      } catch (e) {
        if (!(e instanceof SettingsJsonError)) throw e;
        c.out(`${pad}Not changed: ${shown} can't be read safely (${e.message}).`);
      }
    }
    c.out("");
  }

  if ((await T.status(c.home, await projectPolicy(io.cwd))).on) {
    c.out("Anonymous usage stats are on. Turn off: keystand settings set anonymous_telemetry off");
  }
  const paired = !!pw || s.paired.length > 0;
  const consented = !!(await terminalConsent(c.home));
  // every step still left, in order: starting Keystand, the consent, then the Chrome step for the way chosen
  // no Playwright way on this OS: at a terminal the Keystand extension's Chrome Web Store page opens by itself
  const opened = !paired && !declined && browser === "keystand" && !playwrightOs && io.open
    ? await io.open(KEYSTAND_STORE_URL)
    : false;
  const chromeStep = paired
    ? null
    : browser === "playwright"
    ? `pair Chrome the Playwright way: ${PAIR_PW_CMD}`
    : browser === "keystand"
    ? `add the Keystand extension to Chrome (${
      opened ? "its Chrome Web Store page just opened" : KEYSTAND_STORE_URL
    }), then ${PAIR_EXT_CMD}`
    : `pair Chrome: ${pairNext(os)}`;
  const leftSteps = [
    ...(s.helper !== "running" ? ["start Keystand: keystand start"] : []),
    ...(!consented && !s.paired.length ? ["allow Keystand to use your Chrome: keystand consent"] : []),
    ...(chromeStep ? [chromeStep] : []),
  ];
  let code = 0;
  if (paired && s.helper === "running" && (consented || s.paired.length)) {
    c.out(`Need an API?  ${sty("keystand search text to speech", "blue")}`);
    c.out('Or just ask your agent: "add text to speech to my app"');
    done(c, "Keystand is set up", "keystand init   (in your project folder)");
  } else if (declined) {
    failed(c, "Not set up: you didn't allow Keystand to use your Chrome", "keystand consent");
    code = 2;
  } else if (leftSteps.length === 1 && chromeStep) {
    // only Chrome is left: the person's own step, waiting for them
    if (!browser) { for (const l of chromeWayLines(os)) c.out(l); }
    done(c, "Not finished yet: Chrome still has to be paired", chromeStep.replace(/^[^:]*: /, ""), "wait");
  } else {
    if (chromeStep && !browser) { for (const l of chromeWayLines(os)) c.out(l); }
    c.out("");
    leftSteps.forEach((l, i) => c.out(`  ${i + 1}. ${l}`));
    const n = leftSteps.length;
    failed(c, `Not ready: ${n} step${n > 1 ? "s" : ""} left`, leftSteps[0].replace(/^[^:]*: /, ""));
    code = 2;
  }
  await fs.mkdirp(c.home, 0o700);
  await fs.writeAtomic0600(
    join(c.home, SETUP_FILE),
    JSON.stringify(
      {
        ...(await setupRecord(c.home) ?? {}), // keep what else lives here (the first-run tour state)
        schema: SETUP_SCHEMA,
        at: io.now().toISOString(),
        version: VERSION,
        ...(autostartChoice ? { autostart: autostartChoice } : {}),
        ...(autonomy ? { autonomy } : {}),
        ...(browser ? { browser } : {}),
      },
      null,
      2,
    ) + "\n",
  );
  return code;
}

/** `setup --yes` with no terminal (or --json): the user's own agent answers setup's questions for them, after telling
 * them the checklist (decided 2026-12-20). Records the consent and the 1/2/3 choice as answered by the agent (never a
 * person, never the terminal). Only the command line's --yes and --autonomy answer: never an env var or a project file.
 * The Claude Code permission, the helper start, the extension code and start-at-login are left as they are. With nothing
 * paired, the way to drive Chrome is the documented default (the Keystand extension); both ways are printed with their
 * pair command, and pairing is the user's own step either way. */
async function agentSetup(c: Ctx, io: SetupIO, flags: Flags, asJson: boolean): Promise<number> {
  const raw = flags["--autonomy"];
  const choice = raw === undefined ? "1" : String(raw);
  if (choice !== "1" && choice !== "2" && choice !== "3") {
    c.err("keystand: --autonomy is 1, 2 or 3 (setup's question: 1 everything, 2 ask before deleting, 3 ask always)");
    return 2;
  }
  const os = io.os ?? Deno.build.os;
  const bflag = flags["--browser"];
  const asked: ChromeWay | null = bflag === undefined
    ? null
    : bflag === "extension" || bflag === "keystand"
    ? "keystand"
    : bflag === "playwright"
    ? "playwright"
    : null;
  if (bflag !== undefined && (!asked || !chromeWays(os).some((w) => w.id === asked))) {
    c.err(
      chromeWays(os).length > 1
        ? "keystand: --browser is extension (the Keystand extension, recommended) or playwright (the Playwright Extension)"
        : "keystand: --browser here is extension: the Playwright way runs on macOS and Windows only",
    );
    return 2;
  }
  // the checklist comes first, before anything is recorded: the agent tells the user these points
  if (!asJson) { for (const l of checklistLines(true)) c.out(l); }
  const rec = await setupRecord(c.home);
  const before = await gather(c, io);
  let consent = "already";
  if (!before.consent || !TERMINAL_AGE_VERSIONS.includes(before.consent.version)) {
    await recordTerminalConsent(c.home, TERMS_VERSION, io.now().getTime(), "agent");
    consent = "recorded";
  }
  let autonomy: string | null = rec?.autonomy ?? null; // asked once: a second setup never loosens it again
  let autonomyNow = "already";
  if (!autonomy && !before.preset) {
    if ((await setAutonomy(c, io.term, choice, { yes: true, asJson })) !== 0) return 1;
    autonomy = choice;
    autonomyNow = "recorded";
  }
  const st = await gather(c, io);
  const left: string[] = [];
  if (st.helper !== "running") left.push("start Keystand: keystand start");
  const br = await readBrowser(c.home);
  const needChrome = !(br.backend === "playwright" && br.playwright) && !st.paired.length;
  // --browser is the user's answer; without it --yes takes the default, like Enter (a way the user already chose at a
  // terminal is kept)
  const browser: ChromeWay | null = needChrome
    ? asked ?? (rec?.browser === "playwright" ? "playwright" : "keystand")
    : null;
  const browserBy = asked ? "flag" : rec?.browser === browser && rec?.browser ? "earlier" : "default";
  if (needChrome) {
    left.push(
      browser === "playwright"
        ? `pair Chrome: ${PAIR_PW_CMD} (the Playwright Extension; the user presses Copy in Chrome)`
        : `pair Chrome: ${PAIR_EXT_CMD} (the Keystand extension: the user adds it from ${KEYSTAND_STORE_URL})`,
    );
  }
  if (st.claude.detected && !st.claude.allowed) {
    left.push("let Claude Code run keystand without asking: the user runs keystand setup at a terminal");
  }
  await fs.mkdirp(c.home, 0o700);
  await fs.writeAtomic0600(
    join(c.home, SETUP_FILE),
    JSON.stringify(
      {
        ...(rec ?? {}),
        schema: SETUP_SCHEMA,
        at: io.now().toISOString(),
        version: VERSION,
        ...(autonomy ? { autonomy } : {}),
        ...(browser ? { browser } : {}),
        answered_by: "agent",
      },
      null,
      2,
    ) + "\n",
  );
  if (asJson) {
    c.out(JSON.stringify(
      {
        schema: SETUP_SCHEMA,
        answered_by: "agent",
        checklist: [...AGENT_SETUP_CHECKLIST],
        consent,
        autonomy: autonomy ?? null,
        autonomyNow,
        ...(browser ? { browser, browserBy, chromeWays: chromeWays(os) } : {}),
        left,
      },
      null,
      2,
    ));
    return 0;
  }
  c.out(`Consent: ${consent === "recorded" ? "recorded, answered by your agent (--yes)" : "already given"}`);
  c.out(
    `How much Keystand does: ${
      autonomyNow === "recorded" ? `${choice}, answered by your agent (--autonomy ${choice})` : "already chosen"
    }`,
  );
  if (browser) {
    const name = browser === "playwright" ? "the Playwright Extension" : "the Keystand extension";
    const why = browserBy === "flag"
      ? "answered by your agent (--browser)"
      : browserBy === "earlier"
      ? "the user's earlier answer"
      : "the default; ask the user, and pass --browser playwright for the other way";
    c.out(`Chrome: ${name} (${why})`);
    if (chromeWays(os).length > 1) {
      c.out(
        browser === "playwright"
          ? `  The other way: the Keystand extension, ${PAIR_EXT_CMD}`
          : `  The other way: the Playwright Extension, ${PAIR_PW_CMD}`,
      );
    }
  }
  for (const l of left) c.out(`Still to do: ${l}`);
  done(
    c,
    left.length ? "Set up as far as an agent can" : "Keystand is set up (answered by your agent)",
    left.length ? left[0].replace(/^[^:]*: /, "") : "keystand init   (in your project folder)",
  );
  return 0;
}
