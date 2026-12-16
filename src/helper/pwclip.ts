// `keystand pair playwright` without pasting (macOS): open the Playwright Extension's own token page, wait for the human to press its
// Copy button, take the token off the clipboard and clear it. Keystand never presses the button or reads the extension's storage:
// the human's click is what hands the token over. Only the exact line that button copies is taken.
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

export const realClipIO: ClipIO = {
  open: async (profile) =>
    (await run("open", ["-na", "Google Chrome", "--args", `--profile-directory=${profile}`, PW_TOKEN_PAGE])).ok,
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
