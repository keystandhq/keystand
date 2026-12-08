// tools/canary.ts: rows carry identifiers only; the best result per site counts; broken/error sites get an issue,
// needs-login sites a notification; nothing runs gh in a dry run.
import { assertEquals } from "./_assert.ts";
import { body, canary, toRow } from "../../tools/canary.ts";

Deno.test("canary: a helper answer becomes an identifiers-only row", () => {
  const d = {
    format: "v1",
    data: {
      status: "broken",
      failedAt: 2,
      reason: "selector-not-found",
      url: "https://example.com/keys?account=someone",
      account: "someone",
      steps: [{ i: 0, type: "goto", ok: true, text: "Create key" }, { i: 2, action: "click", ok: false, mints: true }],
    },
  };
  assertEquals(toRow("x", d), {
    site: "x",
    status: "broken",
    failedAt: 2,
    reason: "selector-not-found",
    steps: [{ i: 0, action: "goto", ok: true }, { i: 2, action: "click", ok: false, mints: true }],
  });
  assertEquals(toRow("x", { ok: false, status: 409, error: "no extension" }).status, "error");
  assertEquals(toRow("x", { ok: false, status: 409 }).error, "HTTP 409");
});

Deno.test("canary: dry run files issues for broken sites and reports the ones needing a login", async () => {
  const calls: string[] = [];
  const login = await canary([
    { site: "groq", status: "ok", steps: [] },
    { site: "openai", status: "broken", failedAt: 1, steps: [{ i: 1, action: "click", ok: false }] },
    { site: "openai", status: "needs-login", steps: [] },
    { site: "mistral", status: "needs-login", steps: [] },
    { site: "exa", status: "error", error: "HTTP 500", steps: [] },
  ], { repo: "o/r", dry: true, log: (s) => calls.push(s), today: "2026-12-08" });
  assertEquals(login, ["mistral", "openai"]);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].startsWith("gh issue create --title [canary] exa --label canary --body"), true);
});

Deno.test("canary: the issue body", () => {
  assertEquals(
    body(
      { site: "s", status: "broken", failedAt: 3, reason: "r", steps: [{ i: 3, action: "click", mints: true }] },
      "D",
    ),
    "Canary D: **broken** at step 3 (r)\n\n- step 3: click FAILED (mint step, located only)\n\nRe-check: `keystand recipe test s`",
  );
});
