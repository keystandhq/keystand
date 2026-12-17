// `keystand pair playwright` without pasting (macOS): open the Playwright Extension's own token page, wait for the human to press its
// Copy button, take the token off the clipboard and clear it. Keystand never presses the button or reads the extension's storage:
// the human's click is what hands the token over. Only the exact line that button copies is taken.
import { powershellPath } from "../core/platform.ts";
import { parsePwToken, PW_TOKEN_ENV } from "../core/pwtoken.ts";

export const PW_TOKEN_PAGE = "chrome-extension://mmlmfjhmonkocbjadbfplnigmagldckm/manage.html";
const COPIED = new RegExp(`^${PW_TOKEN_ENV}=[A-Za-z0-9_-]{43}\\s*$`);

export interface ClipIO {
  open(profile: string): Promise<boolean>;
  read(): Promise<string | null>;
  clear(): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

async function run(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const o = await new Deno.Command(cmd, { args, stdin: "null", stdout: "piped", stderr: "null" }).output();
    return { ok: o.success, out: new TextDecoder().decode(o.stdout) };
  } catch {
    return { ok: false, out: "" };
  }
}

/** The macOS app that owns a user-data folder. */
function macApp(chromeDir: string | null): string {
  const name = chromeDir?.replace(/\/+$/, "").split("/").pop();
  return name === "Chrome Beta" || name === "Chrome Canary"
    ? `Google ${name}`
    : name === "Chromium"
    ? name
    : "Google Chrome";
}

/** What opens the extension's token page in one Chrome: that profile, of that user-data folder (null = the standard one). */
export function openArgs(os: string, profile: string, chromeDir: string | null): string[] {
  if (os === "windows") {
    const q = (s: string) => `'${s.replace(/['\u2018\u2019]/g, "$&$&")}'`;
    const args = [
      ...(chromeDir ? [`--user-data-dir="${chromeDir.replace(/[\\/]+$/, "")}"`] : []),
      `--profile-directory="${profile}"`,
      PW_TOKEN_PAGE,
    ];
    return [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Start-Process chrome.exe -ArgumentList ${args.map(q).join(",")}`,
    ];
  }
  return [
    "-na",
    macApp(chromeDir),
    "--args",
    ...(chromeDir ? [`--user-data-dir=${chromeDir}`] : []),
    `--profile-directory=${profile}`,
    PW_TOKEN_PAGE,
  ];
}

/** The clipboard and the opener of this computer, for one Chrome. */
export function clipIO(chromeDir: string | null, os: string = Deno.build.os): ClipIO {
  const time = { sleep: (ms: number) => new Promise<void>((f) => setTimeout(f, ms)), now: () => Date.now() };
  if (os === "windows") {
    const ps = powershellPath() ?? "powershell";
    const sh = (command: string) => run(ps, ["-NoProfile", "-NonInteractive", "-Command", command]);
    return {
      ...time,
      open: async (profile) => (await run(ps, openArgs(os, profile, chromeDir))).ok,
      read: async () => {
        const r = await sh("Get-Clipboard -Raw");
        return r.ok ? r.out : null;
      },
      clear: async () => void (await sh("Set-Clipboard -Value $null")),
    };
  }
  return { ...realClipIO, open: async (profile) => (await run("open", openArgs(os, profile, chromeDir))).ok };
}

export const realClipIO: ClipIO = {
  open: async (profile) => (await run("open", openArgs("darwin", profile, null))).ok,
  read: async () => {
    const r = await run("pbpaste", []);
    return r.ok ? r.out : null;
  },
  clear: async () => void (await run("pbcopy", [])),
  sleep: (ms) => new Promise((f) => setTimeout(f, ms)),
  now: () => Date.now(),
};

/** The token once the human has pressed Copy, or null (no clipboard here, or nothing was copied in time). */
export async function tokenFromCopy(
  profile: string,
  say: (s: string) => void,
  io: ClipIO = realClipIO,
  ms = 120_000,
): Promise<string | null> {
  if ((await io.read()) === null) return null;
  say(
    await io.open(profile)
      ? "Opened the Playwright Extension in Chrome. Press Copy next to the token. Waiting..."
      : "In Chrome open the Playwright Extension and press Copy next to the token. Waiting...",
  );
  const end = io.now() + ms;
  while (io.now() < end) {
    const text = await io.read();
    if (text !== null && COPIED.test(text)) {
      if ((await io.read()) === text) await io.clear(); // only if the clipboard still holds the token
      return parsePwToken(text);
    }
    await io.sleep(400);
  }
  return null;
}
