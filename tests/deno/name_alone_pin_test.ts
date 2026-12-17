// The one revoke identity that is a name alone: a random name Keystand made up, found in exactly one row by the rehearsal
// right after the mint. Each condition missing is a refusal. Plain data, no browser.
import { assertEquals } from "./_assert.ts";
import { nameAlonePin, revokeGate, revokeIdentity, revokeJobArgs, revokeTrusted } from "../../src/helper/sitekeys.ts";

const LABEL = "keystand-app-k7f2";
const LIST = "https://app.example.test/o1/keys";
const key = (over: Record<string, unknown> = {}) => ({
  id: "abc123def456",
  site: "example",
  label: LABEL,
  status: "active",
  origin: "created",
  owner: "yours",
  valueKnown: true,
  source: "extension",
  labelGenerated: true,
  rehearsal: { found: true, listUrl: LIST },
  ...over,
});
const recipe = {
  domains: ["example.test"],
  keysPage: "https://app.example.test/",
  revoke: { rowButton: "Delete", confirmButton: "Delete" },
};
const ctx = { driver: "human", yes: true, approved: false, lastUsed: null, breaks: [] };
// deno-lint-ignore no-explicit-any
const gate = (e: any, over: Record<string, unknown> = {}) => revokeGate(e, { ...ctx, ...over } as any);

Deno.test("name alone: both conditions: the row is the generated name, on the list the rehearsal saw", () => {
  const e = key();
  assertEquals(nameAlonePin(e), true);
  assertEquals(revokeIdentity(e, recipe), [{ rowText: LABEL }, null]);
  const [args, , problem] = revokeJobArgs(e, recipe);
  assertEquals(problem, null);
  assertEquals(args?.rowText, LABEL);
  assertEquals(args?.name, LABEL);
  assertEquals(args?.url, LIST);
  assertEquals(gate(e).allow, true);
});

const missing: Array<[string, Record<string, unknown>]> = [
  ["a --label (not generated)", { labelGenerated: undefined }],
  ["labelGenerated false", { labelGenerated: false }],
  ["no rehearsal", { rehearsal: undefined }],
  ["a rehearsal that did not find one row", { rehearsal: { found: false, listUrl: LIST } }],
  ["a rehearsal that only says something truthy", { rehearsal: { found: "yes" } }],
  ["a discovered key", { origin: "discovered", source: "discover" }],
  ["a discovered key whose value is unknown", { origin: "discovered", source: "discover", valueKnown: false }],
  ["an imported key", { origin: "imported", source: "import" }],
  ["a key whose value is not held", { valueKnown: false }],
  ["a name changed on the site", { siteLabel: "production" }],
  ["a name too short to be a generated one", { label: "prod" }],
];
for (const [what, over] of missing) {
  Deno.test(`name alone: ${what}: no identity, and no revoke`, () => {
    const e = key(over);
    assertEquals(nameAlonePin(e), false);
    assertEquals(revokeIdentity(e, recipe)[0], null);
    assertEquals(revokeJobArgs(e, recipe)[0], null);
    if (over.origin !== "discovered") assertEquals(gate(e).allow, false);
  });
}

Deno.test("name alone: a key that has a site record is judged by that record only", () => {
  for (const confidence of ["weak", "ambiguous"]) {
    const e = key({ siteRecord: { confidence, rowBy: null } });
    assertEquals(nameAlonePin(e), false);
    assertEquals(revokeIdentity(e, recipe)[0], null);
    assertEquals(gate(e).allow, false);
  }
  const e = key({ siteRecord: { confidence: "certain", rowBy: "display", display: "ab...yz" } });
  assertEquals(revokeIdentity(e, recipe)[0], { display: "ab...yz" });
});

Deno.test("name alone: a conflict stays a conflict, and it still needs a yes", () => {
  assertEquals(gate(key({ row: { grade: "CONFLICT" } })).allow, false);
  assertEquals(gate(key(), { yes: false }).allow, false);
  assertEquals(gate(key(), { yes: false, driver: "agent" }).allow, false);
  assertEquals(gate(key(), { driver: "unattended" }).allow, false);
});

Deno.test("name alone: revoke_approval trusted_own does not cover it", () => {
  assertEquals(revokeTrusted(key(), "trusted_own"), false);
});
