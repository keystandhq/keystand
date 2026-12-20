// Drift test (docs/extension-parity.md): what page an address is, for the Playwright runner and the Keystand extension,
// on the same labelled addresses from real runs (tests/fixtures/page-kinds.json). The extension's urlKind is held to every
// row by tests/pagekind.test.js; here the Playwright runner's address readers (src/playwright/run.ts loginPath and
// setupPath: "a sign-in or sign-up page", "a new account's first-time setup") are held to the same rows, so the two
// agree through the labels. The page-snapshot classifier (screen.ts classifyScreen) reads more than an address and is
// not compared here. Fails on any new difference, and on a KNOWN one that has stopped differing. Pure.
import { assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { loginPath, setupPath } from "../../src/playwright/run.ts";

const { pages } = JSON.parse(await Deno.readTextFile(`${ROOT}/tests/fixtures/page-kinds.json`)) as {
  pages: [string, string][];
};
const PROVIDER = /^(accounts\.google\.com|github\.com|login\.microsoftonline\.com|appleid\.apple\.com)$/;

/** The Playwright runner's word for an address, in the fixture's labels (app = none of the others). */
function pwKind(url: string): string {
  const host = new URL(url).hostname;
  if (PROVIDER.test(host)) return "provider";
  if (loginPath(url)) return "login";
  if (setupPath(url)) return "setup";
  return "app";
}

Deno.test("page-kind drift: the Playwright runner's address readers against the labelled real-run addresses", () => {
  const differ = pages.filter(([u, k]) => k !== "terms" && pwKind(u) !== k).map(([u, k]) => `${k} ${u}`);
  console.log(`page-kind drift: ${differ.length} of ${pages.length} addresses read differently by Playwright`);
  for (const d of differ) console.log(`  ${d}`);
  assertEquals(differ.sort(), KNOWN.sort());
});

// Filled from the first run of this test: each is an address the extension reads by its label and the Playwright runner's
// address readers do not (the runner relies on the recipe's own loginPatterns and the page snapshot for these).
const KNOWN: string[] = [
  // a sign-in host with no sign-in word in its path (auth.<site>/): the extension reads the host, Playwright the recipe
  "login https://auth.axiom.co/",
  "login https://auth.daytona.io/",
  "login https://auth.exa.ai/",
  "login https://auth.friendli.ai/",
  // a sign-in path the runner's segment words do not name
  "login https://elevenlabs.io/__/auth/handler",
  "login https://www.assemblyai.com/dashboard/authenticate",
  // a first-time setup page the runner's setup words do not name
  "setup https://app.pinecone.io/organizations/registration",
  "setup https://app.netlify.com/signup-questions",
];
