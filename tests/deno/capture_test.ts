// The mint-window response capture: a FALLBACK read of the key from the create click's own answer, in the record that holds
// our generated label. Unit tests on plain JSON, and (with KEYSTAND_PW_CORE, KEYSTAND_PW_ALL=1) the runner on stand-in pages.
// Key-like strings are obviously fake parts joined at runtime.
// deno-lint-ignore-file no-explicit-any
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { keepBody, keyFromCapture } from "../../src/playwright/capture.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { keyish, runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const LABEL = "ks-k7f2-myapp";
const K1 = "sk_" + "fakeOne7Qm2Xv9Rt4Bn6Hc3";
const K2 = "sk_" + "fakeTwo5Lp8Zd1Wg6Yj4Ns0";
const J = JSON.stringify;

Deno.test("capture: the one key-shaped field in our label's record is the key, and the record's id is the pointer", () => {
  const got = keyFromCapture([J({ data: { id: "key_8841", name: LABEL, secret: K1, last4: "ab12cd" } })], LABEL);
  assertEquals(got, { key: K1, id: "key_8841" });
});
Deno.test("capture: a key in the parent of the record that holds our label counts; a list of other keys never does", () => {
  assertEquals(keyFromCapture([J({ key: { id: "k9", name: LABEL }, secret: K1 })], LABEL)?.key, K1);
  // our record inside a list: the climb stops at the element, the other element's key is not ours
  assertEquals(
    keyFromCapture([J({ keys: [{ id: "a", name: "other", secret: K2 }, { id: "b", name: LABEL }] })], LABEL),
    null,
  );
});
Deno.test("capture: session, refresh and csrf tokens, ids and uuids are never the key", () => {
  const rec = {
    name: LABEL,
    sessionToken: "sess" + "AAAA1111BBBB2222CCCC3333",
    refresh_token: "refr" + "AAAA1111BBBB2222CCCC3333",
    csrfToken: "csrf" + "AAAA1111BBBB2222CCCC3333",
    id: "11111111-2222-4333-8444-555555555555",
  };
  assertEquals(keyFromCapture([J(rec)], LABEL), null);
  assertEquals(keyFromCapture([J({ ...rec, token: K1 })], LABEL)?.key, K1);
});
Deno.test("capture: two key-shaped fields, or no label in the record, or two records that disagree, is no key", () => {
  assertEquals(keyFromCapture([J({ name: LABEL, a: K1, b: K2 })], LABEL), null);
  assertEquals(keyFromCapture([J({ name: "someone else", secret: K1 })], LABEL), null);
  assertEquals(keyFromCapture([J({ name: LABEL, secret: K1 }), J({ name: LABEL, secret: K2 })], LABEL), null);
  assertEquals(keyFromCapture(["not json " + K1 + LABEL], LABEL), null);
  assertEquals(keyFromCapture([J({ name: LABEL, secret: K1 })], ""), null);
});
Deno.test("capture: the before-set and the recipe's prefix are honoured; only bodies that name our label are kept", () => {
  assertEquals(keyFromCapture([J({ name: LABEL, secret: K1 })], LABEL, { before: new Set([K1]) }), null);
  assertEquals(keyFromCapture([J({ name: LABEL, secret: K1 })], LABEL, { prefix: "pk_" }), null);
  assertEquals(keepBody(J({ name: "x", secret: K1 }), LABEL), null);
  assertEquals(typeof keepBody(J({ name: LABEL }), LABEL), "string");
  assertEquals(keepBody(" ".repeat(600 * 1024) + LABEL, LABEL), null);
});

// ---- the runner, on stand-in pages ----
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const plan = planRecipe({
  format: "keystand.recipe/2",
  site: "capt",
  domains: ["capt.test"],
  startUrl: "https://capt.test/keys",
  loginPatterns: ["/login"],
  steps: [
    { type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } },
    { type: "customStep", name: "keystand.readKey", parameters: { prefix: "sk_" } },
  ],
  // deno-lint-ignore no-explicit-any
} as any);
const page = (shown: string[]) =>
  `<!doctype html><title>t</title><button id=mk>Create Token</button><div id=o></div>
  <script>mk.onclick=async()=>{ await fetch('/api/keys',{method:'POST'});
    o.innerHTML=${J(shown.map((k) => `<code>${k}</code>`).join(" "))}; };</script>`;

async function run(shown: string[], api: unknown) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    const ctx = (s.page as any).context();
    await ctx.route(
      "https://capt.test/api/keys",
      (r: any) => r.fulfill({ status: 200, contentType: "application/json", body: J(api) }),
    );
    await ctx.route(
      "https://capt.test/keys",
      (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: page(shown) }),
    );
    await s.page.goto("https://capt.test/keys");
    return await runPlan(s.page, plan, { mode: "mint", label: LABEL, approveMint: () => Promise.resolve(true) });
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name:
    "capture (runner): the page shows two key-like strings, the label's response record holds one: that one, and its id",
  ignore: !HAVE,
  async fn() {
    const r = await run([K1, K2], { data: { id: "key_8841", name: LABEL, secret: K2 } });
    assertEquals(r.status, "minted", String(r.error));
    assertEquals(r.siteKeyIdHint, "key_8841");
    assert(!J({ ...r, takeKey: 0 }).includes(K2), "the key is not in the result");
    assertEquals(r.takeKey(), K2);
  },
});

pwTest({
  name: "capture (runner): a response without our label is not used: the same refusal as before",
  ignore: !HAVE,
  async fn() {
    const r = await run([K1, K2], { data: { id: "key_8841", name: "someone else", secret: K2 } });
    assertEquals(r.status, "error");
    assert(/not guessing/.test(r.error!), String(r.error));
    assertEquals(r.takeKey(), null);
    assert(!J(r).includes(K2));
  },
});

pwTest({
  name: "capture (runner): when the page read succeeds the response is not consulted",
  ignore: !HAVE,
  async fn() {
    const r = await run([K1], { data: { id: "key_8841", name: LABEL, secret: K2 } });
    assertEquals(r.status, "minted", String(r.error));
    assertEquals(r.siteKeyIdHint, undefined);
    assertEquals(r.takeKey(), K1);
  },
});

Deno.test("keyish: a key under 20 characters counts only by the site's own strict regex (Segmind SG_ + 16 hex)", () => {
  const RX = "SG_[0-9a-f]{16}";
  const short = "SG_0123456789abcdef"; // made up, 19 characters
  const page = `Your new API key\n${short}\nCopy it now: it is shown once. ks-test-blcm created`;
  assertEquals(keyish(page, null), [], "the generic shape alone: 20+ characters");
  assertEquals(keyish(page, RX), [short]);
  // a word, a name or a cut token never fits the regex in full
  assertEquals(keyish("SG_0123456789abcde Internationalize SG_0123456789ABCDEF", RX), []);
  // never a 19-character slice of a longer token (that one is the generic shape's to judge)
  assertEquals(keyish("SG_0123456789abcdefa", RX), ["SG_0123456789abcdefa"]);
  // long keys still come from the generic shape, short regex or not
  const long = "sk_made_up_0123456789abcdefABCDEF";
  assertEquals(keyish(`x ${long} y`, RX), [long]);
});

Deno.test("keyish (1.1.8, B64_WHOLE): a prefixed key that ends in base64 is read whole, only with the recipe's prefix", () => {
  const k = "teable_acc1a2B3c4D5e6F7g8H_Zm9v+YmFy/YmF6cXV4MTIzNDU2Nzg5MA==";
  const page = `Your new token ${k} copy it now`;
  assertEquals(keyish(page, null, "teable_"), [k]);
  // no prefix: the old reading (KEYISH cuts at the first + / =), never a new candidate
  assertEquals(keyish(page, null).includes(k), false);
  // another prefix: no whole run added
  assertEquals(keyish(page, null, "sk-").includes(k), false);
  // a URL that starts with the prefix is never a key
  assertEquals(keyish("teable_x1/https://a.b/c+d=1234567890", null, "teable_").some((m) => m.includes("//")), false);
  // a key with no base64 tail reads exactly as before
  const plain = "teable_abcdef0123456789abcdef";
  assertEquals(keyish(`t ${plain} t`, null, "teable_"), keyish(`t ${plain} t`, null));
});
