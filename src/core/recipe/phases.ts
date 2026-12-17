// A recipe written in phases (recipes/phases/<site>.json): sign up, sign in, onboarding, create the key, revoke the key,
// delete the account. It is the source; recipes/<site>.json (what the engines run) is compiled from it, as v2/ is from v1:
//   onboarding + create -> steps (onboarding steps become `optional`), signIn -> signIn, revoke -> revoke.
// signUp and deleteAccount compile to nothing: they are for whoever builds or retests the recipe. deleteAccount in
// particular never reaches a shipped recipe, the feed or a user's browser.
import { isObj, isStr, lintV1, type Obj, strings } from "./lint_v1.ts";
import { urlOn } from "../pyurl.ts";

const PHASES = ["signUp", "signIn", "onboarding", "create", "revoke", "deleteAccount"];
const REQUIRED = ["signUp", "onboarding", "create", "deleteAccount"];
const SIGNUP_KEYS = new Set(["screens", "note", "terms"]);
const DELETE_STATUS = ["not-mapped", "mapped", "tested", "not-offered"];
const DELETE_KEYS = new Set(["status", "url", "steps", "run", "note"]);

/** What a new account agrees to when it signs up (phases.signUp.terms), as seen on a real sign-up. `keystand terms`. */
export interface SignUpTerms {
  seen: string;
  /** read off the site's public sign-up page, signed out, rather than watched during a sign-up */
  from?: "page";
  google: string[];
  agreements: { text: string; links: string[] }[];
  boxes: { question: string; tickedByDefault: boolean; required: boolean; links: string[] }[];
  /** whether the sign-up asked for a card or a phone number; a missing key is unknown, never "not asked" */
  asked?: { card?: boolean; phone?: boolean };
}

function askedFrom(x: unknown): SignUpTerms["asked"] {
  if (!isObj(x)) return undefined;
  const a: NonNullable<SignUpTerms["asked"]> = {};
  for (const k of ["card", "phone"] as const) if (typeof x[k] === "boolean") a[k] = x[k] as boolean;
  return Object.keys(a).length ? a : undefined;
}

/** The terms in a recording's summary (tools/muse/asks.ts), or null when it saw none: that is "unknown", never "nothing". */
export function termsFrom(asks: Obj, seen: string): SignUpTerms | null {
  const text = (t: unknown) =>
    String(t ?? "").replace(/[^\s@]+@[^\s@]+/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
  const links = (l: unknown) =>
    (Array.isArray(l) ? l : []).flatMap((x) => {
      try {
        const u = new URL(String(x));
        return u.protocol === "https:" ? [u.origin + u.pathname] : [];
      } catch {
        return [];
      }
    });
  const t: SignUpTerms = {
    seen,
    google: (asks.google ?? []).map(String),
    agreements: (asks.agreements ?? []).map((a: Obj) => ({ text: text(a.text), links: links(a.links) })),
    boxes: (asks.boxes ?? []).map((b: Obj) => ({
      question: text(b.question),
      tickedByDefault: !!b.tickedByDefault,
      required: !!b.required,
      links: links(b.links),
    })),
  };
  const asked = askedFrom(asks.asked);
  if (asked) t.asked = asked;
  return t.google.length || t.agreements.length || t.boxes.length || asked ? t : null;
}

/** Terms read back from a file or the feed, re-made field by field (text capped, links https only); null if unusable. */
export function parseTerms(x: unknown, from?: "page"): SignUpTerms | null {
  if (!isObj(x) || !isStr(x.seen) || !/^\d{4}-\d{2}-\d{2}$/.test(x.seen)) return null;
  const list = (v: unknown) => Array.isArray(v) ? v.slice(0, 20) : [];
  const t = termsFrom({
    google: list(x.google).map((g: unknown) => String(g).slice(0, 200)),
    agreements: list(x.agreements).filter(isObj),
    boxes: list(x.boxes).filter(isObj),
    asked: x.asked,
  }, x.seen);
  return t && (from ?? x.from) === "page" ? { ...t, from: "page" } : t;
}

function termsProblem(t: unknown): string | null {
  if (!isObj(t) || !isStr(t.seen) || !/^\d{4}-\d{2}-\d{2}$/.test(t.seen)) {
    return "needs `seen`, the date it was watched";
  }
  const link = (l: unknown) => Array.isArray(l) && l.every((x) => isStr(x) && x.startsWith("https://"));
  if (!Array.isArray(t.google) || !t.google.every(isStr)) return "google: the scopes, as a list";
  if (!Array.isArray(t.agreements) || !t.agreements.every((a) => isObj(a) && isStr(a.text) && link(a.links))) {
    return "agreements: [{text, links}]";
  }
  if (
    !Array.isArray(t.boxes) ||
    !t.boxes.every((b) =>
      isObj(b) && isStr(b.question) && typeof b.tickedByDefault === "boolean" && typeof b.required === "boolean" &&
      link(b.links)
    )
  ) return "boxes: [{question, tickedByDefault, required, links}]";
  if (
    "asked" in t &&
    (!isObj(t.asked) ||
      !Object.entries(t.asked).every(([k, v]) => (k === "card" || k === "phone") && typeof v === "boolean"))
  ) return "asked: {card?: boolean, phone?: boolean}";
  return null;
}

/** The flat v1 recipe for a phased one. Keys come out in a stable order: the head, steps, then signIn and revoke. */
export function compilePhases(p: Obj): Obj {
  const { phases, ...head } = p;
  const ph = phases as Obj;
  const onboarding = (ph.onboarding as Obj[]).map((s) => ({ ...s, optional: true }));
  return {
    ...head,
    steps: [...onboarding, ...(ph.create as Obj[])],
    ...(ph.signIn ? { signIn: ph.signIn } : {}),
    ...(ph.revoke ? { revoke: ph.revoke } : {}),
  };
}

/** A flat recipe split into phases, to start converting one. Its leading optional steps are the onboarding. */
export function splitPhases(r: Obj): Obj {
  const { steps, signIn, revoke, ...head } = r;
  const all = steps as Obj[];
  let n = 0;
  while (n < all.length && all[n].optional === true) n++;
  return {
    ...head,
    phases: {
      signUp: { screens: [] },
      ...(signIn ? { signIn } : {}),
      onboarding: all.slice(0, n).map(({ optional: _, ...s }) => s),
      create: all.slice(n),
      ...(revoke ? { revoke } : {}),
      deleteAccount: { status: "not-mapped" },
    },
  };
}

/** What is wrong with a phased recipe, its compiled form's own lint errors included. */
export function lintPhases(p: unknown, site: string | null = null): string[] {
  if (!isObj(p) || !isObj(p.phases)) return ["not an object with `phases`"];
  const E: string[] = [], ph = p.phases as Obj;
  for (const k of ["steps", "signIn", "revoke"]) if (k in p) E.push(`${k}: belongs inside phases`);
  for (const k of Object.keys(ph)) if (!PHASES.includes(k)) E.push(`phases.${k}: unknown phase`);
  for (const k of REQUIRED) if (!(k in ph)) E.push(`phases.${k}: missing`);
  const su = ph.signUp;
  if (
    !isObj(su) || !Object.keys(su).every((k) => SIGNUP_KEYS.has(k)) || !Array.isArray(su.screens) ||
    !su.screens.every((s) => isStr(s) && s.length > 0 && s.length <= 300)
  ) E.push("phases.signUp: must be {screens: [one line per screen a new account sees], terms?, note?}");
  if (isObj(su) && "terms" in su) {
    const why = termsProblem(su.terms);
    if (why) E.push(`phases.signUp.terms: ${why}`);
  }
  for (const k of ["onboarding", "create"]) {
    if (!Array.isArray(ph[k]) || !(ph[k] as unknown[]).every(isObj)) E.push(`phases.${k}: must be a list of steps`);
  }
  if (Array.isArray(ph.onboarding)) {
    ph.onboarding.forEach((s: unknown, i: number) => {
      if (!isObj(s)) return;
      if (!isStr(s.note) || !s.note) E.push(`phases.onboarding[${i}].note: say which screen this is for`);
      if ("optional" in s) E.push(`phases.onboarding[${i}].optional: leave it out, onboarding steps always are`);
    });
  }
  const d = ph.deleteAccount;
  if (!isObj(d) || !DELETE_STATUS.includes(d.status) || !Object.keys(d).every((k) => DELETE_KEYS.has(k))) {
    E.push(`phases.deleteAccount: must be {status: ${DELETE_STATUS.join(" | ")}, url?, steps?, note?}`);
  } else if (d.status === "mapped" || d.status === "tested") {
    if (!isStr(d.url) || !urlOn(d.url, Array.isArray(p.domains) ? p.domains : [])) {
      E.push("phases.deleteAccount.url: an https page on the recipe's domains");
    }
    if (!Array.isArray(d.steps) || !d.steps.length || !d.steps.every((s) => isStr(s) && s.length <= 300)) {
      E.push("phases.deleteAccount.steps: one line per click, in order");
    }
    // `run`: the same steps a machine can press (tools/pw_delete.ts); never compiled into a shipped recipe
    if (d.run !== undefined) {
      const ok = Array.isArray(d.run) && d.run.length > 0 &&
        d.run.every((x) =>
          isObj(x) && (x.do === "click" || x.do === "fill") && isStr(x.text) && x.text.length > 0 &&
          x.text.length <= 100 &&
          (x.role === undefined || isStr(x.role)) && (x.do === "fill" ? isStr(x.value) : x.value === undefined)
        );
      if (!ok) E.push("phases.deleteAccount.run: a list of {do: click|fill, role?, text, value? (fill only)}");
    }
  } else if (d.status === "not-offered" && !isStr(d.note)) {
    E.push("phases.deleteAccount.note: say where you looked");
  }
  for (const [where, s] of strings(ph.signUp, "phases.signUp")) {
    if (/[^\s@]+@(?!example\.)[^\s@]+\.[a-z]{2,}/i.test(s)) E.push(`${where}: no real email addresses`);
  }
  if (E.length) return E;
  return lintV1(compilePhases(p), site)[0];
}
