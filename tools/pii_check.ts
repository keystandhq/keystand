// Fail if tracked files (and those of the fetched recipes/ clone of keystand-recipes) contain an email address, a
// real-looking API key, or a fragment of one.
//
// A fragment is a key prefix, a random-looking run, an ellipsis and a tail (a prefix, 4+ visible characters, `…`, a
// tail), i.e. a key's first and last characters or a dashboard's masked display copied into a note. Policy: no key
// material is ever committed; refer to a key by its ledger id or label. Placeholders (`xxxx`, `AbCd…wxyz`, `1234`,
// `@@FAKEKEY@@`) pass.
//
// A mask is any visible run, an ellipsis (`…`, `...`) or a bullet/asterisk run, and a visible tail: prefixed or not, a
// short head (`cohere_A…`) or a tail only (`sk-...wxYz`, `••••1ab2`). It is flagged when a visible run looks random
// (two or more character classes, not a word or identifier, not a placeholder such as `abcd`, `wxyz`, `1234`, `a1b2`
// or `AbCd` whose letters and digits each count up). A bare `...name` (JavaScript spread, prose) is never a mask.
//
// `--staged` checks what is being committed (the index, `git show :path`), not the working tree; the pre-commit hook
// uses it.
//
// Test fixtures (tests/fixtures, tests/vectors) hold deliberately fake ones and are skipped for emails and keys
// (never for fragments). Placeholder domains (example.com/.org/.net, *.test), GitHub noreply addresses and
// git@github.com SSH remotes are allowed.
//
//   deno task pii [--staged]
//
// The rules are the ones the Python tools/pii_check.py had, character for character: `\b` and `\w` are Unicode-aware
// (as in Python's `re`), lines split as str.splitlines() splits them, and a file that isn't UTF-8 is skipped.

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const SKIP = ["tests/fixtures/", "tests/vectors/", "LICENSE"];

// Python's Unicode \w and \b
const W = "[\\p{L}\\p{N}_]";
const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;

export const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/gu;
const ALLOWED = /(^|\.)(example\.(com|org|net)|example|invalid|test|users\.noreply\.github\.com)$/u;
export const KEYS = new RegExp(
  B +
    "(?:sk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{20,}|virlo_tkn_[A-Za-z0-9]{12,}|hf_[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}" +
    "|r8_[A-Za-z0-9]{20,}|fc-[a-f0-9]{24,}|tvly-[A-Za-z0-9-]{20,}|re_[A-Za-z0-9_]{20,}|fw_[A-Za-z0-9]{20,}" +
    "|dp\\.(?:pt|st)\\.(?:[a-z0-9_-]{2,35}\\.)?[A-Za-z0-9]{40,44}|snx_proj_[A-Za-z0-9_.-]{40,}" +
    "|sk_[a-f0-9]{30,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{20,})",
  "u",
);

const FRAGMENT = new RegExp(
  B + "([A-Za-z][A-Za-z0-9]{0,9}[_-](?:[A-Za-z0-9]{1,10}[_-])?)([A-Za-z0-9]{4,})(?:…|\\.\\.\\.)([A-Za-z0-9]{3,})" + B,
  "gu",
);
const PLACEHOLDER = new RegExp(
  `^(?:x+|X+|0+|\\.+|abcd${W}*|AbCd${W}*|ABCD${W}*|1234${W}*|wxyz|WXYZ|tail|head|last\\d?|end|beef|dead${W}*)$`,
  "u",
);
// a masked display: optional key prefix, optional visible head, an ellipsis or bullet run, a visible tail
const MASK = new RegExp(
  "(?:([A-Za-z][A-Za-z0-9]{0,9}[_-](?:[A-Za-z0-9]{1,10}[_-])?)|(?<![A-Za-z0-9_-]))([A-Za-z0-9]+)?" +
    "(…|\\.\\.\\.|[•*]{3,})([A-Za-z0-9]{3,})(?![A-Za-z0-9])",
  "gu",
);
const WORDLIKE = /^(?:[A-Z]?[a-z]+|[A-Z]{2,}s?|[a-z]{3,}(?:[A-Z][a-z]{2,})+)\d{0,3}$|^\d+$/u;
const PLACE_PART = /x{3,}|0000|abc|bcd|cde|def|wxy|xyz|123|234|345|fake|test|dead|beef/iu;
const PUBLIC = new Set(["T3BlbkFJ"]); // base64 "OpenAI": the documented constant inside OpenAI keys

const kinds = (s: string) => [/[a-z]/, /[A-Z]/, /[0-9]/].filter((p) => p.test(s)).length;

/** Letters (case-insensitive) and digits each in counting order: a1b2, AbCd, A1B, 0a1, 2b34. */
function countsUp(s: string): boolean {
  const run = (xs: string[]) => xs.every((c, i) => i === 0 || c.codePointAt(0)! - xs[i - 1].codePointAt(0)! === 1);
  const cs = Array.from(s);
  return run(cs.filter((c) => /\p{L}/u.test(c)).map((c) => c.toLowerCase())) &&
    run(cs.filter((c) => /\p{Nd}/u.test(c)));
}

function placeholderRun(s: string): boolean {
  return PUBLIC.has(s) || PLACE_PART.test(s) || countsUp(s) || new Set(s).size <= 2;
}

function randomRun(s: string | undefined): boolean {
  if (!s || placeholderRun(s) || WORDLIKE.test(s)) return false;
  return kinds(s) >= 2;
}

/** A key fragment that looks real: the visible run mixes cases/digits and isn't a placeholder. */
export function fragment(line: string): string | null {
  for (const m of line.matchAll(FRAGMENT)) {
    const mid = m[2], tail = m[3];
    if (PLACEHOLDER.test(mid) || PLACEHOLDER.test(tail) || new Set(mid).size <= 2) continue;
    if (kinds(mid) >= 2) return m[0];
  }
  for (const m of line.matchAll(MASK)) {
    const [, prefix, , dots, tail] = m;
    let head: string | undefined = m[2];
    if (!prefix && !head && dots === "...") continue; // `...name`: a spread or prose, not a mask
    if (!prefix && head && head.length < 3) continue;
    if (head && head.length < 3) head = undefined; // one or two visible head characters say nothing on their own
    if ((head && placeholderRun(head)) || placeholderRun(tail)) continue;
    if (randomRun(head) || randomRun(tail)) return m[0];
  }
  return null;
}

/** str.splitlines(): every line break Python knows, \r\n as one, no empty last line. */
export function splitlines(text: string): string[] {
  // deno-lint-ignore no-control-regex
  const lines = text.split(new RegExp("\\r\\n|[\\n\\r\\v\\f\\x1c\\x1d\\x1e\\x85\\u2028\\u2029]"));
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

async function git(args: string[], root: string): Promise<{ code: number; out: Uint8Array }> {
  const o = await new Deno.Command("git", { args: ["-C", root, ...args], stdout: "piped", stderr: "piped" }).output();
  return { code: o.code, out: o.stdout };
}

async function tracked(staged: boolean, root: string): Promise<string[]> {
  const args = staged ? ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"] : ["ls-files", "-z"];
  const r = await git(args, root);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed`);
  return new TextDecoder().decode(r.out).split("\0").filter(Boolean);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The file's text, or null when Python skipped it (not UTF-8, unreadable, a symlink in the working tree). */
async function content(name: string, staged: boolean, root: string): Promise<string | null> {
  try {
    if (staged) {
      const r = await git(["show", `:${name}`], root);
      return r.code ? null : utf8.decode(r.out);
    }
    const p = `${root}/${name}`;
    if ((await Deno.lstat(p)).isSymlink) return null;
    return utf8.decode(await Deno.readFile(p));
  } catch {
    return null;
  }
}

export async function main(argv: string[], root = ROOT, print = console.log): Promise<number> {
  const staged = argv.includes("--staged");
  const files = await tracked(staged, root);
  // recipes/ is a clone of keystand-recipes (tools/recipes.ts), not tracked here: check its tracked files too
  if (!staged && await Deno.lstat(`${root}/recipes/.git`).then(() => true, () => false)) {
    files.push(...(await tracked(false, `${root}/recipes`)).map((f) => `recipes/${f}`));
  }
  let bad = 0;
  for (const name of files) {
    const skipped = SKIP.some((s) => name.startsWith(s) || name.endsWith(s));
    const text = await content(name, staged, root);
    if (text === null) continue;
    splitlines(text).forEach((line, i) => {
      const n = i + 1;
      const f = fragment(line);
      if (f && !line.includes("@@FAKE")) { // fixtures too: a fragment is never a deliberate fake
        print(`${name}:${n}: key fragment (${Array.from(f).slice(0, 6).join("")}…)`);
        bad++;
      }
      if (skipped) return;
      for (const m of line.matchAll(EMAIL)) {
        // SSH remotes, co-author trailer, an npm specifier whose version is all digits (no mail domain is)
        if (
          !ALLOWED.test(m[1].toLowerCase()) && m[0] !== "git@github.com" && m[0] !== "noreply@anthropic.com" &&
          !(/^[0-9.]+$/.test(m[1]) && line.includes(`npm:${m[0]}`))
        ) {
          print(`${name}:${n}: email address`);
          bad++;
        }
      }
      if (KEYS.test(line)) {
        print(`${name}:${n}: key-like string`);
        bad++;
      }
    });
  }
  print(`pii check: ${bad} finding(s) in ${files.length} ${staged ? "staged" : "tracked"} files`);
  return bad ? 1 : 0;
}

if (import.meta.main) {
  // --root DIR: check another git checkout (the pre-commit hook in the recipes/ clone of keystand-recipes passes it)
  const i = Deno.args.indexOf("--root");
  Deno.exit(await main(Deno.args, i >= 0 && Deno.args[i + 1] ? Deno.args[i + 1].replace(/\/$/, "") : ROOT));
}
