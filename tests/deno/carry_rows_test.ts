// Row identity for revoke, carried over from tests/test_engine7.py (StructuralIdTest, ConfirmTypeTest) and
// tests/test_server.py when the Python build was removed: structural attributes and shared ids are never a site key
// ID, the revoke job carries every identity for the engine to check before it clicks, typed confirmations are filled
// by the helper, a "gone" row needs proof, and a mask fits only the key it shows. Placeholder keys only.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { maskFits, matchRows, provenGone, siteId, visibleRandom } from "../../src/core/rows.ts";
import { revokeJobArgs, siteRecord } from "../../src/helper/sitekeys.ts";

const FULL = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/good/full.json`));
const recipe = (rv: Record<string, unknown> = {}) => ({
  ...structuredClone(FULL),
  revoke: { rowButton: "Delete", confirmButton: "Delete", ...rv },
});
const COHERE = ["a12B", "cd3E"].map((tail, i) => ({
  display: "•".repeat(7) + tail,
  text: `${i ? "default" : "keyrack-cohere-test"} •••••••${tail} Rename Delete`,
  ids: [
    "data-testid=td-before",
    "data-component=ApiKeyName",
    "data-component=ApiKeyString",
    "data-source-file=KeyPreview.tsx",
    "data-component=ApiKeyActions",
    "data-element=Button",
  ],
}));

Deno.test("rows: component, source-file and test attributes are never a site key ID; a real row key is", () => {
  for (const r of COHERE) assertEquals(siteId(r), null);
  assertEquals(siteId({ ids: ["data-sentry-component=TableRow"] }), null);
  // a list index inside a React key is a row position, not the site's id (Daytona: reactKey=0_value)
  assertEquals(siteId({ ids: ["data-slot=button", "reactKey=0_value"] }), null);
  assertEquals(siteId({ ids: ["reactKey=12_row"] }), null);
  assertEquals(siteId({ ids: ["reactKey=key_8f3a21c9"] }), "key_8f3a21c9");
  assertEquals(siteId({ ids: ["reactKey=TableRow"] }), null);
  assertEquals(siteId({ ids: ["data-state=closed", "aria-expanded=false"] }), null);
  assertEquals(siteId({ ids: ["data-row-key=rowfake01"] }), "rowfake01");
});

Deno.test("rows: Cohere-like rows are recorded by display; an id several rows share is dropped", () => {
  const key = "cohere_" + "k9".repeat(15) + "a12B";
  const rec = siteRecord(COHERE[0], "mask+label", "strong", { rows: COHERE, key });
  assertEquals([rec.siteKeyId ?? null, rec.rowBy], [null, "display"]);
  const shared = [
    { display: null, text: "a", ids: ["data-key=shared01"] },
    { display: null, text: "b", ids: ["data-key=shared01"] },
  ];
  assertEquals(siteRecord(shared[0], "x", "certain", { rows: shared }).siteKeyId ?? null, null);
});

Deno.test("revoke job: a structural id must be matched again; a good one carries every identity", () => {
  const bad = {
    id: "k1",
    site: "cohere",
    label: "keyrack-cohere-test",
    status: "active",
    siteRecord: { siteKeyId: "ApiKeyName", display: "•".repeat(7) + "a12B", confidence: "strong", rowBy: "siteKeyId" },
  };
  const [, , prob] = revokeJobArgs(bad, recipe());
  assert(prob !== null, "a structural id pinned a row");
  const e = {
    id: "k1",
    site: "example",
    label: "agent-one",
    status: "active",
    siteRecord: { siteKeyId: "row-abc123", display: "ex_ab…cd", confidence: "certain" },
  };
  const [args, , p2] = revokeJobArgs(e, recipe());
  assertEquals(p2, null);
  assertEquals([args!.siteKeyId, args!.expectDisplay, args!.name], ["row-abc123", "ex_ab…cd", "agent-one"]);
});

Deno.test("revoke job: confirmType is filled by the helper (the site's own name), engine 7, never sent raw", () => {
  const e = {
    id: "k1",
    site: "example",
    label: "agent-one",
    status: "active",
    siteRecord: { siteKeyId: "row-abc123", confidence: "certain" },
  };
  for (const [ct, want] of [["{label}", "agent-one"], ["DELETE", "DELETE"]]) {
    const [args, need] = revokeJobArgs(e, recipe({ confirmType: ct }));
    assertEquals([args!.confirmValue, need], [want, 7]);
    assert(!("confirmType" in args!));
  }
  const renamed = { ...e, label: "new-name", siteLabel: "agent-one" };
  assertEquals(revokeJobArgs(renamed, recipe({ confirmType: "{siteLabel}" }))[0]!.confirmValue, "agent-one");
  assertEquals(revokeJobArgs(renamed, recipe({ confirmType: "{label}" }))[0]!.confirmValue, "agent-one");
});

Deno.test("revoke job: low confidence or no row identity never makes a job", () => {
  const base = { id: "k1", site: "example", label: "agent-one", status: "active" };
  for (
    const sr of [
      { siteKeyId: "row-abc123", confidence: "probable" },
      { confidence: "certain" },
      {},
    ]
  ) {
    const [args, , prob] = revokeJobArgs({ ...base, siteRecord: sr }, recipe());
    assert(args === null && prob, JSON.stringify(sr));
  }
});

const KEY = "sk-proj-" + "fake0".repeat(9) + "WxYz";
Deno.test("masks: a display fits only the key it shows; visible random characters are counted after the prefix", () => {
  assert(maskFits("sk-...WxYz", KEY));
  assert(maskFits("  sk-…WxYz ", KEY));
  assert(!maskFits("sk-...WxYy", KEY));
  assert(!maskFits("sk-proj-zzzz••••WxYz", KEY));
  assertEquals(visibleRandom("sk-...WxYz", "sk-"), 4);
  assert(visibleRandom("sk-proj-abcdef••••WxYz", "sk-proj-") >= 10);
});

Deno.test("matchRows: a mask that fits several rows, or a label alone, is never one row", () => {
  const rows = [
    { display: "sk-...WxYz", text: "keyrack-ci sk-...WxYz Dec 5 All", ids: [] },
    { display: "sk-...WxYz", text: "other sk-...WxYz Nov 1 All", ids: [] },
    { display: "sk-...Zz99", text: "prod sk-...Zz99 Nov 1 All", ids: [] },
  ];
  assertEquals(matchRows(rows, KEY, "sk-", null, null), [null, ["mask-fits-2-rows", "ambiguous"]]);
  // the two-row tie is only "weak" with our label: never strong enough to revoke
  assertEquals(matchRows(rows, KEY, "sk-", "keyrack-ci", null)[1], ["mask+label", "weak"]);
  // a 4-character tail alone is weak; with our own label in exactly that row it is strong
  assertEquals(matchRows([rows[0], rows[2]], KEY, "sk-", null, null)[1], ["mask-fits-one-row", "weak"]);
  assertEquals(matchRows([rows[0], rows[2]], KEY, "sk-", "keyrack-ci", null)[1], ["mask+label", "strong"]);
  // a name alone (no mask) is never a match
  assertEquals(
    matchRows([{ display: null, text: "keyrack-ci (old)", ids: [] }], KEY, "sk-", "keyrack-ci", null)[0],
    null,
  );
});

Deno.test("provenGone: needs the id missing and no row still showing our mask; an empty listing proves nothing", () => {
  const other = [{ display: "sk-...Zz99", text: "prod sk-...Zz99", ids: ["data-row-key=row-zzz999"] }];
  assert(provenGone(other, "row-abc123", "sk-...WxYz", KEY));
  // a list whose rows carry no ids at all cannot show ours missing (Kong Konnect): never gone
  assert(!provenGone([{ display: "sk-...Zz99", text: "prod sk-...Zz99", ids: [] }], "row-abc123", "sk-...WxYz", KEY));
  // our name still in a row: never gone, whatever the ids say
  assert(
    !provenGone(other.map((r) => ({ ...r, text: "keyrack-ci " + r.text })), "row-abc123", null, KEY, "keyrack-ci"),
  );
  assert(!provenGone([], "row-abc123", "sk-...WxYz", KEY));
  assert(!provenGone([{ display: "sk-...WxYz", text: "ci sk-...WxYz", ids: [] }], "", "sk-...WxYz", KEY));
  assert(!provenGone([{ display: null, text: "ci", ids: ["data-row-key=row-abc123"] }], "row-abc123", null, KEY));
});
