// A new account often lands on welcome questions before the product ("What brings you to X?", "Small project or commercial?").
// The Keystand rule is the Muse one: skip them where the page lets you, else pick the most neutral answer, type nothing but the person's name and a new workspace's name,
// and stop (leave it to the person) at anything about plans, cards, invitations or a team. Pure choice logic: no page, no browser.

/** Answers that commit to nothing, best first. */
const NEUTRAL: RegExp[] = [
  /\b(not sure|unsure|don'?t know|just (exploring|looking|browsing)|exploring|browsing)\b/i,
  /\b(prefer not|rather not|decline)\b/i,
  // "where did you hear about us" commits to nothing, and its "Somewhere else" often wants a text typed
  /^(google( search)?|search engine|web search)$/i,
  /\b(other|something else|somewhere else|none of (these|the above)|none)\b/i,
  /\b(new to (development|coding|programming|this)|beginner|just (getting )?start(ing|ed))\b/i,
  // "how do you want to use this?" when the errand is an API key
  /\b(build(ing)? with the api|use the api|via the api)\b/i,
  /\b(personal|individual|just me|myself|solo|hobby|side projects?|small or personal|learning|student|testing|trying)\b/i,
  // "what are you building?" with nothing vaguer on offer: what is asking for the key
  /\b(coding agent|ai agents?)\b/i,
];

/** Buttons that move past a question without answering. */
const SKIP =
  /^(skip|skip for now|skip to (the )?(console|dashboard|app)|skip this|skip this step|skip step|skip tour|skip intro|skip anyway|not now|maybe later|later|do this later|i['’]?ll (do|add|set|finish) (this|it|that)( up)? later|no thanks|no, thanks|dismiss|close|got it|ok|okay|×|✕|x|reject all|reject|decline|decline all|necessary only|only necessary|essential only|use necessary only|deny|deny all)$/i;
/** "Are you sure?" after a Skip that costs something (Exa: the sign-up credits): stay, and answer the questions instead. */
const STAY = /^(no,? *)?(i['’]?ll stay|stay|keep going|continue onboarding|finish onboarding)!?$/i;
const ADVANCE =
  /^(continue|next|done|finish( set ?up)?|complete set ?up|get started( for free)?|let'?s go|i['’]?m ready( to build)?|submit|save|start (for )?free|start building|go to (the )?dashboard|continue to (the )?dashboard|continue to (?!google|github|gitlab|microsoft|slack)[a-z0-9][a-z0-9.-]*)$/i;
/** An answer that gives up free credits or money ("Yes, I don't want the $10 in credits anyway!", Exa): the person's to choose. */
const GIVE_UP = /\b(don'?t|do not) want\b.*(credits?|\$|money)|\b(give up|forfeit|lose)\b.*(credits?|\$|money)/i;
/** Never pressed, whatever else matches: money, plans, people, and anything that makes or removes a key (that is the
 * recipe's, behind its approval: on PostHog "Create personal API key" read as the neutral answer "personal"). */
const BLOCK =
  /\b(join|pay|payment|upgrade|subscribe|subscription|card|billing|buy|purchase|trial|plan|pricing|price|checkout|invite|teammate|team|add (a )?member|keys?|tokens?|secrets?|delete|revoke|remove|rotate)\b/i;

export type Move = { kind: "skip" | "option" | "advance"; text: string };

/** The next thing to press on a welcome screen, or null (nothing safe: hand it to a person). */
/** afterOption: an answer was just chosen, so only a way forward (skip, continue) is wanted, not another answer. */
export function nextMove(
  o: { options: string[]; buttons: string[]; afterOption?: boolean; chosen?: string[] },
): Move | null {
  const clean = (
    xs: string[],
  ) => [
    ...new Set(
      xs.map((x) => x.replace(/\s+/g, " ").trim()).filter((x) =>
        x && x.length <= 120 && !BLOCK.test(x) && !GIVE_UP.test(x.replace(/\u2019/g, "'"))
      ),
    ),
  ];
  const options = clean(o.options), buttons = clean(o.buttons);
  const stay = buttons.find((b) => STAY.test(b));
  if (stay) return { kind: "skip", text: stay };
  const skip = buttons.find((b) => SKIP.test(b.replace(/[\s→›»]+$/u, ""))); // "Skip →" (Upstage)
  if (skip) return { kind: "skip", text: skip };
  if (options.length) {
    for (const re of NEUTRAL) {
      const hit = options.find((x) => re.test(x));
      if (hit) return { kind: "option", text: hit };
    }
    return null; // questions, none of them neutral: a person picks
  }
  // answers drawn as buttons (no radios): a neutral one, else nothing
  if (!o.afterOption) {
    for (const re of NEUTRAL) {
      const hit = buttons.find((x) => re.test(x) && !ADVANCE.test(x));
      if (hit) return { kind: "option", text: hit };
    }
  }
  // a keyboard hint or an arrow drawn in the button is not part of what it says ("Continue ⌘ ↵")
  // nor is an icon font's ligature, which reads as a word ("Get started arrow_forward", Google AI Studio)
  const adv = buttons.find((b) =>
    ADVANCE.test(
      b.replace(/\s+(arrow_forward(_ios)?|arrow_right(_alt)?|chevron_right|navigate_next)$/, "")
        .replace(/[\s⌘⌥⇧↵⏎→›»]+$/u, ""),
    )
  );
  if (adv) return { kind: "advance", text: adv };
  // answered, and there is still no way forward: the same screen asks a second question (Exa: how, then what)
  if (o.afterOption && o.chosen?.length) {
    const rest = buttons.filter((b) => !o.chosen!.includes(b));
    for (const re of NEUTRAL) {
      const hit = rest.find((x) => re.test(x));
      if (hit) return { kind: "option", text: hit };
    }
  }
  return null;
}

/** A waitlist or an application for access (Baseten's "We need more information to approve your account"). It is sent to
 * people who decide on it, in the user's name: nothing on it is answered or pressed. */
export function isApplication(url: string, text: string): boolean {
  return /wait(ing)?[_ -]?(list|room)|request (early )?access|to approve your|apply for (early )?access/i.test(
    `${url} ${text}`,
  );
}

/** What to type into each empty text field of a new account's welcome form, from the field's own words (name, id, label),
 * or null to leave it alone. The person's name anywhere; a workspace or account name only on a setup page and only when the
 * form asks for exactly one. Never anything that could be a card, a code, a key, an address or a person to invite. */
export function welcomeValues(
  fields: string[],
  n: { first: string; last: string },
  path: string,
  heading = "",
): (string | null)[] {
  const t = fields.map((f) => f.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase());
  const never =
    /\b(card|cvc|cvv|key|token|secret|code|otp|phone|e ?mail|url|website|domain|address|search|coupon|promo|referr?al|invite|password|user ?name|project|team)\b/;
  const out: (string | null)[] = t.map((x) =>
    never.test(x) || /company|organi[sz]ation|workspace|workplace|account/.test(x)
      ? null
      : /\bhow did you (hear about|find) us\b/.test(x)
      ? "Web search" // the box that Other opens (Doppler)
      : /first|given/.test(x)
      ? n.first
      : /last|family|surname/.test(x)
      ? n.last
      : /full ?name|your name/.test(x)
      ? `${n.first} ${n.last}`
      : null
  );
  // a form that says what it makes, wherever it is drawn (Linear: "Create a workspace" over a settings address): its one
  // field called just "Name" is that workspace's name
  const makes = /^\s*(create|name) (a |your )?(new )?(workspace|organi[sz]ation)\s*$/i.test(heading);
  if (makes) {
    const bare = t.map((x, i) => [x, i] as const).filter(([x]) =>
      !never.test(x) && /\bname\b/.test(x) && !/first|last|full|given|family|your name|company/.test(x)
    );
    if (bare.length === 1 && !out[bare[0][1]]) {
      out[bare[0][1]] = `${n.first} ${n.last} test`;
      return out;
    }
  }
  if (!/onboard|welcome|setup|get-?started|creat(e|ion)|new|sign-?up/i.test(path)) return out;
  const place = t.map((x, i) => [x, i] as const).filter(([x]) =>
    !never.test(x) && !/optional/.test(x) &&
    /\b(workspace|workplace|organi[sz]ation|account)\b.*\b(name|id)\b|\b(name|id)\b.*\b(workspace|workplace|organi[sz]ation|account)\b/
      .test(x)
  );
  if (place.length === 1) {
    const [x, i] = place[0];
    const slug = `${n.first}-${n.last}-test`.toLowerCase().replace(/[^a-z0-9-]/g, "");
    out[i] = /\bid\b/.test(x) ? slug : `${n.first} ${n.last} test`;
  }
  return out;
}

/** A waitlist, or a form that applies for access: sending one is a statement to the vendor in the person's name. */
export function isWaitlist(url: string, text: string): boolean {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch { /* no address: the words decide */ }
  return /wait(ing)?[-_]?(list|room)|request[-_]?(early[-_]?)?access|early[-_]?access|apply[-_]?for[-_]?access/i.test(
    path,
  ) ||
    /\b(join(ed)? (the |our )?wait ?list|on the wait ?list|request(ing)? (early )?access|apply for (early )?access|need more information to approve|application is (under|pending) review|pending approval|awaiting approval)\b/i
      .test(text);
}

export { ADVANCE, BLOCK, NEUTRAL, SKIP, STAY };
