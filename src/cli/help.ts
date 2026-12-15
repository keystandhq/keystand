// `keystand help [command]` and `keystand <command> --help`: the command reference, read from site/commands.ts, the
// same source as keystand.dev/docs/commands/ (a test fails when a command or flag has no entry there), so the
// terminal and the website cannot drift apart. `keystand help` alone is the usage list; `about` is the short start.
import { dumps } from "../core/pyjson.ts";
import { REF, type Ref } from "../../site/commands.ts";
import { forPeople } from "../core/platform.ts";

const plain = (s: string) =>
  s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`/g, "");

function wrap(text: string, indent = "  ", width = 96): string[] {
  const out: string[] = [];
  for (const para of plain(text).split(/\n+/)) {
    let line = indent;
    for (const w of para.split(/\s+/)) {
      if (line.length + w.length + 1 > width && line.trim()) {
        out.push(line.trimEnd());
        line = indent;
      }
      line += (line.trim() ? " " : "") + w;
    }
    if (line.trim()) out.push(line);
  }
  return out;
}

const table = (rows: [string, string][], indent = "  ") => {
  const w = Math.min(34, Math.max(...rows.map((r) => r[0].length)));
  return rows.flatMap(([k, v]) => {
    const [first, ...rest] = wrap(v, "", 96 - indent.length - w - 2);
    return [`${indent}${k.padEnd(w)}  ${first ?? ""}`.trimEnd(), ...rest.map((l) => `${indent}${" ".repeat(w)}  ${l}`)];
  });
};

/** The entry for a command word, or null. */
export function lookup(cmd: string): Ref | null {
  return Object.hasOwn(REF, cmd) ? REF[cmd] : null;
}

export function renderHelp(cmd: string, r: Ref): string {
  const L = [`keystand ${cmd}`, ...wrap(r.summary)];
  if (r.about) L.push("", ...wrap(r.about));
  if (r.humanOnly) L.push("", ...wrap(`People only: ${r.humanOnly}`));
  if (r.subs?.length) L.push("", "Commands:", ...table(r.subs));
  if (r.flags?.length) L.push("", "Arguments and flags:", ...table(r.flags));
  if (r.examples.length) {
    L.push("", "Examples:");
    for (const [c, note] of r.examples) L.push(`  ${c}${note ? `    # ${note}` : ""}`);
  }
  if (r.exit?.length) L.push("", "Exit codes:", ...table(r.exit));
  if (r.related.length) L.push("", `See also: ${r.related.map((x) => `keystand help ${x}`).join(", ")}`);
  return forPeople(L.join("\n")); // Windows: %USERPROFILE%\.keystand\..., "owner-only" for 0600
}

export function helpJson(cmd: string, r: Ref): string {
  return dumps({ schema: "keystand.help/1", command: cmd, ...r }, { indent: 2, ensureAscii: false });
}

/** Every command word with its one-line summary (for `help --all`). */
export function index(): string {
  return table(summaries(), "  ").join("\n");
}

export function summaries(): [string, string][] {
  return Object.entries(REF).map(([k, v]) => [k, plain(v.summary).split(/(?<=\.)\s/)[0]] as [string, string]);
}
