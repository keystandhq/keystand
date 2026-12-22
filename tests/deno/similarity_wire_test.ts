// The extension similarity rule's wire shapes, and the Playwright job's facts for the simple finder (never a key).
// carries the ledger's facts (never a key), and a made key's similarity yes is not covered by any setting.
import { assert, assertEquals } from "./_assert.ts";
import { cleanSimilar } from "../../src/helper/pwjob.ts";
import { revokeJobArgs, revokeTrusted, similarityPin } from "../../src/helper/sitekeys.ts";

Deno.test("cleanSimilar keeps an action, scores, signal names, a fingerprint, words and a date, and nothing else", () => {
  const c = cleanSimilar({
    action: "ask",
    top: {
      score: 0.62,
      signals: ["name", "x y z", "created-near-mint"],
      fp: "0a1b2c3d",
      words: "ks-x   Created   today",
      display: "sk-ab••••cd",
      date: "2026-12-18",
      extra: "no",
    },
    second: { score: 0.1, signals: ["created-near-mint"], fp: "aaaaaaaa" },
    key: "sk-never",
  });
  assertEquals(c, {
    action: "ask",
    top: {
      score: 0.62,
      signals: ["name", "created-near-mint"],
      fp: "0a1b2c3d",
      words: "ks-x Created today",
      display: "sk-ab••••cd",
      date: "2026-12-18",
    },
    second: { score: 0.1, signals: ["created-near-mint"] },
  });
  assertEquals(cleanSimilar({ action: "delete-everything", top: null }), null);
  assertEquals(cleanSimilar({ action: "ask", top: { score: 7, signals: [] } })?.top, null);
  assertEquals(cleanSimilar("x"), null);
});

Deno.test("the Playwright job carries the ledger's facts for the simple finder, with no row pinned beforehand", () => {
  const e = {
    id: "abc123def456",
    site: "example",
    label: "keystand-app-k7f2",
    status: "active",
    origin: "created",
    owner: "yours",
    valueKnown: true,
    labelGenerated: true,
    createdAt: "2026-12-18T10:00:00+00:00",
    rehearsal: { found: true },
  };
  const recipe = {
    domains: ["example.test"],
    keysPage: "https://app.example.test/",
    revoke: { rowButton: "Delete", confirmButton: "Delete" },
  };
  assert(similarityPin(e));
  const args = revokeJobArgs(e, recipe, null, true)[0]!;
  assertEquals([args.simple, args.name, args.siteKeyId, args.display, args.similar], [
    true,
    "keystand-app-k7f2",
    undefined,
    undefined,
    undefined,
  ]);
  assertEquals(revokeTrusted(e, "trusted_own"), false);
  // an extension job keeps the earlier similarity facts
  assertEquals(revokeJobArgs(e, recipe)[0]!.similar.labelGenerated, true);
  // never a key the user made, imported or adopted
  for (const over of [{ origin: "discovered" }, { origin: "imported" }, { valueKnown: false }, { owner: "unknown" }]) {
    assertEquals(similarityPin({ ...e, ...over }), false, JSON.stringify(over));
  }
});
