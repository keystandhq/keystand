// Every fixed `reason:` the helper's revoke answers with must map to a fixed telemetry kind (WHY_KINDS), so the dev log
// never shows `error none`. src/playwright/revoke*.ts only carry free-text runner sentences (never a result reason).
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { WHY_KINDS } from "../../src/core/telemetry.ts";
import { KINDS } from "../../src/core/telemetry_schema.ts";
import { API_IDENTITY_SENTENCE, apiIdentityRevoke, revokeUnsupportedOf } from "../../src/helper/sitekeys.ts";

Deno.test("telemetry: every reason in phase4.ts has a WHY_KINDS entry, and every kind is in the schema", async () => {
  const src = await Deno.readTextFile(`${ROOT}/src/helper/phase4.ts`);
  const reasons = new Set<string>();
  // `reason: "x"`, and `reason: a ? "x" : b ? "y" : "z"` up to the line ending in a comma
  for (const m of src.matchAll(/\breason: ((?:[^,;{}]|\n)*?),\n/g)) {
    for (const q of m[1].replace(/===\s*"[^"]*"/g, "").matchAll(/"([a-z_-]+)"/g)) reasons.add(q[1]);
  }
  for (const m of src.matchAll(/\breason: "([a-zA-Z_-]+)"/g)) reasons.add(m[1]);
  assert(reasons.size >= 10, `found only ${[...reasons]}`);
  for (const r of reasons) {
    if (/^(none|null)$/.test(r) || r === "") continue;
    assert(Object.hasOwn(WHY_KINDS, r), `reason "${r}" has no WHY_KINDS entry`);
  }
  for (const [r, k] of Object.entries(WHY_KINDS)) assert((KINDS as readonly string[]).includes(k), `${r} -> ${k}`);
  for (const r of ["key_still_valid", "could_not_verify"]) assert(Object.hasOwn(WHY_KINDS, r));
  assert((KINDS as readonly string[]).includes("unmapped-reason"));
});

Deno.test("guard: an api-kind recipe with no row control is unsupported with fixed words; others are not", () => {
  const polar = { kind: "api", revoke: { note: "self-expires" }, keysPage: "https://api.example.com/v1/identity" };
  assert(apiIdentityRevoke(polar));
  assertEquals(revokeUnsupportedOf(polar), API_IDENTITY_SENTENCE);
  assertEquals(revokeUnsupportedOf({ kind: "api" }), API_IDENTITY_SENTENCE);
  assertEquals(revokeUnsupportedOf({ kind: "api", revoke: { rowButton: "Delete" } }), null);
  assertEquals(revokeUnsupportedOf({ revoke: { note: "x" } }), null);
});
