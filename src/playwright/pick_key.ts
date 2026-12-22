// Which of several new key-like strings is the key (readKey with no element named, engine 14).
//
// A create dialog can show more than one new value: a client id, a client secret and the token made of them (Astra),
// or a key beside its id. The reader used to stop at "N new key-like strings". Two plain rules narrow it first, and
// anything they do not settle still stops:
//   1. where: values inside an open dialog beat values outside it (the dialog our create press opened);
//   2. what the page calls it: exactly one value whose own label says token or key (and not id or name); with none,
//      exactly one whose label says secret.
// Pure, apart from readShown, which runs in the page and is self-contained. Nothing here logs or returns a value other
// than the one picked.

/** One value the page shows: a field's value or one text node, what the page calls it, and whether it is in a dialog. */
export interface Shown {
  text: string;
  said: string;
  dialog: boolean;
}

/** A key the site joins with colons under a short word of its own (Astra: `Word:id:secret`). KEYISH stops at every
 * colon, so only the whole value of a field, or a text node that is nothing else, is read as one. */
export const JOINED = /^[A-Za-z][A-Za-z0-9]{1,15}:[A-Za-z0-9_.\-]{8,}:[A-Za-z0-9_.\-]{16,}$/;

/** The colon-joined keys among the page's chunks (each a whole field value or text node). */
export function joinedTokens(chunks: string[], prefix: string | null = null): string[] {
  const out = new Set<string>();
  for (const c of chunks) {
    const t = c.trim();
    if (t.length <= 1100 && JOINED.test(t) && !t.includes("...") && (!prefix || t.startsWith(prefix))) out.add(t);
  }
  return [...out];
}

const SAYS_KEY = /\b(token|api[ -]?key|key)\b/i;
const SAYS_SECRET = /\bsecret\b/i;
const SAYS_ID = /\b(id|identifier|name|user|e-?mail|org(ani[sz]ation)?|project|workspace|account)\b/i;

export type PickRule = "dialog" | "label";

/** The one candidate the page itself singles out, or null (the caller then stops as before). */
export function pickShown(cands: string[], shown: Shown[]): { key: string; rule: PickRule } | null {
  if (cands.length < 2) return null;
  const at = (k: string) => shown.filter((s) => s.text.includes(k));
  // what the page calls a value: the label of the smallest piece of the page that holds it
  const said = (k: string) => {
    const places = at(k).filter((s) => s.said).sort((a, b) => a.text.length - b.text.length);
    return places.length ? places[0].said : "";
  };
  const inside = cands.filter((k) => at(k).some((s) => s.dialog));
  const pool = inside.length && inside.length < cands.length ? inside : cands;
  if (pool.length === 1) return { key: pool[0], rule: "dialog" };
  const named = pool.filter((k) => !SAYS_ID.test(said(k)));
  const keys = named.filter((k) => SAYS_KEY.test(said(k)));
  if (keys.length === 1) return { key: keys[0], rule: "label" };
  if (keys.length) return null;
  const secrets = named.filter((k) => SAYS_SECRET.test(said(k)));
  return secrets.length === 1 ? { key: secrets[0], rule: "label" } : null;
}

/** IN-PAGE, self-contained: every shown value with its label and whether an open dialog holds it. */
export function readShown(): Shown[] {
  const out: Shown[] = [];
  const short = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const inDialog = (e: Element | null) =>
    !!e?.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]');
  // the words just before an element: an earlier sibling's short text, looked for up to four levels up
  const before = (e: Element | null, self: string): string => {
    let el: Element | null = e;
    for (let up = 0; el && up < 4; up++, el = el.parentElement) {
      for (let p = el.previousElementSibling; p; p = p.previousElementSibling) {
        const t = short((p as HTMLElement).innerText ?? p.textContent);
        if (t && t.length <= 40 && !self.includes(t)) return t;
      }
    }
    return "";
  };
  for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]),textarea"))) {
    const f = el as HTMLInputElement;
    const v = f.value || "";
    if (v.length < 20) continue;
    const by = (f.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => id && document.getElementById(id))
      .map((n) => (n ? n.textContent : "")).join(" ");
    const said = short(f.getAttribute("aria-label")) || short(by) || short(f.labels?.[0]?.textContent) ||
      before(f, v) || short(f.getAttribute("name")) || short(f.getAttribute("placeholder"));
    out.push({ text: v, said, dialog: inDialog(f) });
  }
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const p = n.parentElement;
    const v = n.nodeValue || "";
    if (v.length < 20 || !p || p.closest("script, style, noscript, template")) continue;
    const said = short(p.getAttribute("aria-label")) || before(p, v);
    out.push({ text: v, said, dialog: inDialog(p) });
  }
  return out;
}
