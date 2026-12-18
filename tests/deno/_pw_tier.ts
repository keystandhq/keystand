// The browser tests' two tiers. The smoke set below is what only a real browser proves and what the release gate runs
// (tools/test_release.sh, each in its own process: tools/test_smoke.ts). Every other browser test runs only with
// KEYSTAND_PW_ALL=1. Both need KEYSTAND_PW_CORE (each test's own `ignore: !HAVE`). Real sites are tested by running
// Keystand on them; a new safety rule gets a unit test on plain data first.
export const SMOKE: Array<[file: string, name: string]> = [
  // mint once, read the key
  [
    "pw_run_test.ts",
    "playwright run: the groq recipe on a stand-in keys page (canary never clicks create; mint needs approval; key stays in memory)",
  ],
  // a plain dialog revoke, end to end through `keystand revoke`
  [
    "pw_revoke_wire_test.ts",
    "keystand revoke (playwright): a plain dialog revoke, pinned by the ledger's masked display",
  ],
  // another row is never pressed
  ["pw_run_test.ts", "playwright revoke: our row has no delete button and another row has one: nothing is pressed"],
  // the wrong-name "-2" row
  ["pw_run_test.ts", "playwright revoke: a button labelled for a key whose name starts like ours is not ours"],
  // nor a key whose name only starts like ours, however the rest of its name is drawn
  [
    "pw_run_test.ts",
    "playwright pin: text in an inline-block with no gap after our name is part of a longer name: never revoked",
  ],
  // the last key: an empty list is proof, a failed load is not
  [
    "pw_run_test.ts",
    "playwright revoke: the last key is proven gone by the list saying it is empty; a page that only lost its rows is not",
  ],
  // the similarity rule: ours beside a lookalike is deleted and the lookalike is never pressed; a lookalike alone asks a person
  [
    "pw_revoke_wire_test.ts",
    "keystand revoke (playwright, similarity): our exact name beside a lookalike is deleted, the lookalike never",
  ],
  [
    "pw_revoke_wire_test.ts",
    "keystand revoke (playwright, similarity): a lookalike alone asks a person; --yes, --json and the terminal_yes of the gate do not answer it; a person's yes covers that row",
  ],
  // a native confirm
  [
    "pw_run_test.ts",
    "playwright revoke: a native confirm is accepted only when its text is the recipe's, else cancelled",
  ],
  ["pw_revoke_wire_test.ts", "keystand revoke (playwright): Deepgram's overlay confirm"],
  // an expiry, on our row only
  ["pw_revoke_wire_test.ts", "keystand revoke (playwright): expiry, the key answers 401 twice: revoked"],
  [
    "pw_signin_test.ts",
    "playwright sign-in: the site's Google button, the profile's own account, basic consent, back on the site",
  ],
  ["pw_signin_test.ts", "playwright sign-in: the terms box after the Google press stays unticked without accept_terms"],
  // a paid plan is not pressed
  [
    "pw_run_test.ts",
    "playwright welcome: a default the site chose stands and Continue is pressed; a preselected plan is left to a person",
  ],
  ["pw_layers_test.ts", "layers: a consent banner is declined, never accepted, and the control it covered is pressed"],
];

const ALL = Deno.env.get("KEYSTAND_PW_ALL") === "1";

/** Deno.test for a browser test: ignored unless it is in the smoke set or KEYSTAND_PW_ALL=1. */
export function pwTest(t: Deno.TestDefinition): void {
  Deno.test({ ...t, ignore: t.ignore || !(ALL || SMOKE.some(([, name]) => name === t.name)) });
}
