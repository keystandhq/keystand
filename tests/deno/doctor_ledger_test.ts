// The doctor's ledger lines (src/cli/profiles.ts ledgerLines): keys are counted without pending rows, an interrupted
// mint names its site and row id with the forget command, and a mint still running is not called interrupted.
import { assert, assertEquals } from "./_assert.ts";
import { ledgerLines, MINTING_NOW_MS } from "../../src/cli/profiles.ts";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const key = (id: string) => ({ id, site: "deepgram", status: "active", createdAt: at(86400e3), pointers: [] });
const pend = (id: string, site: string, msAgo: number) => ({
  id,
  site,
  status: "pending",
  createdAt: at(msAgo),
  pointers: [],
  pending: [],
});

Deno.test("doctor: pending rows aren't counted as keys; each interrupted one is named with its forget command", () => {
  const L = ledgerLines([key("aa11bb22"), key("cc33dd44"), pend("pending-1a2b3c4d", "openrouter", 3600e3)], NOW);
  assertEquals(L[0][0], "ok");
  assert(L[0][1].startsWith("ledger: 2 keys,"), L[0][1]);
  const w = L.find((l) => l[0] === "warn")!;
  assert(w, "an interrupted mint warns");
  assert(
    w[1].startsWith("1 interrupted mint,") && w[1].includes("openrouter") && w[1].includes("pending-1a2b3c4d"),
    w[1],
  );
  assert(w[2]!.includes("keystand forget pending-1a2b3c4d"), String(w[2]));
  assert(w[3]![1]!.includes("keystand forget pending-1a2b3c4d"), "the terminal text says it too");
});

Deno.test("doctor: a pending row younger than a get job is a mint in progress, not a warning", () => {
  const L = ledgerLines([pend("pending-00000001", "groq", 60e3)], NOW);
  assertEquals(L.filter((l) => l[0] === "warn").length, 0, JSON.stringify(L));
  assert(L.some((l) => l[1] === "being made now: groq"), JSON.stringify(L));
  const old = ledgerLines([pend("pending-00000001", "groq", MINTING_NOW_MS + 1)], NOW);
  assert(old.some((l) => l[0] === "warn" && l[1].includes("groq")), JSON.stringify(old));
});

Deno.test("doctor: several interrupted mints say <id> in the command, not a guess", () => {
  const L = ledgerLines([pend("pending-a", "groq", 3600e3), pend("pending-b", "exa", 7200e3)], NOW);
  const w = L.find((l) => l[0] === "warn")!;
  assert(w[1].startsWith("2 interrupted mints,") && w[1].includes("groq") && w[1].includes("exa"), w[1]);
  assert(w[2]!.endsWith("keystand forget <id>"), String(w[2]));
  assertEquals(ledgerLines([], NOW)[0][1], "ledger: 0 keys, 0 pending deliveries/deletions");
});

Deno.test("helper: a run that failed before the create step did not make a key; at or after it, or unknown, may have", async () => {
  const { mayHaveMinted } = await import("../../src/helper/phase4.ts");
  if (mayHaveMinted({ kind: "step-failed", step: 0 }, 2)) throw new Error("step 0 < mint 2");
  if (!mayHaveMinted({ kind: "step-failed", step: 2 }, 2)) throw new Error("at the mint step");
  if (!mayHaveMinted({ kind: "timeout" }, 2)) throw new Error("no step: unknown");
  if (mayHaveMinted({ kind: "needs-login" }, 2)) throw new Error("sign-in stop");
});
