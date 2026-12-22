// Phase 4 differential suite (docs/keystand-v2-plan.md §9 Phase 4, §10): every JSON-capable command both builds have,
// run by the Python `keyrack` and by keystand against the same temp HOME (tests/deno/_diff4kit.ts: rebuilt from one
// fixture at the same path before each side runs), with the fake store CLIs first on PATH and both helpers on dead
// ports. Outputs, exit codes and the resulting ledger.json must be equal after the normalisation listed in
// _diff4kit.ts (NORMALISED); every other difference is an intentional Phase 4 behaviour listed in
// tests/deno/DIFFERENCES.md and asserted in differences_test.ts.
import { assert } from "./_assert.ts";
import { both, compare, ID, type Step } from "./_diff4kit.ts";

// ---------------------------------------------------------------- tests
Deno.test("diff4: list --json (+filters) on the Phase 4 fixture ledger", async () => {
  const steps: Step[] = [
    { args: ["list", "--json"] },
    { args: ["list", "--json", "--perm", "chat:write"] },
    { args: ["list", "--json", "--scope", "project=golf"] },
    { args: ["list", "--json", "--label", "s*"] },
    { args: ["list", "--json", "--label", "ci"] },
    { args: ["list", "--json", "--perm", "BAD"] },
    { args: ["list"] },
  ];
  compare(steps, await both(steps));
});

Deno.test("diff4: stores --json with the fake CLIs", async () => {
  const steps: Step[] = [{ args: ["stores", "--json"] }];
  const r = await both(steps);
  // each store row gained `label` (verified|beta, 2026-12-17, src/helper/stores/verified.ts); the frozen answer lacks it
  const run = r.ts.runs[0];
  const j = JSON.parse(run.stdout);
  for (const s of j.stores) {
    if (s.label !== "verified" && s.label !== "beta") throw new Error(`store ${s.store} has no label`);
    delete s.label;
  }
  compare(steps, { ...r, ts: { ...r.ts, runs: [{ ...run, stdout: JSON.stringify(j) }] } });
});

Deno.test("diff4: perms <id|site> --json: show, ambiguous, unknown; edits and the ledger after", async () => {
  const steps: Step[] = [
    { args: ["perms", ID.A, "--json"] },
    { args: ["perms", "groq", "--json"] },
    { args: ["perms", "acme", "--json"] },
    { args: ["perms", "beef", "--json"] },
    { args: ["perms", "nope", "--json"] },
    { args: ["perms", "Not A Site!", "--json"] },
    { args: ["perms", ID.S2] },
    { args: ["perms", ID.A, "--set", "a:read,b:write", "--scope", "env=prod", "--json"] },
    { args: ["perms", ID.B, "--add", "x:read", "--json"] },
    { args: ["perms", ID.A, "--rm", "a:read", "--unscope", "project", "--json"] },
    { args: ["perms", ID.K, "--set", "", "--json"] },
    { args: ["perms", ID.K, "--set", "BAD PERM", "--json"] },
    { args: ["perms", ID.A] },
  ];
  compare(steps, await both(steps));
});

Deno.test("diff4: label <id> NEW --json: error, ambiguous, taken, already, renamed; the ledger after", async () => {
  const steps: Step[] = [
    { args: ["label", ID.A, "bad label!", "--json"] },
    { args: ["label", "beef", "x", "--json"] },
    { args: ["label", "zzzz", "x", "--json"] },
    { args: ["label", ID.B, "ci", "--json"] },
    { args: ["label", ID.A, "ci", "--json"] },
    { args: ["label", ID.A, "ci-new", "--json"] },
    { args: ["label", ID.C, "dev", "--json"] },
    { args: ["label", ID.K, "renamed"] },
    { args: ["label", "beef", "x"] },
  ];
  compare(steps, await both(steps));
});

Deno.test("diff4: import (text output) and the ledger + Keychain after", async () => {
  const steps: Step[] = [
    { args: ["import", "groq", "--var", "MISSING"] },
    { args: ["import", "groq", "--var", "IMPORT_ME", "--label", "ci"] },
    { args: ["import", "groq", "--var", "IMPORT_ME", "--label", "imp", "--perm", "chat:write", "--scope", "p=q"] },
    { args: ["import", "groq", "--var", "IMPORT_ME", "--label", "imp"] },
    { args: ["import", "acme", "--var", "OTHER", "--perm", "BAD PERM"] },
    { args: ["import", "Bad Site", "--var", "OTHER"] },
  ];
  compare(steps, await both(steps, ["fakestate/security.json"]));
});

Deno.test("diff4: sync --json: one id, ambiguous, unknown, everything pending, then nothing pending", async () => {
  const steps: Step[] = [
    { args: ["sync", "beef", "--json"] },
    { args: ["sync", "zzzz", "--json"] },
    { args: ["sync", ID.B, "--json"] },
    { args: ["sync", "--json"] },
    { args: ["sync", "--json"] },
    { args: ["sync"] },
  ];
  compare(steps, await both(steps, ["proj/.env", "fakestate/security.json"]));
});

Deno.test("diff4: revoke <id> --json without a helper: not_found, ambiguous, already, needs_confirmation, helper_down", async () => {
  const steps: Step[] = [
    { args: ["revoke", "zzzz", "--json"] },
    { args: ["revoke", "beef", "--json"] },
    { args: ["revoke", "shared", "--json"] },
    { args: ["revoke", ID.C, "--json"] },
    { args: ["revoke", ID.A, "--json"] },
    { args: ["revoke", ID.A, "--yes", "--json"] },
    { args: ["revoke", ID.A] },
  ];
  compare(steps, await both(steps));
});

Deno.test("diff4: get <site> --json with no helper: needs_human", async () => {
  const steps: Step[] = [
    { args: ["get", "groq", "--json"] },
    { args: ["get", "groq", "--json", "--perm", "BAD PERM"] },
    { args: ["get", "groq", "--json", "--label", "a", "--id", "abcd"] },
  ];
  const r = await both(steps);
  // D34 (narrowed 2026-12-15): adding the key by hand is offered only when Keystand can't make it (a broken or blocked
  // recipe, no recipe). Keystand not running is fixed by starting it, so no by-hand routes: the rest is identical,
  // but for the later hint to `keystand plan <site>` (in no frozen golden).
  for (const run of r.ts.runs) assert(!run.stdout.includes("byHand"), run.stdout);
  for (const run of r.ts.runs.slice(0, 1)) {
    const j = JSON.parse(run.stdout);
    if (j.notes.length && /^Next time, `keystand plan groq`/.test(j.notes.at(-1))) j.notes = j.notes.slice(0, -1);
    run.stdout = JSON.stringify(j);
  }
  compare(steps, r);
});

Deno.test("diff4: where <id> --json and where --repo --json", async () => {
  const steps: Step[] = [
    { args: ["where", ID.A, "--json"] },
    { args: ["where", ID.A, "--json", "--no-scan"] },
    { args: ["where", "shared", "--json"] },
    { args: ["where", "zzzz", "--json"] },
    { args: ["where", "--repo", "--json"] },
    { args: ["where", ID.K, "--json", "--no-git"] },
  ];
  compare(steps, await both(steps));
});

Deno.test("diff4: rotate --dry-run --json, --finish --json, --resume --json (no helper)", async () => {
  const steps: Step[] = [
    { args: ["rotate", ID.A, "--dry-run", "--json"] },
    { args: ["rotate", "zzzz", "--dry-run", "--json"] },
    { args: ["rotate", "--expiring", "30d", "--dry-run", "--json"] },
    { args: ["rotate", "--expiring", "1d", "--json"], cwd: "root" },
    { args: ["rotate", "--finish", "--json"] },
    { args: ["rotate", "--finish", ID.D2, "--json"] },
    { args: ["rotate", "--resume", "--json"] },
    { args: ["rotate", "--resume", "--json"] },
    { args: ["rotate", "--finish", "--json"] },
    // a real rotation with no helper: the mint fails cleanly and the old key is active again
    { args: ["rotate", ID.A, "--json"] },
    { args: ["rotate", ID.A, "--dry-run"] },
  ];
  compare(steps, await both(steps));
});

Deno.test("diff4: check <id> --json where no network is needed", async () => {
  const steps: Step[] = [
    { args: ["check", "zzzz", "--json"] },
    { args: ["check", "beef", "--json"] },
    { args: ["check", ID.K, "--json"] },
  ];
  // keystand checks in its helper (D6): run one on a live port for the TS side
  compare(steps, await both(steps, [], { tsHelper: true }));
});
