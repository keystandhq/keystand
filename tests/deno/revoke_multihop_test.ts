// A revoke through several pages (revoke.rowOpen + revoke.after, engine 14, Playwright only): searchapi's keys list has only
// the key's name link and a View button, and the delete is on the key's own page: Edit, Delete (a link that opens a dialog),
// Confirm. Lint and engine rules run everywhere; the browser tests run with KEYSTAND_PW_CORE (skipped otherwise) on fake pages
// served from a route, with placeholder names only.
// deno-lint-ignore-file no-explicit-any
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";
import { minEngineFor, recipeMinEngine } from "../../src/core/recipe/features.ts";
import { revokeJobArgs } from "../../src/helper/sitekeys.ts";
import { scrubRecipe } from "../../src/core/scrub.ts";
import { allowTestRoots } from "./_helpers.ts";

allowTestRoots();
ceilingForTests("mockdash", ["mockdash.dev"]);
type Obj = Record<string, any>;
const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));

// the searchapi shape: View on the row, then the key's page, Edit, Delete, the dialog's Confirm
const MULTI = {
  rowText: "{label}",
  rowOpen: { text: "View" },
  after: [{ click: "Edit" }, { click: "Delete" }, { click: "Confirm" }],
};
const RECIPE = (revoke: Obj = MULTI): Obj => ({
  site: "mockdash",
  domains: ["mockdash.dev"],
  envVar: "MOCKDASH_API_KEY",
  startUrl: "https://app.mockdash.dev/keys",
  keysPage: "https://app.mockdash.dev/keys",
  loginPatterns: ["/login"],
  steps: [
    { action: "click", text: "Create API key" },
    { action: "click", text: "Create key", selector: "#mint", mints: true },
    { action: "readKey", prefix: "mk_" },
  ],
  check: { url: "https://api.mockdash.dev/v1/me", header: "Authorization", value: "Bearer {key}" },
  revoke,
  learnedBy: "agent",
  learnedAt: "2026-12-05T00:00:00Z",
  verified: { level: "key", at: "2026-12-05T00:00:00Z" },
});
const errs = (revoke: unknown) => lintV1(RECIPE(revoke as Obj), "mockdash")[0].filter((e) => e.includes("revoke"));

Deno.test("lint: a multi-page revoke (rowOpen + after) is accepted", () => {
  assertEquals(errs(MULTI), []);
  assertEquals(errs({ rowOpen: { selector: "td a.key-name" }, after: [{ click: { selector: "button.del" } }] }), []);
  assertEquals(errs({ rowOpen: { textRe: "^(View|Open)$" }, after: [{ click: { textRe: "^Delete" } }] }), []);
  assertEquals(errs({ ...MULTI, nativeConfirm: "Delete this key permanently?" }), []);
});

Deno.test("lint: rowOpen and after go together; 1 to 4 clicks, each exactly one click", () => {
  assert(errs({ after: [{ click: "Delete" }] }).some((e) => e.includes("revoke.after: only with revoke.rowOpen")));
  assert(errs({ rowOpen: { text: "View" } }).some((e) => e.includes("revoke.after: 1 to 4")));
  assert(errs({ rowOpen: { text: "View" }, after: [] }).some((e) => e.includes("revoke.after: 1 to 4")));
  const five = [1, 2, 3, 4, 5].map((n) => ({ click: `Step ${n}` }));
  assert(errs({ rowOpen: { text: "View" }, after: five }).some((e) => e.includes("revoke.after: 1 to 4")));
  assertEquals(errs({ rowOpen: { text: "View" }, after: five.slice(0, 4) }), []);
  assert(errs({ rowOpen: { text: "View" }, after: [{ click: "A", then: "B" }] }).some((e) => e.includes("after[0]")));
  assert(errs({ rowOpen: { text: "View" }, after: [{ type: "x" }] }).some((e) => e.includes("after[0]")));
  assert(errs({ rowOpen: { text: "View" }, after: ["Delete"] }).some((e) => e.includes("after[0]")));
});

Deno.test("lint: rowOpen is one of text, textRe, selector; bad patterns and selectors, code and wording are refused", () => {
  const after = [{ click: "Delete" }];
  for (const ro of [{}, { text: "View", selector: "a" }, "View", null, { text: "" }, { text: "x".repeat(81) }]) {
    assert(errs({ rowOpen: ro, after }).length > 0, JSON.stringify(ro));
  }
  assert(errs({ rowOpen: { textRe: "(?=View)" }, after }).some((e) => e.includes("textRe")));
  assert(errs({ rowOpen: { textRe: "(a+)+" }, after }).some((e) => e.includes("textRe")));
  assert(errs({ rowOpen: { selector: "button:has-text('View')" }, after }).some((e) => e.includes("selector")));
  assert(errs({ rowOpen: { selector: "a, button" }, after }).some((e) => e.includes("selector")));
  assert(
    errs({ rowOpen: { selector: "a[href*='11111111-2222-4333-8444-555555555555']" }, after }).some((e) =>
      e.includes("selector")
    ),
  );
  // opening the key's page is never the delete itself
  assert(errs({ rowOpen: { text: "Delete key" }, after }).some((e) => e.includes("destructive")));
  assert(
    errs({ rowOpen: { text: "View" }, after: [{ click: "Delete all keys" }] }).some((e) => e.includes("more than one")),
  );
  // a code field of any kind is an unknown field
  assert(errs({ ...MULTI, run: "x()" }).some((e) => e.includes("unknown field 'run'")));
  assert(errs({ rowOpen: { text: "View", eval: "x()" }, after }).length > 0);
});

Deno.test("lint: rowOpen does not mix with the single-page forms", () => {
  for (
    const other of [
      { rowButton: "View" },
      { rowButtonSelector: "button" },
      { menuItem: "Delete" },
      { confirmButton: "Yes" },
      { mode: "page" },
      { confirmType: "{label}" },
      { inlineConfirm: true },
      { goneStatus: "Revoked" },
    ]
  ) {
    assert(errs({ ...MULTI, ...other }).some((e) => e.includes("revoke.rowOpen: not with")), JSON.stringify(other));
  }
});

Deno.test("lint: rowOpen and after are allowed only in revoke", () => {
  const r = RECIPE();
  (r.steps as Obj[])[0] = { action: "click", text: "View", rowOpen: { text: "View" } };
  assert(lintV1(r, "mockdash")[0].some((e) => e.includes("unknown field") || e.includes("rowOpen")));
  assert(lintV1({ ...RECIPE(), after: [{ click: "Delete" }] }, "mockdash")[0].some((e) => e.includes("after")));
  assert(lintV1({ ...RECIPE(), rowOpen: { text: "View" } }, "mockdash")[0].some((e) => e.includes("rowOpen")));
});

Deno.test("engine: a multi-page revoke needs engine 14, and the job carries it (the extension runs it from its engine 19)", async () => {
  assertEquals(recipeMinEngine(RECIPE()), 14);
  assertEquals(minEngineFor(RECIPE()), 14);
  const bg = await Deno.readTextFile(new URL("../../extension/background.js", import.meta.url));
  assert(
    !/for \(const f of \[[^\]]*"rowOpen"[^\]]*\]\)/.test(bg) && /KR6\.multiPageOf\(a\)/.test(bg),
    "the extension reads rowOpen/after with the shared rules (src/core/revoke_hops.ts)",
  );
  const entry: Obj = {
    id: "k1",
    site: "mockdash",
    label: "ks-test-a",
    siteRecord: { display: "mk_...wxyz", rowBy: "display" },
  };
  const [args, need, prob] = revokeJobArgs(entry, RECIPE(), null, true);
  assertEquals(prob, null);
  assertEquals(need, 14);
  assertEquals(args!.rowOpen, { text: "View" });
  assertEquals(args!.after, MULTI.after);
});

Deno.test("scrub: a shared recipe keeps rowOpen and after", () => {
  const s = scrubRecipe(RECIPE()) as Obj;
  assertEquals(s.revoke.rowOpen, { text: "View" });
  assertEquals(s.revoke.after, MULTI.after);
});

// ---------------------------------------------------------------- the browser: fake pages
type Variant = "ok" | "other-key-on-page" | "no-delete-link" | "other-key-in-dialog";
const LIST = (gone: boolean) =>
  `<!doctype html><title>keys</title><h1>API Keys</h1><table><tbody>
<tr><td><a href="/keys/prod">production</a></td><td>mk_...abcd</td><td><button onclick="location='/keys/prod'">View</button></td></tr>
${
    gone
      ? ""
      : `<tr><td><a href="/keys/ours">ks-test-a</a></td><td>mk_...wxyz</td><td><button onclick="location='/keys/ours'">View</button></td></tr>`
  }
<tr><td><a href="/keys/stage">staging</a></td><td>mk_...efgh</td><td><button onclick="location='/keys/stage'">View</button></td></tr>
</tbody></table>`;
const PAGE = (name: string, mask: string, extra = "") =>
  `<!doctype html><title>key</title><h1>${name}</h1><p>${mask}</p>${extra}<a href="/keys/ours/edit">Edit</a> <a href="/keys">Back</a>`;
const EDIT = (v: Variant) =>
  `<!doctype html><title>edit</title><h1>Edit ks-test-a</h1><p>mk_...wxyz</p>${
    v === "no-delete-link" ? "" : `<a href="#" id=del>Delete</a>`
  }
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p>${
    v === "other-key-in-dialog" ? "<p>Also affects production</p>" : ""
  }<button id=cf>Confirm</button><button onclick="dlg.style.display='none'">Cancel</button></div>
<script>
 const d=document.getElementById('del'); if (d) d.onclick=(e)=>{e.preventDefault(); dlg.style.display='block'};
 cf.onclick=async()=>{await fetch('/api/delete',{method:'POST'}); location='/keys'};
</script>`;

async function run(v: Variant, spec: Obj = MULTI) {
  const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
  const s = await launchFresh(dir);
  const seen: string[] = [];
  let deleted = false;
  try {
    const page = s.page as any;
    await page.context().route("https://demo.test/**", (r: any) => {
      const path = new URL(r.request().url()).pathname;
      seen.push(`${r.request().method()} ${path}`);
      const html = (body: string) => r.fulfill({ status: 200, contentType: "text/html", body });
      if (path === "/api/delete") {
        deleted = true;
        return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      }
      if (path === "/keys") return html(LIST(deleted));
      if (path === "/keys/ours") {
        return html(PAGE("ks-test-a", "mk_...wxyz", v === "other-key-on-page" ? "<p>Used with: production</p>" : ""));
      }
      if (path === "/keys/ours/edit") return html(EDIT(v));
      return html(PAGE("production", "mk_...abcd"));
    });
    const out = await revokeRow(page, (await loadEngineSource())!, {
      url: "https://demo.test/keys",
      domains: ["demo.test"],
      name: "ks-test-a",
      display: "mk_...wxyz",
      expectDisplay: "mk_...wxyz",
      ...spec,
    } as any);
    return { out: out as Obj, seen, deleted };
  } finally {
    await s.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

pwTest({
  name: "playwright multi-page revoke: View on ours, the key's page, Edit, Delete, dialog Confirm: row gone, revoked",
  ignore: !HAVE,
  async fn() {
    const { out, seen, deleted } = await run("ok");
    assertEquals(out.revoked, true, JSON.stringify(out));
    assertEquals(seen.filter((x) => x === "POST /api/delete").length, 1, "the delete is made exactly once");
    assert(deleted);
    // only our key's own pages were opened, in order
    const pages = seen.filter((x) => x.startsWith("GET /keys/"));
    assertEquals(pages, ["GET /keys/ours", "GET /keys/ours/edit"]);
  },
});

pwTest({
  name: "playwright multi-page revoke: the key's page shows another key's name: refused, nothing past View is pressed",
  ignore: !HAVE,
  async fn() {
    const { out, seen, deleted } = await run("other-key-on-page");
    assert(!out.revoked, JSON.stringify(out));
    assert(/another key/.test(JSON.stringify(out)), JSON.stringify(out));
    assert(!deleted);
    assert(!seen.includes("GET /keys/ours/edit"), "Edit was not pressed");
  },
});

pwTest({
  name: "playwright multi-page revoke: a dialog that names another key: refused, Confirm is not pressed",
  ignore: !HAVE,
  async fn() {
    const { out, seen, deleted } = await run("other-key-in-dialog");
    assert(!out.revoked, JSON.stringify(out));
    assert(!deleted && !seen.includes("POST /api/delete"));
    assert(/another key/.test(JSON.stringify(out)), JSON.stringify(out));
  },
});

pwTest({
  name: "playwright multi-page revoke: the key's page has no Delete link: a clear failure, no further presses",
  ignore: !HAVE,
  async fn() {
    const { out, seen, deleted } = await run("no-delete-link");
    assert(!out.revoked, JSON.stringify(out));
    assert(/no control for step 2/.test(JSON.stringify(out)), JSON.stringify(out));
    assert(!deleted && !seen.includes("POST /api/delete"));
  },
});
