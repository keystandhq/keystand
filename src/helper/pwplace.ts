// Where `keystand pair playwright --to …` keeps the Playwright Extension's token when it is not the OS vault: a Doppler config or a
// gitignored file the human names. The token goes in on stdin or into a 0600 file, never on a command line.
import * as fs from "../core/fs.ts";
import { dirname, isAbsolute, join } from "../core/path.ts";
import { parsePwToken, PW_TOKEN_ENV } from "../core/pwtoken.ts";

export type PwPlace =
  | { kind: "doppler"; project: string; config: string }
  | { kind: "file"; path: string }
  | { kind: "user"; path: string; profile: string; chromeDir?: string };

/** A token's name in the user file: the profile folder, and for a Chrome with its own user-data folder that folder too
 * (every Chrome has a "Default"). */
const userKey = (p: { profile: string; chromeDir?: string }): string => {
  if (!p.chromeDir) return p.profile;
  const d = p.chromeDir.replace(/(?<=.)[\\/]+$/, "");
  return `${p.profile} @ ${/^[A-Za-z]:/.test(d) ? d.replace(/\//g, "\\").toLowerCase() : d}`;
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** `--to` -> "keychain", a place, or a sentence saying what is wrong with it. */
export function parsePlace(to: string, cwd: string): "keychain" | PwPlace | { error: string } {
  if (to === "keychain") return "keychain";
  if (to.startsWith("doppler:")) {
    const o = Object.fromEntries(to.slice(8).split(",").map((kv) => kv.split("=", 2)));
    if (NAME.test(o.project ?? "") && NAME.test(o.config ?? "") && Object.keys(o).length === 2) {
      return { kind: "doppler", project: o.project, config: o.config };
    }
  } else if (to.startsWith("file:") && to.length > 5) {
    const p = to.slice(5);
    return { kind: "file", path: isAbsolute(p) ? p : join(cwd, p) };
  }
  return { error: "--to is keychain, doppler:project=NAME,config=NAME or file:PATH (for example file:.env.pw)" };
}

export const placeWords = (p: PwPlace): string =>
  p.kind === "doppler" ? `Doppler ${p.project}/${p.config} (${PW_TOKEN_ENV})` : p.path;
const PROFILE_KEY = /^(Default|Profile \d{1,3})$/;

async function run(cmd: string, args: string[], stdin?: string): Promise<{ code: number; out: string }> {
  try {
    const p = new Deno.Command(cmd, {
      args,
      stdin: stdin === undefined ? "null" : "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
    if (stdin !== undefined) {
      const w = p.stdin.getWriter();
      await w.write(new TextEncoder().encode(stdin));
      await w.close();
    }
    const o = await p.output();
    return { code: o.code, out: new TextDecoder().decode(o.stdout) };
  } catch {
    return { code: 127, out: "" };
  }
}

const LINE = new RegExp(`^\\s*(?:export\\s+)?${PW_TOKEN_ENV}\\s*=`);

export async function readPlace(p: PwPlace): Promise<string | null> {
  if (p.kind === "doppler") {
    const r = await run("doppler", ["secrets", "get", PW_TOKEN_ENV, "--plain", "-p", p.project, "-c", p.config]);
    return r.code === 0 ? parsePwToken(r.out.trim()) : null;
  }
  if (p.kind === "user") return parsePwToken((await readUserFile(p.path))[userKey(p)] ?? "");
  fs.allow(p.path);
  const text = await fs.readText(p.path).catch(() => "");
  const line = text.split("\n").find((l) => LINE.test(l));
  return line ? parsePwToken(line.slice(line.indexOf("=") + 1).trim().replace(/^(["'])(.*)\1$/, "$2")) : null;
}

/** null when it was saved and reads back the same, else why not (safe to print). */
export async function writePlace(p: PwPlace, token: string): Promise<string | null> {
  if (p.kind === "doppler") {
    const r = await run("doppler", [
      "secrets",
      "set",
      PW_TOKEN_ENV,
      "--silent",
      "--no-interactive",
      "-p",
      p.project,
      "-c",
      p.config,
    ], token);
    if (r.code !== 0) return `Doppler didn't take it (are you logged in, and does ${p.project}/${p.config} exist?)`;
  } else if (p.kind === "user") {
    if (!PROFILE_KEY.test(p.profile)) return "that is not a Chrome profile folder name";
    try {
      fs.allow(dirname(p.path));
      await fs.mkdirp(dirname(p.path), 0o700);
      const d = await readUserFile(p.path);
      d[userKey(p)] = token;
      await fs.writeAtomic0600(p.path, JSON.stringify(d, null, 2) + "\n");
    } catch {
      return "could not write Keystand's own token file";
    }
  } else {
    // in a git checkout the file must be ignored (0 ignored, 1 not ignored, 128 not a checkout)
    const g = await run("git", ["-C", dirname(p.path), "check-ignore", "-q", p.path]);
    if (g.code === 1) return "that file is not gitignored, so the token could be committed: add it to .gitignore first";
    fs.allow(dirname(p.path)); // the file the human named, and the temp file beside it for the atomic write
    const info = await fs.stat(p.path, false);
    if (info && !info.isFile) return "that path is not a plain file";
    const old = info ? await fs.readText(p.path) : "";
    const keep = old.split("\n").filter((l) => !LINE.test(l)).join("\n").replace(/\n+$/, "");
    try {
      if (!(await fs.isDir(dirname(p.path)))) throw new Error("no folder");
      await fs.writeAtomic0600(p.path, `${keep ? keep + "\n" : ""}${PW_TOKEN_ENV}=${token}\n`);
    } catch {
      return "could not write that file (does the folder exist?)";
    }
  }
  return (await readPlace(p)) === token ? null : "it was written but didn't read back the same";
}

/** Where a new pairing's token goes when there is no OS vault or it can't be written (the default is the Keychain,
 * Windows Credential Manager or secret-tool): one user-level file, `<home>/playwright.json` (Chrome profile -> token,
 * 0600, owner-only on Windows; the folder 0700), read by every command whatever folder it runs in. */
export const userPlace = (home: string, profile: string, chromeDir: string | null = null): PwPlace => ({
  kind: "user",
  path: join(home, "playwright.json"),
  profile,
  ...(chromeDir ? { chromeDir } : {}),
});

async function readUserFile(path: string): Promise<Record<string, string>> {
  try {
    fs.allow(path);
    const d = JSON.parse(await fs.readText(path));
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

/** Forget one profile's token in the user file (the other profiles stay). */
export async function removeUserToken(p: { path: string; profile: string; chromeDir?: string }): Promise<void> {
  const d = await readUserFile(p.path), k = userKey(p);
  if (!(k in d)) return;
  delete d[k];
  await fs.writeAtomic0600(p.path, JSON.stringify(d, null, 2) + "\n");
}
