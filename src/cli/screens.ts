// What a person sees at a terminal (src/cli/ui.ts has the primitives): each screen says what happened, why it matters
// and what to type next. Pure: every function returns lines that fit ui.width. Pipes, --json and agents never come
// here; they get the plain text the commands always printed. Nothing here shows more of a key than that text does.
import { agentText } from "../core/injection.ts";
import * as facts from "../core/facts.ts";
import * as ledger from "../core/ledger.ts";
import * as perms from "../core/perms.ts";
import * as sites from "../core/siteprofiles.ts";
import { clean, command, paint, pairs, type Style, table, type Ui, wrap } from "./ui.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

export const OK = "✓", BAD = "✗", WARN = "!", DOT = "·";
type Mark = "ok" | "warn" | "fail" | "off";
const MARKS: Record<Mark, [string, Style]> = {
  ok: [OK, "green"],
  warn: [WARN, "yellow"],
  fail: [BAD, "red"],
  off: [DOT, "dim"],
};
const mark = (ui: Ui, m: Mark) => paint(ui, MARKS[m][0], MARKS[m][1]);

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const head = (ui: Ui, title: string, note = "") =>
  wrap(ui, title + (note ? `  ${note}` : ""), { style: ["bold"], rest: "  " });
/** "Next:" and the command under it. */
const next = (ui: Ui, why: string, cmd: string) => [...wrap(ui, why), ...command(ui, cmd, 2)];
/** An arrow line: what to do about the line above. */
const fix = (ui: Ui, text: string, indent = 4) => wrap(ui, text, { first: " ".repeat(indent) + "→ " });

/** The one thing to know about who can read a key; the start screen and doctor say it in the same words. */
export const SAFETY = "Keystand never shows a key to an agent. A .env file can still be read by anything with access " +
  "to your files, so a vault is safer.";

// ---------------------------------------------------------------- bare `keystand`, help
// The logo (o>>) and the name in half-block letters. A terminal too narrow for it gets the one-line logo.
const MARK = [" ▄▀▀▀▄  ▀▄  ▀▄ ", " █   █    █   █", " ▀▄▄▄▀  ▄▀  ▄▀ "];
const WORD = ["█▄▀ █▀▀ █▄█ █▀ ▀█▀ ▄▀█ █▄ █ █▀▄", "█ █ ██▄  █  ▄█  █  █▀█ █ ▀█ █▄▀"];
const banner = (ui: Ui, version: string): string[] => {
  if (ui.width < 54) {
    return [
      `${paint(ui, "o>>", "blue", "bold")}  ${paint(ui, "keystand", "bold")} ${paint(ui, clean(version), "dim")}`,
      ...wrap(ui, "Get your keys in one tap.", { first: "     " }),
    ];
  }
  const right = [
    paint(ui, WORD[0], "bold"),
    paint(ui, WORD[1], "bold"),
    paint(ui, `Get your keys in one tap.  ${clean(version)}`, "dim"),
  ];
  return MARK.map((m, i) => ` ${paint(ui, m, "blue", "bold")}   ${right[i]}`);
};
/** A section title with a rule running to the edge (at most 64 columns). */
const rule = (ui: Ui, title: string): string => {
  const room = Math.min(ui.width, 64) - title.length - 4;
  return room < 2
    ? paint(ui, title, "bold")
    : `${paint(ui, "──", "dim")} ${paint(ui, title, "bold")} ${paint(ui, "─".repeat(room), "dim")}`;
};

export function home(ui: Ui, version: string, uses: "keystand" | "playwright" | null = null): string[] {
  const section = (title: string, rows: [string, string][]) => [
    "",
    rule(ui, title),
    ...pairs(ui, rows, 2, ["blue"]),
  ];
  return [
    "",
    ...banner(ui, version),
    "",
    ...wrap(ui, "Gets an API key from a website in your Chrome and puts it where your app reads it."),
    ...wrap(ui, "You need Chrome, signed in to the sites you want keys from."),
    "",
    ...wrap(ui, SAFETY),
    ...section("First time", [
      ["keystand setup", "once on this computer"],
      ...(uses === "keystand"
        ? [["keystand pair <code>", "connect your Chrome"]] as [string, string][]
        : uses === "playwright"
        ? [["keystand pair playwright", "connect your Chrome"]] as [string, string][]
        : [
          [
            "keystand pair <code>",
            "connect Chrome: the Keystand extension (recommended), the 6-digit code in its popup",
          ],
          ...(Deno.build.os === "darwin" || Deno.build.os === "windows"
            ? [["keystand pair playwright", "or the Playwright Extension"]] as [string, string][]
            : []),
        ] as [string, string][]),
      ["keystand tour", "get a real free key and try it; asks before creating one (unless you turned asking off)"],
      ["keystand doctor", "is everything working?"],
    ]),
    ...section("Get a key", [
      ["keystand get <site>", "reuse one, or make one"],
      ["keystand get openai", "for example"],
      ["keystand plan <site>", "what needs you first"],
      ["keystand add <site>", "a key you already have"],
    ]),
    ...section("Your keys", [
      ["keystand list", "every key Keystand knows"],
      ["keystand check", "do they still work?"],
      ["keystand rotate <id>", "swap for a new key"],
      ["keystand revoke <id>", "delete on the site too"],
      ["keystand sync", "finish pending copies"],
    ]),
    ...section("Set up", [
      ["keystand settings", "what agents may do"],
      ["keystand start", "if it says it isn't running"],
      ["keystand stores", "where keys can go"],
      ["keystand profiles", "your Chrome profiles"],
    ]),
    "",
    ...pairs(
      ui,
      [["keystand help <command>", "one command"], ["keystand help --all", "every command"]],
      0,
      ["blue"],
    ),
    ...wrap(ui, "If you are an AI agent, start with `keystand about --json`", { style: ["dim"] }),
  ];
}

export interface HelpRef {
  summary: string;
  about?: string;
  humanOnly?: string;
  subs?: [string, string][];
  flags?: [string, string][];
  examples: [string, string?][];
  exit?: [string, string][];
  related: string[];
}

const markdown = (s: string) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1");
const unticked = (rows: [string, string][]) => rows.map(([k, v]) => [k, markdown(v)] as [string, string]);

export function commandHelp(ui: Ui, cmd: string, r: HelpRef): string[] {
  const L = [
    "",
    `${paint(ui, "o>>", "blue", "bold")}  ${paint(ui, `keystand ${cmd}`, "bold")}`,
    ...wrap(ui, markdown(r.summary), { first: "  " }),
  ];
  if (r.about) L.push("", ...wrap(ui, markdown(r.about), { first: "  " }));
  if (r.humanOnly) L.push("", ...wrap(ui, `People only: ${markdown(r.humanOnly)}`, { first: "  " }));
  const block = (title: string, lines: string[]) => L.push("", rule(ui, title), ...lines);
  if (r.subs?.length) block("Commands", pairs(ui, unticked(r.subs), 2, ["blue"]));
  if (r.flags?.length) block("Arguments and flags", pairs(ui, unticked(r.flags), 2, ["blue"]));
  if (r.examples.length) {
    block(
      "Examples",
      r.examples.flatMap(([c, note]) => [
        ...command(ui, c, 2),
        ...(note ? wrap(ui, note, { first: "      ", style: ["dim"] }) : []),
      ]),
    );
  }
  if (r.exit?.length) block("Exit codes", pairs(ui, unticked(r.exit), 2));
  if (r.related.length) block("See also", r.related.flatMap((x) => command(ui, `keystand help ${x}`, 2)));
  return L;
}

export function helpIndex(ui: Ui, rows: [string, string][]): string[] {
  return [
    "",
    ...banner(ui, ""),
    "",
    ...head(ui, "Every command", "(details: keystand help <command>)"),
    "",
    ...pairs(ui, unticked(rows), 2, ["blue"]),
  ];
}

export function unknownCommand(ui: Ui, typed: string): string[] {
  return [
    ...wrap(ui, `keystand has no command '${typed}'.`, { first: `${mark(ui, "fail")} ` }),
    "",
    ...next(ui, "See what there is:", "keystand help"),
  ];
}

// ---------------------------------------------------------------- list
const STATUS: Record<string, Mark> = {
  active: "ok",
  pending: "warn",
  invalid: "fail",
  revoked: "off",
  retiring: "off",
  elsewhere: "off",
};
/** A rotation that stopped part way (`keystand rotate --resume`). */
const STOPPED = ["minting", "writing", "replacing", "creating", "create-failed"];

export interface VaultView {
  rows: Obj[] | null;
  titles: Record<string, string>;
}

const listed = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** Everything about one key that waits for a person, each with the command that deals with it. */
function needs(e: Obj, named: (store: string) => string, today?: Date): { what: string; cmd: string }[] {
  const out: { what: string; cmd: string }[] = [];
  const add = (what: string, cmd: string) => out.push({ what: `${e.id} (${e.site}): ${what}`, cmd });
  if (e.status === "pending") {
    add(
      "making this key was cut off, so the site may have a key Keystand never saved. Delete it on the site's keys " +
        "page, then run",
      `keystand forget ${e.id}`,
    );
    return out;
  }
  const [exp, soon] = ledger.expiryNote(e, today);
  const live = e.status === "active";
  if (STOPPED.includes(e.rotation?.state)) {
    add("replacing this key stopped part way", `keystand rotate --resume ${e.id}`);
  } else if (e.status === "retiring") {
    const until = Date.parse(e.rotation?.graceUntil ?? "");
    if (until <= (today?.getTime() ?? Date.now())) {
      add("this replaced key is due to be revoked", `keystand rotate --finish ${e.id}`);
    }
  } else if (e.status === "invalid" || (live && e.validity === "invalid")) {
    add("the site rejects this key; make a new one", `keystand get ${e.site} --new`);
  } else if (live && soon) {
    add(exp === "EXPIRED" ? "this key has expired" : `this key ${exp}`, `keystand rotate ${e.id}`);
  }
  const of = (op: string) =>
    (e.pending ?? []).filter((x: Obj) => (x.op ?? "store") === op).map((x: Obj) => named(x.store));
  const save = of("store"), drop = of("delete"), notes = of("facts");
  if (save.length) {
    const here = (e.pending ?? []).some((x: Obj) => x.store === "env") ? " (in that project's folder)" : "";
    add(`not saved in ${listed(save)} yet, so it isn't there for your apps${here}`, "keystand sync");
  }
  if (drop.length) add(`an old copy is still in ${listed(drop)}`, "keystand sync");
  if (notes.length) add(`Keystand's notes about it in ${listed(notes)} are out of date`, "keystand sync");
  return out;
}

export function list(ui: Ui, entries: Obj[], filtered: boolean, vault: VaultView | null, today?: Date): string[] {
  const vrows = vault?.rows ?? [];
  const named = (store: string) => clean(vault?.titles[store] ?? store);
  if (!entries.length && !vrows.length) {
    if (filtered) return [...wrap(ui, "No keys match that filter."), ...next(ui, "See them all:", "keystand list")];
    return [
      ...wrap(ui, "No keys yet. Keystand lists each key it gets or you add."),
      "",
      ...next(ui, "Get your first one:", "keystand tour"),
      ...next(ui, "Or for a site you use:", "keystand get <site>"),
    ];
  }
  const bySite = new Map<string, Obj[]>();
  for (const e of entries) {
    const s = String(e.site ?? "?");
    bySite.set(s, [...(bySite.get(s) ?? []), e]);
  }
  const kept = entries.filter((e) => e.status !== "revoked");
  const gone = entries.length - kept.length;
  const count = `${plural(kept.length, "key")} on ${plural(new Set(kept.map((e) => e.site)).size, "site")}` +
    (gone ? `, plus ${gone} revoked` : "");
  const L = head(ui, "Your keys", `(${count})`);
  L.push(...wrap(ui, `${OK} ok, ${WARN} needs you, ${BAD} not working, ${DOT} revoked or unused`, { style: ["dim"] }));
  const todo: { what: string; cmd: string }[] = [];
  for (const [site, rows] of bySite) {
    L.push("", ...wrap(ui, site, { style: ["bold"] }));
    for (const e of rows) {
      const [exp, soon] = ledger.expiryNote(e, today);
      const live = e.status === "active";
      const wants = needs(e, named, today);
      todo.push(...wants);
      const dead = e.status === "invalid" || (live && (e.validity === "invalid" || exp === "EXPIRED"));
      const m: Mark = dead ? "fail" : wants.length ? "warn" : STATUS[e.status] ?? "warn";
      const name = clean(e.label || "(no label)");
      const state = live ? "" : `  [${e.status ?? "?"}]`;
      L.push(
        ...wrap(ui, `${name}${state}`, { first: `${mark(ui, m)} ${paint(ui, clean(e.id), "blue")}  `, rest: "  " }),
      );
      const sub = (text: string, style: Style[] = []) => L.push(...wrap(ui, text, { first: "    ", style }));
      if (e.siteLabel && e.siteLabel !== e.label) sub(`on site: ${agentText(e.siteLabel, 80)}`);
      sub([e.hint || "-", e.account || "-"].join(` ${DOT} `));
      if (e.profile && e.profile !== e.account) sub(`chrome: ${e.profile}`);
      const where = (e.pointers ?? []).map((p: Obj) => named(p.store)).join(", ");
      const made = e.createdAt ? `; made ${String(e.createdAt).slice(0, 10)}` : ""; // the full time: --json
      sub((where ? `saved in ${where}` : "not saved anywhere") + made, ["dim"]);
      if (perms.known(e)) sub(`perms: ${perms.describe(e)}`, ["dim"]);
      const tags = ledger.historyText(ledger.tagsOf(e));
      if (tags) sub(tags, ["dim"]);
      const origin = ledger.originOf(e, vault?.titles ?? {});
      if (origin) sub(origin, ["dim"]);
      if (e.validity) sub(`last check: ${e.validity} ${String(e.checkedAt || "").slice(0, 10)}`, ["dim"]);
      if (e.revokeUnsupported) sub(`cannot be revoked here: ${agentText(e.revokeUnsupported, 200)}`, ["dim"]);
      const pend = (e.pending ?? []).map((x: Obj) => named(x.store)).join(", ");
      if (pend) sub(`${WARN} waiting on: ${pend}`, ["yellow"]);
      if (exp) sub(`${soon ? WARN + " " : ""}${exp} (${e.validUntil})`, soon ? ["yellow"] : ["dim"]);
    }
  }
  if (vrows.length) {
    L.push("", ...head(ui, "In your vaults, not tracked on this computer"));
    for (const v of vrows) {
      L.push(
        ...wrap(ui, `${v.site}  ${v.label || "(no label)"}  [${v.state || "?"}]`, {
          first: `${mark(ui, "off")} ${paint(ui, clean(v.id), "blue")}  `,
          rest: "  ",
        }),
      );
      const from = `read from ${v.readFromTitle}` +
        (v.madeOn || v.source ? `; ${facts.originText(v.madeOn, v.source)}` : "");
      L.push(...wrap(ui, [v.account || "-", v.createdAt, from].filter(Boolean).join(` ${DOT} `), { first: "    " }));
      L.push(...command(ui, `keystand adopt --from ${v.readFrom}`, 4));
    }
  }
  L.push("");
  if (!todo.length) {
    L.push(...wrap(ui, "Nothing needs you.", { first: `${mark(ui, "ok")} ` }));
    if (entries.some((e) => !e.validity)) L.push(...next(ui, "See whether they still work:", "keystand check"));
    return L;
  }
  L.push(...head(ui, "Needs you", `(${todo.length})`));
  for (const t of todo) {
    L.push(...wrap(ui, t.what, { first: `${mark(ui, "warn")} ` }), ...command(ui, t.cmd, 4));
  }
  return L;
}

// ---------------------------------------------------------------- doctor
export function doctor(ui: Ui, lines: ["ok" | "warn" | "fail", string, string | null][]): string[] {
  const of = (l: string) => lines.filter((x) => x[0] === l);
  const fails = of("fail"), warns = of("warn");
  const verdict = fails.length
    ? `${plural(fails.length, "thing")} ${fails.length === 1 ? "is" : "are"} broken` +
      (warns.length ? `, ${plural(warns.length, "warning")}` : "") + ". Fix from the top."
    : warns.length
    ? `Keystand works, with ${plural(warns.length, "warning")}.`
    : "Everything works.";
  const L = [
    paint(ui, "Keystand doctor", "bold"),
    ...wrap(ui, verdict, { first: `${mark(ui, fails.length ? "fail" : warns.length ? "warn" : "ok")} ` }),
  ];
  for (const group of [fails, warns, of("ok")]) {
    if (!group.length) continue;
    L.push("");
    for (const [level, text, todo] of group) {
      L.push(...wrap(ui, text, { first: `${mark(ui, level)} ` }));
      if (todo) L.push(...fix(ui, /^(keystand|chmod) [^(]*$/.test(todo) ? `run \`${todo}\`` : todo, 2));
    }
  }
  return L;
}

// ---------------------------------------------------------------- get
const DONE: Record<string, [string, string]> = {
  minted: ["Made a new SITE key", "It went straight from the page to the places below; it was not shown."],
  reused: ["You already had a SITE key", "Nothing new was made on the site."],
  adopted: ["Found your SITE key in a store", "Keystand tracks it now. Nothing new was made on the site."],
};

/** The stdout half of a get result. `byHandDrawn`: getErr is drawing the by-hand commands, so their notes are left out
 * here (with stderr redirected they stay: nothing is lost). */
export function getOut(ui: Ui, res: Obj, byHandDrawn = true): string[] {
  const site = clean(res.site ?? "site");
  const L: string[] = [];
  if (res.key_id) {
    const [title, why] = DONE[res.action] ?? [`${res.action}: SITE key`, ""];
    const m: Mark = res.status === "ok" ? "ok" : "warn";
    const partial = res.status === "partial" ? ", but not saved everywhere" : "";
    L.push(...wrap(ui, title.replace("SITE", site) + partial, { first: `${mark(ui, m)} `, style: ["bold"] }));
    if (why) L.push(...wrap(ui, why, { first: "  " }));
    const rows: [string, string][] = [["key", `${res.hint || "(hidden)"}  id ${res.key_id}`]];
    if (res.var) rows.push(["name", String(res.var)]);
    if (res.perms != null || res.scope != null) rows.push(["perms", perms.describe(res)]);
    L.push("", ...pairs(ui, rows, 2));
    if ((res.delivered ?? []).length) {
      L.push("", "  Saved to");
      for (const d of res.delivered) {
        L.push(
          ...wrap(ui, `${d.to || d.store}${d.path ? ` at ${d.path}` : ""}${d.result ? ` (${d.result})` : ""}`, {
            first: `    ${mark(ui, "ok")} `,
          }),
        );
      }
    }
  }
  const notes = (res.notes ?? []).filter((n: string) =>
    !byHandDrawn || !res.byHand ||
    !(n.startsWith("If Keystand can't get it") || n.startsWith("Next time, `keystand plan"))
  );
  for (const n of notes) L.push(...(L.length ? [""] : []), ...wrap(ui, String(n)));
  if (res.status === "ok" && res.key_id) L.push("", ...next(ui, "Done. See every key:", "keystand list"));
  return L;
}

/** The stderr half: what failed, what a person has to do, and the way out. */
export function getErr(ui: Ui, res: Obj, describe: (c: Obj) => string): string[] {
  const site = clean(res.site ?? "");
  const L: string[] = [];
  const gap = () => L.length && L.push("");
  for (const x of res.pending ?? []) {
    L.push(...wrap(ui, `${x.store}: ${x.message || x.error}`, { first: `${mark(ui, "fail")} ` }));
    if (x.fix) L.push(...fix(ui, String(x.fix)));
  }
  if (res.status === "needs_human") {
    gap();
    L.push(
      ...wrap(ui, `${site ? site + " " : "Keystand "}needs you. No key was saved yet.`, {
        first: `${mark(ui, "warn")} `,
        style: ["bold"],
      }),
    );
  }
  if (res.error) {
    gap();
    L.push(
      ...wrap(ui, `Couldn't get a ${site || "new"} key`, { first: `${mark(ui, "fail")} `, style: ["bold"] }),
      ...wrap(ui, String(res.error), { first: "  " }),
    );
  }
  if (res.candidates?.length) {
    gap();
    L.push(
      ...wrap(ui, `${res.candidates.length} keys match, and Keystand won't guess (id, label, account, perms):`),
    );
    for (const c of res.candidates) L.push(...wrap(ui, describe(c).replace(/ {2,}/g, "  "), { first: "  " }));
    if (site) L.push("", ...next(ui, "Pick one:", `keystand get ${site} --id <id>`));
  }
  const h = res.human;
  if (h) {
    gap();
    L.push(paint(ui, "What to do", "bold"), ...wrap(ui, String(h.action), { first: "  " }));
    if (h.then) {
      const t = String(h.then);
      L.push("", paint(ui, "Then run", "bold"), ...(t.startsWith("keystand ") ? command(ui, t, 2) : wrap(ui, t)));
    }
  }
  if (res.byHand) {
    gap();
    L.push(...wrap(ui, "Or add the key yourself (never paste it into an AI chat):"));
    L.push(...command(ui, String(res.byHand.popup), 2));
    L.push(...wrap(ui, "opens the popup's paste box (safest)", { first: "      ", style: ["dim"] }));
    L.push(...command(ui, String(res.byHand.terminal), 2));
    L.push(...wrap(ui, "asks for it here and shows nothing", { first: "      ", style: ["dim"] }));
    if (site) L.push("", ...next(ui, "Check what a get needs before starting:", `keystand plan ${site}`));
  }
  if (h) {
    L.push(
      "",
      ...wrap(ui, "Agents: don't ask the user to paste a key; tell them the step above.", { style: ["dim"] }),
    );
  }
  if (res.status === "partial") {
    gap();
    L.push(...next(ui, "Some places are still waiting. Try them again:", "keystand sync"));
  }
  return L;
}

// ---------------------------------------------------------------- profiles
export function siteTable(ui: Ui, rows: Obj[], drop: "site" | "profile" | null): string[] {
  const all: [string, string, (r: Obj) => string][] = [
    ["site", "SITE", (r) => String(r.site || "-")],
    ["profile", "PROFILE", (r) => String(r.profile || "-")],
    ["account", "SITE ACCOUNT", (r) => String(r.account || "-")],
    ["state", "STATE", (r) => String(r.state || "-")],
    ["checked", "CHECKED", (r) => sites.ageText(r.ageSeconds)],
    ["source", "SOURCE", (r) => r.source === "manual" ? "pinned" + (r.via ? ` (${r.via})` : "") : String(r.source)],
  ];
  const use = all.filter(([k]) => k !== drop);
  return table(ui, use.map(([, h]) => h), rows.map((r) => use.map(([, , get]) => get(r))), 2);
}

export function profiles(ui: Ui, profs: Obj[], rows: Obj[], engine: number, state: (x: Obj) => string): string[] {
  const L = head(ui, "Chrome profiles", `(${profs.length})`);
  if (!profs.length) {
    L.push(...wrap(ui, "None yet. Open Chrome with the Keystand extension; it shows a code to pair with:"));
    L.push(...command(ui, "keystand pair <code>", 2));
  }
  for (const x of profs) {
    const mine = rows.filter((r) => r.profile === x.profile);
    const signed = mine.filter((r) => r.state === "signed-in").length;
    const pinned = mine.filter((r) => r.source === "manual").map((r) => String(r.site));
    const old = x.engine && x.engine < engine;
    const m: Mark = x.state === "stuck" ? "fail" : old ? "warn" : x.connected ? "ok" : "off";
    L.push("", ...wrap(ui, String(x.profile), { first: `${mark(ui, m)} `, style: ["bold"] }));
    L.push(...wrap(ui, `${state(x)} ${DOT} signed in to ${plural(signed, "site")}`, { first: "    " }));
    if (pinned.length) L.push(...wrap(ui, `pinned: ${pinned.join(", ")}`, { first: "    " }));
    if (x.state === "stuck") L.push(...command(ui, "keystand unstick", 4));
    if (old) {
      L.push(...wrap(ui, `old extension (engine ${x.engine})`, { first: "    " }));
      L.push(...command(ui, "keystand reload", 4));
    }
  }
  return L;
}

// ---------------------------------------------------------------- stores
export function stores(ui: Ui, rows: Obj[], all: boolean): string[] {
  const ready = rows.filter((r) => r.ready);
  // a store keys are meant to go to but can't is a problem even when it isn't installed
  const broken = rows.filter((r) => !r.ready && (r.installed || r.default || r.recovery));
  const rest = rows.filter((r) => !r.ready && !broken.includes(r));
  const L = head(ui, "Stores", "(where keys can be saved)");
  const one = (r: Obj, m: Mark) => {
    const tags = [r.default && "default", r.recovery && "recovery", r.experimental && "experimental", r.label].filter(
      Boolean,
    );
    const name = `${clean(r.store)} ${DOT} ${r.mode}${tags.length ? ` [${tags.join(", ")}]` : ""}`;
    L.push(...wrap(ui, name, { first: `${mark(ui, m)} `, rest: "    " }));
    const note = r.ready ? (r.consumes || r.detail) : r.detail;
    if (note) L.push(...wrap(ui, String(note), { first: "    ", style: ["dim"] }));
    if (r.next) L.push(...fix(ui, String(r.next)));
    if (r.warning) L.push(...wrap(ui, String(r.warning), { first: `    ${WARN} `, style: ["yellow"] }));
  };
  if (broken.length) {
    L.push("", paint(ui, "Needs setting up", "bold"));
    for (const r of broken) one(r, r.default || r.recovery ? "fail" : "warn");
  }
  if (ready.length) {
    L.push("", paint(ui, "Ready", "bold"));
    for (const r of ready) one(r, "ok");
  }
  if (rest.length) {
    L.push("", paint(ui, "Not installed", "bold"));
    if (all) { for (const r of rest) one(r, "off"); }
    else {
      L.push(...wrap(ui, rest.map((r) => r.store).join(", "), { first: "  " }));
      L.push("", ...next(ui, "How to install each:", "keystand stores --all"));
    }
  }
  return L;
}
