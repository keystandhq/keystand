// Selector alternatives in Chrome DevTools Recorder / @puppeteer/replay syntax:
//   aria/<accessible name>            aria/<name>[role="button"]
//   text/<visible text>               xpath/<expr>        pierce/<css>        <css> (no prefix)
// An alternative is one string or a chain (shadow roots / frames). Pure: bundled into the extension.
import type { SelectorAlt } from "./types.ts";

export type SelKind = "aria" | "text" | "xpath" | "pierce" | "css";

export interface ParsedSel {
  kind: SelKind;
  value: string; // the name / text / expression, without prefix (and without the [role] suffix for aria)
  role?: string;
  chain: boolean; // more than one string (shadow DOM / frame chain)
}

const ARIA_ROLE = /^(.*)\[role="([a-z]+)"\]$/s;

export function parseOne(s: string): Omit<ParsedSel, "chain"> {
  if (s.startsWith("aria/")) {
    const rest = s.slice(5);
    const m = rest.match(ARIA_ROLE);
    return m ? { kind: "aria", value: m[1], role: m[2] } : { kind: "aria", value: rest };
  }
  if (s.startsWith("text/")) return { kind: "text", value: s.slice(5) };
  if (s.startsWith("xpath/")) return { kind: "xpath", value: s.slice(6) };
  if (s.startsWith("pierce/")) return { kind: "pierce", value: s.slice(7) };
  return { kind: "css", value: s };
}

/** The last string of an alternative decides its kind (earlier ones walk into shadow roots / frames). */
export function parseAlt(a: SelectorAlt): ParsedSel {
  const parts = Array.isArray(a) ? a : [a];
  return { ...parseOne(parts[parts.length - 1] ?? ""), chain: parts.length > 1 };
}

export const aria = (name: string, role?: string) => role ? `aria/${name}[role="${role}"]` : `aria/${name}`;
export const text = (t: string) => `text/${t}`;

const RANK: Record<SelKind, number> = { aria: 0, text: 1, css: 2, xpath: 2, pierce: 2 };

/** True if alternatives come in the preferred order: aria, then text, then CSS/xpath/pierce. */
export function inPreferredOrder(alts: SelectorAlt[]): boolean {
  let last = 0;
  for (const a of alts) {
    const r = RANK[parseAlt(a).kind];
    if (r < last) return false;
    last = r;
  }
  return true;
}

/** Build the alternative list from what a recorder/snapshot knows about an element. */
export function buildSelectors(o: { role?: string; name?: string; text?: string; css?: string[] }): string[][] {
  const out: string[][] = [];
  if (o.name) out.push([aria(o.name, o.role)]);
  const t = o.text || o.name;
  if (t) out.push([text(t)]);
  for (const c of o.css ?? []) if (c) out.push([c]);
  return out.slice(0, 8);
}
