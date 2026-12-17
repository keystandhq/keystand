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
export function openArgs(os: string, profile: string, chromeDir: string | null, url = PW_TOKEN_PAGE): string[] {
  if (os === "windows") {
    const q = (s: string) => `'${s.replace(/['\u2018\u2019]/g, "$&$&")}'`;
    const args = [
      ...(chromeDir ? [`--user-data-dir="${chromeDir.replace(/[\\/]+$/, "")}"`] : []),
      `--profile-directory="${profile}"`,
      url,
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
    url,
  ];
}

/** Open a web page (the extension's Chrome Web Store page) in one Chrome profile. */
export async function openInChrome(
  url: string,
  profile: string,
  chromeDir: string | null,
  os: string = Deno.build.os,
): Promise<boolean> {
  const cmd = os === "windows" ? powershellPath() ?? "powershell" : "open";
  return (await run(cmd, openArgs(os, profile, chromeDir, url))).ok;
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

/** The token once the human has pressed Copy, or null (no clipboard here, or nothing was copied in time).
 * With `paste` (a hidden terminal prompt), both run at once: whichever answers first wins, and the prompt says so. */
export async function tokenFromCopy(
  profile: string,
  say: (s: string) => void,
  io: ClipIO = realClipIO,
  ms = 120_000,
  paste?: () => Promise<string | null>,
): Promise<string | null> {
  const clip = (await io.read()) !== null;
  if (!clip && !paste) return null;
  const opened = await io.open(profile);
  const where = opened
    ? "Opened the Playwright Extension in Chrome."
    : "In Chrome open the Playwright Extension (its icon in the toolbar).";
  say(
    clip && paste
      ? `${where} Press Copy next to the token: Keystand picks it up from the clipboard by itself. Or paste it here (nothing shows).`
      : clip
      ? `${where} Press Copy next to the token. Keystand picks it up from the clipboard by itself. Waiting...`
      : `${where} Press Copy next to the token and paste it here (nothing shows).`,
  );
  let typed: string | null | undefined; // undefined: still waiting at the prompt
  const p = paste?.().then((t) => (typed = t ?? ""), () => (typed = ""));
  if (!clip) return (await p, typed) || null;
  const end = paste ? Infinity : io.now() + ms;
  while (io.now() < end) {
    if (typed !== undefined) return typed || null;
    const text = await io.read();
    if (text !== null && COPIED.test(text)) {
      if ((await io.read()) === text) await io.clear(); // only if the clipboard still holds the token
      return parsePwToken(text);
    }
    await io.sleep(400);
  }
  return null;
}
