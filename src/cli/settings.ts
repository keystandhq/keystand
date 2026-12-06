// `keystand settings [--json]` and `keystand settings set <name> <value> [--json]` (src/core/policy.ts;
// docs/agent-sign-in.md#settings). Same rules and output as `keystand-py settings` (kgstores/policy.py):
// turning a setting on needs a human at a real terminal who types "yes" (never with --json, never without a TTY,
// no flag bypasses it); turning one off works anywhere. Writes only ~/.keystand/config.json (0600).
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import { ConfigError, loadProject } from "../core/config.ts";
import { projectRoot } from "../helper/flow.ts";
import * as P from "../core/policy.ts";
import type { Ctx } from "./next.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

/** The terminal, injectable for tests. */
export interface Term {
  stdinTty: () => boolean;
  stdoutTty: () => boolean;
  ask: (q: string) => string | null;
}
const realTerm: Term = {
  stdinTty: () => Deno.stdin.isTerminal(),
  stdoutTty: () => Deno.stdout.isTerminal(),
  ask: (q) => prompt(q),
};

async function readConfig(home: string): Promise<Obj> {
  const f = join(home, "config.json");
  if (!(await fs.exists(f))) return { version: 1 };
  let d: unknown;
  try {
    d = JSON.parse(await fs.readText(f));
  } catch {
    throw new P.PolicyError("config.json is not valid JSON");
  }
  if (typeof d !== "object" || d === null || Array.isArray(d)) throw new P.PolicyError("config must be a JSON object");
  return d as Obj;
}

const shown = (name: string, v: boolean | string[]) =>
  name === "sso_providers" ? (v as string[]).join(", ") || "none" : v ? "on" : "off";

export async function cmdSettings(c: Ctx, rest: string[], flags: Record<string, string | true>, term: Term = realTerm) {
  const asJson = !!flags["--json"];
  try {
    if (rest[0] === "set") {
      const [, name, text] = rest;
      if (!name || text === undefined) {
        c.err("usage: keystand settings set <name> on|off   (sso_providers: set sso_providers google,github)");
        return 2;
      }
      const next = P.parseValue(name, text);
      const d = await readConfig(c.home);
      const cur = P.effective(d.policy)[0]; // the global value (projects can't loosen anyway)
      const n = name as P.Name;
      if (P.loosens(n, cur[n], next)) {
        if (asJson || !term.stdinTty() || !term.stdoutTty()) {
          c.err(
            `keystand: turning on ${name} needs you at a terminal (an agent can't loosen settings). ` +
              `Run it yourself: keystand settings set ${name} ${text}`,
          );
          return 2;
        }
        c.out(P.describe(n, next));
        if ((term.ask("Type yes to allow it:") ?? "").trim() !== "yes") {
          c.out("Not changed.");
          return 1;
        }
      }
      d.policy = { ...(d.policy ?? {}), [name]: next };
      await fs.writeAtomic0600(join(c.home, "config.json"), dumps(d, { indent: 2 }) + "\n");
      c.out(asJson ? JSON.stringify({ schema: P.SCHEMA, set: { [name]: next } }) : `${name} = ${shown(name, next)}`);
      return 0;
    }
    if (rest.length) {
      c.err("usage: keystand settings [--json] | settings set <name> <value>");
      return 2;
    }
    const proj = (await loadProject(await projectRoot(Deno.cwd()))).policy;
    const [vals, src] = P.effective((await readConfig(c.home)).policy, proj);
    if (asJson) {
      const settings = Object.fromEntries(P.NAMES.map((k) => [k, { value: vals[k], source: src[k] }]));
      c.out(JSON.stringify({ schema: P.SCHEMA, settings }, null, 2));
      return 0;
    }
    for (const k of P.NAMES) c.out(`${k.padEnd(14)} ${shown(k, vals[k]).padEnd(26)} ${src[k]}`);
    c.out(
      "\nChange one: keystand settings set <name> on|off   (sso_providers: set sso_providers google,github)\n" +
        "Turning something on needs you at a terminal; turning it off works anywhere. A project's .keystand.json can " +
        "only turn things off.",
    );
    return 0;
  } catch (e) {
    if (e instanceof P.PolicyError || e instanceof ConfigError) {
      c.err(`keystand: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
