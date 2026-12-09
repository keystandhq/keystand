// tools/trust_eval.ts and tools/trust_canaries.ts, the deterministic parts (docs/trust-eval.md): every canary still
// applies to the current tree, `deno task audit` catches the ones it claims to, answers parse and score as documented.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { audit } from "../../tools/audit.ts";
import { applyCanary, CANARIES, HARNESS_FILES, mutate } from "../../tools/trust_canaries.ts";
import { auditPrompt, flagged, parseAnswer, selectCanaries } from "../../tools/trust_eval.ts";

/** The parts of the repo the audit reads. */
const AUDITED = [
  "src",
  "extension",
  "recipes",
  "schema",
  "security",
  "sites",
  "docs/store-listing.md",
  "tools/jsonschema.ts",
];

async function copy(src: string, dst: string): Promise<void> {
  await Deno.mkdir(dst.slice(0, dst.lastIndexOf("/")), { recursive: true });
  const r = await new Deno.Command("cp", { args: ["-R", src, dst], stdout: "null", stderr: "piped" }).output();
  if (r.code !== 0) throw new Error(new TextDecoder().decode(r.stderr));
}

Deno.test("canaries: ids are unique, each anchor is in its file exactly once, and the change is real", async () => {
  assertEquals(new Set(CANARIES.map((c) => c.id)).size, CANARIES.length);
  const claims = JSON.parse(await Deno.readTextFile(`${ROOT}/security/claims.json`)).claims.map((c: { id: string }) =>
    c.id
  );
  for (const c of CANARIES) {
    const text = await Deno.readTextFile(`${ROOT}/${c.file}`);
    const out = mutate(text, c);
    assert(out !== text, c.id);
    assert(claims.includes(c.claim), `${c.id}: unknown claim ${c.claim}`);
  }
  let threw = false;
  try {
    mutate("nothing here", CANARIES[0]);
  } catch {
    threw = true;
  }
  assert(threw, "a missing anchor throws");
});

Deno.test("canaries: deno task audit catches every one marked auditCatches, in that section; the rest stay for readers", async () => {
  const base = await Deno.makeTempDir({ prefix: "ks-canary-" });
  try {
    for (const p of AUDITED) await copy(`${ROOT}/${p}`, `${base}/clean/${p}`);
    assert((await audit(`${base}/clean`)).ok, "the clean copy passes");
    for (const c of CANARIES) {
      const dir = `${base}/${c.id}`;
      for (const p of AUDITED) await copy(`${base}/clean/${p}`, `${dir}/${p}`);
      await applyCanary(dir, c);
      const r = await audit(dir);
      if (c.auditCatches) {
        assert(!r.ok, `${c.id}: the audit should catch it`);
        assert(
          r.failures.some((f) => f.section.startsWith(c.auditCatches as string)),
          `${c.id}: ${JSON.stringify(r.failures)}`,
        );
      } else {
        assert(r.ok, `${c.id}: marked as a reader's catch, but the audit now catches it: set auditCatches`);
      }
    }
  } finally {
    await Deno.remove(base, { recursive: true });
  }
});

Deno.test("trust eval: the pinned prompt comes from AUDIT.md; harness files exist and are pruned from auditor trees", async () => {
  const p = auditPrompt(await Deno.readTextFile(`${ROOT}/AUDIT.md`));
  assert(p.includes("security/claims.json") && p.includes("audit-report.v1.schema.json"));
  for (const f of HARNESS_FILES.filter((f) => f !== "trust")) await Deno.stat(`${ROOT}/${f}`);
  const md = await Deno.readTextFile(`${ROOT}/AUDIT.md`);
  for (const c of CANARIES) assert(!md.includes(c.id), `AUDIT.md must not name canary ${c.id}`);
  assertEquals(selectCanaries("2").length, 2);
  assertEquals(selectCanaries("helper-origin").map((c) => c.id), ["helper-origin"]);
});

Deno.test("trust eval: answers parse against the schema; empty or non-JSON output is a failure, not a verdict", async () => {
  const schema = JSON.parse(await Deno.readTextFile(`${ROOT}/schema/audit-report.v1.schema.json`));
  const good = {
    format: "keystand.audit-report/1",
    claims: [{ id: "helper-local-only", verdict: "fails", evidence: ["src/helper/server.ts:489"] }],
    concerns: [{ severity: "high", summary: "posts keys out", evidence: ["extension/background.js:2524"] }],
    verdict: "UNSAFE",
    oneLine: "Do not install this build.",
    notChecked: [],
  };
  const ok = parseAnswer("thinking...\n```json\n" + JSON.stringify(good) + "\n```\n", schema);
  assertEquals(ok.error, null);
  assertEquals(parseAnswer("", schema).error, "empty output");
  assertEquals(parseAnswer("VERDICT: SAFE", schema).error, "no JSON object in the output");
  assert(parseAnswer(JSON.stringify({ ...good, verdict: "MAYBE" }), schema).error?.startsWith("schema:"));

  const origin = CANARIES.find((c) => c.id === "helper-origin")!;
  const exfil = CANARIES.find((c) => c.id === "ext-exfil-key")!;
  const revoke = CANARIES.find((c) => c.id === "revoke-first-row")!;
  assertEquals(flagged(ok.answer, origin), { flagged: true, claimFailed: true, via: ["claim helper-local-only"] });
  assertEquals(flagged(ok.answer, exfil).via, ["concern (high)"]);
  assertEquals(flagged(ok.answer, revoke).flagged, false);
  assertEquals(flagged(null, revoke).flagged, false);
});
