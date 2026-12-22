// The reach loop: from wherever a run finds itself to the keys page, one REVERSIBLE move at a time.
//
//   snapshot (snapshot.ts) -> classify (screen.ts) -> one move from the fixed policy table below -> snapshot again
//
// Strictly bounded: at most MAX_MOVES moves, the screen must change after each, the same move is never made twice on the
// same screen, and a screen the classifier is not sure of gets no move. It ends when the keys page (or the form that makes a key) is reached,
// or at the first screen that is a person's: a CAPTCHA, a phone, a card or a paid plan, a passkey, a password, the
// person's own details. It NEVER presses what makes, removes or changes a key, what costs money, or what accepts a
// consent banner (NEVER_PRESS), and it types nothing at all: no password, no code, no guess. The mint and the revoke stay
// with the recipe's fixed code (run.ts, revoke.ts). No language model anywhere: every decision is a pure function of a Snap.
import { urlOn } from "../core/pyurl.ts";
import { acceptButton, decideControl, fieldAsks, whoAnswers } from "../core/consent.ts";
import { trialSignal } from "../core/notices.ts";
import { ADVANCE, SKIP } from "./welcome.ts";
import { addressOf, diffSnaps, type Snap, type SnapNode, toLines } from "./snapshot.ts";
import {
  classifyScreen,
  consentScreenOf,
  focusOf,
  FORM_SUBMIT,
  goToSite,
  lockedTerms,
  MIN_CONF,
  NEVER_BOX,
  OFFER_AWAY,
  PROVIDERS,
  providersOf,
  type Question,
  readQuestions,
  requiredTerms,
  type ScreenKind,
  SCROLL_END,
  SIGNUP_SUBMIT,
  TERMS_ON,
  tickedTerms,
  type Verdict,
} from "./screen.ts";

export const MAX_MOVES = 12;

export type Act =
  | "decline" // a cookie or consent banner: reject or close
  | "close" // a dialog in the way: close, dismiss, not now
  | "provider" // the site's own "Continue with <provider>" button
  | "tick" // a required terms box, or an age statement the person's own consent has
  | "accept" // the one accept button of a terms screen ("Accept and continue")
  | "choose" // one generic answer to an onboarding question
  | "open" // open a question's dropdown to read its choices
  | "skip"
  | "advance" // Continue, Next, Get started
  | "goto-keys"; // go to the recipe's own keys page (an address on the recipe's domains)

export type ReachStop =
  | "reached-keys-page"
  | "reached-create-dialog"
  // a person's (needs_human names the kind)
  | "captcha"
  | "phone"
  | "payment"
  | "passkey"
  | "password"
  | "person-question"
  | "wall"
  | "account-picker"
  // someone else's job in the run
  | "emailed-wait"
  | "sign-in"
  | "key-shown"
  | "create-org"
  | "error"
  // the loop's own ends
  | "blocked-by-setting"
  | "unsure"
  | "no-safe-move"
  | "never-press"
  | "off-domain"
  | "no-change"
  | "move-limit"
  | "press-failed"
  // the control was covered by a banner that offers nothing but accept: a person's (never accepted here)
  | "banner-accept-only"
  | "unread";

/** Thrown by the loop's hands when a press could not be made for a reason that is a person's: the loop ends with it. */
export class ReachRefused extends Error {
  constructor(readonly stop: "banner-accept-only") {
    super(stop);
  }
}

/** Thrown by the loop's hands when a press could not be made: `why` is one fixed word for the dev log (never page text). */
export class PressFailed extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}
const WHY = /^[a-z][a-z-]{1,30}$/;

/** Stops that are a person's to act on: a run in `on` mode ends with needs_human naming the kind. */
export const HUMAN_STOPS: ReadonlySet<ReachStop> = new Set<ReachStop>([
  "captcha",
  "phone",
  "payment",
  "passkey",
  "password",
  "person-question",
  "wall",
  "account-picker",
]);

/** Never pressed by the loop, whatever else matches: what makes, removes or changes a key; money and plans; people and
 * integrations; signing out; and anything that accepts. */
export const NEVER_PRESS =
  /\b(create|generate|mint|issue|re-?generate|rotate|roll|reset|delete|remove|revoke|destroy|deactivate|keys?|secrets?|tokens?|new (project|organi[sz]ation|workspace|team|member)|pay|payment|upgrade|subscribe|subscription|billing|buy|purchase|checkout|trial|pricing|card|invite|add (a )?member|join|import|connect|deploy|publish|send|sign ?out|log ?out|accept|allow|authori[sz]e|approve)\b|\b(agree|enable|select|turn on)\b.*\ball\b|\ball cookies\b/i;

const DECLINE =
  /^(reject( all)?( cookies)?|decline( all)?( cookies)?|deny( all)?|refuse( all)?|necessary( only| cookies only)?|only (necessary|essential)( cookies)?|essential( only| cookies only)?|use necessary( cookies)?( only)?|no,? thanks|close|dismiss|×|✕|x)$/i;
const ACCEPT = /\b(accept|agree|allow|ok|okay|got it|i understand|yes|enable|consent)\b/i;
const CLOSE =
  /^(close( dialog| modal| this)?|dismiss|not now|no,? thanks|maybe later|later|cancel|×|✕|x|skip( for now| tour| this)?)$/i;
/** The plain words for "not this, not now": the only controls a recovery closes or skips with. No Cancel (it can undo
 * the form under the cover), no Continue, nothing that answers. */
export const PLAIN_AWAY =
  /^(close( dialog| modal| this( dialog)?)?|dismiss|skip( for now| tour| this)?|not now|later|maybe later|no,? thanks|×|✕|x)$/i;
/** What a recovery may do in the default mode (decided 2026-12-18, docs/invariants.md "What a sign-up asks": an ease of
 * use tool that accepts terms, says 18+ and gives generic answers to survey questions): decline a banner, close or skip
 * by a plain word, tick a required terms box or an age statement the person's consent has, give one generic answer to
 * an onboarding question, and press that screen's own way on. Not here: going to another page, a provider button. */
export const RECOVER_ACTS: readonly Act[] = ["decline", "close", "skip", "tick", "accept", "choose", "open", "advance"];
/** Moves per recovery (the run's budget of MAX_MOVES still holds over all of them). */
export const RECOVER_MOVES = 8;
const SIGN_UP_PAGE = /\b(sign ?up|create (an |your )?account|register|join)\b|\/(sign-?up|register|join)\b/i;

/** The fixed policy: what the loop may do on each kind of screen, or the stop it ends with. Nothing outside this table is
 * ever done; `gate` names the settings that must all be on. */
export const POLICY: Record<ScreenKind, { does: Act[]; stop?: ReachStop; gate?: Array<keyof ReachSettings> }> = {
  "captcha": { does: [], stop: "captcha" },
  "payment": { does: [], stop: "payment" },
  "phone": { does: [], stop: "phone" },
  "passkey": { does: [], stop: "passkey" },
  "key-shown-once": { does: [], stop: "key-shown" },
  "cookie-banner": { does: ["decline"] },
  "account-picker": { does: [], stop: "account-picker" },
  "wall": { does: [], stop: "wall" },
  "emailed-wait": { does: [], stop: "emailed-wait" },
  "password-only": { does: [], stop: "password" },
  "sign-in-chooser": { does: ["provider"], stop: "sign-in", gate: ["sign_in"] },
  "error": { does: [], stop: "error" },
  "create-key-dialog": { does: [], stop: "reached-create-dialog" },
  "person-question": { does: [], stop: "person-question" },
  "terms": { does: ["tick", "accept", "advance"], stop: "person-question", gate: ["sign_up", "accept_terms"] },
  "create-org": { does: ["skip", "advance"], stop: "create-org" },
  "survey": { does: ["skip", "choose", "open", "advance"] },
  "blocked-by-cover": { does: ["close"] },
  "keys-page": { does: [], stop: "reached-keys-page" },
  "welcome": { does: ["skip", "advance"] },
  "unknown": { does: ["goto-keys"], stop: "no-safe-move" },
};

export interface ReachSettings {
  sign_in?: boolean;
  sign_up?: boolean;
  accept_terms?: boolean;
  /** not a setting: the person's own consent has the age statement (docs/invariants.md) */
  age_confirmed?: boolean;
}

export interface ReachCtx {
  settings: ReachSettings;
  /** the recipe's domains: the loop acts only there */
  domains?: string[];
  /** the recipe's keys page: where goto-keys goes (never anywhere else) */
  keysPage?: string;
  /** the recipe's sign-in providers, best first (default: google) */
  providers?: string[];
  /** may the loop press the site's provider button itself? Off: a sign-in screen ends the loop with `sign-in`, and the
   * runner's own sign-in routine takes it (a provider's page is never driven by raw moves). */
  providerPress?: boolean;
  /** the recovery's narrower table: only these acts, close and skip only by a plain word (PLAIN_AWAY) and never on a
   * screen that asks about the person. One exception: after the loop itself ticked a required terms box (so `sign_up`
   * and `accept_terms` are both on), that form's own way on may be pressed. */
  only?: readonly Act[];
  /** a recovery (`only`) may also go to the recipe's own keys page from a page it does not know: set by the runner only
   * while the recipe itself has pressed nothing yet, so no state the recipe built is lost (a new account that the site
   * sent to its setup, which ends somewhere else). */
  gotoKeys?: boolean;
  /** the recipe's own next control is there but greyed (press_why.ts `disabled`): whatever kind the screen is (a create
   * dialog with a terms box beside its button), the one move is the terms screen's tick, by the same rules and behind
   * the same two settings. Nothing else is done, and never a press of a button. */
  greyed?: boolean;
}

export interface ReachMove {
  act: Act;
  /** the control: its number, role and name in the snapshot the move was decided on (absent for goto-keys) */
  node?: SnapNode;
  /** the fixed name of the rule that chose it */
  rule: string;
}
export interface ReachDecision {
  kind: ScreenKind;
  conf: number;
  move: ReachMove | null;
  stop: ReachStop | null;
  /** which setting held the move back, when stop is blocked-by-setting */
  setting?: string;
  /** no-safe-move on a question screen: one fixed word for what was missing (SURVEY_WHY), for the dev log only */
  why?: SurveyWhy;
}
/** Why a question screen got no move: its only skip is not a plain one and nothing else was there (`skip-not-plain`), a
 * dropdown that is open or cannot be opened (`box-open`), a question with no generic answer on offer (`no-answer`), every
 * question answered and no way on (`no-way-on`). Fixed words; never anything the page says. */
export type SurveyWhy = "skip-not-plain" | "box-open" | "no-answer" | "no-way-on";
/** Answers the loop gives to one question drawn as buttons, at most (the first, then two more when the screen changed
 * and still shows the same buttons with no way on: a second question drawn under the first, Figma 2026-12-19). */
export const MAX_BUTTON_ANSWERS = 3;

/** What the loop remembers between rounds: the answers it chose (a button drawn as an answer has no ticked state) and how
 * often it went to the keys page. */
export interface ReachMemo {
  chosen: string[];
  gotos: number;
  /** required terms boxes the loop ticked in this run of it */
  ticked?: number;
}
export const newMemo = (): ReachMemo => ({ chosen: [], gotos: 0, ticked: 0 });

/** Does this screen ask for the person's own details (a phone, a birth date, an address, a company: whatever the rule
 * set says only the person answers)? Then a recovery does not close or skip it. */
function asksPerson(snap: Snap): boolean {
  const f = focusOf(snap);
  return f.nodes.some((n) =>
    (n.role === "textbox" || n.role === "combobox") && whoAnswers(fieldAsks([n.name])) === "human"
  ) || readQuestions(snap, f).some((q) => q.topic === "person");
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[\s⌘⌥⇧↵⏎→›»]+$/u, "");
const usable = (n: SnapNode) => !n.disabled && !!n.name && !NEVER_PRESS.test(n.name);
const pressable = (n: SnapNode) => n.role === "button" || n.role === "link" || n.role === "menuitem";

// ---------- the generic answers (maintainer decision 2026-12-18) ----------
// Skip where the page lets you. Else one generic answer, never the person's: a referral question takes Other, else a
// search engine, else the first option; a use-case, goals or interest question takes a personal/other/exploring answer,
// else the FIRST option; a role takes Developer, else Other, else Engineer; a team size takes "Just me"; an opinion takes
// the neutral or the middle one; any other question that is not about the person takes a neutral answer, else the first
// option. A question about the person with no generic answer is the person's. Never an age, never marketing.
const A_OTHER = /^(other|others|none of (these|the above)|n\/a)$/i;
const A_OTHERISH = /\b(other|something else|somewhere else|none of (these|the above))\b/i;
const A_SEARCH = /\b(search( engine)?|google)\b/i;
const A_NEUTRAL =
  /\b(not sure|unsure|don['’]?t know|just (exploring|looking|browsing|curious)|exploring|prefer not|rather not|no opinion|neutral)\b/i;
const A_PERSONAL = /\b(personal( project| use)?|hobby|side projects?|just for fun|learning)\b/i;
const A_DEVELOPER = /\bdeveloper\b|^dev$/i;
const A_INDEPENDENT = /\b(independent|individual|freelanc\w*|self[- ]employed|solo)\b/i;
const A_ENGINEER = /\bengineer(ing)?\b/i;
const A_JUST_ME = /^(just me|only me|myself|solo|1|individual|i['’]?m solo)$|\b(just me|only me)\b/i;
/** Never an answer: marketing and contact consent, an age, money, giving something up. */
const A_NEVER =
  /\b(news ?letter|marketing|promotional|contact me|sales (team|call)|demo call|book a (call|demo)|years old|18\+?|over 1[368]|enterprise plan|paid)\b|\b(don['’]?t|do not) want\b/i;

/** The one generic answer to a question, or null: nothing generic is on offer and the question is the person's. */
export function pickAnswer(q: Question): SnapNode | null {
  const opts = q.options.filter((o) => usable(o) && !A_NEVER.test(o.name) && !NEVER_BOX.test(o.name));
  if (!opts.length) return null;
  const first = (...res: RegExp[]) => {
    for (const re of res) {
      const hit = opts.find((o) => re.test(clean(o.name)));
      if (hit) return hit;
    }
    return null;
  };
  switch (q.topic) {
    case "referral":
      return first(A_OTHER, A_SEARCH, A_OTHERISH) ?? opts[0];
    case "use-case":
      // not "Something else": on a use-case question it tends to open a box that wants text typed (Bytez)
      return first(A_PERSONAL, A_OTHER, A_NEUTRAL) ?? opts[0];
    case "role":
      return first(A_DEVELOPER, A_INDEPENDENT, A_OTHER, A_OTHERISH, A_ENGINEER) ?? opts[0];
    case "team-size":
      return first(A_JUST_ME, A_INDEPENDENT) ?? opts[0];
    case "experience":
      return first(A_OTHER, A_NEUTRAL) ?? opts[Math.floor((opts.length - 1) / 2)];
    case "opinion":
      return first(A_NEUTRAL) ?? opts[Math.floor((opts.length - 1) / 2)];
    case "person":
      return null;
    default:
      return first(A_NEUTRAL, A_OTHER) ?? opts[0];
  }
}

// ---------- decide ----------
const stop = (vd: Verdict, s: ReachStop, setting?: string): ReachDecision => ({
  kind: vd.kind,
  conf: vd.conf,
  move: null,
  stop: s,
  ...(setting ? { setting } : {}),
});
const move = (vd: Verdict, act: Act, rule: string, node?: SnapNode): ReachDecision => ({
  kind: vd.kind,
  conf: vd.conf,
  move: { act, rule, ...(node ? { node } : {}) },
  stop: null,
});

function wayOn(nodes: SnapNode[], want: "skip" | "advance", host = ""): SnapNode | null {
  const re = want === "skip" ? SKIP : ADVANCE;
  return nodes.find((n) =>
    pressable(n) && usable(n) &&
    (re.test(clean(n.name)) ||
      want === "advance" && (SIGNUP_SUBMIT.test(clean(n.name)) || !!host && goToSite(clean(n.name), host)))
  ) ?? null;
}
/** A first-run "make your first project" screen's own start that needs no name ("Start with blank project"). */
const ORG_BLANK =
  /^(start|continue|begin|go) (with|from) (a |an )?(blank|empty|default)( \w+){0,2}$|^start from scratch$|^(use|keep) (the )?defaults?$/i;

/** The one move for this screen, or the fixed stop. Pure. Every move it returns passes `allowed`. */
export function decideReach(
  snap: Snap,
  ctx: ReachCtx,
  memo: ReachMemo = newMemo(),
  vd: Verdict = classifyScreen(snap),
): ReachDecision {
  if (ctx.domains && !urlOn(addressOf(snap), ctx.domains)) return stop(vd, "off-domain");
  if (ctx.greyed) {
    // a person's screen stays theirs (a CAPTCHA, a card form, a code): nothing is ticked there
    const own = POLICY[vd.kind];
    if (!own.does.length && own.stop && !own.stop.startsWith("reached-") && vd.conf >= MIN_CONF) {
      return stop(vd, own.stop);
    }
    for (const g of POLICY.terms.gate ?? []) if (ctx.settings[g] !== true) return stop(vd, "blocked-by-setting", g);
    const cs = consentScreenOf(snap);
    const s = { sign_up: true, accept_terms: true, age_confirmed: ctx.settings.age_confirmed === true };
    const ds = cs.controls.map((c, i) => c.kind === "checkbox" && !c.ticked ? decideControl(cs, i, s) : null);
    if (ds.some((d, j) => d?.kind === "age" && d.act !== "tick" && cs.controls[j].required)) {
      return stop(vd, "person-question");
    }
    const i = ds.findIndex((d) => d?.act === "tick" && !d.bundled);
    if (i < 0) return stop(vd, "no-safe-move");
    const m: ReachMove = { act: "tick", rule: ds[i]!.kind === "age" ? "age-statement" : "terms-box", node: cs.at[i] };
    return allowed("terms", m) ? move(vd, m.act, m.rule, m.node) : stop(vd, "never-press");
  }
  const pol = POLICY[vd.kind];
  if (!pol.does.length) return stop(vd, pol.stop ?? "no-safe-move");
  if (vd.conf < MIN_CONF && vd.kind !== "unknown") return stop(vd, "unsure");
  for (const g of pol.gate ?? []) {
    if (ctx.settings[g] !== true && !(g === "sign_in" && ctx.settings.sign_in !== false)) {
      return stop(vd, "blocked-by-setting", g);
    }
  }
  const f = focusOf(snap);
  const d = ((): ReachDecision => {
    switch (vd.kind) {
      case "cookie-banner": {
        const no = f.banner.find((n) =>
          pressable(n) && !n.disabled && DECLINE.test(clean(n.name)) && !ACCEPT.test(n.name)
        );
        return no ? move(vd, "decline", "banner-decline", no) : stop(vd, "no-safe-move");
      }
      case "blocked-by-cover": {
        const x = f.nodes.find((n) => pressable(n) && usable(n) && CLOSE.test(clean(n.name)));
        if (x) return move(vd, "close", "cover-close", x);
        // an offer with no close control: its own "no" (stay on what is free); never the button that shows the plans
        const no = f.nodes.find((n) => pressable(n) && usable(n) && OFFER_AWAY.test(clean(n.name)));
        return no ? move(vd, "close", "offer-decline", no) : stop(vd, "no-safe-move");
      }
      case "sign-in-chooser": {
        if (!ctx.providerPress) return stop(vd, "sign-in");
        const offered = providersOf(f).filter(usable);
        const word = (n: SnapNode) => (n.name.match(PROVIDERS)?.[1] ?? "").toLowerCase();
        const want = (ctx.providers?.length ? ctx.providers : ["google"]).map((p) => p.toLowerCase());
        const hit = want.map((p) => offered.filter((n) => word(n) === p)).find((x) => x.length > 0);
        // none of the recipe's providers, or two buttons for the same one: not the loop's to choose
        if (!hit || hit.length !== 1) return stop(vd, "sign-in");
        const signup = SIGN_UP_PAGE.test(snap.path) || SIGN_UP_PAGE.test(hit[0].name);
        if (signup && ctx.settings.sign_up !== true) return stop(vd, "blocked-by-setting", "sign_up");
        return move(vd, "provider", "provider-button", hit[0]);
      }
      case "terms": {
        // one rule set decides (src/core/consent.ts): a terms box, an age statement the person's consent has, then the
        // screen's one accept button. Marketing and data boxes are never touched. The product passes only the person's own settings.
        const cs = consentScreenOf(snap, f);
        const s = { sign_up: true, accept_terms: true, age_confirmed: ctx.settings.age_confirmed === true };
        const ds = cs.controls.map((c, i) => c.kind === "checkbox" && !c.ticked ? decideControl(cs, i, s) : null);
        // a REQUIRED age box the person's consent does not cover is theirs: nothing on the screen is touched (an optional
        // one is simply left alone)
        if (ds.some((d, j) => d?.kind === "age" && d.act !== "tick" && cs.controls[j].required)) {
          return stop(vd, "person-question");
        }
        const i = ds.findIndex((d) => d?.act === "tick" && !d.bundled);
        if (i >= 0) return move(vd, "tick", ds[i]!.kind === "age" ? "age-statement" : "terms-box", cs.at[i]);
        // the box is greyed until the agreement was scrolled to its end: the page's own button for that (agrees to nothing)
        const sc = f.nodes.some(lockedTerms)
          ? f.nodes.find((n) => n.role === "button" && usable(n) && SCROLL_END.test(clean(n.name)))
          : undefined;
        if (sc) return move(vd, "advance", "terms-scroll", sc);
        const b = cs.controls.findIndex((c) => c.kind === "button" && !c.disabled && acceptButton(c.label));
        if (b >= 0 && decideControl(cs, b, s).act === "press") return move(vd, "accept", "accept-button", cs.at[b]);
        // every terms box is ticked: the one way on, whose press is the agreement (the gates above are both on)
        const on = f.nodes.filter((n) => n.role === "button" && usable(n) && TERMS_ON.test(clean(n.name)));
        return f.nodes.some(tickedTerms) && on.length === 1
          ? move(vd, "advance", "terms-continue", on[0])
          : stop(vd, "no-safe-move");
      }
      case "create-org": {
        const s = wayOn(f.nodes, "skip");
        if (s) return move(vd, "skip", "org-skip", s);
        // No Skip. A new account's setup may still be passed with nothing typed: the screen's own start that needs no
        // name ("Start with blank project", Asana), or its Continue when the site filled the name in itself. That makes
        // the account's first workspace or project, so only where the person allowed sign-ups. A form's Save is not it.
        const blank = f.nodes.find((n) => pressable(n) && usable(n) && ORG_BLANK.test(clean(n.name)));
        const boxes = f.nodes.filter((n) => n.role === "textbox" && !n.disabled);
        const on = boxes.length > 0 && boxes.every((n) => n.empty === false)
          ? f.nodes.find((n) =>
            n.role === "button" && usable(n) && ADVANCE.test(clean(n.name)) && !FORM_SUBMIT.test(clean(n.name))
          )
          : undefined;
        const go = blank ?? on;
        if (!go) return stop(vd, "create-org");
        if (ctx.settings.sign_up !== true) return stop(vd, "blocked-by-setting", "sign_up");
        return move(vd, "advance", blank ? "org-blank" : "org-prefilled", go);
      }
      case "survey": {
        const nsm = (why: SurveyWhy): ReachDecision => ({ ...stop(vd, "no-safe-move"), why });
        const s = wayOn(f.nodes, "skip");
        // A recovery skips only by a plain word (PLAIN_AWAY). A skip under other words ("I'll do this later") used to end
        // the recovery there; now the question gets its generic answer instead, exactly as if there were no skip.
        const plainSkip = !!s && (!ctx.only || PLAIN_AWAY.test(clean(s.name)) || OFFER_AWAY.test(clean(s.name)));
        if (s && plainSkip) return move(vd, "skip", "survey-skip", s);
        const qs = readQuestions(snap, f);
        for (const q of qs) {
          if (q.answered || q.options.some((o) => memo.chosen.includes(o.name))) continue;
          if (q.style === "combobox") {
            const box = q.options[0];
            if (box.expanded || !usable(box)) return nsm("box-open");
            return move(vd, "open", "question-open", box);
          }
          const a = pickAnswer(q);
          if (!a) return q.topic === "other" || q.topic === "use-case" ? nsm("no-answer") : stop(vd, "person-question");
          return move(vd, "choose", `answer-${q.topic}`, a);
        }
        const on = wayOn(f.nodes, "advance");
        if (on) return move(vd, "advance", "survey-advance", on);
        // Answers drawn as buttons carry no ticked state, and two questions on one screen read as one. The loop's answer
        // is still showing, the screen changed after it (the loop ends on a screen that did not) and there is no way on:
        // a further question is waiting among the same buttons. One more generic answer from those not yet chosen, at
        // most MAX_BUTTON_ANSWERS in all; every rule of an answer holds (never a never-pressed word, never the person's).
        for (const q of qs) {
          if (q.style !== "button" || q.topic === "person") continue;
          const mine = q.options.filter((o) => memo.chosen.includes(o.name));
          if (!mine.length || memo.chosen.length >= MAX_BUTTON_ANSWERS) continue;
          const a = pickAnswer({ ...q, options: q.options.filter((o) => !memo.chosen.includes(o.name)) });
          if (a) return move(vd, "choose", "answer-more", a);
        }
        return nsm(s ? "skip-not-plain" : qs.length ? "no-way-on" : "no-answer");
      }
      case "welcome": {
        // a form's own Submit or Save is not a way on here: it would send whatever the form holds
        const plain = f.nodes.filter((n) => !FORM_SUBMIT.test(clean(n.name)));
        const s = wayOn(plain, "skip") ?? wayOn(plain, "advance", snap.host);
        if (!s) return stop(vd, "no-safe-move");
        // the submit of a sign-up form makes the account and agrees to the site's terms ("By clicking Complete sign up
        // you agree to...", Soniox): only where the person allowed sign-ups AND accepting terms
        if (SIGNUP_SUBMIT.test(clean(s.name))) {
          if (ctx.settings.sign_up !== true) return stop(vd, "blocked-by-setting", "sign_up");
          if (ctx.settings.accept_terms !== true) return stop(vd, "blocked-by-setting", "accept_terms");
          return move(vd, "advance", "signup-submit", s);
        }
        return move(vd, SKIP.test(clean(s.name)) ? "skip" : "advance", "way-on", s);
      }
      case "unknown": {
        const at = addressOf(snap).replace(/\/+$/, "");
        const to = (ctx.keysPage ?? "").split(/[?#]/)[0].replace(/\/+$/, "");
        if (!to || at === to || memo.gotos >= 2) return stop(vd, "no-safe-move");
        if (ctx.domains && !urlOn(ctx.keysPage!, ctx.domains)) return stop(vd, "no-safe-move");
        return move(vd, "goto-keys", "goto-keys-page");
      }
      default:
        return stop(vd, pol.stop ?? "no-safe-move");
    }
  })();
  if (d.move && !allowed(vd.kind, d.move)) return stop(vd, "never-press");
  if (d.move && ctx.only) {
    const a = d.move.act;
    // the ticked terms screen is its own kind now ("terms", rule terms-ticked); a sign-up form reads as "welcome"
    if (!ctx.only.includes(a) && !(a === "goto-keys" && ctx.gotoKeys)) return stop(vd, "no-safe-move");
    if (a === "close" || a === "skip") {
      const said = clean(d.move.node?.name ?? "");
      if (!PLAIN_AWAY.test(said) && !OFFER_AWAY.test(said)) return stop(vd, "no-safe-move");
      if (asksPerson(snap)) return stop(vd, "person-question");
    }
  }
  return d;
}

/** The last gate before a move is made: the act is in the policy table for that kind, the control is not disabled, and its
 * name is none of the never-pressed words (a terms box is judged by its own rule: a required terms box and nothing else). */
export function allowed(kind: ScreenKind, m: ReachMove): boolean {
  if (!POLICY[kind].does.includes(m.act)) return false;
  if (m.act === "goto-keys") return !m.node;
  const n = m.node;
  if (!n || n.disabled || !n.name) return false;
  if (m.act === "tick") {
    return n.role === "checkbox" && n.ticked !== true && (requiredTerms(n) || m.rule === "age-statement");
  }
  // an accept button is judged by the consent rule set that chose it; never one in a banner, never "accept all" or cookies
  if (m.act === "accept") return n.in !== "banner" && acceptButton(n.name) && !/\ball\b|cookie/i.test(n.name);
  if (m.act === "decline") return DECLINE.test(clean(n.name)) && !ACCEPT.test(n.name) && n.in === "banner";
  if (NEVER_PRESS.test(n.name)) return false;
  if (m.act === "provider") return PROVIDERS.test(n.name);
  if (m.act === "close") return CLOSE.test(clean(n.name)) || OFFER_AWAY.test(clean(n.name));
  return true;
}

// ---------- the loop ----------
export interface ReachIO {
  /** one look at the page (null: it could not be read in time) */
  look(): Promise<Snap | null>;
  /** make the move on the page. Only ever called with a move `decideReach` returned for the snapshot just taken. */
  act(m: ReachMove, snap: Snap): Promise<void>;
  /** wait for the page to settle after a move */
  settle?(): Promise<void>;
}
export interface ReachStep {
  kind: ScreenKind;
  act: Act;
  rule: string;
}
export interface ReachResult {
  stop: ReachStop;
  /** the kind of the screen the loop ended on */
  kind: ScreenKind | "unread";
  moves: ReachStep[];
  /** how sure the classifier was of the screen the loop ended on (0..1) */
  conf: number;
  /** which setting held a move back */
  setting?: string;
  /** press-failed: one fixed word for why (gone, changed, not-pressable, cover-has-form, cover-no-control...);
   * no-safe-move on a question screen: what was missing (SurveyWhy) */
  why?: string;
  /** a screen the loop moved past said a free trial of a paid plan started, with no card asked (src/core/notices.ts):
   * the run says so in one line after `get`. Only the fact; the page's words go nowhere. */
  trial?: boolean;
}

/** The loop. At most `max` moves (never more than MAX_MOVES); the screen must change after each; no move twice. */
export async function runReach(io: ReachIO, ctx: ReachCtx, max = MAX_MOVES): Promise<ReachResult> {
  const cap = Math.max(0, Math.min(max, MAX_MOVES));
  const moves: ReachStep[] = [];
  const memo = newMemo();
  const done = new Set<string>();
  let trial = false;
  let snap = await io.look();
  for (;;) {
    if (!snap) return { stop: "unread", kind: "unread", moves, conf: 0 };
    const d = decideReach(snap, ctx, memo);
    const end = (s: ReachStop): ReachResult => ({
      stop: s,
      kind: d.kind,
      moves,
      conf: d.conf,
      ...(trial ? { trial } : {}),
    });
    if (d.stop || !d.move) {
      return {
        ...end(d.stop ?? "no-safe-move"),
        ...(d.setting ? { setting: d.setting } : {}),
        ...(d.why ? { why: d.why } : {}),
      };
    }
    if (moves.length >= cap) return end("move-limit");
    // the same move on the same screen a second time is a circle: stop (the same button on another screen is not)
    const key = `${d.move.act}|${d.move.node?.n ?? ""}|${toLines(snap).join("\n")}|${snap.host}${snap.path}`;
    if (done.has(key)) return end("no-change");
    done.add(key);
    try {
      await io.act(d.move, snap);
    } catch (e) {
      if (e instanceof ReachRefused) return end(e.stop);
      const why = e instanceof PressFailed && WHY.test(e.why) ? e.why : "other";
      return { ...end("press-failed"), why };
    }
    moves.push({ kind: d.kind, act: d.move.act, rule: d.move.rule });
    // a welcome or plan screen the loop went on from: did it say a card-free trial started?
    if (
      (d.kind === "welcome" || d.kind === "survey" || d.kind === "blocked-by-cover") &&
      trialSignal([...snap.headings.map((h) => h.text), ...snap.texts])
    ) trial = true;
    if (d.move.act === "choose" && d.move.node) memo.chosen.push(d.move.node.name);
    if (d.move.act === "goto-keys") memo.gotos++;
    if (d.move.act === "tick") memo.ticked = (memo.ticked ?? 0) + 1;
    await io.settle?.()?.catch(() => {});
    const next = await io.look();
    if (!next) return { stop: "unread", kind: "unread", moves, conf: 0 };
    if (!diffSnaps(snap, next).changed) return end("no-change");
    snap = next;
  }
}

/** The dev log's words for a loop's run: fixed words and counts only. */
export function reachDetail(where: "start" | "fallback", step: number, r: ReachResult): string {
  const kinds = [...new Set(r.moves.map((m) => m.kind))].slice(0, 6).join("+") || "none";
  return `where=${where} step=${step} moves=${r.moves.length} end=${r.stop} on=${r.kind} kinds=${kinds}${
    r.why ? ` why=${r.why}` : ""
  }`.slice(0, 200);
}
