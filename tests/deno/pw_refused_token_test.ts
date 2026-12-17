// A Playwright Extension token Chrome refused is not tried again (each try leaves an "Invalid token provided" tab).
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { connectExtension, useCore } from "../../tools/pw_connect.ts";

Deno.test("a refused token opens Chrome once; a ping retries it, and success or a new token clears the way", async () => {
  const home = await Deno.makeTempDir();
  const before = Deno.env.get("KEYSTAND_HOME");
  Deno.env.set("KEYSTAND_HOME", home);
  let opened = 0, accepts = false;
  const page = { url: () => "about:blank", isClosed: () => false, close: () => Promise.resolve() };
  useCore({
    chromium: {
      connectOverCDP: () => {
        opened++;
        return accepts
          ? Promise.resolve({ contexts: () => [{ pages: () => [page] }], close: () => Promise.resolve() })
          : Promise.reject(new Error("Playwright extension did not connect within 25s"));
      },
    },
  });
  const go = async (token: string, retry = false) => {
    const s = await connectExtension({ token, retry, os: "darwin" });
    await s.close();
  };
  try {
    await assertRejects(() => go("old-token"));
    assertEquals(opened, 1);
    await assertRejects(() => go("old-token"));
    assertEquals(opened, 1); // no second tab
    assert(!(await Deno.readTextFile(`${home}/playwright-refused`)).includes("old-token"));
    await assertRejects(() => go("new-token"));
    assertEquals(opened, 2);
    accepts = true;
    await go("old-token", true);
    assertEquals(opened, 3);
    await go("old-token");
    assertEquals(opened, 4);
  } finally {
    useCore(null);
    if (before === undefined) Deno.env.delete("KEYSTAND_HOME");
    else Deno.env.set("KEYSTAND_HOME", before);
    await Deno.remove(home, { recursive: true });
  }
});
