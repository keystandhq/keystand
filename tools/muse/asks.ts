// What a site asked of the person signing up, summed up from a Muse recording: the part we can show a user beforehand.

export interface OauthAsk {
  kind: "oauth";
  provider: "google";
  to: string;
  scopes: string[];
}

/** The scopes a site asks Google for, from the sign-in URL alone. Null unless it sends the person back to `domain`. */
export function parseOauth(url: string, domain: string): OauthAsk | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "accounts.google.com") return null;
  const scope = u.searchParams.get("scope");
  let to: string;
  try {
    to = new URL(u.searchParams.get("redirect_uri") ?? "").hostname;
  } catch {
    return null;
  }
  if (!scope || (to !== domain && !to.endsWith(`.${domain}`))) return null;
  return { kind: "oauth", provider: "google", to, scopes: scope.split(/[\s+]+/).filter(Boolean).sort() };
}

export interface Asks {
  domain: string;
  google: string[];
  agreements: { text: string; links: string[] }[];
  boxes: { question: string; tickedByDefault: boolean; required: boolean; links: string[] }[];
  questions: { question: string; type: string; options?: string[] }[];
  cookies: { text: string; buttons: string[] }[];
  popups: string[];
  answered: { question: string; answer: string }[];
}

// deno-lint-ignore no-explicit-any
export function summarize(domain: string, events: any[]): Asks {
  const out: Asks = {
    domain,
    google: [],
    agreements: [],
    boxes: [],
    questions: [],
    cookies: [],
    popups: [],
    answered: [],
  };
  const seen = new Set<string>();
  const add = <T>(list: T[], item: T) => {
    const k = JSON.stringify(item);
    if (!seen.has(k)) {
      seen.add(k);
      list.push(item);
    }
  };
  for (const e of events) {
    if (e.kind === "oauth") out.google = [...new Set([...out.google, ...e.scopes])].sort();
    else if (e.kind === "seen" && e.what === "cookies") add(out.cookies, { text: e.text, buttons: e.buttons });
    else if (e.kind === "seen" && e.what === "agreement") add(out.agreements, { text: e.text, links: e.links });
    else if (e.kind === "seen" || e.kind === "popup") add(out.popups, e.text);
    else if (e.kind === "answer") add(out.answered, { question: e.question, answer: e.answer });
    else if (e.kind === "question" && e.type === "checkbox") {
      add(out.boxes, { question: e.question, tickedByDefault: !!e.ticked, required: !!e.required, links: e.links });
    } else if (e.kind === "question") {
      add(out.questions, { question: e.question, type: e.type, ...(e.options ? { options: e.options } : {}) });
    }
  }
  return out;
}
