import { assert, assertEquals } from "./_assert.ts";
import { lintPhases, splitPhases, termsFrom } from "../../src/core/recipe/phases.ts";
import { cmdTerms, termsLines } from "../../src/cli/terms.ts";
import { allowTestRoots } from "./_helpers.ts";

const asks = {
  google: ["email", "openid", "profile"],
  agreements: [{
    text: "By continuing, you accept the Terms.",
    links: ["https://example.com/terms?ref=abc", "javascript:x"],
  }],
  boxes: [{ question: "Send me news", tickedByDefault: true, required: false, links: [] }],
};

Deno.test("terms: a recording becomes terms, links cut to https origin + path", () => {
  const t = termsFrom(asks, "2026-12-16")!;
  assertEquals(t.agreements[0].links, ["https://example.com/terms"]);
  assertEquals(t.google, ["email", "openid", "profile"]);
});

Deno.test("terms: a recording that saw nothing is unknown, not 'asks for nothing'", () => {
  assertEquals(termsFrom({ google: [], agreements: [], boxes: [] }, "2026-12-16"), null);
  assert(termsLines("tavily", null).join(" ").includes("haven't recorded"));
});

Deno.test("terms: printed in plain words, with no terminal escapes from the page", () => {
  const t = termsFrom(asks, "2026-12-16")!;
  t.agreements[0].text = "Accept\u001b[31m this";
  const s = termsLines("example", t).join("\n");
  assert(s.includes("your email address") && s.includes("ticked by default") && !s.includes("\u001b"));
});

Deno.test("terms: they live in the sign-up phase, and the lint checks their shape", () => {
  const p = splitPhases({ site: "example", steps: [] });
  // deno-lint-ignore no-explicit-any
  (p.phases as any).signUp.terms = { seen: "yesterday" };
  assert(lintPhases(p, "example").some((e) => e.includes("signUp.terms")));
});

Deno.test("terms: --json, a site with nothing recorded, and a bad site name", async () => {
  const out: string[] = [], err: string[] = [];
  const say = (s: string) => void out.push(s);
  assertEquals(await cmdTerms(["nobody"], true, [], say, (s) => void err.push(s)), 0);
  assertEquals(JSON.parse(out.join("\n")).recorded, false);
  assertEquals(await cmdTerms(["../etc"], false, [], say, (s) => void err.push(s)), 1);
});

Deno.test("terms: a site nobody signed up to falls back to its sign-up page, and says so", async () => {
  const d = Deno.realPathSync(Deno.makeTempDirSync());
  allowTestRoots(d);
  Deno.mkdirSync(`${d}/terms`);
  Deno.writeTextFileSync(
    `${d}/terms/example.json`,
    JSON.stringify({ seen: "2026-12-16", google: [], agreements: asks.agreements, boxes: [] }),
  );
  const out: string[] = [];
  assertEquals(await cmdTerms(["example"], false, [d], (s) => out.push(s), () => {}), 0);
  assertEquals(out.at(-1), "  Read from its sign-up page, 2026-12-16. Sites change their terms.");
  Deno.removeSync(d, { recursive: true });
});
