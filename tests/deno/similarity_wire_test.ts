// The similarity rule's wire shapes: what reaches the helper from a runner is cut to fixed words and numbers, the job
// carries the ledger's facts (never a key), and a made key's similarity yes is not covered by any setting.
import { assert, assertEquals } from "./_assert.ts";
import { cleanSimilar } from "../../src/helper/pwjob.ts";
import { forAgent } from "../../src/core/result.ts";
import { issueNonce, takeNonce } from "../../src/helper/phase4.ts";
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

Deno.test("the job carries the ledger's facts for the score, and no setting stands in for the person's yes", () => {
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
  const args = revokeJobArgs(e, recipe)[0]!;
  assertEquals(args.similar.labelGenerated, true);
  assertEquals(args.similar.rehearsalFound, true);
  assertEquals(args.similar.mintedAt, Date.parse("2026-12-18T10:00:00+00:00"));
  assertEquals(args.similar.confirmFp, undefined);
  // the gate's yes is the ordinary one; the below-threshold yes is never read from a setting at all (the helper takes
  // it only from a request that repeats the question with confirm_match, after an ask showed the row)
  assertEquals(revokeTrusted(e, "trusted_own"), false);
  // never a key the user made, imported or adopted
  for (const over of [{ origin: "discovered" }, { origin: "imported" }, { valueKnown: false }, { owner: "unknown" }]) {
    assertEquals(similarityPin({ ...e, ...over }), false, JSON.stringify(over));
  }
});

Deno.test("a nonce is for one key and one row, used once", () => {
  const n = issueNonce("key-a", "0a1b2c3d");
  assertEquals(takeNonce("key-b", "0a1b2c3d", n), null); // another key; and it is used up
  assertEquals(takeNonce("key-a", "0a1b2c3d", n), null);
  const m = issueNonce("key-a", "0a1b2c3d");
  assertEquals(takeNonce("key-a", "ffffffff", m), null); // another row
  const k = issueNonce("key-a", "0a1b2c3d");
  assertEquals(takeNonce("key-a", "0a1b2c3d", k), "0a1b2c3d");
  assertEquals(takeNonce("key-a", "0a1b2c3d", k), null); // replay
  assertEquals(takeNonce("key-a", "0a1b2c3d", undefined), null);
  assertEquals(takeNonce("key-a", undefined, "x"), null);
});

Deno.test("--confirm-match without a token covers only the key's pending ask, once", () => {
  assertEquals(takeNonce("key-c", undefined, undefined), null); // no ask was shown
  issueNonce("key-c", "0a1b2c3d");
  issueNonce("key-c", "11223344"); // a newer ask replaces the older
  assertEquals(takeNonce("key-d", undefined, undefined), null); // another key has none
  assertEquals(takeNonce("key-c", undefined, undefined), "11223344");
  assertEquals(takeNonce("key-c", undefined, undefined), null); // used
});

Deno.test("--json output carries the row, its fingerprint and the token, so a caller has seen the row", () => {
  const out = forAgent({
    hint: "x",
    similar: { action: "ask", confirm_token: "n", top: { score: 0.5, fp: "0a1b2c3d", words: "w" } },
    matchedBy: "matched by similarity 0.91 (signals: name)",
    similarity: 0.91,
    confirmed: "none",
  });
  assertEquals([out.similar.top.fp, out.similar.confirm_token], ["0a1b2c3d", "n"]);
  assertEquals([out.matchedBy, out.similarity, out.confirmed], [
    "matched by similarity 0.91 (signals: name)",
    0.91,
    "none",
  ]);
});
