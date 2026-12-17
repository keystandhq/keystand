// The same tab rules against the real Playwright Extension in a real headless Chromium. Skipped unless three things are
// named: KEYSTAND_PW_CORE (playwright-core), KEYSTAND_PW_CHROMIUM (a Chromium executable that loads extensions, not
// branded Chrome) and KEYSTAND_PW_EXT (the unpacked extension: a copy of its folder from a Chrome profile, without
// _metadata). Everything runs in a temporary Chromium profile; the connect page is opened here instead of by Chrome.
import { connectExtension, endSession, loadCore, type Session, useCore } from "../../tools/pw_connect.ts";
import { getKey } from "../../tools/pw_get.ts";
import { assertEquals } from "./_assert.ts";
import { allowTestRoots } from "./_helpers.ts";
import { v1ToV2 } from "../../src/core/recipe/convert.ts";

const env = (n: string) => Deno.env.get(n);
const EXT = env("KEYSTAND_PW_EXT"), BIN = env("KEYSTAND_PW_CHROMIUM");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "real Playwright Extension: errors leave nothing, a sign-in leaves one tab, the next run takes it away",
  ignore: !EXT || !BIN || !env("KEYSTAND_PW_CORE") || Deno.build.os === "windows",
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    allowTestRoots();
    const root = await Deno.makeTempDir({ prefix: "keystand-tabs-real-" });
    const dir = `${root}/chrome`, urlFile = `${root}/url`, exe = `${root}/open.sh`;
    await Deno.writeTextFile(exe, `#!/bin/sh\nfor last; do :; done\nprintf %s "$last" > ${urlFile}\n`, { mode: 0o755 });
    Deno.env.set("KEYSTAND_HOME", root);
    const core = await loadCore();
    let signedOut = false;
    const ctx = await core.chromium.launchPersistentContext(dir, {
      executablePath: BIN,
      headless: true,
      args: [`--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`],
      ignoreDefaultArgs: ["--disable-extensions"],
    });
    await ctx.route("https://acme.test/**", (r: Any) => {
      const path = new URL(r.request().url()).pathname;
      if (path === "/keys" && signedOut) {
        return r.fulfill({ status: 302, headers: { location: "https://acme.test/login" } });
      }
      const body = path === "/login"
        ? "<h1>Sign in</h1><input type=password><button>Sign in</button>"
        : path === "/a"
        ? "<a href='/popup' target=_blank>docs</a>"
        : `<h1>page ${path}</h1><p>Nothing to press here, on a page with enough words on it to count as drawn.</p>`;
      return r.fulfill({ contentType: "text/html", body });
    });
    let stop = false;
    const opener = (async () => {
      while (!stop) {
        const u = await Deno.readTextFile(urlFile).catch(() => "");
        if (u) {
          await Deno.remove(urlFile);
          await (await ctx.newPage()).goto(u).catch(() => {});
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    const real = core.chromium.connectOverCDP.bind(core.chromium);
    useCore({
      chromium: {
        connectOverCDP: (u: string, o: Any) =>
          real(`${u}${u.includes("?") ? "&" : "?"}executablePath=${encodeURIComponent(exe)}`, o),
      },
    });
    const open = async (): Promise<string[]> => {
      await new Promise((r) => setTimeout(r, 1500));
      return ctx.pages().map((p: Any) => new URL(p.url()).pathname).sort();
    };
    try {
      await ctx.pages()[0].goto("https://acme.test/mine");
      const m = await ctx.newPage();
      await m.goto("chrome-extension://mmlmfjhmonkocbjadbfplnigmagldckm/manage.html");
      await m.waitForTimeout(1500);
      const token = await m.evaluate(() => localStorage.getItem("auth-token")) as string;
      await m.close();
      Deno.env.set("PLAYWRIGHT_MCP_EXTENSION_TOKEN", token);
      const run = async (path: string): Promise<Session> => {
        const s = await connectExtension({ site: "acme", token, os: "darwin", userDataDir: dir });
        await (s.page as Any).goto(`https://acme.test${path}`);
        return s;
      };
      // ok, with a tab a click opened
      let s = await run("/a");
      await (s.page as Any).click("a");
      assertEquals(await open(), ["/a", "/mine", "/popup"]);
      await s.close();
      assertEquals(await open(), ["/mine"]);
      // two runs at once that both leave a tab, then one more run
      const a = await run("/left-a"), b = await run("/left-b");
      await endSession(a, false, true);
      await endSession(b, false, true);
      assertEquals(await open(), ["/left-a", "/left-b", "/mine"]);
      s = await run("/next");
      assertEquals(await open(), ["/mine", "/next"]);
      await endSession(s, false, false);
      assertEquals(await open(), ["/mine"]);
      // a whole get: the site wants a sign-in -> that one tab stays; the next get fails on the page -> nothing stays
      const recipe = v1ToV2({
        site: "acme",
        domains: ["acme.test"],
        startUrl: "https://acme.test/keys",
        keysPage: "https://acme.test/keys",
        loginPatterns: ["/login"],
        steps: [{ action: "click", text: "Create key", mints: true }, { action: "readKey", prefix: "zz_" }],
      });
      const get = () =>
        getKey({
          site: "acme",
          recipe,
          mode: "extension",
          chromeDir: dir,
          profileDirectory: "Default",
          mint: false,
          keepTabOnFailure: true,
        });
      signedOut = true;
      assertEquals((await get()).status, "needs-login");
      assertEquals(await open(), ["/login", "/mine"]);
      signedOut = false;
      assertEquals((await get()).status, "error");
      assertEquals(await open(), ["/mine"]);
    } finally {
      stop = true;
      await opener;
      useCore(null);
      Deno.env.delete("PLAYWRIGHT_MCP_EXTENSION_TOKEN");
      Deno.env.delete("KEYSTAND_HOME");
      await ctx.close();
      await Deno.remove(root, { recursive: true }).catch(() => {});
    }
  },
});
