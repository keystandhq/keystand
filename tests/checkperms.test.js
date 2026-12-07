// Engine 8: the checkPerms step (permission checkboxes from `get --perm`). KR6.permsToTick (which labels a job may
// tick) and the in-page checkPerms pass (extension/engine.js) on fixture pages, plus a full replay of the godaddy
// recipe against its mock dashboard. No browser. `node --test tests/`.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const H = require("./replay_harness.js");
const { KR6, engine, mini } = H;

const ALLOWED = ["domains.domain:read", "domains.domain:create", "domains.dns:update"];
const recipe = (o = {}) => ({ site: "example", permsAllowed: ALLOWED, perms: ["domains.domain:read"], ...o });
const box = (label, attrs = {}) => ["label", ["input", { type: "checkbox", ...attrs }], label];
const ticked = () => Object.fromEntries(document.querySelectorAll("input[type=checkbox]").map((b) => [b.closest("label") ? b.closest("label").innerText.trim() : b.getAttribute("id"), b.checked]));
// as applyPerms in background.js: repeat the pass until nothing needs changing
const apply = (a) => {
  let r;
  for (let n = 0; n < 6; n++) {
    r = engine.checkPerms(a);
    if (!r.ok || r.done) return r;
  }
  return r;
};

test("permsToTick: the job's perms, else the default; only from permsAllowed", () => {
  assert.deepStrictEqual(KR6.permsToTick(recipe(), null), { ok: true, perms: ["domains.domain:read"] });
  assert.deepStrictEqual(KR6.permsToTick(recipe(), []), { ok: true, perms: ["domains.domain:read"] });
  assert.deepStrictEqual(KR6.permsToTick(recipe(), ["domains.dns:update", "domains.dns:update"]), { ok: true, perms: ["domains.dns:update"] });
  const out = KR6.permsToTick(recipe(), ["domains.dns:update", "Delete everything"]);
  assert.strictEqual(out.ok, false);
  assert.ok(!out.why.includes("Delete"), "the reason never echoes a requested string");
  assert.strictEqual(KR6.permsToTick(recipe({ permsAllowed: undefined }), ["domains.dns:update"]).ok, false);
  assert.strictEqual(KR6.permsToTick(recipe({ permsAllowed: ["domains.*"] }), ["domains.*"]).ok, false, "no wildcards");
  assert.strictEqual(KR6.permsToTick(recipe({ perms: undefined }), null).ok, false, "nothing to tick");
  assert.strictEqual(KR6.permsToTick(recipe(), [3]).ok, false);
});

test("stepOp: keystand.checkPerms (and the old keyrack spelling)", () => {
  assert.deepStrictEqual(KR6.stepOp({ type: "customStep", name: "keystand.checkPerms", parameters: { scope: "#perms" } }),
    { kind: "checkPerms", scope: "#perms", type: "keystand.checkPerms" });
  assert.strictEqual(KR6.stepOp({ type: "customStep", name: "keyrack.checkPerms", parameters: {} }).scope, null);
});

test("checkPerms: ticks exactly the requested labels, unticks other allowed boxes, leaves the rest alone", () => {
  mini.install(["body",
    ["div", box("domains.domain:read"), box("domains.domain:create", { checked: "" }), box("domains.dns:update")],
    box("I agree to the terms", { checked: "" }),
    box("Send me news")]);
  const r = apply({ want: ["domains.dns:update", "domains.domain:read"], allowed: ALLOWED });
  assert.deepStrictEqual(r, { ok: true, done: true, changed: 0 });
  assert.deepStrictEqual(ticked(), {
    "domains.domain:read": true, "domains.domain:create": false, "domains.dns:update": true,
    "I agree to the terms": true, "Send me news": false,
  });
});

test("checkPerms: label[for], aria-labelledby, aria-label and role=checkbox; case and spacing folded", () => {
  const toggle = function () { this.setAttribute("aria-checked", this.getAttribute("aria-checked") === "true" ? "false" : "true"); };
  mini.install(["body",
    ["input", { type: "checkbox", id: "a1" }], ["label", { for: "a1" }, "  Domains.Domain:Read "],
    ["span", { id: "lbl2" }, "domains.domain:create"], ["input", { type: "checkbox", id: "a2", "aria-labelledby": "lbl2", checked: "" }],
    ["div", { role: "checkbox", "aria-checked": "false", "on:click": toggle, id: "a3" }, "domains.dns:update"]]);
  const r = apply({ want: ["domains.domain:read", "domains.dns:update"], allowed: ALLOWED });
  assert.ok(r.ok && r.done, JSON.stringify(r));
  assert.strictEqual(document.querySelector("#a1").checked, true);
  assert.strictEqual(document.querySelector("#a2").checked, false);
  assert.strictEqual(document.querySelector("#a3").getAttribute("aria-checked"), "true");
  mini.install(["body", ["input", { type: "checkbox", id: "b1", "aria-label": "domains.dns:update" }]]);
  assert.ok(apply({ want: ["domains.dns:update"], allowed: ALLOWED }).done);
  assert.strictEqual(document.querySelector("#b1").checked, true);
});

test("checkPerms: a requested perm with no checkbox fails before anything is clicked", () => {
  mini.install(["body", ["div", box("domains.domain:read"), box("domains.domain:create", { checked: "" })]]);
  const before = ticked();
  const r = engine.checkPerms({ want: ["domains.domain:read", "domains.dns:update"], allowed: ALLOWED });
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.missing, ["domains.dns:update"]);
  assert.deepStrictEqual(ticked(), before, "nothing ticked or unticked");
});

test("checkPerms: a label outside the allowed list is refused, nothing clicked", () => {
  mini.install(["body", box("domains.domain:read"), box("Delete all domains")]);
  const r = engine.checkPerms({ want: ["delete all domains"], allowed: ALLOWED });
  assert.strictEqual(r.ok, false);
  assert.ok(r.refused);
  assert.deepStrictEqual(ticked(), { "domains.domain:read": false, "Delete all domains": false });
});

test("checkPerms: scope narrows to one list; a ticked unknown box inside it fails; two same labels fail", () => {
  const page = (extra = []) => mini.install(["body",
    ["div", { id: "other" }, box("domains.domain:read", { checked: "" })],
    ["div", { id: "dns" }, box("domains.domain:read"), box("domains.dns:update"), ...extra]]);
  page();
  assert.ok(apply({ scope: "#dns", want: ["domains.dns:update"], allowed: ALLOWED }).done);
  assert.strictEqual(document.querySelector("#other input").checked, true, "outside the scope: untouched");
  assert.strictEqual(document.querySelector("#dns input").checked, false);
  page([box("Select everything", { checked: "" })]);
  const r = apply({ scope: "#dns", want: ["domains.dns:update"], allowed: ALLOWED });
  assert.strictEqual(r.ok, false);
  assert.match(r.why, /not in permsAllowed is ticked/);
  page();
  const dup = engine.checkPerms({ want: ["domains.domain:read"], allowed: ALLOWED });
  assert.strictEqual(dup.ok, false, "two visible boxes labelled the same (no scope): refused");
  assert.strictEqual(engine.checkPerms({ scope: "#nope", want: ["domains.domain:read"], allowed: ALLOWED }).ok, false);
});

test("godaddy: the mock dashboard gets exactly the requested scopes; a missing one stops before the mint", async () => {
  const v1 = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "recipes", "godaddy.json"), "utf8"));
  const key = H.fakeKeyFor(v1);
  const mintAt = v1.steps.findIndex((s) => s.mints);
  const state = (p) => Object.fromEntries(p.doc.querySelectorAll(".perm-list input").map((b) => [b.closest("label").innerText.trim(), b.checked]));
  let p = H.mockDashboard(v1, key);
  let r = await H.replayV1(v1, p, "agent-1", ["domains.dns:update", "domains.forward:update"]);
  assert.strictEqual(r.key, key);
  const on = Object.entries(state(p)).filter(([, v]) => v).map(([k]) => k).sort();
  assert.deepStrictEqual(on, ["domains.dns:update", "domains.forward:update"]);
  // default perms when the job names none
  p = H.mockDashboard(v1, key);
  r = await H.replayV1(v1, p);
  assert.deepStrictEqual(Object.entries(state(p)).filter(([, v]) => v).map(([k]) => k).sort(), ["domains.dns:update", "domains.domain:read"]);
  // the page lacks a box the job asks for: perms-missing, the create click never happens
  const short = { ...v1, permsAllowed: v1.permsAllowed.filter((x) => x !== "domains.contact:update") };
  p = H.mockDashboard(short, key);
  r = await H.replayV1(v1, p, "agent-1", ["domains.contact:update"]);
  assert.strictEqual(r.error, "perms-missing");
  assert.ok(!p.trace.includes(`click:${mintAt}`), "never clicked the mint");
  // a perm outside permsAllowed: refused before anything is ticked
  p = H.mockDashboard(v1, key);
  r = await H.replayV1(v1, p, "agent-1", ["domains.everything"]);
  assert.strictEqual(r.error, "perms-refused");
  assert.ok(!p.trace.some((t) => t.startsWith("perm:")), "nothing ticked");
  assert.ok(!p.trace.includes(`click:${mintAt}`));
});
