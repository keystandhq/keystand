import { assertEquals } from "./_assert.ts";
import { parseCheck, proveCheck } from "../../tools/muse/check.ts";

const D = ["api.example.com"];
const ok = { url: "https://api.example.com/v1/me", header: "key", value: "{key}" };

Deno.test("muse check: only an https GET on the site's own hosts, key in a header", () => {
  assertEquals(parseCheck(JSON.stringify(ok), D), { ...ok, method: "GET" });
  assertEquals(parseCheck("Here it is:\n```json\n" + JSON.stringify(ok) + "\n```", D), { ...ok, method: "GET" });
  for (
    const bad of [
      { ...ok, url: "https://evil.test/v1/me" },
      { ...ok, url: "http://api.example.com/v1/me" },
      { ...ok, url: "https://api.example.com/v1/me?key={key}" },
      { ...ok, value: "no placeholder" },
      { ...ok, header: "bad header\n" },
    ]
  ) assertEquals(parseCheck(JSON.stringify(bad), D), null, JSON.stringify(bad));
  assertEquals(parseCheck("I could not find one", D), null);
});

Deno.test("muse check: proven only when the real key passes and a fake fails", async () => {
  const site = (real: number, fake: number) =>
    ((_u: unknown, init: RequestInit) =>
      Promise.resolve(
        new Response(null, { status: (init.headers as Record<string, string>).key === "real" ? real : fake }),
      )) as unknown as typeof fetch;
  const c = { ...ok, method: "GET" as const };
  assertEquals(await proveCheck(c, D, "real", site(200, 401)), "proven");
  assertEquals(await proveCheck(c, D, "real", site(200, 200)), "fake-accepted");
  assertEquals(await proveCheck(c, D, "real", site(401, 401)), "key-rejected");
  assertEquals(await proveCheck(c, D, "real", site(500, 401)), "inconclusive");
});
