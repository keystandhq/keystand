// A Playwright run's own tabs (tools/pw_connect.ts), against a fake of what the Playwright Extension does: a run sees only
// its own tabs, a tab it lets go of stays in a grey group under the run's title, and resuming that title hands it over.
import { connectExtension, endSession, holdFront, stoppedOn, useCore } from "../../tools/pw_connect.ts";
import { assert, assertEquals } from "./_assert.ts";

// the runs' records of the tabs they leave live in Keystand's folder: a throwaway one here
const HOME = Deno.makeTempDirSync({ prefix: "keystand-tabs-" });
Deno.env.set("KEYSTAND_HOME", HOME);
globalThis.addEventListener("unload", () => Deno.removeSync(HOME, { recursive: true }));

interface Tab {
  url: string;
  group: string | null; // the orphaned (grey) group it sits in
  by?: object; // which run's group that is
  open: boolean;
}

function fakeChrome(userTabs: string[] = [], grey: [string, string][] = []) {
  try {
    Deno.removeSync(`${HOME}/playwright-tabs`, { recursive: true });
  } catch { /* none yet */ }
  const tabs: Tab[] = userTabs.map((url) => ({ url, group: null, open: true }));
  for (const [group, url] of grey) tabs.push({ url, group, open: true });
  const core = {
    chromium: {
      connectOverCDP(_url: string, o: { headers: Record<string, string> }) {
        const title = o.headers["x-playwright-extension-tab-group-title"] ?? null;
        // like the extension: a grey group is handed over only when exactly one has the title (the fake's groups are
        // told apart by the object `close` made for them)
        const named = tabs.filter((t) => t.open && title && t.group === title);
        const resumed =
          o.headers["x-playwright-extension-resume-session"] === "true" && new Set(named.map((t) => t.by)).size === 1
            ? named
            : [];
        const mine: Tab[] = resumed.length ? resumed : [];
        const me = {};
        const pages: unknown[] = [];
        const open = (url: string) => {
          const t: Tab = { url, group: null, open: true };
          tabs.push(t);
          mine.push(t);
          pages.push(wrap(t));
          return pages.at(-1);
        };
        const wrap = (t: Tab) => ({
          url: () => t.url,
          isClosed: () => !t.open,
          close: () => Promise.resolve(void (t.open = false)),
          goto: (u: string) => Promise.resolve(void (t.url = u)),
        });
        for (const t of resumed) {
          t.group = null;
          pages.push(wrap(t));
        }
        if (!resumed.length) open("about:blank");
        return Promise.resolve({
          contexts: () => [{ pages: () => pages, newPage: () => Promise.resolve(open("about:blank")) }],
          close: () => {
            for (const t of mine) if (t.open) [t.group, t.by] = [title, me];
            return Promise.resolve();
          },
        });
      },
    },
  };
  useCore(core);
  return { openUrls: () => tabs.filter((t) => t.open).map((t) => t.url) };
}

const connect = (site: string, os = "darwin") => connectExtension({ site, token: "fake", os });
// deno-lint-ignore no-explicit-any
type P = any;
/** a site's page opening another tab or popup: the extension gives it to the same run */
const popup = async (page: P, ctxNew: () => Promise<P>, url: string) => {
  const p = await ctxNew();
  await p.goto(url);
  return page;
};

async function run(site: string, urls: string[]) {
  let newPage: () => Promise<P> = () => Promise.reject(new Error("no context"));
  const s = await (async () => {
    // deno-lint-ignore no-explicit-any
    const mod: any = await import("../../tools/pw_connect.ts");
    const core = await mod.loadCore();
    const real = core.chromium.connectOverCDP;
    core.chromium.connectOverCDP = async (u: string, o: P) => {
      const b = await real(u, o);
      newPage = () => b.contexts()[0].newPage();
      return b;
    };
    try {
      return await connect(site);
    } finally {
      core.chromium.connectOverCDP = real;
    }
  })();
  const page = s.page as P;
  if (urls.length) await page.goto(urls[0]);
  for (const u of urls.slice(1)) await popup(page, newPage, u);
  return s;
}

Deno.test("success closes every tab the run opened, popups included; a tab of the user's survives", async () => {
  const c = fakeChrome(["https://mine.example/"]);
  const s = await run("acme", ["https://acme.example/keys", "https://accounts.google.com/popup", "about:blank"]);
  assertEquals(c.openUrls().length, 4);
  await endSession(s, true, true);
  assertEquals(c.openUrls(), ["https://mine.example/"]);
});

Deno.test("a failure keeps exactly one tab, the one it stopped on", async () => {
  const c = fakeChrome(["https://mine.example/"]);
  const s = await run("acme", ["https://acme.example/keys", "https://accounts.google.com/password", "about:blank"]);
  await endSession(s, false, true);
  assertEquals(c.openUrls(), ["https://mine.example/", "https://accounts.google.com/password"]);
});

Deno.test("the next run for the same site closes the kept tab before it starts; another site's does not", async () => {
  const c = fakeChrome(["https://mine.example/"]);
  await endSession(await run("acme", ["https://acme.example/stuck"]), false, true);
  const other = await run("other", []);
  assert(c.openUrls().includes("https://acme.example/stuck"));
  await other.close();
  const again = await run("acme", []);
  assertEquals(c.openUrls(), ["https://mine.example/", "about:blank"]);
  assertEquals((again.page as P).url(), "about:blank");
  await again.close();
  assertEquals(c.openUrls(), ["https://mine.example/"]);
});

Deno.test("failing again and again never leaves more than one tab for a site", async () => {
  const c = fakeChrome();
  for (let i = 0; i < 4; i++) {
    await endSession(await run("acme", [`https://acme.example/${i}`, `https://acme.example/${i}/b`]), false, true);
    assertEquals(c.openUrls(), [`https://acme.example/${i}/b`]);
  }
});

Deno.test("a Chrome that wasn't running keeps one blank tab instead of being quit (not macOS)", async () => {
  const c = fakeChrome();
  const s = await connectExtension({ site: "acme", token: "fake", os: "linux", userDataDir: "/nonexistent-ks-test" });
  await (s.page as P).goto("https://acme.example/keys");
  await s.close();
  assertEquals(c.openUrls(), ["about:blank"]);
});

Deno.test("the tab a run stopped on is the newest one that shows something", () => {
  const p = (url: string, closed = false) => ({ url: () => url, isClosed: () => closed });
  const a = p("https://a.example/"), b = p("about:blank"), d = p("https://d.example/", true);
  assert(stoppedOn([a, b, d]) === a);
  assert(stoppedOn([b]) === b);
  assertEquals(stoppedOn([]), null);
});

async function stopRunner(hold: boolean): Promise<string> {
  const script = `
      import { connectExtension, useCore } from ${
    JSON.stringify(new URL("../../tools/pw_connect.ts", import.meta.url).href)
  };
      const mk = (name, url) => { let open = true; return { url: () => url, isClosed: () => !open,
        close: () => { open = false; console.log("closed " + name); return Promise.resolve(); } }; };
      const pages = [mk("first", "about:blank")];
      useCore({ chromium: { connectOverCDP: () => Promise.resolve({
        contexts: () => [{ pages: () => pages }],
        close: () => { console.log("let go"); return Promise.resolve(); } }) } });
      const s = await connectExtension({ token: "fake", os: "darwin" });
      if (${hold}) s.hold();
      pages.push(mk("popup", "about:blank"), mk("stopped", "https://acme.example/stuck"));
      console.log("ready");
      setTimeout(() => {}, 60000);
    `;
  const f = await Deno.makeTempFile({ suffix: ".ts" });
  await Deno.writeTextFile(f, script);
  const p = new Deno.Command(Deno.execPath(), { args: ["run", "-A", "--no-config", f], stdout: "piped" }).spawn();
  const t = setTimeout(() => p.kill("SIGKILL"), 30_000);
  let out = "", told = false;
  for await (const chunk of p.stdout.pipeThrough(new TextDecoderStream())) {
    out += chunk;
    if (!told && out.includes("ready")) {
      told = true;
      p.kill("SIGTERM");
    }
  }
  const st = await p.status;
  clearTimeout(t);
  await Deno.remove(f);
  assertEquals(st.code, 143);
  assert(out.includes("let go"), out);
  return out;
}

if (Deno.build.os !== "windows") {
  Deno.test("a runner told to stop after the create click keeps only the tab it is on", async () => {
    const out = await stopRunner(true);
    assert(out.includes("closed first") && out.includes("closed popup"), out);
    assert(!out.includes("closed stopped"), out);
  });
}

/** A desktop: `now` is the app in front, `given` what Keystand brought back. */
function desktop(now: string) {
  const d = { now, given: [] as string[] };
  const io = {
    front: () => Promise.resolve(d.now),
    activate: (id: string) => {
      d.given.push(id);
      d.now = id;
      return Promise.resolve();
    },
  };
  return { d, io };
}
const soon = () => new Promise((r) => setTimeout(r, 150));

Deno.test("a connect gives the front back when Chrome takes it (a profile with no window), and stops watching after", async () => {
  const { d, io } = desktop("com.example.editor");
  const held = await holdFront(io);
  await soon();
  assertEquals(d.given, []);
  d.now = "com.google.Chrome";
  await soon();
  assertEquals(d.given, ["com.example.editor"]);
  await held.release(0);
  d.now = "com.google.Chrome";
  await soon();
  assertEquals(d.given, ["com.example.editor"]);
});

Deno.test("a connect gives the front back to the app the person went to meanwhile", async () => {
  const { d, io } = desktop("com.example.editor");
  const held = await holdFront(io);
  d.now = "com.example.mail";
  await soon();
  d.now = "com.google.Chrome";
  await soon();
  assertEquals(d.given, ["com.example.mail"]);
  await held.release(0);
});

Deno.test("a connect leaves the front alone when the person is in Chrome already", async () => {
  const { d, io } = desktop("com.google.Chrome");
  const held = await holdFront(io);
  await soon();
  await held.release(0);
  assertEquals(d.given, []);
});

Deno.test("background tabs are asked for only with the setting on; the default is the foreground", async () => {
  const home = await Deno.makeTempDir(), had = Deno.env.get("KEYSTAND_HOME");
  Deno.env.set("KEYSTAND_HOME", home);
  try {
    for (const [config, want] of [[null, undefined], [false, undefined], [true, "true"]] as const) {
      if (config !== null) await Deno.writeTextFile(`${home}/config.json`, JSON.stringify({ background_tabs: config }));
      let sent: Record<string, string> = {};
      useCore({
        chromium: {
          connectOverCDP: (_u: string, o: { headers: Record<string, string> }) => {
            sent = o.headers;
            const page = { url: () => "about:blank", isClosed: () => false, close: () => Promise.resolve() };
            return Promise.resolve({ contexts: () => [{ pages: () => [page] }], close: () => Promise.resolve() });
          },
        },
      });
      await (await connect("acme")).close();
      assertEquals(sent["x-playwright-extension-background"], want, String(config));
      assertEquals(sent["x-playwright-extension-token"], "fake");
    }
  } finally {
    useCore(null);
    if (had === undefined) Deno.env.delete("KEYSTAND_HOME");
    else Deno.env.set("KEYSTAND_HOME", had);
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("an error or a timeout with nothing for a person to do leaves no tab at all", async () => {
  const c = fakeChrome(["https://mine.example/"]);
  await endSession(await run("acme", ["https://acme.example/keys", "https://acme.example/popup"]), false, false);
  assertEquals(c.openUrls(), ["https://mine.example/"]);
});

Deno.test("two runs for a site that both left a tab: the next run closes both", async () => {
  const c = fakeChrome(["https://mine.example/"]);
  const a = await run("acme", ["https://acme.example/a"]);
  const b = await run("acme", ["https://acme.example/b"]);
  await endSession(a, false, true);
  await endSession(b, false, true);
  assertEquals(c.openUrls().sort(), ["https://acme.example/a", "https://acme.example/b", "https://mine.example/"]);
  const next = await run("acme", ["https://acme.example/c"]);
  assertEquals(c.openUrls().sort(), ["https://acme.example/c", "https://mine.example/"]);
  await next.close();
  assertEquals(c.openUrls(), ["https://mine.example/"]);
  assertEquals([...Deno.readDirSync(`${HOME}/playwright-tabs`)].filter((f) => !f.name.startsWith(".")), []);
});

Deno.test("a run still going is not taken for one that left tabs", async () => {
  const c = fakeChrome();
  const a = await run("acme", ["https://acme.example/a"]);
  const b = await run("acme", ["https://acme.example/b"]);
  await b.close();
  assertEquals(c.openUrls(), ["https://acme.example/a"]);
  await a.close();
  assertEquals(c.openUrls(), []);
});

Deno.test("the next run closes what a killed run left, in the same profile only", async () => {
  const c = fakeChrome(["https://mine.example/"], [
    ["keystand: acme dead1234", "https://acme.example/keys"],
    ["keystand: acme other123", "https://acme.example/other-profile"],
  ]);
  const gone = new Deno.Command(Deno.execPath(), { args: ["eval", ""] }).spawn();
  await gone.status;
  Deno.mkdirSync(`${HOME}/playwright-tabs`);
  const rec = (name: string, profile: string) =>
    Deno.writeTextFileSync(
      `${HOME}/playwright-tabs/${name}`,
      JSON.stringify({ profile, site: "acme", title: `keystand: acme ${name}`, pid: gone.pid, at: Date.now() }),
    );
  rec("dead1234", "|Default");
  rec("other123", "|Profile 3");
  const s = await run("acme", []);
  await s.close();
  if (Deno.build.os !== "windows") {
    assertEquals(c.openUrls().sort(), ["https://acme.example/other-profile", "https://mine.example/"]);
  }
});

Deno.test("what an older build left under the site's plain title is closed, once", async () => {
  const c = fakeChrome(["https://mine.example/"], [["keystand: acme", "https://acme.example/old"]]);
  const s = await run("acme", []);
  await s.close();
  assertEquals(c.openUrls(), ["https://mine.example/"]);
});

if (Deno.build.os !== "windows") {
  Deno.test("a runner told to stop before anything a person could need closes every tab", async () => {
    const out = await stopRunner(false);
    assert(out.includes("closed first") && out.includes("closed popup") && out.includes("closed stopped"), out);
  });
}
