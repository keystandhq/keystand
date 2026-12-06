// Site briefs (docs/keystand-v2-plan.md §7.1, Phase 2 exit): the five seed briefs lint clean; a brief with a step,
// a selector, a fill value, an email, a key, an off-domain or http URL, or an observed fact without its run fails.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT, tempHome, tsCli } from "./_helpers.ts";
import { lintBrief } from "../../src/core/brief.ts";

const REG = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`));
const SEEDS = ["cloudflare", "lumalabs", "openai", "openrouter", "zai"];
const load = async (s: string) => JSON.parse(await Deno.readTextFile(`${ROOT}/briefs/${s}.json`));

Deno.test("briefs: the five seed briefs lint clean (with the registry); every brief in briefs/ passes lint", async () => {
  const files = [...Deno.readDirSync(`${ROOT}/briefs`)].map((e) => e.name).filter((f) => f.endsWith(".json")).sort();
  for (const s of SEEDS) assert(files.includes(`${s}.json`), s);
  for (const s of SEEDS) assertEquals(lintBrief(await load(s), s, { registry: REG }), [[], []], s);
  for (const f of files) {
    assertEquals(lintBrief(await load(f.slice(0, -5)), f.slice(0, -5), { registry: REG })[0], [], f);
  }
});

Deno.test("briefs: Luma records the dream-machine vs agents.lumalabs.ai disagreement, observed winning", async () => {
  const b = await load("lumalabs");
  assertEquals(b.check.value.url, "https://agents.lumalabs.ai/v1/files");
  assertEquals(b.check.confidence, "observed");
  assert(b.check.run?.date, "names its run");
  assertEquals(b.envVars.value.primary, "LUMA_AGENTS_API_KEY");
  const d = b.disagreements.find((x: any) => x.field === "check");
  assert(
    String(d.docs).includes("api.lumalabs.ai/dream-machine") && String(d.observed).includes("agents.lumalabs.ai/v1"),
  );
});

Deno.test("brief lint: steps, selectors, fills, PII, off-domain URLs and anonymous observations fail", async () => {
  const good = await load("openrouter");
  const bad = (f: (b: any) => void, want: string) => {
    const b = structuredClone(good);
    f(b);
    const [errs] = lintBrief(b, "openrouter", { registry: REG });
    assert(errs.some((e) => e.includes(want)), `${want}: ${JSON.stringify(errs)}`);
  };
  bad((b) => b.steps = [{ action: "click", text: "Create" }], "never steps");
  bad((b) => b.revoke.value.selectors = [["aria/Delete"]], "never steps, selectors");
  bad((b) => b.revoke.value.how = "aria/Delete key", "looks like a selector");
  bad((b) => b.dashboard.value.fill = "{label}", "fill values");
  bad((b) => b.notes = "ask support at help@example.com", "email");
  bad((b) => b.notes = "example key sk-or-v1-" + "ab12".repeat(10), "key-like");
  bad((b) => b.notes = "id 3fa85f64-5717-4562-b3fc-2c963f66afa6", "UUID");
  bad((b) => b.dashboard.value.keysPage = "https://evil.example.net/keys", "not one of the brief's domains");
  bad((b) => b.check.source = "http://openrouter.ai/docs", "https");
  bad((b) => b.domains.value.official.push("evil.example.net"), "not under openrouter's registered domains");
  bad((b) => {
    b.check.confidence = "observed";
    delete b.check.run;
  }, "names its run");
  bad((b) => {
    b.check.confidence = "observed";
    b.check.run = { account: "me" };
  }, "never an account");
  bad((b) => b.format = "keystand.recipe/2", "format");
  bad((b) => delete b.envVars, "envVars: required");
  bad((b) => b.check.fetchedAt = "yesterday", "fetchedAt");
  bad((b) => b.expiry = { value: {}, source: "https://openrouter.ai/docs" }, "expiry.confidence: required");
  assertEquals(
    lintBrief(good, "groq", { registry: REG })[0].some((e) => e.includes("doesn't match the file name")),
    true,
  );
});

Deno.test("CLI: brief lint / brief show / info <site>", async () => {
  const home = await tempHome();
  let r = await tsCli(["brief", "lint"], home);
  assertEquals(r.code, 0, r.stderr);
  assert(/(\d+)\/\1 briefs pass\n$/.test(r.stdout), r.stdout);
  r = await tsCli(["info", "lumalabs", "--json"], home);
  const info = JSON.parse(r.stdout);
  assertEquals([info.schema, info.envVar, info.shownOnce, info.check], [
    "keyrack.info/1",
    "LUMA_AGENTS_API_KEY",
    true,
    "https://agents.lumalabs.ai/v1/files",
  ]);
  assertEquals(info.disagreements, ["check"]);
  r = await tsCli(["info", "openai"], home);
  assert(r.stdout.includes("keys page:") && r.code === 0);
  r = await tsCli(["brief", "show", "zai"], home);
  assertEquals(JSON.parse(r.stdout).site, "zai");
  const tmp = await Deno.makeTempDir();
  const b = await load("zai");
  b.notes = "mail me: someone@example.com";
  await Deno.writeTextFile(`${tmp}/zai.json`, JSON.stringify(b));
  r = await tsCli(["brief", "lint", `${tmp}/zai.json`], home);
  assertEquals(r.code, 1);
  assert(r.stdout.includes("email"));
});
