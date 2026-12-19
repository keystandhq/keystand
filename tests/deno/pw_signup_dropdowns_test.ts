// A new account's own sign-up form after the provider, as Mux draws it (2026-12-19): an organization name, two required
// questions drawn as closed dropdowns still on their placeholder, a "let us know how" box that the referral's Other
// opens, and a CREATE ACCOUNT submit whose press agrees to the site's terms. The welcome answers give each dropdown one
// generic answer; the submit is pressed once and only with sign_up AND accept_terms. Needs Chrome and KEYSTAND_PW_CORE.
import { pwTest } from "./_pw_tier.ts";
import { assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { answerDropdowns, answerWelcome } from "../../tools/pw_get.ts";
import { DENY_POLICY, type SigninPolicy } from "../../tools/pw_signin.ts";
import { pickAnswer } from "../../src/playwright/reach.ts";
import { topicOf } from "../../src/playwright/screen.ts";
import type { SnapNode } from "../../src/playwright/snapshot.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const ALLOW: SigninPolicy = { ...DENY_POLICY, sign_in: true, sign_up: true, accept_terms: true };

// the dropdowns are drawn the way Radix draws a Select: a button with role=combobox and data-placeholder, its options
// in a listbox outside the form
const FORM = `<!doctype html><title>Sign up</title>
<nav><button role=combobox id=lang data-placeholder onclick="window.nav = 1">Select language</button></nav>
<h1>Create your account</h1>
<form id=f onsubmit="return false">
  <label for=org>Organization Name *</label><input id=org name=organizationName required>
  <button type=button role=combobox id=use aria-expanded=false data-placeholder>What are you planning to do with video?</button>
  <button type=button role=combobox id=ref aria-expanded=false data-placeholder>How did you learn about Mux?</button>
  <div id=how style="display:none"><label for=spec>Let us know how</label><input id=spec name=please_specify></div>
  <button type=submit id=go disabled>CREATE ACCOUNT</button>
  <p>By clicking “Create account” above, you agree to our Terms of Service, and you acknowledge our Privacy Policy.</p>
</form>
<div role=listbox id=lb style="display:none"></div>
<script>
const $ = (i) => document.getElementById(i);
const lists = { use: ["Put marketing videos on my website", "Build a video product", "Live stream events"],
  ref: ["Friend or colleague", "Twitter", "Other"] };
const got = {};
const draw = () => {
  $("how").style.display = got.ref === "Other" ? "block" : "none";
  $("go").disabled = !($("org").value && got.use && got.ref && (got.ref !== "Other" || $("spec").value));
};
for (const k of ["use", "ref"]) {
  $(k).onclick = () => {
    $(k).setAttribute("aria-expanded", "true");
    $("lb").replaceChildren();
    for (const o of lists[k]) {
      const d = document.createElement("div");
      d.setAttribute("role", "option");
      d.textContent = o;
      d.onclick = () => {
        got[k] = o; $(k).textContent = o; $(k).removeAttribute("data-placeholder");
        $(k).setAttribute("aria-expanded", "false"); $("lb").style.display = "none"; draw();
      };
      $("lb").append(d);
    }
    $("lb").style.display = "block";
  };
}
$("org").oninput = draw; $("spec").oninput = draw;
$("go").onclick = () => {
  window.sent = (window.sent || 0) + 1;
  window.answers = JSON.stringify([got.use, got.ref, $("spec").value, !!$("org").value]);
};
</script>`;

// deno-lint-ignore no-explicit-any
async function onForm(fn: (page: any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const page = s.page as any;
    await page.context().route(
      "https://demo.test/**",
      // deno-lint-ignore no-explicit-any
      (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: FORM }),
    );
    await page.goto("https://demo.test/signup");
    await fn(page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
// deno-lint-ignore no-explicit-any
const state = (page: any) =>
  page.evaluate(() => {
    const w = window as unknown as { sent?: number; answers?: string; nav?: number };
    return [w.sent ?? 0, w.answers ?? "", w.nav ?? 0];
  });

Deno.test("sign-up dropdowns: 'What are you planning to do with video?' is a use-case question, 'How did you learn about Mux?' a referral", () => {
  const opts = (names: string[]) =>
    names.map((name, i) => ({ n: i + 1, role: "option", name, in: "page" }) as unknown as SnapNode);
  const use = opts(["Put marketing videos on my website", "Build a video product"]);
  assertEquals(topicOf("What are you planning to do with video?", use), "use-case");
  // nothing generic on offer: the first option (the 2026-12-18 table) that is not about marketing, which is never an answer
  assertEquals(
    pickAnswer({ topic: "use-case", style: "option", options: use, answered: false })?.name,
    "Build a video product",
  );
  const ref = opts(["Friend or colleague", "Twitter", "Other"]);
  assertEquals(topicOf("How did you learn about Mux?", ref), "referral");
  assertEquals(pickAnswer({ topic: "referral", style: "option", options: ref, answered: false })?.name, "Other");
});

pwTest({
  name:
    "playwright sign-up dropdowns: each closed dropdown of the form gets one generic answer, the box Other opens gets Web search, and CREATE ACCOUNT is pressed once (Mux)",
  ignore: !HAVE,
  async fn() {
    await onForm(async (page) => {
      const moves = await answerWelcome(page, ["demo.test"], "jane.doe@example.com", true, undefined, ALLOW);
      assertEquals(
        moves.slice(0, 4),
        ["answered 2 dropdown questions", "filled the setup fields", "terms/clicked", "sent the sign-up form"],
        JSON.stringify(moves),
      );
      assertEquals(await state(page), [
        1,
        JSON.stringify(["Build a video product", "Other", "Web search", true]),
        0, // the navigation's own dropdown was never opened
      ]);
    });
  },
});

pwTest({
  name:
    "playwright sign-up dropdowns: without accept_terms, or without sign_up, the questions are answered and CREATE ACCOUNT is never pressed",
  ignore: !HAVE,
  async fn() {
    for (const policy of [{ ...ALLOW, accept_terms: false }, { ...ALLOW, sign_up: false }]) {
      await onForm(async (page) => {
        const moves = await answerWelcome(
          page,
          ["demo.test"],
          "jane.doe@example.com",
          policy.accept_terms,
          undefined,
          policy,
        );
        assertEquals(moves.includes("sent the sign-up form"), false, JSON.stringify(moves));
        assertEquals((await state(page))[0], 0);
      });
    }
  },
});

pwTest({
  name:
    "playwright sign-up dropdowns: a dropdown that already shows a choice, one outside a form, and one about a plan are left alone",
  ignore: !HAVE,
  async fn() {
    await onForm(async (page) => {
      await page.evaluate(() => {
        const use = document.getElementById("use")!;
        use.textContent = "Build a video product";
        use.removeAttribute("data-placeholder");
        document.getElementById("ref")!.textContent = "Select a plan";
        (window as unknown as { opened: number }).opened = 0;
        for (const id of ["use", "ref", "lang"]) {
          document.getElementById(id)!.addEventListener(
            "click",
            () => (window as unknown as { opened: number }).opened++,
          );
        }
      });
      assertEquals(await answerDropdowns(page), 0);
      assertEquals(await page.evaluate(() => (window as unknown as { opened: number }).opened), 0);
    });
  },
});
