// `keystand about` needs no helper or files and names where an agent starts; `plan --all` covers every known site.
import { assert, assertEquals } from "./_assert.ts";
import { about, renderAbout, START_HERE } from "../../src/cli/about.ts";

Deno.test("about --json is keystand.about/1 and starts with about, skill-md, plan", () => {
  const a = JSON.parse(renderAbout("9.9.9", 9, true));
  assertEquals(a.schema, "keystand.about/1");
  assertEquals(a.engine, 9);
  const s = a.start_here.join("\n");
  for (const w of ["about --json", "skill-md", "plan"]) assert(s.includes(w), w);
  assertEquals(Object.keys(a.exit_codes), ["0", "1", "2", "3"]);
  assert(a.human_only.some((x: string) => x.includes("CAPTCHA")));
});

Deno.test("about names no key value and the usage opens with the agent hint", () => {
  assert(!JSON.stringify(about("1", 9)).match(/sk-|hf_/));
  assert(START_HERE[0].includes("about --json") && START_HERE[2].includes("plan"));
  assert(START_HERE[1].includes("keystand search"));
});
