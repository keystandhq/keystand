// The simple row finder, extension side (docs/revoke-simple.md): the block in extension/engine.js between the ks-rowfind
// markers decides exactly as src/core/rowfind.ts does, on the same vectors. (The page cases: tests/revoke_simple_ext.test.js.)
import { assert, assertEquals } from "./_assert.ts";
import { decide, type Known, type RowEvidence, stillOurs, toolsFor } from "../../src/core/rowfind.ts";

const src = await Deno.readTextFile(new URL("../../extension/engine.js", import.meta.url));
const a = src.indexOf("/* ks-rowfind:begin */"), b = src.indexOf("/* ks-rowfind:end */");
assert(a > 0 && b > a, "markers in engine.js");
const page = new Function(`${src.slice(a, b)}\nreturn { decide, stillOurs, toolsFor };`)() as {
  decide: typeof decide;
  stillOurs: typeof stillOurs;
  toolsFor: typeof toolsFor;
};

const NAME = "keystand-k-demo-w5dt";
const ev = (...rows: string[][]): RowEvidence[] => rows.map((pieces, index) => ({ index, pieces }));
const sets: RowEvidence[][] = [
  [],
  ev(["production"]),
  ev([`Actions for ${NAME}`, `Actions for ${NAME}`]),
  ev([NAME + "Read Only", NAME, "Read Only"], ["production", "production"]),
  ev([NAME.slice(0, 14) + "…"], ["production"]),
  ev([NAME + "-2", NAME + "-2"], [NAME, NAME]),
  ev([NAME + "-2"], ["production"]),
  ev([NAME], [NAME], ["production"]),
  ev(["production", "id key_abc123"], [NAME, "sk-...wxyz"]),
  ev(["a-key"], ["b-key"]),
  ev([NAME.toUpperCase().replace("-", "​-")], ["production"]),
  [{ index: 0, pieces: ["x"], display: "sk-ab••••...cd34" }, { index: 1, pieces: ["y"], display: "sk-zz••••yy99" }],
  [{ index: 0, pieces: ["e2b-keystand-ks-e2b-p7bf"] }, { index: 1, pieces: ["other"] }],
  // 2026-12-20: same prefix and bullets for every key; the random part through what sites do to names
  [{ index: 0, pieces: ["my laptop key"], display: "sk-proj-••••••••" }],
  [{ index: 0, pieces: ["a"], display: "sk-proj-••••••••" }, {
    index: 1,
    pieces: ["ks-k7f2-myapp"],
    display: "sk-proj-••••••••",
  }],
  [{ index: 0, pieces: ["a"], display: "sk-ab••••cd34" }, { index: 1, pieces: ["b"], display: "sk-zz••••yy99" }],
  ev(["KS K7F2 M…"], ["prod"]),
  ev(["ksk7f2myapp"], ["ks_k7f2_myapp"]),
  ev(["ks-k7f2-my…"], ["xks-k7f2"], ["id key_abc123"]),
  ev(["id key_abc123-2"], ["ks-k7f2-myapp"]),
  // 2026-12-21: the only row left is another key (another name, another site id, another mask)
  ev(["my laptop key", "key_zzz999"]),
  [{ index: 0, pieces: ["prod"], display: "sk-zz••••yy99" }],
];
const knowns: Known[] = [
  { name: NAME },
  { name: NAME, siteKeyId: "key_abc123", display: "sk-...wxyz" },
  { display: "sk-ab••••cd34" },
  { display: "sk-ab••••" },
  { name: "keystand-ks-e2b-p7bf" },
  { name: NAME, position: { index: 1, count: 2 } },
  { name: "ks-k7f2-myapp", display: "sk-proj-••••••••" },
  { name: "ks_k7f2_myapp", siteKeyId: "key_abc123", display: "sk-ab••••cd34" },
  { display: "sk-proj-••••••••" },
  { siteKeyId: "key_abc123" },
  { name: NAME, position: { index: 0, count: 1 } },
  {},
];

Deno.test("the page side (engine.js) finds rows exactly as the core does", () => {
  for (const rows of sets) {
    for (const k of knowns) {
      const msg = JSON.stringify({ rows, k });
      assertEquals(page.decide(rows, k), decide(rows, k), msg);
      assertEquals(page.stillOurs(rows, k), stillOurs(rows, k), msg);
      assertEquals([...page.toolsFor(rows, k)], [...toolsFor(rows, k)], msg);
    }
  }
});
