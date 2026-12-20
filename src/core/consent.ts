// The ONE rule set for what a sign-up may accept, tick or answer for the person: terms and privacy boxes, the buttons that
// accept them, marketing / research / age / robot / cookie boxes, and which typed questions are the person's own.
//
// Pure functions over a plain description of a screen (controls with a kind, a label, a ticked and required state), so the
// same file decides for the Playwright reach loop (src/playwright/screen.ts, reach.ts, loop.ts) and for the Muse guide in
// keystand-internal (tools/muse/consent.gen.ts is a byte copy of this file; its test fails when the two differ).
// NO IMPORTS, no Deno, no DOM: it must stay copyable as it is.
//
// The rules (CLAUDE.md "Humans decide", docs/invariants.md, docs/settings.md):
//   - A box or button that is ONLY about the site's terms, privacy policy, an agreement or acceptable use is ticked or
//     pressed during a sign-up, and only with `sign_up` and `accept_terms` both on.
//   - Optional consents are left as they are, never switched on: marketing, newsletters, research, data sharing, "remember
//     me", cookies (a cookie dialog is only ever declined or closed).
//   - An age statement is the person's: ticked only when their own recorded consent has it (`age_confirmed`).
//   - `test_account` (the Muse guide's tier for the maintainer's own test accounts, never the product's): a consent box
//     REQUIRED to go on is ticked whatever it is about, any age statement is confirmed, a company question takes a
//     generic value.
//   - A "not a robot" box is a CAPTCHA: the person's, always.
//   - The person's own name comes from the account's email only; company, role, phone, birth date, address, LinkedIn are
//     the person's to answer.
//   - A password, a card, a phone, a passkey, an emailed code are never typed here (the hard limits).
// Tests: tests/deno/consent_rules_test.ts over tests/fixtures/consent/corpus.json (real screens, words only).

export interface ConsentSettings {
  sign_up?: boolean;
  accept_terms?: boolean;
  /** not a setting: the person's own consent has the "I am 18 or older" statement */
  age_confirmed?: boolean;
  /** The ease-of-use tier for the maintainer's own TEST accounts (the Muse guide): a consent box that is required to go on
   * is ticked whatever it is about, any age statement is confirmed, and a company or role question takes a generic
   * value. NEVER set by the product: no setting, config, project file or env var reaches it (a real user's account is
   * gated by sign_up, accept_terms and their own consent only). The hard limits hold in every tier. */
  test_account?: boolean;
}

export interface ConsentControl {
  /** checkbox, switch, radio, button, link, field (a text field), select */
  kind: string;
  /** the control's own words (its label, never a neighbour's text) */
  label: string;
  ticked?: boolean;
  /** the page marks it required (required, aria-required, a "*" or "(required)" in its label) */
  required?: boolean;
  disabled?: boolean;
  /** inside a real cookie or consent-manager container */
  inCookie?: boolean;
  /** a field's type: password, tel, card, otp, email, text */
  type?: string;
  /** a field with nothing typed in it */
  empty?: boolean;
}

export interface ConsentScreen {
  /** the page's own words near the controls (headings, short texts): used only to tell a terms screen */
  text?: string;
  controls: ConsentControl[];
}

export type ConsentAct =
  | "tick" // tick this box
  | "press" // press this button
  | "leave" // an optional consent: never switched on, the run goes on without it
  | "human" // the person's: stop
  | "blocked" // a setting is off: stop, naming it
  | "none"; // not a consent control at all: this rule set has nothing to say

export interface ConsentDecision {
  act: ConsentAct;
  /** what the control's words are about */
  kind: BoxKind | "signup-submit" | "accept-button" | "not-consent";
  /** the fixed words of the rule that decided */
  rule: string;
  /** which setting held it back, when act is blocked */
  setting?: "sign_up" | "accept_terms";
  /** a terms box that also carries a marketing clause: a caller may refuse these (the product's own loop does) */
  bundled?: boolean;
}

// ---------- words ----------
const norm = (s: string | null | undefined) => (s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();

/** The site's own legal documents, or the bare "I agree" / "I accept" of a box that links to them. */
export const TERMS_WORDS =
  /\b(terms|conditions|privacy|polic(?:y|ies)|eula|agreements?|acceptable use|aup|code of conduct|i agree|i accept)\b/i;
/** A named legal document (stricter than TERMS_WORDS: no bare "I agree"). */
export const TERMS_DOC =
  /\b(terms(?: of (?:service|use))?|terms (?:and|&) conditions|conditions of use|privacy (?:policy|notice|statement)|user agreement|eula|acceptable use(?: policy)?|aup|(?:\w+ )?(?:service|user|platform|licen[sc]e|subscription|customer|processing) agreement|api terms)\b/i;
const TERMS_NAMED =
  /\b(terms|conditions|privacy|polic(?:y|ies)|eula|agreements?|acceptable use|aup|code of conduct)\b/i;
const AGE_WORDS =
  /\b(?:over|at least|older than|above|under) (?:the age of )?\d{2}\b|\b(?:1[3-9]|2[01])\b|\b\d{2}\s*\+|years? (?:old|of age)|\bage\b|\badults?\b|\bparent|\bguardian/i;
/** An unambiguous first-person age statement ("I am 18 or over"): the only kind `age_confirmed` may tick. */
const AGE_CLEAR =
  /^(?:\*\s*)?(?:i am|i'm|i’m|i (?:hereby )?(?:confirm|certify)(?: that)? i(?: am|'m|’m))\b.{0,30}\b(?:18 or (?:over|older|above)|at least 18|18 years(?: old| of age)? or (?:over|older|above)|over (?:the age of )?18)\b/i;
const MARKETING_WORDS =
  /\b(news ?letters?|marketing|promotions?|promotional|product (?:updates?|news)|updates?|news|offers?|tips|e-?mails?|communications?|subscribe|contact me|sms|text messages?|receive|sales)\b/i;
const DATA_WORDS =
  /\b(research|participat\w*|surveys?|data[\s-]*shar\w*|shar(?:e|ing)|third[\s-]*part(?:y|ies)|partners?|improve\w*|train(?:ing)?|analytics|tracking|personali[sz]\w*)\b/i;
const ROBOT_WORDS = /\b(robot|human|captcha)\b/i;
const COOKIE_WORDS = /\bcookies?\b/i;
const SESSION_WORDS = /\b(remember|trust|keep me|stay (?:signed|logged))\b/i;
const CONSENT_WORDS = /\b(agree|accept|consent|acknowledge|opt[\s-]?in|gdpr)\b/i;
const OPTIONAL_WORDS = /\(optional\)|\boptional\b/i;

export type BoxKind =
  | "terms" // only about the site's terms, privacy, an agreement, acceptable use
  | "terms+marketing" // terms with a marketing clause in the same box
  | "age"
  | "marketing"
  | "data" // research, data sharing, third parties, training, analytics
  | "robot"
  | "cookie"
  | "session" // remember me, trust this device
  | "consent" // agrees to something this rule set cannot name
  | "none"; // no consent words at all (a survey answer, a filter)

/** What a box's or switch's OWN label is about. Words only; the label of a neighbour never counts. */
export function boxKind(label: string | null | undefined): BoxKind {
  const t = norm(label);
  if (!t) return "none";
  const terms = TERMS_WORDS.test(t.replace(/\bcookies? polic(?:y|ies)\b/gi, "cookie"));
  if (COOKIE_WORDS.test(t) && !TERMS_DOC.test(t.replace(/\bcookies? polic(?:y|ies)\b/gi, ""))) return "cookie";
  if (ROBOT_WORDS.test(t)) return "robot";
  if (AGE_WORDS.test(t)) return "age";
  if (COOKIE_WORDS.test(t)) return "cookie";
  if (DATA_WORDS.test(t)) return "data";
  if (SESSION_WORDS.test(t)) return "session";
  // a bare "I agree" names no document: with a marketing clause it is a marketing box, never a bundled terms box
  const named = TERMS_NAMED.test(t);
  if (terms && t.length <= 300 && (named || !MARKETING_WORDS.test(t))) {
    return MARKETING_WORDS.test(t) ? "terms+marketing" : "terms";
  }
  if (MARKETING_WORDS.test(t)) return "marketing";
  if (terms || CONSENT_WORDS.test(t)) return "consent";
  return "none";
}

const isBox = (c: ConsentControl) => /^(checkbox|switch)$/i.test(c.kind);
const isButton = (c: ConsentControl) => /^(button|link|menuitem|submit)$/i.test(c.kind);

/** A sign-up form's own submit: pressing it IS the sign-up (decided 2026-12-18). `strict`: only the unmistakable last-step
 * wording ("Complete sign up"), which is all the product's reach loop presses. */
export function signupSubmit(label: string | null | undefined, strict = false): boolean {
  const t = norm(label);
  if (/^(complete|finish|confirm) (your )?(sign[\s-]?up|registration|your account)$/i.test(t)) return true;
  if (strict) return false;
  return /^(?:complete|finish|submit|confirm)?\s*(?:my\s+)?(?:sign[\s-]?up|registration|register)\b|^create (?:my |your |an? )?(?:free )?account\b|^complete (?:your )?(?:account|profile|registration)\b/i
    .test(t);
}
/** A button whose own words accept or agree ("Accept and continue", "I agree", "Agree & continue"). */
export function acceptButton(label: string | null | undefined): boolean {
  return /^(i )?(agree|accept)\b|\bagree (and|&) /i.test(norm(label));
}
/** Buttons that are no other way forward: leaving, help, language, a carousel's own. */
const NEUTRAL_BUTTON =
  /^(?:decline|cancel|back|close|dismiss|log ?out|sign ?out|help|privacy|terms|terms of service|privacy policy|learn more|contact us|english|language|\(icon\))\b|slide|auto ?-?play|go to item|current item|carousel|^(?:previous|next|pause|play)\b|^[a-z]{2}(?:-[a-z]{2})?$|^(?:[×✕x←]|← back)$/i;

const gate = (s: ConsentSettings): "sign_up" | "accept_terms" | null =>
  s.sign_up !== true ? "sign_up" : s.accept_terms !== true ? "accept_terms" : null;

/** What to do with the box or switch at `i`. Its own label decides; the rest of the screen only says whether a bundled
 * box is the sole thing between the run and a disabled way on. */
export function decideBox(screen: ConsentScreen, i: number, s: ConsentSettings): ConsentDecision {
  const box = screen.controls[i];
  const label = norm(box?.label);
  const kind = boxKind(label);
  const d = (act: ConsentAct, rule: string, more: Partial<ConsentDecision> = {}): ConsentDecision => ({
    act,
    kind,
    rule,
    ...more,
  });
  if (!box || !isBox(box)) return { act: "none", kind: "not-consent", rule: "not a box" };
  if (kind === "none") {
    // a box or switch with no words of its own on a screen that asks to accept terms (Typeform's three unnamed switches):
    // an optional consent, left as it is
    const unnamed = !label || /^(?:\(icon\)|on|off)$/i.test(label);
    const termsScreen = screen.controls.some((c, j) =>
      j !== i && (isBox(c) ? boxKind(c.label) !== "none" : acceptButton(c.label))
    );
    // Typeform: the terms box has no words of its own; its words are the Terms / Privacy / Agreement links right after it,
    // and "Accept and continue" stays greyed out until it is ticked. Exactly one unticked CHECKBOX, a greyed-out accept
    // button, and the terms links next to it (or, when the look lists no links, a screen that names the documents): that
    // box is the terms box. Unnamed SWITCHES are optional consents and stay off.
    if (unnamed && /^checkbox$/i.test(box.kind) && !box.ticked && !box.disabled && !box.inCookie) {
      const greyed = screen.controls.some((c) => isButton(c) && c.disabled === true && acceptButton(c.label));
      const lone = screen.controls.filter((c) => /^checkbox$/i.test(c.kind) && c.ticked !== true).length === 1;
      const next = screen.controls[i + 1];
      const links = screen.controls.some((c) => /^link$/i.test(c.kind));
      const beside = links
        ? !!next && /^link$/i.test(next.kind) && TERMS_DOC.test(norm(next.label))
        : TERMS_DOC.test(norm(screen.text));
      if (greyed && lone && beside) {
        const g = gate(s);
        return g ? { act: "blocked", kind: "terms", rule: `terms box needs ${g}`, setting: g } : {
          act: "tick",
          kind: "terms",
          rule: "unnamed box beside the terms links ticked: the accept button is greyed out without it",
        };
      }
    }
    if (unnamed && termsScreen && !box.required) return d("leave", "unnamed box on a terms screen left as it is");
    return d("none", "box without terms, consent or age words");
  }
  // a cookie dialog's own boxes: never touched (only its Reject / Close is pressed). A terms box keeps its own label's
  // meaning even inside a container with cookie-ish class names.
  if (kind === "cookie" || (box.inCookie && kind !== "terms" && kind !== "terms+marketing")) {
    return d("leave", "cookie dialog box");
  }
  if (kind === "robot") return d("human", "robot box is a CAPTCHA");
  if (kind === "age") {
    if (box.ticked) return d("leave", "age box already ticked");
    const clear = AGE_CLEAR.test(label) && !MARKETING_WORDS.test(label) && !DATA_WORDS.test(label);
    if (
      s.age_confirmed === true && (clear || (s.test_account === true && !/\b(under|parent|guardian)\b/i.test(label)))
    ) {
      const g = gate(s);
      return g
        ? d("blocked", `age statement needs ${g}`, { setting: g })
        : d("tick", "age statement the person's consent has");
    }
    return d("human", "age box");
  }
  if (kind === "terms" || kind === "terms+marketing") {
    if (box.ticked) return d("leave", "terms box already ticked");
    if (box.disabled) return d("human", "terms box is disabled");
    if (OPTIONAL_WORDS.test(label) && !box.required) return d("leave", "terms box marked optional");
    const g = gate(s);
    if (kind === "terms") {
      return g ? d("blocked", `terms box needs ${g}`, { setting: g }) : d("tick", "required terms/privacy box ticked");
    }
    // terms with a marketing clause: only when it is the one unticked box and the way on is disabled without it
    const others = screen.controls.filter((c, j) =>
      j !== i && isBox(c) && c.ticked !== true && boxKind(c.label) !== "none"
    );
    const stuck = screen.controls.some((c) =>
      isButton(c) && c.disabled === true && !NEUTRAL_BUTTON.test(norm(c.label))
    );
    if (s.test_account === true && (box.required || stuck) && !g) {
      return d("tick", "test account: terms box with a marketing clause, required to go on", { bundled: true });
    }
    if (others.length || !stuck) {
      return d(
        "human",
        `terms bundled with marketing refused: ${
          others.length ? "not the only required box" : "the way on is not disabled without it"
        }`,
      );
    }
    return g ? d("blocked", `terms box needs ${g}`, { setting: g, bundled: true }) : d(
      "tick",
      "terms box with a marketing clause ticked: the only required box, and the way on is disabled without it",
      { bundled: true },
    );
  }
  // marketing, data sharing, research, remember-me, or a consent to something unnamed: optional ones are left off;
  // a required one is the person's
  const blocks = box.required === true ||
    (screen.controls.filter((c) => isBox(c) && c.ticked !== true).length === 1 &&
      screen.controls.some((c) => isButton(c) && c.disabled === true && !NEUTRAL_BUTTON.test(norm(c.label))));
  if (s.test_account === true && blocks && !box.ticked && !box.disabled && !box.inCookie) {
    const g = gate(s);
    return g
      ? d("blocked", `required ${kind} box needs ${g}`, { setting: g })
      : d("tick", `test account: ${kind} box required to go on`);
  }
  if (box.required && !box.ticked) {
    return d("human", `${kind === "consent" ? "consent box that is not only about terms" : `${kind} box`} is required`);
  }
  const what = kind === "marketing" || kind === "data"
    ? "marketing or data box"
    : kind === "session"
    ? "remember-me box"
    : "consent box that is not only about terms";
  return d("leave", `${what} left as it is`);
}

/** What to do with the button at `i` when its words carry or accept terms. */
export function decideButton(screen: ConsentScreen, i: number, s: ConsentSettings): ConsentDecision {
  const b = screen.controls[i];
  const o = norm(b?.label);
  if (!b || isBox(b)) return { act: "none", kind: "not-consent", rule: "not a button" };
  if (signupSubmit(o)) {
    return s.sign_up === true
      ? { act: "press", kind: "signup-submit", rule: "sign-up submit that carries terms is the sign-up" }
      : { act: "blocked", kind: "signup-submit", rule: "sign-up submit needs sign_up", setting: "sign_up" };
  }
  if (!acceptButton(o)) return { act: "none", kind: "not-consent", rule: "not a terms control" };
  const no = (rule: string): ConsentDecision => ({ act: "human", kind: "accept-button", rule });
  if (b.disabled) return no("accept button is greyed out: a required box is not ticked yet");
  // "Accept all", "Accept cookies", anything in a cookie dialog: a consent banner is never accepted
  if (b.inCookie || COOKIE_WORDS.test(o) || /^(i )?(agree|accept)( to)? all\b/i.test(o)) {
    return no("cookie or accept-all button is never pressed");
  }
  if (AGE_WORDS.test(o) || MARKETING_WORDS.test(o) || DATA_WORDS.test(o)) {
    return no("button that accepts more than terms");
  }
  const boxes = screen.controls.filter(isBox);
  const bad = (l: string) => ["marketing", "data", "age", "robot", "cookie", "terms+marketing"].includes(boxKind(l));
  // boxes already ticked, or optional and left off, are fine. A required unticked box, or a ticked one whose own label is
  // marketing, age, robot or cookie words, is not.
  const boxesOk = boxes.every((c) => (c.ticked ? !bad(c.label) : !c.required));
  const fields = screen.controls.filter((c) => /^(field|select|textbox|combobox|input|textarea)$/i.test(c.kind)).length;
  const words = [screen.text ?? "", ...screen.controls.map((c) => c.label)].join(" ");
  const others = screen.controls.filter((c, j) => j !== i && /^(button|submit)$/i.test(c.kind) && norm(c.label) !== o);
  const soleWay = others.every((c) =>
    NEUTRAL_BUTTON.test(norm(c.label)) && !/^(?:decline|cancel).*continue/i.test(norm(c.label))
  );
  if (!(TERMS_DOC.test(words) && fields === 0 && boxesOk && soleWay)) return no("button that only accepts terms");
  const g = gate(s);
  return g
    ? { act: "blocked", kind: "accept-button", rule: `accept button needs ${g}`, setting: g }
    : { act: "press", kind: "accept-button", rule: "accept pressed, optional boxes left off" };
}

/** The decision for the control at `i`, whatever it is. `none`: not a consent control. */
export function decideControl(screen: ConsentScreen, i: number, s: ConsentSettings): ConsentDecision {
  const c = screen.controls[i];
  if (!c) return { act: "none", kind: "not-consent", rule: "no such control" };
  return isBox(c) ? decideBox(screen, i, s) : decideButton(screen, i, s);
}

/** The first box on the screen that may be ticked now (a required terms box; an age box the consent covers), with its
 * decision; or the first that stops the run (blocked by a setting). null: nothing to tick. */
export function nextTick(
  screen: ConsentScreen,
  s: ConsentSettings,
): { index: number; decision: ConsentDecision } | null {
  let held: { index: number; decision: ConsentDecision } | null = null;
  for (let i = 0; i < screen.controls.length; i++) {
    if (!isBox(screen.controls[i])) continue;
    const decision = decideBox(screen, i, s);
    if (decision.act === "tick") return { index: i, decision };
    if (decision.act === "blocked" && !held) held = { index: i, decision };
  }
  return held;
}

/** A plain, unticked box that is only about terms: what the reach loop's classifier calls a "terms" screen for. Settings
 * are not asked here (the loop's policy table gates the tick on sign_up and accept_terms). */
export function termsBoxLabel(label: string | null | undefined): boolean {
  return boxKind(label) === "terms" && !OPTIONAL_WORDS.test(norm(label));
}
/** A box that is never an answer to a survey question: any consent, age, marketing, cookie or robot box. */
export function consentBoxLabel(label: string | null | undefined): boolean {
  return boxKind(label) !== "none";
}
/** An age box, whatever else it says. */
export function ageBoxLabel(label: string | null | undefined): boolean {
  return boxKind(label) === "age";
}

// ---------- questions typed into a field ----------
export type AskKind =
  | "person name"
  | "username"
  | "organization name"
  | "project name"
  | "team size"
  | "role"
  | "company"
  | "how you heard"
  | "linkedin"
  | "phone"
  | "birthday"
  | "address"
  | "survey";

const PERSON_NAME =
  /\b(your|full|first|last|sur|family|given|display|legal|preferred)[\s_-]*name\b|\b(first|last|sur|family|given|display|full)name\b|\bgiven[\s_-]*name\b|\bwhat (should|do) we call you\b|\bwhat'?s your name\b|\bhow should we (address|call) you\b|\bperson[\s_-]*name\b|\bautocomplete[:=]\s*(name|given-name|family-name|additional-name|nickname)\b/i;
// a field for naming a key, token, project, org, workspace, app, database or cluster is about the work, not the person
const NOT_PERSON_NAME =
  /\b(key|token|secret|credential|project|organi[sz]ation|org|company|team|workspace|app|application|site|bot|webhook|client|database|db|cluster|instance|collection|index|dataset|repo|repository|environment|namespace|bucket|service|sandbox|deployment|pipeline|agent|workflow|folder)\b|\bname (your|the|a|this)\b|\bnew[\s_-]*name\b/i;
// a username, handle or login name for the new account (Bitrise's /users/sign-up/finalize, 2026-12-20): not personal
// data, made from the email's local part. Never a field that asks for the email itself ("Username or email").
const USERNAME = /\b(user ?name|handle|login ?name|screen ?name)\b|\bautocomplete[:=]\s*username\b/i;
const EMAIL_WORDS = /\be-?mail\b/i;
const ASKS: [AskKind, RegExp][] = [
  [
    "organization name",
    /\b(organi[sz]ation|company|workspace|team|business|org)\s*(name|title)\b|\bname of (your|the) (organi[sz]ation|company|team|workspace|business)\b|\bhow should we call your (organi[sz]ation|company|team|workspace)\b/i,
  ],
  ["project name", /\b(first |new )?project\s*name\b|\bname (your|the|a) (first )?project\b/i],
  [
    "team size",
    /\b(team|company|org\w*|business)\s*size\b|\bhow (big|large) is your (team|company|org\w*)\b|\bhow many (people|employees|developers|engineers|members)\b|\bnumber of (employees|people|developers|engineers|seats)\b/i,
  ],
  [
    "role",
    /\b(your )?(role|job ?(title|type|function|category)|position|occupation|seniority)\b|\bwhat (do|best describes what) you do\b|\bwhat best describes you\b|\bwhich best describes you\b|\bi am a\b/i,
  ],
  ["company", /\b(company|employer|workplace|where do you work|your organi[sz]ation)\b/i],
  [
    "how you heard",
    /how (did|do) you (hear|find|learn|know|discover)|where did you (hear|find|learn)|heard (about|of) us|referral source|referred by/i,
  ],
  ["linkedin", /linked ?in/i],
  ["phone", /\b(phone|mobile|telephone|cell ?phone|tel)\b/i],
  ["birthday", /birth ?day|date of birth|\bdob\b|\bbirth ?date\b|\bhow old\b|\byour age\b|\bage\b/i],
  [
    "address",
    /\b(street|postal|post ?code|zip(?: ?code)?|(?:home|billing|mailing|postal|street|your) address|address line|city|country of residence)\b/i,
  ],
  [
    "survey",
    /what (do|will|would|are) you (plan|want|hope|intend|going|using|building|working)|\buse ?cases?\b|what brings you|primary goal|your goals?\b|tell us (about )?(yourself|you|more)|what are you (building|working on|looking)|\bindustry\b|\b(experience|skill) level\b|\bhow experienced\b|\bwhat will you use\b|\binterested in\b|\b(your|main|primary) interests?\b|\bwhat (kind|type) of (machine learning|ml|ai|work|projects?)\b|\b(project|product) stage\b|\bwhat stage\b|\bstage (is|of) your\b/i,
  ],
];
/** What a field's own words (or the question above a choice) ask for, or null. */
export function fieldAsks(words: (string | null | undefined)[]): AskKind | null {
  const t = norm(words.join(" . "));
  if (!t) return null;
  if (USERNAME.test(t) && !EMAIL_WORDS.test(t)) return "username";
  if (PERSON_NAME.test(t) && !NOT_PERSON_NAME.test(t)) return "person name";
  for (const [kind, re] of ASKS) if (re.test(t)) return kind;
  return null;
}
/** Who answers a typed question of this kind. `email-name`: a name (or a username) made from the account's own email,
 * nothing else.
 * `human`: the person's own details, never typed for them. `generic`: a neutral value may be given (the caller's own
 * answer rules say which); the product's own loop types nothing and leaves these too. */
export function whoAnswers(
  kind: AskKind | null,
  s: ConsentSettings = {},
): "email-name" | "human" | "generic" | "anyone" {
  if (kind === null) return "anyone";
  if (kind === "person name" || kind === "username") return "email-name";
  // a test account's company is a neutral word, never a real third party; a real user's company is theirs
  if (kind === "company") return s.test_account === true ? "generic" : "human";
  if (kind === "phone" || kind === "birthday" || kind === "address" || kind === "linkedin") return "human";
  return "generic";
}

// ---------- the hard limits (never a setting) ----------
export type HardStop = "captcha" | "password" | "payment" | "phone" | "emailed-code";
/** The hard limit this field is, or null: nothing is ever typed into it here. */
export function hardStop(c: ConsentControl): HardStop | null {
  const t = norm(c.label), ty = (c.type ?? "").toLowerCase();
  if (isBox(c)) return boxKind(t) === "robot" ? "captcha" : null;
  if (!/^(field|textbox|input|textarea)$/i.test(c.kind)) return null;
  if (ty === "password" || /\bpassword\b/i.test(t)) return "password";
  if (ty === "card" || /\b(card number|credit card|cvc|cvv|expiry date)\b/i.test(t)) return "payment";
  if (ty === "tel" || (/\b(phone|mobile)\b/i.test(t) && !OPTIONAL_WORDS.test(t))) return "phone";
  if (
    ty === "otp" ||
    /\b(verification|one[\s-]time|security|confirmation) (code|pin)\b|\botp\b|\b\d[\s-]digit code\b/i.test(t)
  ) return "emailed-code";
  return null;
}
