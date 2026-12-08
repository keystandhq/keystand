// A run's sign-in events -> the key's history (src/core/signin.ts), the same as the Python build wrote (frozen in
// tests/fixtures/golden/signin_history.json).
import { assertEquals } from "./_assert.ts";
import { FIX } from "./_helpers.ts";
import { history } from "../../src/core/signin.ts";
import * as facts from "../../src/core/facts.ts";

const EVS = [
  { event: "signin", route: "sso", outcome: "ok", line: "ignored" },
  { event: "signin", route: "autofill", outcome: "stopped", reason: "needs-gesture" },
  { event: "terms accepted", site: "example", url: "https://app.example.com/legal/terms?x=1#y" },
  { event: "terms accepted", url: "https://evil.example.net/terms" },
  { event: "consent accepted (basic identity)", provider: "google" },
  { event: "consent accepted (basic identity)", provider: "apple" },
  { event: "signin", route: "sso", outcome: "stopped", reason: "Click <b>here</b>" },
  { event: "signin", route: "dance", outcome: "ok" },
  { event: "signin", route: "magic-link", outcome: "ok" },
  { event: "signin", route: "magic-link", outcome: "stopped", reason: "links-several" },
  { event: "signin", route: "magic-link", outcome: "stopped", reason: "https://app.example.com/auth/magic" },
  { event: "page text", text: "anything" },
  "junk",
  null,
];

Deno.test("sign-in history: fixed kinds only, terms URL on the recipe's domains as origin + path", () => {
  assertEquals(history(EVS, "example", ["example.com"]), [
    ["signin", "sso ok"],
    ["signin", "autofill stopped (needs-gesture)"],
    ["terms accepted", "example https://app.example.com/legal/terms"],
    ["terms accepted", "example"],
    ["consent accepted", "(basic identity) example google"],
    ["consent accepted", "(basic identity) example unknown"],
    ["signin", "magic-link ok"],
    ["signin", "magic-link stopped (links-several)"],
  ]);
  assertEquals(history(null, "example", []), []);
  assertEquals(history([{ event: "terms accepted" }], "Bad Site!", []), [["terms accepted", "unknown"]]);
});

Deno.test("sign-in history: events are valid ledger history (round trip through history lines)", () => {
  const e: Record<string, unknown> = {};
  for (const [k, d] of history(EVS, "example", ["example.com"])) facts.event(e, "laptop", k, d);
  const lines = facts.historyLines(e);
  assertEquals(lines.length, 8);
  assertEquals(facts.eventsFromLines(lines).map((x) => x.event), [
    "signin",
    "signin",
    "terms accepted",
    "terms accepted",
    "consent accepted",
    "consent accepted",
    "signin",
    "signin",
  ]);
});

Deno.test("sign-in history: the Python build's history lines (frozen)", async () => {
  const py = JSON.parse(await Deno.readTextFile(`${FIX}/golden/signin_history.json`)).answers;
  assertEquals(history(EVS, "example", ["example.com"]), py);
});
