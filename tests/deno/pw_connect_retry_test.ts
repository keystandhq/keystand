// The Playwright Extension sometimes hangs up while it claims a run's tabs ("Target page, context or browser has been
// closed"). The connect alone is tried once more (tools/pw_connect.ts); nothing after it ever is.
import { connectExtension, useCore } from "../../tools/pw_connect.ts";
import { assert, assertEquals, assertRejects } from "./_assert.ts";

const HUNG_UP = "browserType.connectOverCDP: Target page, context or browser has been closed\nCall log:\n" +
  "  - <extension> waiting for the extension at ws://127.0.0.1:50000/extension/x";

/** A fake Chrome whose connects fail with `failures` in turn, then work. A failed one leaves its blank tab in the grey
 * group under the run's title, as the extension does when it hangs up after claiming the tab. */
function fake(failures: string[]) {
  const tabs: { url: string; group: string | null; open: boolean }[] = [];
  let calls = 0;
  useCore({
    chromium: {
      connectOverCDP(_u: string, o: { headers: Record<string, string> }) {
        const title = o.headers["x-playwright-extension-tab-group-title"] ?? null;
        const resumed = o.headers["x-playwright-extension-resume-session"] === "true"
          ? tabs.filter((t) => t.open && t.group === title)
          : [];
        const mine = resumed.length ? resumed : [{ url: "about:blank", group: null as string | null, open: true }];
        if (!resumed.length) tabs.push(mine[0]);
        const fail = failures[calls++];
        if (fail !== undefined) {
          for (const t of mine) t.group = title;
          return Promise.reject(new Error(fail));
        }
        for (const t of mine) t.group = null;
        const pages = mine.map((t) => ({
          url: () => t.url,
          isClosed: () => !t.open,
          close: () => Promise.resolve(void (t.open = false)),
        }));
        return Promise.resolve({ contexts: () => [{ pages: () => pages }], close: () => Promise.resolve() });
      },
    },
  });
  return { calls: () => calls, open: () => tabs.filter((t) => t.open).length };
}

async function withHome(f: (home: string) => Promise<void>) {
  const home = await Deno.makeTempDir();
  const before = Deno.env.get("KEYSTAND_HOME");
  Deno.env.set("KEYSTAND_HOME", home);
  try {
    await f(home);
  } finally {
    useCore(null);
    if (before === undefined) Deno.env.delete("KEYSTAND_HOME");
    else Deno.env.set("KEYSTAND_HOME", before);
    await Deno.remove(home, { recursive: true });
  }
}

const connect = () => connectExtension({ site: "acme", token: "fake", os: "darwin" });

Deno.test("a connect the extension hung up on is tried again, and takes over the first try's blank tab", () =>
  withHome(async () => {
    const c = fake([HUNG_UP]);
    const s = await connect();
    assertEquals(c.calls(), 2);
    assertEquals(c.open(), 1);
    await s.close();
    assertEquals(c.open(), 0);
  }));

Deno.test("only one retry", () =>
  withHome(async () => {
    const c = fake([HUNG_UP, HUNG_UP, HUNG_UP]);
    await assertRejects(connect);
    assertEquals(c.calls(), 2);
  }));

Deno.test("other failures are not retried", () =>
  withHome(async () => {
    const c = fake(["Playwright Extension not found"]);
    await assertRejects(connect);
    assertEquals(c.calls(), 1);
  }));

Deno.test("a retry that times out does not mark the token refused", () =>
  withHome(async (home) => {
    const c = fake([HUNG_UP, "Playwright extension did not connect within 90s"]);
    await assertRejects(connect);
    assertEquals(c.calls(), 2);
    assert(!(await Deno.stat(`${home}/playwright-refused`).then(() => true, () => false)));
  }));
