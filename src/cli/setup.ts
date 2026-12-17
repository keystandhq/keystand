// `keystand setup [--json]`: the one-time first run on a machine (docs/setup.md). Then `keystand init` per project.
// Six short steps, each skippable: 1. helper + extension (running? paired? which Chrome profiles), 2. approvals
// (keep the safe defaults or the trusted-defaults preset, through `settings set --all` and its own TTY yes),
// 3. anonymous telemetry (on by default, `off` turns it off), 4. coding-agent permissions (Claude Code: add exactly
// Bash(keystand:*) to permissions.allow, user or project scope, only after a human types yes at a real terminal;
// other agents get a pointer to their docs, never an edit), 5. the next step.
// Without a terminal (an agent's shell) or with --json it changes nothing: it reports where the machine stands and
// prints the snippet to add by hand, and exits 2 while something is left for the human.
// Writes: ~/.keystand/setup.json (when it ran and which version; nothing personal), and, on yes, one Claude Code
// settings file (after a copy to settings.json.keystand-bak). Never the agent's other settings, never anything broader.
import { readBrowser } from "./browser.ts";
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
import { cmdSettings, type Term } from "./settings.ts";
import { TERMINAL_CONSENT_REQUIRED, terminalConsent } from "../helper/consent.ts";
import { askConsent } from "./consent.ts";
import { projectPolicy } from "./telemetry.ts";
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
  /** open a web page in the default browser; false when it couldn't. Absent: the address is only printed. */
  open?: (url: string) => Promise<boolean>;
}

/** The website's setup steps: where to get the extension and what to do with it. */
export const SETUP_URL = "https://keystand.dev/setup/";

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

// ---------------------------------------------------------------- other agents (no edits, just where to look)
export const OTHER_AGENTS: [string, string][] = [
  ["Cursor", "add keystand to the agent's command allowlist (https://cursor.com/docs/agent/tools/terminal)"],
  [
    "Codex CLI",
    'a prefix_rule(pattern=["keystand"]) in ~/.codex/rules/ (https://developers.openai.com/codex/rules)',
  ],
  [
    "Gemini CLI",
    'a policy rule for run_shell_command with commandPrefix "keystand" (https://geminicli.com/docs/reference/policy-engine)',
  ],
];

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

const SAFE = [
  "Why this is safe: an allowed keystand command still can't loosen a setting (that needs you at a terminal",
  "typing yes), mint and revoke approvals still apply, and no keystand command shows an agent a key value",
  "(keystand add refuses without a terminal).",
];
const CHAINS = "Claude Code still asks when keystand is chained (&&, ;), piped, or inside $(...): agents should " +
  "call keystand on its own.";

function short(v: P.Value | undefined): string {
  return v === undefined
    ? "?"
    : Array.isArray(v)
    ? (v.join(",") || "none")
    : typeof v === "boolean"
    ? (v ? "on" : "off")
    : v;
}

function approvalsLine(s: Record<string, P.Value>): string {
  return ["mint_approval", "revoke_approval", "sign_in", "sign_up", "accept_terms"]
    .map((k) => `${k} ${short(s[k])}`).join(", ");
}

const tilde = (p: string, home: string) => p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;

export async function cmdSetup(c: Ctx, rest: string[], flags: Flags, io: SetupIO = realIO(c)): Promise<number> {
  if (rest.length) {
    c.err("usage: keystand setup [--json]");
    return 2;
  }
  const asJson = !!flags["--json"];
  const tty = !asJson && io.term.stdinTty() && io.term.stdoutTty();
  const st = await gather(c, io);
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
        claudeCode: {
          detected: st.claude.detected,
          allowed: st.claude.allowed,
          files: st.claude.files.map((f) => ({ ...f, path: tilde(f.path, io.home) })),
          snippet: JSON.parse(snippet(st.claude.rules)),
        },
        human: left ? "keystand setup is for the human at a terminal: ask them to run it" : null,
      },
      null,
      2,
    ));
    return left ? 2 : 0;
  }
  const ask = (q: string) => tty ? (io.term.ask(q) ?? "").trim() : "";
  const H = (n: number, t: string) => c.out(`\n${n}. ${t}`);
  c.out("Keystand setup: once per machine. Then run keystand init in each project. Press Enter to skip any step.");
  if (!tty) c.out("(No terminal: nothing will be changed. Showing where this machine stands.)");

  // 1. helper + extension
  H(1, "Your browser and the helper");
  let s = st;
  const br = await readBrowser(c.home);
  const pw = br.backend === "playwright" && br.playwright ? br.playwright : null;
  if (s.helper !== "running") {
    c.out("   Keystand isn't running. Start it:");
    c.out("     keystand start      (from a checkout: deno task serve)");
    if (tty && ask("   Press Enter once it's running (s to skip):").toLowerCase() !== "s") s = await gather(c, io);
  }
  if (s.helper === "running") {
    c.out("   helper: running on 127.0.0.1:8798");
    if (pw) {
      c.out(
        `   browser: Microsoft's Playwright Extension, Chrome profile "${pw.profile}"` +
          (pw.account ? ` (${pw.account})` : "") + (pw.chromeDir ? ` in ${pw.chromeDir}` : ""),
      );
    }
    if (pw) c.out("   Not that Chrome? keystand pair playwright finds the others.");
    else if (!s.paired.length) {
      c.out("   No extension is connected yet. The last step shows how to add one.");
      c.out("   If you already have the Keystand extension, its popup shows a 6-digit code.");
      if (tty) {
        for (let i = 0; i < 3; i++) {
          const code = ask("   Type the code (Enter to skip):");
          if (!code) break;
          if (!/^\d{6}$/.test(code)) {
            c.out("   That isn't 6 digits.");
            continue;
          }
          const [pc, r] = await io.call("POST", "/pair/confirm", { code }, 10000);
          if (pc === 200) {
            c.out(`   paired: Chrome profile ${r?.profile ?? "?"}`);
            if (r?.extension) c.out(`   extension id: ${r.extension} (it should be Keystand in chrome://extensions)`);
            s = await gather(c, io);
            break;
          }
          c.out(`   ${r?.error ?? `the helper said ${pc}`}`);
        }
      } else c.out("   Then: keystand pair <code>");
    }
    for (const p of s.paired) c.out(`   paired: ${p.profile}` + (s.profiles.includes(p.profile) ? " (connected)" : ""));
  } else if (!tty) c.out("   Then pair the extension: keystand pair <the code its popup shows>");
  // start at sign-in: asked once (the answer is kept in setup.json), the default is yes
  let autostartChoice: string | undefined = (await setupRecord(c.home))?.autostart;
  if (io.autostart) {
    const now = await io.autostart.status();
    if (now === "on") autostartChoice = "on";
    else if (!tty) c.out("   Start the helper when you sign in: keystand autostart on");
    else if (autostartChoice !== "declined" && autostartChoice !== "on") {
      const a = ask("   Start the helper when you sign in to this computer? [Y/n]:").toLowerCase();
      if (a === "n" || a === "no") {
        autostartChoice = "declined";
        c.out("   Not set up. Later: keystand autostart on");
      } else {
        try {
          c.out(`   Done (${await io.autostart.on()}). Remove it any time: keystand autostart off`);
          autostartChoice = "on";
        } catch (e) {
          c.out(`   Couldn't set it up (${(e as Error).message}). Try later: keystand autostart on`);
        }
      }
    }
  }

  // 2. consent: the same agreement the extension's setup page asks for; the Playwright way has no page, so it is given here
  H(2, "Allow automation");
  s = { ...s, consent: await terminalConsent(c.home) };
  if (s.consent) c.out(`   Allowed on ${s.consent.agreedAt.slice(0, 10)}.`);
  else if (tty) {
    c.out("   The Keystand extension asks on its own setup page. The Playwright way has no page, so you give it here.");
    await askConsent(c, io.term, () => io.now().getTime(), "   ");
  } else c.out("   Not given yet. At a terminal: keystand consent");

  // 3. approvals
  H(3, "What agents may do without asking");
  c.out(`   now: ${approvalsLine(s.settings)}`);
  if (s.preset) c.out(`   ${PRESET} is already on. Change one: keystand settings set <name> <value>`);
  else {
    c.out(
      pw
        ? "   Safe defaults: each new key or revoke needs your yes (you run the command at a terminal); agents never sign up."
        : "   Safe defaults: agents ask you (in the Keystand popup) before each new key or revoke and never sign up.",
    );
    c.out(
      `   ${PRESET}: agents sign in and up, accept terms, make keys and revoke the ones Keystand made, without asking.`,
    );
    if (tty && ask(`   Type t to see and confirm ${PRESET}, Enter to keep the safe defaults:`).toLowerCase() === "t") {
      await cmdSettings(c, ["set", PRESET], { "--all": true }, io.term);
    } else if (!tty) c.out(`   You can switch later: keystand settings set --all ${PRESET}`);
  }

  // 4. telemetry
  H(4, "Anonymous telemetry");
  if (s.telemetry.on) {
    c.out(
      "   On: once a day, the command, site and outcome (no keys, accounts, IP or ID). See it: keystand telemetry show",
    );
    if (tty && ask("   Type off to turn it off, Enter to keep it:").toLowerCase() === "off") {
      await cmdSettings(c, ["set", "anonymous_telemetry", "off"], {}, io.term);
    } else if (!tty) c.out("   Off: keystand settings set anonymous_telemetry off");
  } else c.out(`   Off (${s.telemetry.why}).`);

  // 5. coding agents
  H(5, "Your coding agent");
  const cl = s.claude;
  if (!cl.detected) c.out("   Claude Code: not found here.");
  else if (cl.allowed) {
    const f = cl.files.find((x) => x.covers)!;
    c.out(`   Claude Code: already allows keystand commands (${tilde(f.path, io.home)}).`);
  } else {
    c.out("   Claude Code asks you before every shell command, so each keystand get needs a click.");
    c.out(`   Allow Keystand's commands (${cl.rules.join(", ")}) and nothing else?`);
    for (const l of SAFE) c.out(`   ${l}`);
    const uPath = userSettings(io.home), pPath = projectSettings(await projectDir(io.cwd));
    let path: string | null = null;
    if (tty) {
      const a = ask(
        `   u = every project (${tilde(uPath, io.home)}), p = this repo only (${
          tilde(pPath, io.home)
        }), Enter to skip:`,
      ).toLowerCase();
      path = a === "u" ? uPath : a === "p" ? pPath : null;
    }
    if (path) {
      const shown = tilde(path, io.home);
      if (ask(`   Type yes to add ${cl.rules.join(" and ")} to permissions.allow in ${shown}:`) !== "yes") {
        c.out("   Not changed.");
      } else {
        try {
          const r = await writeAllow(path, cl.rules);
          if (!r.added.length) c.out(`   Already there: nothing changed in ${shown}.`);
          else {
            c.out(
              `   Added ${r.added.join(", ")} to ${shown}` + (r.backup ? ` (before: ${tilde(r.backup, io.home)})` : ""),
            );
            c.out(`   Undo: delete ${r.added.map((x) => `"${x}"`).join(", ")} from permissions.allow in ${shown}.`);
          }
        } catch (e) {
          if (!(e instanceof SettingsJsonError)) throw e;
          c.out(`   Not changed: ${shown} can't be read safely (${e.message}). Fix it, or add this yourself:`);
          for (const l of snippet(cl.rules).split("\n")) c.out(`     ${l}`);
        }
      }
    } else {
      c.out(
        tty
          ? "   Skipped. To add it yourself, put this in ~/.claude/settings.json (or .claude/settings.json in a repo):"
          : "   Add this yourself to ~/.claude/settings.json (or .claude/settings.json in a repo), or run keystand setup in a terminal:",
      );
      for (const l of snippet(cl.rules).split("\n")) c.out(`     ${l}`);
    }
    c.out(`   ${CHAINS}`);
  }
  c.out("   Other agents (Keystand doesn't edit their settings):");
  for (const [n, t] of OTHER_AGENTS) c.out(`     ${n}: ${t}`);

  // 5. next
  H(6, "Next");
  if (!pw && !s.paired.length) {
    const opened = tty && io.open ? await io.open(SETUP_URL) : false;
    c.out(
      `   Add the extension to Chrome. ${opened ? "The steps just opened in your browser" : "The steps"}: ${SETUP_URL}`,
    );
    if (Deno.build.os === "darwin" || Deno.build.os === "windows") {
      if (!(await terminalConsent(c.home))) {
        c.out("   You skipped step 2. Before connecting, allow it: keystand consent");
      }
      c.out("   Then connect it: keystand pair playwright");
    }
  }
  c.out("   In each project: keystand init");
  c.out("   Then, before getting keys: keystand plan <site> [<site>...]");
  if (tty) {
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
        },
        null,
        2,
      ) + "\n",
    );
    return 0;
  }
  return left ? 2 : 0;
}
