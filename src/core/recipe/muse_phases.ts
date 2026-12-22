import { type SignUpTerms, termsFrom } from "./phases.ts";
import { type Ctl, pickRowControl } from "../revoke_auto_pick.ts";
// A guided recording (Muse named each control, Playwright pressed it: keystand-internal/tools/muse_guide.ts writes a .jsonl) turned
// into the phases of a Keystand recipe (recipes/phases/<site>.json). Pure: rows in, phases out. It writes what the recording shows and
// marks every guess in a note, so a person or Muse can check it on replay.
//   Google's own pages        -> signUp.screens (the sign-in routine does them; they are not recipe steps)
//   clicks before the form    -> onboarding (optional steps: terms boxes, welcome screens) and the navigation to the keys page
//   the key name fill         -> the create steps: {label}, the create click is the one `mints`, then readKey, then tidy-up clicks
//   Delete on the key's row   -> revoke (rowText {label}, the button, the confirm)
//   what comes after          -> deleteAccount (the steps in words)
//   "email_confirm" row       -> revoke.emailConfirm (the page said the delete is finished by an emailed link or code)
import { baseDomain } from "../pyurl.ts";
import { SENDER_DOMAIN_RE } from "../signin.ts";
import { wordRules } from "./lint_v1.ts";

export interface RecRow {
  /** "email_confirm": after the delete press the page said the delete is finished by email; `wants` is link or code */
  kind: string;
  wants?: string;
  do?: string;
  role?: string;
  text?: string;
  row?: string;
  value?: string;
  page?: string;
  after?: string;
  label?: string;
  el?: {
    tag?: string;
    id?: string;
    name?: string;
    placeholder?: string;
    aria?: string;
    testid?: string;
    type?: string;
    inRow?: string;
    inDialog?: boolean;
    title?: string;
    /** the element's class attribute, as recorded */
    cls?: string;
    /** its data-* attributes (name with or without the `data-` prefix), as recorded */
    data?: Record<string, string>;
    /** an svg or icon font is inside it */
    hasIcon?: boolean;
  };
  domain?: string;
  /** a `seen` row: an agreement line the guide read on a page, and the links in it */
  what?: string;
  links?: string[];
  ts?: number;
  selector?: string;
  /** what the guide found when it tried `selector` on the page before pressing */
  selectorOk?: string;
  objective?: string;
  /** the words of the browser confirm() this click opened, which the guide answered OK */
  nativeConfirm?: string;
  /** Muse's word that this is the one click which makes the key */
  creates_key?: boolean;
  /** Muse's word for where in the flow the step is, and whether only a new account sees it */
  phase?: string;
  first_time?: boolean;
  /** the screen this step was pressed on, as words (names, roles, input types), when the guide recorded it */
  screen?: ScreenSnapshot;
  /** a delete press: the row capsule, every control of our key's row as the guide listed it (names, roles, icon classes;
   * no text of other rows, nothing key-like), and which of them was pressed */
  rowControls?: Ctl[];
  rowControl?: number;
  /** a `verify-step` row: one step the guide verified its delete by (`do`: goto | reload | wait-list-drawn |
   * expect-absent | expect-text | expect-count-drops is its `action`; `path` for goto; `text` for expect-text). A
   * `verify` row with `what`: "gone" and `page` is the short form: that page loaded again, our key's name gone. */
  path?: string;
  action?: string;
}
/** How a recording's delete is written: the controls by name ("named", as before), or `method: "auto"` (engine 15,
 * decided 2026-12-19): the engine reads the row itself and what the recording pressed is kept as documentation only. */
export interface ConvertOpts {
  revoke?: "named" | "auto";
}
export interface VerifyStep {
  action: "goto" | "reload" | "wait-list-drawn" | "expect-absent" | "expect-text" | "expect-count-drops";
  path?: string;
  text?: string;
}
export interface AutoRevoke {
  method: "auto";
  rowText: string;
  confirmType?: string;
  verify?: VerifyStep[];
  recorded: Record<string, string>;
  note: string;
}
type V1 = {
  action: string;
  selector: string | null;
  text?: string;
  value?: string;
  mints?: boolean;
  optional?: boolean;
  note?: string;
  reveal?: { text: string };
};

export interface MusePhases {
  signUp: { screens: string[]; terms?: SignUpTerms };
  onboarding: V1[];
  create: V1[];
  revoke:
    | {
      rowText: string;
      rowButton?: string;
      rowButtonSelector?: string;
      menuItem?: string;
      confirmType?: string;
      confirmButton?: string;
      nativeConfirm?: string;
      note: string;
    }
    | null;
  deleteAccount: {
    status: "mapped" | "not-offered";
    url?: string;
    steps: string[];
    run?: { do: "click" | "fill"; role?: string; text: string; value?: string }[];
  };
  notes: string[];
}

// ids a UI library makes up on each render are different next time
// React's useId puts `_r_2l_` or `:r2l:` anywhere in an id (Base UI: `base-ui-_r_2l_`): it is another id on the next load
// So do Mantine (`mantine-lgm3zq4mb`: Soniox's name field, whose recipe then found nothing, 2026-12-18), Chakra, Element,
// Ember and Vuetify; and any id that ends in a made-up run of letters AND digits (six or more: `field-x7k2p9q`).
// A word with a number is a name a person chose (`api-key-2`, `input1`, `step3`): at most three digits, no mix.
const MADE_UP_TAIL = /(^|[-_])(?=[a-z0-9]*[a-z])(?=[a-z0-9]*\d)(?![a-z]+\d{1,3}$)[a-z0-9]{6,}$/i;
// A digit run of five or more (React keys: `0.3623169`, `1703012345678`), a UUID, or a bare decimal is another id next load.
const GENERATED_ID = /\d{5,}|^\d+(\.\d+)?$|^id[-_]?\d+$|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export const stableId = (id?: string) =>
  id &&
    !GENERATED_ID.test(id) &&
    !/^(_r_|radix-|headlessui-|react-aria|mui-|base-ui-|mantine-|chakra-|el-id-|ember\d|v-\d|input-v-|rc[-_]|«)|:|_r_[0-9a-z]+_/i
      .test(id) &&
    !MADE_UP_TAIL.test(id)
    ? id
    : undefined;
const host = (p?: string) => (p ?? "").split("/")[0];
const isGoogle = (p?: string) => host(p) === "accounts.google.com";
// A row's control can be named by the key's mask ("••••ab12, API key options for <name>"): those characters are the end of
// a real key and are another value for every key, so they never go into a recipe or its notes.
const unmask = (t: string) => t.replace(/^\s*[•·●*]{2,}\s*[A-Za-z0-9_-]{0,12}\s*[,:]?\s*/u, "");
// this run's key name ("Actions for ks-muse-ab12") is another name next run: notes say {label}
const wordsOf = (r: RecRow) =>
  `${r.role ?? "control"} "${unmask(r.text ?? "").replace(/ks-muse-[0-9a-f]+/g, "{label}")}"${
    r.row ? ` in the row "${r.row.replace(/ks-muse-[0-9a-f]+/g, "{label}")}"` : ""
  }`;
const ONBOARD =
  /(terms|privacy|agree|accept|welcome|onboarding|survey|skip|not now|reject|decline|got it|dismiss|setup|continue)/i;
// pages and controls of the way in: cookie banners, sign-in callbacks, welcome screens
const WAY_IN = /\/(log-?in|sign-?(in|up)|auth|oauth|callback|sso|welcome|onboarding)(\/|$)/i;
const COOKIES = /^(essential|necessary) (only|cookies)|^(reject|decline|accept)( all)?( cookies)?$|cookie/i;
const OPENER = /(create|new|generate|add)\b/i;
// wording of a press that removes something (a create phase never has one after the mint: it is the revoke's)
const DELETE_WORDING = /\b(delete|remove|revoke)\b/i;
const MINT = /^(create|save|generate|add|submit|continue|done)/i;
// the recipe lint refuses an attribute value of 20 characters or more (it may be per-account): a long one is matched by its start
const q = (v: string) => v.replace(/[\\"]/g, "\\$&");
const attr = (name: string, value: string) => {
  if (value.length < 20) return `[${name}="${q(value)}"]`;
  const cut = value.slice(0, 19);
  // the prefix ends at a word boundary: the whole first 19 characters when the 20th is a separator
  // (`nc-token-row-action-icon` -> `nc-token-row-action`, not `nc-token-row`, which the row's other controls share)
  const word = /[\s_-]/.test(value[19]) ? cut : cut.match(/^.{6,}(?=[\s_-])/)?.[0] ?? cut;
  return `[${name}^="${q(word.trimEnd())}"]`;
};
/** The selector the guide tried before pressing (`selectorOk: "ok"`), unless it is an element id a UI library made up
 * (windmill's `#U9TGhv1Iio`, 2026-12-19: another id next load) or names the account (an email, a long digit run). */
const recordedSel = (s: { selector?: string; selectorOk?: string }) => {
  const sel = s.selectorOk === "ok" ? s.selector : undefined;
  if (!sel || /@|\d{5,}/.test(sel)) return undefined;
  const id = sel.match(/^(?:[a-z]+)?#([^\s.:[>+~]+)$/i)?.[1] ?? sel.match(/^(?:[a-z]+)?\[id="([^"]+)"\]$/i)?.[1];
  return id && !stableId(id) ? undefined : sel;
};
/** An element id as a selector. `#id` only when the id is a plain CSS identifier; a dot, colon, bracket, space or a leading
 * digit would read as a class, pseudo-class or error (posthog's `lib.components.X.label` became id plus classes). */
export const idSelector = (id: string) =>
  /^-?[A-Za-z_\u00a0-\uffff][\w\u00a0-\uffff-]*$/.test(id) ? `#${id}` : attr("id", id);
// A class a person named (`delete-btn`), not one a build tool made up (`css-1x2y3z`, `sc-bdVaJa`, `_3kd9f`, tailwind's `px-2`).
const GENERIC_CLASS =
  /^(btn|button|icon|svg|flex|grid|block|inline|hidden|active|disabled|primary|secondary|small|large|ghost|link|row|cell|item|menu|text|bold|group|trigger|inner|outer|wrapper|container|content)$/;
export const stableClass = (cls?: string) =>
  (cls ?? "").split(/\s+/).find((c) =>
    /^[a-z][a-z]*(-[a-z]+)*$/.test(c) && c.length >= 6 && c.length <= 30 && !GENERIC_CLASS.test(c) &&
    !/^(css|sc|jsx|svelte|tw|ng|mui|chakra|emotion)-/.test(c)
  );
// the analytics/test attributes a site puts on its own controls (their value is short; a long one is matched by its start)
const DATA_ATTR =
  /^(data-)?(testid|test-id|test|cy|qa|e2e|action|track|tracking|analytics|event|automation-id|ph-capture-attribute-\w+)$/i;
const dataSelector = (d?: Record<string, string>) => {
  for (const [k, v] of Object.entries(d ?? {})) {
    if (v && v.length <= 80 && DATA_ATTR.test(k)) return attr(k.startsWith("data-") ? k : `data-${k}`, v);
  }
  return undefined;
};
/** A stable selector for a control with no words, from what the recording kept of it, best first: data-testid and the
 * site's other data-* attributes, aria-label, title, a plain id, name, a class a person named. `rowIcon`: inside the key's
 * row the last resort is where an action control sits (the button with an svg; else the last button): the runner looks
 * only inside our pinned row and presses it only when exactly one is there. undefined = nothing stable. */
export function stableSelector(e: NonNullable<RecRow["el"]> | undefined, rowIcon = false): string | undefined {
  if (!e) return undefined;
  if (e.testid) return attr("data-testid", e.testid);
  const d = dataSelector(e.data);
  if (d) return d;
  // a name that holds this run's key name is another name on the next run
  if (e.aria && !/ks-muse-/.test(e.aria)) return attr("aria-label", e.aria);
  if (e.title && !/ks-muse-/.test(e.title)) return attr("title", e.title);
  if (stableId(e.id)) return idSelector(e.id as string);
  if (e.name) return attr("name", e.name);
  const c = stableClass(e.cls);
  if (c) return `${e.tag && /^[a-z]+$/.test(e.tag) ? e.tag : ""}.${c}`;
  if (rowIcon && /^(button|svg|span|i|div|a)?$/.test(e.tag ?? "")) {
    return e.hasIcon ? "button:has(svg)" : "button:last-of-type";
  }
  return undefined;
}
const anyAccount = (page: string) =>
  page.split("/").map((p, i) =>
    i && (/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(p) || (/\d/.test(p) && p.length >= 12)) ? "*" : p
  )
    .join("/");
// the page an address is, for comparing two looks: host and path, no trailing slash
const at = (p?: string) => anyAccount(p ?? "").replace(/\/+$/, "");
const flatWords = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A card that opens one of the account's own things (a project, a workspace): its words hold the name the address gained
 * by pressing it, and more (an id, a date). Another account has another name, so it can't be found by its words: it is the
 * only link beside its siblings that ends like the page it led to. null = not such a card, or nothing safe to find it by. */
function onlyCard(s: RecRow): string | null {
  if (s.do !== "click" || s.role !== "link" || !s.text || !s.after || host(s.after) !== host(s.page)) return null;
  const had = (s.page ?? "").split("/"), to = s.after.replace(/\/+$/, "").split("/");
  const words = flatWords(s.text);
  // `page` has the account's ids masked as *, `after` has not: a masked segment is the one at the same place
  const named = to.some((x, k) =>
    k > 0 && !had.includes(x) && had[k] !== "*" && flatWords(x).length >= 6 && words.includes(flatWords(x)) &&
    words.length >= flatWords(x).length + 6
  );
  const last = to.at(-1)!;
  if (!named || words.includes(flatWords(last)) || !/^[a-z][a-z-]{2,17}$/.test(last)) return null;
  const a = `a[href$="/${last}"]`;
  return `${a}:not(:has(~ ${a})):not(${a} ~ a)`;
}

// An icon with no attributes at all is found by where action icons sit: the icon button in the last cell of the row. The
// runner looks for it only inside our pinned row and presses it only when exactly one is there.
const LAST_CELL_ICON = `td:last-child button:has(svg)`;

// an option's date is today's ("30 days (Jan 15, 2027)"): the words before it are the control
const undated = (t: string) => t.replace(/\s*\([^()]*\b(?:19|20)\d\d\b[^()]*\)\s*$/, "");

// A delete behind the browser's own confirm(): the runner answers OK only to words the recipe names, so the recipe gets
// the longest part of what it said that doesn't name this run's key.
function nativeOf(rows: (RecRow | undefined)[]): { nativeConfirm?: string } {
  const said = rows.find((r) => r?.nativeConfirm)?.nativeConfirm ?? "";
  const part = said.split(/ks-muse-[0-9a-z]+|<masked>|<email>|["'“”]/).map((x) => x.trim())
    .sort((a, b) => b.length - a.length)[0] ?? "";
  return part.length >= 8 && /delete|remove|revoke/i.test(part) ? { nativeConfirm: part } : {};
}

// What the sign-up asked the person to agree to: the "By continuing, you agree to…" lines the guide read, and any
// "I agree" box it ticked. Only ever what was seen: a recording with neither says nothing.
function termsOf(rows: RecRow[]): SignUpTerms | null {
  const agreements: { text: string; links: string[] }[] = rows
    .filter((r) => r.kind === "seen" && r.what === "agreement" && r.text)
    .map((r) => ({ text: r.text!, links: r.links ?? [] }));
  for (const r of rows) {
    if (r.kind !== "step" || r.do !== "click" || isGoogle(r.page) || /close|delete/i.test(r.page ?? "")) continue;
    if (!/\b(i (agree|accept)|terms of (service|use))\b/i.test(r.text ?? "")) continue;
    if (!agreements.some((a) => a.text.includes(r.text!))) agreements.push({ text: r.text!, links: [] });
  }
  const at = rows.find((r) => r.kind === "run")?.ts;
  return termsFrom({ agreements }, new Date(at ?? Date.now()).toISOString().slice(0, 10));
}

/** A recorded address as a path for `revoke.verify`: only when no part of it is an id (an account's or a key's). Never
 * a host or a query. */
function cleanPath(page: string | undefined): string | null {
  const path = "/" + (page ?? "").split(/[?#]/)[0].split("/").slice(1).join("/").replace(/\/+$/, "");
  const idLike = (seg: string) =>
    /\d{5,}|[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) || (/[a-z]/i.test(seg) && /\d/.test(seg) && seg.length >= 12) ||
    /^ks[-_]/i.test(seg);
  return /^\/[A-Za-z0-9_\-./]{1,119}$/.test(path) && !path.split("/").some(idLike) ? path : null;
}

/** `revoke.verify` from the recording: the steps Muse's guide verified its own delete by, as the closed step list the
 * engine runs (lint_v1.ts verifyProblems; the guide's own writer is keystand-internal tools/muse/verify.ts). Two
 * recorded forms: rows `{kind: "verify-step", action, path?, text?}` in order, or one `{kind: "verify", what: "gone",
 * page}` (the guide loaded that page again and our key's name was gone). Our key's name is written "{label}", an
 * address as a path with no id in it (else a reload), text only when short and plain. No expect-* step: nothing. */
export function verifyOf(rows: RecRow[]): VerifyStep[] | undefined {
  const label = rows.find((r) => r.kind === "run")?.label ?? "";
  const out: VerifyStep[] = [];
  const recorded = rows.filter((r) => r.kind === "verify-step");
  if (recorded.length) {
    for (const r of recorded.slice(0, 8)) {
      const what = String(r.action ?? "");
      if (what === "goto") {
        const path = cleanPath(r.path ?? r.page);
        out.push(path ? { action: "goto", path } : { action: "reload" });
      } else if (what === "expect-text") {
        const text = String(r.text ?? "").trim().replaceAll(label || "\u0000", "{label}");
        if (
          text.length >= 2 && text.length <= 60 && /^[\p{L}\p{N} .,!?'’:()-]+$/u.test(text.replaceAll("{label}", "x"))
        ) {
          out.push({ action: "expect-text", text });
        }
      } else if (what === "expect-absent") out.push({ action: "expect-absent", text: "{label}" });
      else if (what === "reload" || what === "wait-list-drawn" || what === "expect-count-drops") {
        out.push({ action: what });
      }
    }
  } else {
    const v = [...rows].reverse().find((r) => r.kind === "verify" && r.what === "gone");
    if (!v) return undefined;
    const path = cleanPath(v.page);
    out.push(path ? { action: "goto", path } : { action: "reload" }, { action: "wait-list-drawn" }, {
      action: "expect-absent",
      text: "{label}",
    });
  }
  return out.some((st) => st.action.startsWith("expect-")) ? out : undefined;
}

/** The same draft with the delete written as method auto (`phasesFromRecording(rows, { revoke: "auto" })`). */
export type MusePhasesAuto = Omit<MusePhases, "revoke"> & { revoke: AutoRevoke | null };

export function phasesFromRecording(rows: RecRow[]): MusePhases;
export function phasesFromRecording(rows: RecRow[], opts: { revoke: "auto" }): MusePhasesAuto;
export function phasesFromRecording(rows: RecRow[], opts: ConvertOpts): MusePhases | MusePhasesAuto;
export function phasesFromRecording(rows: RecRow[], opts: ConvertOpts = {}): MusePhases | MusePhasesAuto {
  return build(rows, opts);
}

function build(rows: RecRow[], opts: ConvertOpts): MusePhases | MusePhasesAuto {
  const label = rows.find((r) => r.kind === "run")?.label ?? "";
  // an address carries the account's own ids (/o/<uuid>/keys): pages end up in notes, and the lint refuses them there
  const out_notes: string[] = [];
  let steps = rows.filter((r) => r.kind === "step").map((r) => r.page ? { ...r, page: anyAccount(r.page) } : r);
  // A control named with the person's email (the account menu: "R Jane Doe jane@example.com") is another name on every
  // account and must never reach a recipe: its words go, and it is found by its own attributes or left out, said.
  const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
  // A name made only of zero-width characters (an icon-only button) is no name, and invisible characters never stay in a
  // recipe: the control is found by its own attributes or left out, said.
  const INVISIBLE = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu;
  steps = steps.map((r, i) => {
    if (!r.text) return r;
    const seen = r.text.replace(INVISIBLE, "").trim();
    if (seen && !EMAIL.test(seen)) return seen === r.text ? r : { ...r, text: seen };
    out_notes.push(
      seen
        ? `step ${
          i + 1
        }, a control named with an email (the account menu) has no words kept: found by its attributes, else left out; check a replay`
        : `step ${
          i + 1
        }, an icon-only control has an invisible name: found by its attributes, else left out; check a replay`,
    );
    return { ...r, text: undefined };
  });
  // a control named after the key ("Delete ks-muse-ab12") has another name on the next run
  const unnamed = (t: string) =>
    label ? unmask(t).replaceAll(label, "").replace(/["'“”‘’`]/g, "").replace(/\s+/g, " ").trim() : unmask(t);
  // Before the key's name is typed, clicks that left a page and came back to it were a look around (Settings, a tab,
  // Back), not the way to the keys. Nothing typed, no box ticked and no first-time screen is ever cut out this way.
  {
    const typed = steps.findIndex((s) => s.do === "fill" && !!label && !!s.value?.includes(label));
    const plain = (s: RecRow) =>
      s.do === "click" && !!s.after && !isGoogle(s.page) && !isGoogle(s.after) && s.role !== "checkbox" &&
      !s.first_time && s.phase !== "signin" && s.phase !== "onboarding" && !WAY_IN.test(s.page ?? "") &&
      !ONBOARD.test(s.text ?? "") && !COOKIES.test(s.text ?? "");
    for (let i = 0, end = typed; i < end; i++) {
      for (let j = i + 1; j < end; j++) {
        const run = steps.slice(i, j + 1);
        if (at(steps[j].after) !== at(steps[i].page) || !run.every(plain)) continue;
        if (!run.some((s) => at(s.after) !== at(steps[i].page))) continue;
        steps.splice(i, run.length);
        end -= run.length;
        i--;
        break;
      }
    }
  }
  const retried: string[] = [];
  const out: MusePhases = {
    signUp: { screens: [] },
    onboarding: [],
    create: [],
    revoke: null,
    deleteAccount: { status: "not-offered", steps: [] },
    notes: retried,
  };
  retried.push(...out_notes);

  // a create the site refused at first (it wanted a fresh sign-in, say) is in the recording twice: what led into the failed
  // attempt and out of it is not the recipe
  if (label) {
    const names = steps.flatMap((s, i) => s.do === "fill" && s.value === label && !s.el?.inDialog ? [i] : []);
    const made = names.filter((i, k) => steps.slice(i + 1, names[k + 1] ?? steps.length).some((s) => s.creates_key));
    // The name typed twice in the create phase with only one create press: the form was opened, left and opened again
    // (Weaviate, 2026-12-18: "+ New key", name, role; then all of it once more and "Create key"). Replayed as recorded
    // the second "+ New key" sits under the first dialog. Only a recording that names its phases says which fills are
    // the create form's (a delete's confirm types the name too, in its own dialog).
    const typed = steps.flatMap((s, i) => s.do === "fill" && s.value === label && s.phase === "create" ? [i] : []);
    const delFirst = steps.findIndex((s) => s.phase === "delete" || s.objective === "delete_key");
    const again = typed.filter((i) => delFirst < 0 || i < delFirst);
    if (made.length <= 1 && again.length > 1) {
      const opener = (before: number) => {
        for (let i = before - 1; i >= 0; i--) {
          if (steps[i].do === "click" && OPENER.test(steps[i].text ?? "") && !isGoogle(steps[i].page)) return i;
        }
        return before;
      };
      const a = opener(again[0]), b = opener(again.at(-1)!);
      if (b > a) {
        steps = [...steps.slice(0, a), ...steps.slice(b)];
        retried.push(`the create form was opened ${again.length} times; the steps are the last time's`);
      }
    }
    if (made.length > 1) {
      const opener = (before: number) => {
        for (let i = before - 1; i >= 0; i--) {
          if (steps[i].do === "click" && OPENER.test(steps[i].text ?? "") && !isGoogle(steps[i].page)) return i;
        }
        return before;
      };
      steps = [...steps.slice(0, opener(made[0])), ...steps.slice(opener(made.at(-1)!))];
      retried.push(`the create was tried ${made.length} times; the steps are the last attempt's`);
    }
  }

  // where the key's name was typed, and where its row was deleted
  const fillAt = steps.findIndex((s) => s.do === "fill" && label && s.value?.includes(label));
  const afterFill = (s: RecRow, i: number) =>
    i > Math.max(fillAt, 0) && s.do === "click" &&
    (/(revoke|delete|remove).*(key|token)|^(delete|revoke|remove)$/i.test(s.text ?? "") ||
      !!label && (s.text ?? "").includes(label) && /^(delete|revoke|remove)$/i.test(unnamed(s.text ?? "")));
  const named = steps.findIndex((s, i) => afterFill(s, i) && (s.row ?? "").includes(label));
  const inRow = steps.findIndex((s, i) =>
    i > Math.max(fillAt, 0) && s.do === "click" && !!s.el?.inRow && !s.el.inDialog &&
    /^(delete|revoke|remove)\b/i.test(s.text ?? "")
  );
  // a trash can has no words: it is found by its own attribute, inside the row
  const iconSelector = (s: RecRow, rowIcon = false) => stableSelector(s.el, rowIcon && !!s.el?.inRow);
  const icon = steps.findIndex((s, i) =>
    i > Math.max(fillAt, 0) && s.do === "click" && !s.text && !!s.el?.inRow && !s.el.inDialog && !!iconSelector(s) &&
    (s.objective === "delete_key" ||
      /delete|remove|revoke|trash/i.test(
        `${s.el.testid} ${s.el.aria} ${s.el.title} ${s.el.cls} ${Object.values(s.el.data ?? {})}`,
      ))
  );
  // without an attribute, only when Muse pressed it to delete the key, it sat in our key's row, and a confirm followed
  const wordless = icon >= 0 || !label
    ? -1
    : steps.findIndex((s, i) =>
      i > Math.max(fillAt, 0) && s.do === "click" && !s.text && !iconSelector(s) && s.objective === "delete_key" &&
      s.el?.tag === "button" && (!s.el.inRow || s.el.inRow === label) && !s.el.inDialog &&
      steps[i + 1]?.do === "click" &&
      steps[i + 1].page === s.page &&
      // the confirm: "Delete", or a dialog's button that says more than the verb ("Understood, revoke API key", Soniox:
      // without this the confirm itself was written as the row's control, 2026-12-18)
      (/^(delete|revoke|remove)\b/i.test(steps[i + 1].text ?? "") ||
        !!steps[i + 1].el?.inDialog && /\b(delete|revoke|remove)\b/i.test(steps[i + 1].text ?? "")) &&
      !/account/i.test(steps[i + 1].text ?? "")
    );
  const found = wordless >= 0 ? wordless : icon >= 0 ? icon : inRow >= 0 ? inRow : named >= 0
    ? named
    // never a button inside a dialog: that is a confirm, and a recipe that presses it as the row's control finds nothing
    : steps.findIndex((s, i) => afterFill(s, i) && !s.el?.inDialog);
  // A press AFTER the mint with delete/remove/revoke wording is Muse's own cleanup of its test key (Vapi: "Remove *",
  // 2026-12-18, the run never saw the key listed): it is the revoke's row action, never a create step. It is used only
  // when nothing better was found.
  // The mint is the LAST create press before the delete phase (Vapi pressed it, removed a chip, pressed it again); a
  // press the recording calls part of the create form (`phase: create`) is never the cleanup.
  const delPhaseAt = steps.findIndex((s) => s.phase === "delete" || s.objective === "delete_key");
  const mintedAt = steps.findLastIndex((s, i) =>
    i > Math.max(fillAt, 0) && (delPhaseAt < 0 || i < delPhaseAt) && s.do === "click" && !!s.creates_key
  );
  const cleanup = (s: RecRow, i: number) =>
    mintedAt >= 0 && i > mintedAt && s.phase !== "create" && s.do === "click" && !s.creates_key && !isGoogle(s.page) &&
    DELETE_WORDING.test(s.text ?? "") && !/account/i.test(s.text ?? "");
  const cleanupFirst = steps.findIndex((s, i) => cleanup(s, i) && !s.el?.inDialog);
  // with no revoke found, the cleanup press is it; with one found right after it (the confirm) and not in a row, the
  // cleanup press is the row's control and the found press its confirm
  const cleanupAt = mintedAt < 0
    ? -1
    : found < 0
    ? (cleanupFirst >= 0 ? cleanupFirst : steps.findIndex(cleanup))
    : cleanupFirst >= 0 && cleanupFirst < found && found - cleanupFirst <= 2 && !steps[found].el?.inRow
    ? cleanupFirst
    : -1;
  // a menu button that has a name ("Actions for <key>") is neither an icon nor a delete: it is the row's control when
  // the delete that was found is an item in the menu it opened
  const prev = steps[found - 1];
  const trigger = found > 0 && steps[found].role === "menuitem" && prev.do === "click" && !!prev.el?.inRow &&
    !prev.el.inDialog && found - 1 > fillAt;
  const delAt = cleanupAt >= 0 ? cleanupAt : trigger ? found - 1 : found;
  if (fillAt < 0) out.notes.push("the recording never types the test key's name: no create steps could be written");

  // sign-up screens: the first visit to each page, in words
  const seenPages = new Set<string>();
  for (const s of steps) {
    if (isGoogle(s.page)) {
      if (!seenPages.has("google")) {
        out.signUp.screens.push(
          "Google's account list and basic-identity consent: the sign-in routine presses the profile's own account (not recipe steps).",
        );
      }
      seenPages.add("google");
    }
  }
  const firstSite = steps.find((s) => !isGoogle(s.page));
  if (firstSite) {
    out.signUp.screens.unshift(
      `${host(firstSite.page)}: ${
        wordsOf(firstSite)
      }. Sign-up and sign-in are the same button when it leads to Google.`,
    );
  }

  const upTo = fillAt < 0 ? steps.length : fillAt;
  const openerAt = (() => {
    for (let i = upTo - 1; i >= 0; i--) {
      if (steps[i].do === "click" && OPENER.test(steps[i].text ?? "") && !isGoogle(steps[i].page)) return i;
    }
    return -1;
  })();
  // before the form: onboarding screens and navigation
  const navEnd = openerAt < 0 ? upTo : openerAt;
  // where a site opens depends on what was open last: on the way to "the only project" every click may already be behind us
  const cardAt = steps.slice(0, navEnd).findLastIndex((s) => !!onlyCard(s));
  for (let i = 0; i < navEnd; i++) {
    const s = steps[i];
    const card = i === cardAt ? onlyCard(s) : null;
    if (card) {
      out.onboarding.push({
        action: "click",
        selector: card,
        note: `opens the account's only project (${
          host(s.page)
        }): its card is named after the account, so it is found by where it leads, and only when no sibling leads there too. Skipped when this screen is not there.`,
      });
      continue;
    }
    if (isGoogle(s.page) || s.do !== "click" || /(with google|sign ?in|log ?in|sign ?up)/i.test(s.text ?? "")) continue;
    // the provider's button on a sign-in or sign-up page often says only "Google": the sign-in routine presses it, and a
    // recipe step for it fails the moment the run is signed in (context7, 2026-12-16)
    if (s.phase === "signin" || /^(google|github|microsoft)$/i.test((s.text ?? "").trim())) continue;
    // a control with no words (a terms checkbox) is found by its selector or not at all
    const e = s.el ?? {};
    const sel = s.text ? null : recordedSel(s) ?? stableSelector(e) ?? null;
    if (!s.text && !sel) {
      out.notes.push(`step ${steps.indexOf(s) + 1}, a click on ${s.page} has no text and no selector: left out`);
      continue;
    }
    const v: V1 = {
      action: "click",
      selector: sel,
      ...(s.text ? { text: s.text } : {}),
      note: `recorded on ${host(s.page)}`,
    };
    if (
      i < cardAt || ONBOARD.test(`${s.text} ${s.page}`) || s.role === "checkbox" || s.first_time ||
      s.phase === "signin" || s.phase === "onboarding" || WAY_IN.test(s.page ?? "") || COOKIES.test(s.text ?? "")
    ) {
      out.onboarding.push({ ...v, note: `${v.note}. Skipped when this screen is not there.` });
    } else {out.create.push({
        ...v,
        note: `navigation as recorded (${host(s.page)}); the start URL may already be the keys page`,
      });}
  }
  // the create steps: opener, name, the mint, tidy-up clicks until the delete
  if (fillAt >= 0) {
    if (openerAt >= 0) {
      out.create.push({
        action: "click",
        selector: null,
        text: steps[openerAt].text,
        note: `opens the create form (${host(steps[openerAt].page)})`,
      });
    }
    if (openerAt >= 0) {
      for (let i = openerAt + 1; i < fillAt; i++) {
        const s = steps[i];
        if (s.do !== "click" || s.role === "textbox" || /^(input|textarea)$/.test(s.el?.tag ?? "") && !s.text) continue;
        if (isGoogle(s.page) || /^(cancel|close|back)\b/i.test(s.text ?? "") || !s.text) continue;
        out.create.push({
          action: "click",
          selector: null,
          text: undated(s.text),
          note: `a choice on the create form, as recorded (${host(s.page)})`,
        });
      }
    }
    const f = steps[fillAt];
    const e = f.el ?? {};
    const sel = stableId(e.id)
      ? idSelector(e.id as string)
      : e.name
      ? attr("name", e.name)
      : e.testid
      ? attr("data-testid", e.testid)
      : e.placeholder
      ? attr("placeholder", e.placeholder)
      : e.aria
      ? attr("aria-label", e.aria)
      : f.text
      ? attr("placeholder", f.text)
      : "";
    if (!sel) {
      throw new Error(
        `the key name field has no stable selector: its id${
          e.id ? ` is generated (${e.id.length} characters)` : " is missing"
        } and the recording has no name, placeholder, aria-label, test id or words for it`,
      );
    }
    const exact = !!(stableId(e.id) || e.name || e.testid || e.placeholder || e.aria);
    out.create.push({
      action: "fill",
      selector: sel,
      value: "{label}",
      note: exact
        ? `the key name field, from the page's own attributes (${e.tag}) as Playwright pressed it`
        : `the key name field. SELECTOR GUESSED from the textbox's name "${f.text}": check it on a replay`,
    });
    const end = delAt < 0 ? steps.length : delAt;
    const mintEnd = delPhaseAt > fillAt ? Math.min(end, delPhaseAt) : end;
    let mintAt = steps.findLastIndex((s, i) =>
      i > fillAt && i < mintEnd && s.do === "click" && !!s.creates_key && !steps[i - 1]?.creates_key
    );
    for (let i = fillAt + 1; mintAt < 0 && i < end; i++) {
      if (steps[i].do === "click" && MINT.test(steps[i].text ?? "")) mintAt = i;
    }
    // what was chosen on the form (a key type, an expiry, a project, a permission) is pressed again
    const choice = (s: RecRow) => {
      if (s.do !== "click" || isGoogle(s.page) || /^(cancel|close|back)\b/i.test(s.text ?? "")) return;
      // delete/remove wording is refused outside revoke: a chip taken off the form (Vapi's "Remove *") is left out, said
      if (s.creates_key || DELETE_WORDING.test(s.text ?? "")) {
        if (DELETE_WORDING.test(s.text ?? "")) {
          out.notes.push(
            `step ${steps.indexOf(s) + 1}, '${s.text}' on the create form is left out (remove wording): check a replay`,
          );
        }
        return;
      }
      const sel = s.text ? null : recordedSel(s) ?? stableSelector(s.el) ?? null;
      if (!s.text && !sel) {
        return void out.notes.push(
          `step ${steps.indexOf(s) + 1}, a click on the create form has no text and no selector: left out`,
        );
      }
      out.create.push({
        action: "click",
        selector: sel,
        ...(s.text ? { text: undated(s.text) } : {}),
        note: `a choice on the create form, as recorded (${host(s.page)})`,
      });
    };
    for (let i = fillAt + 1; i < mintAt; i++) choice(steps[i]);
    // A create button that only opens a confirm dialog (GitHub: "Generate token" twice): the press inside the dialog
    // that opened right after it is the mint, and the first press is a plain click.
    if (mintAt >= 0) {
      const next = steps[mintAt + 1];
      if (
        mintAt + 1 < end && next?.do === "click" && !!next.creates_key && !!next.el?.inDialog &&
        !steps[mintAt].el?.inDialog && next.page === steps[mintAt].page
      ) {
        out.create.push({
          action: "click",
          selector: null,
          text: steps[mintAt].text,
          note: `opens the confirm dialog; the mint is the press inside it (${host(steps[mintAt].page)})`,
        });
        mintAt++;
      }
    }
    if (mintAt < 0) out.notes.push("no create click found after the key name");
    else {
      out.create.push({
        action: "click",
        selector: null,
        text: steps[mintAt].text,
        mints: true,
        note: `the create click (${host(steps[mintAt].page)})`,
      });
      // only a Show button: a dialog's Copy may write more than the key (Composio), and the key is usually on the page
      const show = steps.slice(mintAt + 1, end).find((s) =>
        s.do === "click" && /^(show|reveal|view)\b/i.test(s.text ?? "")
      );
      out.create.push({
        action: "readKey",
        selector: null,
        ...(show ? { reveal: { text: show.text! } } : {}),
        note:
          "the key is read from the page after the create click; add the prefix and a reveal step if the recording shows a Show or Copy button",
      });
      for (let i = mintAt + 1; i < (delAt < 0 ? steps.length : delAt); i++) {
        const s = steps[i];
        // Muse names the step, Playwright presses it, and the press is the recipe: a click in the create phase is never
        // left out for what it is called (Deepgram's "I know I can't access this key's secret again" box was). Only Copy
        // and Show are not steps (Show is the readKey's reveal), nor a second create press.
        if (s.do !== "click" || s.creates_key || /^(copy|show|reveal|view)\b/i.test(s.text ?? "")) continue;
        // delete/remove/revoke wording after the mint is the revoke's row action, never a create step
        if (DELETE_WORDING.test(s.text ?? "")) continue;
        const closes = /^(done|close|ok|got it)$/i.test(s.text ?? "");
        const box = s.el?.type === "checkbox";
        // an older recording has no phases, so only what is surely part of the dialog can be told from looking around
        if (s.phase !== "create" && !closes && !box) continue;
        const sel = box || !s.text ? (recordedSel(s) ?? stableSelector(s.el) ?? null) : null;
        if (!sel && !s.text) {
          out.notes.push(
            `step ${
              steps.indexOf(s) + 1
            }, a click after the create click has no text and no selector: it could not be written`,
          );
          continue;
        }
        out.create.push({
          action: "click",
          selector: sel,
          ...(sel ? {} : { text: s.text }),
          note: closes
            ? "closes the created-key dialog after the key is read"
            : `pressed after the key was made, as recorded (${host(s.page)})`,
        });
      }
    }
  }
  // revoke: the delete in the key's row, then its confirm
  if (delAt >= 0) {
    // "Delete" found as a menu item: the row's own control is the trigger pressed just before it, whatever it is called
    const before = steps[delAt - 1];
    const trigger = steps[delAt].role === "menuitem" && before?.do === "click" && !!before.el?.inRow &&
        !before.el.inDialog && before.page === steps[delAt].page
      ? delAt - 1
      : delAt;
    const d = steps[trigger];
    let at = trigger + 1;
    const isDelete = (s?: RecRow) =>
      !!s && s.do === "click" && s.page === d.page && /^(delete|revoke|remove|confirm|yes|ok)\b/i.test(s.text ?? "") &&
      !/account/i.test(s.text ?? "");
    // the row's control may only open a menu; the delete is an item in it
    const item = steps[at]?.role === "menuitem" && isDelete(steps[at]) ? steps[at++] : undefined;
    // and the confirm dialog may want the key's name, or a word, typed first
    let confirmType: string | undefined;
    for (; steps[at] && steps[at].page === d.page; at++) {
      const s = steps[at], v = (s.value ?? "").trim();
      if (s.do === "fill" && label && v === label) confirmType = "{label}";
      // a word, or the few fixed words the dialog asks for (Gladia: type "revoke API key"); never anything with a digit
      else if (s.do === "fill" && v.length <= 40 && /^[A-Za-z]+(?: [A-Za-z]+){0,5}$/.test(v)) confirmType = v;
      else if (!(s.do === "click" && s.el?.type === "checkbox")) break;
    }
    // a confirm inside the dialog may say more than the verb ("I understand, delete this token")
    const isDialogDelete = (s?: RecRow) =>
      !!s && s.do === "click" && s.page === d.page && !!s.el?.inDialog &&
      /\b(delete|revoke|remove)\b/i.test(s.text ?? "") && !/account/i.test(s.text ?? "");
    const confirm = isDelete(steps[at]) || isDialogDelete(steps[at]) ? steps[at] : undefined;
    if (!d.text && !stableSelector(d.el, !!d.el?.inRow) && delAt !== wordless) {
      out.notes.push(
        `step ${steps.indexOf(d) + 1}, the delete control has no text and no stable selector: revoke not written`,
      );
      out.revoke = null;
    } else {
      out.revoke = {
        rowText: "{label}",
        ...(delAt === wordless ? { rowButtonSelector: LAST_CELL_ICON } : delAt === icon ||
            trigger && (!d.text || !!label && d.text.includes(label)) && iconSelector(d, !d.text)
          ? { rowButtonSelector: iconSelector(d, !d.text) }
          : { rowButton: unnamed(d.text || "Delete") }),
        ...(item ? { menuItem: unnamed(item.text!) } : {}),
        ...(confirm && confirmType ? { confirmType } : {}),
        ...(confirm ? { confirmButton: unnamed(confirm.text!) } : {}),
        ...nativeOf([d, item, confirm]),
        note: `from the recording: ${wordsOf(d)}${
          confirm ? `, then ${wordsOf(confirm)}` : ""
        }. Found by the key's name alone; check it on a replay (a list that is not a table is not read by the runners yet).`,
      };
    }
    if (opts.revoke === "auto") {
      // Method auto: no control is named. What the recording pressed stays as words under `recorded`, which no engine
      // reads. When the guide kept the row's controls, the auto chooser is run on them here, offline: if it would not
      // press the control Muse pressed, the revoke is held back and the note says why.
      const named = (out.revoke ?? {}) as Record<string, unknown>;
      // a control with no words and no selector is what auto is for: the named method's "not written" note goes
      out.notes = out.notes.map((n) =>
        n.replace(
          /no stable selector: revoke not written$/,
          "no stable selector: left to method auto, which reads the row",
        )
      );
      const recorded: Record<string, string> = {};
      for (const k of ["rowButton", "rowButtonSelector", "menuItem", "confirmButton", "confirmType", "nativeConfirm"]) {
        if (typeof named[k] === "string" && named[k]) recorded[k] = String(named[k]).slice(0, 300);
      }
      recorded.note = `${wordsOf(d)}${item ? `, then ${wordsOf(item)}` : ""}${
        confirm ? `, then ${wordsOf(confirm)}` : ""
      }`
        .replace(/https?:\S+/g, "").slice(0, 300);
      const press = steps[trigger];
      const would = press.rowControls ? pickRowControl(press.rowControls, { label }) : null;
      if (would && (!("pick" in would) || would.pick !== press.rowControl)) {
        out.notes.push(
          `method auto does not fit this site as recorded (${
            "stop" in would ? would.stop : "it would press another control of the row"
          }): revoke not written`,
        );
        out.revoke = null;
      } else {
        const verify = verifyOf(rows);
        (out as unknown as MusePhasesAuto).revoke = {
          method: "auto",
          rowText: "{label}",
          // our key's name is what auto types by itself; a fixed word the dialog wants is kept
          ...(confirm && confirmType && confirmType !== "{label}" ? { confirmType } : {}),
          ...(verify ? { verify } : {}),
          recorded,
          note: "method auto: the engine finds the key's row and reads its controls itself. `recorded` is what the " +
            "recording pressed, kept as documentation only." +
            (would ? " The auto chooser picks the control the recording pressed." : ""),
        };
      }
    }
    // account deletion: everything after the confirm that is about the account
    const rest = steps.slice(confirm ? at + 1 : delAt + 1).filter((s) => !isGoogle(s.page));
    const acct = rest.findIndex((s) => /(account|profile|settings|user menu)/i.test(`${s.text} ${s.page}`));
    const words = (acct < 0 ? [] : rest.slice(acct)).map((s) =>
      (s.do === "fill" ? `type the words the box asks for ("${s.text}") ` : "") +
      `${s.do === "fill" ? "" : "click "}${wordsOf(s)}`.trim()
    );
    if (words.length) {
      const last = rest[rest.length - 1];
      out.deleteAccount = {
        status: "mapped",
        url: `https://${rest[acct].page}`,
        steps: [
          ...words.map((w, i) => `${i + 1}. ${w}`),
          `Recorded end state: ${host(rows.find((r) => r.kind === "done")?.page ?? last.page)}.`,
        ],
        // steps a machine can press are words to click or type into; a goto or a wordless icon leaves the prose only
        ...(rest.slice(acct).every((s) => (s.do === "click" || (s.do === "fill" && s.value)) && s.text)
          ? {
            run: rest.slice(acct).map((s) => ({
              do: s.do === "fill" ? "fill" as const : "click" as const,
              ...(s.role ? { role: s.role } : {}),
              text: s.text ?? "",
              ...(s.do === "fill" ? { value: s.value ?? "" } : {}),
            })),
          }
          : {}),
      };
    }
  }
  // The guide saw the page say, after the delete press, that the delete is finished by an emailed confirmation (an
  // "email_confirm" row; the guide reads no mail). The revoke gets `emailConfirm`: the sender is the site's own domain,
  // which is all a recording can know, and the subject and any button are for a person to fill in from the real mail.
  const mailed = rows.find((r) => r.kind === "email_confirm");
  if (mailed) {
    const from = baseDomain(host(mailed.page));
    const kind = mailed.wants === "code" ? "code" : "link";
    if (out.revoke && SENDER_DOMAIN_RE.test(from)) {
      (out.revoke as Record<string, unknown>).emailConfirm = {
        from,
        kind,
        ...(kind === "code" && out.revoke.confirmButton ? { button: out.revoke.confirmButton } : {}),
        note:
          "from the recording: after the delete press the page said to confirm by email. The sender is assumed to " +
          "be the site's own domain; check it, and add subjectRe, against the real message.",
      };
    }
    out.notes.push(
      `the delete is finished by an emailed ${kind} (the page said so after the press)` +
        (out.revoke ? ": revoke.emailConfirm written, sender assumed" : "; no revoke was written to carry it"),
    );
  }
  // A navigation press into a risky area (a "Members" link Muse opened while looking for the keys, Jupiter 2026-12-19) was a
  // look around, not the way to the keys: kept, the whole recipe fails the lint. Only onboarding and navigation clicks, only
  // the risky-area rule: destructive wording, a choice on the create form and the mint stay, and the lint refuses them.
  const risky = (s: V1, optional: boolean) => {
    if (s.mints || s.action !== "click") return false;
    const c = { E: [] as string[], W: [] as string[] };
    const words: [string, string][] = [];
    if (s.text) words.push(["text", s.text]);
    if (s.selector) words.push(["selector", s.selector]);
    wordRules(c as unknown as Parameters<typeof wordRules>[0], words, (w) => w === "selector", optional);
    return c.E.length > 0 && c.E.every((e) => e.includes("risky area"));
  };
  const lookAround = (s: V1, phase: "onboarding" | "create") =>
    (phase === "onboarding" || (s.note ?? "").startsWith("navigation as recorded")) &&
    risky(s, phase === "onboarding");
  for (const phase of ["onboarding", "create"] as const) {
    out[phase] = out[phase].filter((s) => {
      if (!lookAround(s, phase)) return true;
      out.notes.push(
        `'${s.text ?? s.selector}' (${phase}) left out: a press into a risky area (members, billing...) the lint ` +
          "refuses outside revoke; a look around on the way to the keys, check a replay",
      );
      return false;
    });
  }
  const terms = termsOf(rows);
  if (terms) out.signUp.terms = terms;
  if (!rows.some((r) => r.kind === "done")) {
    out.notes.push("the recording has no 'done' line: it may have stopped early");
  }
  return out;
}

// ---------- replay through the loop classifier (report only) ----------
// Step 2 of the engine rethink adds a look -> classify -> act loop: one reversible move per screen kind, decided from a
// PageSnapshot (names, roles, input types, counts), never a create or delete press. This asks, offline and from a recording,
// where that loop would have moved differently from the recorded press. It changes no phase and presses nothing. Until
// engine-step2 exists the classifier is a stub that says it is not ready, and the report says so instead of comparing.
export interface ScreenSnapshot {
  url?: string;
  controls: { name: string; role: string }[];
  inputs?: { type: string; name?: string }[];
  words?: string[];
}
/** One loop move: the screen kind it saw, the control it would press (null: none), and whether the kind stops the run. */
export interface LoopMove {
  kind: string;
  press: string | null;
  terminal?: boolean;
}
export interface LoopClassifier {
  /** false for the stub: nothing is compared */
  ready: boolean;
  classify(snap: ScreenSnapshot): LoopMove;
}
/** What stands in until the step-2 classifier is imported: it moves nowhere and says it is not ready. */
export const STUB_CLASSIFIER: LoopClassifier = {
  ready: false,
  classify: () => ({ kind: "other", press: null }),
};
export interface ReplayDifference {
  /** the row's place among the recording's step rows */
  step: number;
  page?: string;
  recorded: string;
  engine: LoopMove;
  /** press: the engine would press another control; none: it would press nothing; stop: its kind is terminal */
  how: "press" | "none" | "stop";
}
export interface ReplayReport {
  ready: boolean;
  compared: number;
  /** steps the loop never presses (the create click, a delete, fills) or that have no recorded screen */
  skipped: { mint: number; delete: number; fill: number; noScreen: number };
  differences: ReplayDifference[];
}
const squashName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const sameName = (a: string, b: string) => {
  const x = squashName(a), y = squashName(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};

export function replayThroughLoop(rows: RecRow[], loop: LoopClassifier = STUB_CLASSIFIER): ReplayReport {
  const report: ReplayReport = {
    ready: loop.ready,
    compared: 0,
    skipped: { mint: 0, delete: 0, fill: 0, noScreen: 0 },
    differences: [],
  };
  const steps = rows.filter((r) => r.kind === "step");
  steps.forEach((r, step) => {
    if (r.do !== "click") return void report.skipped.fill++;
    // the create and delete presses stay with the mint and revoke code, never the loop
    if (r.creates_key) return void report.skipped.mint++;
    if (r.objective === "delete_key" || /^(delete|revoke|remove)\b/i.test(r.text ?? "") || r.el?.inRow) {
      return void report.skipped.delete++;
    }
    if (!r.screen) return void report.skipped.noScreen++;
    if (!loop.ready) return;
    report.compared++;
    const recorded = r.text ?? r.el?.aria ?? r.el?.title ?? r.el?.testid ?? "";
    const move = loop.classify(r.screen);
    const d = (how: ReplayDifference["how"]) =>
      report.differences.push({ step, page: r.page, recorded, engine: move, how });
    if (move.terminal) d("stop");
    else if (move.press === null) d("none");
    else if (!sameName(move.press, recorded)) d("press");
  });
  return report;
}
