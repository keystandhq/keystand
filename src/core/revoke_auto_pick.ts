// `revoke.method: "auto"` (decided 2026-12-19 by the maintainer; docs/revoke-simple.md): which control in OUR row is
// the delete, which item of the menu it opened, which button of the confirm, and what a typed confirm wants. Pure: the
// names a page gave its controls in, an index or a stop code out. Nothing here touches a page, and nothing here chooses
// the row (that is src/core/rowfind.ts alone).
//
// A control is read the way a person reads it: its words, aria-label, title, svg title, image alt, tooltip; then its test
// id; then its icon (src/core/icon_shapes.ts). Two candidates at any tier stop the revoke: nothing is pressed.
import { iconByClass, iconByShape } from "./icon_shapes.ts";
import { revokesMany } from "./patterns.ts";
import { norm, randPart } from "./rowfind.ts";

/** One pressable thing, as the page describes it. Words only; never a value. */
export interface Ctl {
  i: number;
  tag?: string;
  role?: string;
  text?: string;
  aria?: string;
  title?: string;
  svgTitle?: string;
  alt?: string;
  /** the tooltip that showed when the pointer was over it */
  tip?: string;
  testid?: string;
  /** class and sprite words of the icon inside it */
  iconCls?: string;
  paths?: string[];
  dots?: number;
  haspopup?: boolean;
  disabled?: boolean;
}

export type Kind = "delete" | "menu" | "bulk" | "cancel" | "confirm" | "other" | "none";
export interface PickOpts {
  /** our key's name on the site: taken out of a control's name before it is read ("Options for ks-k7f2-delete-me") */
  label?: string | null;
  /** the recipe's own delete words, for a site in another language (`revoke.words`) */
  words?: string[] | null;
}

const DELETE =
  /(?<![\p{L}\p{N}])(delete|deletes|revoke|revokes|remove|removes|trash|bin|destroy|erase)(?![\p{L}\p{N}])/u;
/** never a delete, whatever else the name says (the maintainer's rule: regenerate replaces a key, it never removes one) */
const NOT_DELETE =
  /(?<![\p{L}\p{N}])(regenerate|rotate|roll|reset|renew|refresh|restore|recover|undo|undelete)(?![\p{L}\p{N}])/u;
/** a delete of something that is not a key */
const NOT_A_KEY =
  /(?<![\p{L}\p{N}])(account|profile|project|organi[sz]ation|workspace|team|member|user|webhook|app|application|database|service|environment)(?![\p{L}\p{N}])/u;
const MANY = /(?<![\p{L}\p{N}])(all|selected|selection|every|everything|bulk|multiple|checked)(?![\p{L}\p{N}])/u;
const MENU =
  /(?<![\p{L}\p{N}])(more|actions?|options?|menu|ellipsis|kebab|meatballs?|dots?|three ?dots?|overflow)(?![\p{L}\p{N}])/u;
const CANCEL = /^(cancel|close|back|go back|no|nope|keep|dismiss|never ?mind|not now|abort|don['’]?t)(?![\p{L}\p{N}])/u;
const CONFIRM =
  /^(confirm|yes|ok|okay|continue|proceed|i understand|understood|got it|sure|i['’]?m sure|submit)(?![\p{L}\p{N}])/u;
const KNOWN_OTHER =
  /(?<![\p{L}\p{N}])(copy|copied|clipboard|show|hide|reveal|view|edit|rename|open|details?|duplicate|download|expand|collapse|select)(?![\p{L}\p{N}])/u;

/** a control that says "copy" or "edit" beside a menu word ("Copy options") is not the row's menu */
const NOT_MENU = /(?<![\p{L}\p{N}])(copy|clipboard|show|hide|reveal|edit|rename|duplicate|download)(?![\p{L}\p{N}])/u;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Lower case, camelCase and snake_case split, punctuation to spaces: "ThreeDot" -> "three dot", "more_vert" -> "more vert". */
const plain = (s: unknown) =>
  norm(String(s ?? "").replace(/([a-z])([A-Z])/g, "$1 $2")).replace(/[^\p{L}\p{N}'’]+/gu, " ").trim();

/** `name` without our key's own name, its random part and anything that looks like a mask or a key. */
function withoutOurs(name: string, label?: string | null): string {
  let t = norm(name);
  const l = norm(label ?? "");
  if (l) t = t.split(l).join(" ");
  const rand = label ? randPart(label) : null;
  if (rand) t = t.replace(new RegExp(`${esc(rand)}[\\p{L}\\p{N}_-]*`, "gu"), " ");
  return t.replace(/[\p{L}\p{N}_-]*(?:[•*·●]{2,}|…|\.{3,})[\p{L}\p{N}_-]*/gu, " ").replace(/[a-z0-9_-]{24,}/g, " ");
}

function wordKind(said: string, o: PickOpts): Kind | null {
  const t = plain(said);
  if (!t) return null;
  if (CANCEL.test(t)) return "cancel";
  const own = (o.words ?? []).map(plain).filter(Boolean);
  const del = DELETE.test(t) ||
    own.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, "u").test(t));
  if (del && !NOT_DELETE.test(t)) {
    if (revokesMany(said) || revokesMany(t) || MANY.test(t)) return "bulk";
    if (NOT_A_KEY.test(t)) return "other";
    return "delete";
  }
  if (NOT_DELETE.test(t)) return "other";
  if (CONFIRM.test(t)) return "confirm";
  if (MENU.test(t) && !NOT_MENU.test(t)) return "menu";
  return null;
}

/** What one control is, and the words it was read by (for the report: fixed sources, the page's own short name). */
export function classify(c: Ctl, o: PickOpts = {}): { kind: Kind; name: string } {
  const said = [c.text, c.aria, c.title, c.svgTitle, c.alt, c.tip].map((s) => String(s ?? "").trim()).find(Boolean) ??
    "";
  if (said) {
    // every source that says something is asked: a button reading our key's name with aria-label "Delete" is a delete
    const sources = [c.text, c.aria, c.title, c.svgTitle, c.alt, c.tip].map((s) =>
      withoutOurs(String(s ?? ""), o.label)
    )
      .filter((s) => plain(s));
    // nothing left but the key's own name or mask: it opens (or copies) the key, it is not an unnamed control
    if (!sources.length) return { kind: "other", name: "(the key)" };
    const name = plain(sources[0]).slice(0, 40);
    for (const s of sources) {
      const k = wordKind(s, o);
      if (k) return { kind: k, name };
    }
    return { kind: c.haspopup && !NOT_MENU.test(plain(sources[0])) ? "menu" : "other", name };
  }
  const id = wordKind(String(c.testid ?? ""), o);
  if (id) return { kind: id, name: `(test id) ${plain(c.testid).slice(0, 30)}` };
  if (KNOWN_OTHER.test(plain(c.testid))) return { kind: "other", name: `(test id) ${plain(c.testid).slice(0, 30)}` };
  const byClass = iconByClass(c.iconCls ?? "");
  if (byClass) return { kind: byClass, name: `(icon) ${byClass}` };
  const byShape = iconByShape({ paths: c.paths, dots: c.dots });
  if (byShape) return { kind: byShape, name: `(icon shape) ${byShape}` };
  if (c.haspopup) return { kind: "menu", name: "(opens a menu)" };
  return { kind: "none", name: "(no name)" };
}

export type RowPick =
  | { pick: number; tier: "delete" | "menu" | "opener"; names: string[] }
  | { stop: "two-controls" | "opener-not-found"; names: string[] };

/** The one control of our row to press: the one delete; else the one menu; else the one control with no name at all. */
export function pickRowControl(ctls: Ctl[], o: PickOpts = {}): RowPick {
  const read = ctls.filter((c) => !c.disabled).map((c) => ({ c, ...classify(c, o) }));
  const names = read.map((r) => r.name);
  const of = (k: Kind) => read.filter((r) => r.kind === k);
  for (const [kind, tier] of [["delete", "delete"], ["menu", "menu"], ["none", "opener"]] as const) {
    const hit = of(kind);
    if (hit.length === 1) return { pick: hit[0].c.i, tier, names };
    if (hit.length > 1) return { stop: "two-controls", names };
  }
  return { stop: "opener-not-found", names };
}

export type ItemPick =
  | { pick: number; names: string[] }
  | { stop: "two-controls" | "menu-item-not-found"; names: string[] };

const PLAIN_DELETE = /^delete(?: (?:this )?(?:token|key|api key|access token|personal access token))?$/;
const PLAIN_REVOKE = /^revoke(?: (?:this )?(?:token|key|api key|access token|personal access token))?$/;

/** Kong Konnect's token menu (S5 loop 8, 2026-12-27) reads Edit / Revoke / Delete: Revoke keeps the row (marked revoked),
 * Delete removes it. Of the delete-like items of the menu OUR row's control opened, exactly one plain "Delete" beside
 * items that only say "Revoke" is the pick. Never when the menu holds a bulk item ("Revoke all") or a regenerate-like
 * one (regenerate, rotate, roll, reset): then two delete-like items stay a stop. -1: no pick. */
function oneDeleteOverRevoke(read: { kind: Kind; name: string; c: Ctl }[], o: PickOpts): number {
  const del = read.filter((r) => r.kind === "delete");
  if (del.length < 2) return -1;
  if (read.some((r) => r.kind === "bulk" || NOT_DELETE.test(plain(r.name)))) return -1;
  const said = del.map((r) => plain(withoutOurs(r.name, o.label)));
  const plainDel = said.flatMap((t, i) => PLAIN_DELETE.test(t) ? [i] : []);
  if (plainDel.length !== 1) return -1;
  return said.every((t, i) => i === plainDel[0] || PLAIN_REVOKE.test(t)) ? plainDel[0] : -1;
}

/** The one delete item of the menu our press opened. A bulk item ("Delete all") is never a candidate. A menu with one
 * plain Delete and items that only say Revoke picks the Delete (oneDeleteOverRevoke). */
export function pickMenuItem(items: Ctl[], o: PickOpts = {}): ItemPick {
  const read = items.filter((c) => !c.disabled).map((c) => ({ c, ...classify(c, o) }));
  const names = read.map((r) => r.name);
  const del = read.filter((r) => r.kind === "delete");
  if (del.length === 1) return { pick: del[0].c.i, names };
  const odr = oneDeleteOverRevoke(read, o);
  if (odr >= 0) return { pick: del[odr].c.i, names };
  return { stop: del.length ? "two-controls" : "menu-item-not-found", names };
}

export type ConfirmPick =
  | { pick: number; disabled: boolean; names: string[] }
  | { stop: "two-confirms" | "confirm-not-found"; names: string[] };

/** The one confirm of what opened: its one delete-like button; else, when the layer is about a delete (we pressed a
 * delete, or it says so), its one yes / ok / confirm / continue. Cancel and close are never it. */
export function pickConfirm(btns: Ctl[], o: PickOpts & { aboutDelete: boolean }): ConfirmPick {
  const read = btns.map((c) => ({ c, ...classify(c, o) }));
  const names = read.map((r) => r.name);
  const del = read.filter((r) => r.kind === "delete");
  if (del.length === 1) return { pick: del[0].c.i, disabled: !!del[0].c.disabled, names };
  if (del.length > 1) return { stop: "two-confirms", names };
  const yes = read.filter((r) => r.kind === "confirm");
  if (yes.length === 1 && o.aboutDelete) return { pick: yes[0].c.i, disabled: !!yes[0].c.disabled, names };
  return { stop: yes.length > 1 ? "two-confirms" : "confirm-not-found", names };
}

/** Does this text talk about deleting (a dialog that asks "Delete this key?")? */
export function saysDelete(text: string, o: PickOpts = {}): boolean {
  const t = plain(text);
  if (DELETE.test(t)) return true;
  return (o.words ?? []).map(plain).filter(Boolean).some((w) => t.includes(w));
}

/** Letters only: one word, or up to six words, 40 characters in all (the rule of `revoke.confirmType`). */
const LETTERS = /^(?=.{1,40}$)[A-Za-z]+(?: [A-Za-z]+){0,5}$/;

/** What a typed confirm wants: the recipe's own word; else our key's name when the dialog shows it as the thing to
 * type; else the word the dialog quotes ("type DELETE": letters only); else our key's name. Null: nothing safe to type. */
export function typedWord(
  layer: { text: string; emphasised?: string[]; placeholder?: string | null },
  label: string | null | undefined,
  recipeWord?: string | null,
): string | null {
  if (recipeWord) return recipeWord;
  const name = String(label ?? "").trim();
  const text = String(layer.text ?? "").replace(/\s+/g, " ");
  const found: string[] = [];
  const ask = /\b(?:type|typing|enter|entering|write|input)\b/i;
  for (
    const m of text.matchAll(
      /\b(?:type|typing|enter|entering|write|input)\s+(?:in\s+)?(?:the\s+(?:word|phrase|text|following)\s*:?\s*)?["“'‘`]([^"”'’`]{1,60})["”'’`]/gi,
    )
  ) found.push(m[1].trim());
  for (const m of text.matchAll(/\b(?:[Tt]ype|[Tt]yping|[Ee]nter|[Ww]rite)\s+(?:the\s+word\s+)?([A-Z]{3,20})\b/g)) {
    found.push(m[1]);
  }
  if (ask.test(text)) { for (const e of layer.emphasised ?? []) found.push(String(e ?? "").trim()); }
  if (layer.placeholder) found.push(String(layer.placeholder).trim());
  // TYPE_ID (since 1.1.10; Mixlayer: "Type 5PCGn0bc to confirm", the key's short id drawn in a code box, Delete key greyed
  // until it is typed; the dialog also shows our name and the masked key): the dialog's own sentence "type <word> to/below"
  // names ONE short id (6 to 40 letters or digits with at least one letter, no other sign; 1.1.11: letters only too, Mixlayer
  // drew "DpybBhyy") that is also drawn emphasised (code, kbd, strong...).
  // Never a quoted plain-text word (those stay letters only), never a word the sentence does not name.
  const tid = text.match(/\b(?:type|enter)\s+([A-Za-z0-9]{6,40})\s+(?:to|below|in|here)\b/i)?.[1];
  if (
    tid && /[A-Za-z]/.test(tid) && !/^(delete|confirm|remove|revoke)$/i.test(tid) && norm(tid) !== norm(name) &&
    (layer.emphasised ?? []).some((e) => String(e ?? "").trim() === tid)
  ) return tid;
  if (name && found.some((f) => norm(f) === norm(name))) return name;
  const word = found.find((f) => LETTERS.test(f) && !/^(name|key name|api key|key|token|here)$/i.test(f));
  if (word) return word;
  return name || null;
}

/** Does a checkbox's label say "I understand" (and nothing about other keys)? */
export function isUnderstandBox(labelText: string): boolean {
  const t = plain(labelText);
  return /\b(understand|understood|acknowledge|aware|confirm|sure|cannot be undone|can't be undone|irreversible|permanent(ly)?)\b/
    .test(t) && !/\b(all|other|every|any other) ((api|access) )?(keys|tokens|secrets)\b/.test(t);
}

/** The recipe fields that name a control or a confirm shape: none of them goes with `method: "auto"` (one method per recipe). */
export const NAMED_METHOD_FIELDS = [
  "rowButton",
  "rowButtonSelector",
  "menuItem",
  "confirmButton",
  "confirm",
  "rowOpen",
  "after",
  "panel",
  "mode",
  "confirmPageText",
  "inlineConfirm",
  "overlayConfirm",
  "expire",
  "goneStatus",
  "listSelector",
] as const;

/** The one sentence each stop code says (both runners: src/playwright/revoke_auto.ts and the Keystand extension). */
export const AUTO_SENTENCE: Record<string, string> = {
  "list-not-loaded": "the key list did not load",
  "row-not-seen": "the key is on the site's list but its row did not draw",
  "opener-not-found": "our key's row has no control that deletes it",
  "two-controls": "two controls in our key's row could be the delete, not one",
  "menu-item-not-found": "the row's menu holds no single delete item",
  "confirm-not-found": "no confirm could be pressed in what opened",
  "two-confirms": "two buttons in what opened could be the confirm, not one",
  "another-keys-row": "the confirm names another key that is on the list",
  "still-there": "the row is still on the keys list after the confirm",
  "native-prompt": "a native prompt that is not a delete question was cancelled",
  "row-not-pinned": "the key's row changed before the click",
  "off-domain": "the page left the recipe's domains",
  refused: "the recipe is not well formed for method auto",
  other: "the revoke did not finish",
};
