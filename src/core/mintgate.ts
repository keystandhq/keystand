// The mint gate on plain drive clicks (CLAUDE.md: a key is created only through the mint gate, `click <ref> --mint`
// or `learn mint <ref>`, which a human approves). Checked in the helper on the snapshot ref and again in the extension
// on the element itself (bundled into extension/replay.js, KR6.mintLikeClick).

/** A create-key action in a control's label: a create verb and a key word ("Create API Key", "+ New token"). */
const MINT_VERB_RE = /(^|[\s+])(create|new|generate|add|issue|mint|make)\b/i;
const MINT_NOUN_RE =
  /\b(api[\s_-]?keys?|keys?|access[\s_-]?keys?|secret[\s_-]?keys?|tokens?|secrets?|credentials?|pats?)\b/i;
/** A bare create control ("Create", "+ New", "Generate"), mint-like only on a keys page or in a dialog about keys. */
const BARE_CREATE_RE = /^\+?\s*(create|new|generate|add|issue|submit)(\s+(new|one|it|now))?\s*\+?$|^\+$/i;

export interface ClickTarget {
  role?: string | null; // snapshot role
  name?: string | null; // accessible name (snapshot)
  text?: string | null; // visible text (refTarget)
  ariaLabel?: string | null;
  tag?: string | null;
  href?: string | null; // an <a>'s href attribute
  opener?: boolean; // aria-haspopup / aria-expanded: it opens a menu or dialog
  keysPage?: boolean; // the page is a keys page (path or top heading)
  keyDialog?: boolean; // the control is inside an open dialog about keys
}

/**
 * Would a plain drive `click` on this control create a key (CLAUDE.md: a mint goes through the mint gate, `click <ref>
 * --mint` / `learn mint <ref>`)? Returns why, or null. Some sites mint on the first click of "Create API Key", with no
 * dialog in between (Hyperbolic, 2026-12-07). Not mint-like: a control that declares it opens a menu or dialog
 * (aria-haspopup / aria-expanded) and a real link (navigation makes nothing).
 */
export function mintLikeClick(t: ClickTarget): string | null {
  if (!t) return null;
  const tag = String(t.tag ?? "").toLowerCase();
  const role = String(t.role ?? "").toLowerCase();
  if (t.opener) return null;
  const href = typeof t.href === "string" ? t.href.trim() : "";
  if ((tag === "a" || (!tag && role === "link")) && href && !/^(#|javascript:)/i.test(href)) return null;
  if (!tag && role === "link") return null; // the helper can't see the href: the extension checks the element
  const labels = [t.name, t.text, t.ariaLabel].filter((x): x is string => typeof x === "string")
    .map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (const l of labels) {
    if (l.length <= 60 && MINT_VERB_RE.test(l) && MINT_NOUN_RE.test(l)) {
      return `'${l.slice(0, 40)}' looks like a create-key control`;
    }
  }
  if (t.keysPage || t.keyDialog) {
    for (const l of labels) {
      if (BARE_CREATE_RE.test(l)) {
        return `'${l.slice(0, 40)}' on a ${t.keyDialog ? "key dialog" : "keys page"} looks like a create-key control`;
      }
    }
  }
  return null;
}

/** The refusal a plain click on a create-key control gets (drive or learning). */
export function mintGateMessage(ref: string, why: string, learning: boolean): string {
  return `click ${ref} refused: ${why}, and it may create a key on the first click. ` +
    (learning
      ? `While learning, the create click is \`keystand learn mint ${ref}\` (a human approves it).`
      : `Use \`keystand click ${ref} --mint\` (a human approves it; then keystand readkey).`);
}
