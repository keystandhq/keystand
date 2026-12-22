// Two-part keys in a real Chromium on stand-in pages (docs/two-part-keys.md): the created-key dialog shows an id and a
// secret in two fields, and the runner hands back both, once each, with neither in its result. Needs KEYSTAND_PW_CORE;
// runs with KEYSTAND_PW_ALL=1 (not in the smoke set). Made-up values only.
// deno-lint-ignore-file no-explicit-any
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
// a UUID-shaped id and a base64-shaped secret with `+` and `/` in it (as Mux's are), made up for each run
const ID = crypto.randomUUID();
const OTHER_ID = crypto.randomUUID();
const OLD_ID = crypto.randomUUID(); // an older token's id, in the list before anything is made
const SECRET = "Zx9" + crypto.randomUUID().replaceAll("-", "") + "+/" + "Q".repeat(24) + "/k7";

const STEPS = (readKey: Record<string, unknown>) => [
  { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Save"]] } },
  { type: "customStep", name: "keystand.readKey", parameters: readKey },
];
const HEAD = {
  format: "keystand.recipe/2",
  site: "pair",
  domains: ["pair.test"],
  envVar: "PAIR_TOKEN_SECRET",
  startUrl: "https://pair.test/tokens",
  loginPatterns: ["/login"],
};
const plan = (idRead: Record<string, string>, readKey: Record<string, unknown> = {}) =>
  planRecipe({
    ...HEAD,
    keyParts: [{ name: "id", envVar: "PAIR_TOKEN_ID", ...idRead }, { name: "secret", envVar: "PAIR_TOKEN_SECRET" }],
    steps: STEPS(readKey),
  } as any);

/** A keys page whose Save shows a dialog. `body` is the dialog's inside: an element with data-fill="id", "secret" or
 * "other" gets that value (a field's value, else its text) only when Save is pressed, so nothing is there before. */
const page = (body: string, delayMs = 0, pre = "") =>
  `<!doctype html><title>Tokens</title><h1>Access Tokens</h1>
<table><tr><th>Name</th><th>Access Token ID</th></tr><tr><td>older token</td><td>hidden</td></tr></table>
${pre}<button id=mk>Save</button><div id=dlg role=dialog style="display:none">${body}</div>
<script>
const V=${JSON.stringify({ id: ID, secret: SECRET, other: OTHER_ID })};
let n=0;
mk.onclick=()=>{ n++; sessionStorage.presses=n; setTimeout(()=>{
  for (const el of document.querySelectorAll('[data-fill]')) {
    if ('value' in el) el.value=V[el.dataset.fill]; else el.textContent=V[el.dataset.fill];
  }
  dlg.style.display='block'; }, ${delayMs}); };
</script>`;

const FIELDS = `<h2>New access token</h2><p>Copy these now. The secret is not shown again.</p>
<label for=tid>Access Token ID</label><input id=tid readonly data-fill=id>
<label for=tsec>Secret Key</label><input id=tsec readonly data-fill=secret><button>Done</button>`;

async function onPage(html: string, fn: (p: any) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    const ctx = (s.page as any).context();
    await ctx.route(
      "https://pair.test/**",
      (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: html }),
    );
    await fn(s.page);
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
const mint = (p: any, pl: ReturnType<typeof plan>) =>
  runPlan(p, pl, { mode: "mint", approveMint: () => Promise.resolve(true) });
const presses = (p: any) => p.evaluate(() => Number(sessionStorage.presses ?? 0));
/** The result as anything could log it: neither value, nor a piece of one. Says which, never the value. */
function clean(r: unknown) {
  const t = JSON.stringify(r);
  assert(!t.includes(ID) && !t.includes(ID.slice(0, 13)), "the id part is in the result");
  assert(!t.includes(SECRET) && !t.includes(SECRET.slice(10, 30)), "the secret is in the result");
}

pwTest({
  name: "playwright two-part: the dialog's two fields are read, the id by its label words, each handed over once",
  ignore: !HAVE,
  async fn() {
    await onPage(page(FIELDS, 600), async (p) => {
      const r = await mint(p, plan({ near: "Access Token ID", match: "[0-9a-f-]+" }));
      assertEquals([r.status, r.error], ["minted", undefined]);
      clean(r);
      assert(r.takeKey() === SECRET, "the secret, whole (base64 with + and /)");
      assert(r.takeIdPart!() === ID, "the id part");
      assertEquals([r.takeKey(), r.takeIdPart!()], [null, null]);
      assertEquals(await presses(p), 1); // created once
    });
  },
});

pwTest({
  name: "playwright two-part: the id by a CSS selector, and as text after its words (no fields at all)",
  ignore: !HAVE,
  async fn() {
    await onPage(page(FIELDS), async (p) => {
      const r = await mint(p, plan({ selector: "#dlg input#tid" }));
      assertEquals(r.status, "minted", r.error);
      clean(r);
      assert(r.takeIdPart!() === ID && r.takeKey() === SECRET, "both parts by selector");
    });
    const TEXT = `<dl><dt>Access Token ID</dt><dd><code data-fill=id></code></dd>
      <dt>Secret Key</dt><dd><code data-fill=secret></code></dd></dl>`;
    await onPage(page(TEXT), async (p) => {
      const r = await mint(p, plan({ near: "Access Token ID" }));
      assertEquals(r.status, "minted", r.error);
      clean(r);
      // the table header says the same words before the dialog does: the value after them is still the one id
      assert(r.takeIdPart!() === ID && r.takeKey() === SECRET, "both parts from text");
    });
  },
});

pwTest({
  name:
    "playwright two-part: no id beside the secret, or two different ones: no key is handed over, nothing pressed again",
  ignore: !HAVE,
  async fn() {
    const NO_ID = `<label for=tsec>Secret Key</label><input id=tsec readonly data-fill=secret>`;
    await onPage(page(NO_ID), async (p) => {
      const r = await mint(p, plan({ near: "Access Token ID" }));
      assertEquals(r.status, "error");
      assert(/id part/.test(r.error ?? ""), r.error);
      clean(r);
      assertEquals([r.takeKey(), r.takeIdPart!()], [null, null]);
      assertEquals(await presses(p), 1);
    });
    const TWO = `<input class=tid readonly data-fill=id><input class=tid readonly data-fill=other>
      <input id=tsec readonly data-fill=secret>`;
    await onPage(page(TWO), async (p) => {
      const r = await mint(p, plan({ selector: "#dlg input.tid" }));
      assertEquals(r.status, "error");
      clean(r);
      assertEquals([r.takeKey(), r.takeIdPart!()], [null, null]);
      assertEquals(await presses(p), 1);
    });
  },
});

pwTest({
  name:
    "playwright two-part: a one-value recipe on the same dialog is as before (two new strings are not guessed between)",
  ignore: !HAVE,
  async fn() {
    const one = planRecipe({ ...HEAD, steps: STEPS({}) } as any);
    assert(!("idPart" in one));
    await onPage(page(FIELDS), async (p) => {
      const r = await mint(p, one);
      assertEquals(r.status, "error");
      assert(/not guessing|no new key/.test(r.error ?? ""), r.error);
      assertEquals([r.takeKey(), r.takeIdPart?.() ?? null], [null, null]);
    });
  },
});

pwTest({
  name:
    "playwright two-part: an id on the page before the create click is another key's, unless the recipe says otherwise",
  ignore: !HAVE,
  async fn() {
    // the list already shows an older token under the same words: the new token's id is the one taken
    const LIST = `<p>Access Token ID: <code>${OLD_ID}</code></p>`;
    await onPage(page(FIELDS, 300, LIST), async (p) => {
      const r = await mint(p, plan({ near: "Access Token ID" }));
      assertEquals(r.status, "minted", r.error);
      assert(!JSON.stringify(r).includes(OLD_ID), "the older id is in the result");
      assert(r.takeIdPart!() === ID && r.takeKey() === SECRET, "the new pair");
    });
    // only the older id is there after the click (the dialog shows no id): no pair, no key
    const NO_ID = `<label for=tsec>Secret Key</label><input id=tsec readonly data-fill=secret>`;
    await onPage(page(NO_ID, 0, LIST), async (p) => {
      const r = await mint(p, plan({ near: "Access Token ID" }));
      assertEquals(r.status, "error");
      assertEquals([r.takeKey(), r.takeIdPart!()], [null, null]);
    });
    // an account-level id (shownBefore): on the page all along, and it is the id
    const SID = `<p>Account SID: <code>${OLD_ID}</code></p>`;
    await onPage(page(NO_ID, 0, SID), async (p) => {
      const r = await mint(p, plan({ near: "Account SID", shownBefore: true } as any));
      assertEquals(r.status, "minted", r.error);
      clean(r);
      assert(!JSON.stringify(r).includes(OLD_ID), "the id is in the result");
      assert(r.takeIdPart!() === OLD_ID && r.takeKey() === SECRET, "the account's id and the new secret");
    });
  },
});
