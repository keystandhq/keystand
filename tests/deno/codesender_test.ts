// Emailed-code sender discovery, helper side (docs/agent-sign-in.md "Finding the code's sender"): the extension's
// `code sender` event is re-validated to a bare domain, printed as `sender: <domain>`, and a learned recipe gets it
// as signIn.emailCode.from.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { signinResult } from "../../src/helper/signindrive.ts";
import { codeSender, REASONS } from "../../src/core/signin.ts";
import { buildRecipe, newState, priorsFromBrief } from "../../src/learn/learn.ts";
import { lintV2 } from "../../src/core/recipe/lint_v2.ts";

const S = { site: "kimi", domains: ["kimi.ai", "moonshot.cn"] };

Deno.test("code sender: a domain only; an address, junk or a bare host never", () => {
  assertEquals(codeSender([{ event: "code sender", domain: "mail.moonshot.cn" }]), "mail.moonshot.cn");
  assertEquals(codeSender([{ event: "code sender", domain: "noreply@moonshot.test" }]), null);
  assertEquals(codeSender([{ event: "code sender", domain: "<b>x</b>" }]), null);
  assertEquals(codeSender([{ event: "code sender", domain: "localhost" }]), null);
  assertEquals(codeSender("nope"), null);
  assert(REASONS.includes("code-sender-ambiguous"));
});

Deno.test("signin result: `sender: <domain>` in the events and as a field; stops keep their fixed reasons", () => {
  const ok = signinResult({
    status: "ok",
    route: "email",
    events: [{ event: "code sender", domain: "mail.moonshot.cn", text: "Your code is 482913" }, {
      event: "signin",
      route: "email-code",
      outcome: "ok",
    }],
  }, S);
  assertEquals(ok.sender, "mail.moonshot.cn");
  assertEquals(ok.events, ["signin: email-code ok", "sender: mail.moonshot.cn"]);
  assert(!JSON.stringify(ok).includes("482913"), "no mail text");
  for (const reason of ["code-sender-ambiguous", "no-code"]) {
    const st = signinResult({
      status: "stopped",
      events: [{ event: "signin", route: "email-code", outcome: "stopped", reason }],
    }, S);
    assertEquals([st.status, st.events, "sender" in st], [
      "stopped",
      [`signin: email-code stopped (${reason})`],
      false,
    ]);
  }
});

Deno.test("learn: a found sender becomes the recipe's signIn.emailCode.from, lint-clean", async () => {
  const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
  REG.sites.kimi = { domains: ["kimi.ai", "moonshot.cn"], reviewed: "2026-12-08", evidence: ["tests"] };
  const doms = ["kimi.ai", "moonshot.cn"];
  const st = newState("kimi", doms, priorsFromBrief(null, doms), "https://platform.kimi.ai/console/api-keys");
  st.steps.push(
    { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create API Key"]] } },
    { type: "customStep", name: "keystand.readKey", parameters: {} },
  );
  st.emailFrom = "mail.moonshot.cn";
  const r = buildRecipe(st, { now: Date.parse("2026-12-08T00:00:00Z") });
  assertEquals(r.signIn, { emailCode: { from: "mail.moonshot.cn" } });
  assertEquals(lintV2(r, "kimi", { registry: REG })[0].filter((e: string) => /signIn/.test(e)), []);
  st.emailFrom = "someone@example.com"; // never an address
  assertEquals("signIn" in buildRecipe(st), false);
});
