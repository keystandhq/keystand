// The trial notice (src/core/notices.ts): a fixed kind in the result, one CLI line, nothing from page text.
import { assert, assertEquals } from "./_assert.ts";
import { NOTICE_LINES, noticesOf, trialSignal } from "../../src/core/notices.ts";
import { forAgent, result } from "../../src/core/result.ts";

Deno.test("trialSignal: a free-trial wording without any card wording", () => {
  assert(trialSignal("Start your 14-day free trial of Core"));
  assert(trialSignal(["Your plan", "Free trial of Pro"]));
  assert(!trialSignal("Free plan"));
  assert(!trialSignal("Start your free trial. Enter your card number"), "a card field is never a notice");
  assert(!trialSignal("Payment details required for your trial"));
});

Deno.test("notices: only known kinds, once each, absent when none", () => {
  assertEquals(noticesOf(["trial", "trial", "<script>", 7]), ["trial"]);
  const plain = result("ok", { action: "minted", site: "x.example" });
  assert(!("notices" in plain), "no notice, no field");
  assertEquals(result("ok", { notices: ["trial", "page text"] }).notices, ["trial"]);
  assertEquals(result("ok", { entry: { id: "k1", notice: "trial" } }).notices, ["trial"], "from the ledger row");
  assertEquals(forAgent(result("ok", { notices: ["trial"] })).notices, ["trial"], "--json keeps it");
  assert(NOTICE_LINES.trial.includes("no card was entered"));
});
