// When the Playwright Extension never calls back (a wrong token, or its 5 s "Connection timeout"): one retry, the dead
// connect page is closed, and only a connect that failed twice pauses that token, for a while.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { connectExtension, relayId, useCore } from "../../tools/pw_connect.ts";

const ID = "0f0e0d0c-0b0a-4908-8706-050403020100";
const timeout = () =>
  new Error(
    `Playwright extension did not connect within 25s. waiting for the extension at ws://127.0.0.1:5/extension/${ID}`,
  );

async function withFake(
  run: (t: {
    go: (token: string, ping?: boolean) => Promise<void>;
    opened: () => number;
    closed: string[];
    fail: (times: number) => void;
    home: string;
  }) => Promise<void>,
) {
  const home = await Deno.makeTempDir();
  const before = Deno.env.get("KEYSTAND_HOME");
  Deno.env.set("KEYSTAND_HOME", home);
  let opened = 0, failures = 0;
  const closed: string[] = [];
  const page = { url: () => "about:blank", isClosed: () => false, close: () => Promise.resolve() };
  useCore({
    chromium: {
      connectOverCDP: () => {
        opened++;
        return failures-- > 0
          ? Promise.reject(timeout())
          : Promise.resolve({ contexts: () => [{ pages: () => [page] }], close: () => Promise.resolve() });
      },
    },
  });
  const go = async (token: string, ping = false) => {
    const s = await connectExtension({
      token,
      retry: ping,
      os: "darwin",
      closeTab: (id) => Promise.resolve(void closed.push(id)),
    });
    await s.close();
  };
  try {
    await run({ go, opened: () => opened, closed, fail: (n) => void (failures = n), home });
  } finally {
    useCore(null);
    if (before === undefined) Deno.env.delete("KEYSTAND_HOME");
    else Deno.env.set("KEYSTAND_HOME", before);
    await Deno.remove(home, { recursive: true });
  }
}

Deno.test("one timeout is retried, its page is closed, and nothing is held against the token", () =>
  withFake(async (t) => {
    t.fail(1);
    await t.go("tok");
    assertEquals(t.opened(), 2);
    assertEquals(t.closed, [ID]);
    await t.go("tok");
    assertEquals(t.opened(), 3);
  }));

Deno.test("two timeouts: both pages closed, and that token doesn't open Chrome again for a while", () =>
  withFake(async (t) => {
    t.fail(2);
    await assertRejects(() => t.go("tok"), "couldn't connect");
    assertEquals(t.closed, [ID, ID]);
    await assertRejects(() => t.go("tok"), "isn't opening more tabs");
    assertEquals(t.opened(), 2);
    assert(!(await Deno.readTextFile(`${t.home}/playwright-refused`)).includes("tok "));
    await t.go("another");
    assertEquals(t.opened(), 3);
    await t.go("tok", true); // a ping always tries
    await t.go("tok");
    assertEquals(t.opened(), 5);
  }));

Deno.test("the pause ends by itself", () =>
  withFake(async (t) => {
    t.fail(2);
    await assertRejects(() => t.go("tok"));
    const f = `${t.home}/playwright-refused`;
    await Deno.writeTextFile(f, (await Deno.readTextFile(f)).replace(/ \d+/, ` ${Date.now() - 11 * 60_000}`));
    await t.go("tok");
    assertEquals(t.opened(), 3);
  }));

Deno.test("only a real relay id is ever handed to the tab closer", () => {
  assertEquals(relayId(timeout()), ID);
  assertEquals(relayId(new Error('ws://127.0.0.1:5/extension/" & do shell script "x')), null);
});
