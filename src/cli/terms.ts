// `keystand terms <site> [--json]`: what signing up for a site's API key means agreeing to, as seen on a real sign-up
// (recipes/phases/<site>.json, phases.signUp.terms), or else as its public sign-up page says it (recipes/terms/<site>.json). Read-only. A site nobody watched is "not recorded", never "nothing".
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { verifyBundle } from "../core/feed.ts";
import { parseTerms, type SignUpTerms } from "../core/recipe/phases.ts";

const SITE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SHARES: Record<string, string> = {
  "openid": "your Google account id",
  "email": "your email address",
  "profile": "your name and profile photo",
  "https://www.googleapis.com/auth/userinfo.email": "your email address",
  "https://www.googleapis.com/auth/userinfo.profile": "your name and profile photo",
};
// recorded from a web page: nothing in it may move the cursor or recolour the terminal
const plain = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, " ");

export function termsLines(site: string, t: SignUpTerms | null): string[] {
  if (!t) return [`We haven't recorded a new sign-up on ${site} yet, so we don't know what it asks you to agree to.`];
  const out = [`Signing up for ${site}:`, ""];
  if (t.google.length) {
    out.push("  With Google, it gets");
    for (const s of new Set(t.google.map((g) => SHARES[g] ?? plain(g)))) out.push(`    - ${s}`);
    out.push("");
  }
  if (t.agreements.length) {
    out.push("  You accept");
    for (const a of t.agreements) {
      out.push(`    "${plain(a.text)}"`);
      for (const l of a.links) out.push(`      ${plain(l)}`);
    }
    out.push("");
  }
  if (t.boxes.length) {
    out.push("  Checkboxes");
    for (const b of t.boxes) {
      out.push(
        `    - ${plain(b.question)} (${b.required ? "required" : "optional"}${
          b.tickedByDefault ? ", ticked by default" : ""
        })`,
      );
      for (const l of b.links) out.push(`      ${plain(l)}`);
    }
    out.push("");
  }
  const how = t.from === "page" ? "Read from its sign-up page" : "Seen on a real sign-up";
  out.push(`  ${how}, ${plain(t.seen)}. Sites change their terms.`);
  return out;
}

/** The user's and the checkout's recipe folders first, then the signed feed (verified on every read). */
export async function loadTerms(
  site: string,
  dirs: (string | null)[],
  feedDir: string | null = null,
  trusted?: Record<string, string>,
): Promise<SignUpTerms | null> {
  for (const d of dirs) {
    if (!d) continue;
    try {
      const t = JSON.parse(await fs.readText(join(d, "phases", `${site}.json`)))?.phases?.signUp?.terms;
      if (t && typeof t === "object") return t as SignUpTerms;
    } catch { /* not in this folder */ }
  }
  for (const d of dirs) {
    if (!d) continue;
    try {
      const t = JSON.parse(await fs.readText(join(d, "terms", `${site}.json`)));
      if (Array.isArray(t?.agreements) && Array.isArray(t.google) && Array.isArray(t.boxes)) {
        return { ...t, from: "page" } as SignUpTerms;
      }
    } catch { /* not in this folder */ }
  }
  if (feedDir) {
    try {
      const path = join(feedDir, "recipes.json");
      const data = new TextEncoder().encode(await fs.readText(path));
      const b = await verifyBundle(data, await fs.readText(`${path}.sig`), trusted);
      if (b.terms && Object.hasOwn(b.terms, site)) return parseTerms(b.terms[site]);
    } catch { /* no feed yet, or one that doesn't verify */ }
  }
  return null;
}

export async function cmdTerms(
  args: string[],
  json: boolean,
  dirs: (string | null)[],
  out: (s: string) => void,
  err: (s: string) => void,
  feedDir: string | null = null,
  trusted?: Record<string, string>,
): Promise<number> {
  const site = args[0];
  if (args.length !== 1 || !SITE.test(site)) {
    err("usage: keystand terms <site> [--json]");
    return 1;
  }
  const t = await loadTerms(site, dirs, feedDir, trusted);
  if (json) out(JSON.stringify({ schema: "keystand.terms/1", site, recorded: !!t, terms: t }, null, 2));
  else for (const l of termsLines(site, t)) out(l);
  return 0;
}
