// The revoke proof (docs/revoke-simple.md, decided 2026-12-18): which evidence decides after the delete press is
// confirmed. Pure judgement of the press's request and of the check; the runner in a real Chromium on fake pages
// (KEYSTAND_PW_CORE; KEYSTAND_PW_ALL=1); the helper's route with the runner and the check stubbed. Placeholder values only.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import * as fs from "../../src/core/fs.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";
import {
  decideProof,
  judgeRequests,
  namesOurs,
  type SeenRequest,
  uniquePart,
} from "../../src/playwright/revoke_proof.ts";
import { startHelper } from "../../src/helper/server.ts";
import { LAG_STEP_MS, RECHECK_DELAYS_MS, recheckDelays } from "../../src/playwright/revoke_proof.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { revokeRoute } from "../../src/helper/phase4.ts";
import { Flow } from "../../src/helper/flow.ts";
import { Secret } from "../../src/helper/stores/base.ts";
import { ledgerFor } from "../../src/core/db.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
allowTestRoots();
const NAME = "ks-k7f2-demo";
const ID = "key_abc12345";
const ids = { siteId: ID, label: NAME };
const req = (method: string, url: string, status = 200, body: string | null = null): SeenRequest => ({
  method,
  url,
  status,
  body,
});

// ------------------------------------------------------------------------------------------ pure
Deno.test("proof: the random part of a made name, and nothing for a person's name", () => {
  assertEquals(uniquePart("ks-k7f2-demo"), "k7f2");
  assertEquals(uniquePart("keystand-demo-k7f2"), "k7f2");
  assertEquals(uniquePart("prod-east"), null);
});

Deno.test("proof (a): a 2xx DELETE naming our id, or a POST/PATCH naming our label, is the server's word", () => {
  assertEquals(judgeRequests([req("DELETE", `https://api.demo.test/v1/keys/${ID}`, 204)], ids), "ok");
  assertEquals(judgeRequests([req("POST", "https://api.demo.test/rpc", 200, `{"name":"${NAME}"}`)], ids), "ok");
  assertEquals(judgeRequests([req("PATCH", "https://api.demo.test/rpc/k7f2/revoke", 200)], ids), "ok");
  assert(namesOurs(req("POST", "https://api.demo.test/x", 200, `{"id":"${ID}"}`), ids));
});

Deno.test("proof (a): a failed answer, a GET, or a request naming nothing of ours is not evidence", () => {
  assertEquals(judgeRequests([req("DELETE", `https://api.demo.test/v1/keys/${ID}`, 500)], ids), "none");
  assertEquals(judgeRequests([req("GET", `https://api.demo.test/v1/keys/${ID}`, 200)], ids), "none");
  assertEquals(judgeRequests([req("POST", "https://api.demo.test/analytics", 200, "{}")], ids), "none");
  // off the recipe's own domains
  assertEquals(
    judgeRequests([req("DELETE", `https://other.test/v1/keys/${ID}`, 204)], ids, (u) => u.includes("demo.test")),
    "none",
  );
});

Deno.test("proof (a): a DELETE naming a different key's id is the wrong key", () => {
  assertEquals(judgeRequests([req("DELETE", "https://api.demo.test/v1/keys/key_zzz99999", 204)], ids), "wrong-key");
  // no site id was read for ours at creation (Pulumi on a new account): the id in our own delete's address is not
  // "another key"; the check and the reloaded list decide
  assertEquals(
    judgeRequests([req("DELETE", "https://api.demo.test/v1/keys/key_zzz99999", 204)], { label: NAME }),
    "none",
  );
  assertEquals(
    judgeRequests([req("DELETE", "https://api.demo.test/v1/keys/key_zzz99999", 204)], { siteId: null, label: NAME }),
    "none",
  );
  // ours also deleted in the same press: ours wins
  assertEquals(
    judgeRequests([
      req("DELETE", "https://api.demo.test/v1/keys/key_zzz99999", 204),
      req("DELETE", `https://api.demo.test/v1/keys/${ID}`, 204),
    ], ids),
    "ok",
  );
});

Deno.test("proof: decision table (request, check, list, nothing)", () => {
  // request + check dead
  assertEquals(decideProof({ revoked: true, proof: "request" }, false), {
    done: true,
    failure: false,
    proof: "request",
  });
  // request but the key still works: a failure, stores kept
  assertEquals(decideProof({ revoked: true, proof: "request" }, true), { done: false, failure: true, proof: "check" });
  // no request, check dead
  assertEquals(decideProof({ revoked: false, proof: "unverified" }, false), {
    done: true,
    failure: false,
    proof: "check",
  });
  // list says gone, no check
  assertEquals(decideProof({ revoked: true, proof: "list" }, null), { done: true, failure: false, proof: "list" });
  // list says gone but the check says it works: failure
  assertEquals(decideProof({ revoked: true, proof: "list" }, true).failure, true);
  // nothing decisive
  assertEquals(decideProof({ revoked: false, proof: "unverified" }, null), {
    done: false,
    failure: false,
    proof: "unverified",
  });
});

// ------------------------------------------------------------------------------------------ runner, fake pages
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

/** one table with our row and another; confirming sends `fire` (a fetch the page makes), then drops our row unless `stay` */
const fake = (o: { fire?: string; broken?: boolean } = {}) =>
  `<!doctype html><title>keys</title><h1>API Keys</h1><div id=box><table><tbody>
<tr data-k=theirs><td>production</td><td><button class=del>Delete</button></td></tr>
<tr data-k=ours><td>${NAME}</td><td><button class=del>Delete</button></td></tr></tbody></table></div>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p><button id=cf>Delete key</button></div>
<script>
const gone=JSON.parse(localStorage.gone||'[]');
if (${o.broken ? "true" : "false"} && gone.length) document.body.innerHTML='<p>Something went wrong</p>';
document.querySelectorAll('tr[data-k]').forEach(r=>{ if (gone.includes(r.dataset.k)) r.remove(); });
let cur=null;
document.querySelectorAll('tr[data-k] button.del').forEach(b=>b.onclick=()=>{ cur=b.closest('tr').dataset.k; dlg.style.display='block'; });
cf.onclick=async()=>{ ${o.fire ?? ""} gone.push(cur); localStorage.gone=JSON.stringify(gone); dlg.style.display='none';
  document.querySelector('tr[data-k="'+cur+'"]').remove(); if (${
    o.broken ? "true" : "false"
  }) document.body.innerHTML='<p>Something went wrong</p>'; };
</script>`;

async function run(html: string, status = 204, siteKeyId: string | null = ID) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  try {
    // deno-lint-ignore no-explicit-any
    const page = s.page as any;
    await page.context().route("https://demo.test/**", (r: any) => {
      const u = new URL(r.request().url());
      if (u.pathname.startsWith("/api/")) return r.fulfill({ status, body: "" });
      return r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    });
    const out = await revokeRow(page, (await loadEngineSource())!, {
      url: "https://demo.test/keys",
      domains: ["demo.test"],
      name: NAME,
      ...(siteKeyId ? { siteKeyId } : {}),
      rowButton: "Delete",
      confirmButton: "Delete key",
    });
    return out as Obj;
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name:
    "proof runner: DELETE 204 naming our id is proof 'request', no list reload needed (even if the list never loads)",
  ignore: !HAVE,
  async fn() {
    const out = await run(fake({ fire: `await fetch('/api/keys/${ID}',{method:'DELETE'});`, broken: true }));
    assert(out.revoked === true && out.proof === "request", JSON.stringify(out));
  },
});

pwTest({
  name: "proof runner: no request visible, the list reloads without our row: proof 'list'",
  ignore: !HAVE,
  async fn() {
    const out = await run(fake());
    assert(out.revoked === true && out.proof === "list", JSON.stringify(out));
  },
});

pwTest({
  name: "proof runner: no request, the list never loads: unverified (nothing decisive)",
  ignore: !HAVE,
  async fn() {
    const out = await run(fake({ broken: true }));
    assert(out.unverified === true && out.proof === "unverified", JSON.stringify(out));
  },
});

pwTest({
  name: "proof runner: a DELETE naming a different key's id stops as wrong-key",
  ignore: !HAVE,
  async fn() {
    const out = await run(fake({ fire: `await fetch('/api/keys/key_zzz99999',{method:'DELETE'});` }));
    assert(out.error && out.errorInfo.kind === "wrong-key", JSON.stringify(out));
  },
});

pwTest({
  name:
    "proof runner: no site id was read for our key (Pulumi, a new account): our own delete's DELETE to an id is not the wrong key; the reloaded list proves it",
  ignore: !HAVE,
  async fn() {
    const out = await run(fake({ fire: `await fetch('/api/keys/key_zzz99999',{method:'DELETE'});` }), 204, null);
    assert(!out.error && out.revoked === true && out.proof === "list", JSON.stringify(out));
  },
});

pwTest({
  name: "proof runner: a DELETE that failed (500) is no evidence: the list decides",
  ignore: !HAVE,
  async fn() {
    const out = await run(fake({ fire: `await fetch('/api/keys/${ID}',{method:'DELETE'});` }), 500);
    assert(out.revoked === true && out.proof === "list", JSON.stringify(out));
  },
});

// ------------------------------------------------------------------------------------------ helper
const HAVE_RECIPES = (() => {
  try {
    Deno.statSync(`${ROOT}/recipes/deepgram.json`);
    return true;
  } catch {
    return false;
  }
})();

/** `check` is the answer of every check, or a list of answers one after another (the last repeats). */
async function helperRun(
  runnerData: Obj,
  checkIn: boolean | null | "none" | (boolean | null)[],
  siteRecord?: Obj,
  pointers: Obj[] = [],
) {
  const seq = Array.isArray(checkIn) ? [...checkIn] : null;
  const check = seq ? seq[0] : checkIn;
  const home = await Deno.makeTempDir({ prefix: "keystand-proof-" });
  fs.allow(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ keychain: false }));
  await Deno.writeTextFile(
    `${kr}/browser.json`,
    JSON.stringify({
      backend: "playwright",
      playwright: {
        profile: "Default",
        at: "2026-12-17T00:00:00Z",
        where: "environment",
        runner: { dir: ROOT, deno: Deno.execPath() },
      },
    }),
  );
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/deepgram.json`));
  recipe.keysPage = "https://console.deepgram.com/keys";
  recipe.revoke = { rowButton: "Delete", confirmButton: "Delete key" };
  await Deno.writeTextFile(`${kr}/recipes/deepgram.json`, JSON.stringify(recipe));
  const lg = ledgerFor(kr);
  await lg.edit((es: Obj[]) => {
    es.push({
      v: 2,
      id: "a1b2c3d4e5f6",
      site: "deepgram",
      label: "ks-k7f2-demo",
      account: null,
      status: "active",
      origin: "created",
      owner: "yours",
      source: "extension",
      sha256: "0".repeat(64),
      pointers,
      createdAt: "2026-12-18T10:00:00Z",
      siteRecord: siteRecord ?? { confidence: "certain", display: "dg_...wxyz", rowBy: "display" },
    });
  });
  const realRead = Flow.prototype.readKey;
  Flow.prototype.readKey = () => Promise.resolve(check === "none" ? null : new Secret("placeholder-not-a-key"));
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`)),
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
    sleep: () => Promise.resolve(),
    pwSpawn: () => Promise.resolve({ out: JSON.stringify(runnerData), err: "", code: 0, timedOut: false }),
  });
  // deno-lint-ignore no-explicit-any
  (h as any).verdictFor = () => {
    const a = seq ? (seq.length > 1 ? seq.shift()! : seq[0]) : check;
    return Promise.resolve([a === "none" ? null : a, null]);
  };
  try {
    const [, body] = await revokeRoute(h, { id: "a1b2c3d4e5f6", yes: true, terminal_yes: true });
    const stored = (await lg.load()).find((e: Obj) => e.id === "a1b2c3d4e5f6");
    return { body: body as Obj, stored: stored as Obj };
  } finally {
    Flow.prototype.readKey = realRead;
    await h.stop();
    (lg as Obj).close?.();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}
const ok = (data: Obj) => ({ ok: true, data: { display: "dg_...wxyz", ...data } });

Deno.test({
  name: "proof helper: DELETE 204 naming our id + check 401 => revoked, proof 'request', stores cleared",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: true, proof: "request" }), false);
    assertEquals([r.body.action, r.body.proof, r.stored.status], ["revoked", "request", "revoked"]);
  },
});

Deno.test({
  name: "proof helper: DELETE 200 but the check still answers 200 => failure, stores and ledger kept, not retried",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: true, proof: "request" }), true);
    assertEquals([r.body.status, r.body.reason, r.stored.status], ["error", "key_still_valid", "active"]);
  },
});

Deno.test({
  name: "proof helper: no request visible, check 401 => revoked, proof 'check'",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: false, unverified: true, proof: "unverified" }), false);
    assertEquals([r.body.action, r.body.proof, r.stored.status], ["revoked", "check", "revoked"]);
  },
});

Deno.test({
  name:
    "proof helper: the runner said proof-unclear, the check answered 401 => proof 'check', no proof-unclear code even when a store copy is left (Cap, robot five)",
  ignore: !HAVE_RECIPES,
  async fn() {
    // a .env copy in a project this revoke was not run from: the cleanup leaves it (partial), the site part is done
    const away = [{
      store: "env",
      loc: "env:p-00000000:DEEPGRAM_API_KEY",
      scope: { project: "p-00000000", file: ".env" },
      at: "2026-12-18T10:00:00Z",
      name: "DEEPGRAM_API_KEY",
    }];
    const r = await helperRun(
      ok({ revoked: false, unverified: true, proof: "unverified", why: "proof-unclear" }),
      false,
      undefined,
      away,
    );
    assertEquals([r.body.action, r.body.proof, r.stored.status], ["revoked", "check", "revoked"]);
    assertEquals(r.body.why, undefined, JSON.stringify(r.body));
    // nothing decisive: the code stays (a stop the dev log should see)
    const u = await helperRun(
      ok({ revoked: false, unverified: true, proof: "unverified", why: "proof-unclear" }),
      null,
    );
    assertEquals([u.body.reason, u.body.why], ["could_not_verify", "proof-unclear"]);
  },
});

Deno.test({
  name: "proof helper: no request, no check answer, the list shows our row gone => revoked, proof 'list'",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: true, proof: "list" }), "none");
    assertEquals([r.body.action, r.body.proof, r.stored.status], ["revoked", "list", "revoked"]);
  },
});

Deno.test({
  name: "proof helper: nothing decisive => unverified, stores and ledger kept",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: false, unverified: true, proof: "unverified" }), null);
    assertEquals([r.body.action, r.body.proof, r.body.reason, r.stored.status], [
      "revoked-unverified",
      "unverified",
      "could_not_verify",
      "active",
    ]);
  },
});

Deno.test({
  name: "proof helper: a DELETE naming a different key => needs_human wrong_key, nothing deleted",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun({
      ok: false,
      error: "Not confirmed: wrong",
      errorInfo: { kind: "wrong-key", step: null, action: "revoke" },
    }, "none");
    assertEquals([r.body.status, r.body.reason, r.stored.status], ["needs_human", "wrong_key", "active"]);
  },
});

// ------------------------------------------------------------------------------------------ both branches
pwTest({
  name:
    "row identity + proof: row found by site id (renamed on the site), press, DELETE 204 naming the id, check 401 => revoked, create-response, proof request",
  ignore: !HAVE || !HAVE_RECIPES,
  async fn() {
    const html = fake({ fire: `await fetch('/api/keys/${ID}',{method:'DELETE'});` })
      .replace(`<td>${NAME}</td>`, `<td>renamed on the site <a href="/keys/${ID}">open</a></td>`);
    const out = await run(html);
    assert(out.revoked === true && out.proof === "request" && out.by === "id", JSON.stringify(out));
    const r = await helperRun(
      { ok: true, data: { display: "dg_...wxyz", ...out } },
      false,
      { confidence: "certain", display: "dg_...wxyz", siteKeyId: ID, rowBy: "siteKeyId", matchedBy: "create-response" },
    );
    assertEquals([r.body.action, r.body.proof, r.stored.status], ["revoked", "request", "revoked"]);
    assertEquals(r.stored.siteRecord.matchedBy, "create-response");
    assertEquals(r.stored.siteRecord.siteKeyId, ID);
  },
});

Deno.test({
  name: "proof helper: check valid at once, 401 after a recheck => revoked, proof 'check', stores cleared",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: true, proof: "request" }), [true, true, false]);
    assertEquals([r.body.action, r.body.proof, r.stored.status], ["revoked", "check", "revoked"]);
    assert(String(r.body.notes).includes("after recheck"), JSON.stringify(r.body.notes));
  },
});

Deno.test({
  name: "proof helper: valid through every recheck => key_still_valid, stores and ledger kept",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: true, proof: "request" }), [true]);
    assertEquals([r.body.status, r.body.reason, r.body.proof, r.stored.status], [
      "error",
      "key_still_valid",
      "check",
      "active",
    ]);
  },
});

Deno.test({
  name: "proof helper: DELETE 204 + immediate valid + later 401 => revoked",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(ok({ revoked: true, proof: "request" }), [true, false]);
    assertEquals([r.body.action, r.stored.status], ["revoked", "revoked"]);
  },
});

Deno.test("recheck: waits 3, 8, 15 s, 26 s in all", () => {
  assertEquals([...RECHECK_DELAYS_MS], [3000, 8000, 15000]);
});

Deno.test("recheck (1.1.8): revoke.checkLag stretches the waits to that many seconds, 30 s apart; nothing else does", () => {
  assertEquals(recheckDelays({}), [...RECHECK_DELAYS_MS]);
  assertEquals(recheckDelays({ revoke: { checkLag: 20 } }), [...RECHECK_DELAYS_MS]); // under 30: ignored
  assertEquals(recheckDelays({ revoke: { checkLag: 900 } }), [...RECHECK_DELAYS_MS]); // over 600: ignored
  assertEquals(recheckDelays({ revoke: { checkLag: "420" } }), [...RECHECK_DELAYS_MS]);
  const d = recheckDelays({ revoke: { checkLag: 420 } });
  assertEquals(d.slice(0, 3), [...RECHECK_DELAYS_MS]);
  assert(d.slice(3).every((x) => x === LAG_STEP_MS));
  const total = d.reduce((a, b) => a + b, 0);
  assert(total >= 420000 && total < 420000 + LAG_STEP_MS, String(total));
});

Deno.test("lint (1.1.8): revoke.checkLag is whole seconds 30 to 600, and needs a check", () => {
  const base = {
    site: "demo",
    domains: ["demo.test"],
    envVar: "DEMO_API_KEY",
    startUrl: "https://demo.test/keys",
    keysPage: "https://demo.test/keys",
    steps: [{ action: "click", selector: null, text: "Create key", mints: true }, {
      action: "readKey",
      selector: null,
    }],
    check: { url: "https://api.demo.test/me", header: "Authorization", value: "Bearer {key}", method: "GET" },
    learnedBy: "agent",
    learnedAt: "2026-12-28T00:00:00Z",
    verified: { level: "docs-only" },
  };
  const errs = (rv: unknown, check = true) => {
    const r: Record<string, unknown> = { ...base, revoke: rv };
    if (!check) delete r.check;
    return lintV1(r, "demo")[0].filter((e: string) => e.includes("checkLag"));
  };
  assertEquals(errs({ method: "auto", rowText: "{label}", checkLag: 420 }), []);
  assert(errs({ method: "auto", rowText: "{label}", checkLag: 10 }).length === 1);
  assert(errs({ method: "auto", rowText: "{label}", checkLag: 601 }).length === 1);
  assert(errs({ method: "auto", rowText: "{label}", checkLag: 60.5 }).length === 1);
  assert(errs({ method: "auto", rowText: "{label}", checkLag: 60 }, false).length === 1);
});
