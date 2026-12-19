import { loginOnlyHost, sensitiveHost } from "../../src/core/sensitive.ts";
import { assert, assertEquals } from "./_assert.ts";

Deno.test("loginOnlyHost: identity providers only, not whole developer platforms", () => {
  assert(loginOnlyHost("https://accounts.google.com/SignIn"));
  // github.com is a developer platform, not an identity provider: drive targets must pass.
  // (Its login page is still refused, by the loginPatterns guard.)
  assert(!loginOnlyHost("https://github.com/login"));
  // github.com is a developer platform, not an identity provider: drive targets must pass.
  // (Its login page is still refused, by the loginPatterns guard.)
  assertEquals(loginOnlyHost("https://github.com/settings/personal-access-tokens"), false);
  assertEquals(loginOnlyHost("https://github.com/someone"), false);
  assert(!sensitiveHost("https://github.com/settings/tokens"));
});
