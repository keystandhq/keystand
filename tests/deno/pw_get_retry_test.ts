import { retryAfterSignUp } from "../../tools/pw_get.ts";
import { assertEquals } from "./_assert.ts";

Deno.test("pw_get: an untouched failure is run once more only straight after a first-time consent", () => {
  const consent = ["site -> sso/clicked", "provider:google -> consent/clicked"];
  assertEquals(retryAfterSignUp(0, "error", consent), true);
  assertEquals(retryAfterSignUp(1, "error", consent), false);
  assertEquals(retryAfterSignUp(0, "needs-login", consent), false);
  assertEquals(retryAfterSignUp(0, "error", ["site -> sso/clicked"]), false);
  assertEquals(retryAfterSignUp(0, "error", null), false);
});
