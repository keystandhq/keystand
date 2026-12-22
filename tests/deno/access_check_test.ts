// tools/access_check.ts: shape, vocabulary and evidence rules for sites/access.json (docs/access.md).
import { assert, assertEquals } from "./_assert.ts";
import { BLOCKERS, check, main, ROOT } from "../../tools/access_check.ts";

const GOOD = {
  version: 1,
  sites: {
    groq: {
      endToEnd: "yes",
      signIn: ["google", "github"],
      signUp: ["google"],
      blockers: [],
      humanSteps: [],
      checked: [{ by: "live-run", date: "2026-12-05", result: "full lifecycle" }],
    },
    serper: {
      endToEnd: "after-setup",
      signIn: ["password"],
      signUp: ["password"],
      blockers: ["password-only"],
      humanSteps: ["Create a Serper account with email and password, then stay signed in"],
      checked: ["public-page", "docs", "second-check"].map((by) => ({
        by,
        date: "2026-12-08",
        result: "email + password only",
      })),
    },
  },
};

// deno-lint-ignore no-explicit-any
function bad(mutate: (d: any) => void): boolean {
  const doc = structuredClone(GOOD);
  mutate(doc);
  return check(doc).length > 0;
}

Deno.test("access: good", () => assertEquals(check(GOOD), []));

Deno.test("access: the real file", async () => {
  const lines: string[] = [];
  assertEquals(await main(["access_check.ts"], (l) => lines.push(l)), 0, lines.join("\n"));
});

Deno.test("access: vocabulary", () => {
  assert(bad((d) => d.sites.groq.endToEnd = "maybe"));
  assert(bad((d) => d.sites.groq.signIn.push("facebook")));
  assert(bad((d) => d.sites.groq.blockers.push("slow")));
  // passkey (a provider's Touch ID / passkey page: the human finishes) is a known blocker
  assert(!bad((d) => d.sites.serper.blockers.push("passkey")));
  assert(BLOCKERS.has("passkey"));
});

Deno.test("access: kimi is one site; check vocabulary and dates", async () => {
  const doc = JSON.parse(await Deno.readTextFile(`${ROOT}/sites/access.json`));
  assert(!("moonshot" in doc.sites), "moonshot is kimi (recipes/kimi.json, the registry)");
  assertEquals([...doc.sites.kimi.blockers].sort(), ["captcha", "passkey"]);
  assert(bad((d) => d.sites.groq.checked[0].by = "hunch"));
  assert(bad((d) => d.sites.groq.checked[0].date = "Dec 5"));
});

Deno.test("access: shape", () => {
  assert(bad((d) => d.sites.groq.extra = 1));
  assert(bad((d) => delete d.sites.groq.checked));
  assert(bad((d) => d.more = 1));
  assert(bad((d) => d.sites.groq.checked = []));
});

Deno.test("access: consistency", () => {
  assert(bad((d) => d.sites.groq.humanSteps.push("do a thing")));
  assert(bad((d) => d.sites.serper.humanSteps = []));
  assert(bad((d) => d.sites.serper.signIn.push("google")));
});

Deno.test("access: password-only needs three checks", () => {
  assert(bad((d) => d.sites.serper.checked.pop()));
});

Deno.test("access: signups-closed or captcha needs a sighting", () => {
  assert(bad((d) => {
    Object.assign(d.sites.groq, { endToEnd: "no", signUp: [], blockers: ["signups-closed"], humanSteps: ["Nothing"] });
    d.sites.groq.checked = [{ by: "docs", date: "2026-12-08", result: "notice" }];
  }));
});

Deno.test("access: no personal data", () => {
  assert(bad((d) => d.sites.groq.checked[0].result = "signed in as someone@example.org"));
  assert(bad((d) => d.sites.groq.checked[0].result = "key sk-abcdefghijklmnop"));
});

Deno.test("access: messages read like the Python tool's (lists as Python reprs)", () => {
  const errs = check({ version: 1, sites: { groq: { ...GOOD.sites.groq, extra: 1 } } });
  assertEquals(errs, [
    "groq: keys must be ['blockers', 'checked', 'endToEnd', 'humanSteps', 'signIn', 'signUp'] (missing [], extra ['extra'])",
  ]);
});
