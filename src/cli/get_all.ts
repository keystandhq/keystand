// `keystand get` with no site: every key this project needs. For a person at a terminal it is one screen: what the code
// needs, one question (only when something would be written to the project), one line per key, how to run the app.
// It is `init` and `up` underneath: the plan is init's, the fetching is up's. Without a terminal, with --json or with
// --dry-run it is exactly `up`, and it never sets a project up by itself.
// deno-lint-ignore-file no-explicit-any
import { projectFile } from "../core/compat.ts";
import * as fs from "../core/fs.ts";
import { projectRoot } from "../helper/flow.ts";
import { TITLES } from "../helper/onboard.ts";
import { enterForYes } from "./consent.ts";
import { cmdInit, cmdUp } from "./init.ts";
import type { Ctx } from "./next.ts";
import { realTerm, type Term } from "./settings.ts";
import { clean, paint, type Style, type Ui } from "./ui.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

export interface GetAllDeps {
  term: Term;
  init: typeof cmdInit;
  up: typeof cmdUp;
}

const real: GetAllDeps = { term: realTerm, init: cmdInit, up: cmdUp };

const sty = (ui: Ui | null | undefined, s: string, ...x: Style[]) => (ui ? paint(ui, s, ...x) : s);
const storeName = (s: string) => (s === "env" ? ".env" : s === "gh-secret" ? "GitHub Actions" : TITLES[s] ?? s);
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs.at(-1));

/** How a site writes its own name, where capitalising the id would get it wrong. Anything else: first letter up. */
const NAMES: Record<string, string> = {
  agentmail: "AgentMail",
  assemblyai: "AssemblyAI",
  deepseek: "DeepSeek",
  elevenlabs: "ElevenLabs",
  github: "GitHub",
  huggingface: "Hugging Face",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  posthog: "PostHog",
  weatherapi: "WeatherAPI",
};
function displayName(site: string): string {
  const id = clean(site);
  return NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** The lines of the question: each key with where the code reads it, then where the keys will go. */
export function planLines(ui: Ui | null, needed: Obj[], names: Map<string, string>): string[] {
  const w = Math.max(...needed.map((n) => (names.get(n.site) ?? n.site).length)) + 3;
  return [
    `Your code needs ${sty(ui, `${needed.length} ${needed.length === 1 ? "key" : "keys"}`, "bold")}`,
    "",
    ...needed.map((n) =>
      `   ${sty(ui, (names.get(n.site) ?? n.site).padEnd(w), "bold")}${sty(ui, clean(n.sources?.[0] ?? ""), "dim")}`
    ),
    "",
  ];
}

export function question(needed: Obj[], config: Obj): string {
  const stores = new Set<string>(config.stores ?? ["env"]);
  for (const e of Object.values(config.sites ?? {}) as Obj[]) for (const s of e.stores ?? []) stores.add(s);
  const where = list([...stores].map(storeName));
  return `Get ${needed.length === 1 ? "it" : "them"} and put ${needed.length === 1 ? "it" : "them"} in ${where}?`;
}

/** One line per key, then what to do. Yellow and red lines are the only ones that need reading. */
export function resultLines(ui: Ui | null, results: Obj[], names: Map<string, string>, run: string | null): string[] {
  const name = (r: Obj) => names.get(r.site) ?? clean(r.site);
  const w = Math.max(...results.map((r) => name(r).length)) + 3;
  const out: string[] = [];
  let ready = 0;
  // the same thing is in the way of every key (Keystand isn't running, say): say it once
  const all = results[0]?.human?.action;
  if (results.length > 1 && all && results.every((r) => r.status === "needs_human" && r.human?.action === all)) {
    return [
      sty(ui, `! ${clean(all)}`, "yellow"),
      "",
      `When that's sorted:  ${sty(ui, "keystand get", "cyan")}`,
    ];
  }
  for (const r of results) {
    if (r.status === "ok") {
      ready++;
      out.push(`${sty(ui, "✓", "green")} ${name(r)}`);
    } else if (r.status === "partial") {
      const why = (r.pending ?? []).map((p: Obj) => clean(p.fix || p.message || p.error || p.store)).join("; ");
      out.push(sty(ui, `! ${name(r).padEnd(w)}got it, but not saved everywhere: ${why}`, "yellow"));
    } else if (r.status === "needs_human") {
      out.push(sty(ui, `! ${name(r).padEnd(w)}${clean(r.human?.action ?? "needs you")}`, "yellow"));
    } else {
      out.push(sty(ui, `✗ ${name(r).padEnd(w)}${clean(r.error ?? "didn't work")}`, "red"));
    }
  }
  out.push("");
  if (ready === results.length) {
    out.push(
      run
        ? `${sty(ui, "All set.", "green", "bold")} Run your app:  ${sty(ui, run, "cyan")}`
        : sty(ui, "All set.", "green", "bold"),
    );
  } else if (results.some((r) => r.status === "partial")) {
    out.push(`To finish saving:  ${sty(ui, "keystand sync", "cyan")}`);
  } else {
    out.push(`${ready} of ${results.length} ready. When that's sorted:  ${sty(ui, "keystand get", "cyan")}`);
  }
  return out;
}

export async function cmdGetAll(c: Ctx, f: Flags, d: GetAllDeps = real): Promise<number> {
  const person = !f["--json"] && !f["--dry-run"] && d.term.stdinTty() && d.term.stdoutTty();
  const root = await projectRoot(Deno.cwd());
  fs.allow(root);
  const has = await fs.exists(await projectFile(root));
  if (!person) {
    if (has || f["--json"]) return await d.up(c, f);
    c.err("This project isn't set up for Keystand yet. Run keystand get in your own terminal, or name a site:");
    c.err("  keystand get <site>");
    return 2;
  }
  const ui = c.ui ?? null;

  // init's plan, without writing anything
  const said: string[] = [];
  const quiet: Ctx = { ...c, ui: null, uiErr: null, out: (s = "") => void said.push(s), err: (s) => void said.push(s) };
  await d.init(quiet, [], { "--json": true });
  let plan: Obj;
  try {
    plan = JSON.parse(said.find((s) => s.startsWith("{")) ?? "");
  } catch {
    c.err(sty(c.uiErr, `✗ ${clean(said.join(" ").replace(/^keystand: /, "")) || "Couldn't read this project"}`, "red"));
    return 1;
  }
  if (plan.status === "needs_human" || plan.op_vault?.pending) {
    c.out(sty(ui, "! This project needs a choice from you first", "yellow"));
    c.out(`  ${sty(ui, "keystand init", "cyan")}`);
    return 2;
  }
  const needed: Obj[] = plan.needed ?? [];
  if (!needed.length && !has) {
    c.out("Your code doesn't use any API keys Keystand knows yet.");
    c.out(`To get one by name:  ${sty(ui, "keystand get openai", "cyan")}`);
    return 0;
  }
  const names = new Map<string, string>();
  for (const n of needed) names.set(n.site, displayName(n.site));

  if (plan.write?.changes || plan.write?.gitignore === "missing") {
    if (needed.length) {
      for (const l of planLines(ui, needed, names)) c.out(l);
      c.out(sty(ui, question(needed, plan.config), "bold"));
    } else c.out(sty(ui, "Set this project up for Keystand?", "bold"));
    if (!enterForYes(d.term, "", ui)) {
      c.out("Nothing changed.");
      return 0;
    }
    c.out("");
    said.length = 0;
    const code = await d.init(quiet, [], { "--yes": true });
    if (code !== 0) {
      c.err(sty(c.uiErr, "✗ Couldn't set this project up. To see why:", "red"));
      c.err(`  ${sty(c.uiErr, "keystand init", "cyan")}`);
      return code;
    }
  }

  // up does the fetching and answers as JSON; we draw it
  let json = "", run: string | null = null;
  const collect: Ctx = {
    ...c,
    ui: null,
    uiErr: null,
    out: (s = "") => void (json += s),
    err: (s) => {
      const m = /run your app: (.+)$/.exec(s);
      if (m) run = m[1];
    },
  };
  c.out(sty(ui, "Getting your keys. If Chrome asks you to sign in, do, and it carries on.", "dim"));
  const code = await d.up(collect, { ...f, "--json": true });
  let results: Obj[];
  try {
    results = JSON.parse(json);
  } catch {
    c.err(sty(c.uiErr, "✗ Something went wrong getting the keys. To see why:", "red"));
    c.err(`  ${sty(c.uiErr, "keystand up", "cyan")}`);
    return code || 1;
  }
  for (const r of results) if (r.site && !names.has(r.site)) names.set(r.site, displayName(r.site));
  for (const l of resultLines(ui, results, names, run)) c.out(l);
  return code;
}
