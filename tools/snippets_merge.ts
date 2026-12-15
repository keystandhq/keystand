// Validate drafted code snippets and documented auth errors (site/drafts/snippets/<site>.json) and merge the good ones
// into site/data/<site>.json as `snippet` and `errors`.
//
//     deno run -A tools/snippets_merge.ts            # report only
//     deno run -A tools/snippets_merge.ts --apply    # write the ones that pass
//
// A draft is refused, with the reason, when: the code is over 14 lines; it never mentions the site's env var (unless the
// label says the SDK reads it); anything in it looks like a key (a long random run, a key prefix from patterns/, a
// `sk-`-style stem); or the source isn't https. Errors need a source and may not carry a key prefix either.
// Existing `errors` in a data file are never replaced. Nothing here fetches anything.
const ROOT = new URL("..", import.meta.url).pathname;
const apply = Deno.args.includes("--apply");
const DIR = `${ROOT}site/drafts/snippets`;

const KEYISH = [
  /\b[A-Za-z0-9]{32,}\b/, // a long random run
  /\b(?:sk|pk|rk|gsk|hf|xai|sg|re|fc|tvly|pplx|lsv2|ntn|xoxb|ghp|glpat)[-_][A-Za-z0-9_-]{8,}/, // a stem and a body
];

async function json(path: string): Promise<any | null> {
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch {
    return null;
  }
}

function problems(d: any, env: string | null, prefixes: string[]): string[] {
  const out: string[] = [];
  const check = (what: string, text: string) => {
    for (const re of KEYISH) if (re.test(text)) out.push(`${what}: looks like a key (${re})`);
    for (const p of prefixes) {
      if (new RegExp(`(?<![\\w-])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text)) {
        out.push(`${what}: carries the key prefix ${p}`);
      }
    }
  };
  const sn = d.snippet;
  if (sn) {
    const v = sn.value ?? {};
    const code = String(v.code ?? "");
    if (!code.trim()) out.push("snippet: empty code");
    if (code.split("\n").length > 14) out.push("snippet: over 14 lines");
    if (!["python", "javascript", "bash"].includes(v.lang)) out.push(`snippet: lang ${v.lang}`);
    if (!/^https:\/\//.test(String(sn.source ?? ""))) out.push("snippet: source is not https");
    if (env && !code.includes(env) && !/reads? (it|the key|the variable)|automatically/i.test(String(v.label ?? ""))) {
      out.push(`snippet: never mentions ${env}`);
    }
    if (/\b(print|console\.log|echo)\b[^\n]*\b(key|token|secret)\b/i.test(code)) out.push("snippet: prints the key");
    check("snippet", code);
  }
  const er = d.errors;
  if (er) {
    if (!/^https:\/\//.test(String(er.source ?? ""))) out.push("errors: source is not https");
    for (const e of er.value ?? []) {
      if (!["missing", "invalid"].includes(e.when) || !e.sdk || !e.text) out.push("errors: bad entry");
      for (const p of prefixes) {
        if (String(e.text).includes(p)) out.push(`errors: carries the key prefix ${p}`);
      }
      for (const re of KEYISH.slice(0, 1)) if (re.test(String(e.text))) out.push("errors: long random run");
    }
  }
  return out;
}

let ok = 0, skipped = 0, bad = 0;
const lines: string[] = [];
for await (const e of Deno.readDir(DIR)) {
  if (!e.name.endsWith(".json")) continue;
  const site = e.name.slice(0, -5);
  const d = await json(`${DIR}/${e.name}`);
  const data = await json(`${ROOT}site/data/${site}.json`);
  if (!d || !data) {
    lines.push(`BAD  ${site}: unreadable draft or no data file`);
    bad++;
    continue;
  }
  // the same name the page shows: the brief's documented primary, else the recipe's
  const env: string | null = data.envVars?.value?.primary ??
    (await json(`${ROOT}briefs/${site}.json`))?.envVars?.value?.primary ??
    (await json(`${ROOT}recipes/${site}.json`))?.envVar ?? null;
  const pat = (await json(`${ROOT}patterns/${site}.json`)) ?? {};
  const prefixes = ((pat.keyTypes ?? []) as { prefixes?: string[] }[]).flatMap((t) => t.prefixes ?? [])
    .filter((x) => x.length >= 3);
  if (data.errors && d.errors) d.errors = null; // never replace what is there
  const why = problems(d, env, prefixes);
  if (why.length) {
    lines.push(`BAD  ${site}: ${why.join("; ")}`);
    bad++;
    continue;
  }
  if (!d.snippet && !d.errors) {
    lines.push(`skip ${site}: ${d.why ?? "nothing drafted"}`);
    skipped++;
    continue;
  }
  if (apply) {
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === "snippet" || (k === "errors" && d.errors)) continue;
      next[k] = v;
      if (k === "ideas") {
        if (d.snippet) next.snippet = d.snippet;
      }
    }
    if (d.snippet && !("snippet" in next)) next.snippet = d.snippet;
    if (d.errors) next.errors = d.errors;
    await Deno.writeTextFile(`${ROOT}site/data/${site}.json`, JSON.stringify(next, null, 2) + "\n");
  }
  lines.push(
    `ok   ${site}: ${d.snippet ? "snippet" : ""}${d.snippet && d.errors ? " + " : ""}${d.errors ? "errors" : ""}`,
  );
  ok++;
}
console.log(lines.sort().join("\n"));
console.log(`\n${ok} ok, ${skipped} skipped, ${bad} refused${apply ? " (written)" : " (dry run)"}`);
if (bad) Deno.exit(1);
