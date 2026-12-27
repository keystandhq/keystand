// Which row on a site's keys list is our key (docs/revoke-simple.md; decided 2026-12-18 by the maintainer).
// Plain tools, in order; the first tool that points at exactly one row wins; several rows on one tool go to whichever has
// the most tools agreeing; a tie is refused with the candidates listed. No veto, no similarity bands, no nonce.
// Pure: strings in, a decision out. It never sees a key: only names, masks the site shows, ids and row words.

/** What the page shows of one row: every string it holds, each on its own (text nodes, aria-labels, titles, data
 * attributes, link targets), plus the row's whole text. */
export interface RowEvidence {
  index: number;
  pieces: string[];
  /** the masked display the page read from the row, if any */
  display?: string | null;
}

/** What the ledger knows about the key. */
export interface Known {
  siteKeyId?: string | null;
  name?: string | null;
  display?: string | null;
  /** where the new row was in the list at the mint: its index and the row count then */
  position?: { index: number; count: number } | null;
  /** navmodel-engine (dev branch only, off unless the helper runs with KEYSTAND_NAV_SLOT=1): a one-slot site's row words
   * (recipe revoke.slot, e.g. Healthchecks' "API key": the site holds one key of that kind and shows no name or usable
   * mask). The helper sets it ONLY after the stored key answered its check 2xx just now, which proves the slot holds our
   * key; the recipe alone never sets it. */
  slot?: string | null;
}

export type Tool = "id" | "name-whole" | "name-cut" | "name-rand" | "name" | "mask" | "slot" | "new-row" | "only-row";
/** The order the tools are tried in. `id` (the site's own key id, from the create response or a row's own attributes) and
 * `name-rand` (the unique random part of our generated name, when the site cut the rest) point at exactly one row or
 * none: two rows are a tie, never a pick by score (decided 2026-12-18). */
export const ORDER: Tool[] = [
  "id",
  "name-whole",
  "name-cut",
  "name-rand",
  "name",
  "mask",
  "slot",
  "new-row",
  "only-row",
];
const UNIQUE: Tool[] = ["id", "name-rand", "slot"];
const WEIGHT: Record<Tool, number> = {
  id: 1,
  "name-whole": 0.6,
  "name-cut": 0.45,
  "name-rand": 0.5,
  name: 0.3,
  mask: 0.4,
  slot: 0.4,
  "new-row": 0.2,
  "only-row": 0.15,
};
/** A match counts as clear (no question) only when one of these points at the picked row AND at no other row on the
 * page: the site's id, or our name (whole, cut, or its unique random part) in exactly one row. The mask only agrees,
 * never decides alone (decided 2026-12-20 by the maintainer, after the 2026-12-20 security review, finding 4): a site
 * that shows every key as the same prefix and bullets makes the user's own key look exactly like ours. A partial name
 * (ours inside a longer name), the mask and the position tools are below the bar: the low-probability question. */
export const CLEAR: Tool[] = ["id", "name-whole", "name-cut", "name-rand"];
/** What says a row is still ours after a delete (a lookalike with a longer name is not). */
export const STILL_OURS: Tool[] = ["id", "name-whole", "name-cut", "name-rand", "mask", "slot"];

export interface Pick {
  index: number;
  tools: Tool[];
  score: number;
  /** the tool that chose it first */
  by: Tool;
}
export type Decision =
  | { action: "pick"; pick: Pick; clear: boolean }
  | { action: "tie"; candidates: Pick[] }
  | { action: "none" };

/** Lower case, no zero-width or other invisible format characters, one space for any run of white space. */
export function norm(s: string): string {
  return String(s ?? "").normalize("NFKC").replace(/[\p{Cf}]/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}
const squash = (s: string) => norm(s).replace(/\s+/g, "");
const NAME_CHAR = /[\p{L}\p{N}\p{M}\p{Pd}_]/u;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Is `name` in `piece` with no name character drawn against it (not "ours-2", not "xours")? */
export function wholeIn(piece: string, name: string): boolean {
  const t = norm(piece), n = norm(name);
  if (!n) return false;
  for (let i = t.indexOf(n); i >= 0; i = t.indexOf(n, i + 1)) {
    const b = t[i - 1] ?? "", a = t[i + n.length] ?? "";
    if (b && NAME_CHAR.test(b)) continue;
    if (a && NAME_CHAR.test(a)) continue;
    if (/^[.:/@+~][\p{L}\p{N}]/u.test(t.slice(i + n.length, i + n.length + 2))) continue;
    return true;
  }
  return false;
}

/** The start of our name followed by an ellipsis ("keystand-k-dee…"): a truncated name. 8+ characters of it, or all of it. */
export function cutIn(piece: string, name: string): boolean {
  const n = norm(name), t = norm(piece);
  if (n.length < 8) return false;
  const re = /([^\s…]{8,}?)(?:…|\.{2,})/gu;
  for (const m of t.matchAll(re)) {
    const start = m[1];
    if (n.startsWith(start) && start.length < n.length) return true;
  }
  return false;
}

/** The random part of a name Keystand generated (ks-k7f2-myapp, ks_k7f2_myapp): "ks-k7f2". Names of the older formats
 * have none (they keep matching by the other tools). */
export function randPart(name: string): string | null {
  const m = /^ks([-_])([a-z0-9]{4})(?:[-_]|$)/.exec(norm(name));
  return m && /[a-z]/.test(m[2]) && /\d/.test(m[2]) ? `ks${m[1]}${m[2]}` : null;
}

/** Is that random part in `piece`, with no letter or digit drawn against either side? A site may show the name with
 * its dash or underscore turned into the other, a dot or a space, or dropped ("ks k7f2 myapp", "ksk7f2myapp"): all
 * count. With the separator dropped, the rest of the name may follow glued on; with one kept, nothing may be glued. */
export function randIn(piece: string, part: string): boolean {
  const t = norm(piece);
  const m = /^ks[-_]([a-z0-9]{4})$/.exec(part);
  if (!m) return false;
  const re = new RegExp(`(?<![a-z0-9])ks(?:([-_. ])${m[1]}(?![a-z0-9])|${m[1]})`, "g");
  return re.test(t);
}

/** The mask the ledger kept fits what the row shows (equal, half of a one-piece mask, or inside a piece). */
function maskFits(row: RowEvidence, display: string): boolean {
  const d = squash(display);
  if (d.length < 5) return false;
  if (row.display && squash(row.display) === d) return true;
  if (row.display) {
    const r = squash(row.display);
    const m = /^(.*?[•*·●]{3,})(?:\.{3}|…)(.+)$/u.exec(r);
    if (m && (d === m[1] || d === "..." + m[2] || d === "…" + m[2])) return true;
  }
  return row.pieces.some((p) => squash(p).includes(d));
}

/** Which tools point at each row. */
export function toolsFor(rows: RowEvidence[], k: Known): Map<number, Tool[]> {
  const out = new Map<number, Tool[]>();
  const name = norm(k.name ?? "");
  const id = String(k.siteKeyId ?? "").trim();
  const rand = k.name ? randPart(k.name) : null;
  const slot = norm(k.slot ?? "");
  for (const r of rows) {
    const t: Tool[] = [];
    // the id as a whole word: in text, a link, a data attribute, an aria-label or the row's own id. A longer id around it is
    // another key's.
    if (id.length >= 6 && r.pieces.some((p) => new RegExp(`(^|[^A-Za-z0-9_-])${esc(id)}($|[^A-Za-z0-9_-])`).test(p))) {
      t.push("id");
    }
    if (rand && r.pieces.some((p) => randIn(p, rand))) t.push("name-rand");
    if (name) {
      const whole = r.pieces.some((p) => wholeIn(p, name));
      const cut = r.pieces.some((p) => cutIn(p, name));
      // anywhere: also glued to a prefix or suffix, or split by white space inside the row's text
      const any = whole || cut || r.pieces.some((p) => squash(p).includes(squash(name)));
      if (whole) t.push("name-whole");
      if (cut) t.push("name-cut");
      if (any) t.push("name");
    }
    if (k.display && maskFits(r, k.display)) t.push("mask");
    // the slot row: one piece that IS the slot's words (not "API key (read-only)"), and the row still shows a key (a masked
    // display or a run of mask characters); after the delete the row says "not set" and is no longer ours
    if (
      slot && r.pieces.some((p) => norm(p) === slot) && (!!r.display || r.pieces.some((p) => /[*•●·]{3,}/u.test(p)))
    ) {
      t.push("slot");
    }
    if (k.position && k.position.count === rows.length && k.position.index === r.index) t.push("new-row");
    if (rows.length === 1) t.push("only-row");
    out.set(r.index, ORDER.filter((x) => t.includes(x)));
  }
  return out;
}

const scoreOf = (tools: Tool[]) => Math.min(1, Math.round(tools.reduce((s, t) => s + WEIGHT[t], 0) * 100) / 100);

/** The tools that say a row carries OUR identity: the site's id, our name (whole, cut, partial or its random part) or our
 * mask. The position tools (`new-row`, `only-row`) say nothing about whose key a row is. */
export const IDENTITY: Tool[] = ["id", "name-whole", "name-cut", "name-rand", "name", "mask", "slot"];

/** Does the ledger know anything a row could be matched by (a name, a site id the id tool can use, a mask)? */
export function hasEvidence(k: Known): boolean {
  return !!norm(k.name ?? "") || String(k.siteKeyId ?? "").trim().length >= 6 || squash(k.display ?? "").length >= 5;
}

export function decide(rows: RowEvidence[], k: Known): Decision {
  const tools = toolsFor(rows, k);
  // The only row left that is not ours (decided 2026-12-21 by the maintainer): a list that loaded with one row, which
  // shows neither our site id, nor our name (or its random part), nor our mask, is the user's own key. Ours is not
  // there: "none" (not found on the site, assumed already deleted), never a pick by position. Only a ledger row with no
  // name, id or mask at all still lets the position tools point at the one row (and that asks).
  if (rows.length === 1 && hasEvidence(k) && !tools.get(rows[0].index)!.some((x) => IDENTITY.includes(x))) {
    return { action: "none" };
  }
  const pick = (index: number, by: Tool): Pick => {
    const t = tools.get(index) ?? [];
    return { index, tools: t, score: scoreOf(t), by };
  };
  // clear: a CLEAR tool on the picked row that is on no other row (our name in two rows, told apart by the mask, asks)
  const isClear = (p: Pick) =>
    p.tools.some((x) => CLEAR.includes(x) && rows.filter((r) => tools.get(r.index)!.includes(x)).length === 1);
  for (const tool of ORDER) {
    const hits = rows.filter((r) => tools.get(r.index)!.includes(tool));
    if (!hits.length) continue;
    // the name tools are one family: whole, cut or partial all say "our name is in the row"; a partial name in one row is
    // not outranked by nothing, and a whole one outranks it through the count below
    if (hits.length === 1) {
      const p = pick(hits[0].index, tool);
      return { action: "pick", pick: p, clear: isClear(p) };
    }
    if (UNIQUE.includes(tool)) return { action: "tie", candidates: hits.map((r) => pick(r.index, tool)) };
    const ranked = hits.map((r) => pick(r.index, tool)).sort((a, b) => b.score - a.score);
    const best = ranked.filter((p) => p.tools.length === ranked[0].tools.length && p.score === ranked[0].score);
    if (best.length === 1) return { action: "pick", pick: best[0], clear: isClear(best[0]) };
    return { action: "tie", candidates: best };
  }
  return { action: "none" };
}

/** Is our row (or a row that still looks like it) on the list? After a delete: only a row that shows our id, our name
 * whole or cut, or our mask counts; a longer name beside it does not. */
export function stillOurs(rows: RowEvidence[], k: Known): boolean {
  const tools = toolsFor(rows, k);
  return rows.some((r) => tools.get(r.index)!.some((t) => STILL_OURS.includes(t)));
}

/** Row words for a report: cut short, anything key-like replaced. Never a key. */
export function words(s: string): string {
  return String(s ?? "").replace(/[A-Za-z0-9_\-.]{24,}/g, "[KEY]").replace(/\s+/g, " ").trim().slice(0, 80);
}
