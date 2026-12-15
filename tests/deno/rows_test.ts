// src/core/rows.ts vs the Python build's frozen answers (site_id noise filter, two-proof "gone", mask+label), on the
// cases from the live OpenAI run and the existing recordings' shapes. Placeholder keys only.
import { assertEquals } from "./_assert.ts";
import { frozenAll } from "./_frozen.ts";
import { maskFits, matchRows, provenGone, type Row, siteId, visibleRandom } from "../../src/core/rows.ts";

const KEY = "sk-proj-" + "fake0".repeat(9) + "WxYz";
const OR_KEY = "sk-or-v1-" + "fake0".repeat(12) + "c1d";
const rowsOpenAI: Row[] = [
  { display: "sk-...WxYz", text: "keyrack-ci sk-...WxYz Dec 5 All", ids: ["data-state=closed", "aria-expanded=false"] },
  { display: "sk-...Zz99", text: "prod sk-...Zz99 Nov 1 All", ids: ["data-state=closed"] },
];
const cases: { fn: string; args: unknown[] }[] = [
  { fn: "mask_fits", args: ["sk-...WxYz", KEY] },
  { fn: "mask_fits", args: ["sk-proj-fake0f••••WxYz", KEY] },
  { fn: "mask_fits", args: ["sk-...WxYy", KEY] },
  { fn: "mask_fits", args: ["  sk-…WxYz ", KEY] },
  { fn: "mask_fits", args: ["sk-or-v1-fak***c1d", OR_KEY] },
  { fn: "visible_random", args: ["sk-...WxYz", "sk-"] },
  { fn: "visible_random", args: ["sk-proj-abcdef••••WxYz", "sk-proj-"] },
  {
    fn: "site_id",
    args: [{ ids: ["data-state=closed", "data-color=red", "aria-controls=radix-1", "data-row-key=rowfake01"] }],
  },
  { fn: "site_id", args: [{ ids: ["reactKey=[k]:key_ErYbFake0x", "id=123456789"] }] },
  { fn: "site_id", args: [{ ids: ["data-testid=key-row-1", "data-id=12345678"] }] },
  { fn: "site_id", args: [{ ids: ["data-row-key=[KEY-LIKE 32 chars, starts feed…]"] }] },
  { fn: "site_id", args: [{ ids: ["data-key=abc"] }] },
  { fn: "match_rows", args: [rowsOpenAI, KEY, "sk-", "keyrack-ci", null] },
  { fn: "match_rows", args: [rowsOpenAI, KEY, "sk-", null, null] },
  {
    fn: "match_rows",
    args: [[...rowsOpenAI, { display: null, text: "keyrack-ci (old)" }], KEY, "sk-", "keyrack-ci", null],
  },
  {
    fn: "match_rows",
    args: [[{ display: null, text: "agent-one(c1d) Never" }], OR_KEY, "sk-or-v1-", "agent-one", "agent-one(c1d)"],
  },
  {
    fn: "match_rows",
    args: [[{ display: "sk-...WxYz", text: "a" }, { display: "sk-...WxYz", text: "b" }], KEY, "sk-", "b", null],
  },
  { fn: "match_rows", args: [[], KEY, "sk-", "x", null] },
  { fn: "gone", args: [rowsOpenAI, "rowfake01", "sk-...WxYz", KEY] },
  { fn: "gone", args: [[rowsOpenAI[1]], "rowfake01", "sk-...WxYz", KEY] },
  { fn: "gone", args: [[], "rowfake01", "sk-...WxYz", KEY] },
  { fn: "gone", args: [[{ ...rowsOpenAI[1], ids: ["data-row-key=rowfake01"] }], "rowfake01", "sk-...WxYz", KEY] },
];

Deno.test("rows: mask_fits / visible_random / site_id / match_rows / gone agree with the Python build (frozen)", async () => {
  const py = await frozenAll<unknown>("rows_test", "rows", cases);
  const ts = cases.map((c) => {
    const a = c.args as any[];
    switch (c.fn) {
      case "mask_fits":
        return maskFits(a[0], a[1]);
      case "visible_random":
        return visibleRandom(a[0], a[1]);
      case "site_id":
        return siteId(a[0]);
      case "match_rows":
        return matchRows(a[0], a[1], a[2], a[3], a[4]);
      case "gone":
        return provenGone(a[0], a[1], a[2], a[3]);
    }
  });
  assertEquals(ts, py);
  assertEquals(ts[12], [rowsOpenAI[0], ["mask+label", "strong"]], "the OpenAI case: short tail + own label");
  assertEquals(ts[7], "rowfake01", "UI-state attributes are never an id");
  assertEquals(ts[18], false, "a live row (mask still shown) is never gone");
});
