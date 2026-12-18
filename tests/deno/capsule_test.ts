// The failure record ("capsule"): scrubbed words only, written only where the dev log is on, mode 0600, never in a result.
// deno-lint-ignore-file no-explicit-any
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots } from "./_helpers.ts";
import { buildCapsule, CAPSULE_DIR, scrubWords, writeCapsule } from "../../src/core/capsule.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

allowTestRoots();
const KEYISH = "sk_" + "fakeOne7Qm2Xv9Rt4Bn6Hc3Wd8";

Deno.test("capsule scrub: key-like strings, emails, digit runs and URL paths and queries are removed", () => {
  assertEquals(scrubWords(`Copy ${KEYISH}`), "Copy");
  assertEquals(scrubWords("Sign in as me.person@example.org"), "Sign in as");
  assertEquals(scrubWords("Order 12345678 of 3 items"), "Order of 3 items");
  assertEquals(scrubWords("Open https://app.example.com/acme-corp/keys?token=abc123&x=1#frag now"), "Open now");
  assertEquals(scrubWords("go to /org/acme/settings?tab=keys please"), "go to please");
  assertEquals(scrubWords("a1b2c3d4e5f6g7h8"), "");
  assertEquals(scrubWords("AAAAAAAAAAAAAAAAAAAAAAAA"), "");
  assertEquals(scrubWords("Create API key"), "Create API key");
  assertEquals(scrubWords(null), "");
});

Deno.test("capsule: built from words only; counts are clamped; inputs are kinds, never values", () => {
  const c = buildCapsule({
    domain: "Capt.TEST",
    step: 3,
    goal: "mint",
    status: "error",
    where: "keys",
    stop: `step 3: no new key appeared ${KEYISH} for me@example.org`,
    snap: {
      controls: ["Create Token", `Copy ${KEYISH}`, "me@example.org", "Sign in with Google"],
      counts: { buttons: 4, links: 1e9, inputs: 2, dialogs: 1, iframes: 0, forms: 1 },
      inputKinds: ["text", "password", "weird"],
      signs: { captcha: false },
    },
  });
  const text = JSON.stringify(c);
  assert(!text.includes(KEYISH) && !text.includes("example.org") && !text.includes("@"), text);
  assertEquals(c.domain, "capt.test");
  assertEquals((c as any).counts.links, 999);
  assertEquals((c as any).inputs, { text: 1, password: 1, other: 1 });
  assertEquals(c.screen, "password-form");
  assertEquals((c as any).controls, ["Create Token", "Copy", "Sign in with Google"]);
});

Deno.test("capsule: written only where the dev log is on, mode 0600", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-capsule-" });
  try {
    const c = buildCapsule({
      domain: "capt.test",
      step: 1,
      goal: "mint",
      status: "error",
      where: "other",
      stop: null,
      snap: null,
    });
    assertEquals(await writeCapsule(home, c), false); // no devlog.jsonl: nothing at all
    assertEquals(await Deno.stat(`${home}/${CAPSULE_DIR}`).then(() => true, () => false), false);
    await Deno.writeTextFile(`${home}/devlog.jsonl`, "");
    assertEquals(await writeCapsule(home, c), true);
    const files = [...Deno.readDirSync(`${home}/${CAPSULE_DIR}`)];
    assertEquals(files.length, 1);
    if (Deno.build.os !== "windows") {
      assertEquals((await Deno.stat(`${home}/${CAPSULE_DIR}/${files[0].name}`)).mode! & 0o777, 0o600);
    }
  } finally {
    await Deno.remove(home, { recursive: true });
  }
});

// ---- the runner on a stand-in page ----
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const plan = planRecipe({
  format: "keystand.recipe/2",
  site: "capsd",
  domains: ["capsd.test"],
  startUrl: "https://capsd.test/keys",
  loginPatterns: ["/login"],
  steps: [{ type: "customStep", name: "keystand.mint", parameters: { selectors: [["aria/Create Token"]] } }],
  // deno-lint-ignore no-explicit-any
} as any);
const PAGE =
  `<!doctype html><title>t</title><h1>Welcome ${KEYISH}</h1><a href="/acme-corp/billing?id=99887766">Billing</a>
  <input value="me@example.org" type=email><button>Continue with Google</button>`;

async function runStopped(home: string) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    await (s.page as any).context().route(
      "https://capsd.test/**",
      (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: PAGE }),
    );
    await s.page.goto("https://capsd.test/keys");
    return await runPlan(s.page, plan, { mode: "canary", home, stepTimeoutMs: 1500 });
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name:
    "capsule (runner): a stopped run writes one scrubbed capsule where the dev log is on, none where it is off, and none in the result",
  ignore: !HAVE,
  async fn() {
    const home = await Deno.makeTempDir({ prefix: "keystand-capsule-" });
    try {
      const off = await runStopped(home);
      assert(off.status !== "minted" && off.status !== "canary-ok", off.status);
      assertEquals(await Deno.stat(`${home}/${CAPSULE_DIR}`).then(() => true, () => false), false);
      await Deno.writeTextFile(`${home}/devlog.jsonl`, "");
      const on = await runStopped(home);
      assert(on.status === off.status, on.status);
      const files = [...Deno.readDirSync(`${home}/${CAPSULE_DIR}`)];
      assertEquals(files.length, 1);
      const text = await Deno.readTextFile(`${home}/${CAPSULE_DIR}/${files[0].name}`);
      const c = JSON.parse(text);
      assertEquals(c.domain, "capsd.test");
      assertEquals(c.step, 0);
      assertEquals(c.goal, "mint");
      assert(c.controls.includes("Continue with Google") && c.controls.includes("Billing"), text);
      assert(!/example\.org|acme|99887766|fakeOne/.test(text), text);
      assert(!JSON.stringify(on).includes("capsule") && !JSON.stringify(on).includes(CAPSULE_DIR));
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
});
