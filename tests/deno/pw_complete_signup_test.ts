// A new account's last step after the provider (Upstage's /term): an "Accept all", an 18+ box, terms and privacy boxes, a
// marketing box, and "Complete signup". Each box is in the page twice: the drawn one, and a native input whose label starts
// with "* "; a press on either toggles the same answer. Needs Chrome and KEYSTAND_PW_CORE.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { answerWelcome, getKey } from "../../tools/pw_get.ts";
import { DENY_POLICY, type SigninPolicy } from "../../tools/pw_signin.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

const TERM = `<!doctype html><title>Terms</title><h1>Terms and privacy policy</h1>
<div><button type=button role=checkbox aria-checked=false id=all aria-label="Accept all"></button><span>Accept all</span></div>
<div id=list></div><button id=go disabled>Complete signup</button>
<script>
const items = [["age", "I am 18 years of age or older.", true], ["tos", "I agree to Upstage's Terms of use", true],
  ["privacy", "I agree to Upstage's Privacy policy", true], ["news", "I agree to receive the newsletter and marketing emails", false]];
const on = {};
const draw = () => {
  for (const [k] of items) document.getElementById(k).setAttribute("aria-checked", String(!!on[k]));
  document.getElementById("go").disabled = !items.every(([k, , need]) => !need || on[k]);
  sessionStorage.state = JSON.stringify(on);
};
for (const [k, words, need] of items) {
  const d = document.createElement("div");
  d.innerHTML = '<div><button type=button role=checkbox id="' + k + '"></button><span></span></div>' +
    '<div><label><input type=checkbox id="' + k + '-native"> <span></span></label></div>';
  d.querySelectorAll("span")[0].textContent = words;
  d.querySelectorAll("span")[1].textContent = (need ? "* " : "") + words;
  document.getElementById("list").append(d);
  for (const e of [d.querySelector("button"), d.querySelector("input")]) {
    e.addEventListener("click", (ev) => { if (e.tagName === "INPUT") setTimeout(() => e.checked = false); on[k] = !on[k]; draw(); });
  }
}
document.getElementById("all").onclick = () => { for (const [k] of items) on[k] = true; draw(); };
document.getElementById("go").onclick = () => {
  localStorage.presses = String(Number(localStorage.presses || 0) + 1);
  localStorage.done = "1"; location.href = "/keys";
};
draw();
</script>`;
const KEYS = `<!doctype html><title>Keys</title><script>if (!localStorage.done) location.replace("/term")</script>
<button id=open>Create API Key</button>
<div id=dlg style="display:none"><input name="keyName"><button role="combobox" data-state="closed" id=cb>No expiration</button>
<div role="listbox" id=lb style="display:none"><div role=option id=o30>30 days (Jan 14)</div></div><button id=submit>Submit</button></div>
<script>const $=(i)=>document.getElementById(i);
if ($('open')) { $('open').onclick=()=>{$('dlg').style.display='block'};
$('cb').onclick=()=>{$('lb').style.display='block';$('cb').setAttribute('data-state','open')};
$('o30').onclick=()=>{$('lb').style.display='none';$('cb').setAttribute('data-state','closed');$('cb').textContent='30 days'}; }</script>`;

const ALLOW: SigninPolicy = { ...DENY_POLICY, sign_in: true, sign_up: true, accept_terms: true, age_confirmed: true };
const cases: { name: string; policy: SigninPolicy; detail?: string }[] = [
  { name: "every required box is ticked once and Complete signup is pressed once", policy: ALLOW },
  { name: "without accept_terms nothing is touched", policy: { ...ALLOW, accept_terms: false }, detail: "policy" },
  { name: "without sign_up nothing is touched", policy: { ...ALLOW, sign_up: false }, detail: "policy" },
  {
    name: "without age_confirmed nothing is touched: age-statement",
    policy: { ...ALLOW, age_confirmed: false },
    detail: "age-statement",
  },
];

for (const c of cases) {
  pwTest({
    name: `playwright complete signup: ${c.name}`,
    ignore: !HAVE,
    async fn() {
      const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
      const session = await launchFresh(dir);
      try {
        // deno-lint-ignore no-explicit-any
        const page = session.page as any;
        await page.context().route("https://console.groq.com/**", (r: any) =>
          r.fulfill({
            status: 200,
            contentType: "text/html",
            body: new URL(r.request().url()).pathname === "/term" ? TERM : KEYS,
          }));
        const r = await getKey({
          site: "groq",
          label: "ks-test-groq",
          mode: "fresh",
          session,
          mint: false,
          profileEmail: "jane.doe@example.com",
          policy: c.policy,
        });
        const got = await page.evaluate(() => ({
          presses: Number(localStorage.presses || 0),
          state: JSON.parse(sessionStorage.state || "{}"),
        }));
        const why = JSON.stringify({ r, got, url: page.url() });
        if (c.detail) {
          assertEquals([r.status, r.detail], ["signin-stopped", c.detail], why);
          assertEquals(got, { presses: 0, state: {} }, why);
          assertEquals(new URL(page.url()).pathname, "/term", why);
        } else {
          assertEquals(got, { presses: 1, state: { age: true, tos: true, privacy: true } }, why);
          assertEquals(r.status, "canary-ok", why);
          assert(r.signin?.includes("site -> terms/clicked"), why);
          assert(r.signin?.includes("site -> terms/clicked (age 18+)"), why);
        }
      } finally {
        await session.close();
        await Deno.remove(dir, { recursive: true }).catch(() => {});
      }
    },
  });
}

pwTest({
  name: "playwright complete signup: the welcome answers give the page the same ticks and the same one press",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const session = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const page = session.page as any;
      // this time the press leads nowhere: a second look must not press it again
      const stuck = TERM.replace('localStorage.done = "1"; location.href = "/keys";', "");
      await page.context().route(
        "https://demo.test/**",
        // deno-lint-ignore no-explicit-any
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: stuck }),
      );
      await page.goto("https://demo.test/term");
      const moves = await answerWelcome(page, ["demo.test"], "jane.doe@example.com", true, undefined, ALLOW);
      assertEquals(moves, [
        "terms/clicked (age 18+)",
        "terms/clicked",
        "terms/clicked",
        "stopped: needs-gesture",
      ]);
      assertEquals(
        await page.evaluate(() => [localStorage.presses, JSON.parse(sessionStorage.state)]),
        ["1", { age: true, tos: true, privacy: true }],
      );
    } finally {
      await session.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
