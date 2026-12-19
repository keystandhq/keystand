// deno run -A tools/revoke_report.ts [--home DIR] [--since YYYY-MM-DD] [--site NAME] [--json]
// Revoke outcomes by reason and site, from the maintainers' dev test log (~/.keystand/devlog.jsonl; src/core/devlog.ts).
// Words and counts only: the log holds no key, account, address or page text, and this prints nothing else.
// A line's reason is its `detail`: "why=<code>" (src/core/revoke_why.ts, a closed list) when the revoke did not delete,
// "proof=<request|check|list|unverified>" when it did. Lines written before the codes existed count under their `kind`.
import { FILE } from "../src/core/devlog.ts";
import { isRevokeWhy } from "../src/core/revoke_why.ts";

export interface Line {
  target?: string;
  action?: string;
  outcome?: string;
  kind?: string | null;
  detail?: string | null;
  at?: string;
  version?: string;
}

/** The reason one revoke line is counted under. */
export function reasonOf(l: Line): string {
  const why = /(?:^|[ ,])why=([a-z-]+)/.exec(l.detail ?? "")?.[1];
  if (why && isRevokeWhy(why)) return why;
  const proof = /(?:^|[ ,])proof=([a-z]+)/.exec(l.detail ?? "")?.[1];
  if (l.outcome === "ok") return `ok (${proof ?? "proof not logged"})`;
  return `no code (${/^[a-z0-9-]{1,40}$/i.test(l.kind ?? "") ? l.kind : l.outcome ?? "?"})`;
}

/** site -> reason -> count, and the totals per reason. */
export function tally(lines: Line[], o: { since?: string; site?: string } = {}) {
  const bySite = new Map<string, Map<string, number>>(), total = new Map<string, number>();
  for (const l of lines) {
    if (l.action !== "revoke" || typeof l.target !== "string") continue;
    if (o.site && l.target !== o.site) continue;
    if (o.since && String(l.at ?? "") < o.since) continue;
    const r = reasonOf(l);
    const m = bySite.get(l.target) ?? new Map<string, number>();
    m.set(r, (m.get(r) ?? 0) + 1);
    bySite.set(l.target, m);
    total.set(r, (total.get(r) ?? 0) + 1);
  }
  return { bySite, total };
}

export function table(t: ReturnType<typeof tally>): string {
  const reasons = [...t.total.entries()].sort((a, b) => b[1] - a[1]).map(([r]) => r);
  if (!reasons.length) return "no revoke lines in the dev log";
  const sites = [...t.bySite.keys()].sort();
  const w = Math.max(5, ...sites.map((s) => s.length));
  const out = [`${"reason".padEnd(26)} ${"n".padStart(4)}  sites`];
  for (const r of reasons) {
    const where = sites.filter((s) => t.bySite.get(s)!.has(r)).map((s) => {
      const n = t.bySite.get(s)!.get(r)!;
      return n > 1 ? `${s} x${n}` : s;
    });
    out.push(`${r.padEnd(26)} ${String(t.total.get(r)).padStart(4)}  ${where.join(", ")}`);
  }
  out.push("", `${"site".padEnd(w)}  outcomes by reason`);
  for (const s of sites) {
    out.push(`${s.padEnd(w)}  ${[...t.bySite.get(s)!.entries()].map(([r, n]) => `${r}: ${n}`).join("; ")}`);
  }
  return out.join("\n");
}

if (import.meta.main) {
  const a = Deno.args;
  const flag = (n: string) => (a.indexOf(n) >= 0 ? a[a.indexOf(n) + 1] : undefined);
  const home = flag("--home") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
  let text = "";
  try {
    text = await Deno.readTextFile(`${home}/${FILE}`);
  } catch {
    console.error(`no dev log at ${home}/${FILE}`);
    Deno.exit(1);
  }
  const lines: Line[] = [];
  for (const l of text.split("\n")) {
    try {
      if (l.trim()) lines.push(JSON.parse(l));
    } catch { /* a torn line */ }
  }
  const t = tally(lines, { since: flag("--since"), site: flag("--site") });
  if (a.includes("--json")) {
    console.log(JSON.stringify(
      {
        total: Object.fromEntries(t.total),
        sites: Object.fromEntries([...t.bySite].map(([s, m]) => [s, Object.fromEntries(m)])),
      },
      null,
      2,
    ));
  } else console.log(table(t));
}
