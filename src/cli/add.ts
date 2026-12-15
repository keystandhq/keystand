// keystand add <site>: put a key the human already has under Keystand, without the agent ever seeing it. For when
// everything else failed (the site can't be driven, a run stopped after the create click, a key made by hand).
//
// Where the value may come from, and nowhere else:
//   - a terminal prompt with echo off (raw mode; nothing is shown, not even dots or a length);
//   - the clipboard (--from-clipboard: pbpaste / wl-paste / xclip / xsel, through the store runner), then an offer
//     to clear it;
//   - stdin only when --stdin says so (piping from a password manager CLI: `op read ... | keystand add x --stdin`);
//   - the Keystand popup's paste box (--browser): the key goes popup -> extension -> helper and never reaches this
//     process at all; this command only waits for the outcome.
// Never argv (shell history, `ps`, an agent's transcript) and never an environment variable. A command run through
// an agent (or Claude Code's `!`) has no terminal on stdin, so it is refused unless --stdin was given explicitly.
// The value is validated (the recipe's prefix, the key pattern, its `check` on the recipe's own check host) and then
// delivered like a mint: the project's stores, the Keychain safety net, a ledger row with origin "manual". Output:
// the variable name, the hint and where it went; never the value.
// deno-lint-ignore-file no-explicit-any
import { resolve } from "../core/path.ts";
import { powershellPath } from "../core/platform.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { InvalidIdent, valid } from "../core/idents.ts";
import * as labels from "../core/labels.ts";
import { ConfigError } from "../core/config.ts";
import { human, result } from "../core/result.ts";
import { resolveRecipe } from "../core/resolve.ts";
import { closeFlow, flowFor, shortKeyRegexFor } from "../helper/phase4.ts";
import { type Flow, Project, takenBy } from "../helper/flow.ts";
import { Secret, StoreError } from "../helper/stores/base.ts";
import { runCli, type RunFn } from "../helper/stores/runner.ts";
import { checkHostBaked } from "../helper/check.ts";
import { checkKeyUnlessBlocked } from "../helper/blockguard.ts";
import { recipePrefix, recipeValidUntil, validateKey } from "../helper/sitekeys.ts";
import { call, type Ctx, HelperDown, UsageError } from "./next.ts";
import { emit, forwardedEnv } from "./phase4.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

/** The terminal side of stdin (injectable: tests drive a fake terminal). */
export interface KeyIn {
  isTerminal(): boolean;
  setRaw(on: boolean): void;
  read(buf: Uint8Array): Promise<number | null>;
}

export const STDIN: KeyIn = {
  isTerminal: () => {
    try {
      return Deno.stdin.isTerminal();
    } catch {
      return false;
    }
  },
  setRaw: (on) => Deno.stdin.setRaw(on),
  read: (b) => Deno.stdin.read(b),
};

export interface AddDeps {
  input?: KeyIn;
  run?: RunFn;
  platform?: string;
  /** where the prompt goes (stderr: never stdout, which an agent may be capturing) */
  prompt?: (s: string) => void;
  fetchFn?: typeof fetch;
}

const enc = new TextEncoder();
const promptErr = (s: string) => {
  Deno.stderr.writeSync(enc.encode(s));
};

/** One line from a terminal with echo off. Nothing is printed while typing: no mask, no length. Enter ends it; Ctrl-C
 * (or Ctrl-D on an empty line) cancels (null); Backspace and Ctrl-U edit; escape sequences (arrow keys, bracketed-paste
 * markers) are dropped. The buffers are zeroed before returning. */
export async function readHidden(inp: KeyIn): Promise<Uint8Array | null> {
  const buf: number[] = [];
  const chunk = new Uint8Array(1024);
  let esc = 0; // 1: after ESC, 2: inside a CSI sequence (ESC [ ... final byte)
  const take = () => {
    const out = new Uint8Array(buf);
    buf.fill(0);
    buf.length = 0;
    return out;
  };
  inp.setRaw(true);
  try {
    for (;;) {
      const n = await inp.read(chunk);
      if (n === null || n === 0) return buf.length ? take() : null;
      for (let i = 0; i < n; i++) {
        const b = chunk[i];
        if (esc === 1) {
          esc = b === 0x5b ? 2 : 0;
          continue;
        }
        if (esc === 2) {
          if (b >= 0x40 && b <= 0x7e) esc = 0;
          continue;
        }
        if (b === 0x1b) esc = 1;
        else if (b === 0x0d || b === 0x0a) return take();
        else if (b === 0x03) {
          take().fill(0);
          return null;
        } else if (b === 0x04) {
          if (!buf.length) return null;
          return take();
        } else if (b === 0x7f || b === 0x08) buf.pop();
        else if (b === 0x15) buf.fill(0), buf.length = 0;
        else if (b >= 0x20) buf.push(b);
      }
    }
  } finally {
    chunk.fill(0);
    buf.fill(0);
    inp.setRaw(false);
  }
}

/** A yes/no question at the terminal (echo on; Enter alone = the default). */
async function askYes(inp: KeyIn, say: (s: string) => void, q: string, dflt: boolean): Promise<boolean> {
  say(`${q} [${dflt ? "Y/n" : "y/N"}] `);
  const b = new Uint8Array(64);
  const n = await inp.read(b);
  const t = n ? new TextDecoder().decode(b.subarray(0, n)).trim().toLowerCase() : "";
  return t ? t.startsWith("y") : dflt;
}

/** All of stdin (piped), at most 8 KiB; trailing newline stripped. */
async function readPiped(inp: KeyIn): Promise<Uint8Array> {
  const parts: number[] = [];
  const chunk = new Uint8Array(1024);
  try {
    for (;;) {
      const n = await inp.read(chunk);
      if (n === null || n === 0) break;
      for (let i = 0; i < n && parts.length <= 8192; i++) parts.push(chunk[i]);
    }
    while (parts.length && (parts[parts.length - 1] === 0x0a || parts[parts.length - 1] === 0x0d)) parts.pop();
    const out = new Uint8Array(parts);
    return out;
  } finally {
    parts.fill(0);
    chunk.fill(0);
  }
}

const envOf = (names: string[]): Record<string, string> => {
  const o: Record<string, string> = {};
  for (const k of names) {
    try {
      const v = Deno.env.get(k);
      if (v) o[k] = v;
    } catch { /* not allowed in this binary: that clipboard tool just won't find a display */ }
  }
  return o;
};
const DISPLAY_ENV = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"];

/** The clipboard tools, in the order tried: [read argv, clear argv, clear stdin]. */
export function clipboardTools(platform: string): Array<{ read: string[]; clear: string[]; clearIn: boolean }> {
  if (platform === "darwin") return [{ read: ["pbpaste"], clear: ["pbcopy"], clearIn: true }];
  if (platform === "windows") { // Windows PowerShell 5.1 by its absolute path (never found through PATH)
    const ps = powershellPath() ?? "powershell";
    const base = [ps, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command"];
    return [{ read: [...base, "Get-Clipboard -Raw"], clear: [...base, "Set-Clipboard -Value $null"], clearIn: false }];
  }
  return [
    { read: ["wl-paste", "--no-newline"], clear: ["wl-copy", "--clear"], clearIn: false },
    {
      read: ["xclip", "-selection", "clipboard", "-o"],
      clear: ["xclip", "-selection", "clipboard", "-i"],
      clearIn: true,
    },
    { read: ["xsel", "--clipboard", "--output"], clear: ["xsel", "--clipboard", "--clear"], clearIn: false },
  ];
}

/** [bytes, the tool's clear command] or [null, why]. Through the store runner: absolute binary, env from scratch,
 * output captured and never printed. */
export async function readClipboard(
  run: RunFn,
  platform: string,
): Promise<[Uint8Array, { clear: string[]; clearIn: boolean }] | [null, string]> {
  let why = platform === "darwin"
    ? "pbpaste not found"
    : platform === "windows"
    ? "Windows PowerShell not found"
    : "no clipboard tool found (wl-paste, xclip or xsel)";
  for (const t of clipboardTools(platform)) {
    let r;
    try {
      r = await run(t.read, { env: envOf(DISPLAY_ENV), timeout: 5 });
    } catch (x) {
      if (x instanceof StoreError) continue;
      throw x;
    }
    if (r.rc !== 0) {
      why = `${t.read[0]} failed (exit ${r.rc})`;
      r.out.fill(0);
      continue;
    }
    let e = r.out.length;
    while (e > 0 && [0x0a, 0x0d, 0x20, 0x09].includes(r.out[e - 1])) e--;
    let s = 0;
    while (s < e && [0x0a, 0x0d, 0x20, 0x09].includes(r.out[s])) s++;
    const out = r.out.slice(s, e);
    r.out.fill(0);
    if (!out.length) return [null, "the clipboard is empty"];
    return [out, t];
  }
  return [null, why];
}

async function clearClipboard(run: RunFn, t: { clear: string[]; clearIn: boolean }): Promise<boolean> {
  try {
    const r = await run(t.clear, { env: envOf(DISPLAY_ENV), timeout: 5, stdin: t.clearIn ? new Uint8Array(0) : null });
    return r.rc === 0;
  } catch (x) {
    if (x instanceof StoreError) return false;
    throw x;
  }
}

const FLAGS_WITH_VALUES = ["--key", "--value", "--secret", "--token"];

function refuse(c: Ctx, site: string, asJson: boolean, msg: string, then?: string): number {
  return emit(c, result("needs_human", { action: "add", site, human: human(msg, then) }), asJson);
}

export async function cmdAdd(c: Ctx, pos: string[], f: Flags, deps: AddDeps = {}): Promise<number> {
  const site = pos[0];
  if (!site) {
    throw new UsageError(
      "add <site> [--label L] [--account A] [--var V] [--to STORE] [--env F] [--prefix P] " +
        "[--from-clipboard [--clear-clipboard]] [--stdin] [--browser [--profile P] [--wait SEC]] [--json]",
    );
  }
  const asJson = !!f["--json"];
  // A key on the command line is already in the shell history, `ps` and (through an agent or `!`) the transcript.
  const onArgv = pos.length > 1 || FLAGS_WITH_VALUES.some((k) => k in f);
  if (onArgv) {
    return emit(
      c,
      result("error", {
        action: "add",
        site: pyMatch(SITE_RE, site) ? site : null,
        error: "keystand add never takes a key on the command line (it would land in your shell history and in " +
          "any agent's transcript). Run `keystand add " + (pyMatch(SITE_RE, site) ? site : "<site>") +
          "` and paste it at the prompt, which shows nothing. If that was a real key, treat it as exposed: " +
          "revoke it on the site and make a new one.",
      }),
      asJson,
    );
  }
  if (!pyMatch(SITE_RE, site)) return emit(c, result("error", { site: null, error: "bad site name" }), asJson);
  const label = typeof f["--label"] === "string" ? f["--label"] : null;
  const account = typeof f["--account"] === "string" ? f["--account"] : null;
  const varOpt = typeof f["--var"] === "string"
    ? f["--var"]
    : typeof f["--env-var"] === "string"
    ? f["--env-var"]
    : null;
  const to = typeof f["--to"] === "string" ? f["--to"] : null;
  const envFile = resolve(typeof f["--env"] === "string" ? f["--env"] : ".env");
  if (label !== null) {
    try {
      labels.check(label);
    } catch (x) {
      return emit(c, result("error", { action: "add", site, error: (x as Error).message }), asJson);
    }
  }
  if (account !== null && !valid("account", account)) {
    return emit(c, result("error", { action: "add", site, error: "bad --account" }), asJson);
  }
  if (varOpt !== null && !valid("var", varOpt)) {
    return emit(c, result("error", { action: "add", site, error: `variable name ${varOpt} isn't allowed` }), asJson);
  }
  if (f["--browser"]) return await addBrowser(c, site, f, { label, account, varOpt, to, envFile }, asJson);

  const inp = deps.input ?? STDIN;
  const say = deps.prompt ?? promptErr;
  const run = deps.run ?? runCli;
  const platform = deps.platform ?? Deno.build.os;
  const fromClip = !!f["--from-clipboard"], fromStdin = !!f["--stdin"];
  if (fromClip && fromStdin) {
    return emit(
      c,
      result("error", { action: "add", site, error: "give --from-clipboard or --stdin, not both" }),
      asJson,
    );
  }
  const tty = inp.isTerminal();
  if (!tty && !fromClip && !fromStdin) {
    return refuse(
      c,
      site,
      asJson,
      `keystand add asks for the key at a prompt that shows nothing, and there is no terminal here (an agent's ` +
        `shell, or Claude Code's \`!\`, is not one). Run \`keystand add ${site}\` yourself in a separate terminal ` +
        `window, or paste the key in the Keystand popup: \`keystand add ${site} --browser\`. Never paste a key ` +
        "into an AI chat. (Piping from a password manager: add --stdin.)",
      `keystand list`,
    );
  }

  let fl: Flow;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), fetchFn: deps.fetchFn, places: c.places });
  } catch (x) {
    if (x instanceof ConfigError) {
      return emit(c, result("error", { action: "add", site, error: `~/.keystand/config.json: ${x.message}` }), asJson);
    }
    throw x;
  }
  try {
    const [recipe] = await resolveRecipe(site, { ...c.places, warn: () => {} } as any);
    const rvar = recipe?.envVar;
    const varName = varOpt || (rvar && valid("var", rvar) ? rvar : null) ||
      `${site.toUpperCase().replaceAll("-", "_")}_API_KEY`;
    const prefix = typeof f["--prefix"] === "string" ? f["--prefix"] : recipePrefix(recipe);
    // every target store must be ready before the human is asked for anything (as before a mint)
    let proj: Project, pl;
    try {
      proj = await Project.at(fl.cfg, { start: Deno.cwd(), envFile });
      pl = await fl.plan(site, to, proj);
    } catch (x) {
      if (x instanceof ConfigError || x instanceof InvalidIdent) {
        return emit(c, result("error", { action: "add", site, error: (x as Error).message }), asJson);
      }
      throw x;
    }
    const pre = await fl.preflight(pl);
    if (pre) {
      pre.action = pre.action.replaceAll("won't mint", "won't save the key");
      return emit(c, result("needs_human", { action: "add", site, variable: varName, human: pre }), asJson);
    }

    // the value: a hidden prompt, the clipboard, or explicit --stdin
    let raw: Uint8Array | null = null;
    let clip: { clear: string[]; clearIn: boolean } | null = null;
    if (fromClip) {
      const [b, t] = await readClipboard(run, platform);
      if (!b) return emit(c, result("error", { action: "add", site, error: t as string }), asJson);
      raw = b;
      clip = t as { clear: string[]; clearIn: boolean };
    } else if (tty) {
      say(
        `Paste or type the ${site} key${prefix ? ` (it starts with ${prefix})` : ""}, then press Enter. ` +
          "Nothing will show: ",
      );
      raw = await readHidden(inp);
      say("\n");
      if (!raw) return emit(c, result("error", { action: "add", site, error: "cancelled; nothing was saved" }), asJson);
    } else {
      raw = await readPiped(inp);
    }
    const text = new TextDecoder().decode(raw);
    raw.fill(0);
    const [key, why] = validateKey(
      text,
      prefix,
      await shortKeyRegexFor({ o: { home: c.home, repo: c.repo } }, site, recipe),
    );
    if (!key) {
      return emit(
        c,
        result("error", {
          action: "add",
          site,
          error: `that doesn't look like a ${site} key: ${why}; nothing was saved`,
        }),
        asJson,
      );
    }
    const notes: string[] = [];
    // the recipe's check: only ever to its own check host (checkKey refuses any other); in this process when the host
    // is baked into the binary, else through the helper (the extension runs it); unknown when neither can
    let valid_: boolean | null = null;
    if (recipe?.check) {
      if (checkHostBaked(String(recipe.check.url ?? ""))) {
        valid_ = await checkKeyUnlessBlocked(c.places, site, recipe, key, deps.fetchFn);
      } else {
        try {
          const [st, r] = await call(c.home, "POST", "/p4/checkvalue", { site, key }, 60_000);
          valid_ = st === 200 ? r?.valid ?? null : null;
        } catch (x) {
          if (!(x instanceof HelperDown) && (x as Error).name !== "TimeoutError") throw x;
        }
      }
      if (valid_ === false) {
        return emit(
          c,
          result("error", {
            action: "add",
            site,
            error: `${site} says this key doesn't work (401/403); nothing was saved. Copy it again, or make a new one`,
          }),
          asJson,
        );
      }
      notes.push(valid_ ? `${site} accepted the key` : `couldn't check it with ${site} now (keystand check later)`);
    }
    if (label !== null) {
      const other = takenBy(
        await fl.ledger.load(),
        site,
        label,
        account,
        (await new Secret(key).sha256()).slice(0, 12),
      );
      if (other) {
        return emit(
          c,
          result("error", {
            action: "add",
            site,
            error: `label ${label} is already used by live ${site} key ${other.id}; labels are unique per site ` +
              "and account (keystand label <id> NEW renames)",
          }),
          asJson,
        );
      }
    }
    let res: Obj;
    try {
      res = await fl.recordNew(site, new Secret(key), pl, proj, varName, {
        label,
        prefix,
        account,
        source: "manual",
        origin: "manual",
      });
    } catch (x) {
      if (x instanceof StoreError || x instanceof InvalidIdent) {
        return emit(c, result("error", { action: "add", site, error: (x as Error).message }), asJson);
      }
      throw x;
    }
    const vu = recipeValidUntil(recipe);
    if (res.key_id && vu) await fl.ledger.update(res.key_id, (e) => void (e.validUntil = vu));
    if (res.action === "minted") res.action = "added";
    res.notes = [...notes, ...(res.notes ?? [])];
    if (clip) {
      const clear = f["--clear-clipboard"]
        ? true
        : f["--keep-clipboard"]
        ? false
        : tty
        ? await askYes(inp, say, "Clear the clipboard now?", true)
        : false;
      if (clear) res.notes.push(await clearClipboard(run, clip) ? "clipboard cleared" : "couldn't clear the clipboard");
      else res.notes.push("the key is still on the clipboard (--clear-clipboard clears it)");
    }
    return emit(c, res, asJson);
  } finally {
    closeFlow(fl);
  }
}

async function addBrowser(
  c: Ctx,
  site: string,
  f: Flags,
  o: { label: string | null; account: string | null; varOpt: string | null; to: string | null; envFile: string },
  asJson: boolean,
): Promise<number> {
  const wait = typeof f["--wait"] === "string" ? parseInt(f["--wait"], 10) : 600;
  if (!(wait >= 1 && wait <= 1800)) {
    return emit(c, result("error", { action: "add", site, error: "--wait is 1-1800 seconds" }), asJson);
  }
  let fwd: Obj = {};
  try {
    const fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
    try {
      fwd = forwardedEnv(fl);
    } finally {
      closeFlow(fl);
    }
  } catch (x) {
    if (!(x instanceof ConfigError)) throw x;
  }
  const profile = typeof f["--profile"] === "string" ? f["--profile"] : null;
  if (!asJson) {
    c.err(
      `keystand: opening a paste box for ${site} in the Keystand popup (Chrome toolbar). Paste the key there; ` +
        `it never passes through this terminal. Waiting up to ${Math.round(wait / 60) || 1} min…`,
    );
  }
  let st: number, r: any;
  try {
    [st, r] = await call(c.home, "POST", "/p4/manual-open", {
      site,
      env: o.envFile,
      cwd: Deno.cwd(),
      fwd_env: fwd,
      wait,
      ...(o.varOpt ? { var: o.varOpt } : {}),
      ...(o.to ? { to: o.to } : {}),
      ...(o.label !== null ? { label: o.label } : {}),
      ...(o.account !== null ? { account: o.account } : {}),
      ...(profile ? { profile } : {}),
    }, (wait + 60) * 1000);
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    return refuse(
      c,
      site,
      asJson,
      "Run keystand start, with Chrome open and the extension paired, or run " +
        `\`keystand add ${site}\` yourself in a separate terminal`,
      `keystand add ${site} --browser`,
    );
  }
  if (st === 200 && r?.result) {
    const res = r.result;
    if (res.action === "minted") res.action = "added";
    if (!r.opened && !res.key_id) {
      res.notes = [...(res.notes ?? []), "Chrome didn't open the popup itself: click the Keystand icon (it says KEY)"];
    }
    return emit(c, res, asJson);
  }
  const msg = String(r?.error ?? st);
  if (st === 409 || st === 504 || st === 502) {
    return refuse(c, site, asJson, `${msg}. Or run \`keystand add ${site}\` yourself in a separate terminal`);
  }
  return emit(c, result("error", { action: "add", site, error: msg }), asJson);
}
