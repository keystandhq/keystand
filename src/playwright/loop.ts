// The look -> classify -> act -> verify loop, as a library (recipe-engine rethink, step 2).
//
// A recipe is an ordered script; a page is a state. Sign-in, first-run screens and proof look the same on every site, so
// they are the engine's work, not a recipe field. This file is the engine's side: it names ~15 fixed screen kinds, makes one
// REVERSIBLE move per kind, and requires the screen to change after it. Terminal kinds stop with a fixed-kind stop.
//
// Everything that decides is a pure function of a PageSnapshot (control names, roles, input types, counts; never an
// input's value), so it is tested offline. Nothing here presses a create/mint or a delete control (those stay with the
// recipe's mint and revoke code), types a password, solves a CAPTCHA, or accepts a consent banner. The settings
// (sign_in, sign_up, accept_terms, email_codes, magic_links) gate each move. Today the loop only runs in SHADOW mode (see
// shadowLook): it classifies and says what it would do; it clicks nothing. `engine_loop: on` is not wired.
import { urlOn } from "../core/pyurl.ts";
import { nameOf, type NameParts } from "./loop_nameof.ts";
import { isWaitlist, nextMove } from "./welcome.ts";

// ---------- the snapshot ----------
export type Role = "button" | "link" | "checkbox" | "radio" | "textbox" | "combobox" | "option";
export type Zone = "banner" | "dialog" | "page";

export interface SnapControl {
  role: Role;
  /** nameOf(): the words the page gives the control. Names only: an input's typed value is never in a snapshot. */
  name: string;
  /** an input's type (text, email, password, tel, checkbox...) */
  type?: string;
  autocomplete?: string;
  required?: boolean;
  checked?: boolean;
  /** a text field with nothing typed in it (a flag, not the value) */
  empty?: boolean;
  zone: Zone;
}

export interface PageSnapshot {
  host: string;
  path: string;
  /** the page's headings (h1-h3), short */
  headings: string[];
  controls: SnapControl[];
  /** a CAPTCHA widget or challenge frame is on the page */
  captchaFrame: boolean;
}

export const SCREEN_KINDS = [
  "cookie-banner",
  "sign-in-chooser",
  "provider-button",
  "password-form",
  "captcha",
  "emailed-code",
  "wall", // a waitlist, an application for access, or a work-email wall: the human's
  "human-step", // phone/SMS code, passkey, authenticator code: the human's
  "terms-box",
  "first-run", // a survey, a name form, "how did you hear about us"
  "person-question", // role, company, phone, birth date: the human's
  "welcome", // an onboarding screen with a skip/continue
  "keys-page",
  "create-dialog",
  "other",
] as const;
export type ScreenKind = typeof SCREEN_KINDS[number];

/** Kinds that end the loop: the person's, or the goal reached (the recipe's mint code takes over from there). */
export const TERMINAL: ReadonlySet<ScreenKind> = new Set([
  "password-form",
  "captcha",
  "wall",
  "human-step",
  "person-question",
  "emailed-code",
  "keys-page",
  "create-dialog",
]);

// ---------- what a person's settings allow ----------
export interface LoopSettings {
  sign_in?: boolean;
  sign_up?: boolean;
  accept_terms?: boolean;
  email_codes?: boolean;
  magic_links?: boolean;
}

export interface LoopCtx {
  settings: LoopSettings;
  /** the profile's email: a name for first-run name fields is made from it */
  email?: string;
  /** the recipe's domains: the loop acts only there (a provider's own page is the human's / the sign-in routine's) */
  domains?: string[];
}

// ---------- words ----------
const PROVIDERS = /\b(google|github|gitlab|microsoft|apple|facebook|linkedin|slack|discord|bitbucket|okta|sso|saml)\b/i;
const SIGN_WORDS = /\b(sign ?(in|up)|log ?in|continue|register|connect|use|with)\b/i;
const CAPTCHA =
  /captcha|i['’]?m not a robot|verify (that )?you['’]?re (a )?human|verify you are (a )?human|are you human/i;
const PHONE = /\b(phone|mobile|sms|text message)\b/i;
const HUMAN_STEP =
  /\b(passkey|security key|authenticator|two[- ]factor|2fa|totp|authentication code|backup code|recovery code)\b/i;
const EMAIL_CODE =
  /\b(verification code|verify your (e-?mail|account)|enter (the |your )?(6|six)[- ]?digit|one[- ]time (code|password)|code we (sent|emailed)|we (sent|emailed) (you |a )?(a )?(code|link)|check your (e-?mail|inbox)|resend (the )?(code|e-?mail))\b/i;
const MAGIC_LINK = /\b(magic link|sign[- ]?in link|login link|click the link|link (we|has been) sent)\b/i;
const WORK_EMAIL = /\b(work|business|company|corporate|professional) e-?mail\b/i;
const SIGN_UP_PAGE =
  /\b(sign ?up|create (an |your )?account|register|get started|join)\b|\/(sign-?up|register|join)\b/i;
const PERSON_Q =
  /\b(job title|your role|what('?s| is) your (role|job)|role|company( name| size)?|organi[sz]ation size|phone|mobile|birth ?(day|date)|date of birth|dob|address|zip|postal|street)\b/i;
const REFERRAL = /\b(hear about|how did you (hear|find|discover)|where did you (hear|find)|referr|heard (of|about))\b/i;
const TERMS = /\b(terms|privacy|conditions|policy|policies|eula|user agreement|i agree|i accept)\b/i;
/** A box that is never ticked: marketing, age, robot and the like. */
const NEVER_BOX =
  /\b(news ?letter|marketing|promotion|promotional|updates?|offers?|e-?mails?|sms|text messages?|product news|tips|18|age|years old|robot|human|remember|trust|keep me|stay signed|subscribe|research|survey|share)\b/i;
const KEYS_PAGE = /\b(api[- _]?keys?|access tokens?|tokens?|credentials|secret keys?)\b/i;
const CREATE_WORDS = /\b(create|generate|new|add|make)\b/i;
const DECLINE =
  /^(reject( all)?|decline( all)?|deny( all)?|refuse|necessary( only)?|only (necessary|essential)|essential( only)?|use necessary( only)?|no,? thanks|close|dismiss|×|✕|x)$/i;
const ACCEPT = /\b(accept|agree|allow|ok|okay|got it|i understand|yes|enable)\b/i;
/** Never pressed by the loop, whatever else matches: what makes or removes a key, money, plans, people. */
export const FORBIDDEN =
  /\b(create|generate|mint|regenerate|rotate|delete|remove|revoke|destroy|api[- ]?key|secret|token|pay|payment|upgrade|subscribe|subscription|billing|buy|purchase|checkout|invite|add (a )?member|card)\b/i;

const has = (snap: PageSnapshot, re: RegExp) =>
  re.test(snap.headings.join(" | ")) || snap.controls.some((c) => re.test(c.name));
const isEmailField = (c: SnapControl) =>
  (c.role === "textbox") && (c.type === "email" || /\be-?mail\b/i.test(c.name) || c.autocomplete === "email" ||
    c.autocomplete === "username");

const providersOf = (snap: PageSnapshot): SnapControl[] =>
  snap.controls.filter((c) =>
    (c.role === "button" || c.role === "link") && c.zone !== "banner" && PROVIDERS.test(c.name) &&
    SIGN_WORDS.test(c.name)
  );
const providerWord = (c: SnapControl) => (c.name.match(PROVIDERS)?.[1] ?? "").toLowerCase();

/** A box whose words say it is a required terms/privacy box: unticked, and none of the never-ticked words. */
export function requiredTerms(c: SnapControl): boolean {
  return c.role === "checkbox" && c.checked !== true && TERMS.test(c.name) && !NEVER_BOX.test(c.name);
}

function personQuestion(snap: PageSnapshot): boolean {
  const asks = snap.controls.filter((c) => c.role === "textbox" || c.role === "combobox");
  return asks.some((c) =>
    PERSON_Q.test(c.name.replace(/e-?mail( address)?/gi, "")) || c.type === "tel" || /^tel/.test(c.autocomplete ?? "")
  ) ||
    (asks.length > 0 && snap.headings.some((h) => PERSON_Q.test(h) && !REFERRAL.test(h)));
}

// ---------- classify ----------
/** What this page is, as one of the fixed kinds. Pure: a function of the snapshot alone. Order matters: what is the
 * human's, or in the way, is named before what the loop could do. */
export function classify(snap: PageSnapshot): ScreenKind {
  const ctl = snap.controls;
  if (snap.captchaFrame || has(snap, CAPTCHA)) return "captcha";
  if (ctl.some((c) => c.zone === "banner" && (c.role === "button" || c.role === "link"))) return "cookie-banner";
  if (isWaitlist(`https://${snap.host}${snap.path}`, snap.headings.join(" ")) || has(snap, WORK_EMAIL)) return "wall";
  if (
    ctl.some((c) => c.type === "tel" || /^tel/.test(c.autocomplete ?? "")) || has(snap, HUMAN_STEP) ||
    (ctl.some((c) => c.role === "textbox" && PHONE.test(c.name)) && !has(snap, EMAIL_CODE))
  ) return "human-step";
  if (ctl.some((c) => c.type === "password")) return "password-form";
  if (
    ctl.some((c) => c.role === "textbox" && (c.autocomplete === "one-time-code" || /\b(code|otp)\b/i.test(c.name))) ||
    has(snap, EMAIL_CODE) || has(snap, MAGIC_LINK)
  ) return "emailed-code";
  // a create dialog: an open dialog with a field and a create-ish button (the recipe's mint code presses it, never the loop)
  const dlg = ctl.filter((c) => c.zone === "dialog");
  if (
    dlg.some((c) => c.role === "textbox") &&
    dlg.some((c) => c.role === "button" && CREATE_WORDS.test(c.name))
  ) return "create-dialog";
  if (personQuestion(snap)) return "person-question";
  if (ctl.some(requiredTerms)) return "terms-box";
  const providers = providersOf(snap);
  const email = ctl.some(isEmailField);
  const methods = new Set(providers.map(providerWord)).size + (email ? 1 : 0);
  if (methods >= 2) return "sign-in-chooser";
  if (providers.length === 1 && !email) return "provider-button";
  if (email && methods === 1) return "sign-in-chooser";
  const buttons = ctl.filter((c) => c.role === "button" || c.role === "link").map((c) => c.name);
  const options = ctl.filter((c) => c.role === "radio" || c.role === "option").map((c) => c.name);
  const fields = ctl.filter((c) => c.role === "textbox" && c.empty);
  if (
    !snap.headings.some((h) => KEYS_PAGE.test(h)) &&
    (options.length || fields.length || snap.headings.some((h) => REFERRAL.test(h))) &&
    (nextMove({ options, buttons }) || fields.length || options.length)
  ) return "first-run";
  if (snap.headings.some((h) => KEYS_PAGE.test(h)) || KEYS_PAGE.test(snap.path)) {
    if (!dlg.some((c) => DECLINE.test(c.name) || /^skip/i.test(c.name))) return "keys-page";
  }
  if (nextMove({ options: [], buttons })) return "welcome";
  return "other";
}

// ---------- decide ----------
export type StopKind =
  | "captcha"
  | "password"
  | "human-step"
  | "wall"
  | "person-question"
  | "emailed-code"
  | "blocked-by-setting"
  | "ambiguous-chooser"
  | "email-entry"
  | "no-safe-move"
  | "forbidden-target"
  | "off-domain"
  | "reached-keys-page"
  | "reached-create-dialog"
  | "no-change"
  | "loop-limit"
  | "other";

export interface Move {
  act: "press" | "check" | "choose" | "fill";
  /** the control's name (nameOf) */
  target: string;
  /** what a fill types: a name made from the profile's email, never a secret */
  value?: string;
}
export interface Decision {
  kind: ScreenKind;
  move: Move | null;
  stop: StopKind | null;
  /** which setting held the move back, when stop is blocked-by-setting */
  setting?: string;
}

/** A first and last name from an email's local part (jane.doe -> Jane Doe); a lone word gets "Test" for a surname. */
export function nameFromEmail(email: string | undefined): { first: string; last: string } {
  const local = (email ?? "").split("@")[0].toLowerCase().replace(/\+.*$/, "").replace(/\d+/g, "");
  const parts = local.split(/[._-]+/).filter((p) => /^[a-z]{1,20}$/.test(p));
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return { first: cap(parts[0] ?? "Test"), last: cap(parts[1] ?? "Test") };
}

const blocked = (kind: ScreenKind, setting: string): Decision => ({
  kind,
  move: null,
  stop: "blocked-by-setting",
  setting,
});
const stopAt = (kind: ScreenKind, stop: StopKind): Decision => ({ kind, move: null, stop });
const press = (kind: ScreenKind, target: string): Decision => ({ kind, move: { act: "press", target }, stop: null });

/** The one move for this screen, or the fixed stop. Pure; never a create/delete press, never a banner accepted. */
export function decide(snap: PageSnapshot, ctx: LoopCtx, kind: ScreenKind = classify(snap)): Decision {
  const s = ctx.settings;
  const ctl = snap.controls;
  const safe = (d: Decision): Decision => {
    if (d.move && FORBIDDEN.test(d.move.target)) {
      return stopAt(kind, "forbidden-target");
    }
    return d;
  };
  switch (kind) {
    case "captcha":
      return stopAt(kind, "captcha");
    case "password-form":
      return stopAt(kind, "password");
    case "human-step":
      return stopAt(kind, "human-step");
    case "wall":
      return stopAt(kind, "wall");
    case "person-question":
      return stopAt(kind, "person-question");
    case "keys-page":
      return stopAt(kind, "reached-keys-page");
    case "create-dialog":
      return stopAt(kind, "reached-create-dialog");
    case "emailed-code": {
      // reading the code is the mail reader's job, not the loop's; the setting says whether it may happen at all
      if (has(snap, MAGIC_LINK) && !ctl.some((c) => c.role === "textbox")) {
        return s.magic_links ? stopAt(kind, "emailed-code") : blocked(kind, "magic_links");
      }
      return s.email_codes ? stopAt(kind, "emailed-code") : blocked(kind, "email_codes");
    }
    case "cookie-banner": {
      const b = ctl.filter((c) => c.zone === "banner" && (c.role === "button" || c.role === "link"));
      const no = b.find((c) => DECLINE.test(c.name.trim()) && !ACCEPT.test(c.name));
      return no ? safe(press(kind, no.name)) : stopAt(kind, "no-safe-move");
    }
    case "sign-in-chooser": {
      const providers = providersOf(snap);
      if (new Set(providers.map(providerWord)).size + (ctl.some(isEmailField) ? 1 : 0) >= 2) {
        return stopAt(kind, "ambiguous-chooser"); // an ambiguous chooser is the human's
      }
      return stopAt(kind, "email-entry");
    }
    case "provider-button": {
      const p = providersOf(snap)[0];
      const signup = SIGN_UP_PAGE.test(snap.path) || has(snap, SIGN_UP_PAGE) && !/\b(sign ?in|log ?in)\b/i.test(p.name);
      if (signup && s.sign_up !== true) return blocked(kind, "sign_up");
      if (!signup && s.sign_in === false) return blocked(kind, "sign_in");
      return safe(press(kind, p.name));
    }
    case "terms-box": {
      if (s.sign_up !== true) return blocked(kind, "sign_up");
      if (s.accept_terms !== true) return blocked(kind, "accept_terms");
      const box = ctl.find(requiredTerms)!;
      return safe({ kind, move: { act: "check", target: box.name }, stop: null });
    }
    case "first-run": {
      const empty = ctl.filter((c) => c.role === "textbox" && c.empty);
      const { first, last } = nameFromEmail(ctx.email);
      const heading = snap.headings.join(" ");
      // a name field: first/last/full name only (welcomeValues never types a card, code, address or a person to invite)
      for (const f of empty) {
        const v = nameValue(f.name, first, last);
        if (v) return safe({ kind, move: { act: "fill", target: f.name, value: v }, stop: null });
      }
      const options = ctl.filter((c) => c.role === "radio" || c.role === "option").map((c) => c.name);
      const buttons = ctl.filter((c) => c.role === "button" || c.role === "link").map((c) => c.name);
      const m = nextMove({ options, buttons });
      if (m) return safe({ kind, move: { act: m.kind === "option" ? "choose" : "press", target: m.text }, stop: null });
      // "how did you hear about us" with nothing neutral on offer: the first answer
      if (options.length && REFERRAL.test(heading)) {
        return safe({ kind, move: { act: "choose", target: options[0] }, stop: null });
      }
      return stopAt(kind, "no-safe-move");
    }
    case "welcome": {
      const m = nextMove({
        options: [],
        buttons: ctl.filter((c) => c.role === "button" || c.role === "link").map((c) => c.name),
      });
      return m ? safe(press(kind, m.text)) : stopAt(kind, "no-safe-move");
    }
    default:
      return stopAt(kind, "other");
  }
}

function nameValue(field: string, first: string, last: string): string | null {
  const x = field.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  if (
    /\b(card|cvc|key|token|secret|code|otp|phone|e ?mail|url|website|domain|address|search|coupon|promo|invite|password|user ?name|project|team|company|organi[sz]ation|workspace|account)\b/
      .test(x)
  ) return null;
  if (/\b(first|given)\b/.test(x)) return first;
  if (/\b(last|family|surname)\b/.test(x)) return last;
  if (/\b(full name|your name|^name)\b/.test(x)) return `${first} ${last}`;
  return null;
}

/** The decision with the loop's domain rule: on a page off the recipe's domains nothing is done (a provider's page is not
 * driven by raw actions), whatever its words look like. */
export function decideOn(snap: PageSnapshot, ctx: LoopCtx): Decision {
  const kind = classify(snap);
  if (ctx.domains && !urlOn(`https://${snap.host}${snap.path}`, ctx.domains)) return stopAt(kind, "off-domain");
  return decide(snap, ctx, kind);
}

// ---------- verify and run ----------
/** What changed is judged by this: kind, address and every control's role, name and flags (not by any text value). */
export function fingerprint(snap: PageSnapshot): string {
  const rows = snap.controls.map((c) => [c.role, c.name, c.zone, c.checked ? 1 : 0, c.empty ? 1 : 0].join(":")).sort();
  return [snap.host, snap.path, classify(snap), ...rows].join("|");
}

export interface LoopIO {
  look(): Promise<PageSnapshot>;
  /** press / check / choose / fill the named control. Only ever called with a move `decideOn` returned. */
  act(m: Move): Promise<void>;
  /** wait for the page to settle after a move */
  settle?(): Promise<void>;
}
export interface LoopResult {
  stop: StopKind;
  kind: ScreenKind;
  moves: Array<{ kind: ScreenKind; act: Move["act"] }>;
}

/** The loop: look, classify, one reversible move, look again, the screen must have changed; else stop. Not wired to a real
 * page today (engine_loop `on` is not wired); the tests drive it with a fake page. */
export async function runLoop(io: LoopIO, ctx: LoopCtx, maxMoves = 8): Promise<LoopResult> {
  const moves: LoopResult["moves"] = [];
  const done = new Set<string>();
  let snap = await io.look();
  for (;;) {
    const d = decideOn(snap, ctx);
    if (d.stop || !d.move) return { stop: d.stop ?? "no-safe-move", kind: d.kind, moves };
    if (moves.length >= maxMoves) return { stop: "loop-limit", kind: d.kind, moves };
    const key = `${d.kind}|${d.move.act}|${d.move.target}`;
    if (done.has(key)) return { stop: "no-change", kind: d.kind, moves };
    done.add(key);
    const before = fingerprint(snap);
    await io.act(d.move);
    moves.push({ kind: d.kind, act: d.move.act });
    await io.settle?.();
    snap = await io.look();
    if (fingerprint(snap) === before) return { stop: "no-change", kind: d.kind, moves };
  }
}

// ---------- shadow mode ----------
/** One line per recipe step boundary: fixed words and counts, never a name, an address or page text. */
export interface ShadowLine {
  /** the recipe step about to run */
  step: number;
  /** what the recipe does there: its op (click, fill, goto...) */
  recipe: string;
  /** the screen kind the classifier sees */
  screen: ScreenKind | "off-domain" | "unread";
  /** the move it would make: press, check, choose, fill, none; or stop-<fixed kind> */
  move: string;
  /** how many controls and headings the snapshot held */
  controls: number;
  ms: number;
}

export const moveWord = (d: Decision): string => d.move ? d.move.act : `stop-${d.stop ?? "none"}`;

/** Report-only: what the loop would do on this snapshot. Clicks nothing. */
export function shadowOf(snap: PageSnapshot, ctx: LoopCtx, step: number, recipe: string, ms = 0): ShadowLine {
  const d = decideOn(snap, ctx);
  return {
    step,
    recipe,
    screen: d.stop === "off-domain" ? "off-domain" : d.kind,
    move: moveWord(d),
    controls: snap.controls.length,
    ms,
  };
}

/** The dev log's detail field for one line: fixed words and numbers only (src/core/devlog.ts DETAIL). */
export function shadowDetail(l: ShadowLine): string {
  return `step=${l.step} recipe=${
    l.recipe.replace(/[^a-z0-9]/gi, "").slice(0, 20)
  } screen=${l.screen} move=${l.move} n=${l.controls}`;
}

/** The page side of a snapshot: raw parts of each visible control, collected in the page. Self-contained (it runs in the
 * page). It reads names, never an input's value. */
export type RawControl = NameParts & {
  tag: string;
  role: string;
  type: string;
  autocomplete: string;
  required: boolean;
  checked: boolean;
  empty: boolean;
  zone: Zone;
};
export interface RawSnapshot {
  host: string;
  path: string;
  headings: string[];
  controls: RawControl[];
  captchaFrame: boolean;
}

export function collectRaw(): RawSnapshot {
  const BANNER = [
    '[id*="cookie" i]',
    '[class*="cookie" i]',
    '[id*="consent" i]',
    '[class*="consent" i]',
    '[id*="gdpr" i]',
    '[aria-label*="cookie" i]',
    "#onetrust-banner-sdk",
    '[id*="cookiebot" i]',
    '[id*="didomi" i]',
  ].join(",");
  const DIALOG = '[role=dialog], [role=alertdialog], [aria-modal="true"], dialog[open]';
  const clip = (s: string | null | undefined, n = 80) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el as HTMLElement);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const out: RawControl[] = [];
  const sel =
    "button, a[href], input, select, textarea, [role=button], [role=checkbox], [role=radio], [role=option], [role=link], [role=combobox], [role=textbox]";
  for (const el of Array.from(document.querySelectorAll(sel))) {
    if (out.length >= 80) break;
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const input = el as HTMLInputElement;
    const type = tag === "input" ? (input.type || "text").toLowerCase() : "";
    if (type === "hidden") continue;
    const roleAttr = el.getAttribute("role") ?? "";
    const role = roleAttr ||
      (tag === "a"
        ? "link"
        : tag === "select"
        ? "combobox"
        : tag === "textarea"
        ? "textbox"
        : tag === "input"
        ? (type === "checkbox"
          ? "checkbox"
          : type === "radio"
          ? "radio"
          : ["submit", "button", "image", "reset"].includes(type)
          ? "button"
          : "textbox")
        : "button");
    const id = el.getAttribute("id");
    const lab = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : el.closest("label");
    const inner = el.querySelector("[aria-label],[title]");
    const zone: Zone = el.closest(BANNER) && !el.closest("form") ? "banner" : el.closest(DIALOG) ? "dialog" : "page";
    out.push({
      tag,
      role,
      type,
      autocomplete: (el.getAttribute("autocomplete") ?? "").toLowerCase(),
      required: input.required === true || el.getAttribute("aria-required") === "true",
      checked: input.checked === true || el.getAttribute("aria-checked") === "true",
      empty: tag === "input" || tag === "textarea" ? (input.value ?? "") === "" : false,
      zone,
      text: tag === "input" || tag === "textarea" || tag === "select" ? "" : clip((el as HTMLElement).innerText),
      ariaLabel: clip(el.getAttribute("aria-label")),
      labelText: clip(lab?.textContent),
      alt: clip(el.querySelector("img[alt]")?.getAttribute("alt")),
      svgTitle: clip(el.querySelector("svg title")?.textContent),
      innerLabel: clip(inner?.getAttribute("aria-label") ?? inner?.getAttribute("title")),
      title: clip(el.getAttribute("title")),
      placeholder: clip(el.getAttribute("placeholder")),
      href: tag === "a" ? (el.getAttribute("href") ?? "").slice(0, 200) : "",
      testid: clip(el.getAttribute("data-testid")),
      nameAttr: clip(el.getAttribute("name")),
      cls: clip(el.getAttribute("class"), 120),
    });
  }
  const headings = Array.from(document.querySelectorAll("h1, h2, h3, [role=heading]")).filter(visible).slice(0, 8)
    .map((h) => clip((h as HTMLElement).innerText, 120)).filter(Boolean);
  const captchaFrame = !!document.querySelector(
    'iframe[src*="captcha" i], iframe[src*="turnstile" i], iframe[src*="challenge" i], .g-recaptcha, .h-captcha, .cf-turnstile',
  );
  return { host: location.hostname, path: location.pathname, headings, controls: out, captchaFrame };
}

const ROLES: ReadonlySet<string> = new Set(["button", "link", "checkbox", "radio", "textbox", "combobox", "option"]);

/** The snapshot the pure functions read, from what the page gave (names are made here, by nameOf). */
export function toSnapshot(raw: RawSnapshot): PageSnapshot {
  return {
    host: raw.host,
    path: raw.path,
    headings: raw.headings,
    captchaFrame: raw.captchaFrame,
    controls: raw.controls.filter((c) => ROLES.has(c.role) || c.tag === "input").map((c) => ({
      role: (ROLES.has(c.role) ? c.role : "textbox") as Role,
      name: nameOf(c),
      ...(c.type ? { type: c.type } : {}),
      ...(c.autocomplete ? { autocomplete: c.autocomplete } : {}),
      ...(c.required ? { required: true } : {}),
      ...(c.checked ? { checked: true } : {}),
      ...(c.empty ? { empty: true } : {}),
      zone: c.zone,
    })),
  };
}

export interface LookPage {
  evaluate<T>(fn: () => T): Promise<T>;
}

/** A snapshot of the page, or null when it takes longer than `budgetMs` or throws. Reads only; clicks nothing. */
export async function snapshotPage(page: LookPage, budgetMs = 300): Promise<PageSnapshot | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      page.evaluate(collectRaw),
      new Promise<null>((r) => timer = setTimeout(() => r(null), budgetMs)),
    ]);
    return raw ? toSnapshot(raw) : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
