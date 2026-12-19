// What an icon with no words is, for `revoke.method: "auto"` (decided 2026-12-19 by the maintainer). Data only, in the
// binary: class words of the common icon sets, the start of a few well-known path shapes, and one shape rule (three equal
// dots are a "more" menu). A shape that is not here says nothing, and a control that says nothing is never taken for a
// delete: at most it is "the one unnamed control left in our row" (src/core/revoke_auto_pick.ts).
// The path table is small on purpose and grows from real rows (a Muse capsule that auto could not read adds a line).

export type IconKind = "delete" | "menu" | "other";

/** Class or sprite-id words (lucide-trash-2, tabler-icon-trash, fa-trash-can, bi-three-dots, ph-dots-three, #icon-bin). */
const CLASS_WORDS: Array<[RegExp, IconKind]> = [
  [/\b(trash|bin|delete|remove|revoke|rubbish|garbage)\b/, "delete"],
  [
    /\b(more|ellipsis|dots|kebab|meatball|three dots?|dots three|overflow|menu|ellipsis [vh]|more (vertical|horizontal|vert|horiz))\b/,
    "menu",
  ],
  [
    /\b(copy|clipboard|duplicate|eye|eye off|eye slash|show|hide|visibility|pencil|pen|edit|rename|external link|link|open|download|info|help|question|refresh|rotate|sync|regenerate|reload|reset|chevron|caret|arrow|check|star|lock|unlock|settings|cog|gear|sort|filter|search|plus|add)\b/,
    "other",
  ],
];

/** The start of a path's `d`, squeezed (lower case, no spaces or commas), for icons drawn inline with no class. */
const PATH_STARTS: Array<[string, IconKind]> = [
  // lucide trash / trash-2
  ["m36h18", "delete"],
  ["m196v14", "delete"],
  ["m86v4", "delete"],
  ["m1011v6", "delete"],
  // heroicons trash (24 outline, 20 and 16 solid)
  ["m14.749-.3469m-4.7880l9.269", "delete"],
  ["m8.752a2.752.75000-2.752.75v.443", "delete"],
  ["m53.25v4h2.75a.75.750010", "delete"],
  // material delete, delete_outline
  ["m619c01.1.92", "delete"],
  ["m619c01.1.9222h8", "delete"],
  ["m169v10h8v9", "delete"],
  // radix TrashIcon
  ["m5.51c5.2238615", "delete"],
  // tabler trash
  ["m47l160", "delete"],
  ["m47h16", "delete"],
  // font awesome trash / trash-can (viewBox 448)
  ["m135.217.7l12832", "delete"],
  ["m135.217.7c140.86.7", "delete"],
  // material more_vert, more_horiz
  ["m128c1.102-.92-2", "menu"],
  ["m610c-1.10-2.9-22", "menu"],
  // heroicons ellipsis-vertical / horizontal
  ["m126.75a.75.7501", "menu"],
  ["m6.7512a.75.7501", "menu"],
  // radix DotsHorizontal / DotsVertical
  ["m3.6257.5c3.6258.12132", "menu"],
  ["m8.6252.5c8.6253.12132", "menu"],
  // material content_copy; lucide copy
  ["m161h4c-1.10-2.9-22", "other"],
  ["m416c-1.10-2-.9-2-2", "other"],
];

const squeeze = (d: string) => String(d ?? "").toLowerCase().replace(/[\s,]+/g, "");
const wordsOf = (s: string) =>
  String(s ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** What an icon's class words say it is, or null. */
export function iconByClass(cls: string): IconKind | null {
  const w = wordsOf(cls);
  if (!w) return null;
  for (const [re, kind] of CLASS_WORDS) if (re.test(w)) return kind;
  return null;
}

/** What an icon's drawing says it is: three equal dots, or a path that starts like a known one. Null: unknown. */
export function iconByShape(shape: { paths?: string[]; dots?: number } | null | undefined): IconKind | null {
  if (!shape) return null;
  if (shape.dots === 3) return "menu";
  for (const d of shape.paths ?? []) {
    const s = squeeze(d);
    if (!s) continue;
    for (const [start, kind] of PATH_STARTS) if (s.startsWith(start)) return kind;
  }
  return null;
}
