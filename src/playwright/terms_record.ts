// What a sign-up asked the person to agree to, watched during a Playwright get: agreement sentences and their links,
// checkboxes as first drawn, Google's scopes, whether a card or a phone number was asked for. Read-only: nothing here
// clicks, ticks or types. The record stays on this machine (~/.keystand/terms/<site>.json) until a maintainer collects
// it with tools/terms_collect.ts. No emails, names, ids, form values, URL queries or anything key-shaped.
import { type SignUpTerms, termsFrom } from "../core/recipe/phases.ts";
import { urlOn } from "../core/pyurl.ts";
import { join } from "../core/path.ts";
import * as fs from "../core/fs.ts";

export type TermsRecord = SignUpTerms & {
  asked?: { card?: boolean; phone?: boolean };
  /** true: watched on a run that made a new account. false: a sign-in, or a run that can't tell */
  signUp: boolean;
};

interface Raw {
  agreements: { text: string; links: string[] }[];
  boxes: { question: string; tickedByDefault: boolean; required: boolean; links: string[] }[];
  scopes: string[];
  card: boolean;
  phone: boolean;
}

/** Runs in the page, so it is self-contained. Reads text and attributes only; never a field's value. */
export function lookForTerms(google: boolean): Raw {
  const flat = (t: string | null | undefined) => (t || "").replace(/\s+/g, " ").trim();
  const shown = (e: Element) => e.getClientRects().length > 0;
  const hrefs = (e: Element) =>
    Array.from(e.querySelectorAll<HTMLAnchorElement>("a[href]")).map((a) => a.href).slice(0, 12);
  const AGREE =
    /\b(by (clicking|continuing|signing|creating|using|registering|proceeding|joining)[^.]{0,80}\b(agree|accept)|you agree|i agree|i accept|google will share)\b/i;
  const out: Raw = { agreements: [], boxes: [], scopes: [], card: false, phone: false };
  for (const e of Array.from(document.querySelectorAll<HTMLElement>("p,label,span,div,small,li")).slice(0, 4000)) {
    if (out.agreements.length >= 12) break;
    const raw = e.textContent || "";
    if (raw.length > 800 || !AGREE.test(flat(raw)) || !shown(e)) continue;
    const t = flat(e.innerText);
    if (t.length > 400 || !AGREE.test(t) || /cookie/i.test(t)) continue;
    // a checkbox's own words are a box, below
    if (e.closest("label")?.querySelector("input[type=checkbox],[role=checkbox]")) continue;
    if (Array.from(e.children).some((c) => AGREE.test(flat((c as HTMLElement).innerText)))) continue;
    let box = e;
    while (
      !box.querySelector("a[href]") && box.parentElement && box.parentElement !== document.body &&
      !box.parentElement.querySelector("input,[role=checkbox]") && flat(box.parentElement.innerText).length < 400
    ) {
      box = box.parentElement;
    }
    out.agreements.push({ text: flat(box.innerText), links: hrefs(box) });
  }
  if (google) {
    for (const e of Array.from(document.querySelectorAll<HTMLElement>("li,[role=listitem]"))) {
      const t = flat(e.innerText);
      if (shown(e) && /^(see|view|read|manage|edit|create|delete|associate you|access)\b/i.test(t)) out.scopes.push(t);
    }
    return out;
  }
  for (const b of Array.from(document.querySelectorAll<HTMLElement>("input[type=checkbox],[role=checkbox]"))) {
    let l: HTMLElement | null = (b as HTMLInputElement).labels?.[0] ?? b.closest("label") ?? b.parentElement;
    for (let up = 0; l && !flat(l.innerText) && up < 3; up++) l = l.parentElement;
    const q = flat(l?.innerText || b.getAttribute("aria-label"));
    if (!q || q.length > 400 || !l || !shown(l)) continue;
    if (
      !/\b(agree|accept|terms|privacy|policy|consent|marketing|newsletter|updates|emails|offers|18|older)\b/i.test(q)
    ) {
      continue;
    }
    out.boxes.push({
      question: q,
      tickedByDefault: (b as HTMLInputElement).checked === true || b.getAttribute("aria-checked") === "true",
      required: (b as HTMLInputElement).required === true || b.getAttribute("aria-required") === "true",
      links: hrefs(l),
    });
  }
  for (const e of Array.from(document.querySelectorAll<HTMLElement>("input,iframe"))) {
    if (!shown(e) || (e as HTMLInputElement).type === "hidden") continue;
    const w = [
      ...["name", "id", "placeholder", "autocomplete", "aria-label", "title", "type"].map((a) => e.getAttribute(a)),
      (e as HTMLInputElement).labels?.[0]?.innerText,
    ].join(" ").replace(/[_-]+/g, " ");
    if (/\bcc (number|csc|exp)|\bcard ?(number|details)|\bcvc\b|secure (card|payment) (number )?input/i.test(w)) {
      out.card = true;
    }
    if (e.tagName === "INPUT" && /\btel\b|\bphone\b|\bmobile number\b/i.test(w)) out.phone = true;
  }
  return out;
}

const EMAILISH = /[^\s@]+@[^\s@]+/;
const KEYISH = /\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}\b|[A-Za-z0-9_-]{32,}|\d{6,}|[*•]{3,}/;

/** A sentence that may be kept, or null. `mine` are words of the person's own address: a text naming them is dropped. */
function safeText(t: unknown, mine: string[]): string | null {
  const s = String(t ?? "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!s || EMAILISH.test(s) || KEYISH.test(s)) return null;
  const low = s.toLowerCase();
  return mine.some((w) => new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, "u").test(low)) ? null : s;
}

function safeLinks(l: unknown): string[] {
  const out = (Array.isArray(l) ? l : []).flatMap((x) => {
    try {
      const u = new URL(String(x));
      const at = u.origin + u.pathname;
      return u.protocol === "https:" && !u.username && !u.password && !EMAILISH.test(decodeURIComponent(u.pathname)) &&
          !KEYISH.test(u.pathname)
        ? [at]
        : [];
    } catch {
      return [];
    }
  });
  return [...new Set(out)];
}

/** Every field re-made from what may be kept; null when nothing is left. Also what the helper runs on a runner's answer. */
export function cleanRecord(x: unknown, mine: string[] = []): TermsRecord | null {
  // deno-lint-ignore no-explicit-any
  const r = x as any;
  if (!r || typeof r !== "object" || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.seen))) return null;
  const list = (v: unknown) => Array.isArray(v) ? v.slice(0, 20) : [];
  const t = termsFrom({
    google: list(r.google).flatMap((g: unknown) => safeText(g, mine) ?? []),
    agreements: list(r.agreements).flatMap((a) => {
      const text = safeText(a?.text, mine);
      return text ? [{ text, links: safeLinks(a.links) }] : [];
    }),
    boxes: list(r.boxes).flatMap((b) => {
      const question = safeText(b?.question, mine);
      return question
        ? [{ question, tickedByDefault: !!b.tickedByDefault, required: !!b.required, links: safeLinks(b.links) }]
        : [];
    }),
  }, String(r.seen));
  const asked: { card?: boolean; phone?: boolean } = {};
  for (const k of ["card", "phone"] as const) if (typeof r.asked?.[k] === "boolean") asked[k] = r.asked[k];
  if (!t && !Object.values(asked).some(Boolean)) return null;
  return {
    ...(t ?? { seen: String(r.seen), google: [], agreements: [], boxes: [] }),
    ...(Object.keys(asked).length ? { asked } : {}),
    signUp: r.signUp === true,
  };
}

/** Whether a run's fixed-word sign-in steps show that it made a new account. Stricter than accountOf: accepted terms
 * alone may be changed terms on an old account, and a Google consent alone may be a grant given again. */
export function madeAccount(steps: readonly string[] | null | undefined): boolean {
  const any = (re: RegExp) => (steps ?? []).some((x) => re.test(x));
  return any(/-> signup-link\/clicked$|-> onboarding\/clicked$|^welcome: finished the site's sign-up form$/) ||
    (any(/-> consent\/clicked$/) && any(/-> terms\/clicked|^welcome: (?!stopped)/));
}

/** Collects over a run. `look` never throws and gives up after `ms`; after a few slow answers it stops asking. */
export function termsWatch(domains: string[], email?: string, ms = 800) {
  const agreements = new Map<string, Raw["agreements"][number]>();
  const boxes = new Map<string, Raw["boxes"][number]>();
  const scopes = new Set<string>();
  let card = false, phone = false, site = false, slow = 0;
  return {
    async look(page: unknown): Promise<void> {
      if (slow >= 3) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // deno-lint-ignore no-explicit-any
        const p = page as any;
        const u = new URL(String(p.url()));
        const google = u.protocol === "https:" && u.hostname === "accounts.google.com";
        if (google ? !/consent|oauth/i.test(u.pathname) : !urlOn(u.href, domains)) return;
        const r = await Promise.race<Raw | null>([
          p.evaluate(lookForTerms, google),
          new Promise<null>((ok) => timer = setTimeout(() => ok(null), ms)),
        ]);
        if (!r || !Array.isArray(r.agreements)) {
          slow++;
          return;
        }
        for (const a of r.agreements) if (!agreements.has(a.text)) agreements.set(a.text, a);
        // the first sight of a box is its default: a later look may see it ticked by the run
        for (const b of r.boxes) if (!boxes.has(b.question)) boxes.set(b.question, b);
        for (const s of r.scopes) scopes.add(s);
        card ||= r.card === true;
        phone ||= r.phone === true;
        site ||= !google;
      } catch {
        /* observing never fails a get */
      } finally {
        clearTimeout(timer);
      }
    },
    /** `finished`: the run got to its key, so a card or phone field that was never seen was not asked for. */
    record(steps: readonly string[] | null, finished: boolean, now = new Date()): TermsRecord | null {
      if (!steps) return null; // a session was already there: nothing was asked of anyone
      const signUp = madeAccount(steps);
      const no = signUp && finished && site && slow === 0;
      const mine = (email ?? "").split("@")[0].toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 3);
      return cleanRecord({
        seen: now.toISOString().slice(0, 10),
        google: [...scopes],
        agreements: [...agreements.values()],
        boxes: [...boxes.values()],
        asked: { ...(card || no ? { card } : {}), ...(phone || no ? { phone } : {}) },
        signUp,
      }, mine);
    },
  };
}

export const termsPath = (home: string, site: string) => join(home, "terms", `${site}.json`);

/** Writes ~/.keystand/terms/<site>.json (0600). A sign-in never replaces what a real sign-up recorded. Never throws. */
export async function saveTermsRecord(home: string, site: string, x: unknown): Promise<boolean> {
  try {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(site)) return false;
    const rec = cleanRecord(x);
    if (!rec) return false;
    const path = termsPath(home, site);
    if (!rec.signUp) {
      try {
        if (JSON.parse(await fs.readText(path))?.signUp === true) return false;
      } catch { /* none, or unreadable */ }
    }
    await fs.mkdirp(join(home, "terms"), 0o700);
    await fs.writeAtomic0600(path, JSON.stringify(rec, null, 2) + "\n");
    return true;
  } catch {
    return false;
  }
}
