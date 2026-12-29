// The screen classifier: what kind of screen a snapshot (snapshot.ts) shows, as one of a fixed list of kinds, with a
// confidence and the name of the rule that decided. No language model: fixed word lists over roles, names, states and the
// address. Pure functions of a Snap, so every decision is a table test (tests/fixtures/screens, tests/deno/screen_test.ts).
//
// Order matters and is the safety rule: what is the human's (a CAPTCHA, a card, a phone, a passkey), and what must not be
// touched (a key shown once), is named before anything the reach loop could act on. When a dialog is open the dialog is the
// screen: the page under it is not judged.
import { isWaitlist, nextMove } from "./welcome.ts";
import { addressOf, type Snap, type SnapNode } from "./snapshot.ts";
import {
  acceptButton,
  ageBoxLabel,
  consentBoxLabel,
  type ConsentScreen,
  decideButton,
  signupSubmit,
  termsBoxLabel,
} from "../core/consent.ts";

export const SCREEN_KINDS = [
  "captcha", // a CAPTCHA or bot check: the human's
  "payment", // a card, a paid plan, credits to buy: the human's
  "phone", // a phone number or an SMS code: the human's
  "passkey", // a passkey, a security key, an authenticator code: the human's
  "key-shown-once", // a new key is on show: nothing is pressed (the mint code reads it)
  "cookie-banner", // a cookie or consent banner: declined or closed
  "account-picker", // which account or organization to use: the human's (a provider's page is its sign-in routine's)
  "wall", // a waitlist, an application for access, a work-email wall: the human's
  "emailed-wait", // a code or a link was emailed: the mail reader's, as settings allow
  "password-only", // a password and no provider button: the human's
  "sign-in-chooser", // provider buttons and/or an email field
  "error", // an error page, a rate limit
  "create-key-dialog", // the form that makes a key: reached, never pressed by the loop
  "person-question", // the person's own details, or an age box: the human's
  "terms", // a required terms box
  "create-org", // name a workspace, an organization, a project
  "survey", // an onboarding question with choices
  "blocked-by-cover", // a dialog over the page that is none of the above
  "keys-page", // the goal
  "welcome", // a screen with only a way on (Skip, Continue)
  "unknown",
] as const;
export type ScreenKind = typeof SCREEN_KINDS[number];

export interface Verdict {
  kind: ScreenKind;
  /** 0..1: how sure the rule is. The reach loop makes no move under MIN_CONF. */
  conf: number;
  /** the fixed name of the rule that decided */
  rule: string;
}
export const MIN_CONF = 0.6;

// ---------- words ----------
export const PROVIDERS =
  /\b(google|github|gitlab|microsoft|apple|facebook|linkedin|slack|discord|bitbucket|okta|sso|saml)\b/i;
const SIGN_WORDS = /\b(sign ?(in|up)|log ?in|continue|register|with)\b|^use \w+( account)?$/i;
/** An icon-only provider button: the provider's name and nothing else. */
const PROVIDER_ONLY = /^\W*(google|github|gitlab|microsoft|apple|sso)( logo| icon)?\W*$/i;
const CAPTCHA =
  /captcha|i['’]?m not a robot|verify (that )?you('re|’re| are) (a )?human|are you (a )?human|prove (that )?you('re|’re| are) (not a robot|human)|checking if the site connection is secure|checking your browser|unusual (traffic|activity)/i;
const CAPTCHA_HEAD = /^(just a moment|one more step|security check|bot check|human verification)\b/i;
export const KEY_ONCE =
  /(won['’]?t|will not|cannot|can['’]?t|never) (be )?(shown|displayed|visible|able to (see|view|access|retrieve)|see|view)( (it|this|the|your)( \w+){0,3})?( to you)? again|only (be )?(shown|displayed|visible) (this )?once|(shown|displayed|visible) only once|only time (you|we)|copy (it|this key|your( new)?( api| secret)? key|the key|your (secret|token)|this (secret|token)) now|(save|store|keep) (it|(this|your|the)( new)?( secret| api| access)? (key|token|secret)) (now|somewhere safe|in a safe place|securely|safe)|make sure (to|you) copy|if you lose (it|this key|your key)/i;
/** A plan, a trial, billing words in a heading. Never a stop on their own (PATTERNS-1219 pattern 5: 22 false stops on keys
 * pages and dashboards that say "Upgrade" or "Start free trial"): a payment stop takes a card field, a provider's card
 * frame, or a create control greyed until a plan or credits are bought. On a screen that says it, nothing the loop would
 * press to go on is offered (no survey answer, no Continue): a pick there could be a paid plan. */
const PAYMENT_HEAD =
  /\b(payment (method|details|information|required)|billing (details|information|address)|add (a |your )?(credit |debit |payment )?card|credit card|card (number|details)|checkout|choose (a|your) plan|select (a|your) plan|pick (a|your) plan|upgrade (your plan|to continue|to (pro|team|paid))|start (your )?(free )?trial|subscribe to|(buy|purchase|add) (more )?credits|add funds|top up)\b/i;
const NO_CREDITS =
  /\b(no credits|out of credits|insufficient (credits|balance|funds)|(buy|purchase|add) (more )?credits (to|before)|requires? (a )?(paid|payment|credits)|add a payment method to)\b/i;
const PHONE_HEAD =
  /\b(verify your (phone|mobile)|phone (number )?verification|sms (code|verification)|text message|enter your (phone|mobile)|(phone|mobile) number)\b/i;
const PHONE_FIELD = /\b(phone|mobile)\b/i;
const PASSKEY =
  /\b(passkeys?|security key|authenticator|two[- ]factor|2fa|totp|authentication code|backup code|recovery code|touch id|face id)\b/i;
const EMAIL_CODE =
  /\b(verification code|verify your (e-?mail|account)|confirm your e-?mail|enter (the |your )?(6|six)[- ]?digit|one[- ]time (code|password)|code (we|was) (sent|emailed)|we(['’]ve| have)? (just )?(sent|emailed) (you )?(a|an|the|your)? ?(\w+ )?(code|link|e-?mail)|check your (e-?mail|inbox)|resend (the )?(code|e-?mail|link))\b/i;
const MAGIC_LINK = /\b(magic link|sign[- ]?in link|login link|click the link|link (we|has been|was) sent)\b/i;
const WORK_EMAIL = /\b(work|business|company|corporate|professional) e-?mail\b/i;
const WORK_ONLY =
  /\b(not (accepted|allowed|supported)|no personal|personal e-?mails?|must (use|be)|only|required|please use|can(not|['’]t) (use|sign))\b/i;
const PICK_ACCOUNT =
  /\b(choose|select|pick|switch)( an| your| a)? (account|workspace|organi[sz]ation|team)\b|\buse another account\b/i;
const PROVIDER_HOST =
  /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com)$|^(github\.com|gitlab\.com)$/i;
const ERROR =
  /\b(rate limit(ed)?( exceeded)?|rate exceeded|too many (requests|attempts)|something went wrong|an? (unexpected |internal )?error (occurred|has occurred)|internal server error|service unavailable|bad gateway|gateway time-?out|page not found|404|500|502|503|access denied|forbidden|not authori[sz]ed|try again later|temporarily unavailable|we(['’]re| are) having trouble)\b|^oops\b/i;
export const KEY_WORDS = /\b(api[- _]?keys?|keys?|access tokens?|tokens?|secrets?|credentials?)\b/i;
const KEYS_HEAD =
  /\b(api[- _]?keys?|access tokens?|personal access tokens?|api tokens?|secret keys?|credentials|tokens)\b/i;
const KEYS_PATH = /\/(api[-_]?keys?|keys|tokens?|access[-_]tokens?|credentials|apikeys?)(\/|$)/i;
const CREATE_WORDS = /\b(create|generate|new|add|make|issue|save)\b/i;
const ORG_WORDS = /\b(organi[sz]ation|workspace|team|project|database|cluster|instance|environment|app(lication)?)\b/i;
const ORG_HEAD =
  /\b(create|new|name|set ?up|let['’]?s (create|set ?up|name))\b.{0,30}\b(organi[sz]ation|workspace|team|project|database|cluster|instance)\b|\b(organi[sz]ation|workspace|team|project) name\b/i;
/** Never an ANSWER to a survey question: marketing, age, robot and the like (which boxes may be ticked is
 * src/core/consent.ts's to say). */
export const NEVER_BOX =
  /\b(news ?letter|marketing|promotion|promotional|updates?|offers?|e-?mails?|sms|text messages?|product news|tips|1[368]|21|age|years old|robot|human|remember|trust|keep me|stay signed|subscribe|research|survey|share|contact me)\b/i;
export const PERSON_FIELD =
  /\b(first name|last name|full name|your name|surname|given name|family name|job title|your role|role|company( name| size| website)?|employer|organi[sz]ation size|team size|phone|mobile|birth ?(day|date)|date of birth|dob|linkedin|address|zip|postal|street|industry)\b/i;
const QUESTION =
  /\?\s*$|^(what|which|how|where|who|why|tell us|select (your|the|a|one)|choose (your|the|a|one)|pick (your|the|a|one)|i['’]?m interested|i am interested|what best describes)\b/i;
const WELCOME_HEAD =
  /\b(welcome|get(ting)? started|let['’]?s (go|get)|you['’]?re (all set|in)|thanks for (signing|joining)|onboarding|quick tour|what['’]?s new)\b/i;
const CLOSE =
  /^(close( dialog| modal| this)?|dismiss|not now|no,? thanks|maybe later|later|cancel|×|✕|x|got it|skip( for now| tour| this)?)$/i;
/** The "no" of an offer laid over the page (a discount, a plan): the words that turn it down and stay on what is free
 * (Valyu's "Try it free first" beside "See plans"). Pressing one buys nothing and agrees to nothing. */
export const OFFER_AWAY =
  /^(try (it )?(for )?free first|(continue|stay|keep going) (with|on) (the )?free( plan| tier| version)?|keep (the |my )?free plan|stay (on )?free|hide (this |the )?offer( for now)?|not interested|remind me later|(i['’]?ll )?decide later|continue without (upgrading|a plan))$/i;
/** A form's own submit. On a question the loop has answered it is the way on; anywhere else it sends whatever the form
 * holds, so a screen is never called "welcome" for it and the loop never presses it there. */
export const FORM_SUBMIT = /^(submit|save( changes)?|update|apply)$/i;
/** The submit of a sign-up form, after its required terms box (decided 2026-12-18: such a submit is pressed). The words
 * are src/core/consent.ts's. */
export const SIGNUP_SUBMIT = { test: (name: string) => signupSubmit(name, true) };
const NAVISH =
  /^(back|previous|prev|home|help|docs|documentation|support|contact( us)?|log ?out|sign ?out|menu|settings)$/i;

// ---------- the parts of a snapshot a rule reads ----------
export interface Focus {
  /** a dialog is open: it is the screen */
  dialog: boolean;
  nodes: SnapNode[];
  /** headings and dialog names of the focus */
  heads: string[];
  /** headings, dialog names and the page's short texts, as one string */
  said: string;
  banner: SnapNode[];
}

export function focusOf(snap: Snap): Focus {
  const banner = snap.nodes.filter((n) => n.in === "banner");
  const dlg = snap.nodes.filter((n) => n.in === "dialog");
  const dlgHeads = snap.headings.filter((h) => h.in === "dialog").map((h) => h.text);
  const dialog = dlg.length > 0 || dlgHeads.length > 0;
  const names = [...new Set(dlg.map((n) => n.inName).filter((x): x is string => !!x))];
  const nodes = dialog
    ? snap.nodes.filter((n) => n.in === "dialog" || n.in === "menu")
    : snap.nodes.filter((n) => n.in !== "banner");
  const heads = dialog ? [...names, ...dlgHeads] : snap.headings.filter((h) => h.in !== "banner").map((h) => h.text);
  return { dialog, nodes, heads, said: [...heads, ...snap.texts].join(" | "), banner };
}

const pressable = (n: SnapNode) =>
  n.role === "button" || n.role === "link" || n.role === "menuitem" || n.role === "tab";
const isField = (n: SnapNode) => n.role === "textbox" || n.role === "combobox";
const isEmailField = (n: SnapNode) => n.role === "textbox" && (n.type === "email" || /\be-?mail\b/i.test(n.name));

/** The buttons that sign in with a provider ("Continue with Google", an icon-only "Google"). */
export function providersOf(f: Focus): SnapNode[] {
  return f.nodes.filter((n) =>
    pressable(n) && n.role !== "tab" && PROVIDERS.test(n.name) &&
    (SIGN_WORDS.test(n.name) || PROVIDER_ONLY.test(n.name)) && !KEY_WORDS.test(n.name)
  );
}

/** A box whose words say it is a required terms/privacy box: unticked, and only about terms (src/core/consent.ts). */
export function requiredTerms(n: SnapNode): boolean {
  return n.role === "checkbox" && n.ticked !== true && !n.disabled && termsBoxLabel(n.name);
}

/** The focus as the one consent rule set reads a screen (src/core/consent.ts). `at[i]` is the snapshot node of control i. */
export function consentScreenOf(snap: Snap, f: Focus = focusOf(snap)): ConsentScreen & { at: SnapNode[] } {
  const at = f.nodes.filter((n) => n.in !== "banner");
  return {
    text: [...f.heads, ...snap.texts, ...at.filter((n) => n.role === "link").map((n) => n.name)].join(" | "),
    at,
    controls: at.map((n) => ({
      kind: n.role === "checkbox" || n.role === "switch"
        ? n.role
        : n.role === "textbox" || n.role === "combobox"
        ? "field"
        : n.role === "link"
        ? "link"
        : n.role === "button"
        ? "button"
        : "other",
      label: n.name,
      ticked: n.ticked === true,
      required: n.required === true,
      disabled: n.disabled === true,
      ...(n.type ? { type: n.type } : {}),
      ...(n.empty !== undefined ? { empty: n.empty !== false } : {}),
    })),
  };
}

/** The same box once it is ticked. */
export function tickedTerms(n: SnapNode): boolean {
  return n.role === "checkbox" && n.ticked === true && termsBoxLabel(n.name);
}
/** The way on from a terms box that is ticked: a plain Continue, or the sign-up's own submit. Never "Accept all". */
export const TERMS_ON =
  /^(continue|next|confirm|done|finish|get started|(finish|complete) (set ?up|signing up)|(complete|finish|confirm) (sign ?up|registration|your account))$/i;
/** A terms box the page keeps greyed until its agreement was scrolled through (Valyu's "Read and accept"). */
export function lockedTerms(n: SnapNode): boolean {
  return n.role === "checkbox" && n.ticked !== true && n.disabled === true && termsBoxLabel(n.name);
}
/** The page's own button that scrolls such an agreement to its end. Pressing it agrees to nothing. */
export const SCROLL_END = /^(scroll|jump|skip|go) (down )?to (the )?(bottom|end)$/i;
/** A first-run screen's way into the product, named after the site itself ("Go to Asana" on app.asana.com). */
export function goToSite(name: string, host: string): boolean {
  const m = /^(?:go|continue|take me) to (?:my |the )?([a-z0-9][a-z0-9-]{2,30})$/i.exec(name.trim());
  return !!m && host.toLowerCase().split(".").includes(m[1].toLowerCase());
}

// ---------- the question model ----------
export type Topic = "referral" | "use-case" | "role" | "team-size" | "experience" | "opinion" | "person" | "other";
export interface Question {
  topic: Topic;
  style: "radio" | "checkbox" | "option" | "button" | "combobox";
  options: SnapNode[];
  /** an option is already ticked (the site's default or an earlier answer) */
  answered: boolean;
}

const T_REFERRAL =
  /\b(hear about|how did you (hear|find|discover|learn)|where did you (hear|find)|referr|heard (of|about)|find out about)\b/i;
const T_ROLE =
  /\b(your role|job title|what do you do|describe (you|your role)|i am an?|what('?s| is) your (role|job|title)|role)\b/i;
const T_TEAM = /\b(team size|company size|how (big|large|many (people|employees|developers))|size of your)\b/i;
const T_EXPERIENCE = /\b(experience|how familiar|skill level|how (well|long) (do|have) you)\b/i;
const T_OPINION = /\b(how (likely|satisfied)|rate (your|us|the)|would you recommend)\b/i;
const T_USE =
  /\b(use case|what (will|would|do|are) you (use|build|building|plan|planning|want|working|like to)|plan to (build|create|use)|goals?|interested in|i['’]?m interested|what brings you|how (will|do) you (plan to )?use|what are you (building|working on|looking)|which (product|use)|primary use)\b/i;
/** Real personal data only (decided 2026-12-18): a company, a country, an industry is a survey question like any other. */
const T_PERSONAL =
  /\b(phone|birth|your age|how old|linkedin|(home|street|postal) address|your name|where (do|are) you live)\b/i;
/** A heading that asks for the person's own data outright. */
const PERSON_HEAD =
  /\b(birthday|date of birth|birth ?date|when were you born|how old are you|your age|(home|street|postal|billing) address|where do you live)\b/i;
const O_ROLE =
  /\b(developer|engineer|founder|student|designer|product manager|data scientist|researcher|cto|ceo|marketer)\b/i;
const O_TEAM = /^(just me|only me|myself|solo|1|\d+\s?[-–]\s?\d+|\d+\+|2 ?- ?10|1 ?- ?10)$/i;
const O_REFERRAL =
  /\b(google|search engine|twitter|linkedin|friend|colleague|word[- ]of[- ]mouth|youtube|podcast|newsletter|reddit|hacker news|blog)\b/i;

export function topicOf(said: string, options: SnapNode[]): Topic {
  const names = options.map((o) => o.name);
  const share = (re: RegExp) => names.filter((n) => re.test(n)).length / Math.max(1, names.length);
  if (T_REFERRAL.test(said) && share(O_REFERRAL) >= 0.2 || share(O_REFERRAL) >= 0.5) return "referral";
  if (share(O_TEAM) >= 0.5) return "team-size";
  if (share(O_ROLE) >= 0.5) return "role";
  if (T_REFERRAL.test(said)) return "referral";
  if (T_OPINION.test(said)) return "opinion";
  if (T_USE.test(said)) return "use-case";
  if (T_TEAM.test(said)) return "team-size";
  if (T_ROLE.test(said)) return "role";
  if (T_EXPERIENCE.test(said)) return "experience";
  if (T_PERSONAL.test(said)) return "person";
  return "other";
}

/** The questions with choices on the focus: one per group of radios, checkboxes or listed options; a question whose answers
 * are plain buttons; a closed dropdown under a question. A terms, marketing or age box is not an answer. */
export function readQuestions(snap: Snap, f: Focus = focusOf(snap)): Question[] {
  const out: Question[] = [];
  const byGroup = (role: SnapNode["role"]) => {
    const m = new Map<number | string, SnapNode[]>();
    for (const n of f.nodes) {
      if (n.role !== role) continue;
      if (role === "checkbox" && (consentBoxLabel(n.name) || NEVER_BOX.test(n.name))) continue;
      const k = n.group ?? role;
      m.set(k, [...(m.get(k) ?? []), n]);
    }
    return [...m.values()].filter((g) => g.length >= 2);
  };
  for (const style of ["radio", "checkbox", "option"] as const) {
    for (const options of byGroup(style)) {
      out.push({ topic: topicOf(f.said, options), style, options, answered: options.some((o) => o.ticked === true) });
    }
  }
  if (out.length) return out;
  const asks = f.heads.some((h) => QUESTION.test(h)) || snap.texts.some((t) => QUESTION.test(t) && t.length < 100);
  if (!asks) return out;
  const combo = f.nodes.filter((n) => n.role === "combobox" && !n.disabled);
  if (combo.length === 1 && combo[0].empty !== false) {
    out.push({ topic: topicOf(`${f.said} ${combo[0].name}`, []), style: "combobox", options: combo, answered: false });
    return out;
  }
  const answers = f.nodes.filter((n) =>
    n.role === "button" && !CLOSE.test(n.name.trim()) && !NAVISH.test(n.name.trim()) &&
    !nextMove({ options: [], buttons: [n.name], afterOption: true })
  );
  // answers drawn as buttons: at least two, and they are most of what the screen offers
  if (answers.length >= 2 && answers.length >= f.nodes.filter((n) => n.role === "button").length / 2) {
    out.push({
      topic: topicOf(f.said, answers),
      style: "button",
      options: answers,
      answered: answers.some((o) => o.ticked === true),
    });
  }
  return out;
}

// ---------- classify ----------
const v = (kind: ScreenKind, conf: number, rule: string): Verdict => ({ kind, conf, rule });

/** What this screen is. Pure: a function of the snapshot alone. */
export function classifyScreen(snap: Snap): Verdict {
  const f = focusOf(snap);
  const heads = f.heads.join(" | ");
  const names = f.nodes.map((n) => n.name);
  const anyName = (re: RegExp) => names.some((n) => re.test(n));
  const buttons = f.nodes.filter(pressable);
  const fields = f.nodes.filter(isField);
  const url = addressOf(snap);

  // 1. the human's, and what must not be touched
  if (snap.signs.captcha) return v("captcha", 0.97, "captcha-frame");
  if (CAPTCHA.test(f.said) || anyName(CAPTCHA) || f.heads.some((h) => CAPTCHA_HEAD.test(h))) {
    return v("captcha", 0.85, "captcha-words");
  }
  const createBtn = buttons.find((n) => CREATE_WORDS.test(n.name) && !ORG_WORDS.test(n.name));
  // the form that makes a key: a name field (never a search box) beside a create button, in a dialog; on a page of its
  // own only when the heading says so ("New personal access token"), since a keys list has a create button too
  const nameField = fields.some((n) =>
    n.role === "textbox" && n.type !== "search" && !/\b(search|filter)\b/i.test(n.name)
  );
  const keyForm = nameField && !!createBtn &&
    (f.dialog
      ? KEY_WORDS.test(heads) || KEY_WORDS.test(createBtn.name) || KEYS_PATH.test(snap.path)
      : f.heads.some((h) => KEY_WORDS.test(h) && CREATE_WORDS.test(h)));
  // a key on show: the words that say so, or a dialog holding a masked value beside a Copy button
  const copyBtn = anyName(/^cop(y|ied)\b/i);
  const maskedShown = snap.texts.some((t) => /<masked>/.test(t)) ||
    fields.some((n) => n.empty === false && KEY_WORDS.test(n.name));
  if (KEY_ONCE.test(f.said) && !keyForm) return v("key-shown-once", copyBtn ? 0.95 : 0.85, "key-once-words");
  if (f.dialog && copyBtn && maskedShown && !keyForm) return v("key-shown-once", 0.8, "masked-and-copy");
  // payment: only a field a card is typed into, or a create control the page greys until a plan or credits are bought
  if (f.nodes.some((n) => n.type === "card")) return v("payment", 0.95, "card-field");
  if (snap.signs.card) return v("payment", 0.95, "card-frame");
  const planHead = PAYMENT_HEAD.test(heads);
  if (createBtn?.disabled && (NO_CREDITS.test(f.said) || planHead)) return v("payment", 0.75, "create-needs-plan");
  const providers = providersOf(f);
  // A box for an emailed code is often typed tel (Atlassian): it is a code box unless its own words ask for a phone
  // NUMBER. And a phone field stops the run only when the page needs it: marked required, or the only thing to fill in.
  const codeScreen = EMAIL_CODE.test(f.said) && !PHONE_HEAD.test(heads);
  const phoneLike = (n: SnapNode) =>
    !/\boptional\b/i.test(n.name) && n.empty !== false &&
    (PHONE_FIELD.test(n.name) || n.type === "tel" && !codeScreen && !/\b(code|digit|otp|pin)\b/i.test(n.name));
  const emptyFields = fields.filter((n) => n.role === "textbox" && n.empty !== false && !n.disabled);
  const phoneField = (n: SnapNode) => phoneLike(n) && (n.required === true || emptyFields.every(phoneLike));
  if (fields.some(phoneField)) return v("phone", 0.92, "phone-field");
  if (PHONE_HEAD.test(heads) || /\b(sms|text message|texted you)\b/i.test(f.said)) {
    return v("phone", 0.85, "phone-words");
  }
  if (PASSKEY.test(heads) && !providers.length) return v("passkey", 0.85, "passkey-heading");
  if (anyName(PASSKEY) && !providers.length && !fields.some(isEmailField)) return v("passkey", 0.75, "passkey-control");

  // 2. in the way
  if (f.banner.some(pressable)) return v("cookie-banner", 0.9, "banner-controls");

  // 3. signing in
  const emails = names.filter((n) => /<email>/.test(n)).length;
  if (PROVIDER_HOST.test(snap.host) && (PICK_ACCOUNT.test(f.said) || emails >= 1)) {
    return v("account-picker", 0.92, "provider-account-list");
  }
  if (PICK_ACCOUNT.test(heads) && !fields.some((n) => n.role === "textbox" && n.empty !== false)) {
    return v("account-picker", emails ? 0.9 : 0.75, "pick-account-heading");
  }
  // "work email" as a field's label is not a wall; a page that says personal addresses are not taken is
  if (isWaitlist(url, f.said) || snap.texts.concat(f.heads).some((t) => WORK_EMAIL.test(t) && WORK_ONLY.test(t))) {
    return v("wall", 0.85, "waitlist-words");
  }
  const password = f.nodes.some((n) => n.type === "password");
  const otp = f.nodes.some((n) => n.type === "otp");
  const emailField = fields.find(isEmailField);
  if (otp) return v("emailed-wait", 0.9, "code-field");
  if ((EMAIL_CODE.test(f.said) || MAGIC_LINK.test(heads)) && !providers.length && !password && !emailField) {
    return v("emailed-wait", 0.85, "emailed-words");
  }
  if (password && !providers.length) return v("password-only", 0.9, "password-no-provider");
  if (ERROR.test(heads)) return v("error", 0.85, "error-heading");
  // ERROR_SHORT (since 1.1.11): an error the page shows is a short line; a long paragraph that merely contains the words
  // (Morph's "Notice to AI agents ... has not authorized security testing of ...", drawn on every page) is not one.
  if (snap.texts.some((t) => ERROR.test(t) && t.trim().length <= 100) && f.nodes.length <= 6 && !providers.length) {
    return v("error", 0.7, "error-text");
  }
  if (providers.length) {
    return v(
      "sign-in-chooser",
      /\/(log-?in|sign-?in|sign-?up|register|auth)\b/i.test(snap.path) ? 0.92 : 0.85,
      "provider-buttons",
    );
  }
  const signWords = /\b(sign ?(in|up)|log ?in|create (an |your )?account|register|continue with e-?mail)\b/i;
  if (emailField && (signWords.test(heads) || anyName(signWords)) && fields.length <= 3) {
    return v("sign-in-chooser", 0.75, "email-entry");
  }

  // 4. the goal's own form
  if (keyForm) return v("create-key-dialog", f.dialog ? 0.9 : 0.8, "key-form");
  if (f.dialog && KEY_WORDS.test(heads) && CREATE_WORDS.test(heads) && createBtn) {
    return v("create-key-dialog", 0.8, "key-dialog-heading");
  }

  // 5. first-run screens
  // typed details only: a dropdown (role, company size) is a question with choices, judged by the question model
  const emptyPerson = fields.filter((n) =>
    n.role === "textbox" && n.empty !== false && !n.disabled &&
    PERSON_FIELD.test(n.name.replace(/e-?mail( address)?/gi, "")) && !ORG_WORDS.test(n.name)
  );
  if (emptyPerson.length) return v("person-question", 0.85, "person-field");
  // the question itself asks for real personal data (a birthday, an age, a home address) and something is left to fill
  // or pick: the person's, whatever the fields are called ("Month", "Day", "Year" under "When is your birthday?")
  if (
    f.heads.some((h) => PERSON_HEAD.test(h)) &&
    fields.some((n) => (n.role === "textbox" || n.role === "combobox") && n.empty !== false && !n.disabled)
  ) return v("person-question", 0.85, "person-heading");
  if (f.nodes.some((n) => n.role === "checkbox" && n.ticked !== true && !n.disabled && ageBoxLabel(n.name))) {
    return v("terms", 0.85, "age-box");
  }
  if (f.nodes.some(requiredTerms)) return v("terms", 0.9, "terms-box");
  // the box is greyed until the agreement above it was scrolled to its end, and the page has a button for that
  if (f.nodes.some(lockedTerms) && buttons.some((n) => !n.disabled && SCROLL_END.test(n.name.trim()))) {
    return v("terms", 0.85, "terms-scroll");
  }
  // the same page one look later: the box is ticked and its Continue is live (Roboflow's "Confirm Your Account Info",
  // 2026-12-18). Still the terms screen: the press is what agrees, so it keeps the terms screen's gates.
  if (f.nodes.some(tickedTerms) && buttons.some((n) => !n.disabled && TERMS_ON.test(n.name.trim()))) {
    return v("terms", 0.85, "terms-ticked");
  }
  // a terms screen whose way on is one accept button ("Accept and continue"), nothing to fill in (src/core/consent.ts)
  const cs = consentScreenOf(snap, f);
  const acc = cs.controls.findIndex((c) => c.kind === "button" && !c.disabled && acceptButton(c.label));
  if (acc >= 0 && decideButton(cs, acc, { sign_up: true, accept_terms: true }).act === "press") {
    return v("terms", 0.8, "accept-button");
  }
  const orgField = fields.find((n) =>
    n.role === "textbox" && ORG_WORDS.test(n.name) && /\b(name|id|slug)\b/i.test(n.name)
  );
  if (ORG_HEAD.test(heads) && (fields.length || buttons.some((n) => CREATE_WORDS.test(n.name)))) {
    return v("create-org", 0.85, "org-heading");
  }
  if (orgField && orgField.empty !== false) return v("create-org", 0.75, "org-field");
  const questions = readQuestions(snap, f);
  const keysHead = snap.headings.some((h) => h.in === "page" && KEYS_HEAD.test(h.text));
  if (questions.length && !planHead && !(keysHead && !f.dialog && questions.every((x) => x.style === "button"))) {
    const person = questions.some((x) => x.topic === "person");
    return person
      ? v("person-question", 0.75, "person-choice")
      : v("survey", questions[0].style === "button" ? 0.75 : 0.88, `question-${questions[0].style}`);
  }

  // 6. a dialog that is none of those
  const names1 = buttons.filter((n) => !n.disabled).map((n) => n.name);
  const onward = nextMove({ options: [], buttons: names1, afterOption: true });
  if (f.dialog) {
    // a dialog about a key that no rule above named is never "a cover to close": it may be holding the key
    if (copyBtn && (KEY_WORDS.test(heads) || maskedShown)) return v("key-shown-once", 0.7, "key-dialog-copy");
    if (onward && onward.kind === "advance" && !planHead) return v("welcome", 0.75, "dialog-advance");
    const away = buttons.some((n) => CLOSE.test(n.name.trim()) || !n.disabled && OFFER_AWAY.test(n.name.trim()));
    return v("blocked-by-cover", away ? 0.8 : 0.6, "dialog-other");
  }

  // 7. the goal
  const keysPath = KEYS_PATH.test(snap.path);
  const keyBtn = buttons.some((n) => CREATE_WORDS.test(n.name) && KEY_WORDS.test(n.name));
  if (keysHead && keysPath) return v("keys-page", 0.95, "keys-heading-path");
  if (keysHead && (keyBtn || snap.rows.length > 0)) return v("keys-page", 0.9, "keys-heading-button");
  if (keysHead || keysPath && (keyBtn || snap.rows.length > 0)) return v("keys-page", 0.8, "keys-heading");
  if (keyBtn && !WELCOME_HEAD.test(heads)) return v("keys-page", 0.65, "key-button");

  // a plan or billing screen that is not the goal: the person's to choose on, never a "way on" the loop presses
  if (planHead) return v("unknown", 0.4, "plan-heading");

  // 8. only a way on
  if (buttons.some((n) => !n.disabled && SIGNUP_SUBMIT.test(n.name.trim()))) return v("welcome", 0.8, "signup-submit");
  // a busy page with a Next or a Done somewhere on it is not a welcome screen: only a sparse one, or one that says so
  const plainOn = nextMove({
    options: [],
    buttons: names1.filter((n) => !FORM_SUBMIT.test(n.trim())),
    afterOption: true,
  });
  if (plainOn && (WELCOME_HEAD.test(heads) || buttons.length <= 4)) return v("welcome", 0.8, "way-on");
  // the last screen of a setup, whose one button is the way into the product ("Go to Asana")
  if (buttons.length <= 4 && buttons.some((n) => !n.disabled && goToSite(n.name, snap.host))) {
    return v("welcome", 0.75, "go-to-site");
  }
  if (keysPath) return v("keys-page", 0.6, "keys-path");
  return v("unknown", 0.3, "nothing-matched");
}
