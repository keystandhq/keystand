// Regenerate-only one-key sites (twelvedata, comet, gnews: no delete, no name field, only a Regenerate button). The
// maintainer's rule: regenerate IS rotate. `keystand rotate` presses Regenerate once (that is the mint click), reads the new
// key, checks it, delivers it, proves the old value dead, then clears the old copies. `revoke` refuses (no_delete_regenerate_only)
// and `get` never presses it. Unit tests on fakes (Rotator hooks, the helper's routes with dispatch captured) and, when
// KEYSTAND_PW_CORE is set, the runner on stand-in pages in a real Chromium. Placeholder keys only.
// deno-lint-ignore-file no-explicit-any
import { EXT_GET_PARITY_ENGINE } from "../../src/core/recipe/features.ts";
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import { fakeTest } from "./_fakes.ts";
import { both, flowOf, type World } from "./_flowkit.ts";
import { pwTest } from "./_pw_tier.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { lintV2 } from "../../src/core/recipe/lint_v2.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";
import { recipeMinEngine } from "../../src/core/recipe/features.ts";
import { createRecipe, revokeJobArgs } from "../../src/helper/sitekeys.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { flowFor, getRoute, revokeWith } from "../../src/helper/phase4.ts";
import { startHelper } from "../../src/helper/server.ts";
import { type Flow, result } from "../../src/helper/flow.ts";
import { DAY, Rotator, type RotatorInit } from "../../src/helper/rotate.ts";
import { Secret } from "../../src/helper/stores/base.ts";
import { planRecipe } from "../../src/playwright/plan.ts";
import { runPlan } from "../../src/playwright/run.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

allowTestRoots();
type Obj = Record<string, any>;
const hexu = () => crypto.randomUUID().replaceAll("-", "");
const KEY = "rgk_" + hexu() + "M3" + hexu().slice(0, 10);
const KEY2 = "rgk_" + hexu() + "N4" + hexu().slice(0, 10);
const T0 = Date.UTC(2026, 11, 18, 12, 0, 0);

const regen = (): Obj => ({
  site: "twelvedata",
  domains: ["twelvedata.com", "api.twelvedata.com"],
  envVar: "TWELVEDATA_API_KEY",
  startUrl: "https://twelvedata.com/account/api-keys",
  keysPage: "https://twelvedata.com/account/api-keys",
  steps: [
    { action: "click", text: "Reveal", mints: true },
    { action: "readKey", prefix: null, selector: "tbody tr input[type='text']", existing: true },
  ],
  check: { url: "https://api.twelvedata.com/price?symbol=AAPL", header: "Authorization", value: "apikey {key}" },
  learnedBy: "maintainer",
  verified: { level: "canary" },
  oneKey: true,
  regenerate: {
    url: "https://twelvedata.com/account/api-keys",
    button: "Regenerate API key",
    confirm: "Yes, regenerate",
    keySelector: "#newkey",
  },
});
const errs = (r: Obj) => lintV1(r, "twelvedata")[0];
const has = (e: string[], s: string) => e.some((x) => x.includes(s));

// ---------------------------------------------------------------- lint, engine row, the run's steps
Deno.test("regenerate: the lint accepts oneKey + regenerate (v1 and v2) and refuses the wrong shapes", () => {
  assertEquals(errs(regen()), []);
  const v2 = lintV2(v1ToV2(regen()), "twelvedata")[0].filter((x: string) => !/registry|tier/.test(x));
  assertEquals(v2, []);
  const t = (f: (r: Obj) => void, want: string) => {
    const r = regen();
    f(r);
    assert(has(errs(r), want), `${want}: ${JSON.stringify(errs(r))}`);
  };
  t((r) => delete r.oneKey, "regenerate: only with oneKey");
  t((r) => (r.create = { url: "https://twelvedata.com/x", submit: "Create" }), "not with create");
  t((r) => (r.revoke = { rowButton: "Delete", confirmButton: "Delete" }), "not with a revoke block");
  t((r) => delete r.regenerate.button, "regenerate.button");
  t((r) => (r.regenerate.url = "https://evil.test/x"), "regenerate.url");
  t((r) => (r.regenerate.wat = 1), "unknown field 'wat'");
  t((r) => (r.regenerate.nativeConfirm = "sure it is"), "not with confirm");
  t((r) => {
    delete r.regenerate.confirm;
    r.regenerate.nativeConfirm = "ok";
  }, "regenerate.nativeConfirm");
  const ok = regen();
  delete ok.regenerate.confirm;
  ok.regenerate.nativeConfirm = "Regenerate your API key?";
  assertEquals(errs(ok), []);
  assertEquals(recipeMinEngine(regen()), 14, "the Playwright runner implements it; the engine row says so");
});

Deno.test("regenerate: createRecipe makes the run: the confirm is the one mints click; get's own steps never press it", () => {
  const r = regen();
  const [cr, why] = createRecipe(r);
  assertEquals(why, null);
  assertEquals(cr!.steps.map((s: Obj) => [s.action, s.text ?? null, s.mints ?? null]), [
    ["goto", null, null],
    ["click", "Regenerate API key", null],
    ["click", "Yes, regenerate", true],
    ["readKey", null, null],
  ]);
  assertEquals(cr!.steps[3].selector, "#newkey");
  assertEquals(cr!.steps[3].existing, undefined, "a new key, not the existing one");
  // no confirm: the button itself is the one mints click
  delete r.regenerate.confirm;
  const [one] = createRecipe(r);
  assertEquals(one!.steps.filter((s: Obj) => s.mints === true).map((s: Obj) => s.text), ["Regenerate API key"]);
  assertEquals(one!.steps.length, 3);
  // the recipe's own steps (what `get` runs) never name Regenerate
  assert(!JSON.stringify(regen().steps).toLowerCase().includes("regenerate"));
  // a v2 recipe gets v2 steps
  const [c2] = createRecipe(v1ToV2(regen()));
  assert(c2!.steps.every((s: Obj) => typeof s.type === "string"));
  // the native confirm is answered only in the rotation's run
  const n = regen();
  delete n.regenerate.confirm;
  n.regenerate.nativeConfirm = "Regenerate your API key?";
  assertEquals(planRecipe(v1ToV2(n) as any).nativeConfirm, undefined, "a get never answers it");
  assertEquals(planRecipe(createRecipe(v1ToV2(n))[0] as any).nativeConfirm, "Regenerate your API key?");
  // without a regenerate block a one-key recipe still needs its create block
  assertEquals(createRecipe({ ...regen(), regenerate: undefined })[0], null);
});

// ---------------------------------------------------------------- the rotation (Rotator, fake hooks)
interface RW extends World {
  fl: Flow;
  oldId: string;
  log: string[];
  mintCalls: { create?: boolean }[];
  mintAnswer: "ok" | "error" | "unstarted";
  checkNew: boolean | null;
  checkOld: boolean | null;
  notReady: string | null;
  snaps: Record<string, any>;
}

async function setup(w0: World): Promise<RW> {
  const fl = await flowOf(w0);
  const r = await fl.get("twelvedata", {
    varName: "TWELVEDATA_API_KEY",
    envFile: `${w0.proj}/.env`,
    to: "env",
    mint: () => Promise.resolve({ key: KEY }),
    label: "svc",
  });
  assertEquals(r.status, "ok", JSON.stringify(r));
  return Object.assign(w0, {
    fl,
    oldId: r.key_id,
    log: [] as string[],
    mintCalls: [],
    mintAnswer: "ok" as RW["mintAnswer"],
    checkNew: true as boolean | null,
    checkOld: false as boolean | null,
    notReady: null,
    snaps: {},
  });
}
const envText = (w: RW) => Deno.readTextFile(`${w.proj}/.env`);
const old = async (w: RW) => (await w.fl.ledger.get(w.oldId))!;

function hooks(w: RW): RotatorInit {
  return {
    regenerateReady: () => Promise.resolve(w.notReady),
    mint: async (o, label, mo) => {
      w.log.push("mint");
      w.mintCalls.push({ create: mo?.create });
      const x = await old(w);
      w.snaps.atMint = { status: x.status, state: x.rotation?.state, mode: x.rotation?.mode, env: await envText(w) };
      if (w.mintAnswer === "unstarted") {
        return Object.assign(result("needs_human", { site: o.site }), { unstarted: true });
      }
      if (w.mintAnswer === "error") return result("error", { site: o.site, error: "the new key wasn't on the page" });
      return await w.fl.importKey(o.site, new Secret(KEY2), { varName: o.var, label });
    },
    check: (e) => {
      w.log.push(e.id === w.oldId ? "check-old" : "check-new");
      return Promise.resolve(e.id === w.oldId ? w.checkOld : w.checkNew);
    },
    revoke: (e) => {
      w.log.push("revoke");
      return Promise.resolve(result("ok", { site: e.site }));
    },
    revokeSite: (e) => {
      w.log.push("revokeSite");
      return Promise.resolve(result("ok", { site: e.site }));
    },
    lastUsed: () => Promise.resolve(null),
    recipes: { twelvedata: regen() },
    clock: () => T0,
  };
}
async function rotate(w: RW, o: Obj = {}) {
  const res = await new Rotator(w.fl, hooks(w)).rotate(await old(w), { repo: w.proj, grace: 3 * DAY, ...o });
  for (const t of [JSON.stringify(res), JSON.stringify(await w.ledger.load())]) {
    for (const k of [KEY, KEY2]) assert(!t.includes(k) && !t.includes(k.slice(6, -6)), "a key leaked");
  }
  return res;
}

both(
  "regenerate rotate: one press (the mint), new key checked, old value proved dead, then delivered and cleared",
  async (w0) => {
    const w = await setup(w0);
    const res = await rotate(w);
    assertEquals(res.status, "ok", JSON.stringify(res));
    assertEquals(
      w.log,
      ["mint", "check-new", "check-old"],
      "no site revoke, no full revoke: Regenerate was the one act",
    );
    assertEquals(w.mintCalls, [{ create: true }], "made once, through the regenerate run");
    assertEquals([w.snaps.atMint.status, w.snaps.atMint.state, w.snaps.atMint.mode], [
      "retiring",
      "creating",
      "regenerate",
    ]);
    assert(
      w.snaps.atMint.env.includes(`TWELVEDATA_API_KEY=${KEY}`),
      "the old copy stays until the new key is delivered",
    );
    assert((await envText(w)).includes(`TWELVEDATA_API_KEY=${KEY2}`));
    assert(!(await envText(w)).includes(KEY));
    const o = await old(w);
    assertEquals([o.status, o.rotation.state, o.rotation.mode], ["revoked", "finished", "regenerate"]);
    assert((res.notes ?? []).some((n: string) => n.includes("Regenerate replaced it")), JSON.stringify(res.notes));
  },
);

both(
  "regenerate rotate: a new key that fails its check is kept; the old copies stay; nothing is retried",
  async (w0) => {
    const w = await setup(w0);
    w.checkNew = false;
    const res = await rotate(w);
    assertEquals(res.status, "error");
    assertEquals(w.mintCalls.length, 1);
    assert(!w.log.includes("check-old"));
    assert((await envText(w)).includes(`TWELVEDATA_API_KEY=${KEY}`));
  },
);

both(
  "regenerate rotate: an old key that still works after the press is reported; its copies are not cleared",
  async (w0) => {
    const w = await setup(w0);
    w.checkOld = true;
    const res = await rotate(w);
    assertEquals(res.status, "error", JSON.stringify(res));
    assert(String(res.error).includes("still works"));
    assert((await envText(w)).includes(`TWELVEDATA_API_KEY=${KEY}`), "the old copy is untouched");
    assertEquals((await old(w)).rotation.state, "create-failed");
    assertEquals(w.mintCalls.length, 1);
  },
);

both(
  "regenerate rotate: no check for the old value: the site's own rule is noted and the rotation completes",
  async (w0) => {
    const w = await setup(w0);
    w.checkOld = null;
    const res = await rotate(w);
    assertEquals(res.status, "ok", JSON.stringify(res));
    assert((res.notes ?? []).some((n: string) => n.includes("wasn't proved by a check")));
  },
);

both(
  "regenerate rotate: a failed read after the press is reported and never retried; the pending row stays",
  async (w0) => {
    const w = await setup(w0);
    w.mintAnswer = "error";
    const res = await rotate(w);
    assertEquals([res.status, res.exit], ["error", 1]);
    assertEquals(w.mintCalls.length, 1, "Regenerate is never pressed a second time");
    assert(String(res.human?.action ?? "").includes("Regenerate was pressed once"), JSON.stringify(res.human));
    const o = await old(w);
    assertEquals([o.status, o.rotation.state], ["retiring", "create-failed"]);
    assert((await envText(w)).includes(`TWELVEDATA_API_KEY=${KEY}`));
    const again = await new Rotator(w.fl, hooks(w)).resume(o, { cwd: w.proj });
    assertEquals(again.status, "needs_human");
    assertEquals(w.mintCalls.length, 1, "--resume never presses it again");
    assert(!w.log.includes("revokeSite") && !w.log.includes("revoke"));
  },
);

both("regenerate rotate: a refusal before the run (nothing pressed) puts the old key back to active", async (w0) => {
  const w = await setup(w0);
  w.mintAnswer = "unstarted";
  const res = await rotate(w);
  assertEquals(res.status, "needs_human", JSON.stringify(res));
  const o = await old(w);
  assertEquals([o.status, o.rotation.state], ["active", "aborted"]);
  assert((await envText(w)).includes(`TWELVEDATA_API_KEY=${KEY}`));
});

both(
  "regenerate rotate: where the extension is the browser, it refuses before the pending row or any press",
  async (w0) => {
    const w = await setup(w0);
    w.notReady = "runs only through Playwright: keystand pair playwright. Nothing was clicked";
    const res = await rotate(w);
    assertEquals(res.status, "needs_human");
    assertEquals(w.mintCalls, []);
    const o = await old(w);
    assertEquals(o.status, "active");
    assert(!o.rotation, "no pending row was written");
  },
);

// ---------------------------------------------------------------- the helper's routes: get, create, revoke
async function capturingHelper(home: string, reply: (cmd: string, args: Obj) => Obj) {
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/recipes/twelvedata.json`, JSON.stringify(regen()));
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${home}/none`, feedDir: `${kr}/feed`, bundled: null },
    registry: JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`)),
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
  });
  const sent: { cmd: string; args: Obj; o: Obj }[] = [];
  const PROFILE = "tester@example.com";
  (h as any).route = () => Promise.resolve({ target: PROFILE, error: null });
  h.engines.set(PROFILE, ENGINE);
  h.workers.set(PROFILE, Date.now());
  (h as any).dispatch = (cmd: string, args: Obj, o: Obj = {}) => {
    sent.push({ cmd, args: structuredClone(args), o });
    if (cmd === "approve") return Promise.resolve({ data: { approved: true } });
    return Promise.resolve(reply(cmd, args));
  };
  return { h, kr, sent };
}
async function project(home: string, name: string) {
  const proj = `${home}/${name}`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  await Deno.writeTextFile(`${proj}/.gitignore`, ".env\n");
  return proj;
}
const getAnswer = (): Obj => ({
  key: KEY,
  account: "me@example.com",
  newRows: [],
  sawBefore: true,
  rowDisplays: [],
  listUrl: "https://twelvedata.com/account/api-keys",
  signin: [],
});

fakeTest(
  "regenerate: get reads the existing key and never presses Regenerate; revoke refuses and clicks nothing",
  async (f) => {
    const { h, kr, sent } = await capturingHelper(f.home, (cmd) => cmd === "get" ? getAnswer() : { data: {} });
    try {
      const proj = await project(f.home, "td");
      const [code, body] = await getRoute(h, {
        site: "twelvedata",
        env: `${proj}/.env`,
        cwd: proj,
        label: "keystand-x",
      });
      assertEquals(code, 200, JSON.stringify(body));
      const job = sent.find((x) => x.cmd === "get")!;
      assert(
        !JSON.stringify(job.args.recipe.steps).toLowerCase().includes("regenerate"),
        "get's job never carries the Regenerate button",
      );
      assert(!JSON.stringify(body).includes(KEY));
      // engine 20 (docs/extension-parity.md): an older extension is told to update, unstarted; an engine-20 one gets the
      // rotation's create run (regenerating), its Regenerate press the one mints click
      const rot = { site: "twelvedata", env: `${proj}/.env`, cwd: proj, create: true, new: true, label: "keystand-y" };
      h.engines.set("tester@example.com", EXT_GET_PARITY_ENGINE - 2);
      const [c2, b2] = await getRoute(h, rot);
      assertEquals(c2, 409, JSON.stringify(b2));
      assert(String(b2.error).includes(`needs Keystand engine ${EXT_GET_PARITY_ENGINE}`), JSON.stringify(b2));
      assertEquals(sent.filter((x) => x.cmd === "get").length, 1, "no second job was sent to an older extension");
      h.engines.set("tester@example.com", ENGINE);
      await getRoute(h, { ...rot, label: "keystand-z" });
      const rjob = sent.filter((x) => x.cmd === "get")[1];
      assert(rjob, "the rotation's job went to the engine-20 extension");
      assertEquals(rjob.args.recipe.regenerating, true);
      assertEquals(rjob.o.minEngine >= EXT_GET_PARITY_ENGINE, true);
      assertEquals(
        rjob.args.recipe.steps.filter((x: Obj) => x.mints === true || x.parameters?.mints === true).length,
        1,
      );
      sent.splice(0, sent.length, ...sent.filter((x) => x.cmd !== "get" || x === job));
      // revoke: refused for every flag, with the reason, before any approval or job
      const fl = await flowFor(kr);
      try {
        const id = (await fl.ledger.load()).find((x: Obj) => x.site === "twelvedata")!.id;
        sent.length = 0;
        for (const b of [{}, { yes: true }, { replace: true, siteOnly: true }]) {
          const [st, out] = await revokeWith(h, { id, driver: "agent", ...b }, false);
          assertEquals(st, 200);
          assertEquals([out.status, out.reason], ["error", "no_delete_regenerate_only"], JSON.stringify(out));
          assert(String(out.error).includes("keystand rotate"));
          assert(!JSON.stringify(out).includes(KEY));
        }
        assertEquals(sent.map((x) => x.cmd), [], "nothing was approved, queued or clicked");
        assertEquals((await fl.ledger.get(id))!.status, "active");
        assert(revokeJobArgs((await fl.ledger.get(id))!, regen(), null)[2] !== null, "the recipe has no revoke either");
      } finally {
        (fl.ledger.inner as any).close?.();
      }
    } finally {
      await h.stop();
    }
  },
);

// ---------------------------------------------------------------- the runner in a real Chromium, on stand-in pages
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const PAGE = (n: { confirm: boolean; native?: boolean; breakRead?: boolean }) =>
  `<!doctype html><body>
<h1>API keys</h1><p>Your account has one key. Regenerate replaces it and the old one stops working at once.</p>
<input id=cur type=text readonly value="............">
<button id=regen>Regenerate API key</button>
<div id=dlg role=dialog hidden><p>Regenerate? The old key stops working.</p><button id=yes>Yes, regenerate</button><button id=no>Cancel</button></div>
<div id=out></div>
<script>
window.presses = 0;
function done() {
  window.presses++;
  fetch('/pressed', { method: 'POST' });
  ${
    n.breakRead ? "" : `setTimeout(() => {
    const i = document.createElement('input'); i.id = 'newkey'; i.type = 'text'; i.readOnly = true; i.value = '${KEY2}';
    document.getElementById('out').appendChild(i);
  }, 150);`
  }
}
document.getElementById('regen').onclick = () => {
  ${
    n.confirm
      ? "document.getElementById('dlg').hidden = false;"
      : n.native
      ? "if (confirm('Regenerate your API key now?')) done();"
      : "done();"
  }
};
document.getElementById('yes').onclick = () => { document.getElementById('dlg').hidden = true; done(); };
document.getElementById('no').onclick = () => { document.getElementById('dlg').hidden = true; };
</script></body>`;

async function runRegenerate(html: string, r: Obj): Promise<{ res: any; key: string | null; presses: number }> {
  const dir = await Deno.makeTempDir({ prefix: "keystand-regen-" });
  const s = await launchFresh(dir);
  try {
    const ctx = (s.page as any).context();
    let presses = 0; // counted by the stand-in server: the page may be navigated away from after the run
    await ctx.route("https://twelvedata.com/**", (rt: any) => {
      if (new URL(rt.request().url()).pathname === "/pressed") {
        presses++;
        return rt.fulfill({ status: 204 });
      }
      return rt.fulfill({ status: 200, contentType: "text/html", body: html });
    });
    const [cr] = createRecipe(v1ToV2(r));
    const plan = planRecipe(cr as any);
    const res = await runPlan(s.page as any, plan, {
      mode: "mint",
      label: "keystand-x",
      approveMint: () => Promise.resolve(true),
    });
    const key = res.takeKey();
    await (s.page as any).waitForTimeout(500);
    return { res, key, presses };
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name: "regenerate (real Chromium): the button opens the dialog, the confirm is pressed once, the new key is read",
  ignore: !HAVE,
  async fn() {
    const { res, key, presses } = await runRegenerate(PAGE({ confirm: true }), regen());
    assertEquals(res.status, "minted", `${res.status} ${res.error ?? ""} ${JSON.stringify(res.log)}`);
    assertEquals(key, KEY2);
    assertEquals(presses, 1, "Regenerate was confirmed once");
    assert(!JSON.stringify(res).includes(KEY2), "the key is not in the run's report");
  },
});

pwTest({
  name: "regenerate (real Chromium): a native confirm is accepted only for the recipe's text; any other is Cancel",
  ignore: !HAVE,
  async fn() {
    const r = regen();
    delete r.regenerate.confirm;
    r.regenerate.nativeConfirm = "Regenerate your API key";
    const good = await runRegenerate(PAGE({ confirm: false, native: true }), r);
    assertEquals(good.res.status, "minted", `${good.res.status} ${good.res.error ?? ""}`);
    assertEquals([good.key, good.presses], [KEY2, 1]);
    r.regenerate.nativeConfirm = "Delete everything";
    const bad = await runRegenerate(PAGE({ confirm: false, native: true }), r);
    assertEquals(bad.presses, 0, "a different prompt is answered Cancel: nothing was regenerated");
    assertEquals(bad.key, null);
  },
});

pwTest({
  name: "regenerate (real Chromium): a page that never shows the new key is reported; the button is not pressed again",
  ignore: !HAVE,
  async fn() {
    const { res, key, presses } = await runRegenerate(PAGE({ confirm: true, breakRead: true }), regen());
    assert(res.status !== "minted", res.status);
    assertEquals(key, null);
    assertEquals(presses, 1, "pressed once, never retried");
  },
});
