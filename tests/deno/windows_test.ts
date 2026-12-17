// The Windows rules, run on any OS with simulated Windows inputs (docs/windows.md). These tests check what Keystand
// computes for Windows (paths, executable names, command lines, permission flags); none of them runs on Windows.
import { assert, assertEquals, assertThrows } from "./_assert.ts";
import { ROOT, tempHome } from "./_helpers.ts";
import { dirnameFor, isAbsoluteFor, joinFor, normalizeFor, resolveFor, withinFor } from "../../src/core/path.ts";
import {
  aclUser,
  aclUsers,
  baseEnvNames,
  chromeUserDataDirs,
  dataDir,
  exeCandidates,
  exeName,
  forPeople,
  homeDir,
  icaclsArgs,
  isAbsolutePath,
  isBatchFile,
  ownerOnly,
  pathExts,
  pathLike,
  powershellPath,
  showPath,
  system32,
  taskkillArgs,
} from "../../src/core/platform.ts";
import { PATHLIKE } from "../../src/core/ledger.ts";
import * as fs from "../../src/core/fs.ts";
import { sameFolder } from "../../src/cli/next.ts";
import { BASE_ENV, batchArgsSafe } from "../../src/helper/stores/runner.ts";
import { flagsFor, PHASE4_CLI, PHASE4_HELPER, WINDOWS_ENV, windowsFlags } from "../../src/permissions.ts";

const env = (m: Record<string, string>) => (k: string) => m[k];

Deno.test("windows paths: drive, UNC, backslashes, the verbatim prefix", () => {
  assertEquals(normalizeFor("C:\\Users\\me\\.keystand\\..\\x", true), "C:/Users/me/x");
  assertEquals(normalizeFor("c:/Users//me/./a", true), "c:/Users/me/a");
  assertEquals(normalizeFor("C:\\", true), "C:/");
  assertEquals(normalizeFor("C:", true), "C:");
  assertEquals(normalizeFor("\\\\server\\share\\dir\\..\\f.txt", true), "//server/share/f.txt");
  assertEquals(normalizeFor("\\\\?\\C:\\Users\\me", true), "C:/Users/me");
  assertEquals(normalizeFor("\\\\?\\UNC\\srv\\sh\\a", true), "//srv/sh/a");
  assertEquals(normalizeFor("a\\b", true), "a/b");
  assertEquals(normalizeFor("..\\..\\a", true), "../../a");
  assertEquals(normalizeFor("C:\\..\\x", true), "C:/x"); // cannot climb above a drive root
  // POSIX is unchanged: a backslash is an ordinary character and C: is a relative name
  assertEquals(normalizeFor("a\\b", false), "a\\b");
  assertEquals(normalizeFor("C:/x", false), "C:/x");
  assertEquals(normalizeFor("/a/../b", false), "/b");
  assertEquals(normalizeFor("", false), ".");
});

Deno.test("windows paths: absolute, resolve, join, dirname, within (case-insensitive)", () => {
  for (const p of ["C:\\x", "c:/x", "\\\\srv\\share\\x", "/x"]) assert(isAbsoluteFor(p, true), p);
  for (const p of ["x\\y", "C:x", ".\\x"]) assert(!isAbsoluteFor(p, true), p);
  assert(!isAbsoluteFor("C:/x", false));
  assert(isAbsolutePath("D:\\a", true) && !isAbsolutePath("D:\\a", false));
  assert(isAbsolutePath("\\\\h\\s", true));
  assertEquals(resolveFor("proj\\.env", "C:\\Users\\me", true), "C:/Users/me/proj/.env");
  assertEquals(resolveFor("D:\\other", "C:\\Users\\me", true), "D:/other");
  assertEquals(joinFor(true, "C:\\Users\\me", ".keystand", "recipes"), "C:/Users/me/.keystand/recipes");
  assertEquals(dirnameFor("C:\\Users\\me\\f", true), "C:/Users/me");
  assertEquals(dirnameFor("C:\\f", true), "C:/");
  assertEquals(dirnameFor("//srv/share/f", true), "//srv/share/");
  assert(withinFor("C:\\USERS\\Me\\.keystand\\x", "c:/users/me/.KEYSTAND", true));
  assert(!withinFor("C:\\Users\\meX", "C:\\Users\\me", true));
  assert(withinFor("C:\\a", "C:\\", true));
  assert(!withinFor("D:\\a", "C:\\", true));
  assert(!withinFor("/A/b", "/a", false)); // POSIX stays case-sensitive
});

Deno.test("windows home folder: USERPROFILE first, then HOMEDRIVE+HOMEPATH, HOME only elsewhere", () => {
  assertEquals(homeDir(env({ USERPROFILE: "C:\\Users\\me", HOME: "/c/Users/me" }), true), "C:\\Users\\me");
  assertEquals(homeDir(env({ HOMEDRIVE: "D:", HOMEPATH: "\\Users\\me" }), true), "D:\\Users\\me");
  assertEquals(homeDir(env({ HOME: "/home/a", USERPROFILE: "C:\\x" }), false), "/home/a");
  assertEquals(homeDir(env({}), true), null);
  assertEquals(dataDir(env({ USERPROFILE: "C:\\Users\\me\\" }), true), "C:\\Users\\me\\.keystand");
  assertEquals(dataDir(env({ HOME: "/home/a/" }), false), "/home/a/.keystand");
});

Deno.test("helper must start in the home folder: the comparison on Windows", () => {
  assert(sameFolder("C:\\Users\\Me", "c:/users/me/", true));
  assert(sameFolder("C:/Users/me", "C:\\Users\\me", true));
  assert(!sameFolder("C:\\Users\\me\\proj", "C:\\Users\\me", true));
  assert(!sameFolder("D:\\Users\\me", "C:\\Users\\me", true));
  assert(sameFolder("/home/a", "/home/a", false) && !sameFolder("/home/A", "/home/a", false));
});

Deno.test("path-like text: POSIX, drive letters, UNC and backslashes are refused by the ledger", () => {
  for (
    const s of [
      "/Users/a/x",
      "C:\\Users\\me\\.env",
      "C:/Users/me/.env",
      "d:\\x",
      "\\\\server\\share\\f",
      "~\\.keystand",
      "~/.keystand",
      "see C:\\x\\y",
      "path=C:/x",
      "%USERPROFILE%\\x",
    ]
  ) assert(pathLike(s), s);
  for (const s of ["https://example.com/a", "maptiler:abc", "ab:/b", "key abc", "x\\y"]) assert(!pathLike(s), s);
  // the ledger tests dumps() text, where a backslash is doubled
  for (
    const s of [
      "C:\\Users\\me",
      "C:/Users/me",
      "\\\\server\\share",
      "~\\x",
      "/home/a",
    ]
  ) assert(PATHLIKE.test(JSON.stringify({ loc: s })), s);
  for (const s of ["https://example.com/a", "ab:/b", "maptiler:abc"]) {
    assert(!PATHLIKE.test(JSON.stringify({ loc: s })), s);
  }
});

Deno.test("executables: PATHEXT order, .exe before .cmd, only runnable extensions", () => {
  const e = env({ PATHEXT: ".COM;.EXE;.BAT;.CMD;.VBS;.JS;.PS1" });
  assertEquals(pathExts(e), [".com", ".exe", ".bat", ".cmd"]);
  assertEquals(exeCandidates("bw", true, e), ["bw.exe", "bw.com", "bw.bat", "bw.cmd"]);
  assertEquals(exeCandidates("bw.CMD", true, e), ["bw.CMD"]);
  assertEquals(exeCandidates("gh", false, e), ["gh"]);
  assertEquals(pathExts(env({ PATHEXT: ".VBS;.JS" })), [".exe", ".cmd"]);
  assertEquals(exeCandidates("op", true, env({})), ["op.exe", "op.com", "op.bat", "op.cmd"]);
  assertEquals(exeName("keystand-helper", true), "keystand-helper.exe");
  assertEquals(exeName("keystand-helper.exe", true), "keystand-helper.exe");
  assertEquals(exeName("keystand", false), "keystand");
  assert(isBatchFile("C:\\n\\bw.cmd") && isBatchFile("x.BAT") && !isBatchFile("x.exe"));
});

Deno.test("a .cmd shim only gets plain argument characters", () => {
  assert(batchArgsSafe(["get", "item", "keystand/maptiler:abc123", "--vault=Keystand"]));
  for (const bad of ["a&b", "a|b", "%PATH%", "a^b", 'a"b', "a>b", "..\\x", "a\nb", "$(x)", "`x`"]) {
    assert(!batchArgsSafe(["ok", bad]), bad);
  }
});

Deno.test("system32 tools come from %SystemRoot%, never PATH", () => {
  const e = env({ SystemRoot: "C:\\Windows" });
  assertEquals(system32("icacls.exe", e), "C:\\Windows\\System32\\icacls.exe");
  assertEquals(powershellPath(e), "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assertEquals(system32("icacls.exe", env({})), null);
  assertEquals(system32("icacls.exe", env({ SystemRoot: "relative\\dir" })), null); // not a drive path: refuse
  assertEquals(system32("icacls.exe", env({ windir: "D:\\WINNT\\" })), "D:\\WINNT\\System32\\icacls.exe");
});

Deno.test("icacls: the command that restricts a path to the current user", () => {
  assertEquals(aclUser(env({ USERNAME: "me", USERDOMAIN: "PC" })), "PC\\me");
  assertEquals(aclUser(env({ USERNAME: "me" })), "me");
  assertEquals(aclUser(env({ USERNAME: 'me"; calc' })), null);
  assertEquals(aclUser(env({})), null);
  // Over SSH a local account sees USERDOMAIN=WORKGROUP, which names no account: the bare name is tried next.
  assertEquals(aclUsers(env({ USERNAME: "me", USERDOMAIN: "WORKGROUP" })), ["WORKGROUP\\me", "me"]);
  assertEquals(aclUsers(env({ USERNAME: "me" })), ["me"]);
  assertEquals(aclUsers(env({ USERNAME: 'me"; calc', USERDOMAIN: "PC" })), []);
  assertEquals(icaclsArgs("C:\\Users\\me\\.keystand\\config.json", "PC\\me", false), [
    "C:\\Users\\me\\.keystand\\config.json",
    "/inheritance:r",
    "/grant:r",
    "PC\\me:F",
  ]);
  assertEquals(icaclsArgs("C:\\Users\\me\\.keystand", "PC\\me", true)[3], "PC\\me:(OI)(CI)F");
  assertThrows(() => icaclsArgs("C:\\x", 'a"b', false));
  assertThrows(() => icaclsArgs("-x", "me", false));
  assertEquals(taskkillArgs(1234), ["/T", "/F", "/PID", "1234"]);
  assertThrows(() => taskkillArgs(0));
  assertThrows(() => taskkillArgs(1.5));
});

Deno.test("fs: with Windows acted out, a private file asks for icacls and nothing is chmod-ed", async () => {
  const h = await tempHome();
  const seen: Array<[string, string[]]> = [];
  const savedRoot = Deno.env.get("SystemRoot"), savedUser = Deno.env.get("USERNAME");
  Deno.env.set("SystemRoot", "C:\\Windows");
  Deno.env.set("USERNAME", "tester");
  fs.setWindowsForTests(true);
  fs.setAclRunner((exe, args) => {
    seen.push([exe, args]);
    return Promise.resolve(true);
  });
  try {
    fs.allow(h);
    await fs.writeAtomic0600(`${h}/secret.json`, "{}");
    assert(seen.length >= 1, "icacls was not asked for");
    for (const [exe, args] of seen) {
      assertEquals(exe, "C:\\Windows\\System32\\icacls.exe");
      assertEquals(args.slice(1, 3), ["/inheritance:r", "/grant:r"]);
      assert(args[3].startsWith("tester:"), args[3]);
    }
    await fs.mkdirp(`${h}/d`, 0o700);
    assert(seen.some(([, a]) => a[3].endsWith("(OI)(CI)F")), "a folder gets the inheritable grant");
    const n = seen.length;
    await fs.chmod(`${h}/secret.json`, 0o755); // not private: nothing to restrict on Windows
    assertEquals(seen.length, n);
  } finally {
    fs.setWindowsForTests(null);
    fs.setAclRunner(null);
    if (savedRoot === undefined) Deno.env.delete("SystemRoot");
    else Deno.env.set("SystemRoot", savedRoot);
    if (savedUser === undefined) Deno.env.delete("USERNAME");
    else Deno.env.set("USERNAME", savedUser);
  }
});

Deno.test("fs: when icacls can't resolve DOMAIN\\user, the bare user name is granted instead", async () => {
  const h = await tempHome();
  const seen: string[] = [];
  const saved = ["SystemRoot", "USERNAME", "USERDOMAIN"].map((k) => [k, Deno.env.get(k)] as const);
  Deno.env.set("SystemRoot", "C:\\Windows");
  Deno.env.set("USERNAME", "tester");
  Deno.env.set("USERDOMAIN", "WORKGROUP");
  fs.setWindowsForTests(true);
  fs.setAclRunner((_exe, args) => {
    seen.push(args[3]);
    return Promise.resolve(!args[3].startsWith("WORKGROUP\\")); // icacls: "No mapping between account names..."
  });
  try {
    fs.allow(h);
    await fs.writeAtomic0600(`${h}/secret.json`, "{}");
    assertEquals(seen.slice(0, 2), ["WORKGROUP\\tester:F", "tester:F"]);
  } finally {
    fs.setWindowsForTests(null);
    fs.setAclRunner(null);
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
});

Deno.test("Chrome user data folders per OS (documentation and tests only; Keystand never reads them)", () => {
  const w = chromeUserDataDirs(true, "windows", env({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }));
  assertEquals(w[0], ["Chrome", "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data"]);
  assert(w.some(([n, p]) => n === "Chrome for Testing" && p.endsWith("Google\\Chrome for Testing\\User Data")));
  const m = chromeUserDataDirs(false, "darwin", env({ HOME: "/Users/a" }));
  assertEquals(m[0], ["Chrome", "/Users/a/Library/Application Support/Google/Chrome"]);
  const l = chromeUserDataDirs(false, "linux", env({ HOME: "/home/a" }));
  assertEquals(l[0], ["Chrome", "/home/a/.config/google-chrome"]);
  assertEquals(chromeUserDataDirs(true, "windows", env({})), []);
});

Deno.test("the child's environment: Windows names only on Windows, never anything secret", () => {
  assertEquals(baseEnvNames(false), ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR"]);
  const w = baseEnvNames(true);
  for (const k of ["SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PATHEXT", "COMSPEC", "TEMP"]) {
    assert(w.includes(k), k);
  }
  assert(!w.some((k) => /TOKEN|KEY|SECRET|PASSWORD/i.test(k)));
  assertEquals(BASE_ENV, baseEnvNames()); // this machine
});

Deno.test("permissions: the Windows build runs only System32 tools and the store CLIs, by name and .exe/.cmd", () => {
  const win = windowsFlags(PHASE4_CLI.flags, true);
  const run = win.find((f) => f.startsWith("--allow-run="))!.slice("--allow-run=".length).split(",");
  for (
    const n of ["powershell", "powershell.exe", "icacls.exe", "taskkill.exe", "schtasks.exe", "op.exe", "bw.cmd", "git"]
  ) {
    assert(run.includes(n), n);
  }
  for (const n of ["security", "secret-tool", "pbpaste", "xclip", "launchctl", "systemctl"]) {
    assert(!run.includes(n), n);
  }
  assert(
    !run.some((n) => /^(sh|bash|cmd|cmd\.exe|pwsh|wscript|cscript|mshta|rundll32|curl|wget)(\.|$)/.test(n)),
    "no shells",
  );
  const envFlag = win.find((f) => f.startsWith("--allow-env="))!;
  for (const n of WINDOWS_ENV) assert(envFlag.split(",").includes(n), n);
  // everything but run and env is untouched
  const keep = (fl: string[]) => fl.filter((f) => !/^--allow-(run|env)=/.test(f));
  assertEquals(keep(win), keep(PHASE4_CLI.flags));
  // the helper never gets the clipboard or the login item tools; on Windows it still gets powershell (the recovery store)
  const hrun = flagsFor(PHASE4_HELPER, "windows").find((f) => f.startsWith("--allow-run="))!;
  assert(hrun.includes("powershell.exe") && hrun.includes("icacls.exe") && !hrun.includes("schtasks"), hrun);
  // the helper starts the Playwright runner: without this every get on Windows says the runner "was not found"
  assert(hrun.split(",").includes("keystand-playwright.exe"), hrun);
  // macOS and Linux: unchanged (plus the login item tools for the CLI)
  assertEquals(flagsFor(PHASE4_CLI, "darwin"), PHASE4_CLI.flags);
  assertEquals(flagsFor(PHASE4_CLI, "linux"), PHASE4_CLI.flags);
  const crun = PHASE4_CLI.flags.find((f) => f.startsWith("--allow-run="))!;
  assert(crun.startsWith("--allow-run=security,secret-tool,op,") && crun.endsWith("launchctl,systemctl"), crun);
  assert(!PHASE4_HELPER.flags.join(" ").includes("launchctl"));
});

Deno.test("the compiled Windows target gets the Windows permission set, the checked-in file the common one", async () => {
  const { generated } = await import("../../tools/compile.ts");
  const common = generated("phase4-cli").buildInfo, win = generated("phase4-cli", "windows").buildInfo;
  assert(!common.includes("schtasks") && win.includes("schtasks.exe") && win.includes("powershell.exe"));
  assertEquals(await Deno.readTextFile(`${ROOT}/src/generated/build_info.ts`), common);
});

Deno.test("words and paths for people: %USERPROFILE%\\..., backslashes and owner-only on Windows; unchanged elsewhere", () => {
  const env = (m: Record<string, string>) => (k: string) => m[k];
  const get = env({ USERPROFILE: "C:\\Users\\kim" });
  assertEquals(
    showPath("C:/Users/kim/.keystand/tour/welcome.mp3", true, get),
    "%USERPROFILE%\\.keystand\\tour\\welcome.mp3",
  );
  assertEquals(showPath("c:\\users\\KIM\\.keystand", true, get), "%USERPROFILE%\\.keystand");
  assertEquals(showPath("~/.keystand/tour", true, get), "%USERPROFILE%\\.keystand\\tour");
  assertEquals(showPath("D:/work/app/.env", true, get), "D:\\work\\app\\.env");
  assertEquals(
    showPath("C:/Users/kimberly/x", true, get),
    "C:\\Users\\kimberly\\x",
    "a longer name is not the home folder",
  );
  assertEquals(showPath("/Users/kim/.keystand/tour", false, get), "/Users/kim/.keystand/tour");
  assertEquals(ownerOnly(true), "owner-only");
  assertEquals(ownerOnly(false), "0600");
  const t = "Audio is saved under `~/.keystand/tour` and ~/.keystand/config.json: (0600). See ~/.keystand/tour.";
  assertEquals(
    forPeople(t, true),
    "Audio is saved under `%USERPROFILE%\\.keystand\\tour` and %USERPROFILE%\\.keystand\\config.json: (owner-only). See %USERPROFILE%\\.keystand\\tour.",
  );
  assertEquals(forPeople(t, false), t);
});
