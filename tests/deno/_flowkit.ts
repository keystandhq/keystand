// Shared by flow_test.ts and rotate_test.ts: a fresh Keyrack home with the fake CLIs first on PATH, a Flow over
// either ledger (the SQLite LedgerDb or the JSON Ledger), and the Python kgstores modules as an oracle (same fakes on
// PATH, HOME a temp folder). Never the real ~/.keyrack or Keychain.
// deno-lint-ignore-file no-explicit-any
import { allowTestRoots, ROOT, tempHome } from "./_helpers.ts";
import { type Fakes, fakeTest } from "./_fakes.ts";
import { Config } from "../../src/core/config.ts";
import { Ledger } from "../../src/core/ledger.ts";
import { LedgerDb } from "../../src/core/db.ts";
import * as FP from "../../src/helper/fingerprint.ts";
import { Flow, type LedgerLike } from "../../src/helper/flow.ts";

allowTestRoots();
FP.settings.defaultBackend = "file"; // the salt in a file: the fake Keychain holds only store items

export type Kind = "db" | "json";
export const KINDS: Kind[] = ["db", "json"];

export interface World {
  f: Fakes;
  kind: Kind;
  home: string;
  proj: string;
  ledger: LedgerLike & { close?: () => void };
  /** what cfg.recovery() returns (Python tests patch config.platform_recovery the same way) */
  recovery: string | null;
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function git(dir: string, ...args: string[]) {
  const o = await new Deno.Command("git", { args: ["-C", dir, ...args], stdout: "null", stderr: "piped" }).output();
  if (!o.success) throw new Error(new TextDecoder().decode(o.stderr));
}

export async function makeWorld(f: Fakes, kind: Kind, o: { git?: boolean } = {}): Promise<World> {
  const home = f.home;
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  if (o.git) await git(proj, "init", "-q");
  const ledger = kind === "db" ? new LedgerDb(home) : new Ledger(`${home}/ledger.json`);
  return { f, kind, home, proj, ledger, recovery: "keychain" };
}

/** A Flow like the Python tests' F.Flow(home, ledger, env={}): config re-read from home/config.json each time. */
export async function flowOf(w: World): Promise<Flow> {
  const cfg = await Config.load(w.home);
  cfg.recovery = () => w.recovery;
  return new Flow(w.home, { ledger: w.ledger, cfg, env: {} });
}

/** One Deno test per ledger kind, each with fresh fakes. */
export function both(name: string, fn: (w: World) => Promise<void>, o: { git?: boolean } = {}) {
  for (const kind of KINDS) {
    fakeTest(`${name} [${kind}]`, async (f) => {
      // the Python behaviour: every new key also gets a recovery-store copy (lifecycle decision 7 drops it unless
      // this is set; withFakeEnv restores the environment after the test)
      Deno.env.set("KEYRACK_BACKUP", "keychain");
      const w = await makeWorld(f, kind, o);
      try {
        await fn(w);
      } finally {
        w.ledger.close?.();
      }
    });
  }
}

export async function writeCfg(home: string, data: Record<string, unknown>) {
  await Deno.writeTextFile(
    `${home}/config.json`,
    JSON.stringify({ version: 1, install_salt: "ab".repeat(16), ...data }),
  );
}

/** Seed ledger rows through the ledger itself (both kinds). */
export async function seed(w: World, rows: any[]) {
  await w.ledger.edit((entries) => {
    entries.push(...structuredClone(rows));
  });
}

const PRE = `
import datetime, json, os, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(ROOT)})
from kgstores import config as C
from kgstores import flow as F
from kgstores import rotate as R
from kgstores import fingerprint as _fpmod
from kgstores.base import Secret
_fpmod.DEFAULT_BACKEND = "file"
C.platform_recovery = lambda: "keychain"
HOME = Path(os.environ["HOME"]) / ".keyrack"
HOME.mkdir()
DATA = json.load(sys.stdin)
`;

/** Run a kgstores snippet with HOME = a fresh temp folder and this process's PATH (the fakes first). It reads DATA
 * (the JSON input) and prints its JSON answer. */
export async function py(code: string, input: unknown): Promise<any> {
  const home = await tempHome();
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(Deno.env.toObject())) {
    if (!k.startsWith("KEYSTAND_") && !k.startsWith("KEYRACK_") && !k.startsWith("KEYGAL_")) env[k] = v;
  }
  env.HOME = home;
  const p = new Deno.Command("python3", {
    args: ["-I", "-c", PRE + code],
    cwd: home,
    env,
    clearEnv: true,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const wr = p.stdin.getWriter();
  await wr.write(new TextEncoder().encode(JSON.stringify(input)));
  await wr.close();
  const o = await p.output();
  const d = new TextDecoder();
  if (!o.success) throw new Error(`python oracle failed:\n${d.decode(o.stderr)}`);
  return JSON.parse(d.decode(o.stdout));
}
