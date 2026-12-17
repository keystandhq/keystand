// The basic anonymous-telemetry aggregates from D1 (docs/telemetry.md), read-only: daily active installs (one batches
// row per install per day), outcomes per site, failure kinds per site, and the top sign-in stop reasons.
//
//   deno run -A tools/telemetry_report.ts [--days N] [--persist-to DIR]   the LOCAL D1 (wrangler dev --local): default
//   deno run -A tools/telemetry_report.ts --remote [--days N]             the deployed D1, only when asked; needs
//       CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and telemetry/worker/wrangler.local.toml (the real database_id)
//
// Only SELECTs run (each query is checked to be one). Prints to the terminal only: never write the results into the
// repo (they are collected data). More saved queries: tools/telemetry_query.sh.
const WORKER = new URL("../telemetry/worker/", import.meta.url).pathname;

export const QUERIES: [string, (since: string) => string][] = [
  [
    "Daily active installs (one batch per install per day; new = on its first day)",
    (since) =>
      `SELECT received_day AS day, COUNT(*) AS installs, SUM(install_age = '0') AS new, SUM(events) AS events ` +
      `FROM batches WHERE ${since} GROUP BY 1 ORDER BY 1`,
  ],
  [
    "Outcomes per site",
    (since) =>
      `SELECT site, COUNT(*) AS runs, SUM(outcome = 'ok') AS ok, SUM(outcome = 'needs_human') AS needs_human, ` +
      `SUM(outcome = 'partial') AS partial, SUM(outcome = 'error') AS error ` +
      `FROM events WHERE ${since} AND action <> 'dry-run' AND site IS NOT NULL GROUP BY 1 ORDER BY runs DESC, site LIMIT 40`,
  ],
  [
    "Failure kinds per site (outcome not ok)",
    (since) =>
      `SELECT site, outcome, COALESCE(kind, '-') AS kind, COUNT(*) AS n FROM events ` +
      `WHERE ${since} AND action <> 'dry-run' AND site IS NOT NULL AND outcome <> 'ok' GROUP BY 1, 2, 3 ORDER BY n DESC, site LIMIT 40`,
  ],
  [
    "Top sign-in stop reasons",
    (since) =>
      `SELECT stop, COUNT(*) AS n, GROUP_CONCAT(DISTINCT site) AS sites FROM events ` +
      `WHERE ${since} AND stop IS NOT NULL GROUP BY 1 ORDER BY n DESC, stop LIMIT 20`,
  ],
];

type Row = Record<string, unknown>;

/** Rows as an aligned text table. */
export function table(rows: Row[]): string {
  if (!rows.length) return "  (none)";
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown) => v === null || v === undefined ? "-" : String(v);
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals: string[]) => "  " + vals.map((v, i) => v.padEnd(w[i])).join("  ").trimEnd();
  return [line(cols), line(w.map((n) => "-".repeat(n))), ...rows.map((r) => line(cols.map((c) => cell(r[c]))))]
    .join("\n");
}

async function query(sql: string, remote: boolean, persist: string | null): Promise<Row[]> {
  if (!/^SELECT\b/.test(sql) || sql.includes(";")) throw new Error("read-only: one SELECT per query");
  const args = ["-y", "wrangler@4", "d1", "execute", "keystand_telemetry", remote ? "--remote" : "--local"];
  args.push("--config", remote ? "wrangler.local.toml" : "wrangler.toml", "--json", "--command", sql);
  if (persist) args.push("--persist-to", persist);
  const p = await new Deno.Command("npx", { args, cwd: WORKER, stdout: "piped", stderr: "piped" }).output();
  const out = new TextDecoder().decode(p.stdout);
  if (!p.success) throw new Error(`wrangler d1 execute failed:\n${out}${new TextDecoder().decode(p.stderr)}`);
  const j = JSON.parse(out.slice(out.indexOf("[")));
  return (j[j.length - 1]?.results ?? []) as Row[];
}

export async function report(o: { remote: boolean; days: number; persist: string | null }): Promise<string> {
  const since = `received_day >= date('now', '-${o.days} days')`;
  const parts: string[] = [];
  for (const [title, sql] of QUERIES) {
    parts.push(`== ${title} (last ${o.days} days, ${o.remote ? "remote" : "local"})`);
    parts.push(table(await query(sql(since), o.remote, o.persist)));
    parts.push("");
  }
  return parts.join("\n");
}

if (import.meta.main) {
  const a = Deno.args;
  const val = (f: string) => {
    const i = a.indexOf(f);
    return i >= 0 ? a[i + 1] ?? "" : null;
  };
  const known = new Set(["--remote", "--local", "--days", "--persist-to", "--help", "-h"]);
  for (let i = 0; i < a.length; i++) {
    if (["--days", "--persist-to"].includes(a[i])) i++;
    else if (!known.has(a[i])) {
      console.error(`telemetry_report: unknown argument ${a[i]} (see --help)`);
      Deno.exit(2);
    }
  }
  if (a.includes("--help") || a.includes("-h")) {
    console.log("deno run -A tools/telemetry_report.ts [--remote] [--days N] [--persist-to DIR]  (local by default)");
    Deno.exit(0);
  }
  const remote = a.includes("--remote");
  const days = val("--days") ?? "30";
  const persist = val("--persist-to");
  if (!/^[0-9]{1,4}$/.test(days)) {
    console.error("--days: a number");
    Deno.exit(2);
  }
  if (remote && persist !== null) {
    console.error("--persist-to is for the local D1 only");
    Deno.exit(2);
  }
  if (remote) {
    try {
      await Deno.stat(`${WORKER}wrangler.local.toml`);
    } catch {
      console.error("telemetry/worker/wrangler.local.toml is missing (see telemetry/worker/wrangler.toml)");
      Deno.exit(1);
    }
  }
  console.log(await report({ remote, days: Number(days), persist }));
}
