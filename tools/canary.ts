// Nightly canary: replay every recipe up to (not including) the mint click, then keep one GitHub issue per broken
// site titled "[canary] <site>": open or comment while it's broken, close it when it passes again. "needs-login"
// sites raise a macOS notification instead (logging in is the human's job). Issues carry identifiers only: site,
// status, step index, action; never page URLs, accounts or keys.
//
// Needs: `keystand serve` (the helper on 8798, paired with Chrome's Keystand), `gh auth login`.
// Env: KEYSTAND_CANARY_REPO (default keystandhq/keystand), KEYSTAND_CANARY_DRY=1 (print gh calls only),
//      KEYSTAND_CANARY_JSON=<file> (use saved rows instead of running: [{site, status, failedAt?, reason?, steps}]),
//      KEYSTAND_BIN (the keystand binary; default: this checkout's src/cli/main.ts through deno).
//      KEYRACK_CANARY_* / KEYGAL_CANARY_*: the names from before the renames, still honoured (in that order).
// Schedule: tools/com.keystand.canary.plist (03:00 daily) runs tools/canary.sh, which runs this.
// Every child process is argv-only (Deno.Command, no shell).

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const env = (n: string) =>
  Deno.env.get(`KEYSTAND_CANARY_${n}`) ?? Deno.env.get(`KEYRACK_CANARY_${n}`) ?? Deno.env.get(`KEYGAL_CANARY_${n}`);

export interface Step {
  i?: number;
  action?: string;
  ok?: boolean;
  mints?: boolean;
}
export interface Row {
  site: string;
  status: string;
  failedAt?: number;
  reason?: string;
  error?: string;
  keyRows?: number;
  cleanup?: unknown;
  steps: Step[];
}

const dec = new TextDecoder();
async function runCmd(cmd: string, args: string[]): Promise<{ code: number; out: string }> {
  const o = await new Deno.Command(cmd, { args, stdout: "piped", stderr: "piped" }).output();
  return { code: o.code, out: dec.decode(o.stdout) };
}

function keystand(): [string, string[]] {
  const bin = Deno.env.get("KEYSTAND_BIN");
  return bin ? [bin, []] : [Deno.execPath(), ["run", "-A", "--quiet", `${ROOT}/src/cli/main.ts`]];
}

/** One row per site from `keystand recipe test <site> --json`, identifiers only (no page URL, account or profile). */
// deno-lint-ignore no-explicit-any
export function toRow(site: string, d: any): Row {
  const x = d?.data;
  if (!x || typeof x.status !== "string" || d?.ok === false) {
    const st = d?.status;
    return {
      site,
      status: "error",
      error: typeof st === "number" ? `HTTP ${st}` : "helper refused the job",
      steps: [],
    };
  }
  const row: Row = { site, status: x.status, steps: [] };
  if ("failedAt" in x) row.failedAt = x.failedAt;
  if ("reason" in x) row.reason = x.reason;
  if ("keyRows" in x) row.keyRows = x.keyRows;
  if ("cleanup" in x) row.cleanup = x.cleanup;
  // deno-lint-ignore no-explicit-any
  row.steps = (x.steps ?? []).map((s: any) => {
    const o: Step = {};
    if ("i" in s) o.i = s.i;
    if ("action" in s || "type" in s) o.action = s.action ?? s.type;
    if ("ok" in s) o.ok = s.ok;
    if ("mints" in s) o.mints = s.mints;
    return o;
  });
  return row;
}

async function runAll(): Promise<Row[] | null> {
  const [bin, head] = keystand();
  const list = await runCmd(bin, [...head, "recipe", "list", "--json"]);
  let sites: string[];
  try {
    sites = (JSON.parse(list.out) as { site: string }[]).map((r) => r.site);
  } catch {
    return null;
  }
  const rows: Row[] = [];
  for (const site of sites) {
    const r = await runCmd(bin, [...head, "recipe", "test", site, "--json"]); // the exit code is the status; JSON counts
    try {
      rows.push(toRow(site, JSON.parse(r.out)));
    } catch {
      return null; // no JSON: the helper isn't running
    }
  }
  return rows;
}

export function body(r: Row, today: string): string {
  const steps = r.steps.map((s) =>
    `- step ${s.i ?? "None"}: ${s.action ?? "None"} ${s.ok ? "ok" : "FAILED"}` +
    (s.mints ? " (mint step, located only)" : "")
  ).join("\n");
  return `Canary ${today}: **${r.status}**` + (r.failedAt !== undefined ? ` at step ${r.failedAt}` : "") +
    (r.reason ? ` (${r.reason})` : "") + (r.error ? ` (${r.error})` : "") + "\n\n" + steps +
    `\n\nRe-check: \`keystand recipe test ${r.site}\``;
}

/** File/close issues for the rows; returns the sites that need a login. */
export async function canary(
  rows: Row[],
  o: { repo: string; dry: boolean; log?: (s: string) => void; today?: string },
): Promise<string[]> {
  const log = o.log ?? ((s: string) => console.error(s));
  const today = o.today ?? new Date().toISOString().slice(0, 10);
  const gh = async (...args: string[]): Promise<string> => {
    if (o.dry) {
      log("gh " + args.join(" "));
      return "";
    }
    return (await runCmd("gh", [...args, "--repo", o.repo])).out;
  };
  const openIssue = async (site: string): Promise<number | null> => {
    if (o.dry) return null;
    const out = await gh(
      "issue",
      "list",
      "--state",
      "open",
      "--label",
      "canary",
      "--search",
      `[canary] ${site} in:title`,
      "--json",
      "number,title",
      "--limit",
      "50",
    );
    const hit = (JSON.parse(out || "[]") as { number: number; title: string }[])
      .find((i) => i.title === `[canary] ${site}`);
    return hit ? hit.number : null;
  };
  const rank: Record<string, number> = { ok: 0, "needs-login": 1, broken: 2, error: 2 };
  const bySite = new Map<string, Row>();
  for (const r of rows) { // several Chrome profiles: the best result counts (ok anywhere = ok)
    const cur = bySite.get(r.site);
    if (!cur || (rank[r.status] ?? 2) < (rank[cur.status] ?? 2)) bySite.set(r.site, r);
  }
  if (!o.dry) await gh("label", "create", "canary", "--color", "B60205", "--description", "nightly canary", "--force");
  const login: string[] = [];
  for (const site of [...bySite.keys()].sort()) {
    const r = bySite.get(site)!;
    const n = await openIssue(site);
    if (r.status === "broken" || r.status === "error") {
      if (n) await gh("issue", "comment", String(n), "--body", body(r, today));
      else await gh("issue", "create", "--title", `[canary] ${site}`, "--label", "canary", "--body", body(r, today));
    } else if (r.status === "ok" && n) {
      await gh("issue", "close", String(n), "--comment", `Canary ${today}: passing again.`);
    } else if (r.status === "needs-login") login.push(site);
  }
  return login;
}

async function notify(title: string, msg: string, dry: boolean) {
  if (dry) {
    console.log(`notify: ${title}: ${msg}`);
    return;
  }
  try {
    await runCmd("osascript", [
      "-e",
      `display notification ${JSON.stringify(msg)} with title ${JSON.stringify(title)}`,
    ]);
  } catch { /* not a Mac */ }
}

if (import.meta.main) {
  const repo = env("REPO") || "keystandhq/keystand", dry = env("DRY") === "1", saved = env("JSON");
  let rows: Row[] | null = null;
  try {
    rows = saved ? JSON.parse(await Deno.readTextFile(saved)) : await runAll();
  } catch {
    rows = null;
  }
  if (!Array.isArray(rows)) {
    await notify("Keystand canary", "Couldn't run. Is keystand serve running, paired with Chrome?", dry);
    Deno.exit(1);
  }
  const login = await canary(rows, { repo, dry });
  if (login.length) await notify("Keystand canary", `Log in to: ${login.join(", ")}`, dry);
  Deno.exit(0);
}
