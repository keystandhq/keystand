// The one revoke identity that is a name alone: a random name Keystand made up, found in exactly one row by the rehearsal
// right after the mint. Each condition missing is a refusal. Plain data, no browser.
import { assertEquals } from "./_assert.ts";
import {
  nameAlonePin,
  revokeGate,
  revokeIdentity,
  revokeJobArgs,
  revokeTrusted,
  rowTextIs,
  similarityPin,
} from "../../src/helper/sitekeys.ts";
import { nameWhole } from "../../src/core/rows.ts";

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

Deno.test("a key pinned by the create response alone opens the list its rehearsal found the row on", () => {
  const sr = { siteKeyId: "key_9f8e7d6c", rowBy: "siteKeyId", matchedBy: "create-response", confidence: "certain" };
  const e = key({ siteRecord: sr, row: { grade: "EXACT", evidence: ["create-response"] } });
  assertEquals((revokeJobArgs(e, recipe)[0] as any).url, LIST);
  // with the simple finder, the recipe's keysPage stays the fallback
  assertEquals((revokeJobArgs(e, recipe, null, true)[0] as any).fallbackUrl, recipe.keysPage);
  // a rehearsal that did not find the row gives no list: keysPage
  const miss = key({ siteRecord: sr, rehearsal: { found: false, listUrl: LIST } });
  assertEquals((revokeJobArgs(miss, recipe)[0] as any).url, recipe.keysPage);
  // a list the ledger kept itself wins
  const own = key({ siteRecord: { ...sr, listUrl: "https://app.example.test/o2/keys" } });
  assertEquals((revokeJobArgs(own, recipe)[0] as any).url, "https://app.example.test/o2/keys");
  // off the recipe's domains: never opened
  const off = key({ siteRecord: sr, rehearsal: { found: true, listUrl: "https://evil.test/keys" } });
  assertEquals((revokeJobArgs(off, recipe)[0] as any).url, recipe.keysPage);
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
// Since 2026-12-18 (docs/invariants.md "Revoke") a made key with no pinned row is found by the similarity rule: the strict
// name-alone pin is still false for each of these, but a key Keystand made and holds gets its name as the hint the score
// starts from (the score decides in the page whether anything is deleted), and never a discovered/imported/unheld key.
for (const [what, over] of missing) {
  Deno.test(`name alone: ${what}: no strict pin; similarity only for a made, held key`, () => {
    const e = key(over);
    assertEquals(nameAlonePin(e), false);
    const made = similarityPin(e);
    assertEquals(made, !["discovered", "imported"].includes(String(over.origin)) && over.valueKnown !== false);
    assertEquals(revokeIdentity(e, recipe)[0] !== null, made);
    assertEquals(revokeJobArgs(e, recipe)[0] !== null, made);
    if (made) assertEquals((revokeJobArgs(e, recipe)[0] as any).similar.labelGenerated, e.labelGenerated === true);
    // no row-pin gate any more (docs/revoke-simple.md): a yes is enough for any key but a found one
    if (over.origin !== "discovered") assertEquals(gate(e).allow, true);
  });
}

Deno.test("name alone: a conflict no longer refuses, and it still needs a yes", () => {
  // a conflict no longer refuses by itself (docs/revoke-simple.md); the yes is still needed
  assertEquals(gate(key({ row: { grade: "CONFLICT" } })).allow, true);
  assertEquals(gate(key(), { yes: false }).allow, false);
  assertEquals(gate(key(), { yes: false, driver: "agent" }).allow, false);
  assertEquals(gate(key(), { driver: "unattended" }).allow, false);
});

Deno.test("name alone: revoke_approval trusted_own does not cover it", () => {
  assertEquals(revokeTrusted(key(), "trusted_own"), false);
});

Deno.test("a row's text is ours only with our name whole in it", () => {
  const n = "ks-test-pin";
  for (const t of [n, `${n} Created today`, `${n} (wXyZ) Delete`, `${n}: read only`, `Name ${n}. Delete`]) {
    assertEquals(nameWhole(t, n), true, t);
    assertEquals(rowTextIs(t, n, n), true, t);
  }
  const not = [
    `${n}2`,
    `${n}-2`,
    `${n}_old`,
    `${n}.bak`,
    `${n}:2`,
    `${n}é`,
    `${n}‑2`,
    `${n}​2`,
    `${n}‍`,
    `${n}…`,
    `old-${n}`,
    `team/${n}`,
    `é${n}`,
    `x⁠${n}`,
    `${n}Read Only`,
    `${n}-2 copied from ${n}`,
  ];
  for (const t of not) {
    assertEquals(nameWhole(t, n), false, t);
    assertEquals(rowTextIs(t, n, n), false, t);
  }
  assertEquals(rowTextIs(`${n}-2 (wXyZ)`, `${n} (wXyZ)`, n), false);
  assertEquals(rowTextIs(`${n} (wXyZ)`, `${n} (wXyZ)`, n), true);
  // row text that doesn't name the key is a plain match, as before
  assertEquals(rowTextIs("production ends wXyZ", "ends wXyZ", n), true);
});

// Extension spot check 2026-12-21: Honeycomb's list is three clicks from its keysPage (the site's front door); the
// extension's get pinned no row (div list), the revoke opened keysPage, landed on an onboarding picker and said "Key list
// didn't load". The simple finder picks the row wherever the list is, so the rehearsal's list is opened for it too.
Deno.test("simple finder: an unpinned made key opens the list its rehearsal found the row on; keysPage the fallback", () => {
  const e = key({ labelGenerated: false }); // a --label key: no name-alone pin, no siteRecord
  assertEquals(nameAlonePin(e), false);
  const [args, , problem] = revokeJobArgs(e, recipe, null, true);
  assertEquals(problem, null);
  assertEquals(args?.url, LIST);
  assertEquals(args?.fallbackUrl, recipe.keysPage);
  // a rehearsal that did not find the row, or a list off the domains: keysPage, as before
  assertEquals(
    revokeJobArgs(key({ labelGenerated: false, rehearsal: { found: false, listUrl: LIST } }), recipe, null, true)[0]
      ?.url,
    recipe.keysPage,
  );
  assertEquals(
    revokeJobArgs(
      key({ labelGenerated: false, rehearsal: { found: true, listUrl: "https://evil.test/keys" } }),
      recipe,
      null,
      true,
    )[0]?.url,
    recipe.keysPage,
  );
  // the strict (non-simple) path is unchanged: no pin, no rehearsal list
  assertEquals(revokeJobArgs(e, recipe)[0]?.url ?? recipe.keysPage, recipe.keysPage);
});
