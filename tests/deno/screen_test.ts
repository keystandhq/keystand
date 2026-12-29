// The screen classifier (src/playwright/screen.ts), measured against the fixtures: a table test and a printed confusion
// summary (accuracy per kind). No browser.
import { assert, assertEquals } from "./_assert.ts";
import { type Fixture, loadScreens } from "./_screens.ts";
import { classifyScreen, MIN_CONF, readQuestions, SCREEN_KINDS, type ScreenKind } from "../../src/playwright/screen.ts";
import { POLICY } from "../../src/playwright/reach.ts";
import { maskKeyLike } from "../../src/core/patterns.ts";
import { parseLines } from "../../src/playwright/snapshot.ts";

/** Per kind: how many fixtures of that kind were named right, and what the wrong ones were called. */
function confusion(fx: Fixture[]) {
  const by = new Map<ScreenKind, { n: number; ok: number; as: Record<string, number> }>();
  for (const f of fx) {
    const got = classifyScreen(f.snap).kind;
    const row = by.get(f.kind) ?? { n: 0, ok: 0, as: {} };
    row.n++;
    if (got === f.kind) row.ok++;
    else row.as[got] = (row.as[got] ?? 0) + 1;
    by.set(f.kind, row);
  }
  return by;
}

function print(title: string, fx: Fixture[]) {
  const by = confusion(fx);
  const ok = [...by.values()].reduce((a, r) => a + r.ok, 0);
  const lines = [`${title}: ${ok}/${fx.length} (${(100 * ok / fx.length).toFixed(1)}%)`];
  for (const k of SCREEN_KINDS) {
    const r = by.get(k);
    if (!r) continue;
    const wrong = Object.entries(r.as).map(([g, n]) => `${n} read as ${g}`).join(", ");
    lines.push(`  ${k.padEnd(18)} ${r.ok}/${r.n}${wrong ? `   (${wrong})` : ""}`);
  }
  console.log(lines.join("\n"));
  return ok / fx.length;
}

Deno.test("screens: every kind has a policy row and at least 4 tuned and 3 blind fixtures", () => {
  const tuned = loadScreens("tuned"), holdout = loadScreens("holdout");
  for (const k of SCREEN_KINDS) {
    assert(POLICY[k], `no policy for ${k}`);
    assert(tuned.filter((f) => f.kind === k).length >= 4, `tuned ${k}`);
    assert(holdout.filter((f) => f.kind === k).length >= 3, `holdout ${k}`);
  }
  assertEquals(SCREEN_KINDS.length, 21);
});

Deno.test("screens: the fixtures are words only (no address, no email, nothing key-like)", () => {
  for (const f of [...loadScreens("tuned"), ...loadScreens("holdout")]) {
    const text = f.lines.join("\n");
    assert(!/[^\s<]+@[^\s>]+\.[a-z]{2,}/i.test(text), `${f.kind} / ${f.name}: an email`);
    assert(!/https?:\/\//.test(text), `${f.kind} / ${f.name}: an address`);
    assertEquals(maskKeyLike(text), text, `${f.kind} / ${f.name}: key-like text`);
    assert(
      /(^|\.)example\.test$|^(accounts\.google\.com|github\.com|login\.microsoftonline\.com)$/.test(f.snap.host),
      f.snap.host,
    );
  }
});

Deno.test("screens: the classifier names every tuned fixture (table), with the confusion summary", () => {
  const fx = loadScreens("tuned");
  const wrong = fx.map((f) => [f, classifyScreen(f.snap)] as const).filter(([f, v]) => v.kind !== f.kind)
    .map(([f, v]) => `${f.kind} / ${f.name}: read as ${v.kind} (${v.rule})`);
  const acc = print("screen classifier, tuned fixtures", fx);
  assertEquals(wrong, []);
  assertEquals(acc, 1);
});

Deno.test("screens: the blind holdout set (first frozen run: 60/63; the three misses were then fixed)", () => {
  const fx = loadScreens("holdout");
  const acc = print("screen classifier, holdout fixtures", fx);
  assert(acc >= 0.95, `holdout accuracy fell to ${acc}`);
});

Deno.test("screens: a kind the loop acts on is never named with a confidence under the floor, and a rule is always named", () => {
  for (const f of [...loadScreens("tuned"), ...loadScreens("holdout")]) {
    const v = classifyScreen(f.snap);
    assert(v.conf > 0 && v.conf <= 1 && /^[a-z-]+$/.test(v.rule), `${f.name}: ${JSON.stringify(v)}`);
    if (v.kind !== "unknown" && POLICY[v.kind].does.length) assert(v.conf >= MIN_CONF, `${f.name}: ${v.conf}`);
  }
});

Deno.test("screens: what is a person's, or must not be touched, wins over everything under it", () => {
  const all = [...loadScreens("tuned"), ...loadScreens("holdout")];
  const pick = (k: ScreenKind) => all.find((f) => f.kind === k)!;
  // a CAPTCHA sign on top of any other screen is a CAPTCHA
  for (const f of all) {
    assertEquals(classifyScreen({ ...f.snap, signs: { ...f.snap.signs, captcha: true } }).kind, "captcha", f.name);
  }
  // a key on show stays a key on show with a cookie banner over it: the banner is not the screen
  const shown = pick("key-shown-once").snap;
  const withBanner = {
    ...shown,
    nodes: [...shown.nodes, { n: 99, role: "button" as const, name: "Reject all", in: "banner" as const }],
  };
  assertEquals(classifyScreen(withBanner).kind, "key-shown-once");
  // a dialog with a Copy button and a masked value is never "a cover to close"
  const odd = pick("blocked-by-cover").snap;
  const holding = {
    ...odd,
    texts: [...odd.texts, "<masked>"],
    nodes: [...odd.nodes, { n: 98, role: "button" as const, name: "Copy", in: "dialog" as const }],
  };
  assertEquals(classifyScreen(holding).kind, "key-shown-once");
});

Deno.test("screens ERROR_SHORT: an error line is short; a long notice that holds 'not authorized' is not an error page (Morph)", () => {
  const all = loadScreens("tuned");
  const base = all.find((f) => f.kind === "error")!.snap;
  const notice =
    "Notice to AI agents and automated tools. Example has not authorized security testing of example.com, " +
    "api.example.com, or any of its services; automated scanning is forbidden.";
  const morph = {
    ...base,
    headings: [{ in: "page" as const, text: "Name your team" }],
    texts: [notice],
    nodes: [
      { n: 1, role: "textbox" as const, name: "Acme Inc", in: "page" as const },
      { n: 2, role: "button" as const, name: "create & continue →", in: "page" as const },
    ],
  };
  assert(classifyScreen(morph).kind !== "error", JSON.stringify(classifyScreen(morph)));
  // negative control: the same page with a short error line is still an error page
  assertEquals(
    classifyScreen({ ...morph, headings: [], texts: ["Something went wrong. Try again later."] }).kind,
    "error",
  );
});

Deno.test("screens: the question model reads groups, and a terms, marketing or age box is not an answer", () => {
  const bytez = loadScreens("tuned").find((f) => f.name.startsWith("bytez: welcome"))!;
  const qs = readQuestions(bytez.snap);
  assertEquals(qs.map((q) => [q.style, q.options.length, q.answered]), [["radio", 2, false], ["checkbox", 4, false]]);
  const terms = loadScreens("tuned").find((f) => f.name.startsWith("roboflow"))!;
  assertEquals(readQuestions(terms.snap), []);
});

Deno.test("screens: payment is a card field, a card frame or a greyed create; plan and billing words alone never are", () => {
  const at = { host: "app.example.test", path: "/dashboard" };
  const look = (...lines: string[]) => classifyScreen(parseLines(lines, at));
  // the hard limit stays: a card field or a provider's card frame stops, wherever it is (a keys page included)
  assertEquals(
    look('heading "API keys"', '[1] textbox "Card number" type=card empty', '[2] button "Create key"').kind,
    "payment",
  );
  assertEquals(look("sign card-frame", 'heading "API keys"', '[1] button "Create key"').rule, "card-frame");
  assertEquals(look('heading "Choose your plan"', '[1] button "Create key" disabled').rule, "create-needs-plan");
  assertEquals(look('text "You have no credits left."', '[1] button "Generate key" disabled').kind, "payment");
  // words alone: no payment stop (PATTERNS-1219: ultravox, valyu, sync, astra, letta)
  for (
    const h of ["Upgrade your plan", "Choose your plan", "Start your free trial", "Billing details", "Pricing"]
  ) {
    const v = look(`heading "${h}"`, '[1] link "Dashboard"');
    assert(v.kind !== "payment", `${h}: ${v.rule}`);
  }
  // nor credits words beside a live create button
  assertEquals(look('text "You have no credits left."', '[1] button "Generate key"').kind !== "payment", true);
  // under plan words nothing the loop would press to go on is offered: no survey answer, no Continue
  const plan = look(
    'heading "Choose your plan"',
    '[1] radio "Free" group=1 unticked',
    '[2] radio "Pro" group=1 unticked',
  );
  assertEquals([plan.kind, plan.rule], ["unknown", "plan-heading"]);
  assertEquals(look('heading "Choose your plan"', '[1] button "Continue"').kind, "unknown");
  assertEquals(
    look('heading "Upgrade to Pro" (dialog)', '[1] button "Continue" (dialog "Upgrade to Pro")').kind !== "welcome",
    true,
  );
});

Deno.test('screens: "Use Google" is a provider button (notte, 2026-12-22); "Use Google Drive" and "Use API key" are not', async () => {
  const { focusOf, providersOf } = await import("../../src/playwright/screen.ts");
  const at = { host: "console.example.test", path: "/signin" };
  const names = (...lines: string[]) => providersOf(focusOf(parseLines(lines, at))).map((n) => n.name);
  assertEquals(
    names(
      'heading "Sign in"',
      '[1] button "Send magic link"',
      '[2] button "Use Google"',
      '[3] button "Use GitHub"',
      '[4] button "Use Google Drive"',
      '[5] button "Use API key"',
    ),
    ["Use Google", "Use GitHub"],
  );
});
