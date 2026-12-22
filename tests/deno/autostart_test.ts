// `keystand autostart`: the files and commands for each OS, checked on any OS with fake dependencies. Nothing here
// loads a LaunchAgent, enables a unit or creates a Scheduled Task (docs/windows.md "Unverified").
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import {
  cmdStart,
  type Deps,
  disable,
  enable,
  launchAgentPath,
  launchAgentPlist,
  regAdd,
  safeHelperPath,
  schtasksCreate,
  servicePath,
  status,
  systemdUnit,
  TASK,
  TR_MAX,
  unitPath,
  windowsLaunch,
  windowsStartNow,
} from "../../src/cli/autostart.ts";

const HOME = "/Users/me";
const WIN_HELPER = "C:\\Users\\me\\AppData\\Local\\Keystand\\bin\\keystand-helper.exe";
const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

function deps(os: Deps["os"], over: Partial<Deps> = {}) {
  const files = new Map<string, string>();
  const bytes = new Map<string, Uint8Array>();
  const calls: string[][] = [];
  const codes = new Map<string, number>(); // "<tool> <first args>" -> exit code
  const d: Deps = {
    os,
    home: os === "windows" ? "C:\\Users\\me" : HOME,
    helper: os === "windows" ? WIN_HELPER : "/usr/local/bin/keystand-helper",
    powershell: PS,
    sys32: (f) => `C:\\Windows\\System32\\${f}`,
    run: (argv) => {
      calls.push(argv);
      const k = [...codes.keys()].find((x) => argv.join(" ").includes(x));
      return Promise.resolve(k ? codes.get(k)! : 0);
    },
    writeFile: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    removeFile: (p) => Promise.resolve(files.delete(p)),
    fileExists: (p) => Promise.resolve(files.has(p)),
    writeBytes: (p, data) => {
      bytes.set(p, data);
      files.set(p, "(bytes)");
      return Promise.resolve();
    },
    user: os === "windows" ? "DESKTOP-1\\me" : null,
    ...over,
  };
  return { d, files, calls, codes, bytes };
}

Deno.test("autostart macOS: a LaunchAgent that runs the helper from the home folder, loaded and unloaded by launchctl", async () => {
  const { d, files, calls } = deps("darwin");
  assertEquals(await enable(d), "LaunchAgent");
  const p = launchAgentPath(HOME);
  assertEquals(p, "/Users/me/Library/LaunchAgents/dev.keystand.helper.plist");
  const text = files.get(p)!;
  assert(text.includes("<string>/usr/local/bin/keystand-helper</string><string>serve</string>"));
  assert(text.includes("<key>WorkingDirectory</key><string>/Users/me</string>"));
  assert(text.includes("<key>RunAtLoad</key><true/>") && !text.includes("KeepAlive"));
  assert(calls.some((c) => c.join(" ") === `launchctl load -w ${p}`));
  assertEquals((await status(d)).state, "on");
  await disable(d);
  assert(calls.some((c) => c.join(" ") === `launchctl unload -w ${p}`));
  assert(!files.has(p), "off removes the file it made");
  assertEquals((await status(d)).state, "off");
});

Deno.test("autostart Linux: a systemd user unit under ~/.config, enabled with --user, removed by off", async () => {
  const { d, files, calls } = deps("linux", { home: "/home/me" });
  assertEquals(await enable(d), "systemd user unit");
  const p = unitPath("/home/me", undefined);
  assertEquals(p, "/home/me/.config/systemd/user/keystand-helper.service");
  assertEquals(unitPath("/home/me", "/home/me/cfg"), "/home/me/cfg/systemd/user/keystand-helper.service");
  assertEquals(unitPath("/home/me", "relative"), "/home/me/.config/systemd/user/keystand-helper.service");
  const text = files.get(p)!;
  assert(text.includes('ExecStart="/usr/local/bin/keystand-helper" serve') && text.includes("WorkingDirectory=%h"));
  assert(text.includes("WantedBy=default.target"));
  assert(calls.every((c) => c[0] !== "sudo" && !c.includes("--system")));
  assert(calls.some((c) => c.join(" ") === "systemctl --user enable --now keystand-helper.service"));
  await disable(d);
  assert(calls.some((c) => c.join(" ") === "systemctl --user disable --now keystand-helper.service"));
  assert(!files.has(p));
});

Deno.test("autostart Linux: no user systemd is a clear refusal, not a half setup", async () => {
  const { d, codes } = deps("linux", { home: "/home/me" });
  codes.set("daemon-reload", 1);
  await assertRejects(() => enable(d), "systemd isn't running for your user");
});

Deno.test("autostart Windows: a logon task from XML that starts the helper itself from the home folder, no PowerShell", async () => {
  const { d, calls, files, bytes } = deps("windows");
  assertEquals(await enable(d), "Scheduled Task");
  const create = calls.find((c) => c[0].endsWith("schtasks.exe"))!;
  assertEquals(create.slice(1, 4), ["/Create", "/TN", TASK]);
  assertEquals(create[4], "/XML");
  const xmlPath = create[5];
  assert(/^C:\\Users\\me[\\/]\.keystand[\\/]run[\\/]autostart-[0-9a-f-]{36}\.xml$/.test(xmlPath), xmlPath);
  assertEquals(create[6], "/F");
  assert(!files.has(xmlPath), "the XML file is removed after schtasks read it");
  const raw = bytes.get(xmlPath)!;
  assertEquals([raw[0], raw[1]], [0xff, 0xfe], "UTF-16LE with a BOM (schtasks refuses UTF-8)");
  const xml = new TextDecoder("utf-16le").decode(raw.slice(2));
  assert(
    xml.includes(
      `<Command>${WIN_HELPER}</Command><Arguments>serve</Arguments><WorkingDirectory>C:\\Users\\me</WorkingDirectory>`,
    ),
  );
  assert(xml.includes("<UserId>DESKTOP-1\\me</UserId>") && xml.includes("<RunLevel>LeastPrivilege</RunLevel>"));
  assert(xml.includes("<LogonType>InteractiveToken</LogonType>"));
  assert(
    !/powershell|hidden|-c |cmd\.exe|wscript/i.test(xml),
    "nothing but the helper itself (Defender flagged the PowerShell launcher)",
  );
  assert(!calls.flat().some((a) => /powershell/i.test(a)), "no PowerShell anywhere in enabling it");
  assert(
    !create.includes("/RU") && !create.includes("SYSTEM") && !create.includes("HIGHEST"),
    "your own account, limited",
  );
  assert(!calls.some((c) => c[0].toLowerCase().includes("sudo") || c.includes("runas")));
});

Deno.test("autostart Windows: the task with your logon named fails -> without it; both fail -> the per-user Run key; never both", async () => {
  const once = deps("windows");
  let n = 0;
  once.d.run = (argv) => {
    once.calls.push(argv);
    return Promise.resolve(argv.includes("/Create") && n++ === 0 ? 1 : 0);
  };
  assertEquals(await enable(once.d), "Scheduled Task");
  assertEquals(once.calls.filter((c) => c.includes("/Create")).length, 2, "tried again without the user");
  const { d, calls, codes } = deps("windows");
  codes.set("/Create", 1);
  assertEquals(await enable(d), "Run key (HKCU)");
  const add = calls.find((c) => c[0].endsWith("reg.exe") && c[1] === "add")!;
  assertEquals(add.slice(1, 6), [
    "add",
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
    "/v",
    "KeystandHelper",
    "/t",
  ]);
  assert(add.includes("REG_SZ") && add[add.length - 1] === "/f");
  assert(!add.join(" ").includes("HKLM"));
  // and when the task is created, a stale Run entry is removed
  const ok = deps("windows");
  await enable(ok.d);
  assert(ok.calls.some((c) => c[0].endsWith("reg.exe") && c[1] === "delete"));
  codes.clear();
  await disable(d);
  assert(
    calls.some((c) => c[1] === "/Delete" && c[3] === TASK) &&
      calls.some((c) => c[0].endsWith("reg.exe") && c[1] === "delete"),
  );
});

Deno.test("autostart Windows: status reads the task, then the Run key", async () => {
  const a = deps("windows");
  assertEquals(await status(a.d), { state: "on", mechanism: "Scheduled Task" });
  const b = deps("windows");
  b.codes.set("/Query", 1);
  assertEquals(await status(b.d), { state: "on", mechanism: "Run key (HKCU)" });
  const c = deps("windows");
  c.codes.set("/Query", 1);
  c.codes.set("query HKCU", 1);
  assertEquals(await status(c.d), { state: "off", mechanism: null });
});

Deno.test("autostart: only a plain helper path is ever written into a plist, a unit or a PowerShell string", () => {
  assert(
    safeHelperPath(WIN_HELPER) && safeHelperPath("/usr/local/bin/keystand-helper") &&
      safeHelperPath("/Users/me/my dir/keystand-helper"),
  );
  for (
    const bad of [
      "/x/keystand-helper'; calc; '",
      '/x/"y"/keystand-helper',
      "/x/$HOME/keystand-helper",
      "/x/`id`/keystand-helper",
      "/x/%h/keystand-helper",
      "/x/../keystand-helper",
      "/x/keystand-helper\nExecStartPost=/bin/sh",
      "/x/other-binary",
      "C:\\x\\keystand-helper.exe.bat",
    ]
  ) assert(!safeHelperPath(bad), bad);
  for (const bad of ["/a/b'c/keystand-helper", "/a/b$c/keystand-helper"]) {
    for (const f of [() => launchAgentPlist(bad, HOME), () => systemdUnit(bad), () => windowsLaunch(bad, PS)]) {
      let threw = false;
      try {
        f();
      } catch {
        threw = true;
      }
      assert(threw, bad);
    }
  }
});

Deno.test("autostart: a Scheduled Task command that is too long is refused, never truncated", () => {
  const long = "C:\\" + "d".repeat(200) + "\\keystand-helper.exe";
  const launch = windowsLaunch(long, PS);
  assert(launch.length > TR_MAX);
  let threw = false;
  try {
    schtasksCreate(launch);
  } catch {
    threw = true;
  }
  assert(threw);
  assertEquals(regAdd("x")[0], "add");
});

Deno.test("autostart: keystand start succeeds only when it answers, and the login item can find the store CLIs", async () => {
  const said: string[] = [];
  const c = { out: (t: string) => said.push(t), err: (t: string) => said.push(t) } as unknown as Parameters<
    typeof cmdStart
  >[0];
  const api = { status: () => Promise.resolve("off" as const), on: () => Promise.resolve("LaunchAgent") };
  assertEquals(await cmdStart(c, api, () => Promise.resolve(true)), 0);
  assertEquals(await cmdStart(c, api, () => Promise.resolve(false)), 1);
  assert(said.join("\n").includes("didn't answer"));
  const p = servicePath("/Users/x", "/opt/tools/bin:relative:/tmp/x:/a/../b:/a/$HOME");
  assert(p.split(":").includes("/opt/homebrew/bin") && p.split(":").includes("/opt/tools/bin"), p);
  assert(!/relative|tmp|\.\.|\$/.test(p), p);
  assert(launchAgentPlist("/Users/x/.local/bin/keystand-helper", "/Users/x").includes("<key>PATH</key>"));
});

Deno.test("keystand start on Windows: registers the login item, then starts the helper now unless it already answers", async () => {
  const said: string[] = [];
  const c = { out: (t: string) => said.push(t), err: (t: string) => said.push(t) } as unknown as Parameters<
    typeof cmdStart
  >[0];
  let started = 0;
  const api = {
    status: () => Promise.resolve("off" as const),
    on: () => Promise.resolve("Scheduled Task"),
    startNow: () => {
      started++;
      return Promise.resolve();
    },
  };
  assertEquals(await cmdStart(c, api, () => Promise.resolve(true), () => Promise.resolve(false)), 0);
  assertEquals(started, 1);
  assertEquals(await cmdStart(c, api, () => Promise.resolve(true), () => Promise.resolve(true)), 0);
  assertEquals(started, 1, "already running: not started twice");
  const argv = windowsStartNow(WIN_HELPER, PS);
  assertEquals(argv.slice(0, 6), [PS, "-nop", "-noni", "-w", "hidden", "-c"]);
  assertEquals(argv[6], `Start-Process '${WIN_HELPER}' serve -WorkingDirectory $env:USERPROFILE -WindowStyle Hidden`);
  let threw = false;
  try {
    windowsStartNow("C:\\x\\keystand-helper.exe'; calc; '", PS);
  } catch {
    threw = true;
  }
  assert(threw, "only a plain helper path");
});
