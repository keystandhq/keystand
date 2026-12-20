// `keystand settings [--json] [--profile EMAIL]`, `keystand settings set <name> <value> [--profile EMAIL] [--json]`,
// `keystand settings set --all trusted-defaults [--profile EMAIL]` (several at once, one yes) and `keystand settings unset <name> --profile EMAIL|--all-profiles [--json]` (src/core/policy.ts;
// docs/agent-sign-in.md#settings). Same rules and output as `keystand-py settings` (kgstores/policy.py): any change
// that makes the effective policy of any Chrome profile (or of an unrouted job) looser needs a "yes": typed at a real
// terminal, or, with no terminal (or --json), the command's own --yes given by the user's agent after it explained the
// step (decided 2026-12-20: the checklist is printed first and config.json's `answers` says "agent"). --json alone,
// an env var or a project file never loosens anything; tightening works anywhere.
// --profile must name a profile Keystand knows (sites.json / profiles.json); --force-unknown-profile only at a TTY.
// Only the --profile flag picks a profile here (never KEYSTAND_PROFILE). Writes only ~/.keystand/config.json (0600).
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import { ConfigError, loadProject } from "../core/config.ts";
import { normalize as normalizeSites } from "../core/siteprofiles.ts";
import { projectRoot } from "../helper/flow.ts";
import * as P from "../core/policy.ts";
import { dropQueue } from "../core/telemetry.ts";
import { DEFAULT_PROFILE_RE } from "../core/defaultprofile.ts";
import { pwPairings, readBrowser } from "./browser.ts";
import type { Ctx } from "./next.ts";
import { detect, paint, type Ui } from "./ui.ts";
import { AGENT_SETUP_CHECKLIST, checklistLines } from "./consent.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
const CLI = "keystand";

/** The terminal, injectable for tests. */
export interface Term {
  stdinTty: () => boolean;
  stdoutTty: () => boolean;
  ask: (q: string) => string | null;
}
export const realTerm: Term = {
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

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readText(path));
  } catch {
    return null;
  }
}

/** The Chrome profiles Keystand knows: seen by the helper or in a site row (sites.json), or named in profiles.json
 * (what `keystand profiles` lists). Python kgstores.policy.known_profiles. */
export async function knownProfiles(home: string): Promise<string[]> {
  const d = normalizeSites(await readJson(join(home, "sites.json")));
  const names = [...Object.keys(d.profiles), ...Object.values(d.sites).flatMap((rows) => rows.map((r) => r.profile))];
  const m = await readJson(join(home, "profiles.json"));
  if (m && typeof m === "object" && !Array.isArray(m)) {
    for (const v of Object.values(m)) if (typeof v === "string") names.push(v);
  }
  return [...new Set(names.filter((n) => n && n !== "unknown"))].sort();
}

const shown = (name: string, v: P.Value) =>
  P.isEnum(name) ? String(v) : name === "sso_providers" ? (v as string[]).join(", ") || "none" : v ? "on" : "off";
const whoText = (w: string | null) => w ? `Chrome profile ${w}` : "every Chrome profile without its own value";

/** The yes-confirmation for loosened settings, grouped and numbered in plain words (P.plain), said once for whom,
 * then what stays the human's whatever they choose. `ui` null (not a terminal): the same text, no color. */
export function confirmLines(
  items: { name: P.Name; value: P.Value; who: (string | null)[] }[],
  ui: Ui | null,
): string[] {
  const b = (t: string) => ui ? paint(ui, t, "bold") : t, dim = (t: string) => ui ? paint(ui, t, "dim") : t;
  const width = ui?.width ?? 100;
  const whoKey = (who: (string | null)[]) => who.map(whoShort).join(", ");
  const byWho = new Map<string, typeof items>();
  for (const it of items) byWho.set(whoKey(it.who), [...(byWho.get(whoKey(it.who)) ?? []), it]);
  const L: string[] = [];
  const total = items.length;
  L.push("");
  L.push(b(total === 1 ? "You're allowing agents to do this:" : `You're allowing agents to do these ${total} things:`));
  let n = 0;
  const labelW = Math.min(36, Math.max(...items.map((it) => P.plain(it.name, it.value)[1].length)));
  for (const [who, its] of byWho) {
    if (byWho.size > 1 || who !== whoShort(null)) L.push(dim(`  for ${who}`));
    // what can delete things (revokes, delete clicks) first, under its own heading, never dimmed
    const groups = new Map<string, typeof its>();
    for (const it of its.filter((x) => DELETES.includes(x.name))) {
      groups.set(DELETES_HEAD, [...(groups.get(DELETES_HEAD) ?? []), it]);
    }
    for (const it of its.filter((x) => !DELETES.includes(x.name))) {
      const g = P.plain(it.name, it.value)[0];
      groups.set(g, [...(groups.get(g) ?? []), it]);
    }
    for (const [g, gs] of groups) {
      const loud = g === DELETES_HEAD, faint = loud ? (t: string) => t : dim;
      L.push("");
      L.push("  " + b(g));
      for (const it of gs) {
        const [, label, detail] = P.plain(it.name, it.value);
        n++;
        const head = `  ${String(n).padStart(total > 9 ? 3 : 2)}  ${
          (loud ? b : (t: string) => t)(label.padEnd(labelW))
        }  `;
        const headW = `  ${String(n).padStart(total > 9 ? 3 : 2)}  ${label.padEnd(labelW)}  `.length;
        if (headW + detail.length <= width) L.push(head + faint(detail));
        else {
          L.push(head.trimEnd());
          L.push(" ".repeat(total > 9 ? 7 : 6) + faint(detail));
        }
      }
    }
  }
  L.push("");
  if ([...byWho.keys()].includes(whoShort(null))) {
    L.push(dim("  Applies to every Chrome profile; a profile with its own setting keeps it."));
  }
  L.push(dim(`  Change any of them back later: ${CLI} settings`));
  L.push("");
  return L;
}
const whoShort = (w: string | null) => w ? `Chrome profile ${w}` : "every Chrome profile";
/** Settings whose loosening lets an agent delete keys on a site: shown first, under DELETES_HEAD, not dimmed. */
export const DELETES: readonly string[] = ["revoke_approval", "delete_click_approval"];
export const DELETES_HEAD = "These can delete keys, without asking you";

const LABEL_W = 28, VALUE_W = 28;

/** `keystand settings` (text): each setting under its plain group, in plain words (P.LABELS, P.plainValue), with the
 * raw name, value and source beside it, dimmed (what `settings set` takes). --json is unchanged. */
export function settingsLines(vals: Obj, src: Obj, ui: Ui | null): string[] {
  const b = (t: string) => ui ? paint(ui, t, "bold") : t, dim = (t: string) => ui ? paint(ui, t, "dim") : t;
  const L: string[] = [];
  const groups = [...new Set(P.NAMES.map((k) => P.LABELS[k][0]))];
  for (const g of groups) {
    L.push("", b(g));
    for (const k of P.NAMES.filter((n) => P.LABELS[n][0] === g)) {
      const raw = `${k} ${shown(k, vals[k])} · ${src[k]}`;
      L.push(`  ${P.LABELS[k][1].padEnd(LABEL_W)} ${P.plainValue(k, vals[k]).padEnd(VALUE_W)} ${dim(raw)}`);
    }
  }
  return L.slice(1); // no blank line before the first group
}

async function show(c: Ctx, asJson: boolean, profile: string | null) {
  const proj = (await loadProject(await projectRoot(Deno.cwd()))).policy;
  const d = await readConfig(c.home);
  const pp = P.checkProfiles(d.profilePolicy);
  const key = profile ? P.profileKey(Object.keys(pp), profile) : null;
  const [vals, src] = P.effective(d.policy, proj, key ? pp[key] : undefined);
  const overrides = Object.fromEntries(
    Object.keys(pp).sort().filter((p) => Object.keys(pp[p]).length).map((p) => [
      p,
      pp[p],
    ]),
  );
  const who = profile ? (key ?? profile) : null;
  const dp = typeof d.default_profile === "string" && DEFAULT_PROFILE_RE.test(d.default_profile)
    ? d.default_profile
    : null;
  if (asJson) {
    const settings: Obj = Object.fromEntries(P.NAMES.map((k) => [k, { value: vals[k], source: src[k] }]));
    settings.default_profile = { value: dp, source: dp ? "config" : "default" };
    settings.background_tabs = {
      value: d.background_tabs === true,
      source: typeof d.background_tabs === "boolean" ? "config" : "default",
    };
    c.out(JSON.stringify({ schema: P.SCHEMA, profile: who, settings, profiles: overrides }, null, 2));
    return 0;
  }
  if (who) c.out(`Chrome profile ${who}` + (key ? "" : " (no settings of its own: the global values apply)"));
  for (const l of settingsLines(vals, src, c.ui ?? null)) c.out(l);
  {
    const dim = (t: string) => c.ui ? paint(c.ui, t, "dim") : t;
    c.out("\n" + (c.ui ? paint(c.ui, "Which Chrome profile", "bold") : "Which Chrome profile"));
    c.out(
      `  ${"Default when none is named".padEnd(LABEL_W)} ${(dp ?? "none: ask which").padEnd(VALUE_W)} ${
        dim(`default_profile ${dp ?? "unset"} · ${dp ? "config" : "default"}`)
      }`,
    );
  }
  {
    const dim = (t: string) => c.ui ? paint(c.ui, t, "dim") : t;
    const on = d.background_tabs === true;
    c.out(
      `  ${"Playwright runs in background tabs".padEnd(LABEL_W)} ${(on ? "on" : "off").padEnd(VALUE_W)} ${
        dim(`background_tabs ${on ? "on" : "off"} · ${typeof d.background_tabs === "boolean" ? "config" : "default"}`)
      }`,
    );
  }
  if (!profile && Object.keys(overrides).length) {
    const dim = (t: string) => c.ui ? paint(c.ui, t, "dim") : t;
    c.out("\nPer Chrome profile (these replace the values above for jobs in that profile):");
    for (const [p, v] of Object.entries(overrides)) {
      c.out(`  ${p}`);
      for (const k of P.NAMES) {
        if (!(k in v)) continue;
        const x = (v as Obj)[k];
        c.out(
          `    ${P.LABELS[k][1].padEnd(LABEL_W)} ${P.plainValue(k, x).padEnd(VALUE_W)} ${dim(`${k} ${shown(k, x)}`)}`,
        );
      }
    }
  }
  c.out(
    `\nChange one: ${CLI} settings set <name> <value> [--profile EMAIL]   (on|off; sso_providers google,github; ` +
      "mint_approval popup|terminal|trusted; ...)\n" +
      `Trust agents in one go: ${CLI} settings set --all trusted-defaults\n` +
      `Pick the Chrome profile agents use when they name none: ${CLI} settings set default_profile <email>  (unset default_profile to clear)\n` +
      `Remove a profile's own value: ${CLI} settings unset <name> --profile EMAIL (or --all-profiles)\n` +
      "Loosening a setting needs you at a terminal; tightening works anywhere. A project's .keystand.json can " +
      "only tighten. Never settings: CAPTCHAs, passwords, payment, and an agent seeing a key.",
  );
  return 0;
}

/** --profile EMAIL -> the known spelling, or [exit code, message]. */
async function profileForChange(
  home: string,
  d: Obj,
  want: string,
  force: boolean,
  tty: boolean,
): Promise<string | [number, string]> {
  const known = [...new Set([...await knownProfiles(home), ...Object.keys(P.checkProfiles(d.profilePolicy))])].sort();
  const k = P.profileKey(known, want);
  if (k) return k;
  if (!force) {
    return [
      1,
      `unknown Chrome profile '${want}' (known: ${known.join(", ") || "none yet"}; see \`${CLI} profiles\`). ` +
      "A human at a terminal can add --force-unknown-profile.",
    ];
  }
  if (!tty) return [2, "--force-unknown-profile needs you at a terminal"];
  if (!P.EMAIL_RE.test(want)) return [1, `'${want}' doesn't look like a Chrome profile email`];
  return want;
}

interface Change {
  name: string | string[]; // one setting, or a preset's (one yes covers all of them)
  profile: string | null;
  force: boolean;
  asJson: boolean;
  again: string;
  /** the person at this terminal already answered the question that says what this allows (setup's 1/2/3) */
  confirmed?: boolean;
  /** --yes on the command line with no terminal (or --json): the user's agent answers for them (2026-12-20) */
  yes?: boolean;
  /** setup --yes printed the checklist already */
  checklistShown?: boolean;
  after: (d: Obj, key: string | null) => Obj | null;
  /** extra: what --json adds when the agent answered ({answered_by, checklist}) */
  done: (key: string | null, extra: Obj) => void | Promise<void>;
}

/** The answers an agent gave for the user with --yes (newest last, at most 20): when, which command, "agent". Never a
 * value a setting can't hold, never anything secret. A terminal yes adds nothing here (as before). */
export const MAX_ANSWERS = 20;
export function noteAgentAnswer(d: Obj, what: string, now = new Date()): Obj {
  const prev = Array.isArray(d.answers) ? d.answers.filter((a: unknown) => a && typeof a === "object") : [];
  d.answers = [...prev, { at: now.toISOString(), what: what.slice(0, 200), answered_by: "agent" }].slice(-MAX_ANSWERS);
  return d;
}

/** A refused loosening with no terminal: the checklist and the exact command (--json: as data on stdout). */
function sayAgentWay(c: Ctx, asJson: boolean, again: string): void {
  const next = `${CLI} ${again} --yes`;
  if (asJson) {
    c.out(JSON.stringify({ schema: P.SCHEMA, changed: false, next, checklist: [...AGENT_SETUP_CHECKLIST] }));
  } else {
    for (const l of checklistLines()) c.out(l);
    c.out(`Next: ${next}   (only after explaining it; or ${CLI} ${again} at a terminal)`);
  }
}

async function change(c: Ctx, term: Term, ch: Change): Promise<number> {
  const names = Array.isArray(ch.name) ? ch.name : [ch.name];
  for (const n of names) {
    if (!(P.NAMES as readonly string[]).includes(n)) {
      throw new P.PolicyError(`unknown setting '${n}' (known: ${P.NAMES.join(", ")})`);
    }
  }
  const tty = term.stdinTty() && term.stdoutTty();
  const d = await readConfig(c.home);
  P.check(d.policy, "config.json policy");
  P.checkProfiles(d.profilePolicy);
  let key: string | null = null;
  if (ch.profile) {
    const r = await profileForChange(c.home, d, ch.profile, ch.force, tty && !ch.asJson);
    if (Array.isArray(r)) {
      c.err(`keystand: ${r[1]}`);
      return r[0];
    }
    key = r;
  }
  const made = ch.after(structuredClone(d), key);
  if (made === null) return 0;
  let after: Obj = made;
  let extra: Obj = {};
  const loose = names.map((n) => [n as P.Name, P.loosenedFor(d, after, n as P.Name)] as const)
    .filter(([, who]) => who.length);
  if (loose.length) {
    if ((ch.asJson || !tty) && ch.yes === true) {
      // the user's agent answers for them: the checklist first, then the change, recorded as answered by the agent
      if (!ch.checklistShown && !ch.asJson) { for (const l of checklistLines()) c.out(l); }
      after = noteAgentAnswer(after, ch.again);
      extra = { answered_by: "agent", checklist: [...AGENT_SETUP_CHECKLIST] };
    } else if (ch.asJson || !tty) {
      const who = loose[0][1];
      const forWho = who.length === 1 && who[0] === null ? "" : " for " + who.map(whoText).join(", ");
      const what = loose.length === 1 ? loose[0][0] : loose.map(([n]) => n).join(", ");
      c.err(
        `keystand: turning on ${what}${forWho} needs you at a terminal (a typed yes), or --yes from your agent after ` +
          `it explained what this allows; --json alone, an env var or a project file never loosens it`,
      );
      sayAgentWay(c, ch.asJson, ch.again);
      return 2;
    } else if (!ch.confirmed) {
      const pa = P.checkProfiles(after.profilePolicy);
      const items = loose.map(([n, who]) => {
        const w = who[0];
        return { name: n, value: P.effective(after.policy, undefined, w ? pa[w] : undefined)[0][n], who };
      });
      for (const l of confirmLines(items, detect("stdout"))) c.out(l);
      const q = items.length === 1 ? "Type yes to allow it:" : `Type yes to allow these ${items.length}:`;
      if ((term.ask(q) ?? "").trim() !== "yes") {
        c.out("Not changed.");
        return 1;
      }
    }
  }
  await fs.writeAtomic0600(join(c.home, "config.json"), dumps(after, { indent: 2 }) + "\n");
  await ch.done(key, extra);
  return 0;
}

/** What `keystand setup` offers as "how much can your agent do on its own?". */
/** The one yes in `keystand setup` (decided 2026-12-18): Keystand does the sign-up clicking for you. Written with every
 * answer below; hard limits (passwords, CAPTCHAs, payment, phone codes, passkeys) are not settings and stay. */
export const SETUP_YES: Partial<P.Policy> = {
  sign_in: true,
  sign_up: true,
  accept_terms: true,
  email_codes: true,
  magic_links: true,
};
export const AUTONOMY: Record<"1" | "2" | "3", Partial<P.Policy>> = {
  "1": { ...SETUP_YES, ...P.PRESETS["trusted-defaults"] },
  "2": {
    ...SETUP_YES,
    mint_approval: "trusted",
    revoke_approval: "popup",
    delete_click_approval: "popup",
  },
  "3": {
    ...SETUP_YES,
    mint_approval: "popup",
    revoke_approval: "popup",
    delete_click_approval: "popup",
  },
};

/** Save setup's answer. The numbered question is the confirmation, so there is no second "type yes". At a terminal it
 * is typed; `setup --yes` (no terminal) is the user's agent answering for them after the checklist (`agent`). */
export function setAutonomy(
  c: Ctx,
  term: Term,
  choice: "1" | "2" | "3",
  agent: { yes: boolean; asJson: boolean } | null = null,
): Promise<number> {
  const vals = AUTONOMY[choice];
  return change(c, term, {
    name: Object.keys(vals),
    profile: null,
    force: false,
    asJson: agent?.asJson ?? false,
    again: agent ? `setup --autonomy ${choice}` : "setup",
    confirmed: true,
    ...(agent ? { yes: agent.yes, checklistShown: true } : {}),
    after: (d) => {
      d.policy = { ...(d.policy ?? {}), ...vals };
      return d;
    },
    done: () => {},
  });
}

/** `settings set background_tabs on|off` / `settings unset background_tabs`. How a Playwright run shows itself, not an
 * approval: it works anywhere. Per machine. */
async function cmdBackgroundTabs(c: Ctx, rest: string[], asJson: boolean, profile: string | null): Promise<number> {
  const set = rest[0] === "set";
  if (profile) {
    c.err("keystand: background_tabs is per machine, not per Chrome profile: drop --profile");
    return 2;
  }
  if (rest.length !== (set ? 3 : 2) || (set && rest[2] !== "on" && rest[2] !== "off")) {
    c.err("keystand: usage: settings set background_tabs on|off");
    return 2;
  }
  const next = { ...await readConfig(c.home) };
  if (set) next.background_tabs = rest[2] === "on";
  else delete next.background_tabs;
  await fs.writeAtomic0600(join(c.home, "config.json"), dumps(next, { indent: 2 }) + "\n");
  const on = next.background_tabs === true;
  c.out(
    asJson
      ? JSON.stringify({ schema: P.SCHEMA, set: { background_tabs: on } })
      : on
      ? "background_tabs = on (Playwright runs work in background tabs: slower, and more steps fail)"
      : "background_tabs = off (Playwright runs work in the foreground)",
  );
  return 0;
}

/** The Chrome profile spellings Keystand knows: sites/profiles files, per-profile settings, Playwright pairings. */
async function knownForDefault(home: string, d: Obj): Promise<string[]> {
  const pw = pwPairings(await readBrowser(home)).flatMap((p) => [p.profile, ...(p.account ? [p.account] : [])]);
  return [
    ...new Set([...await knownProfiles(home), ...Object.keys(P.checkProfiles(d.profilePolicy)), ...pw]),
  ].sort();
}

/** `settings set default_profile <email|folder>` / `settings unset default_profile`. Choosing which connected profile
 * runs a command that names none is not an approval, but it decides which logged-in account an unattended agent acts
 * in, so SETTING (or changing) it needs a human at a terminal typing yes, like a loosening; clearing it (back to
 * "ask which") works anywhere. It is a per-machine value: no --profile, no project file, no env var. */
async function cmdDefaultProfile(
  c: Ctx,
  term: Term,
  rest: string[],
  o: { asJson: boolean; profile: string | null; force: boolean; yes: boolean },
): Promise<number> {
  const set = rest[0] === "set";
  if (o.profile) {
    c.err("keystand: default_profile is per machine, not per Chrome profile: drop --profile");
    return 2;
  }
  if (rest.length !== (set ? 3 : 2)) {
    c.err("keystand: usage: settings set default_profile <email or folder> | settings unset default_profile");
    return 2;
  }
  const d = await readConfig(c.home);
  const before = typeof d.default_profile === "string" ? d.default_profile : null;
  let extra: Obj = {};
  const say = (v: string | null) =>
    c.out(
      o.asJson
        ? JSON.stringify({ schema: P.SCHEMA, set: { default_profile: v }, ...extra })
        : v
        ? `default_profile = ${v}`
        : "default_profile removed: a command that names no profile and finds several connected asks which",
    );
  const save = async (v: string | null) => {
    const next = extra.answered_by ? noteAgentAnswer({ ...d }, `settings set default_profile ${v}`) : { ...d };
    if (v) next.default_profile = v;
    else delete next.default_profile;
    await fs.writeAtomic0600(join(c.home, "config.json"), dumps(next, { indent: 2 }) + "\n");
    say(v);
    return 0;
  };
  if (!set) {
    if (!before) {
      c.out(
        o.asJson
          ? JSON.stringify({ schema: P.SCHEMA, set: { default_profile: null } })
          : "Nothing to do: no default_profile.",
      );
      return 0;
    }
    return await save(null);
  }
  const want = rest[2];
  if (!DEFAULT_PROFILE_RE.test(want)) {
    c.err('keystand: default_profile is a Chrome profile: the email signed in to it, or its folder ("Profile 2")');
    return 2;
  }
  const tty = term.stdinTty() && term.stdoutTty() && !o.asJson;
  const known = await knownForDefault(c.home, d);
  const k = P.profileKey(known, want);
  if (!k && !o.force) {
    c.err(
      `keystand: unknown Chrome profile '${want}' (known: ${
        known.join(", ") || "none yet"
      }; see \`${CLI} profiles\`). ` +
        "A human at a terminal can add --force-unknown-profile.",
    );
    return 1;
  }
  if (!k && !tty) {
    c.err("keystand: --force-unknown-profile needs you at a terminal");
    return 2;
  }
  const value = k ?? want;
  if (value === before) {
    say(value);
    return 0;
  }
  if (!tty && o.yes) { // the user's agent answers for them (2026-12-20): the checklist first, recorded as the agent's
    if (!o.asJson) {
      for (const l of checklistLines()) c.out(l);
      c.out(`Commands that name no Chrome profile will run in ${value} whenever several are connected.`);
    }
    extra = { answered_by: "agent", checklist: [...AGENT_SETUP_CHECKLIST] };
    return await save(value);
  }
  if (!tty) {
    c.err(
      `keystand: choosing the default Chrome profile needs you at a terminal (agents would act in that account), ` +
        `or --yes from your agent after it explained it`,
    );
    sayAgentWay(c, o.asJson, `settings set default_profile ${value}`);
    return 2;
  }
  c.out("");
  c.out(`Commands that name no Chrome profile will run in ${value} whenever several are connected.`);
  c.out("An explicit --profile still wins. Which approvals apply is unchanged.");
  if ((term.ask("Type yes to make it the default:") ?? "").trim() !== "yes") {
    c.out("Not changed.");
    return 1;
  }
  return await save(value);
}

export async function cmdSettings(c: Ctx, rest: string[], flags: Record<string, string | true>, term: Term = realTerm) {
  const asJson = !!flags["--json"];
  const profile = typeof flags["--profile"] === "string" ? flags["--profile"] as string : null;
  const force = !!flags["--force-unknown-profile"];
  const yes = flags["--yes"] === true; // only the command line's own --yes: never an env var or a project file
  try {
    if (rest[0] === "set" && flags["--all"] !== undefined) { // `settings set --all trusted-defaults`
      const preset = typeof flags["--all"] === "string" ? flags["--all"] as string : rest[1];
      if (!preset || rest.length > (typeof flags["--all"] === "string" ? 1 : 2)) {
        c.err("keystand: usage: settings set --all trusted-defaults (or trusted) [--profile EMAIL]");
        return 2;
      }
      const vals = P.PRESETS[preset];
      if (!vals) {
        c.err(`keystand: unknown preset '${preset}' (known: ${Object.keys(P.PRESETS).join(", ")})`);
        return 1;
      }
      return await change(c, term, {
        name: Object.keys(vals),
        profile,
        force,
        asJson,
        again: `settings set --all ${preset}` + (profile ? ` --profile ${profile}` : ""),
        yes,
        after: (d, key) => {
          if (key) {
            const pp = { ...(d.profilePolicy ?? {}) };
            pp[key] = { ...(pp[key] ?? {}), ...vals };
            d.profilePolicy = pp;
          } else d.policy = { ...(d.policy ?? {}), ...vals };
          return d;
        },
        done: (key, extra) =>
          c.out(
            asJson
              ? JSON.stringify({ schema: P.SCHEMA, profile: key, set: vals, ...extra })
              : `${preset}: ` + Object.entries(vals).map(([k, v]) => `${k} = ${shown(k, v as P.Value)}`).join(", ") +
                (key ? ` for Chrome profile ${key}` : ""),
          ),
      });
    }
    if ((rest[0] === "set" || rest[0] === "unset") && rest[1] === "default_profile") {
      return await cmdDefaultProfile(c, term, rest, { asJson, profile, force, yes });
    }
    if ((rest[0] === "set" || rest[0] === "unset") && rest[1] === "background_tabs") {
      return await cmdBackgroundTabs(c, rest, asJson, profile);
    }
    if (rest[0] === "set") {
      const [, name, text] = rest;
      if (!name || text === undefined) {
        c.err(
          "usage: keystand settings set <name> <value> [--profile EMAIL] | settings set --all trusted-defaults",
        );
        return 2;
      }
      const next = P.parseValue(name, text);
      if (P.isMachine(name) && profile) {
        c.err(`keystand: ${name} is per machine, not per Chrome profile: drop --profile`);
        return 2;
      }
      return await change(c, term, {
        name,
        profile,
        force,
        asJson,
        again: `settings set ${name} ${text}` + (profile ? ` --profile ${profile}` : ""),
        yes,
        after: (d, key) => {
          if (key) {
            const pp = { ...(d.profilePolicy ?? {}) };
            pp[key] = { ...(pp[key] ?? {}), [name]: next };
            d.profilePolicy = pp;
          } else d.policy = { ...(d.policy ?? {}), [name]: next };
          return d;
        },
        done: async (key, extra) => {
          if (name === "anonymous_telemetry" && next === false) await dropQueue(c.home); // nothing queued is sent
          c.out(
            asJson
              ? JSON.stringify({ schema: P.SCHEMA, profile: key, set: { [name]: next }, ...extra })
              : `${name} = ${shown(name, next)}` + (key ? ` for Chrome profile ${key}` : ""),
          );
        },
      });
    }
    if (rest[0] === "unset") {
      const name = rest[1];
      const all = !!flags["--all-profiles"];
      if (!name || rest.length > 2 || !!profile === all) {
        c.err("keystand: usage: settings unset <name> --profile EMAIL | --all-profiles");
        return 2;
      }
      const removed: string[] = [];
      return await change(c, term, {
        name,
        profile,
        force,
        asJson,
        again: `settings unset ${name} ` + (profile ? `--profile ${profile}` : "--all-profiles"),
        yes,
        after: (d, key) => {
          const pp: Obj = Object.fromEntries(
            Object.entries(d.profilePolicy ?? {}).map(([p, v]) => [p, { ...(v as Obj ?? {}) }]),
          );
          for (const p of key ? [key] : Object.keys(pp)) {
            if (pp[p] && name in pp[p]) {
              delete pp[p][name];
              removed.push(p);
              if (!Object.keys(pp[p]).length) delete pp[p];
            }
          }
          if (!removed.length) {
            const msg = all ? `no profile has its own ${name}` : `Chrome profile ${key} has no ${name} of its own`;
            c.out(asJson ? JSON.stringify({ schema: P.SCHEMA, unset: name, profiles: [] }) : `Nothing to do: ${msg}.`);
            return null;
          }
          if (Object.keys(pp).length) d.profilePolicy = pp;
          else delete d.profilePolicy;
          return d;
        },
        done: (_key, extra) =>
          c.out(
            asJson
              ? JSON.stringify({ schema: P.SCHEMA, unset: name, profiles: removed, ...extra })
              : `${name}: removed the own value of ${removed.join(", ")} (the global value applies)`,
          ),
      });
    }
    if (rest.length) {
      c.err(
        "usage: keystand settings [--json] [--profile EMAIL] | settings set <name> <value> | settings unset <name>",
      );
      return 2;
    }
    return await show(c, asJson, profile);
  } catch (e) {
    if (e instanceof P.PolicyError || e instanceof ConfigError) {
      c.err(`keystand: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
