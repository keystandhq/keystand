// Engine 7 safety fixes from the 20-site live run (715432c), against tests/minidom.js pages. No browser, no keys:
// key-like strings are built from obviously fake parts at runtime. `node --test tests/`.
//  #9 Cohere: a revoke clicked another key's row (a shared "site key id" + an unchecked confirm dialog)
//  #4 Algolia: readKey took a key that was on the page before the mint
//  #7 typed confirmations, #5 reveal-before-read, #6 login heuristic, #8 empty-state rows, #10 consent/promo,
//  #2 account chooser matching, drive clicks on destructive labels.
const test = require("node:test");
const assert = require("node:assert");
const engine = require("../extension/engine.js");
const mini = require("./minidom.js");

const B = "•".repeat(7);
const fake = (p, n) => p + "fake0".repeat(20).slice(0, n - p.length);

// Cohere's real row markup (from the live run): every row carries the same data-component / data-source-file.
const cohereRow = (name, tail) => ["tr", { "data-testid": "td-before" },
  ["td", { "data-component": "ApiKeyName" }, name],
  ["td", { "data-component": "ApiKeyString", "data-source-file": "KeyPreview.tsx" }, B + tail],
  ["td", "Dec 5, 2026"],
  ["td", { "data-component": "ApiKeyActions" }, ["button", { "data-element": "Button" }, "Rename"], ["button", { "data-element": "Button", id: `del-${name}` }, "Delete"]]];
const clicks = () => {
  const hits = [];
  document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => hits.push(b.getAttribute("id") || b.textContent)));
  return hits;
};

test("#9 Cohere: a component attribute shared by every row is never a site key id", async () => {
  mini.install(["body", ["table", ["tbody", cohereRow("keyrack-cohere-test", "a12B"), cohereRow("default", "cd3E")]]]);
  const hits = clicks();
  // The old engine took "ApiKeyName" as the id: 2 rows matched, then (with our row gone) the default row matched.
  assert.strictEqual((await engine.listKeyRows({ click: { siteKeyId: "ApiKeyName", text: "Delete" } })).reason, "0 rows match");
  mini.install(["body", ["table", ["tbody", cohereRow("default", "cd3E")]]]);
  assert.strictEqual((await engine.listKeyRows({ click: { siteKeyId: "ApiKeyName", text: "Delete" } })).reason, "0 rows match");
  assert.deepStrictEqual(hits, []);
});

test("#9 every identity the ledger has must agree before the row is clicked", async () => {
  // Only the other key's row is left and it carries an id that (wrongly) equals ours: the display check refuses.
  mini.install(["body", ["table", ["tbody", ["tr", { "data-key-id": "keyfake0001" }, ["td", "default"], ["td", B + "cd3E"], ["td", ["button", "Delete"]]]]]]);
  const hits = clicks();
  const r = (await engine.listKeyRows({ click: { siteKeyId: "keyfake0001", text: "Delete", expectDisplay: B + "a12B" } }));
  assert.strictEqual(r.clicked, false);
  assert.match(r.reason, /different masked key/);
  // Our name shows in another row, not in the matched one: refused.
  mini.install(["body", ["table", ["tbody",
    ["tr", ["td", "keyrack-a"], ["td", B + "aaaa"], ["td", ["button", "Delete"]]],
    ["tr", ["td", "keyrack-b"], ["td", B + "bbbb"], ["td", ["button", "Delete"]]]]]]);
  assert.match((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Delete", name: "keyrack-b" } })).reason, /another row shows our key's name/);
  assert.deepStrictEqual(hits, []);
});

test("#9 a row with two matching buttons is refused, never 'the first one'", async () => {
  // the mask alone is a low-probability match since 2026-12-20 (security review finding 4): this test is about the
  // press, so it carries the yes (sure)
  mini.install(["body", ["div", { class: "list" },
    ["div", ["span", "keyrack-a"], ["span", B + "aaaa"], ["button", "Delete"], ["button", "Delete key"]]]]);
  const r = (await engine.listKeyRows({ click: { display: B + "aaaa", text: "Delete", sure: true } }));
  assert.ok(r.clicked, JSON.stringify(r)); // exact label wins over the substring one: one candidate
  mini.install(["body", ["div", ["span", "keyrack-a"], ["span", B + "aaaa"], ["button", "Delete"], ["button", "Delete"]]]);
  assert.match((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Delete", sure: true } })).reason, /2 matching buttons/);
});

// Two rows; our row's Delete opens a confirm dialog built by `dialog(...)`.
async function twoRows(dialog) {
  mini.install(["body",
    ["table", ["tbody",
      ["tr", ["td", "keyrack-cohere-test"], ["td", B + "a12B"], ["td", ["button", { id: "del-ours" }, "Delete"]]],
      ["tr", ["td", "default"], ["td", B + "cd3E"], ["td", ["button", { id: "del-default" }, "Delete"]]]]],
    ["div", { id: "portal" }]]);
  const hits = [];
  document.querySelector("#del-ours").addEventListener("click", () => {
    hits.push("del-ours");
    const d = mini.build(dialog);
    d.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => hits.push("dialog:" + b.textContent)));
    document.querySelector("#portal").append(d);
  });
  document.querySelector("#del-default").addEventListener("click", () => hits.push("del-default"));
  assert.ok((await engine.listKeyRows({ click: { display: B + "a12B", text: "Delete", name: "keyrack-cohere-test" } })).clicked);
  return hits;
}

test("#9 a confirm dialog that names the OTHER key is refused (two-row mock)", async () => {
  for (const named of [
    ["p", "Delete the key ", ["strong", "default"], "?"], // the other row's name
    ["p", "Delete key " + B + "cd3E?"], // the other row's masked display
  ]) {
    const hits = await twoRows(["div", { role: "dialog" }, named, ["button", "Cancel"], ["button", "I understand, delete this key"]]);
    const r = await engine.revokeStep({ kind: "confirm", text: "I understand, delete this key", name: "keyrack-cohere-test" });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.refuse, true, "a refusal is final, never retried");
    assert.match(r.why, /names another key|isn't ours/);
    assert.deepStrictEqual(hits, ["del-ours"], "nothing in the dialog was clicked");
  }
});

test("#9 a dialog that names a key that is not ours, or shows an unknown key, is refused", async () => {
  let hits = await twoRows(["div", { role: "dialog" }, ["p", "Delete ", ["code", "prod-key-7"], "?"], ["button", "Delete"]]);
  assert.match((await engine.revokeStep({ kind: "confirm", text: "Delete", name: "keyrack-cohere-test" })).why, /isn't ours/);
  hits = await twoRows(["div", { role: "dialog" }, ["p", "Delete " + B + "zzzz?"], ["button", "Delete"]]);
  assert.match((await engine.revokeStep({ kind: "confirm", text: "Delete", name: "keyrack-cohere-test" })).why, /isn't ours/);
  assert.deepStrictEqual(hits, ["del-ours"]);
});

test("#9 a dialog naming our key, or naming none (Cohere), is confirmed inside that dialog only", async () => {
  let hits = await twoRows(["div", { role: "dialog" }, ["p", "Delete ", ["strong", "keyrack-cohere-test"], " (" + B + "a12B)?"], ["button", "Delete"]]);
  assert.ok((await engine.revokeStep({ kind: "confirm", text: "Delete", name: "keyrack-cohere-test" })).ok);
  assert.deepStrictEqual(hits, ["del-ours", "dialog:Delete"], "the dialog's Delete, not a row's");
  hits = await twoRows(["div", { role: "dialog" }, ["p", "Are you sure you want to delete this key? You cannot undo this action."],
    ["button", "Cancel"], ["button", "I understand, delete this key"]]);
  assert.ok((await engine.revokeStep({ kind: "confirm", text: "I understand, delete this key", name: "keyrack-cohere-test" })).ok);
  assert.deepStrictEqual(hits, ["del-ours", "dialog:I understand, delete this key"]);
});

test("#9 Sentry: a confirm label that only exists on the page behind the dialog is never clicked", async () => {
  const hits = await twoRows(["div", { role: "dialog" }, ["p", "Are you sure you want to revoke " + B + "a12B token?"], ["button", "Cancel"], ["button", "Confirm"]]);
  const r = await engine.revokeStep({ kind: "confirm", text: "Delete", name: "keyrack-cohere-test" });
  assert.strictEqual(r.ok, false);
  assert.match(r.why, /not found in the dialog/);
  assert.deepStrictEqual(hits, ["del-ours"]);
});

test("#9 no row clicked first, a stale dialog, or two new dialogs: refused", async () => {
  // the mask alone is a low-probability match since 2026-12-20 (security review finding 4): this test is about the
  // press, so it carries the yes (sure)
  mini.install(["body", ["div", { role: "dialog" }, ["button", "Delete"]]]);
  assert.strictEqual((await engine.revokeStep({ kind: "confirm", text: "Delete" })).refuse, true);
  // A dialog that was already open before the row click is not "the" confirmation.
  mini.install(["body", ["div", { role: "dialog", id: "stale" }, ["p", "Delete key?"], ["button", "Delete"]],
    ["table", ["tbody", ["tr", ["td", "keyrack-a"], ["td", B + "aaaa"], ["td", ["button", { id: "rb" }, "Remove"]]]]]]);
  let staleHit = false;
  document.querySelector("#stale button").addEventListener("click", () => { staleHit = true; });
  assert.ok((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Remove", sure: true } })).clicked);
  const r = await engine.revokeStep({ kind: "confirm", text: "Delete" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(staleHit, false);
});

test("menu items: only inside the menu the row button controls", async () => {
  // the mask alone is a low-probability match since 2026-12-20 (security review finding 4): this test is about the
  // press, so it carries the yes (sure)
  mini.install(["body",
    ["div", { role: "menu", id: "menu-other" }, ["div", { role: "menuitem" }, "Delete"]], // another row's open menu
    ["table", ["tbody", ["tr", ["td", "keyrack-a"], ["td", B + "aaaa"], ["td", ["button", { "aria-label": "Actions", "aria-controls": "menu-ours" }, ""]]]]],
    ["div", { role: "menu", id: "menu-ours" }, ["div", { role: "menuitem" }, "Rename"], ["div", { role: "menuitem" }, "Delete"]]]);
  const hits = [];
  document.querySelectorAll("[role=menuitem]").forEach((m) => m.addEventListener("click", () => hits.push(m.parentElement.getAttribute("id"))));
  assert.ok((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Actions", sure: true } })).clicked);
  // The mock menu never reacts: the escalation tries the bare click, then a pointer sequence; with no layout there is no
  // verified point for a trusted click, so it stops there (security review 2026-12-21 H2), never a second click() of
  // the item. What matters: only our row's menu is ever touched.
  const r = await engine.revokeStep({ kind: "menu", text: "Delete" });
  assert.strictEqual(r.code, "trusted-click-covered", JSON.stringify(r));
  assert.strictEqual((await engine.revokeStep({ kind: "menu", text: "Delete" })).again, true, "pressed once: never again");
  assert.ok(hits.length >= 1 && hits.every((h) => h === "menu-ours"), `clicked: ${hits}`);
});

test("#7 revoke.confirmType: the dialog's one text field is filled, then the confirm button is clicked", async () => {
  const hits = await twoRows(["div", { role: "dialog" }, ["p", "Type ", ["strong", "keyrack-cohere-test"], " to confirm"],
    ["input", { name: "deleteName" }], ["button", { disabled: "" }, "Delete API key"]]);
  const input = document.querySelector("[name=deleteName]");
  const btn = document.querySelector("[role=dialog] button");
  input.addEventListener("input", () => { if (input.value === "keyrack-cohere-test") btn.removeAttribute("disabled"); });
  const a = { kind: "confirm", text: "Delete API key", name: "keyrack-cohere-test", typeValue: "keyrack-cohere-test" };
  const first = await engine.revokeStep(a);
  assert.strictEqual(first.ok, false); // typed; the page enables its button
  assert.strictEqual(input.value, "keyrack-cohere-test");
  assert.ok((await engine.revokeStep(a)).ok);
  assert.deepStrictEqual(hits, ["del-ours", "dialog:Delete API key"]);
  // Two text fields: refuse rather than guess which one.
  await twoRows(["div", { role: "dialog" }, ["input", {}], ["input", {}], ["button", "Delete"]]);
  const r = await engine.revokeStep({ kind: "confirm", text: "Delete", typeValue: "DELETE" });
  assert.strictEqual(r.refuse, true);
});

test("#4 Algolia: a key already on the page before the mint is never read (even after a reload)", async () => {
  const old = fake("", 32).replace(/^./, "a"); // a 32-char hex-ish key already shown on the page
  mini.install(["body", ["table", ["tbody", ["tr", ["td", ["code", old]]]]], ["button", "Create"]]);
  const baseline = engine.markPreMint();
  assert.ok(baseline.includes(old));
  // The page reloads (window.__ksBaseline is gone) and shows the same key: background's baseline still excludes it.
  mini.install(["body", ["table", ["tbody", ["tr", ["td", ["code", old]]]]]]);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "", baseline }), null);
  // A prefix is a requirement, not a preference.
  const other = fake("zz_", 40);
  mini.install(["body", ["p", ["code", other]]]);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "sk-lf-", baseline: [] }), null);
  const secret = fake("sk-lf-", 42), pub = fake("pk-lf-", 42);
  mini.install(["body", ["div", { role: "dialog" }, ["code", pub], ["code", secret]]]);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "sk-lf-", baseline: [] }), secret, "langfuse: the secret, not the public key");
  // keyRegex (the pattern catalog) must full-match.
  mini.install(["body", ["p", ["code", fake("gsk_", 30)]]]);
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "gsk_", keyRegex: "gsk_[A-Za-z0-9]{52}", baseline: [] }), null);
});

test("#4 the dialog the mint opened is read first", async () => {
  const inPage = fake("ex_", 40), inDialog = fake("ex_", 30);
  mini.install(["body", ["div", { id: "page" }], ["button", "Create"]]);
  engine.markPreMint();
  document.querySelector("#page").append(mini.build(["p", ["code", inPage]]));
  document.body.append(mini.build(["div", { role: "dialog" }, ["code", inDialog]]));
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "ex_", baseline: [] }), inDialog);
});

test("#5 readKey.reveal: clicked only inside the dialog the mint opened; Copy only with the clipboard hook", async () => {
  const key = fake("fc-", 35);
  mini.install(["body", ["button", { id: "page-show" }, "Show API key"]]);
  let pageHit = false;
  document.querySelector("#page-show").addEventListener("click", () => { pageHit = true; });
  assert.strictEqual(engine.revealKey({ text: "Show API key" }).why, "no mint mark");
  engine.markPreMint();
  assert.match(engine.revealKey({ text: "Show API key" }).why, /no new dialog/);
  const dlg = mini.build(["div", { role: "dialog" }, ["code", { id: "k" }, "fc-xxxxx...tail"], ["button", { id: "show" }, "Show API key"]]);
  document.body.append(dlg);
  document.querySelector("#show").addEventListener("click", () => { document.querySelector("#k").textContent = key; });
  assert.ok(engine.revealKey({ text: "Show API key" }).ok);
  assert.strictEqual(pageHit, false, "never the page's own Show button");
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "fc-", baseline: [] }), key);
  // Copy icon (Pinecone): only when clipboard-hook.js is there to see the copied text.
  mini.install(["body"]);
  engine.markPreMint();
  document.body.append(mini.build(["div", { role: "dialog" }, ["p", "********-****"], ["button", { "aria-label": "Copy" }, ""]]));
  assert.match(engine.revealKey({ text: "Copy" }).why, /no clipboard hook/);
  window.__keystandClip = [];
  const pk = fake("pcsk_", 60);
  document.querySelector("[aria-label=Copy]").addEventListener("click", () => window.__keystandClip.push(pk));
  assert.deepStrictEqual(engine.revealKey({ text: "Copy" }), { ok: true, copy: true });
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "pcsk_", baseline: [] }), pk);
});

test("#6 login heuristic: a settings page with a change-password form is not a login page (Neon)", async () => {
  const nav = ["nav", ...["Projects", "Billing", "Settings", "Members", "Docs"].map((t) => ["a", { href: "/" + t }, t])];
  mini.install(["body", nav, ["h2", "API keys"], ["button", "Create new API key"],
    ["form", ["input", { type: "password", name: "currentPassword", autocomplete: "current-password" }],
      ["input", { type: "password", name: "newPassword", autocomplete: "new-password" }], ["button", "Update password"]]],
  { url: "https://console.neon.tech/app/settings#api-keys" });
  assert.strictEqual(engine.looksLikeLogin(), false);
  // A plain sign-in form is.
  mini.install(["body", ["form", ["input", { type: "email" }], ["input", { type: "password", name: "password" }], ["button", "Sign in"]]],
    { url: "https://console.example.com/" });
  assert.strictEqual(engine.looksLikeLogin(), true);
  // A login-like URL with a password field is, whatever else is on the page.
  mini.install(["body", nav, ["input", { type: "password" }]], { url: "https://example.com/realms/prod/login-actions" });
  assert.strictEqual(engine.looksLikeLogin(), true);
});

test("login heuristic: an email-first sign-in inside a single-page app, no login URL (NVIDIA, 2026-12-07)", async () => {
  mini.install(["body", ["div", ["h2", "Welcome"], ["label", "Email", ["input", { type: "email", name: "email" }]], ["button", "Next"]]],
    { url: "https://build.example.com/" });
  assert.strictEqual(engine.looksLikeLogin(), true);
  mini.install(["body", ["form", ["input", { type: "email", autocomplete: "username" }], ["button", { type: "submit" }, "Continue"]]],
    { url: "https://app.example.com/#/start" });
  assert.strictEqual(engine.looksLikeLogin(), true);
  // not: a newsletter box, an email field in the footer, the same form inside an app with navigation, or a lone field
  mini.install(["body", ["form", ["input", { type: "email" }], ["button", "Subscribe"]]], { url: "https://example.com/blog" });
  assert.strictEqual(engine.looksLikeLogin(), false);
  mini.install(["body", ["main", ["h1", "Pricing"]], ["footer", ["input", { type: "email" }], ["button", "Continue"]]], { url: "https://example.com/" });
  assert.strictEqual(engine.looksLikeLogin(), false);
  const nav = ["nav", ...["Projects", "Billing", "Settings", "Members", "Docs"].map((t) => ["a", { href: "/" + t }, t])];
  mini.install(["body", nav, ["form", ["input", { type: "email" }], ["button", "Continue"]]], { url: "https://app.example.com/team/invite" });
  assert.strictEqual(engine.looksLikeLogin(), false);
  mini.install(["body", ["input", { type: "email" }]], { url: "https://example.com/" });
  assert.strictEqual(engine.looksLikeLogin(), false);
});

test("#8 empty-state rows are not key rows (Sentry)", async () => {
  mini.install(["body", ["table", ["thead", ["tr", ["th", "Token"]]], ["tbody", ["tr", ["td", { colspan: "4" }, "You haven't created any authentication tokens yet."]]]]]);
  assert.deepStrictEqual((await engine.listKeyRows()), []);
  mini.install(["body", ["div", { role: "grid" }, ["div", { role: "row" }, ["div", { role: "gridcell" }, "No tokens yet"]]]]);
  assert.deepStrictEqual((await engine.listKeyRows()), []);
  mini.install(["body", ["table", ["tbody", ["tr", ["td", "agent-one (d3f)"], ["td", ["button", "Revoke"]]]]]]);
  assert.strictEqual((await engine.listKeyRows()).length, 1);
});

test("#10 consent: decline, or close the banner; never accept. Promo modals: only their close button", async () => {
  mini.install(["body",
    ["div", { id: "cc" }, ["p", "We use cookies to improve your experience"], ["button", { id: "acc" }, "Accept all"], ["button", { "aria-label": "Close", id: "ccx" }, "×"]],
    ["div", { role: "dialog", "aria-modal": "true", id: "promo" }, ["h2", "Introducing the new Assistant"], ["button", { id: "cta" }, "Create your first API key"], ["button", { "aria-label": "Close modal", id: "px" }, ""]],
    ["button", { id: "target" }, "API key"]]);
  const hits = clicks();
  const r = engine.doStep({ action: "click", text: "API key" });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(hits, ["ccx", "px", "target"], "closed the banner and the promo, then the page's button; never Accept or the promo CTA");
  // The recipe's own dialog (form fields) is never treated as a promo.
  mini.install(["body", ["div", { role: "dialog" }, ["h2", "New API key"], ["input", { name: "name" }], ["button", { id: "in" }, "Create"], ["button", { "aria-label": "Close", id: "x" }, ""]],
    ["button", { id: "out" }, "Create"]]);
  const h2 = clicks();
  assert.ok(engine.doStep({ action: "click", text: "Create" }).ok);
  assert.deepStrictEqual(h2, ["in"]);
});

test("#2 drive clicks match data-identifier / data-email / aria-label (Google's account chooser)", async () => {
  mini.install(["body", ["ul",
    ["li", ["div", { role: "link", "data-identifier": "someone@example.com", id: "acct" }, ["div", "Some One"], ["div", "someone@example.com"]]],
    ["li", ["div", { role: "link", id: "other" }, "Use another account"]]]], { url: "https://accounts.example.com/" });
  const hits = [];
  document.querySelectorAll("[role=link]").forEach((b) => b.addEventListener("click", () => hits.push(b.getAttribute("id"))));
  assert.strictEqual(engine.doStep({ action: "click", text: "someone@example.com" }).ok, false, "recipes never match attributes");
  assert.ok(engine.doStep({ action: "click", text: "someone@example.com", attrs: true }).ok);
  assert.deepStrictEqual(hits, ["acct"]);
});

test("drive clicks on a destructive label must match exactly one element", async () => {
  mini.install(["body", ["table", ["tbody",
    ["tr", ["td", "keyrack-a"], ["td", ["button", "Delete"]]], ["tr", ["td", "default"], ["td", ["button", "Delete"]]]]]]);
  const hits = clicks();
  const r = engine.doStep({ action: "click", text: "Delete", unique: true });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.ambiguous, true);
  assert.deepStrictEqual(hits, []);
});

test("readKey.reveal scope row (Webshare): only the one new row's eye icon, and only that row is read", async () => {
  // Every row carries the same data-testid; the key shows only after the row's own eye is clicked.
  const row = (name, id) => ["tr", { "data-testid": "paginated-list-table-row" }, ["td", name],
    ["td", ["p", { id: `k-${id}` }, "● ● ● ● ● ●"], ["button", { id: `eye-${id}`, "aria-label": "toggle password visibility" }, ""]],
    ["td", ["button", { "aria-label": "delete api key" }, ""]]];
  mini.install(["body", ["table", ["tbody", { id: "rows" }, row("someone-else", "a"), row("default", "b")]]]);
  const before = (await engine.listKeyRows());
  engine.markPreMint({ prefix: "" });
  assert.match(engine.revealKey({ text: "toggle password visibility", scope: "row" }).why, /no unique new key row/);
  document.querySelector("#rows").append(mini.build(row("kr-test", "c")));
  const key = "abc0" + "fake1".repeat(7) + "q";
  const other = "zzz9" + "fake2".repeat(7) + "q";
  const hits = [];
  for (const [id, val] of [["a", other], ["c", key]]) {
    document.querySelector(`#eye-${id}`).addEventListener("click", () => { hits.push(id); document.querySelector(`#k-${id}`).textContent = val; });
  }
  assert.deepStrictEqual((await engine.listKeyRows({ newRow: { before, label: "kr-test" } })), { ok: true, display: null, text: (await engine.listKeyRows()).find((r) => r.text.startsWith("kr-test")).text });
  assert.ok(engine.revealKey({ text: "toggle password visibility", scope: "row" }).ok);
  assert.deepStrictEqual(hits, ["c"], "never another row's eye");
  document.querySelector("#eye-a").click(); // another key now shows on the page too
  assert.strictEqual(engine.readKey({ action: "readKey", prefix: "", rowScope: true, keyRegex: "[a-z0-9]{40}", baseline: [] }), key);
});

test("menu item that acts only on pointerup: the menu already open is not the item's effect; the confirm is pressed once", async () => {
  // Click lab 2026-12-07: the row button opens a portal menu; its "Revoke key" item ignores click() and acts on
  // pointerup (Fireworks-style kits). The menu step used to count that menu (fresh since the row click) as the item
  // click's effect, so it never escalated to the pointer sequence and nothing was deleted.
  mini.install(["body",
    ["table", ["tbody",
      ["tr", ["td", "keyrack-a"], ["td", B + "aaaa"], ["td", ["button", { id: "trig", "aria-label": "Actions", "aria-haspopup": "menu", "aria-expanded": "false" }, ""]]],
      ["tr", ["td", "other"], ["td", B + "bbbb"], ["td", ["button", { id: "trig2", "aria-label": "Actions", "aria-haspopup": "menu", "aria-expanded": "false" }, ""]]]]],
    ["div", { id: "portal" }]]);
  const log = [];
  const portal = document.querySelector("#portal");
  const trig = document.querySelector("#trig");
  trig.addEventListener("pointerdown", () => {
    if (trig.getAttribute("aria-expanded") === "true") return;
    trig.setAttribute("aria-expanded", "true");
    trig.setAttribute("aria-controls", "menu-a");
    const menu = mini.build(["div", { role: "menu", id: "menu-a" }, ["div", { role: "menuitem" }, "Rename"], ["div", { role: "menuitem", id: "rv" }, "Revoke key"]]);
    const item = menu.querySelector("#rv");
    item.addEventListener("click", () => log.push("item:click"));
    item.addEventListener("pointerup", () => {
      log.push("item:pointerup");
      menu.remove();
      trig.setAttribute("aria-expanded", "false");
      const d = mini.build(["div", { role: "dialog" }, ["p", "Delete ", ["strong", "keyrack-a"], "?"], ["button", { id: "cancel" }, "Cancel"], ["button", { id: "go" }, "Delete key"]]);
      d.querySelector("#go").addEventListener("click", () => log.push("confirm"));
      portal.append(d);
    });
    portal.append(menu);
  });
  document.querySelector("#trig2").addEventListener("pointerdown", () => log.push("other-row"));
  assert.ok((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Actions", name: "keyrack-a" } })).clicked);
  assert.ok(document.querySelector("#menu-a"), "the row button opened the menu");
  const m = await engine.revokeStep({ kind: "menu", text: "Revoke key" });
  assert.ok(m.ok, JSON.stringify(m));
  assert.deepStrictEqual(log, ["item:click", "item:pointerup"], "bare click had no effect, so the pointer sequence followed, once");
  const c = await engine.revokeStep({ kind: "confirm", text: "Delete key", name: "keyrack-a" });
  assert.ok(c.ok, JSON.stringify(c));
  assert.deepStrictEqual(log, ["item:click", "item:pointerup", "confirm"], "the confirm button pressed exactly once");
});

test("menu item that acts on click: no escalation (the pointer sequence never follows an item that worked)", async () => {
  // the mask alone is a low-probability match since 2026-12-20 (security review finding 4): this test is about the
  // press, so it carries the yes (sure)
  mini.install(["body",
    ["table", ["tbody", ["tr", ["td", "keyrack-a"], ["td", B + "aaaa"], ["td", ["button", { id: "trig", "aria-label": "Actions", "aria-controls": "menu-a" }, ""]]]]],
    ["div", { role: "menu", id: "menu-a", hidden: "" }, ["div", { role: "menuitem", id: "rv" }, "Revoke key"]],
    ["div", { id: "portal" }]]);
  const log = [];
  const menu = document.querySelector("#menu-a");
  document.querySelector("#trig").addEventListener("click", () => menu.removeAttribute("hidden"));
  const item = document.querySelector("#rv");
  item.addEventListener("pointerdown", () => log.push("item:pointerdown"));
  // acts on click, but keeps the menu open while the dialog renders (the new dialog is the effect)
  item.addEventListener("click", () => { log.push("item:click"); document.querySelector("#portal").append(mini.build(["div", { role: "dialog" }, ["button", "Delete key"]])); });
  assert.ok((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Actions", sure: true } })).clicked);
  assert.ok((await engine.revokeStep({ kind: "menu", text: "Revoke key" })).ok);
  assert.deepStrictEqual(log, ["item:click"]);
});

test("row pin pictures: pageOnly leaves out what an open dialog shows; newRow ignores a ticking relative time", async () => {
  const row = (name, tail, when) => ["tr", ["td", name], ["td", "mk_" + B + tail], ["td", when]];
  mini.install(["body", ["table", ["tbody", { id: "rows" }, row("prod", "a1B2", "Created 3 minutes ago")]],
    ["div", { role: "dialog", "aria-modal": "true" }, ["h2", "API Key Created"], ["code", "mk_" + B + "zz9Q"]]]);
  assert.strictEqual((await engine.listKeyRows()).length, 2, "a plain listing still sees both (rows / revoke unchanged)");
  const before = await engine.listKeyRows({ pageOnly: true });
  assert.deepStrictEqual(before.map((r) => r.display), ["mk_" + B + "a1B2"], "the dialog's masked key is not a row");
  // after the mint: the old row's clock ticked, our row is new
  mini.install(["body", ["table", ["tbody", row("kr-test", "zz9Q", "Created just now"), row("prod", "a1B2", "Created 4 minutes ago")]]]);
  const nr = await engine.listKeyRows({ newRow: { before, label: "" } });
  assert.strictEqual(nr.ok, true, JSON.stringify(nr));
  assert.strictEqual(nr.display, "mk_" + B + "zz9Q");
});

test("login heuristic: a sign-in path is a login page even when its form is in a frame (Weaviate /signin?next=)", () => {
  for (const url of ["https://console.example.com/signin?next=%2Fdashboard", "https://console.example.com/sign-in", "https://example.com/login",
    "https://example.com/log-in/", "https://example.com/auth?redirect=%2F", "https://example.com/en/login", "https://example.com/auth/login", "https://example.com/u/login"]) {
    mini.install(["body", ["div", { id: "root" }, ["iframe", { src: "/auth-frame" }]]], { url });
    assert.strictEqual(engine.looksLikeLogin(), true, url);
  }
  // not: a signed-in page at such a path (Sign out shown), a settings page about auth, an /auth folder deeper in an app
  mini.install(["body", ["button", "Sign out"]], { url: "https://example.com/login" });
  assert.strictEqual(engine.looksLikeLogin(), false);
  for (const url of ["https://example.com/settings/auth-tokens", "https://example.com/project/p1/auth", "https://example.com/project/p1/auth/users", "https://example.com/blog/login-tips"]) {
    mini.install(["body", ["h1", "Settings"]], { url });
    assert.strictEqual(engine.looksLikeLogin(), false, url);
  }
  const nav = ["nav", ...["Projects", "Billing", "Settings", "Members", "Docs"].map((t) => ["a", { href: "/" + t }, t])];
  mini.install(["body", nav, ["h1", "Welcome"]], { url: "https://example.com/auth" });
  assert.strictEqual(engine.looksLikeLogin(), false, "app navigation: an app page");
});

// A mask drawn as "<prefix>****...<last4>" is one display (it used to count as two, so no row was found).
const STAR = "*".repeat(4);
const both = (rows) => mini.install(["body", ["table", ["tbody", ...rows.map(([name, head, tail]) =>
  ["tr", ["td", name + " "], ["td", head + STAR + "..." + tail], ["td", ["button", { id: "del-" + name }, "Delete"]]])]]]);
const OURS = ["keystand-ours", "xx_ab", "wxyz"], THEIRS = ["production", "xx_cd", "stuv"];
const full = (r) => r[1] + STAR + "..." + r[2];

test("mask with stars then dots: each row has its one whole display, and only ours is clicked", async () => {
  // the mask alone is a low-probability match since 2026-12-20 (security review finding 4): this test is about the
  // press, so it carries the yes (sure)
  both([OURS, THEIRS]);
  const rows = await engine.listKeyRows();
  assert.deepStrictEqual(rows.map((r) => r.display), [full(OURS), full(THEIRS)]);
  const hits = clicks();
  const ask = await engine.listKeyRows({ click: { display: full(OURS), text: "Delete" } });
  assert.ok(!ask.clicked && ask.ask && ask.found.tools.join() === "mask", JSON.stringify(ask));
  assert.ok((await engine.listKeyRows({ click: { display: full(OURS), text: "Delete", sure: true } })).clicked);
  assert.deepStrictEqual(hits, ["del-keystand-ours"]);
});

test("a display kept in the old shorter form matches only its own row, and only with our name in it", async () => {
  for (const kept of ["xx_ab" + STAR, "...wxyz"]) {
    both([OURS, THEIRS]);
    let hits = clicks();
    assert.ok((await engine.listKeyRows({ click: { display: kept, text: "Delete", name: OURS[0] } })).clicked, kept);
    assert.deepStrictEqual(hits, ["del-keystand-ours"]);
    // without a name a half is not an identity
    both([OURS, THEIRS]);
    hits = clicks();
    assert.strictEqual((await engine.listKeyRows({ click: { display: kept, text: "Delete" } })).reason, "0 rows match");
    // ours is gone and another key's row shows the same half: nothing is clicked
    both([["production", OURS[1], OURS[2]]]);
    hits = clicks();
    assert.strictEqual((await engine.listKeyRows({ click: { display: kept, text: "Delete", name: OURS[0] } })).reason, "0 rows match");
    both([[OURS[0] + "-2", OURS[1], OURS[2]]]);
    hits = clicks();
    assert.strictEqual((await engine.listKeyRows({ click: { display: kept, text: "Delete", name: OURS[0] } })).reason, "0 rows match");
    assert.deepStrictEqual(hits, []);
  }
});

test("an old shorter expectDisplay agrees with its own row's display and refuses another's", async () => {
  mini.install(["body", ["table", ["tbody", ["tr", { "data-key-id": "keyfake0001" }, ["td", "keystand-ours"], ["td", full(THEIRS)], ["td", ["button", "Delete"]]]]]]);
  const hits = clicks();
  for (const kept of ["xx_ab" + STAR, "...wxyz"]) {
    assert.match((await engine.listKeyRows({ click: { siteKeyId: "keyfake0001", text: "Delete", expectDisplay: kept } })).reason, /different masked key/);
  }
  assert.deepStrictEqual(hits, []);
  mini.install(["body", ["table", ["tbody", ["tr", { "data-key-id": "keyfake0001" }, ["td", "keystand-ours"], ["td", full(OURS)], ["td", ["button", "Delete"]]]]]]);
  assert.ok((await engine.listKeyRows({ click: { siteKeyId: "keyfake0001", text: "Delete", expectDisplay: "xx_ab" + STAR } })).clicked);
});

test("every copy of MASK_RE is the same", () => {
  const read = (p) => require("node:fs").readFileSync(require("node:path").join(__dirname, "..", p), "utf8");
  const all = [...(read("extension/engine.js") + read("src/core/revoke_hops.ts")).matchAll(/MASK_RE =\s*(\/.*\/gi);/g)].map((m) => m[1]);
  assert.strictEqual(all.length, 4);
  assert.strictEqual(new Set(all).size, 1);
});
