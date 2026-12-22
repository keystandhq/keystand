// A recipe's click target that is not on the page (docs/engine-loop.md, "A target that is not there"). After the reach
// loop had its turn, the page is looked at once more for the SAME control under other words: the same words written another
// way (case, a plus sign, a plural, an accessible name where the recipe has the text), another wording of "create a key"
// on a keys page, another wording of the link to the keys page. Or the step is already done: the form its button opens
// is showing, the page its link leads to is this one.
//
// Pure: a function of a snapshot and the recipe's own words. It names ONE control or nothing; two that fit is nothing.
// Never a control with delete-like words, money, people or accepting; never anything on a screen that is a person's; and
// in the form that makes a key no create-like button at all (that one is the recipe's create step, pressed once, there).
// The runner calls this only for a plain click before the create click (run.ts).
import type { Snap, SnapNode } from "./snapshot.ts";
import { classifyScreen, focusOf, KEY_WORDS, MIN_CONF, type ScreenKind, type Verdict } from "./screen.ts";

export type AltRule = "same-words" | "create-synonym" | "create-bare" | "keys-nav";
export type Alt =
  | { act: "press"; node: SnapNode; rule: AltRule }
  /** nothing to press: what the step is for is already on the screen */
  | { act: "skip"; rule: "form-open" | "already-there" | "nav-passed" };

/** Never an alternative, whatever else fits: what removes or changes a key. */
export const ALT_DESTRUCTIVE =
  /\b(delete|remove|revoke|destroy|deactivate|disable|re-?generate|rotate|roll|reset|expire|archive|clear|erase|purge|trash)\b/i;
/** Nor money, people, signing out, accepting, or making a workspace. */
const ALT_NEVER =
  /\b(pay|payment|upgrade|subscribe|subscription|billing|buy|purchase|checkout|trial|pricing|card|invite|members?|join|import|connect|deploy|publish|send|sign ?out|log ?out|accept|allow|authori[sz]e|approve|organi[sz]ation|workspace|team)\b/i;
const VERB = /\b(create|generate|new|add|make|issue|get)\b|^\W*\+/i;
const BARE_VERB = /^\W*(create|generate|new|add)( new)?\W*$/i;
const PRESS_ROLES = new Set(["button", "link", "menuitem", "tab"]);
/** A step whose words pick something for the key (a scope, a role, an expiry) is never passed over: without it the key
 * would be made with whatever the site defaults to. */
export const ALT_CHOICE =
  /\b(read|write|scopes?|permissions?|admin|owner|roles?|full|all|only|restricted|limited|expir\w*|never|days?|weeks?|months?|years?|hours?|members?|production|live|test|sandbox)\b|\d/i;
/** How sure the reader must be that this is the keys page before a leading step is passed over. */
export const NAV_PASSED_CONF = 0.9;
/** Screens where nothing is pressed in place of the recipe's control: a person's, the sign-in routine's, the key's own. */
const HANDS_OFF: ReadonlySet<ScreenKind> = new Set<ScreenKind>([
  "captcha",
  "payment",
  "phone",
  "passkey",
  "key-shown-once",
  "cookie-banner",
  "account-picker",
  "wall",
  "emailed-wait",
  "password-only",
  "sign-in-chooser",
  "error",
  "person-question",
  "terms",
]);

/** A name as compared: lower case, no plus sign, arrow or punctuation, plurals of the key words made singular. */
export function altNorm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ")
    .map((w) => w.replace(/^(key|token|secret|credential)s$/, "$1")).join(" ");
}
const nounOf = (s: string) =>
  /token/i.test(s) ? "token" : /secret/i.test(s) ? "secret" : /credential/i.test(s) ? "cred" : "key";

/** What the recipe's step is for, from its own words: opening the create form, going to the keys page, or neither. */
export function intentOf(want: string[]): "opener" | "nav" | "plain" {
  if (want.some((w) => VERB.test(w) && KEY_WORDS.test(w))) return "opener";
  if (want.some((w) => KEY_WORDS.test(w) && !VERB.test(w) && w.trim().split(/\s+/).length <= 4)) return "nav";
  return "plain";
}

/** The one control to press in place of a click target that is not there, or the step is already done, or null.
 * `want`: the words of the step's own locators. `mint`: the words of the recipe's create step.
 * `lead`: the step is one of the recipe's leading clicks that only lead to the keys page (run.ts `leadClick`: before any
 * fill, select or create, and not the click right before them, which opens the form). Such a step whose control is not
 * there while the page IS the keys page, for sure, is passed over (`nav-passed`): the menu it opens is not needed here.
 * `exact`: a leading step was passed over earlier in this run, so nothing is pressed under OTHER words any more (only the
 * same words written another way): the recipe's own opener and create step must be there as written. */
export function altFor(
  snap: Snap,
  want: string[],
  o: { mint?: string[]; lead?: boolean; exact?: boolean } = {},
  vd: Verdict = classifyScreen(snap),
): Alt | null {
  want = want.map((w) => w.trim()).filter((w) => w.length > 1 && w.length <= 80);
  if (!want.length) return null;
  // a step that itself asks for a delete-like control gets no stand-in and is never "already done"
  if (want.some((w) => ALT_DESTRUCTIVE.test(w))) return null;
  if (HANDS_OFF.has(vd.kind) && vd.conf >= MIN_CONF) return null;
  const f = focusOf(snap);
  const intent = intentOf(want);
  const form = vd.kind === "create-key-dialog";
  const mint = new Set((o.mint ?? []).map(altNorm));
  const cands = f.nodes.filter((n) =>
    PRESS_ROLES.has(n.role) && !n.disabled && !!n.name && n.in !== "banner" && !ALT_DESTRUCTIVE.test(n.name) &&
    !ALT_NEVER.test(n.name) &&
    // in the form that makes a key, a create-like button is the create step's and nobody else's
    !(form && (VERB.test(n.name) || mint.has(altNorm(n.name))))
  );
  // 1. the same words, written another way
  const wn = new Set(want.map(altNorm));
  const same = cands.filter((n) => wn.has(altNorm(n.name)));
  if (same.length === 1) return { act: "press", node: same[0], rule: "same-words" };
  if (same.length > 1) return null;
  const one = (xs: SnapNode[]): SnapNode | null => {
    if (xs.length === 1) return xs[0];
    const nouns = new Set(want.map(nounOf));
    const near = xs.filter((n) => nouns.has(nounOf(n.name)));
    return near.length === 1 ? near[0] : null;
  };
  if (o.exact) return null;
  if (intent === "opener") {
    // the form the button opens is already showing: the step is done
    if (form && vd.conf >= 0.8) return { act: "skip", rule: "form-open" };
    // another wording of "create a key" is pressed only on a page that is the keys page by its heading or its address
    // (a home page's quick-start button is not it), and only while no form is open on it
    if (vd.kind !== "keys-page" || vd.conf < 0.8) return null;
    if (f.nodes.some((n) => n.role === "textbox" && n.type !== "search" && !/\b(search|filter)\b/i.test(n.name))) {
      return null;
    }
    const strong = cands.filter((n) => VERB.test(n.name) && KEY_WORDS.test(n.name));
    if (strong.length) {
      const hit = one(strong);
      return hit ? { act: "press", node: hit, rule: "create-synonym" } : null;
    }
    const bare = cands.filter((n) => BARE_VERB.test(n.name));
    return bare.length === 1 ? { act: "press", node: bare[0], rule: "create-bare" } : null;
  }
  if (intent === "nav") {
    if (vd.kind === "keys-page" && vd.conf >= 0.8 && !f.dialog) return { act: "skip", rule: "already-there" };
    if (form) return null;
    const navs = cands.filter((n) =>
      KEY_WORDS.test(n.name) && !VERB.test(n.name) && n.name.trim().split(/\s+/).length <= 4
    );
    const hit = navs.length ? one(navs) : null;
    return hit ? { act: "press", node: hit, rule: "keys-nav" } : null;
  }
  // a leading click with plain words ("Access", "Personal", a menu on the way): passed over only on the keys page itself,
  // read with certainty, with no dialog up, and never when its words choose something for the key
  if (
    o.lead && vd.kind === "keys-page" && vd.conf >= NAV_PASSED_CONF && !f.dialog &&
    !want.some((w) => ALT_CHOICE.test(w.replace(/[_-]+/g, " ")))
  ) return { act: "skip", rule: "nav-passed" };
  return null;
}
