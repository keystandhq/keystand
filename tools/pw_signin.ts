// SSO sign-in through Playwright, with the Keystand extension's own in-page routine (extension/signin.js: signInPage) doing the
// looking and the deciding: which provider button, which account in the chooser (the profile's own), whether a consent screen is
// basic identity only. Here Playwright does the waiting, the popups and the navigation. Stops are the extension's stops:
// a passkey page, a CAPTCHA, broad consent, a password field, an off-domain page. Never types a password; never retries a stop.
// Kept under tools/ because it builds functions from the extension's source text (the compiled CLI forbids dynamic code).
import type { PwPage } from "../src/playwright/run.ts";
import { atLogin, captchaShown, loginPath, SENDER_OK, setupPath } from "../src/playwright/run.ts";
import type { PwPlan } from "../src/playwright/plan.ts";
import type { MagicFns } from "./pw_gmail.ts";
import { tagNamed } from "../src/playwright/name_of.ts";

export interface SigninFns {
  signInPage: (a: unknown) => unknown;
  signInWhere: (url: string, domains: string[]) => "site" | "provider" | null;
  signInProvider: (url: string) => string | null;
  signInPasskeyPage: (url: string) => boolean;
  signInMagicMessage: MagicFns["signInMagicMessage"];
  signInMagicPick: MagicFns["signInMagicPick"];
  signInSenderMatches: (email: string, from: string) => boolean;
}

/** Mail for a sign-in that needs it: the recipe's own sender, and the readers (tools/pw_gmail.ts). A reader is given
 * only when the person's settings allow it (email_codes / magic_links); with none, the routine stops at that page. */
export interface SigninMail {
  from: string;
  since?: number;
  code?: (q: { from?: string; since?: number; after?: number }) => Promise<string | null>;
  link?: (q: { from?: string; since?: number; after?: number }) => Promise<{ url?: string; reason?: string }>;
}

/** The extension's sign-in functions, from its source file. */
export async function loadSigninFns(extensionDir: string | URL): Promise<SigninFns> {
  const src = await Deno.readTextFile(
    typeof extensionDir === "string" ? `${extensionDir}/signin.js` : new URL("signin.js", extensionDir),
  );
  return new Function(
    `${src}\nreturn { signInPage, signInWhere, signInProvider, signInPasskeyPage,\n    signInMagicMessage, signInMagicPick, signInSenderMatches };`,
  )() as SigninFns;
}

export interface SigninPolicy {
  sign_in: boolean;
  sign_up: boolean;
  accept_terms: boolean;
  email_codes: boolean;
  magic_links: boolean;
  consent: "basic_only" | "any";
  /** the person's own consent says "You are 18 or older" (terminal-2): the helper computes it, never a setting */
  age_confirmed?: boolean;
  /** the person's `sso_providers` setting, when the helper sent it: providers outside it are never tried (it only narrows) */
  sso_providers?: string[];
}
/** No policy = the strictest (CLAUDE.md): nothing may sign in, sign up or accept anything. The helper's `jobPolicy` is the
 * only source of a looser one, computed for the profile that runs the job from the user's own settings. */
export const DENY_POLICY: SigninPolicy = {
  sign_in: false,
  sign_up: false,
  accept_terms: false,
  email_codes: false,
  magic_links: false,
  consent: "basic_only",
  age_confirmed: false,
};

/** The six sign-in fields of a policy that crossed a process boundary; anything malformed is the strictest. */
export function cleanPolicy(x: unknown): SigninPolicy {
  if (!x || typeof x !== "object") return DENY_POLICY;
  const o = x as Record<string, unknown>;
  const b = (k: string) => o[k] === true;
  return {
    sign_in: b("sign_in"),
    sign_up: b("sign_up"),
    accept_terms: b("accept_terms"),
    email_codes: b("email_codes"),
    magic_links: b("magic_links"),
    consent: o.consent === "any" ? "any" : "basic_only",
    age_confirmed: b("age_confirmed"),
    ...(Array.isArray(o.sso_providers)
      ? { sso_providers: SSO_KNOWN.filter((p) => (o.sso_providers as unknown[]).includes(p)) }
      : {}),
  };
}

/** The providers a sign-in knows, in the order they are tried (extension/signin.js SIGNIN_PROVIDERS). */
export const SSO_KNOWN = ["google", "github", "microsoft"] as const;

/** Which providers a run tries, in order, and which of them the recipe itself names.
 *  - a recipe that names its providers (`signIn.sso`): those, and nothing else;
 *  - a recipe that names none: Google first (the profile's own account), then GitHub and Microsoft, as the extension's
 *    `signInProviders` does. Only Google counts as `listed` there, so a press of any other is a sign-up to the routine
 *    (signInPage: a provider the recipe does not list needs the person's sign_up; Replicate offers GitHub only).
 * The person's `sso_providers` setting narrows both. Never a provider outside SSO_KNOWN. */
export function providersFor(
  recipeSso: readonly string[] | undefined | null,
  policy?: Pick<SigninPolicy, "sso_providers">,
): { providers: string[]; listed: string[] } {
  const known = (xs: readonly string[]) => SSO_KNOWN.filter((p) => xs.includes(p));
  const named = Array.isArray(recipeSso);
  const may = (xs: string[]) => policy?.sso_providers ? xs.filter((p) => policy.sso_providers!.includes(p)) : xs;
  // (an order the recipe gives is kept)
  const providers = named ? recipeSso!.filter((p) => (SSO_KNOWN as readonly string[]).includes(p)) : [...SSO_KNOWN];
  const listed = named ? [...providers] : known(["google"]);
  return { providers: may([...new Set(providers)]), listed: may(listed) };
}

/** Google's own rendered sign-in button: a frame Google Identity Services draws in the site's page. */
export const GSI_BUTTON = 'iframe[src^="https://accounts.google.com/gsi/button"]';

/** In-page (the page's own world), around one provider press: counts the page's window.open calls and how many came
 * back null. `on` wraps window.open, `off` puts the page's own back and returns the counts. Never an argument, an
 * address or anything of the opened window. The extension's signInPopupWatch, for the Playwright runner. */
export function popupWatch(mode: "on" | "off"): { calls: number; blocked: number } | null {
  // deno-lint-ignore no-explicit-any
  const w = window as any;
  if (mode === "on") {
    if (!w.__ksOpenWatch) {
      const orig = w.open;
      const st = { calls: 0, blocked: 0, orig };
      w.open = function (this: unknown, ...args: unknown[]) {
        const r = orig.apply(this, args);
        st.calls++;
        if (!r) st.blocked++;
        return r;
      };
      w.__ksOpenWatch = st;
    }
    return { calls: 0, blocked: 0 };
  }
  const st = w.__ksOpenWatch;
  if (!st) return null;
  const out = { calls: st.calls as number, blocked: st.blocked as number };
  try {
    w.open = st.orig;
  } catch { /* the page froze it */ }
  try {
    delete w.__ksOpenWatch;
  } catch {
    w.__ksOpenWatch = undefined;
  }
  return out;
}

/** In-page, read only: is this a bot-check interstitial that stands in for the page (Cloudflare's "Just a moment...",
 * "Performing security verification")? It goes away by itself in a real browser, or it is a person's; never touched. */
export function securityCheckPage(): boolean {
  const marks = 'script[src*="/cdn-cgi/challenge-platform/"], #challenge-form, #challenge-stage, [id^="cf-chl-"], ' +
    'input[name="cf-turnstile-response"], #cf-wrapper, .cf-browser-verification';
  if (!document.querySelector(marks)) return false;
  const said = `${document.title} ${(document.body?.innerText ?? "").slice(0, 2000)}`;
  return /just a moment|performing security verification|verif(y|ying) (that )?you are (a )?human|checking (if the site connection is secure|your browser)|needs to review the security of your connection/i
    .test(said);
}

/** In-page, read only: the site's own step after the provider that only a person can pass, a phone number or an SMS
 * code to give (WorkOS Radar's "Enter your phone number" at /radar-challenge/send on Anchor Browser, Blaxel's
 * /sms-challenge, 2026-12-19). Such a page shows no sign-in button and holds still, so it used to read as "signed in";
 * the keys page then sent the run round the sign-in again, and it ended "needs-login" with the real reason hidden.
 * A split code group's boxes are often type=tel: they are a code, not a phone number. Nothing is read from a field. */
export function phoneStepPage(): boolean {
  const shown = (e: Element) => e.getClientRects().length > 0;
  if (/(^|[\/_-])(sms|phone)[-_]?(challenge|verif[a-z]*|code)([\/_-]|$)/i.test(location.pathname)) return true;
  const boxes = Array.from(
    document.querySelectorAll("input[type=tel], input[autocomplete^=tel], input[name*=phone i], input[id*=phone i]"),
  ).filter(shown) as HTMLInputElement[];
  // a code split over boxes (maxlength 1, four or more of them) is an emailed code's, never a phone
  const phoneBox = boxes.filter((b) => b.maxLength !== 1).length > 0 &&
    boxes.filter((b) => b.maxLength === 1).length < 4;
  const heads = Array.from(document.querySelectorAll("h1, h2, h3, legend, label, [role=heading]")).filter(shown)
    .map((h) => (h as HTMLElement).innerText.replace(/\s+/g, " ").trim()).filter((t) => t.length <= 120);
  const said = [document.title, ...heads].join(" | ");
  const phoneWords =
    /\b(enter|add|verify|confirm) (your |a )?(phone|mobile)( number)?\b|\b(phone|sms|mobile) (number |code )?verification\b|\bsms (code|challenge)\b|\btext (me|message)\b/i;
  return phoneWords.test(said) || (phoneBox && /\b(phone|mobile|sms)\b/i.test(said));
}

/** In-page, read only: a sign-in page whose only way in is the visitor's email (a link or a code sent to it, or a
 * password): one email field, no provider button anywhere. What the routine calls no-route when the mail route is not
 * open to it (Better Stack: "Send me a magic link"). Nothing is read from a field. */
export function emailOnlyPage(): boolean {
  const shown = (e: Element) => e.getClientRects().length > 0;
  const all = (sel: string) => Array.from(document.querySelectorAll(sel)).filter(shown);
  const email = all(
    "input[type=email], input[name*=email i], input[autocomplete~=email], input[autocomplete~=username]",
  )
    .filter((e) => !e.closest("[role=search], footer, [role=contentinfo]"));
  if (email.length !== 1) return false;
  const name = (e: Element) =>
    (e.getAttribute("aria-label") || (e as HTMLElement).innerText || (e as HTMLInputElement).value ||
      e.querySelector("img[alt]")?.getAttribute("alt") || "").replace(/\s+/g, " ").trim();
  const provider =
    /\b(google|github|microsoft|azure|outlook|apple|gitlab|bitbucket|facebook|linkedin|twitter|slack|okta)\b/i;
  if (
    all("button, a, [role=button], [role=link], input[type=submit], input[type=button]").some((b) =>
      provider.test(name(b)) && name(b).length <= 60
    )
  ) {
    return false;
  }
  return all("button, input[type=submit], [role=button]").some((b) =>
    /\b(magic link|sign[- ]?in link|login link|send (me )?(a |the )?(link|code)|email me|continue with email|sign ?in|log ?in|continue|next)\b/i
      .test(name(b))
  );
}

/** In-page, read only: the names of the visible buttons and links outside the page's footer, each with whether it is a
 * link (at most 80 characters each, at most 200 of them). Kept in memory for `offersProvider`; never logged or posted. */
export function signInControls(): { name: string; link: boolean }[] {
  const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const out: { name: string; link: boolean }[] = [];
  const sel = "button, a, [role=button], [role=link], input[type=submit], input[type=button]";
  for (const e of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
    if (out.length >= 200) break;
    if (!shown(e) || e.closest("footer, [role=contentinfo]")) continue;
    const name = (e.getAttribute("aria-label") || e.innerText || (e as HTMLInputElement).value || "")
      .replace(/\s+/g, " ").trim();
    if (!name || name.length > 80) continue;
    out.push({ name, link: e.tagName === "A" || e.getAttribute("role") === "link" });
  }
  return out;
}

/** In-page, tags at most one control (data-ks-named-ctl), reads no field: the provider button that has no role of its
 * own (an <a> with no href, a div / span / li a script made clickable: io.net's "Google", 2026-12-20), named for a
 * provider by its whole words, aria-label, title, picture alt or svg title ("Google", "Login with Google", alt
 * "Google logo"). Only on the site's sign-in or sign-up page (its address or a heading says so) with no password field
 * shown. The providers in order: the first one the page has such a control for decides; exactly one control for it,
 * else nothing. Outside the page's footer, nav and header; never inside a real control. */
export function tagBareProvider(arg: { providers: string[] }): { n: number; provider: string | null } {
  document.querySelectorAll("[data-ks-named-ctl]").forEach((e) => e.removeAttribute("data-ks-named-ctl"));
  const box = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const shown = (e: Element) =>
    box(e) || (e.tagName === "A" && !e.hasAttribute("href") && Array.from(e.children).some(box));
  const none = { n: 0, provider: null };
  if (Array.from(document.querySelectorAll("input[type=password]")).some(box)) return none;
  const path = location.pathname.toLowerCase();
  const heads = Array.from(document.querySelectorAll("h1, h2, h3, [role=heading]")).filter(box)
    .map((h) => ((h as HTMLElement).innerText || "").toLowerCase());
  const authPage =
    /(^|[\/_-])(log-?in|sign-?in|signin|login|sign-?up|signup|register|auth|join)([\/_-]|$)/.test(path) ||
    heads.some((h) => /\b(log ?in|login|sign ?in|sign ?up|create (an |your )?account|register|welcome back)\b/.test(h));
  if (!authPage) return none;
  const real = "button, a[href], input, select, textarea, [role=button], [role=link]";
  const clean = (s: unknown) =>
    String(s ?? "").replace(/\s+/g, " ").trim()
      .replace(/^[(\[]?(last[ -]used|recently used|previously used|recent)[)\]]?\s*[,:\-|]?\s*/i, "")
      .replace(/\s*[,:\-|]?\s*[(\[]?(last[ -]used|recently used|previously used|recent)[)\]]?$/i, "")
      .replace(/\s+(logo|icon)$/i, "");
  const pointer = (e: Element) => {
    try {
      return getComputedStyle(e).cursor === "pointer" &&
        (!e.parentElement || getComputedStyle(e.parentElement).cursor !== "pointer");
    } catch {
      return false;
    }
  };
  const cands = Array.from(document.querySelectorAll("a:not([href]), [onclick], [tabindex], div, span, li"))
    .filter((e) => {
      if (e.closest("footer, nav, header, [role=contentinfo], [role=navigation], [role=banner]")) return false;
      if (e.matches(real) || e.closest("button, a[href], [role=button], [role=link]")) return false;
      if (e.querySelector(real) || String(e.textContent || "").length > 80) return false;
      if (e.tagName === "A") return shown(e);
      const ti = e.getAttribute("tabindex");
      return box(e) && (e.hasAttribute("onclick") || (ti != null && /^\d+$/.test(ti.trim())) || pointer(e));
    });
  const names = (e: Element) =>
    [
      (e as HTMLElement).innerText,
      e.getAttribute("aria-label"),
      e.getAttribute("title"),
      ...Array.from(e.querySelectorAll("img[alt]")).map((i) => i.getAttribute("alt")),
      ...Array.from(e.querySelectorAll("svg title")).map((t) => t.textContent),
    ].map(clean).filter(Boolean);
  for (const p of arg.providers) {
    if (!/^[a-z]+$/.test(p)) continue;
    const name = p === "microsoft" ? "(microsoft|azure|outlook)" : p;
    const re = new RegExp(
      `^(((((continue|sign ?in|log ?in|login|sign ?up|signup|register) )?(with|using|via)|use) )?${name}( account)?|${name} (log ?in|login|sign ?in|signin|sign ?up|signup))$`,
      "i",
    );
    const hits = cands.filter((e) => names(e).some((t) => re.test(t)));
    const inner = hits.filter((e) => !hits.some((x) => x !== e && e.contains(x)));
    if (!inner.length) continue;
    if (inner.length !== 1) return { n: inner.length, provider: p };
    inner[0].setAttribute("data-ks-named-ctl", "1");
    return { n: 1, provider: p };
  }
  return none;
}

/** Does the page still offer to sign in with one of these providers? A control named for signing in with it ("Continue
 * with Google", "Log in using GitHub", "Google sign in"), or a BUTTON named only for it ("Google"). A link named only
 * "GitHub" is a link to the site's code, and "Connect GitHub" is a signed-in page's own: neither counts. Pure. */
export function offersProvider(
  controls: readonly { name: string; link: boolean }[] | null | undefined,
  providers: readonly string[],
): boolean {
  const ps = providers.filter((p) => /^[a-z]+$/.test(p));
  if (!controls?.length || !ps.length) return false;
  const p = `(${ps.join("|")})`;
  const sign = "(continue|sign ?in|sign ?up|log ?in|login|signin|signup|register)";
  const withIt = new RegExp(
    `\\b${sign} (with|using|via|through) ${p}\\b|\\b${p}( account)? ${sign}\\b|^use ${p}( account)?$`,
    "i",
  );
  const bare = new RegExp(`^${p}$`, "i");
  return controls.some((c) => c.name.length <= 60 && (withIt.test(c.name) || (!c.link && bare.test(c.name))));
}

/** A provider sign-in button's accessible name, with a remembered-provider badge before or after it ("Last used",
 * "Recent", "Recently used", "Previously used"; "Sign in with Google, last used" on Prefect, 2026-12-20). The
 * extension's ssoLabel strips the same badges. */
const SSO_BADGE = "(?:last[ -]used|recently used|previously used|used last time|recent)";
export const SSO_BUTTON_NAME = new RegExp(
  `^((google|github|microsoft) +)?([(\\[]?${SSO_BADGE}[)\\]]?(\\s*[,:\\-\u2013\u2014\u00b7|]\\s*|\\s+))?` +
    `((continue|sign ?in|sign ?up|log ?in) with|use) (google|github|microsoft)` +
    `((\\s*[,:\\-\u2013\u2014\u00b7|]\\s*|\\s+|(?=[(\\[]))[(\\[]?${SSO_BADGE}[)\\]]?\\.?)?$`,
  "i",
);

/** The step that finishes an account a provider just started (Neuralwatt's /auth/oauth/finish): a sign-up page, never
 * a signed-in or login page. The extension's signInPage (finishUrl) reads the same addresses. */
export const FINISH_PATH =
  /(^|\/)(oauth2?|auth|sso|social|sign-?up|register)\/([^?#]*\/)?finish([-_](sign-?up|signup|registration|account))?(\/|$)|(^|\/)(finish|complete)[-_](sign-?up|signup|registration|account)(\/|$)/i;

/** The address a press was made on, origin and path only (no query or fragment): to tell "back where we pressed". */
export function pressAddress(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export interface SigninResult {
  ok: boolean;
  route?: string;
  reason?: string;
  steps: string[];
}

/** What a run did about the account, from its fixed-word sign-in steps (null or no press = a session was already there).
 * A consent screen, the site saying there was no account, or a new account's terms or welcome questions are evidence of
 * a new account. A sign-up page's provider button alone is not: it may just sign in to an account that existed. */
export type AccountOutcome = "signed_up" | "signed_in" | "session" | "unknown";
export function accountOf(steps: readonly string[] | null | undefined): AccountOutcome {
  const s = steps ?? [];
  const any = (re: RegExp) => s.some((x) => re.test(x));
  if (!any(/\/(clicked|native-click|filled)\b|^welcome: /)) return "session";
  if (any(/-> signup-link\/clicked$|-> consent\/clicked$|-> (onboarding|terms)\/clicked$|^welcome: /)) {
    return "signed_up";
  }
  if (any(/signup-link\/clicked \(tried sign-up\)$|sso\/native-click \(sign-up page\)$/)) return "unknown";
  return "signed_in";
}

interface PageWithCtx extends PwPage {
  context(): { pages(): PageWithCtx[] };
  close(): Promise<void>;
  isClosed(): boolean;
}

/** In-page: no button, link or field is on screen, open shadow roots included. Read only. */
export function drawnControls(): number {
  const seen = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  let n = 0;
  const visit = (root: Document | ShadowRoot, depth: number) => {
    for (const e of Array.from(root.querySelectorAll("*"))) {
      if (e.matches("button, a, input:not([type=hidden]), select, textarea, [role=button], [role=link]") && seen(e)) {
        n++;
      }
      const sr = (e as HTMLElement).shadowRoot;
      if (sr && depth < 6) visit(sr, depth + 1);
    }
  };
  visit(document, 0);
  return n;
}

/** True only when the page answered and says it has drawn nothing to press or fill. No answer = not known = false. */
export async function nothingDrawn(page: unknown): Promise<boolean> {
  // deno-lint-ignore no-explicit-any
  const n = await (page as any).evaluate(drawnControls).catch(() => null);
  return n === 0;
}

/** profile: the Chrome profile's own Google account email (the chooser entry that may be pressed). */
export async function signInSSO(
  page: PageWithCtx,
  plan: Pick<PwPlan, "domains" | "keysPage" | "startUrl" | "loginPatterns">,
  fns: SigninFns,
  o: {
    profile: string;
    providers?: string[];
    /** the providers the recipe itself names (providersFor): a press of any other needs sign_up. Default: all of `providers` */
    listed?: string[];
    policy?: SigninPolicy;
    /** this run already pressed the provider (a second look after the site sent it to its terms page) */
    signup?: boolean;
    /** this run already went to the site's sign-up page once: it does not go again */
    signupDone?: boolean;
    /** looks at the page before the routine may press anything on it (terms_record.ts); read-only */
    observe?: (page: unknown) => Promise<void>;
    /** the recipe names an emailed code / sign-in link route (signIn.emailCode) and its sender; readers per setting */
    mail?: SigninMail;
    /** the recipe lists no provider (signIn.sso: []): the email route is the sign-in, not a fallback */
    emailRoute?: boolean;
  },
): Promise<SigninResult> {
  const policy = o.policy ?? DENY_POLICY;
  const providers = o.providers?.length ? o.providers : ["google"];
  const steps: string[] = [];
  const tried = {
    sso: false,
    newAccount: 0,
    signupLink: o.signupDone === true,
    onboard: 0,
    autofill: false,
    email: false,
    code: false,
    link: false,
    terms: 0,
    provUrl: null as string | null,
    provSame: 0,
  };
  let cur = page;
  let code: string | null = null; // an emailed code, memory only, typed once
  const runStart = Date.now(); // mail from before this run is never ours: the floor for every read
  let sentAt = runStart; // when this run last pressed the site's send-code / send-link button (taken before the press)
  let codeReads = 0; // an emailed code is read once per run
  // the mail route is open only with a named sender and a reader whose own setting is on; else the routine is the SSO one
  const mailOk = !!o.mail && !!o.mail.from?.trim() && SENDER_OK.test(o.mail.from.trim()) &&
    ((!!o.mail.code && policy.email_codes === true) || (!!o.mail.link && policy.magic_links === true));
  let nativeTried = false;
  let setupTried = false;
  let looks = 0; // a login widget a script draws is not there yet on the first look
  let drawWait = 0; // looks at a page that has drawn no control yet (their own cap)
  let door = false; // the site's own "Sign in" control, pressed at most once
  let slow = 0; // a site can take seconds to send the browser to the provider after the press
  let landed = { url: "", looks: 0 };
  let blank = 0; // a provider's page draws its account list seconds after it opens
  let leaving = 0; // after its Continue is pressed, a consent page sits without the button until it redirects
  let route: string | undefined;
  // Where this run pressed the site's provider button (origin + path). Back on that very address with the provider still
  // offered, the press did not sign us in (the provider's popup or redirect came back and the site stayed on its sign-in
  // screen): that is never "signed in", which only sent the run round the same sign-in again (Anchor Browser and Blaxel,
  // 2026-12-19: Google twice, then needs-login). After the usual wait the routine judges the page (sso-no-effect).
  let pressedAt = "";
  let orgPressed = false; // a setup page's one "Create organization", pressed at most once
  let termsAt = { url: "", n: 0 }; // a terms step that does not take is not pressed over and over (Novita, 29 times)
  // The provider's account row, pressed and still there: Google acts only on real input on some pages, and the press
  // was made 28 times over five minutes before the run ended "too-many-steps" (GitBook, 2026-12-19). As in the
  // extension's loop: looked at again a few times, never pressed twice at one address, three presses a run at most.
  const chooser = { url: "", waits: 0, presses: 0 };
  // a sign-up this run may have started (its provider press, or the site's own sign-up link), as in the extension's loop:
  // the site's terms box on the page after it is ticked only then, and still only with sign_up and accept_terms
  let signup = o.signup === true;
  // A look that pressed nothing and saw what the look before it saw (a page still loading, a redirect on its way) does
  // not use up one of the 30 steps: a slow Mac takes many such looks. They have a cap of their own, so the run still ends.
  let seen = "", idle = 0;
  const look = (sig: string): boolean => {
    const same = sig === seen && idle < 60;
    seen = sig;
    if (same) idle++;
    return same;
  };
  // Pages that were open before this run pressed a provider button (and the mail readers' own tabs): never a provider
  // popup. A page that appears after the press and shows a provider's sign-in is the popup the press opened.
  const known = new Set<unknown>(page.context().pages());
  const learn = () => {
    for (const p of page.context().pages()) known.add(p);
  };
  const popupOf = (): PageWithCtx | null =>
    page.context().pages().find((p) =>
      p !== page && !p.isClosed() && !known.has(p) && fns.signInWhere(p.url(), plan.domains) === "provider"
    ) ?? null;
  let popupBlocked = false; // the page's own window.open answered null at our press (Chrome's popup blocker)
  let gsiTried = false; // Google's own rendered button (a frame), pressed at most once
  for (let n = 0; n < 30; n++) {
    await cur.waitForTimeout(n ? 1500 : 300).catch(() => {}); // a provider popup closes itself mid-wait
    if (cur.isClosed()) {
      cur = page; // the provider's popup closed: the site's own tab decides
      await cur.waitForTimeout(1500);
    }
    // The popup a provider press opened may show the provider only seconds later (it opens blank, or on the site's own
    // redirect page, and a slow computer takes its time): it used to be looked for once, 2.5 s after the press, and a
    // late one was never followed, so the run ended "sso-no-effect" with Google waiting in its window. Now every look.
    if (cur === page && tried.sso) {
      const pop = popupOf();
      if (pop) cur = pop;
    }
    const url = cur.url();
    if (fns.signInPasskeyPage(url)) return { ok: false, reason: "passkey", steps };
    const where = fns.signInWhere(url, plan.domains);
    // a sign-up's "finish creating your account" step is the routine's to fill (name fields), not a signed-in page
    // so is a terms step the sign-up lands on (Logfire's /auth/accept-tos): holding still there is not being signed in
    // and a "please provide the following details" step after the provider press (New Relic's B2C page)
    // and the step that finishes an account the provider started (Neuralwatt's /auth/oauth/finish, 2026-12-20)
    const unfinished = /\/(sign-?up|sign-?in\/create|create)\/continue(\/|$)|(^|\/)accept[-_]?(tos|terms)(\/|$)/i.test(
      new URL(url).pathname,
    ) || FINISH_PATH.test(new URL(url).pathname) || (signup && where === "site" &&
      // deno-lint-ignore no-explicit-any
      await (cur as any).evaluate(
          "/\\bplease (provide|confirm) the following (details|information)\\b/i.test(document.body?.innerText || '')",
        ).catch(() => false) === true);
    // Some keys pages draw a signed-out version of themselves (Spider: sample keys, SIGN IN and REGISTER, no provider
    // button). While the site still offers to sign us in and nothing has been pressed for it, this is not signed in:
    // press that control once, and leave the rest to the routine.
    let signedOutHere = false, pressedNow = false;
    if ((route || looks > 0) && !tried.provUrl && cur === page && where === "site" && policy.sign_in) {
      // deno-lint-ignore no-explicit-any
      const c = cur as any;
      const name = /^(sign|log) ?in$/i;
      const btn = c.getByRole?.("button", { name }).or(c.getByRole("link", { name }));
      const n = btn ? await btn.count().catch(() => 0) : 0;
      for (let i = 0; i < Math.min(n, 4) && !signedOutHere; i++) {
        if (!await btn.nth(i).isVisible().catch(() => false)) continue;
        signedOutHere = true;
        if (door || route) break; // pressed already, or the provider button was: wait for where that leads
        // This runs before the routine's stop lines, so it has its own: nothing is pressed on a page with a password field
        // or a CAPTCHA, and never a form's submit (it could send a password Chrome filled in). No answer = not pressed.
        const safe = await btn.nth(i).evaluate((el: Element) => {
          const shown = (e: Element) => e.getClientRects().length > 0;
          if (Array.from(document.querySelectorAll("input[type=password]")).some(shown)) return false;
          const captcha =
            'iframe[src*="captcha" i], iframe[src*="challenges.cloudflare.com"], iframe[title*="captcha" i], ' +
            ".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]";
          if (document.querySelector(captcha)) return false;
          if (/verify (that )?you('re| are) (a )?human|i'm not a robot/i.test(document.body.innerText)) return false;
          const b = el.closest("button, input") as HTMLButtonElement | HTMLInputElement | null;
          const form = b?.form;
          if (
            b && form && ["submit", "image"].includes(b.type) &&
            Array.from(form.elements).some((x) => x !== b && x.matches("input, select, textarea"))
          ) return false;
          return true;
        }).catch(() => false);
        if (!safe) break;
        door = pressedNow = true;
        await btn.nth(i).click({ timeout: 5000 }).catch(() => {});
        steps.push(`${where} -> sign-in-control/clicked`);
        looks = 1;
      }
      if (pressedNow) continue;
    }
    // a new account's setup page (/onboarding, /organizations/new) holds still too, and is not signed in: the routine and
    // the welcome answers get it
    const inSetup = signup && where === "site" && setupPath(url);
    if (
      cur === page && where === "site" && (route || looks > 0) && !signedOutHere && !unfinished && !inSetup &&
      !atLogin(url, plan as PwPlan) && !loginPath(url, plan)
    ) {
      // Back on the site is not yet signed in: a callback page (Clerk's /sso-callback) sets the session first. The keys
      // page itself ends it; any other address must hold still for a few looks. Nothing is pressed meanwhile.
      // Some sites draw their login on the keys address itself (LangSmith): the address alone proves nothing while a
      // "Sign up with Google" button is still on the page.
      // a logo's alt text can lead the name ("Google Sign in with Google", Hunter); a "Last used" / "Recent" badge can
      // lead or follow it, set off by a comma, dash, colon or brackets (SSO_BUTTON_NAME)
      // deno-lint-ignore no-explicit-any
      const loginShown = await (cur as any).getByRole?.("button", { name: SSO_BUTTON_NAME })
        .first().isVisible().catch(() => false);
      // back on the address of our own provider press, and the page still offers that sign-in by any wording
      const backHere = !!pressedAt && pressAddress(url) === pressedAt && (loginShown || offersProvider(
        // deno-lint-ignore no-explicit-any
        await (cur as any).evaluate(signInControls).catch(() => null),
        providers,
      ));
      const onKeys = !loginShown && !backHere && !!plan.keysPage &&
        url.split(/[?#]/)[0] === plan.keysPage.split(/[?#]/)[0];
      // a phone number or an SMS code asked for after the provider (WorkOS Radar): the person's, said as what it is, at
      // once. Never "signed in", and the run is not sent round the sign-in again.
      // deno-lint-ignore no-explicit-any
      if (!onKeys && await (cur as any).evaluate(phoneStepPage).catch(() => false) === true) {
        steps.push(`${where} -> ${route ?? "sso"}/stopped (phone)`);
        return { ok: false, route: route ?? "sso", reason: "phone", steps };
      }
      landed = landed.url === url ? { url, looks: landed.looks + 1 } : { url, looks: 0 };
      if (onKeys || (!loginShown && !backHere && landed.looks >= 6)) {
        const u = new URL(url);
        steps.push(`signed in at ${u.hostname}${u.pathname}`);
        return { ok: true, route: route ?? "session", steps };
      }
      // the same wait as a landing (about 9 s), then the routine looks at it: no second press of the same button (tried.sso)
      if (!(backHere && landed.looks >= 6)) {
        if (look(`landed ${url}`)) n--;
        continue;
      }
    }
    if (!where) return { ok: false, reason: "off-domain", steps };
    const provider = where === "provider" ? fns.signInProvider(url) : null;
    if (chooser.url && chooser.url !== url) chooser.url = ""; // the press took us somewhere: a later visit is a new one
    if (where === "provider" && chooser.url === url) {
      if (chooser.waits < 6) {
        chooser.waits++; // nothing is pressed, only looked at again (about 9 s): the provider may still be leaving
        n--;
        continue;
      }
      steps.push(`provider${provider ? ":" + provider : ""} -> chooser/stopped (chooser-no-effect)`);
      return { ok: false, route: route ?? "chooser", reason: "chooser-no-effect", steps };
    }
    await o.observe?.(cur);
    const arg = {
      where,
      provider,
      profile: o.profile,
      providers,
      listed: o.listed ?? providers,
      domains: plan.domains,
      signup,
      code: where === "site" ? code : null, // a code is typed only into the site's own page
      tried: { ...tried },
      only: mailOk && o.emailRoute ? "auto" : "sso",
      emailCode: mailOk ? { from: o.mail!.from.trim(), ...(o.mail!.since ? { since: o.mail!.since } : {}) } : false,
      discover: false,
      trustedAt: false,
      // each mail route is open only if its own reader is there: the routine can't start the other one
      policy: {
        ...policy,
        email_codes: policy.email_codes === true && mailOk && !!o.mail?.code,
        magic_links: policy.magic_links === true && mailOk && !!o.mail?.link,
      },
    };
    // deno-lint-ignore no-explicit-any
    // a page that is navigating (the provider redirect) rejects the script: look again a few times before giving up
    let r: any = null;
    const before = Date.now(); // taken before any press: the send button's mail can't be older than this
    // a call that carries a code runs once: a page that dies mid-call is never given the code a second time
    // Around a look that may press the site's provider button: count the page's own window.open calls and how many came
    // back null (never an argument or an address; the page's window.open is put back right after).
    const watchOpen = where === "site" && !tried.sso && cur === page;
    // deno-lint-ignore no-explicit-any
    if (watchOpen) await (cur as any).evaluate(`(${popupWatch.toString()})("on")`).catch(() => null);
    for (let k = 0; k < (arg.code ? 1 : 4) && !r; k++) {
      if (k) await cur.waitForTimeout(1500).catch(() => {});
      r = await (cur as any).evaluate(`(${fns.signInPage.toString()})(${JSON.stringify(arg)})`).catch(() => null);
    }
    if (watchOpen) {
      if (r?.route === "sso" && r.outcome === "clicked") await cur.waitForTimeout(400).catch(() => {});
      // deno-lint-ignore no-explicit-any
      const w: any = await (cur as any).evaluate(`(${popupWatch.toString()})("off")`).catch(() => null);
      if (r?.route === "sso" && r.outcome === "clicked" && w && w.blocked > 0) popupBlocked = true;
    }
    code = null; // the one typing is over, whatever came back
    arg.code = null;
    // the provider's popup closed itself between our looks (Fish Audio, 2026-12-28: Google's consent, then the GSI popup
    // closed while its page was read, so every look failed and the run ended "page-error" with the account made): the
    // site's own tab decides, as at the top of the loop. Only a popup: the site's own tab failing is still page-error.
    if (!r && cur !== page && cur.isClosed()) {
      steps.push("provider popup closed");
      cur = page;
      continue;
    }
    if (!r) return { ok: false, reason: "page-error", steps };
    if (r.outcome === "clicked" || r.outcome === "filled") seen = "";
    else if (look(`${url} ${r.route}/${r.outcome}/${r.reason ?? ""}`)) n--;
    steps.push(
      `${where}${provider ? ":" + provider : ""} -> ${r.route}/${r.outcome}${r.reason ? " (" + r.reason + ")" : ""}`,
    );
    // A new account dropped on the site's welcome questions: often not a gate (Postman). Open the keys page once before
    // calling it the human's; nothing on the questions is answered or pressed.
    if (
      r.outcome === "stopped" && where === "site" && !setupTried && plan.keysPage && r.reason !== "captcha" &&
      (setupPath(url) || /(^|\/)survey(\/|$)/i.test(new URL(url).pathname))
    ) {
      if (
        inSetup && !orgPressed && policy.sign_up && ["signup-form", "no-route", "no-submit"].includes(r.reason ?? "") &&
        await pressPrefilledSetup(cur)
      ) {
        orgPressed = true;
        steps.push(`${where} -> onboarding/clicked`);
        await cur.waitForTimeout(2500).catch(() => {});
        continue;
      }
      setupTried = true;
      steps.push(`${where} -> setup/try-keys-page`);
      // deno-lint-ignore no-explicit-any
      await (cur as any).goto(plan.keysPage).catch(() => {});
      route = route ?? "session";
      continue;
    }
    // Still on a setup page after the routine and the keys page's address: what is left is the welcome answers' (skip,
    // continue) or the person's. Said as "setup at", never as "signed in at".
    if (
      r.outcome === "stopped" && inSetup && setupTried &&
      ["signup-form", "no-route", "no-submit", "sso-no-effect", "password-empty"].includes(r.reason ?? "")
    ) {
      if (
        !orgPressed && policy.sign_up && ["signup-form", "no-route", "no-submit"].includes(r.reason ?? "") &&
        await pressPrefilledSetup(cur)
      ) {
        orgPressed = true;
        steps.push(`${where} -> onboarding/clicked`);
        await cur.waitForTimeout(2500).catch(() => {});
        continue;
      }
      const u = new URL(url);
      steps.push(`setup at ${u.hostname}${u.pathname}`);
      return { ok: true, route: route ?? "session", steps };
    }
    // Right after the provider press, a login page that also has a password form reads as "password-empty": the press
    // has not taken us anywhere yet (Token Harbor). It is the same case as a press with no effect so far.
    const noEffect = r.outcome === "stopped" && where === "site" &&
      (r.reason === "sso-no-effect" || (r.reason === "password-empty" && tried.sso));
    // The routine found no route on the site's own page after its waits: only the last-resort nameOf tier may still press.
    const noRouteDone = r.outcome === "stopped" && where === "site" && r.reason === "no-route" && looks >= 5;
    // a window our press opened is there but does not show the provider yet: the press DID work. No second press (the
    // real click below would open a second window); it is looked at again, and followed once it shows the provider.
    const opening = cur === page && tried.sso &&
      page.context().pages().some((p) => p !== page && !p.isClosed() && !known.has(p));
    if ((noEffect || noRouteDone) && !nativeTried && !opening) {
      // The site ignored the in-page press (it wants a real click). One real click, only when exactly ONE button on the
      // site's own sign-in page is named for a provider we may use ("Continue with Google"); nothing else is clicked.
      nativeTried = noEffect;
      // deno-lint-ignore no-explicit-any
      const c = cur as any;
      // An <a> with no href has no role at all (Auth0 Lock's "Continue with Google", on Zilliz): it is the button too,
      // but only when its whole text is the provider's button words. An <a href> stays a link and is not pressed here.
      // the providers in order: the first one the page has a button for is the one (Google before GitHub), so a page with
      // two providers' buttons still has ONE candidate; a provider the recipe does not list needs sign_up, as in the routine
      const mayPress = (p: string) => (o.listed ?? providers).includes(p) || policy.sign_up === true;
      const locOf = (p: string) =>
        c.getByRole("button", { name: new RegExp(`\\b(${p})\\b`, "i") }).or(
          c.locator("a:not([href])", {
            hasText: new RegExp(`^\\s*((continue|sign ?in|log ?in|sign ?up) with )(${p})\\s*$`, "i"),
          }),
        ).filter({ visible: true });
      let loc = locOf(providers.join("|"));
      for (const p of providers.length > 1 ? providers : []) {
        if ((await locOf(p).count().catch(() => 0)) > 0) {
          loc = mayPress(p) ? locOf(p) : c.locator("ks-none");
          break;
        }
      }
      // Last resort, only when nothing above matched: an icon-only provider button (Clerk's Google: an <img alt>, an svg
      // title, an href like /auth/google) is named by nameOf. Exactly one, and no visible text of its own unless that text
      // says sign-in; otherwise nothing is pressed.
      const none = (await loc.count().catch(() => 0)) === 0 &&
        (await tagNamed(cur as PwPage, {
            scope: null,
            re: new RegExp(`\\b(${providers.filter(mayPress).join("|") || "ks-none"})\\b`, "i"),
            iconOnly: true,
            ctl: /\b(continue|sign ?in|log ?in|sign ?up|auth)\b/i,
          })) === 1;
      // Last of all: a provider control with no role (an <a> with no href, a clickable div) named for the provider by
      // its bare name, aria-label or picture, on a sign-in or sign-up page with no password form (io.net's "Google",
      // 2026-12-20). The first provider it finds decides; one the person may not use is never pressed.
      let bare = false;
      // (sign_in always; sign_up too on a sign-up address, as for Google's own rendered button below)
      const signupAt = /(^|[\/_.-])(sign-?up|register|join)([\/_.?-]|$)/i.test(new URL(url).pathname);
      if (
        !none && policy.sign_in === true && (!signupAt || policy.sign_up === true) &&
        (await loc.count().catch(() => 0)) === 0
      ) {
        // deno-lint-ignore no-explicit-any
        const t: any = await (cur as any).evaluate(tagBareProvider, { providers }).catch(() => null);
        bare = !!t && t.n === 1 && !!t.provider && mayPress(t.provider);
      }
      if (none || bare) nativeTried = true;
      const pick = none || bare ? c.locator("[data-ks-named-ctl]") : loc;
      if (none || bare || (noEffect && (await loc.count().catch(() => 0)) === 1)) {
        await pick.first().click({ timeout: 5000 }).catch(() => {});
        // On the site's own sign-up page the real click makes an account: say so, as the signup-link step would have
        const onSignup = /(^|[\/_.-])(sign-?up|register|join)([\/_.?-]|$)/i.test(new URL(url).pathname);
        steps.push(`${where} -> sso/native-click${onSignup ? " (sign-up page)" : ""}`);
        tried.sso = signup = true;
        if (cur === page) pressedAt = pressAddress(url);
        await cur.waitForTimeout(2500).catch(() => {});
        const pop = popupOf();
        if (pop) cur = pop;
        continue;
      }
    }
    if (noEffect && slow < 8) {
      slow++; // pressed already (Clerk shows a spinner and redirects later): look again, about 12 s
      continue;
    }
    if (r.outcome === "stopped" && r.reason === "provider-unknown" && where === "provider" && blank < 6) {
      blank++; // nothing is pressed on a page the routine doesn't recognise, only looked at again (about 9 s)
      continue;
    }
    if (
      r.outcome === "stopped" && r.reason === "no-accept-button" && where === "provider" &&
      steps.some((x) => /-> consent\/clicked$/.test(x)) && leaving < 8
    ) {
      leaving++; // nothing is pressed, only looked at again (about 12 s)
      continue;
    }
    if (r.outcome === "stopped" && r.reason === "no-route" && where === "site" && looks < 5) {
      looks++; // the site's own page, no button yet: a Clerk or SPA login draws late; look again (about 8 s in all)
      continue;
    }
    if (r.outcome === "stopped" && r.reason === "no-route" && where === "site" && cur === page) {
      // Google's own rendered button ("Sign in with Google", Google Identity Services): it is a frame from
      // accounts.google.com, so the page has no control of its own to find and a press in the page does nothing. The
      // frame IS the site's Google button: one real click on it, once, by the same rules as the site's own button (Google
      // among the providers, sign_in, and sign_up on a sign-up page or when the recipe does not list Google). Exactly one
      // such frame, shown; nothing inside the frame is read. What it opens (a popup, the chooser) is the routine's.
      if (!gsiTried && !tried.sso && providers.includes("google") && policy.sign_in === true) {
        // deno-lint-ignore no-explicit-any
        const g = (cur as any).locator(GSI_BUTTON).filter({ visible: true });
        if ((await g.count().catch(() => 0)) === 1) {
          const onSignup = /(^|[\/_.-])(sign-?up|register|join)([\/_.?-]|$)/i.test(new URL(url).pathname);
          if ((onSignup || !(o.listed ?? providers).includes("google")) && policy.sign_up !== true) {
            steps.push("site -> sso/stopped (policy)");
            return { ok: false, route: "sso", reason: "policy", steps };
          }
          const box = await g.first().boundingBox().catch(() => null);
          if (box && box.width >= 20 && box.height >= 20) {
            gsiTried = true;
            await g.first().click({ timeout: 5000 }).catch(() => {});
            steps.push(`site -> sso/native-click${onSignup ? " (sign-up page)" : ""}`);
            tried.sso = signup = true;
            pressedAt = pressAddress(url);
            route = route ?? "sso";
            await cur.waitForTimeout(2500).catch(() => {});
            continue;
          }
        }
      }
    }
    // Still nothing to press, and the page has drawn NO control at all (Weaviate's Descope sign-in widget took over 10 s
    // on a first visit, 2026-12-18): that is a page still loading, not a page without a route. Looked at again, nothing
    // pressed, for about 25 s more; a page that has drawn anything ends the wait.
    if (
      r.outcome === "stopped" && r.reason === "no-route" && where === "site" && drawWait < 16 && await nothingDrawn(cur)
    ) {
      drawWait++;
      n--;
      continue;
    }
    // A login page with an email and password form draws its provider buttons a moment after the form (ElevenLabs), and
    // shows the form until the provider redirect starts: the password stop waits like the two above. Nothing is pressed.
    if (r.outcome === "stopped" && /^password-(empty|signup)$/.test(r.reason ?? "") && where === "site") {
      if (!tried.sso && looks < 5) {
        looks++;
        continue;
      }
      if (tried.sso && slow < 8) {
        slow++;
        continue;
      }
    }
    // Signing in did not get us in (after the waits above): with sign_up, the site's own sign-up page gets one try.
    if (
      r.outcome === "stopped" && where === "site" && !tried.signupLink && policy.sign_in && policy.sign_up &&
      /^(password-empty|password-signup|sso-no-effect|no-route|no-link)$/.test(r.reason ?? "")
    ) {
      // deno-lint-ignore no-explicit-any
      const f: any = await (cur as any).evaluate(
        `(${fns.signInPage.toString()})(${JSON.stringify({ ...arg, signupFallback: true })})`,
      ).catch(() => null);
      if (f?.route === "signup-link" && f.outcome === "clicked") {
        steps.push(`${where} -> signup-link/clicked (tried sign-up)`);
        tried.signupLink = true;
        tried.sso = false;
        pressedAt = "";
        signup = true;
        slow = 0;
        looks = 1;
        nativeTried = false;
        await cur.waitForTimeout(2500).catch(() => {});
        continue;
      }
    }
    if (r.outcome === "stopped" && r.reason === "no-route" && where === "site") {
      // deno-lint-ignore no-explicit-any
      const ask = (f: () => boolean) => (cur as any).evaluate(f).then((x: unknown) => x === true, () => false);
      // A bot-check page stands where the sign-in page will be (Cloudflare's "Just a moment..."): it passes by itself in a
      // real browser. Looked at again for about 25 s more, nothing pressed; still there, it is a person's and is said so.
      if (await ask(securityCheckPage)) {
        if (drawWait < 16) {
          drawWait++;
          n--;
          continue;
        }
        steps.push("site -> none/stopped (captcha)");
        return { ok: false, route: "none", reason: "captcha", steps };
      }
      // The page's only way in is the visitor's email (a link, a code, a password) and the mail route is not open to this
      // run: say which (a setting, or no sender named in the recipe), not "no route".
      // Only on the site's sign-in or sign-up address and before any provider press of this run: a new account's own
      // "confirm your email" step after the provider stays what it was (the welcome answers and the reach loop get it).
      const signInAddress = atLogin(url, plan as PwPlan) || loginPath(url, plan) ||
        /(^|[\/_.-])(sign-?up|register|join)([\/_.?-]|$)/i.test(new URL(url).pathname);
      const pressedProvider = steps.some((x) => /sso\/(clicked|native-click)|^provider/.test(x));
      if (!mailOk && !pressedProvider && signInAddress && await ask(emailOnlyPage)) {
        const why = o.mail?.from?.trim() ? "policy" : "email-code-unconfigured";
        steps.push(`site -> email-code/stopped (${why})`);
        return { ok: false, route: "email-code", reason: why, steps };
      }
    }
    // our press called the page's window.open and Chrome answered null, and nothing came of the real click either: said
    // as what it is (the helper's next step for it names the person's sso_popups setting)
    if (r.outcome === "stopped" && r.reason === "sso-no-effect" && where === "site" && popupBlocked) {
      steps.push("site -> sso/stopped (popup-blocked)");
      return { ok: false, route: "sso", reason: "popup-blocked", steps };
    }
    if (r.outcome === "stopped") return { ok: false, route: r.route, reason: r.reason ?? "stopped", steps };
    // the send button (a code or a link): mail before this press is not ours
    if ((r.route === "email-code" || r.route === "magic-link") && r.outcome === "clicked") sentAt = before;
    // the sign-up dialog's send button (signInPage signupLayer) stays on the page with the email in its box: pressed once
    if (r.route === "email-code" && r.outcome === "clicked" && r.layer === true) tried.email = true;
    if (r.route === "email-code" && r.outcome === "filled") tried.code = true;
    if (r.outcome === "need-code" || r.outcome === "need-link") {
      const link = r.outcome === "need-link";
      const read = link ? o.mail?.link : o.mail?.code;
      // the routine already stopped at "policy" when the setting is off; no reader (setting off, no sender) = the person's
      if (!read || !o.mail || !mailOk || !(link ? policy.magic_links === true : policy.email_codes === true)) {
        return { ok: false, route: r.route, reason: r.outcome, steps };
      }
      // never wait for mail behind a CAPTCHA: the code isn't sent until the person solves it
      if (await captchaShown(cur)) return { ok: false, route: r.route, reason: "captcha", steps };
      const q = { from: o.mail.from.trim(), since: o.mail.since, after: sentAt };
      if (link) {
        if (tried.link) return { ok: false, route: r.route, reason: "link-rejected", steps };
        const m = await o.mail.link!(q).catch(() => ({ reason: "page-error" } as { url?: string; reason?: string }));
        learn();
        if (!m.url) {
          const why = safeReason(m.reason);
          steps.push(`mail -> magic-link/stopped (${why})`);
          return { ok: false, route: r.route, reason: why, steps };
        }
        // the link is opened only when it is https and on the recipe's own domains: judged before any navigation
        let linkUrl: URL | null = null;
        try {
          const u = new URL(m.url);
          if (
            u.protocol === "https:" && !u.username && !u.password && fns.signInWhere(u.href, plan.domains) === "site"
          ) {
            linkUrl = u;
          }
        } catch { /* not a URL */ }
        if (!linkUrl) {
          steps.push("mail -> magic-link/stopped (link-off-domain)");
          return { ok: false, route: r.route, reason: "link-off-domain", steps };
        }
        tried.link = true;
        route = route ?? "magic-link";
        // the one link goes into this run's own tab; every hop of the navigation must be https and on the recipe's domains
        const hopOk = (u: string) => {
          try {
            return new URL(u).protocol === "https:" && fns.signInWhere(u, plan.domains) === "site";
          } catch {
            return false;
          }
        };
        let blocked = false;
        // deno-lint-ignore no-explicit-any
        const pg = page as any;
        const guardHop = async (route: any) => {
          const req = route.request();
          if (req.isNavigationRequest?.() && req.frame?.() === pg.mainFrame?.() && !hopOk(req.url())) {
            blocked = true;
            return await route.abort().catch(() => {});
          }
          return await (route.fallback ? route.fallback() : route.continue()).catch(() => {});
        };
        await pg.route?.("**/*", guardHop);
        await page.goto(linkUrl.href, { waitUntil: "domcontentloaded" }).catch(() => {});
        cur = page;
        // the token is in the address until the site has taken it: nothing reads or logs the address before it is gone
        const raw = (x: string) => x.replace(/^[?#]/, "").split(/[&=;]/).filter(Boolean);
        const secrets = new Set<string>();
        for (const x of [...linkUrl.searchParams.values(), ...raw(linkUrl.search), ...raw(linkUrl.hash)]) {
          if (x.length >= 4) {
            secrets.add(x);
            secrets.add(encodeURIComponent(x));
          }
        }
        // a long path segment is a token too (a short one is a page name)
        for (const x of linkUrl.pathname.split("/")) if (x.length >= 16) secrets.add(x);
        const token = (u: string) => {
          let dec = u;
          try {
            dec = decodeURIComponent(u);
          } catch { /* keep raw */ }
          return u === linkUrl!.href || [...secrets].some((x) => u.includes(x) || dec.includes(x));
        };
        let landed2: string | null = null;
        for (let k = 0; k < 30 && !landed2 && !blocked; k++) {
          await page.waitForTimeout(500);
          const u2 = page.url();
          if (hopOk(u2) && !token(u2)) landed2 = "site";
        }
        await Promise.resolve(pg.unroute?.("**/*", guardHop)).catch(() => {});
        if (!landed2) {
          steps.push("mail -> magic-link/stopped (off-domain)");
          return { ok: false, route: r.route, reason: "off-domain", steps };
        }
        steps.push("mail -> magic-link/clicked");
        slow = 0;
        continue;
      }
      if (tried.code || codeReads > 0) return { ok: false, route: r.route, reason: "code-rejected", steps };
      codeReads++;
      const c = await o.mail.code!(q).catch(() => null);
      learn();
      if (!c || !/^[A-Za-z0-9]{4,10}$/.test(c)) {
        steps.push("mail -> email-code/stopped (no-code)");
        return { ok: false, route: r.route, reason: "no-code", steps };
      }
      code = c;
      continue; // the routine types it on the next look
    }
    route = route ?? r.route;
    if (r.route === "sso") tried.sso = signup = true;
    if (r.route === "sso" && r.outcome === "clicked" && where === "site" && cur === page) pressedAt = pressAddress(url);
    if (r.newAccount === true) tried.newAccount++;
    // as in the extension's loop: the site said this provider account has no account yet and its own sign-up link was
    // followed, so the sign-up page's provider button gets its one press (signInPage checked sign_up)
    if (r.route === "signup-link" && r.outcome === "clicked") {
      tried.signupLink = true;
      tried.sso = false;
      pressedAt = "";
      signup = true;
      slow = 0;
      nativeTried = false;
    }
    // signInPage's own limits on first-time pages and terms ticks count on these
    if (r.route === "onboarding" && r.outcome === "clicked") tried.onboard++;
    if (r.route === "terms" && (r.combined || r.finish)) tried.terms++;
    if (r.route === "terms" && r.outcome === "clicked") {
      termsAt = termsAt.url === url ? { url, n: termsAt.n + 1 } : { url, n: 1 };
      if (termsAt.n > 4) return { ok: false, route: "terms", reason: "needs-gesture", steps };
    }
    if (where === "provider" && r.route === "chooser" && r.outcome === "clicked") {
      if (++chooser.presses > 3) {
        steps.push(`provider${provider ? ":" + provider : ""} -> chooser/stopped (chooser-no-effect)`);
        return { ok: false, route: "chooser", reason: "chooser-no-effect", steps };
      }
      chooser.url = url;
      chooser.waits = 0;
    }
    if (where === "provider") {
      if (tried.provUrl === url) tried.provSame++;
      else {
        tried.provUrl = url;
        tried.provSame = 0;
      }
    }
    if (r.outcome === "clicked") {
      // a provider press may open the provider in a popup; follow it until it closes
      await cur.waitForTimeout(2500).catch(() => {});
      if (cur === page) {
        const pop = popupOf();
        if (pop) cur = pop;
      }
    }
  }
  return { ok: false, reason: "too-many-steps", steps };
}

/** Read-only: does the page say the terms must be accepted? (words only; nothing is pressed or kept) */
export async function termsTextShown(page: PwPage): Promise<boolean> {
  // deno-lint-ignore no-explicit-any
  return await (page as any).evaluate(() =>
    /\b(you (must|need to) (accept|agree to)|(accept|review) (our|the) (updated |new |latest )?terms)\b/i.test(
      document.body?.innerText ?? "",
    )
  ).catch(() => false) === true;
}

/** A terms gate drawn over the product itself, with no sign-in page in between (Luma: "Review our terms to continue" on
 * the keys page of a new account). One look by the extension's own routine and at most its terms route: nothing else
 * that routine knows is allowed (no provider press, no code). `signup`: this run pressed the provider; without it only
 * what the routine takes for changed terms is accepted. Both still need the policy. True = its button was pressed. */
export async function acceptTermsGate(
  page: PwPage,
  domains: string[],
  fns: SigninFns,
  o: { profile: string; policy?: SigninPolicy; signup: boolean },
): Promise<boolean> {
  const policy = o.policy ?? DENY_POLICY;
  if (!policy.accept_terms || fns.signInWhere(page.url(), domains) !== "site") return false;
  const arg = {
    where: "site",
    provider: null,
    profile: o.profile,
    providers: [],
    listed: [],
    domains,
    signup: o.signup,
    code: null,
    tried: { sso: true, onboard: 99, signupLink: true },
    only: "sso",
    emailCode: false,
    discover: false,
    trustedAt: false,
    policy,
  };
  // A gate can take more than one look: its box is ticked by the first and its button, live only then, pressed by the next
  // (AssemblyAI's "Complete your signup"). All on the page as it is: a reload between the two loses the tick.
  // A first look can come too early: a passing overlay, a dialog still fading in (Railway, 2026-12-18). While the page says
  // the terms are demanded, a look that pressed nothing is made again, a few times, 700 ms apart.
  let pressed = false;
  for (let n = 0, miss = 0; n < 3;) {
    if (fns.signInWhere(page.url(), domains) !== "site") break;
    // deno-lint-ignore no-explicit-any
    const r: any = await (page as any).evaluate(`(${fns.signInPage.toString()})(${JSON.stringify(arg)})`).catch(() =>
      null
    );
    if (r?.route === "terms" && r.outcome === "clicked") {
      n++;
      pressed = true;
      await page.waitForTimeout(2500);
      continue;
    }
    if (pressed || miss++ >= 3 || r?.reason === "policy" || !(await termsTextShown(page))) break;
    await page.waitForTimeout(700);
  }
  return pressed;
}

/** A sign-up's "I am 18 or over" box on the site's own first-time page, which no sign-in page leads to (ElevenLabs).
 * Looks with the extension's own routine and goes on only if its first answer is that attestation; then it lets the
 * routine press the first-time page's Continue. `signup`: this run pressed the provider. Returns the steps, in the
 * sign-in routine's fixed words; [] = nothing was touched. */
export async function ageGateSteps(
  page: PwPage,
  domains: string[],
  fns: SigninFns,
  o: { profile: string; policy?: SigninPolicy; signup: boolean },
): Promise<string[]> {
  const policy = o.policy ?? DENY_POLICY;
  const steps: string[] = [];
  if (!policy.sign_up || !policy.accept_terms) return steps;
  for (let n = 0; n < 4; n++) {
    if (fns.signInWhere(page.url(), domains) !== "site") break;
    const arg = {
      where: "site",
      provider: null,
      profile: o.profile,
      providers: [],
      listed: [],
      domains,
      signup: o.signup,
      code: null,
      tried: { sso: true, onboard: n, signupLink: true },
      only: "sso",
      emailCode: false,
      discover: false,
      trustedAt: false,
      policy,
    };
    // deno-lint-ignore no-explicit-any
    const r: any = await (page as any).evaluate(`(${fns.signInPage.toString()})(${JSON.stringify(arg)})`).catch(() =>
      null
    );
    if (r?.outcome !== "clicked") break;
    if (r.age) steps.push("site -> terms/clicked (age 18+)");
    else if (steps.length && r.route === "onboarding") steps.push("site -> onboarding/clicked");
    // the terms boxes beside the age box, and the button that finishes both (a drawn box takes a second look)
    else if (steps.length && r.route === "terms") steps.push("site -> terms/clicked");
    else break;
    await page.waitForTimeout(2500);
  }
  return steps;
}

/** A new account's "create your organization" page on which the site has already filled in everything and left nothing
 * to answer (Logfire: organization, first project and the free plan as text, one submit). True = that one button was
 * pressed. Any field, tick box or choice on the page, any price or card, any second submit: nothing is pressed. */
export async function pressPrefilledSetup(page: PwPage): Promise<boolean> {
  return await page.evaluate(() => {
    const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
    const asks = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        "input, select, textarea, [contenteditable=true], [role=radio], [role=checkbox], [role=combobox], [role=switch], [role=option]",
      ),
    ).filter((e) => e.type !== "hidden" && shown(e));
    if (asks.length) return false;
    const text = (document.body?.innerText ?? "").replace(/\s+/g, " ");
    if (
      /[$€£]\s?0*[1-9]|[1-9]\d*\s?(USD|EUR|GBP)\b|\b(trial|upgrade|subscribe|phone|checkout|payment method)\b/i.test(
        text,
      )
    ) {
      return false;
    }
    if (/\bcard\b/i.test(text.replace(/\bno (credit )?card (is )?required\b/gi, ""))) return false;
    if (
      document.querySelector(
        'iframe[src*="stripe" i], iframe[src*="captcha" i], iframe[src*="challenges.cloudflare.com"]',
      )
    ) {
      return false;
    }
    const submits = Array.from(document.querySelectorAll<HTMLButtonElement>("button[type=submit], button:not([type])"))
      .filter((b) => shown(b) && !b.disabled && !!b.form);
    if (submits.length !== 1) return false;
    if (!/^create (organi[sz]ation|workspace)$/i.test(submits[0].innerText.replace(/\s+/g, " ").trim())) return false;
    submits[0].click();
    return true;
  }).catch(() => false) === true;
}

interface FinishLook {
  found: boolean;
  stop?: "policy" | "age-statement" | "signup-form" | "no-submit";
  /** the next required box still unticked, tagged data-ks-finish */
  next?: "terms" | "age";
}

/** One look at a new account's last step, told by its one "Complete signup" button (Upstage's /term). A box can be in the
 * page twice (the drawn one, and a native input labelled "* <same words>"): the two are one box, ticked when either says
 * so, so the second is never pressed and the answer never toggled back off. Ticks nothing itself: it tags the next
 * required box that is still off, or the button once none is. "Accept all" and marketing boxes are never tagged. */
function finishLook(
  a: { signUp: boolean; terms: boolean; age: boolean; provider?: boolean; finishPath?: string },
): FinishLook {
  const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  document.querySelectorAll("[data-ks-finish]").forEach((e) => e.removeAttribute("data-ks-finish"));
  const buttons = (re: RegExp) =>
    Array.from(document.querySelectorAll<HTMLElement>("button, input[type=submit], [role=button]")).filter((b) =>
      shown(b) && !b.closest("footer, nav, header") && re.test(norm(b.innerText || (b as HTMLInputElement).value || ""))
    );
  const go = buttons(/^complete (your )?(sign ?up|registration)$/i);
  const SEL = "input[type=checkbox], [role=checkbox]";
  const all = Array.from(document.querySelectorAll<HTMLElement>(SEL));
  if (Array.from(document.querySelectorAll("input[type=password]")).some(shown)) return { found: false };
  // A provider sign-up's finish step worded otherwise (Neuralwatt's /auth/oauth/finish, 2026-12-20: "Finish creating
  // your account", a "Create account" button, "By continuing you agree to the Terms of service and Privacy policy", an
  // unticked marketing box): only after this run's own provider press made a sign-up, on a page that says it is one (its
  // address or a heading). The press makes the account and accepts the terms: sign_up + accept_terms. No box is ticked
  // (the marketing box stays off); a terms, age or required box, an empty field or a choice is not this page's branch,
  // and a field asking for a phone, birth date, address or payment stops.
  if (!go.length && a.provider) {
    const heads = Array.from(document.querySelectorAll<HTMLElement>("h1, h2, h3, [role=heading]")).filter(shown)
      .map((h) => norm(h.innerText).toLowerCase());
    const saysSignup = (!!a.finishPath && new RegExp(a.finishPath, "i").test(location.pathname)) ||
      heads.some((h) =>
        /\b(finish (creating|setting up) (your|the) account|finish (signing up|sign ?up)|create (an |your )?account|complete (your )?(sign ?up|registration|account))\b/
          .test(h)
      );
    const said = norm(document.body?.innerText ?? "");
    const agree =
      /\bby (continuing|clicking|signing up|creating (an |your )?account|proceeding|selecting|pressing|tapping)\b[^.]{0,80}\b(agree|accept|consent)\b[^.]{0,120}\b(terms|privacy (policy|notice|statement)|user agreement|eula)\b/i
        .test(said);
    const wide = buttons(
      /^(create (my |an |your )?(new )?account|finish( (sign ?up|signing up|creating (my |your )?account|registration))?)$/i,
    );
    if (!saysSignup || !agree || wide.length !== 1) return { found: false };
    const boxWords = (b: HTMLElement) =>
      norm(
        (b as HTMLInputElement).labels?.[0]?.innerText || b.closest("label")?.innerText ||
          b.getAttribute("aria-label") ||
          b.parentElement?.innerText || "",
      ).toLowerCase();
    const off = (b: HTMLElement) =>
      (b as HTMLInputElement).checked !== true && b.getAttribute("aria-checked") !== "true";
    const ourBox = all.filter(shown).some((b) =>
      /\b(terms|privacy (policy|notice|statement)|user agreement|eula|18 or (over|older)|at least 18)\b/.test(
        boxWords(b),
      )
    );
    const reqBox = all.filter(shown).some((b) =>
      off(b) && (b.hasAttribute("required") || b.getAttribute("aria-required") === "true")
    );
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>("input, select, textarea")).filter((e) =>
      shown(e) && !/^(hidden|submit|button|image|reset|checkbox)$/i.test(e.type)
    );
    const words = (e: HTMLInputElement) =>
      `${e.name} ${e.id} ${e.placeholder ?? ""} ${e.getAttribute("aria-label") ?? ""} ${
        e.getAttribute("autocomplete") ?? ""
      } ${e.labels?.[0]?.innerText ?? ""}`.toLowerCase();
    const hard = fields.some((e) =>
      /^(tel|date|month)$/i.test(e.type) ||
      /\b(phone|mobile|birth|dob|bday|street|address|postal|zip|card|cvc|cvv|expir|tax id|ssn|passport)/.test(words(e))
    );
    if (hard) return { found: true, stop: "signup-form" };
    const choice = fields.some((e) => e.type === "radio") ||
      Array.from(document.querySelectorAll("[role=radio], [role=combobox], [role=radiogroup]")).some(shown);
    const empty = fields.some((e) => e.type !== "radio" && !e.readOnly && !e.disabled && !String(e.value ?? "").trim());
    if (ourBox || reqBox || choice || empty) return { found: false };
    if (!a.signUp || !a.terms) return { found: true, stop: "policy" };
    const b0 = wide[0];
    if ((b0 as HTMLButtonElement).disabled || b0.getAttribute("aria-disabled") === "true") {
      return { found: true, stop: "no-submit" };
    }
    b0.setAttribute("data-ks-finish", "go");
    return { found: true };
  }
  if (go.length !== 1) return { found: false };
  if (!all.length) {
    // No box at all: the page says the press itself is the agreement ("By clicking the 'Complete sign up' button, you
    // will create a Soniox account and agree to Soniox's terms and conditions", 2026-12-18). Only that sentence, about
    // that button, on a page with nothing to fill in; then the same two settings and the one press.
    const said = norm(document.body?.innerText ?? "");
    const clickwrap =
      /\bby (clicking|pressing|selecting|tapping)\b[^.]{0,60}\bcomplete (your )?(sign ?up|registration)\b[^.]{0,160}\bagree\b[^.]{0,80}\b(terms|privacy)\b/i
        .test(said);
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>("input, select, textarea")).some((e) =>
      shown(e) && !/hidden|submit|button/.test(e.type)
    );
    if (!clickwrap || fields) return { found: false };
    if (!a.signUp || !a.terms) return { found: true, stop: "policy" };
    const b0 = go[0];
    if ((b0 as HTMLButtonElement).disabled || b0.getAttribute("aria-disabled") === "true") {
      return { found: true, stop: "no-submit" };
    }
    b0.setAttribute("data-ks-finish", "go");
    return { found: true };
  }
  if (!a.signUp || !a.terms) return { found: true, stop: "policy" };
  const wordsOf = (b: HTMLElement) => {
    const i = b as HTMLInputElement;
    const by = (b.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) =>
      id ? document.getElementById(id)?.innerText ?? "" : ""
    ).join(" ");
    let t = norm(i.labels?.[0]?.innerText || b.closest("label")?.innerText || b.getAttribute("aria-label") || by);
    // a drawn checkbox: its words are in the nearest box that holds no other drawn one
    for (let p = b.parentElement, up = 0; !t && p && up < 3; p = p.parentElement, up++) {
      if (p.querySelectorAll(SEL).length > 1) break;
      t = norm(p.innerText);
    }
    return t;
  };
  const key = (t: string) => t.toLowerCase().replace(/^[*\s]+|[*.\s]+$|\(required\)/g, "").trim();
  const boxes = new Map<string, { els: HTMLElement[]; required: boolean }>();
  for (const b of all) {
    const w = wordsOf(b);
    const g = boxes.get(key(w)) ?? { els: [], required: false };
    g.els.push(b);
    g.required ||= b.hasAttribute("required") || b.getAttribute("aria-required") === "true" ||
      /^\*|\*$|\(required\)/i.test(w);
    boxes.set(key(w), g);
  }
  const AGE =
    /\b(18 or (over|older|above)|at least 18|18 years( old| of age)? or (over|older|above)|over (the age of )?18)\b/;
  const TERMS = /\b(terms|privacy (policy|notice|statement)|user agreement|eula)\b/;
  const NEVER =
    /\b(newsletters?|marketing|promotions?|promotional|offers?|news|updates|tips|communications?|partners?|third[- ]part(y|ies)|surveys?|sms|subscribe|share|e-?mails?|receive|under 18|parent|guardian)\b/;
  const ours: { els: HTMLElement[]; kind: "terms" | "age" }[] = [];
  for (const [w, g] of boxes) {
    const age = AGE.test(w) && /^(i am|i'm|i (hereby )?(confirm|certify))\b/.test(w);
    const terms = TERMS.test(w) && /\b(i (agree|accept|have read)|agree to)\b/.test(w);
    if (!NEVER.test(w) && (age || terms)) ours.push({ els: g.els, kind: age ? "age" : "terms" });
    else if (g.required && !/^(accept|agree to|select) all$/.test(w)) return { found: true, stop: "signup-form" };
  }
  if (!ours.some((g) => g.kind === "terms")) return { found: true, stop: "signup-form" };
  const birth = Array.from(document.querySelectorAll<HTMLInputElement>("input, select")).some((e) =>
    shown(e) &&
    (e.type === "date" || /birth|\bdob\b|bday/i.test(`${e.name} ${e.id} ${e.placeholder} ${e.labels?.[0]?.innerText}`))
  );
  const empty = Array.from(document.querySelectorAll<HTMLInputElement>("input, select, textarea")).some((e) =>
    shown(e) && !/checkbox|radio|hidden|submit|button/.test(e.type) &&
    (e.required || e.getAttribute("aria-required") === "true") && !e.value.trim()
  );
  if (birth || empty) return { found: true, stop: "signup-form" };
  if (!a.age && (ours.some((g) => g.kind === "age") || /\b18 (years|or (over|older))/i.test(document.body.innerText))) {
    return { found: true, stop: "age-statement" };
  }
  const on = (e: HTMLElement) => (e as HTMLInputElement).checked === true || e.getAttribute("aria-checked") === "true";
  const off = ours.find((g) => !g.els.some(on));
  if (off) {
    const el = off.els.find((e) => !e.matches("input") && shown(e)) ?? off.els.find(shown) ?? off.els[0];
    el.setAttribute("data-ks-finish", "box");
    return { found: true, next: off.kind };
  }
  const b = go[0];
  if ((b as HTMLButtonElement).disabled || b.getAttribute("aria-disabled") === "true") {
    return { found: true, stop: "no-submit" };
  }
  b.setAttribute("data-ks-finish", "go");
  return { found: true };
}

/** pages whose "Complete signup" this process pressed, by the address it was pressed on: never pressed there again */
const finishPressed = new WeakMap<object, string>();

export type FinishResult =
  | { found: false }
  | { found: true; steps: string[]; stop?: NonNullable<FinishLook["stop"]> | "needs-gesture" };

/** A sign-up's last step with separate terms and age boxes and a "Complete signup" button: with sign_up and accept_terms
 * (and, for the age box, the age statement in the person's consent) each required box is ticked once and the button is
 * pressed once. `found: false` = not such a page, nothing was touched. */
export async function finishTermsPage(
  page: PwPage,
  domains: string[],
  fns: Pick<SigninFns, "signInWhere">,
  policy: SigninPolicy = DENY_POLICY,
  o: { providerSignup?: boolean } = {},
): Promise<FinishResult> {
  // deno-lint-ignore no-explicit-any
  const p = page as any;
  const steps: string[] = [];
  const arg = {
    signUp: policy.sign_up,
    terms: policy.accept_terms,
    age: policy.age_confirmed === true,
    // a "Create account" / "Finish" finish step counts only after this run's own provider press made a sign-up
    provider: o.providerSignup === true,
    finishPath: FINISH_PATH.source,
  };
  const clicked = new Set<string>();
  for (let n = 0; n < 8; n++) {
    if (fns.signInWhere(page.url(), domains) !== "site") break;
    const r: FinishLook = await p.evaluate(finishLook, arg).catch(() => ({ found: false }));
    if (!r.found) return steps.length ? { found: true, steps, stop: "needs-gesture" } : { found: false };
    // the button can stay disabled for a moment after the last tick
    if (r.stop === "no-submit" && !clicked.has("wait")) {
      clicked.add("wait");
      await page.waitForTimeout(1500);
      continue;
    }
    if (r.stop) return { found: true, steps, stop: r.stop };
    if (!r.next) {
      // once: whatever the page does with it, this is not pressed again, by this look or a later one
      if (finishPressed.get(p) === page.url()) return { found: true, steps, stop: "needs-gesture" };
      finishPressed.set(p, page.url());
      const ok = await p.locator('[data-ks-finish="go"]').click({ timeout: 5000 }).then(() => true, () => false);
      if (!ok) return { found: true, steps, stop: "needs-gesture" };
      if (!steps.includes("site -> terms/clicked")) steps.push("site -> terms/clicked");
      await page.waitForTimeout(4000);
      return { found: true, steps };
    }
    const tag = p.locator('[data-ks-finish="box"]');
    const id = `${r.next} ${await tag.evaluate((e: Element) =>
      Array.from(document.querySelectorAll("input[type=checkbox], [role=checkbox]")).indexOf(e)
    ).catch(() => -1)}`;
    if (clicked.has(id)) return { found: true, steps, stop: "needs-gesture" }; // the tick did not hold
    clicked.add(id);
    // a box with no size of its own gets the script's click
    if (await tag.isVisible().catch(() => false)) await tag.click({ timeout: 3000 }).catch(() => {});
    else await tag.evaluate((e: HTMLElement) => e.click()).catch(() => {});
    steps.push(r.next === "age" ? "site -> terms/clicked (age 18+)" : "site -> terms/clicked");
    await page.waitForTimeout(600);
  }
  return { found: true, steps, stop: "needs-gesture" };
}

export { SENDER_OK };

/** A mail reader's stop reason as fixed words only: nothing of a message or an address ever reaches a step or a result. */
const REASONS = new Set([
  "no-email",
  "wrong-sender",
  "message-stale",
  "no-link",
  "links-several",
  "link-not-https",
  "link-off-domain",
  "gmail-signed-out",
  "no-sender",
  "wrong-account",
  "no-start",
  "page-error",
]);
export function safeReason(r: unknown): string {
  return typeof r === "string" && REASONS.has(r) ? r : "no-link";
}
