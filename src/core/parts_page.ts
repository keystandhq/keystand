// Two-part keys (docs/two-part-keys.md) in the page: the same reading for the Playwright runner (page.evaluate) and the
// Keystand extension (chrome.scripting.executeScript, bundled into extension/replay.js as KR6.*), so the two cannot
// drift. The IN-PAGE functions (idPartPage, idTokensPage, wholeChunksPage) are self-contained: they are serialised into
// the page and may use nothing from this module. The PURE functions decide on what they returned.
//
// Values read here never leave the browser side except as the run's result (the key and its id part, handed to the
// helper once); nothing here logs.
import { base64SecretOk, type IdPartRead, partValueOk } from "./recipe/parts.ts";

/** IN-PAGE. The id part's candidates: the visible element(s) the selector names (value, else text), or the fields whose
 * label words hold `near`; when no field does, the page text for the words-then-value scan (pickIdPart). */
export function idPartPage(a: { selector: string; near: string }): { values: string[]; text: string } {
  const shown = (e: Element) =>
    typeof (e as HTMLElement).checkVisibility === "function"
      ? (e as HTMLElement).checkVisibility()
      : e.getClientRects().length > 0;
  const valueOf = (e: Element) =>
    String((e as HTMLInputElement).value ?? "").trim() || String((e as HTMLElement).innerText ?? "").trim();
  const values: string[] = [];
  if (a.selector) {
    let els: Element[] = [];
    try {
      els = Array.from(document.querySelectorAll(a.selector));
    } catch (_) {
      return { values, text: "" };
    }
    for (const el of els) if (shown(el) && valueOf(el)) values.push(valueOf(el));
    return { values, text: "" };
  }
  const want = a.near.toLowerCase().replace(/\s+/g, " ").trim();
  const fields = Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=password]), textarea"));
  for (const el of fields) {
    if (!shown(el)) continue;
    const f = el as HTMLInputElement;
    const by = (f.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? "");
    const words = [
      f.getAttribute("aria-label"),
      f.getAttribute("placeholder"),
      f.getAttribute("name"),
      f.id,
      ...Array.from(f.labels ?? []).map((l) => l.textContent),
      ...by,
    ].map((w) => String(w ?? "")).join(" ").toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    if (words.includes(want) && f.value.trim()) values.push(f.value.trim());
  }
  return { values, text: values.length ? "" : document.body?.innerText ?? "" };
}

/** PURE. Exactly one value shaped like an id part (and fitting `match`), not one that was on the page before the create
 * click (`not`, from idTokensOf), else null: never a guess between two. */
export function pickIdPart(
  got: { values: string[]; text: string } | null | undefined,
  part: IdPartRead,
  not?: Set<string> | string[] | null,
): string | null {
  const before = not instanceof Set ? not : new Set(Array.isArray(not) ? not : []);
  const fresh = (v: string) => !before.has(v);
  const values = Array.isArray(got?.values) ? got!.values : [];
  const found = new Set(values.filter((v) => partValueOk(v, part.match) && fresh(v)));
  const text = typeof got?.text === "string" ? got.text : "";
  if (!found.size && part.near && text) {
    // the words, then the value on the same line or the next: every place the words stand (a table header may come first)
    const esc = part.near.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp(`${esc}[\\s:=\\-]{0,12}([A-Za-z0-9][A-Za-z0-9_.-]{7,127})(?![A-Za-z0-9_.-])`, "gi");
    for (const m of text.matchAll(re)) if (partValueOk(m[1], part.match) && fresh(m[1])) found.add(m[1]);
  }
  return found.size === 1 ? [...found][0] : null;
}

/** IN-PAGE. The page's text and its fields' values (never a password field), for idTokensOf. */
export function idTokensPage(): string {
  const out = [document.body?.innerText ?? ""];
  for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=password]),textarea"))) {
    out.push((el as HTMLInputElement).value || "");
  }
  return out.join("\n");
}

/** PURE. Every id-shaped token in idTokensPage's text: what was on the page before the create click. */
export function idTokensOf(text: string): string[] {
  return [...new Set(String(text ?? "").match(/[A-Za-z0-9][A-Za-z0-9_.-]{7,127}/g) ?? [])];
}

/** IN-PAGE. Whole field values and whole text nodes that are one unbroken 24-1100 character token (a base64 secret,
 * Mux, which the key scanners cut at every `+` and `/`). */
export function wholeChunksPage(): string[] {
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]),textarea"))) {
    out.push(((el as HTMLInputElement).value || "").trim());
  }
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.parentElement?.closest("script, style, noscript, template")) continue;
    out.push((n.nodeValue || "").trim());
  }
  return out.filter((s) => s.length >= 24 && s.length <= 1100 && !/\s/.test(s));
}

/** The key-like pieces a scanner finds (src/playwright/run.ts KEYISH). */
const KEYISH = /[A-Za-z0-9][A-Za-z0-9_\-.]{19,}/g;

/** PURE. The whole base64 secrets among wholeChunksPage's chunks: shaped like one, not masked, and with no key-like
 * piece of it already on the page before the create click (`before`). */
export function wholeSecretsOf(chunks: string[], before: Set<string> | string[]): string[] {
  const b = before instanceof Set ? before : new Set(before);
  return [...new Set(Array.isArray(chunks) ? chunks : [])].filter((c) =>
    base64SecretOk(c) && !c.includes("...") && !(c.match(KEYISH) ?? []).some((piece) => b.has(piece))
  );
}

/** PURE. A two-part key's secret among the candidates: never the id part, and a string wholly inside another candidate
 * is no second key. Exactly one, else null (several: not guessed). */
export function pickTwoPartSecret(candidates: (string | null | undefined)[], idPart: string | null): string | null {
  const all = [...new Set(candidates.filter((k): k is string => typeof k === "string" && !!k))]
    .filter((k) => k !== idPart);
  const uniq = all.filter((k) => !all.some((o) => o !== k && o.includes(k)));
  return uniq.length === 1 ? uniq[0] : null;
}

/** PURE. The pair is a key only when the id part is there and is neither the secret nor inside it. */
export function partsPairOk(key: string | null, idPart: string | null): boolean {
  return !!key && !!idPart && idPart !== key && !key.includes(idPart);
}
