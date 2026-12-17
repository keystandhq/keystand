import { MULTI_TENANT } from "../core/pyurl.ts";
// Drive on sign-in pages and `keystand signin` (docs/agent-sign-in.md "Driving sign-in pages"). The extension runs
// the get job's policy-gated sign-in routine (extension/signin.js, background.js trySignIn) on the session's tab with
// the policy the helper computes for the pulling profile; these helpers shape what goes back to the agent: fixed
// event lines re-validated here (never page text) and, on a sign-in page, what the policy allows and what to run.
import type { Obj } from "../core/recipe/lint_v1.ts";
import { codeSender, history, signinSteps } from "../core/signin.ts";
import * as P from "../core/policy.ts";

export const SIGNIN_FILLS = ["{email}", "{code}"];
export const SIGNIN_DRIVE_ROUTES = ["auto", "sso", "email", "autofill"];
/** an emailed-code sender: an address or a domain (the recipe's signIn.emailCode.from) */
export const SENDER_RE = /^(?:[A-Za-z0-9._%+-]{1,64}@)?[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+$/;

/** The recipe's own sender: a fragment of the From line ("godaddy"), an address or a domain, 1-120 characters (what the
 *  recipe lint allows; a recipe is signed or reviewed). A caller's --email-from stays SENDER_RE and the site's domains. */
export const RECIPE_SENDER_RE = /^[A-Za-z0-9@._%+-]{1,120}$/;

/** The recipe's signIn, reduced to what the extension reads (sso list, emailCode {from, since}); else null. */
export function signInOf(x: unknown): Obj | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const o = x as Obj, out: Obj = {};
  if (Array.isArray(o.sso)) {
    out.sso = o.sso.filter((p: unknown) => typeof p === "string" && (P.PROVIDERS as readonly string[]).includes(p));
  }
  const ec = o.emailCode;
  if (ec && typeof ec === "object" && typeof ec.from === "string" && RECIPE_SENDER_RE.test(ec.from)) {
    out.emailCode = { from: ec.from.toLowerCase(), ...(Number.isInteger(ec.since) ? { since: ec.since } : {}) };
  }
  return Object.keys(out).length ? out : null;
}

/** The extension's `signin` answer -> {status, route, events: ["signin: sso ok", ...]} (fixed kinds only). */
export function signinResult(d: unknown, s: { site: string; domains: string[] }): Obj {
  const x = d && typeof d === "object" ? d as Obj : {};
  const events = [...signinSteps(x.events), ...history(x.events, s.site, s.domains).map(([k, det]) => `${k}: ${det}`)];
  const status = x.status === "ok" ? "ok" : "stopped";
  // the emailed code's sender, found by the run itself (no sender named): a domain, for the recipe's
  // signIn.emailCode.from (learn writes it)
  const sender = codeSender(x.events);
  if (sender) events.push(`sender: ${sender}`);
  const out: Obj = { status, route: SIGNIN_DRIVE_ROUTES.includes(x.route) ? x.route : "auto", events };
  if (sender) out.sender = sender;
  if (status === "ok" && !events.length) out.note = "not on a sign-in page: nothing to do";
  if (typeof x.note === "string" && x.note) out.note = x.note; // the extension's own note (e.g. Gmail reader counts)
  if (x.tab && typeof x.tab === "object") out.tab = x.tab; // already tabBlock()-validated (fixed fields only)
  const held = Array.isArray(x.events) && x.events.some((e: unknown) => (e as Obj)?.event === "send-held");
  if (held) out.held = "send not pressed again: a CAPTCHA came up after this site's last send-code press";
  const captcha = events.some((e) => /^signin: [a-z-]+ stopped \(captcha\)$/.test(e));
  const why = noCodeWhy(x.events);
  if (why) out.why = why;
  out.next = status === "ok"
    ? "keystand snapshot (back on the site)"
    : captcha
    ? "the page shows a CAPTCHA (only the human solves those, and nothing was pressed after it appeared): the human " +
      "solves it in the tab, then keystand signin again (it won't press send again; it waits for the code that press " +
      "asked for), then keystand snapshot"
    : events.includes("signin: sso stopped (popup-blocked)")
    ? "the site opens its sign-in in a popup window, and Chrome blocks a popup that a scripted press opens: the human " +
      "presses the provider button (keystand signin then takes over the open popup and picks the account), or turns " +
      "on keystand settings set sso_popups on at a terminal (pop-ups allowed for the site for that one press), then " +
      "keystand signin again, then keystand snapshot"
    : "the human finishes signing in (or changes a setting at a terminal: keystand settings), then keystand snapshot";
  const gmailOut = events.some((e) => /gmail-signed-out/.test(String(e)));
  if (gmailOut) {
    out.next =
      "Gmail is signed out in this browser: the Gmail tab is open in front of you - sign in as the profile's account, then keystand signin again (it won't press send again)";
  }
  return out;
}

/** A `no-code` stop's facts (extension/signin.js signInWaitFacts) as one sentence; reasons only from those facts. */
export function noCodeWhy(evs: unknown): string | null {
  if (!Array.isArray(evs)) return null;
  const ev = evs.slice(0, 20).find((e) =>
    e && typeof e === "object" && (e as Obj).event === "signin" && (e as Obj).reason === "no-code"
  ) as Obj | undefined;
  const w = ev && ev.wait && typeof ev.wait === "object" ? ev.wait as Obj : null;
  if (!w) return null;
  const parts: string[] = [];
  parts.push(
    w.pressed === true ? "this run pressed the site's send-code button" : "this run didn't press a send-code button",
  );
  if (w.captcha === "not-seen") parts.push("no CAPTCHA was seen on the page after the press");
  const secs = Number.isInteger(w.seconds) && w.seconds >= 0 && w.seconds <= 3600 ? w.seconds : null;
  if (w.mail === "none") {
    parts.push(`no message naming the site arrived${secs != null ? ` in the ${secs} s the mailbox was watched` : ""}`);
  } else if (w.mail === "no-code-in-message") parts.push("a message naming the site arrived but showed no usable code");
  else if (w.mail === "not-searched") parts.push("the mailbox wasn't searched (nothing to search by)");
  return parts.join("; ");
}

const POLICY_KEYS: string[] = [...P.BOOLS, "sso_providers"];

/** A drive answer on a sign-in page: the extension's fixed message, the policy view, the next command. */
export function loginAnswer(d: Obj, learning: boolean): Obj {
  const out: Obj = { status: "login" };
  for (const k of ["where", "page", "need", "stop", "provider"]) if (typeof d[k] === "string") out[k] = d[k];
  out.message = typeof d.message === "string" ? d.message.slice(0, 600) : "The tab is on a sign-in page.";
  if (d.policy && typeof d.policy === "object") {
    const pol: Obj = {};
    for (const k of POLICY_KEYS) if (k in d.policy) pol[k] = d.policy[k];
    out.policy = pol;
  }
  out.next = typeof d.next === "string" ? d.next : null;
  if (learning) {
    out.learn = "sign-in isn't recorded into the recipe (the engine signs in at run time): run `keystand signin`" +
      " (or let the human sign in), then snapshot; recording continues on the site's pages";
  }
  return out;
}

/** The part of a host that names its owner, roughly: the last two labels, or three under a two-part suffix (co.uk). */
function baseDomain(host: string): string {
  const l = host.toLowerCase().replace(/\.$/, "").split(".");
  const two = l.length > 2 && l[l.length - 1].length === 2 &&
    /^(co|com|net|org|gov|ac|edu|ne|or|go|gob|gouv|me|ltd|plc|id|in|sch|nom|res|gen|biz|info)$/
      .test(l[l.length - 2]);
  return l.slice(two ? -3 : -2).join(".");
}

/** May a caller name this sender for a session on these domains? Only mail from the site itself. A recipe may name
 *  another sender (it is signed or reviewed); a caller, which may be a steered agent, may not. */
export function senderFitsSite(sender: string, domains: unknown): boolean {
  // on a shared platform the neighbours are other people: no caller-named sender at all
  const given = Array.isArray(domains) ? domains.map(String) : [];
  if (given.some((d) => MULTI_TENANT.some((r) => d === r || d.endsWith("." + r)))) return false;
  if (!SENDER_RE.test(sender) || !Array.isArray(domains)) return false;
  const base = baseDomain(sender.slice(sender.indexOf("@") + 1));
  return domains.some((d) => typeof d === "string" && baseDomain(d) === base);
}
