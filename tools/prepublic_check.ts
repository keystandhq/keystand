// Pre-public scan of ALL git history (every branch/tag) plus the working tree.
//
// Reports commit hash, path and KIND of finding only, never the matched value. Exit 1 if anything is found.
//
// Finds: emails (except noreply@anthropic.com, *@users.noreply.github.com, example.com/.org/.net, *.test), key-like
// strings (the regexes of tools/pii_check.ts), private-key blocks, .env files ever committed, personal identifiers,
// and author/committer emails.
//
// Personal identifiers (one per line, case-insensitive, '#' comments) come from the env var
// KEYSTAND_PREPUBLIC_IDENTIFIERS (comma separated; old name KEYRACK_PREPUBLIC_IDENTIFIERS) and/or
// ~/.keystand/prepublic-identifiers.txt (an unmoved ~/.keyrack is read too). Never commit that file.
//
//   deno run --allow-read --allow-run=git --allow-env tools/prepublic_check.ts
import { EMAIL, KEYS, splitlines } from "./pii_check.ts";

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const ALLOWED_DOMAIN = /(^|\.)(example\.(com|org|net)|test|users\.noreply\.github\.com)$/;
const ALLOWED_FULL = new Set(["noreply@anthropic.com", "git@github.com"]);
const PRIVKEY = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/;
const ENVFILE = /(^|\/)(\.env(\..*)?|[^/]*\.env)$/;
const ENV_OK = /\.(example|sample|template|tpl)$/;
const SKIP_PREFIX = ["tests/fixtures/", "tests/vectors/"];

function identifiers(): string[] {
  const raw = Deno.env.get("KEYSTAND_PREPUBLIC_IDENTIFIERS") || Deno.env.get("KEYRACK_PREPUBLIC_IDENTIFIERS") || "";
  let ids = raw.split(",").map((s) => s.trim());
  const home = Deno.env.get("HOME") ?? "";
  for (const d of [".keystand", ".keyrack"]) { // .keyrack: the data dir before the 2026-12-06 rename, if not moved yet
    try {
      const text = Deno.readTextFileSync(`${home}/${d}/prepublic-identifiers.txt`);
      ids = ids.concat(splitlines(text).map((l) => l.trim()));
      break;
    } catch { /* next */ }
  }
  return ids.filter((i) => i && !i.startsWith("#")).map((i) => i.toLowerCase());
}

const IDS = identifiers();
const findings = new Map<string, [string, string, string, number]>(); // where\0path\0kind -> [where, path, kind, n]

function add(where: string, path: string, kind: string) {
  const k = `${where}\0${path}\0${kind}`;
  const f = findings.get(k);
  if (f) f[3]++;
  else findings.set(k, [where, path, kind, 1]);
}

function scanLine(where: string, path: string, line: string) {
  if (SKIP_PREFIX.some((p) => path.startsWith(p)) || path === "LICENSE" || path.endsWith("/LICENSE")) return;
  for (const m of line.matchAll(EMAIL)) {
    if (ALLOWED_FULL.has(m[0].toLowerCase()) || ALLOWED_DOMAIN.test(m[1].toLowerCase())) continue;
    add(where, path, "email address");
  }
  if (KEYS.test(line)) add(where, path, "key-like string");
  if (PRIVKEY.test(line)) add(where, path, "private-key block");
  const low = line.toLowerCase();
  if (IDS.some((i) => low.includes(i))) add(where, path, "personal identifier");
}

async function git(...args: string[]): Promise<string> {
  const o = await new Deno.Command("git", { args: ["-C", ROOT, ...args], stdout: "piped", stderr: "piped" }).output();
  if (!o.success) throw new Error(`git ${args[0]} failed: ${new TextDecoder().decode(o.stderr)}`);
  return new TextDecoder().decode(o.stdout); // undecodable bytes become U+FFFD, as errors="replace" did
}

function emailOk(e: string): boolean {
  e = e.toLowerCase();
  return ALLOWED_FULL.has(e) || ALLOWED_DOMAIN.test(e.slice(e.lastIndexOf("@") + 1));
}

async function scanHistory() {
  const out = await git("log", "-p", "--all", "--no-color", "--format=@@COMMIT %h", "--no-ext-diff");
  let commit = "", path = "";
  for (const line of splitlines(out)) {
    if (line.startsWith("@@COMMIT ")) {
      commit = line.split(/\s+/)[1];
      path = "(commit)";
      continue;
    }
    if (line.startsWith("+++ ")) {
      if (line !== "+++ /dev/null") path = line.slice(4).replace(/^b\//, "");
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("diff ") || line.startsWith("index ")) continue;
    if (line.startsWith("+")) scanLine(commit, path, line.slice(1));
  }
  // commit messages
  for (const entry of (await git("log", "--all", "--format=@@%h%n%B%n@@END")).split("@@END")) {
    const t = entry.trim();
    const nl = t.indexOf("\n");
    if (nl >= 0 && t.startsWith("@@")) {
      for (const l of splitlines(t.slice(nl + 1))) scanLine(t.slice(2, nl), "(commit message)", l);
    }
  }
  // .env files ever committed
  let c = "";
  for (const line of splitlines(await git("log", "--all", "--name-only", "--format=@@COMMIT %h"))) {
    if (line.startsWith("@@COMMIT ")) c = line.split(/\s+/)[1];
    else if (line && ENVFILE.test(line) && !ENV_OK.test(line)) add(c, line, ".env file committed");
  }
  // authors / committers
  for (const l of splitlines(await git("log", "--all", "--format=%h %ae %ce"))) {
    const [h, ...emails] = l.split(/\s+/).filter(Boolean);
    ["author", "committer"].forEach((role, i) => {
      if (i < emails.length && !emailOk(emails[i])) add(h, `(${role})`, "non-noreply author/committer email");
    });
  }
}

async function scanTree() {
  const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const name of (await git("ls-files", "-co", "--exclude-standard")).split("\n").filter(Boolean)) {
    let text: string;
    try {
      text = utf8.decode(await Deno.readFile(`${ROOT}/${name}`));
    } catch {
      continue;
    }
    if (ENVFILE.test(name) && !ENV_OK.test(name)) {
      add("worktree", name, ".env file present (untracked/ignored ok? check)");
    }
    for (const line of splitlines(text)) scanLine("worktree", name, line);
  }
}

if (import.meta.main) {
  if (!IDS.length) {
    console.error(
      "note: no personal identifiers configured (set KEYSTAND_PREPUBLIC_IDENTIFIERS " +
        "or ~/.keystand/prepublic-identifiers.txt); that check was skipped",
    );
  }
  await scanHistory();
  await scanTree();
  const kinds = new Map<string, number>(), where = new Map<string, Set<string>>();
  for (const [w, path, kind, n] of findings.values()) {
    console.log(`${w}\t${path}\t${kind}\tx${n}`);
    kinds.set(kind, (kinds.get(kind) ?? 0) + n);
    if (!where.has(kind)) where.set(kind, new Set());
    where.get(kind)!.add(w);
  }
  console.log("--- summary ---");
  let total = 0;
  for (const [k, n] of kinds) {
    console.log(`${k}: ${n} finding(s) in ${where.get(k)!.size} location(s)`);
    total += n;
  }
  console.log(`prepublic check: ${total} finding(s)`);
  Deno.exit(findings.size ? 1 : 0);
}
