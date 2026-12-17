// keystand search: the baked index is current, the obvious queries find the obvious sites, and a site Keystand can't
// get a key from never looks gettable.
import { assert, assertEquals } from "./_assert.ts";
import { INDEX } from "../../src/generated/search.ts";
import { rank, searchDoc } from "../../src/core/search.ts";
import { categoryLines, searchLines } from "../../src/cli/search.ts";
import { searchModule, shippingSites } from "../../tools/compile.ts";

const all = new Set(INDEX.map((s) => s.site));
const top = (q: string) => rank(q, () => true).slice(0, 8).map((s) => s.site);

Deno.test("search: the baked index matches site/data", async () => {
  // gettable follows the recipes lock, which moves without this file: it is checked one way, below
  const flat = (t: string) => t.replace(/"gettable":(true|false)/g, "");
  const committed = await Deno.readTextFile(new URL("../../src/generated/search.ts", import.meta.url));
  assertEquals(flat(committed), flat(searchModule()), "run deno task compile");
  const ships = shippingSites();
  if (ships) {
    for (const s of INDEX) {
      assert(!s.gettable || ships.has(s.site), `${s.site} has no recipe that ships: deno task compile`);
    }
  }
});

const CASES: [string, string[]][] = [
  ["text to speech", ["elevenlabs", "deepgram", "cartesia"]],
  ["tts", ["elevenlabs", "deepgram", "cartesia"]],
  ["llm", ["openrouter", "groq", "google-ai-studio"]],
  ["email", ["resend", "postmark", "mailgun", "sendgrid"]],
  ["web search", ["exa", "tavily", "parallel"]],
  ["database", ["supabase"]],
  ["vector database", ["pinecone", "qdrant", "weaviate"]],
  ["speech to text", ["deepgram", "assemblyai", "speechmatics"]],
  ["Text-to-Speech API", ["elevenlabs"]],
  ["openai", ["openai"]],
];
for (const [q, want] of CASES) {
  Deno.test(`search: ${q}`, () => {
    const got = top(q);
    for (const s of want) assert(got.includes(s), `${s} not in ${got.join(", ")}`);
  });
}

Deno.test("search: the best site comes first, and unrelated ones stay out", () => {
  assert(["cartesia", "elevenlabs"].includes(top("text to speech")[0]));
  assertEquals(top("web search")[0], "exa");
  assertEquals(INDEX.find((s) => s.site === top("email")[0])!.category, "email");
  assert(!top("email").includes("deepseek"));
  assert(top("llm")[0] !== "llmkiwi");
});

Deno.test("search: a site Keystand can't get comes last and has no get command", () => {
  const can = new Set(all);
  can.delete("resend");
  const doc = searchDoc("email", can);
  const r = doc.results.find((x) => x.site === "resend")!;
  assertEquals([r.gettable, r.get], [false, null]);
  const lines = searchLines(doc, null);
  assert(lines.find((l) => l.startsWith("resend"))!.endsWith("can't get yet"));
  assert(!lines.at(-1)!.includes("resend"));
  assertEquals(
    searchLines(searchDoc("email", new Set()), null).at(-1),
    "Keystand can't get a key from these yet.",
  );
});

Deno.test("search: output is short, ends with the command, and no match is one line", () => {
  const lines = searchLines(searchDoc("llm", all), null);
  assert(lines.length <= 10);
  assert(/^Get one: {2}keystand get [a-z0-9-]+$/.test(lines.at(-1)!));
  assertEquals(searchLines(searchDoc("zzqqxx", all), null).length, 1);
  assertEquals(searchLines(searchDoc("the api", all), null).length, 1);
  assert(!/helper/i.test([...lines, ...categoryLines(null)].join("\n")));
});

Deno.test("search: free-tier words come from the data or aren't there", () => {
  for (const s of INDEX) if (s.free) assertEquals(s.freeTier, true, s.site);
  assertEquals(INDEX.find((s) => s.site === "deepgram")!.free, "$200 in credits");
});
