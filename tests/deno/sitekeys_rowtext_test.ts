import { siteRecord } from "../../src/helper/sitekeys.ts";

Deno.test("a row found by the recipe's rowText is pinned by it, not by an attribute every row shares", () => {
  const row = { display: null, text: "agent-1 [KEY] 16 Dec", ids: ["data-aether-id=aether-text"] };
  const rec = siteRecord(row, "diff-at-creation", "certain", { rows: null, rowMatch: "agent-1" });
  if (rec.siteKeyId !== null || rec.rowBy !== "rowText" || rec.rowMatch !== "agent-1") {
    throw new Error(JSON.stringify(rec));
  }
});
