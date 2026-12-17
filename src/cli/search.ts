// `keystand search <words> [--json]`: which API to use for a job. One entry point, cmdSearch; the matching is in
// src/core/search.ts. With no words it lists the categories. Exit 0, also when nothing matches.
import { dumps } from "../core/pyjson.ts";
import type { Places } from "../core/resolve.ts";
import { freshen } from "../core/latest.ts";
import { categoriesDoc, gettableSites, searchDoc, type SearchResult } from "../core/search.ts";
import { cols, paint, type Ui } from "./ui.ts";

interface Io {
  places: Places;
  out: (line: string) => void;
  ui?: Ui | null;
}

/** "Deepgram does X, Y and Z." -> at most `max` characters, cut at a word. */
function short(text: string, max: number): string {
  const t = text.replace(/\.$/, "");
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).replace(/[,;:]$/, "") + "…";
}

function freeWords(r: SearchResult): string {
  if (!r.gettable) return "can't get yet";
  if (r.free) return r.free;
  return r.freeTier === true ? "free tier" : r.freeTier === false ? "no free tier" : "";
}

export function searchLines(doc: ReturnType<typeof searchDoc>, ui: Ui | null): string[] {
  const dim = (t: string) => ui ? paint(ui, t, "dim") : t;
  const blue = (t: string) => ui ? paint(ui, t, "blue") : t;
  if (!doc.results.length) {
    return ["No API found for that. Try fewer words (keystand search email), or keystand search for the categories."];
  }
  const rows = doc.results;
  const w0 = Math.max(...rows.map((r) => r.site.length));
  const w2 = Math.max(...rows.map((r) => cols(freeWords(r))));
  const width = Math.min(ui?.width ?? 110, 120);
  const w1 = Math.min(Math.max(...rows.map((r) => r.what.length)), Math.max(24, width - w0 - w2 - 4));
  const L = rows.map((r) => {
    const what = short(r.what, w1), free = freeWords(r);
    const gap = free ? " ".repeat(w1 - cols(what) + 2) + dim(free) : "";
    return `${blue(r.site)}${" ".repeat(w0 - r.site.length + 2)}${what}${gap}`;
  });
  const first = rows.find((r) => r.get);
  L.push("", first ? `Get one:  ${blue(first.get!)}` : "Keystand can't get a key from these yet.");
  return L;
}

export function categoryLines(ui: Ui | null): string[] {
  const { categories } = categoriesDoc();
  const w = Math.max(...categories.map((c) => c.name.length));
  return [
    ...categories.map((c) => `${c.name.padEnd(w)}  ${String(c.sites).padStart(2)}`),
    "",
    `Search:  ${ui ? paint(ui, "keystand search text to speech", "blue") : "keystand search text to speech"}`,
  ];
}

export async function cmdSearch(words: string[], json: boolean, io: Io): Promise<number> {
  const query = words.join(" ").trim();
  if (!query) {
    if (json) io.out(dumps(categoriesDoc(), { indent: 2, ensureAscii: false }));
    else for (const l of categoryLines(io.ui ?? null)) io.out(l);
    return 0;
  }
  let doc = searchDoc(query, await gettableSites(io.places));
  // has the library changed? (also the count of searches: the term, cleaned, and the first site we can get a key from)
  await freshen({ command: "search", words: query, top: doc.results.find((r) => r.gettable)?.site ?? null }, io.places);
  doc = searchDoc(query, await gettableSites(io.places)); // a pull may have added what was asked for
  if (json) io.out(dumps(doc, { indent: 2, ensureAscii: false }));
  else for (const l of searchLines(doc, io.ui ?? null)) io.out(l);
  return 0;
}
