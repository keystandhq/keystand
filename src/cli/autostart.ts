// `keystand autostart on|off|status [--json] [--helper PATH]`: start the helper when you sign in.
//   macOS    a LaunchAgent       ~/Library/LaunchAgents/dev.keystand.helper.plist      (launchctl load / unload)
//   Linux    a systemd user unit ~/.config/systemd/user/keystand-helper.service        (systemctl --user enable --now)
//   Windows  a per-user Scheduled Task "Keystand Helper" (schtasks /SC ONLOGON, limited rights, your account), else
//            the per-user Run key HKCU\Software\Microsoft\Windows\CurrentVersion\Run, which needs no task rights
// It writes only under your own folders (or your own HKCU / your own task), never uses sudo or an administrator, and
// `off` removes exactly what `on` made. The helper starts in your home folder (it refuses to start anywhere else).
// The pure builders below are tested on every OS (tests/deno/autostart_test.ts); the commands run through the store
// runner (no shell, env from scratch). Windows and the real login are unverified on hardware (docs/windows.md).
import * as fs from "../core/fs.ts";
import { dirname, join } from "../core/path.ts";
import { exeName, homeDir, isWindows, powershellPath, showPath, system32 } from "../core/platform.ts";
import { resolveBin, runCli } from "../helper/stores/runner.ts";
import { StoreError } from "../helper/stores/base.ts";
import { answers, type Ctx } from "./next.ts";

type Flags = Record<string, string | true>;

export const LABEL = "dev.keystand.helper";
export const UNIT = "keystand-helper.service";
export const TASK = "Keystand Helper";
export const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const RUN_VALUE = "KeystandHelper";
/** schtasks /TR is limited to 261 characters. */
export const TR_MAX = 261;

export type AutostartOs = "darwin" | "linux" | "windows";

/** A path that is safe to put in a plist, a unit file, or a PowerShell single-quoted string: no quotes, no `%`, no `$`,
 * no backtick, no line breaks, no `..`. */
export function safeHelperPath(p: string): boolean {
  return /^[A-Za-z0-9 _.:\\/()+@~-]{1,240}$/.test(p) && !p.includes("..") && /keystand-helper(\.exe)?$/i.test(p);
}

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function launchAgentPath(home: string): string {
  return join(home, "Library/LaunchAgents", `${LABEL}.plist`);
}

/** What a login-started helper can search for the store CLIs (doppler, op, gh…): the system gives it almost nothing.
 * The usual folders, then the plain absolute entries of the PATH `keystand start` ran with. */
export function servicePath(home: string, userPath = ""): string {
  const usual = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", `${home}/.local/bin`];
  const extra = userPath.split(":").filter((d) =>
    /^\/[A-Za-z0-9 _.\/()+@~-]{0,200}$/.test(d) && !d.includes("..") && !/\/node_modules\/|^\/(private\/)?tmp\b/.test(d)
  );
  return [...new Set([...usual, ...extra])].join(":");
}

export function launchAgentPlist(helper: string, home: string, path = servicePath(home)): string {
  if (!safeHelperPath(helper)) throw new Error("keystand: unexpected helper path");
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(helper)}</string><string>serve</string></array>
  <key>WorkingDirectory</key><string>${xml(home)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(path)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(join(home, ".keystand/helper.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(home, ".keystand/helper.log"))}</string>
</dict>
</plist>
`;
}

export function unitPath(home: string, xdgConfig: string | undefined): string {
  return join(xdgConfig && xdgConfig.startsWith("/") ? xdgConfig : join(home, ".config"), "systemd/user", UNIT);
}

export function systemdUnit(helper: string, path = ""): string {
  if (!safeHelperPath(helper)) throw new Error("keystand: unexpected helper path");
  return `[Unit]
Description=Keystand helper (the local server your browser extension talks to)

[Service]
ExecStart="${helper}" serve
WorkingDirectory=%h
${path ? `Environment="PATH=${path}"\n` : ""}StandardOutput=append:%h/.keystand/helper.log
StandardError=append:%h/.keystand/helper.log

[Install]
WantedBy=default.target
`;
}

/** The command the Windows login item runs: PowerShell starts the helper hidden from the home folder (a console program
 * started by the task would otherwise show a window and start in System32, where the helper refuses to run). */
export function windowsLaunch(helper: string, powershell: string): string {
  if (!safeHelperPath(helper)) throw new Error("keystand: unexpected helper path");
  // short forms on purpose: schtasks /TR holds 261 characters (-nop -noni -w -c are PowerShell's own abbreviations)
  return `"${powershell}" -nop -noni -w hidden -c ` +
    `"Start-Process '${helper}' serve -WorkingDirectory $env:USERPROFILE -WindowStyle Hidden"`;
}

/** Start the helper now on Windows, the same way the login item does (a logon task or Run entry only runs at the next
 * sign-in; launchd and systemd start theirs when loaded). The argv for the store runner: no shell, no secret. */
export function windowsStartNow(helper: string, powershell: string): string[] {
  if (!safeHelperPath(helper)) throw new Error("keystand: unexpected helper path");
  return [
    powershell,
    "-nop",
    "-noni",
    "-w",
    "hidden",
    "-c",
    `Start-Process '${helper}' serve -WorkingDirectory $env:USERPROFILE -WindowStyle Hidden`,
  ];
}

export function schtasksCreate(launch: string): string[] {
  if (launch.length > TR_MAX) throw new Error("keystand: the install path is too long for a Scheduled Task");
  return ["/Create", "/TN", TASK, "/SC", "ONLOGON", "/RL", "LIMITED", "/F", "/TR", launch];
}
export const schtasksDelete = (): string[] => ["/Delete", "/TN", TASK, "/F"];
export const schtasksQuery = (): string[] => ["/Query", "/TN", TASK];
export const regAdd = (
  launch: string,
): string[] => ["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", launch, "/f"];
export const regDelete = (): string[] => ["delete", RUN_KEY, "/v", RUN_VALUE, "/f"];
export const regQuery = (): string[] => ["query", RUN_KEY, "/v", RUN_VALUE];

export interface State {
  state: "on" | "off";
  mechanism: string | null;
}

export interface Deps {
  os: AutostartOs;
  home: string;
  helper: string | null;
  run: (argv: string[]) => Promise<number>; // exit code; -1 when the program isn't there
  writeFile: (path: string, text: string) => Promise<void>;
  removeFile: (path: string) => Promise<boolean>;
  fileExists: (path: string) => Promise<boolean>;
  xdgConfig?: string;
  userPath?: string;
  powershell?: string | null;
  sys32?: (file: string) => string | null;
}

/** Turn it on. Returns where it lives. Throws Error with a one-line reason. */
export async function enable(d: Deps): Promise<string> {
  if (!d.helper) throw new Error("couldn't find keystand-helper next to keystand (pass --helper PATH)");
  if (d.os === "darwin") {
    const p = launchAgentPath(d.home);
    await d.writeFile(p, launchAgentPlist(d.helper, d.home, servicePath(d.home, d.userPath)));
    await d.run(["launchctl", "unload", p]); // a previous copy, if any (ignored)
    if ((await d.run(["launchctl", "load", "-w", p])) !== 0) throw new Error("launchctl load failed");
    return "LaunchAgent";
  }
  if (d.os === "linux") {
    const p = unitPath(d.home, d.xdgConfig);
    await d.writeFile(p, systemdUnit(d.helper, servicePath(d.home, d.userPath)));
    if ((await d.run(["systemctl", "--user", "daemon-reload"])) !== 0) {
      throw new Error("systemd isn't running for your user (systemctl --user failed)");
    }
    if ((await d.run(["systemctl", "--user", "enable", "--now", UNIT])) !== 0) {
      throw new Error("systemctl enable failed");
    }
    return "systemd user unit";
  }
  const ps = d.powershell, st = d.sys32?.("schtasks.exe"), reg = d.sys32?.("reg.exe");
  if (!ps || !st || !reg) throw new Error("couldn't find the Windows system tools (SystemRoot unset?)");
  const launch = windowsLaunch(d.helper, ps);
  if (launch.length <= TR_MAX && (await d.run([st, ...schtasksCreate(launch)])) === 0) {
    await d.run([reg, ...regDelete()]); // never both
    return "Scheduled Task";
  }
  // a standard user can't always create a logon task: the per-user Run key needs no task rights
  if ((await d.run([reg, ...regAdd(launch)])) !== 0) {
    throw new Error("couldn't create the Scheduled Task or the Run entry");
  }
  return "Run key (HKCU)";
}

export async function disable(d: Deps): Promise<void> {
  if (d.os === "darwin") {
    const p = launchAgentPath(d.home);
    if (await d.fileExists(p)) await d.run(["launchctl", "unload", "-w", p]);
    await d.removeFile(p);
    return;
  }
  if (d.os === "linux") {
    const p = unitPath(d.home, d.xdgConfig);
    if (await d.fileExists(p)) {
      await d.run(["systemctl", "--user", "disable", "--now", UNIT]);
      await d.removeFile(p);
      await d.run(["systemctl", "--user", "daemon-reload"]);
    }
    return;
  }
  const st = d.sys32?.("schtasks.exe"), reg = d.sys32?.("reg.exe");
  if (st) await d.run([st, ...schtasksDelete()]);
  if (reg) await d.run([reg, ...regDelete()]);
}

export async function status(d: Deps): Promise<State> {
  if (d.os === "darwin") {
    const p = launchAgentPath(d.home);
    return (await d.fileExists(p)) ? { state: "on", mechanism: "LaunchAgent" } : { state: "off", mechanism: null };
  }
  if (d.os === "linux") {
    const p = unitPath(d.home, d.xdgConfig);
    if (!(await d.fileExists(p))) return { state: "off", mechanism: null };
    return (await d.run(["systemctl", "--user", "is-enabled", UNIT])) === 0
      ? { state: "on", mechanism: "systemd user unit" }
      : { state: "off", mechanism: null };
  }
  const st = d.sys32?.("schtasks.exe"), reg = d.sys32?.("reg.exe");
  if (st && (await d.run([st, ...schtasksQuery()])) === 0) return { state: "on", mechanism: "Scheduled Task" };
  if (reg && (await d.run([reg, ...regQuery()])) === 0) return { state: "on", mechanism: "Run key (HKCU)" };
  return { state: "off", mechanism: null };
}

// ---------------------------------------------------------------- the command
const osOf = (): AutostartOs | null =>
  Deno.build.os === "darwin" ? "darwin" : Deno.build.os === "linux" ? "linux" : isWindows ? "windows" : null;

async function findHelper(flag: string | true | undefined): Promise<string | null> {
  const candidates: string[] = [];
  if (typeof flag === "string") candidates.push(flag);
  else {
    try {
      candidates.push(join(dirname(Deno.execPath()), exeName("keystand-helper")));
    } catch { /* no execPath */ }
  }
  for (const c of candidates) if (await fs.isExecutableFile(c)) return c;
  if (typeof flag !== "string") return await resolveBin("keystand-helper");
  return null;
}

function realDeps(helper: string | null, home: string, os: AutostartOs): Deps {
  const allow = (p: string) => fs.allow(dirname(p));
  return {
    os,
    home,
    helper,
    xdgConfig: Deno.env.get("XDG_CONFIG_HOME") ?? undefined,
    userPath: Deno.env.get("PATH") ?? undefined,
    powershell: powershellPath(),
    sys32: (f) => system32(f),
    run: async (argv) => {
      try {
        const env: Record<string, string> = {};
        for (const k of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
          const v = Deno.env.get(k);
          if (v) env[k] = v;
        }
        return (await runCli(argv, { env, timeout: 30 })).rc;
      } catch (e) {
        if (e instanceof StoreError) return -1;
        throw e;
      }
    },
    writeFile: async (p, t) => {
      allow(p);
      await fs.writeText(p, t);
    },
    removeFile: async (p) => {
      allow(p);
      return await fs.remove(p);
    },
    fileExists: async (p) => {
      allow(p);
      return await fs.exists(p);
    },
  };
}

export async function cmdAutostart(c: Ctx, pos: string[], flags: Flags): Promise<number> {
  const sub = pos[0] ?? "status";
  const json = !!flags["--json"];
  const os = osOf();
  const home = homeDir();
  const say = (obj: Record<string, unknown>, text: string) => c.out(json ? JSON.stringify(obj, null, 2) : text);
  if (!os || !home) {
    c.err("keystand: autostart isn't available on this system");
    return 1;
  }
  if (!["on", "off", "status"].includes(sub)) {
    c.err("keystand: usage: keystand autostart on|off|status [--json] [--helper PATH]");
    return 1;
  }
  const d = realDeps(sub === "on" ? await findHelper(flags["--helper"]) : null, home, os);
  try {
    if (sub === "on") {
      const how = await enable(d);
      say(
        { schema: "keystand.autostart/1", state: "on", mechanism: how, helper: d.helper !== null },
        `keystand: the helper starts when you sign in (${how}). Turn it off: keystand autostart off`,
      );
      return 0;
    }
    if (sub === "off") {
      await disable(d);
      say(
        { schema: "keystand.autostart/1", state: "off", mechanism: null },
        "keystand: the helper no longer starts when you sign in",
      );
      return 0;
    }
    const s = await status(d);
    say({ schema: "keystand.autostart/1", ...s }, `autostart: ${s.state}${s.mechanism ? ` (${s.mechanism})` : ""}`);
    return 0;
  } catch (e) {
    c.err(`keystand: autostart ${sub}: ${(e as Error).message}`);
    return 1;
  }
}

/** What `keystand setup` needs: is it on, and turn it on (returns how). null where autostart isn't available. */
export interface AutostartApi {
  status(): Promise<"on" | "off">;
  on(): Promise<string>;
  /** Windows only: start it now (its login item waits for the next sign-in). */
  startNow?(): Promise<void>;
}
export function realAutostart(): AutostartApi | null {
  const os = osOf(), home = homeDir();
  if (!os || !home) return null;
  return {
    status: async () => (await status(realDeps(null, home, os))).state,
    on: async () => await enable(realDeps(await findHelper(undefined), home, os)),
    ...(os === "windows"
      ? {
        startNow: async () => {
          const d = realDeps(await findHelper(undefined), home, os);
          if (!d.helper || !d.powershell) throw new Error("couldn't find keystand-helper or PowerShell");
          if ((await d.run(windowsStartNow(d.helper, d.powershell))) !== 0) {
            throw new Error("PowerShell didn't start it");
          }
        },
      }
      : {}),
  };
}

/** `keystand start` / `keystand stop`: the words people use. Start = run now and at every login. */
export async function cmdStart(
  c: Ctx,
  api = realAutostart(),
  up = () => answers(c, 20),
  alive = () => answers(c, 1),
): Promise<number> {
  try {
    if (!api) throw new Error("this system has no login service Keystand knows");
    await api.on();
    if (api.startNow && !await alive()) await api.startNow();
    if (!await up()) throw new Error(`it didn't answer; see ${showPath("~/.keystand/helper.log")}`);
  } catch (e) {
    c.err(`keystand: couldn't start in the background: ${(e as Error).message}`);
    c.err("keystand: you can run it in a terminal instead: cd ~ && keystand-helper serve");
    return 1;
  }
  c.out("keystand: running. It also starts when you log in, so you only do this once.");
  c.out("keystand: to turn it off: keystand stop");
  return 0;
}

export async function cmdStop(c: Ctx): Promise<number> {
  const os = osOf(), home = homeDir();
  if (!os || !home) {
    c.err("keystand: there is no login service on this system to stop");
    return 1;
  }
  await disable(realDeps(null, home, os));
  if (await answers(c)) {
    c.out("keystand: it no longer starts when you log in. One started by hand is still running: close its terminal.");
    return 0;
  }
  c.out("keystand: stopped, and it no longer starts when you log in. Start again: keystand start");
  return 0;
}
