// `keystand terms <site> [--full] [--json]`: a brief view in our own words (nothing quoted from the page), or with --full the recorded wording. What signing up for a site's API key means agreeing to, as seen on a real sign-up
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

// The brief view. Every word below is ours: what was recorded from the page is only classified, never printed.
const DOCS: [string, RegExp][] = [
  ["Acceptable Use", /acceptable|\baup\b|(usage|use)[-_ ]polic/],
  ["DPA", /\bdpa\b|data[-_ ]processing/],
  ["Cookies", /cookie/],
  ["Privacy", /privacy/],
  ["Terms", /terms|\btos\b|\btou\b|conditions|service[-_ ]agreement/],
];
const DOC_ORDER = ["Terms", "Privacy", "Acceptable Use", "DPA", "Cookies"];
const SCOPES: Record<string, string[]> = {
  "openid": ["Google account id"],
  "email": ["email"],
  "profile": ["name", "photo"],
  "https://www.googleapis.com/auth/userinfo.email": ["email"],
  "https://www.googleapis.com/auth/userinfo.profile": ["name", "photo"],
};
const SCOPE_ORDER = ["name", "email", "photo", "Google account id"];
const BOXES = {
  "age": /\bage\b|\bolder\b|\badult\b|years old|\b(13|16|18|21)\b/,
  "business use": /business|company|organi[sz]ation|commercial|professional/,
  "terms": /terms|privacy|policy|agree|accept/,
  "marketing": /news|marketing|updates|offers|promo|subscribe|receive|e-?mails? (about|from)/,
};
export type BoxKind = keyof typeof BOXES | "other";
const UNKNOWN = "not checked yet";

export function documentKind(s: string): string | null {
  const t = s.toLowerCase();
  return DOCS.find(([, re]) => re.test(t))?.[0] ?? null;
}

export function boxKinds(question: string): BoxKind[] {
  const q = question.toLowerCase();
  const k = (Object.keys(BOXES) as (keyof typeof BOXES)[]).filter((x) => BOXES[x].test(q));
  return k.length ? k : ["other"];
}

export interface TermsSummary {
  from: "page" | "sign-up";
  seen: string | null;
  google: boolean;
  accept: string[];
  theyGet: string;
  confirm: string;
  marketing: string;
  cardPhone: string;
}

const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const field = (x: unknown, k: string): unknown => x && typeof x === "object" ? (x as Record<string, unknown>)[k] : null;

function documents(agreements: unknown[]): string[] {
  const kinds = new Set<string>(), other = new Set<string>();
  for (const a of agreements) {
    const links = list(field(a, "links")).map(String);
    for (const l of links) {
      let path = "";
      try {
        path = new URL(l).pathname;
      } catch { /* counted as other */ }
      const k = documentKind(path);
      if (k) kinds.add(k);
      else other.add(l);
    }
    if (!links.length) {
      const text = String(field(a, "text") ?? "").toLowerCase();
      const found = DOCS.filter(([, re]) => re.test(text));
      for (const [k] of found) kinds.add(k);
      if (!found.length) other.add(`text:${text}`);
    }
  }
  const out = DOC_ORDER.filter((k) => kinds.has(k));
  if (other.size) out.push(`other document (${other.size})`);
  return out;
}

/** What a record says, in fixed words. Anything it didn't see is "not checked yet", never "none" or "not asked". */
export function termsSummary(t: SignUpTerms): TermsSummary {
  const page = t.from === "page";
  const scopes = [...new Set(list(t.google).map(String))];
  const known = new Set(scopes.flatMap((s) => Object.hasOwn(SCOPES, s) ? SCOPES[s] : []));
  const unknown = scopes.filter((s) => !Object.hasOwn(SCOPES, s)).length;
  const gets = SCOPE_ORDER.filter((w) => known.has(w));
  if (unknown) gets.push(`other Google data (${unknown})`);

  const boxes = list(t.boxes).map((b) => ({
    kinds: boxKinds(String(field(b, "question") ?? "")),
    ticked: field(b, "tickedByDefault") === true,
  }));
  const has = (k: BoxKind) => boxes.filter((b) => b.kinds.includes(k));
  const confirms: string[] = [];
  if (has("age").length) confirms.push("your age");
  if (has("business use").length) confirms.push("business use");
  if (has("terms").some((b) => !b.kinds.includes("marketing"))) confirms.push("the terms");
  if (has("other").length) confirms.push(`other box (${has("other").length})`);
  let confirm = confirms.join(" · ");
  if (page) confirm = confirm ? `${confirm} · more ${UNKNOWN}` : UNKNOWN;
  else if (!confirm) confirm = "nothing else (no age or business box)";

  const mk = has("marketing"), ticked = mk.filter((b) => b.ticked).length;
  const otherTicked = has("other").filter((b) => b.ticked).length;
  let marketing: string;
  if (ticked) marketing = `ticked by default (${ticked})`;
  else if (page) marketing = mk.length ? `a box, not ticked · more ${UNKNOWN}` : UNKNOWN;
  else if (otherTicked) marketing = `not recognised · other box ticked by default (${otherTicked})`;
  else marketing = "none ticked";

  const ask = (k: "card" | "phone") => page ? undefined : field(t.asked, k);
  const say = (v: unknown) => v === true ? "asked" : v === false ? "not asked" : UNKNOWN;
  const card = say(ask("card")), phone = say(ask("phone"));
  const cardPhone = card === phone ? (card === "asked" ? "both asked" : card) : `card ${card} · phone ${phone}`;

  return {
    from: page ? "page" : "sign-up",
    seen: /^\d{4}-\d{2}-\d{2}$/.test(String(t.seen)) ? String(t.seen) : null,
    google: !page && scopes.length > 0,
    accept: documents(list(t.agreements)),
    theyGet: !page && gets.length
      ? gets.every((g) => !g.startsWith("other")) ? `your ${gets.join(", ")}` : gets.join(", ")
      : UNKNOWN,
    confirm,
    marketing,
    cardPhone,
  };
}

const NAMES: Record<string, string> = {
  elevenlabs: "ElevenLabs",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  github: "GitHub",
  e2b: "E2B",
  fal: "fal",
};
const siteName = (site: string) =>
  Object.hasOwn(NAMES, site) ? NAMES[site] : site.charAt(0).toUpperCase() + site.slice(1);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function day(seen: string | null): string {
  const [y, m, d] = (seen ?? "").split("-").map(Number);
  return MONTHS[m - 1] && d ? `${d} ${MONTHS[m - 1]} ${y}` : "date unknown";
}

export function briefLines(site: string, t: SignUpTerms | null): string[] {
  if (!t) return termsLines(site, null);
  const s = termsSummary(t);
  const row = (k: string, v: string) => `  ${k.padEnd(14)}${v}`;
  const how = s.from === "page" ? "Read from its sign-up page" : "Seen on a real sign-up";
  return [
    `${siteName(site)} · signing up${s.google ? " with Google" : ""}`,
    "",
    row("You accept", s.accept.length ? s.accept.join(" · ") : UNKNOWN),
    row("They get", s.theyGet),
    row("You confirm", s.confirm),
    row("Marketing", s.marketing),
    row("Card / phone", s.cardPhone),
    "",
    `  ${how}, ${day(s.seen)}    keystand terms ${site} --full`,
  ];
}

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
  full = false,
): Promise<number> {
  const site = args[0];
  if (args.length !== 1 || !SITE.test(site)) {
    err("usage: keystand terms <site> [--full] [--json]");
    return 1;
  }
  const t = await loadTerms(site, dirs, feedDir, trusted);
  if (json) {
    out(
      JSON.stringify(
        { schema: "keystand.terms/1", site, recorded: !!t, terms: t, summary: t && termsSummary(t) },
        null,
        2,
      ),
    );
  } else for (const l of full ? termsLines(site, t) : briefLines(site, t)) out(l);
  return 0;
}
