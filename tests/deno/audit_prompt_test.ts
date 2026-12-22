import { REVIEW_PROMPT } from "../../site/lib.ts";

for (const f of ["README.md", "skills/keystand/SKILL.md"]) {
  Deno.test(`${f} carries the same review prompt as the website`, async () => {
    const s = await Deno.readTextFile(new URL(`../../${f}`, import.meta.url));
    if (!s.includes(REVIEW_PROMPT)) throw new Error(`${f} is missing REVIEW_PROMPT from site/lib.ts, or it differs`);
  });
}
