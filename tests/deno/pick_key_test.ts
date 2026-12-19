// Which of several new key-like strings is the key: the page's own marks (src/playwright/pick_key.ts), and the
// colon-joined token a helper accepts only under its site's own format. Every value here is an obvious fake.
import { assertEquals } from "./_assert.ts";
import { JOINED, joinedTokens, pickShown, type Shown } from "../../src/playwright/pick_key.ts";
import { validateKey } from "../../src/helper/sitekeys.ts";
import { keyProblem } from "../../src/core/injection.ts";

const ID = "fakeFAKEfakeFAKEfakeFAKE"; // a client id: letters only
const SECRET = "fake0,fake1+fakefake2fake3fake4.fake5fake6";
const HASH = "feedface0".repeat(8).slice(0, 64);
const TOKEN = `FakeCS:${ID}:${HASH}`;
const ASTRA = "AstraCS:[A-Za-z0-9_.\\-]{8,64}:[A-Za-z0-9]{32,128}";

Deno.test("pick: a colon-joined token is one value, only as a whole field or text node", () => {
  assertEquals(joinedTokens([` ${TOKEN} `, ID, SECRET, `Your token is ${TOKEN}`]), [TOKEN]);
  assertEquals(joinedTokens([TOKEN], "FakeCS:"), [TOKEN]);
  assertEquals(joinedTokens([TOKEN], "Other:"), []);
  for (const no of [`sha256:${HASH}`, `https://example.test/a:${ID}:${HASH}`, `a:b:c`, `urn:uuid:1234`]) {
    assertEquals(JOINED.test(no), false, no.slice(0, 8));
  }
  assertEquals(joinedTokens([`FakeCS:${ID}:${HASH.slice(0, 4)}${".".repeat(3)}${HASH.slice(4, 24)}`]), []); // a masked display
});

Deno.test("pick: the value the page calls the token wins over a client id and a client secret", () => {
  const piece = "fakefake2fake3fake4.fake5fake6"; // what the reader makes of the secret
  const shown: Shown[] = [
    { text: ID, said: "Client ID", dialog: true },
    { text: SECRET, said: "Client Secret", dialog: true },
    { text: TOKEN, said: "Token", dialog: true },
  ];
  assertEquals(pickShown([piece, TOKEN], shown), { key: TOKEN, rule: "label" });
});

Deno.test("pick: values inside the open dialog beat values outside it", () => {
  const a = "fake0fake0fake0fake0fake0", b = "fake1fake1fake1fake1fake1";
  const shown: Shown[] = [
    { text: `row ${a} created now`, said: "", dialog: false },
    { text: b, said: "", dialog: true },
  ];
  assertEquals(pickShown([a, b], shown), { key: b, rule: "dialog" });
});

Deno.test("pick: with no token or key label, the only value called a secret", () => {
  const a = "fake0fake0fake0fake0fake0", b = "fake1fake1fake1fake1fake1";
  const shown: Shown[] = [
    { text: a, said: "Client ID", dialog: true },
    { text: b, said: "Client secret", dialog: true },
  ];
  assertEquals(pickShown([a, b], shown), { key: b, rule: "label" });
});

Deno.test("pick: anything unclear stops as before", () => {
  const a = "fake0fake0fake0fake0fake0", b = "fake1fake1fake1fake1fake1";
  const both = (x: string, y: string, dialog = true): Shown[] => [
    { text: a, said: x, dialog },
    { text: b, said: y, dialog },
  ];
  assertEquals(pickShown([a, b], both("Access key", "Secret key")), null); // two the page calls a key
  assertEquals(pickShown([a, b], both("", "")), null); // no labels, same place
  assertEquals(pickShown([a, b], both("Key ID", "Token name")), null); // ids and names are never the key
  assertEquals(pickShown([a, b], both("Token", "Client secret", false)), { key: a, rule: "label" });
  assertEquals(pickShown([a, b], []), null); // the page could not be read
  assertEquals(pickShown([a], both("Token", "")), null); // one candidate is not this rule's business
});

Deno.test("pick: the helper takes a worded colon key only under the site's own format", () => {
  const key = `AstraCS:${ID}:${HASH}`;
  assertEquals(validateKey(key, "AstraCS:", ASTRA)[1], null);
  assertEquals(validateKey(key, "AstraCS:", null)[0], null); // no format known: refused
  assertEquals(validateKey(key, "", "[a-z0-9]{32}")[0], null); // a format with no colon: refused
  assertEquals(validateKey(`AstraCS:${ID}:short`, "AstraCS:", ASTRA)[0], null);
  assertEquals(validateKey(`note:${ID}:${HASH}:more`, "", ASTRA)[0], null);
  assertEquals(keyProblem(key, { prefix: "AstraCS:", regex: `^(?:${ASTRA})$` }), null);
  assertEquals(keyProblem(key, { prefix: "AstraCS:" }), "not key-shaped");
});

Deno.test("dev log: a stopped sign-in's steps become fixed words, repeats counted, addresses left out", async () => {
  const { signinDetail, loopRecord } = await import("../../src/playwright/loop_log.ts");
  const steps = [
    "site -> sso/clicked",
    ...Array(28).fill("provider:google -> chooser/clicked"),
    "landed https://demo.test/x?token=abc",
    "signed in at demo.test/keys",
    "site -> signup-link/clicked (tried sign-up)",
    "provider:google -> chooser/stopped (chooser-no-effect)",
  ];
  const d = signinDetail(steps);
  assertEquals(
    d,
    "site:sso.clicked,provider:google:chooser.clicked x28,site:signup-link.clicked.tried-sign-up,provider:google:chooser.stopped.chooser-no-effect",
  );
  assertEquals(loopRecord("demo", "signin-steps", d!)?.detail, d); // it passes the dev log's own allowlist
  assertEquals(signinDetail(["signed in at demo.test/keys"]), null);
  const long = signinDetail(Array.from({ length: 40 }, (_, i) => `site -> ${i % 2 ? "sso" : "terms"}/clicked`))!;
  assertEquals(long.length <= 200, true);
  assertEquals(long.endsWith("site:sso.clicked"), true);
});
