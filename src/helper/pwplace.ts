// Where `keystand pair playwright --to …` keeps the Playwright Extension's token when it is not the OS vault: a Doppler config or a
// gitignored file the human names. The token goes in on stdin or into a 0600 file, never on a command line.
import * as fs from "../core/fs.ts";
import { dirname, isAbsolute, join } from "../core/path.ts";
import { projectRoot } from "./flow.ts";
import { parsePwToken, PW_TOKEN_ENV } from "../core/pwtoken.ts";

export type PwPlace =
  | { kind: "doppler"; project: string; config: string }
  | { kind: "file"; path: string };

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

/** The default home of a new pairing's token on every OS: `.env.pw` at the project root when `cwd` is inside a project and git
 * says that file is ignored there, else `<home>/playwright/<profile>.env` (the folder 0700, the file 0600 or owner-only). */
export async function defaultPlace(profile: string, cwd: string, home: string): Promise<PwPlace> {
  try {
    const root = await projectRoot(cwd);
    const file = join(root, ".env.pw");
    const g = await run("git", ["-C", root, "check-ignore", "-q", file]);
    if (g.code === 0) return { kind: "file", path: file };
  } catch { /* no usable project here: the home folder */ }
  const dir = join(home, "playwright");
  fs.allow(dir);
  await fs.mkdirp(dir, 0o700);
  return { kind: "file", path: join(dir, `${profile.replace(/[^A-Za-z0-9_.-]+/g, "-")}.env`) };
}
