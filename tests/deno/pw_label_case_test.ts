// A site may store our key's name with a capital first letter (GoldRush: "Ks-3pzr-gr-proj" for "ks-3pzr-gr-proj"). The
// page check before each press of a multi-page or panel revoke compares the whole name with letter case ignored; a piece
// of the name, or another key's name on the page, still refuses.
import { assert, assertEquals } from "./_assert.ts";
import { aboutOurKey, showsName } from "../../src/playwright/revoke.ts";

const row = { n: 0, text: "Ks-3pzr-gr-proj Development Review security", display: null };
const other = { n: 1, text: "Ks-h76b-keystand Development Review security", display: null };
const rows = [row, other];

Deno.test("showsName: the whole name, case and spaces ignored; never a piece", () => {
  assert(showsName("Ks-3pzr-gr-proj\nDevelopment", "ks-3pzr-gr-proj"));
  assert(showsName("KS-3PZR-GR-PROJ", "ks-3pzr-gr-proj"));
  assert(!showsName("Ks-3pzr-gr", "ks-3pzr-gr-proj"));
  assert(!showsName("Ks-h76b-keystand", "ks-3pzr-gr-proj"));
});

Deno.test("aboutOurKey: a panel that shows our name capitalised is ours", () => {
  const w = { body: "Ks-3pzr-gr-proj\nDevelopment Review security\nQuick start Details\nDelete key", dialog: "" };
  assertEquals(aboutOurKey(w, row, rows, { label: "ks-3pzr-gr-proj" }), null);
});

Deno.test("aboutOurKey: still refuses a page without our name, or one that also names another key", () => {
  const none = { body: "Default API Key\nDelete key", dialog: "" };
  assertEquals(
    aboutOurKey(none, row, rows, { label: "ks-3pzr-gr-proj" }),
    "the page does not show our key's name or id",
  );
  const both = { body: "Ks-3pzr-gr-proj\nKs-h76b-keystand\nDelete key", dialog: "" };
  assertEquals(aboutOurKey(both, row, rows, { label: "ks-3pzr-gr-proj" }), "the page shows another key's name or mask");
});
