// lint_files() in keystand-py (the Python build): lint each file, then the library-wide check (every envVar/envAlias
// is claimed by one recipe only). v2 files get lint_v2; v1 files get Python's exact rules (plus the trust
// rules with `strict`).
import * as fs from "../fs.ts";
import { basename, stem } from "../path.ts";
import { claimedVars, type LintResult } from "./lint_v1.ts";
import { lintAny, type V2Opts } from "./lint_v2.ts";

export async function lintFiles(
  paths: string[],
  opts: V2Opts & { strict?: boolean } = {},
): Promise<Map<string, LintResult>> {
  const out = new Map<string, LintResult>();
  const seen = new Map<string, string>();
  for (const f of paths) {
    let r: unknown;
    try {
      r = JSON.parse(await fs.readText(f));
    } catch (e) {
      const kind = e instanceof SyntaxError
        ? "JSONDecodeError"
        : e instanceof Deno.errors.NotFound
        ? "FileNotFoundError"
        : e instanceof Deno.errors.PermissionDenied
        ? "PermissionError"
        : e instanceof TypeError
        ? "UnicodeDecodeError"
        : "OSError";
      out.set(f, [[`not valid JSON (${kind})`], []]);
      continue;
    }
    const res = lintAny(r, stem(f), opts);
    out.set(f, res);
    for (const v of claimedVars(r)) {
      if (seen.has(v)) res[0].push(`envVar: ${v} is also used by ${basename(seen.get(v)!)}`);
      else seen.set(v, f);
    }
  }
  return out;
}
