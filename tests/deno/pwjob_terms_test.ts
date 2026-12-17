import { assertEquals } from "./_assert.ts";
import { signinEvents } from "../../src/helper/pwjob.ts";
import { history } from "../../src/core/signin.ts";

Deno.test("terms the Playwright runner accepted go in the key's history like the extension's", () => {
  const e = signinEvents({ terms: "https://aistudio.google.com/app/onboarding" });
  const h = history(e.signin, "google-ai-studio", ["aistudio.google.com"]);
  assertEquals(h.length, 1);
  assertEquals(h[0][0], "terms accepted");
  assertEquals(signinEvents({}), {});
});
