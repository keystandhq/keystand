// The share scrubber (`recipe submit`), carried over from tests/test_lint.py ScrubTest when the Python build was
// removed: the same fixtures the extension's scrub.js passes (tests/scrub.test.js), no email or key-shaped string
// survives, and a long submission falls back to a link without the recipe.
import { assert, assertEquals } from "./_assert.ts";
import { FIX } from "./_helpers.ts";
import { scrubRecipe } from "../../src/core/scrub.ts";
import { KEY_RE } from "../../src/core/patterns.ts";
import { submitUrl } from "../../src/cli/port.ts";

const DIR = `${FIX}/scrub`;
const cases = [...Deno.readDirSync(DIR)].map((e) => e.name).filter((n) => n.endsWith(".in.json")).sort();

Deno.test("scrub: every shared fixture gives its .out.json", () => {
  assert(cases.length >= 3);
  for (const f of cases) {
    const got = scrubRecipe(JSON.parse(Deno.readTextFileSync(`${DIR}/${f}`)));
    assertEquals(got, JSON.parse(Deno.readTextFileSync(`${DIR}/${f.replace(".in.", ".out.")}`)), f);
  }
});

Deno.test("scrub: no email and no key-shaped string survives", () => {
  for (const f of cases) {
    const s = JSON.stringify(scrubRecipe(JSON.parse(Deno.readTextFileSync(`${DIR}/${f}`))));
    assert(!s.replaceAll("[email]", "").includes("@"), f);
    assert(!KEY_RE.test(s), f);
  }
});

Deno.test("submit link: a long submission falls back to a link without the recipe", () => {
  const big = {
    site: "example",
    steps: Array.from({ length: 400 }, () => ({ action: "click", text: "Next page please" })),
  };
  const [url, fits] = submitUrl("example", scrubRecipe(big));
  assert(!fits);
  assert(!new URL(url).searchParams.has("recipe"));
  assert(submitUrl("example", { site: "example" })[1]);
});
