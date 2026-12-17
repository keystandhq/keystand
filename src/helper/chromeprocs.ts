// The command lines of running Chromes, for `keystand pair playwright` to find --user-data-dir folders. Spawning lives
// on the helper side of the tree (tests/deno/core_test.ts).
import { powershellPath } from "../core/platform.ts";

export async function processes(os: string): Promise<string> {
  const [cmd, args] = os === "windows"
    ? [powershellPath() ?? "powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='chromium.exe'" | ForEach-Object { $_.CommandLine }`,
    ]]
    : ["ps", ["-axww", "-o", "args="]];
  try {
    const o = await new Deno.Command(cmd, { args, stdin: "null", stdout: "piped", stderr: "null" }).output();
    return o.success ? new TextDecoder().decode(o.stdout) : "";
  } catch {
    return ""; // the standard folders are still looked in
  }
}
