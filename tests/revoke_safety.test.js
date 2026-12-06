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
  mini.install(["body", ["table", ["tbody", cohereRow("keyrack-cohere-test", "e72U"), cohereRow("default", "ft8Y")]]]);
  const hits = clicks();
  // The old engine took "ApiKeyName" as the id: 2 rows matched, then (with our row gone) the default row matched.
  assert.strictEqual((await engine.listKeyRows({ click: { siteKeyId: "ApiKeyName", text: "Delete" } })).reason, "0 rows match");
  mini.install(["body", ["table", ["tbody", cohereRow("default", "ft8Y")]]]);
  assert.strictEqual((await engine.listKeyRows({ click: { siteKeyId: "ApiKeyName", text: "Delete" } })).reason, "0 rows match");
  assert.deepStrictEqual(hits, []);
});

test("#9 every identity the ledger has must agree before the row is clicked", async () => {
  // Only the other key's row is left and it carries an id that (wrongly) equals ours: the display check refuses.
  mini.install(["body", ["table", ["tbody", ["tr", { "data-key-id": "keyfake0001" }, ["td", "default"], ["td", B + "ft8Y"], ["td", ["button", "Delete"]]]]]]);
  const hits = clicks();
  const r = (await engine.listKeyRows({ click: { siteKeyId: "keyfake0001", text: "Delete", expectDisplay: B + "e72U" } }));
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
  mini.install(["body", ["div", { class: "list" },
    ["div", ["span", "keyrack-a"], ["span", B + "aaaa"], ["button", "Delete"], ["button", "Delete key"]]]]);
  const r = (await engine.listKeyRows({ click: { display: B + "aaaa", text: "Delete" } }));
  assert.ok(r.clicked, JSON.stringify(r)); // exact label wins over the substring one: one candidate
  mini.install(["body", ["div", ["span", "keyrack-a"], ["span", B + "aaaa"], ["button", "Delete"], ["button", "Delete"]]]);
  assert.match((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Delete" } })).reason, /2 matching buttons/);
});

// Two rows; our row's Delete opens a confirm dialog built by `dialog(...)`.
async function twoRows(dialog) {
  mini.install(["body",
    ["table", ["tbody",
      ["tr", ["td", "keyrack-cohere-test"], ["td", B + "e72U"], ["td", ["button", { id: "del-ours" }, "Delete"]]],
      ["tr", ["td", "default"], ["td", B + "ft8Y"], ["td", ["button", { id: "del-default" }, "Delete"]]]]],
    ["div", { id: "portal" }]]);
  const hits = [];
  document.querySelector("#del-ours").addEventListener("click", () => {
    hits.push("del-ours");
    const d = mini.build(dialog);
    d.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => hits.push("dialog:" + b.textContent)));
    document.querySelector("#portal").append(d);
  });
  document.querySelector("#del-default").addEventListener("click", () => hits.push("del-default"));
  assert.ok((await engine.listKeyRows({ click: { display: B + "e72U", text: "Delete", name: "keyrack-cohere-test" } })).clicked);
  return hits;
}

test("#9 a confirm dialog that names the OTHER key is refused (two-row mock)", async () => {
  for (const named of [
    ["p", "Delete the key ", ["strong", "default"], "?"], // the other row's name
    ["p", "Delete key " + B + "ft8Y?"], // the other row's masked display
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
  let hits = await twoRows(["div", { role: "dialog" }, ["p", "Delete ", ["strong", "keyrack-cohere-test"], " (" + B + "e72U)?"], ["button", "Delete"]]);
  assert.ok((await engine.revokeStep({ kind: "confirm", text: "Delete", name: "keyrack-cohere-test" })).ok);
  assert.deepStrictEqual(hits, ["del-ours", "dialog:Delete"], "the dialog's Delete, not a row's");
  hits = await twoRows(["div", { role: "dialog" }, ["p", "Are you sure you want to delete this key? You cannot undo this action."],
    ["button", "Cancel"], ["button", "I understand, delete this key"]]);
  assert.ok((await engine.revokeStep({ kind: "confirm", text: "I understand, delete this key", name: "keyrack-cohere-test" })).ok);
  assert.deepStrictEqual(hits, ["del-ours", "dialog:I understand, delete this key"]);
});

test("#9 Sentry: a confirm label that only exists on the page behind the dialog is never clicked", async () => {
  const hits = await twoRows(["div", { role: "dialog" }, ["p", "Are you sure you want to revoke " + B + "e72U token?"], ["button", "Cancel"], ["button", "Confirm"]]);
  const r = await engine.revokeStep({ kind: "confirm", text: "Delete", name: "keyrack-cohere-test" });
  assert.strictEqual(r.ok, false);
  assert.match(r.why, /not found in the dialog/);
  assert.deepStrictEqual(hits, ["del-ours"]);
});

test("#9 no row clicked first, a stale dialog, or two new dialogs: refused", async () => {
  mini.install(["body", ["div", { role: "dialog" }, ["button", "Delete"]]]);
  assert.strictEqual((await engine.revokeStep({ kind: "confirm", text: "Delete" })).refuse, true);
  // A dialog that was already open before the row click is not "the" confirmation.
  mini.install(["body", ["div", { role: "dialog", id: "stale" }, ["p", "Delete key?"], ["button", "Delete"]],
    ["table", ["tbody", ["tr", ["td", "keyrack-a"], ["td", B + "aaaa"], ["td", ["button", { id: "rb" }, "Remove"]]]]]]);
  let staleHit = false;
  document.querySelector("#stale button").addEventListener("click", () => { staleHit = true; });
  assert.ok((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Remove" } })).clicked);
  const r = await engine.revokeStep({ kind: "confirm", text: "Delete" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(staleHit, false);
});

test("menu items: only inside the menu the row button controls", async () => {
  mini.install(["body",
    ["div", { role: "menu", id: "menu-other" }, ["div", { role: "menuitem" }, "Delete"]], // another row's open menu
    ["table", ["tbody", ["tr", ["td", "keyrack-a"], ["td", B + "aaaa"], ["td", ["button", { "aria-label": "Actions", "aria-controls": "menu-ours" }, ""]]]]],
    ["div", { role: "menu", id: "menu-ours" }, ["div", { role: "menuitem" }, "Rename"], ["div", { role: "menuitem" }, "Delete"]]]);
  const hits = [];
  document.querySelectorAll("[role=menuitem]").forEach((m) => m.addEventListener("click", () => hits.push(m.parentElement.getAttribute("id"))));
  assert.ok((await engine.listKeyRows({ click: { display: B + "aaaa", text: "Actions" } })).clicked);
  assert.ok((await engine.revokeStep({ kind: "menu", text: "Delete" })).ok);
  // The mock menu never reacts, so the click escalation may try the same item again (bare click, then a pointer
  // sequence). What matters: only our row's menu is ever touched.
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
