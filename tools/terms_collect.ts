// Maintainer: put what real sign-ups asked for into keystand-recipes, where the feed reads it.
//   deno run -A tools/terms_collect.ts <site...> [--recipes DIR]
// Reads ~/.keystand/terms/<site>.json (KEYSTAND_HOME overrides) and writes phases.signUp.terms in DIR/phases/<site>.json,
// or DIR/signup-terms/<site>.json for a site with no phases file (DIR: a keystand-recipes clone; default this checkout's
// recipes/). Refuses a sign-in-only record, a site with no recipe and anything the pii check's patterns find. Nothing is
// committed or pushed.
import { parseTerms } from "../src/core/recipe/phases.ts";
import { cleanRecord, termsPath } from "../src/playwright/terms_record.ts";
import * as fs from "../src/core/fs.ts";
import { EMAIL, fragment, KEYS } from "./pii_check.ts";

/** One site: what was written, or why not. */
export async function collect(home: string, dir: string, site: string): Promise<string | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(site)) return "not a site name";
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readText(termsPath(home, site)));
  } catch {
    return "no readable local record";
  }
  if ((raw as { signUp?: unknown })?.signUp !== true) return "only seen on a sign-in, not a real sign-up";
  const rec = cleanRecord(raw);
  const terms = rec && parseTerms(rec);
  if (!rec || !terms) return "the record has no agreement, box or Google scope";
  if (JSON.stringify(rec) !== JSON.stringify(cleanRecord(rec))) return "the record is not stable under cleaning";
  const given = raw as Record<string, unknown[]>;
  for (const k of ["google", "agreements", "boxes"] as const) {
    if ((given[k]?.length ?? 0) !== rec[k].length) return `${k}: something in it may not be kept (email, id or key)`;
  }
  const text = JSON.stringify(raw, null, 1);
  if ([...text.matchAll(EMAIL)].length || text.split("\n").some((l) => KEYS.test(l) || fragment(l))) {
    return "fails the pii check";
  }
  const path = `${dir}/phases/${site}.json`;
  const out = { ...terms, ...(rec.asked ? { asked: rec.asked } : {}) };
  if (!await fs.exists(path)) {
    if (!await fs.exists(`${dir}/${site}.json`)) return `no recipe for ${site} in ${dir}`;
    await fs.mkdirp(`${dir}/signup-terms`);
    await fs.writeText(`${dir}/signup-terms/${site}.json`, JSON.stringify(out, null, 2) + "\n");
    return null;
  }
  const p = JSON.parse(await fs.readText(path));
  if (!p?.phases?.signUp || typeof p.phases.signUp !== "object") return `phases/${site}.json has no phases.signUp`;
  p.phases.signUp.terms = out;
  await fs.writeText(path, JSON.stringify(p, null, 2) + "\n");
  return null;
}

if (import.meta.main) {
  const args = [...Deno.args];
  const i = args.indexOf("--recipes");
  const dir = i >= 0 ? args.splice(i, 2)[1] : new URL("../recipes", import.meta.url).pathname;
  if (!args.length || !dir) {
    console.error("usage: terms_collect.ts <site...> [--recipes DIR]");
    Deno.exit(2);
  }
  const home = Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
  fs.allow(home);
  fs.allow(dir);
  let bad = 0;
  for (const site of args) {
    const why = await collect(home, dir, site);
    if (why) bad++;
    console.log(why ? `${site}: refused: ${why}` : `${site}: written`);
  }
  Deno.exit(bad ? 1 : 0);
}
