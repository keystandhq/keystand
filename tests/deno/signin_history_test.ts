// A run's sign-in events -> the key's history (src/core/signin.ts), the same as kgstores/signin.py.
import { assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { history } from "../../src/core/signin.ts";
import * as facts from "../../src/core/facts.ts";

const EVS = [
  { event: "signin", route: "sso", outcome: "ok", line: "ignored" },
  { event: "signin", route: "autofill", outcome: "stopped", reason: "needs-gesture" },
  { event: "terms accepted", site: "example", url: "https://app.example.com/legal/terms?x=1#y" },
  { event: "terms accepted", url: "https://evil.example.net/terms" },
  { event: "consent accepted (basic identity)", provider: "google" },
  { event: "consent accepted (basic identity)", provider: "apple" },
  { event: "signin", route: "sso", outcome: "stopped", reason: "Click <b>here</b>" },
  { event: "signin", route: "dance", outcome: "ok" },
  { event: "signin", route: "magic-link", outcome: "ok" },
  { event: "signin", route: "magic-link", outcome: "stopped", reason: "links-several" },
  { event: "signin", route: "magic-link", outcome: "stopped", reason: "https://app.example.com/auth/magic" },
  { event: "page text", text: "anything" },
  "junk",
  null,
];

Deno.test("sign-in history: fixed kinds only, terms URL on the recipe's domains as origin + path", () => {
  assertEquals(history(EVS, "example", ["example.com"]), [
    ["signin", "sso ok"],
    ["signin", "autofill stopped (needs-gesture)"],
    ["terms accepted", "example https://app.example.com/legal/terms"],
    ["terms accepted", "example"],
    ["consent accepted", "(basic identity) example google"],
    ["consent accepted", "(basic identity) example unknown"],
    ["signin", "magic-link ok"],
    ["signin", "magic-link stopped (links-several)"],
  ]);
  assertEquals(history(null, "example", []), []);
  assertEquals(history([{ event: "terms accepted" }], "Bad Site!", []), [["terms accepted", "unknown"]]);
});

Deno.test("sign-in history: events are valid ledger history (round trip through history lines)", () => {
  const e: Record<string, unknown> = {};
  for (const [k, d] of history(EVS, "example", ["example.com"])) facts.event(e, "laptop", k, d);
  const lines = facts.historyLines(e);
  assertEquals(lines.length, 8);
  assertEquals(facts.eventsFromLines(lines).map((x) => x.event), [
    "signin",
    "signin",
    "terms accepted",
    "terms accepted",
    "consent accepted",
    "consent accepted",
    "signin",
    "signin",
  ]);
});

Deno.test("sign-in history: same as kgstores/signin.py", async () => {
  const script = "import json,sys\nsys.path.insert(0, sys.argv[1])\nfrom kgstores import signin as S\n" +
    "print(json.dumps(S.history(json.loads(sys.stdin.read()), 'example', ['example.com'])))";
  const p = new Deno.Command("python3", { args: ["-c", script, ROOT], stdin: "piped", stdout: "piped" }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(JSON.stringify(EVS)));
  await w.close();
  const py = JSON.parse(new TextDecoder().decode((await p.output()).stdout));
  assertEquals(history(EVS, "example", ["example.com"]), py);
});
