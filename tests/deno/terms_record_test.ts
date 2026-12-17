import { assert, assertEquals } from "./_assert.ts";
import { cleanRecord, madeAccount, saveTermsRecord, termsPath, termsWatch } from "../../src/playwright/terms_record.ts";
import { collect } from "../../tools/terms_collect.ts";
import { pwMint } from "../../src/helper/pwjob.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { readTerms } from "../../tools/feed_publish.ts";
import * as fs from "../../src/core/fs.ts";

const NEW = ["site -> sso/clicked", "provider:google -> consent/clicked", "site -> terms/clicked"];
const OLD = ["site -> sso/clicked", "provider:google -> account/clicked"];
const agree = { text: "By continuing you agree to the Terms.", links: ["https://demo.test/terms?u=1#x"] };
const box = (ticked: boolean) => ({
  question: "I agree to marketing emails",
  tickedByDefault: ticked,
  required: false,
  links: [],
});
const raw = (o: Record<string, unknown> = {}) => ({
  agreements: [agree],
  boxes: [box(false)],
  scopes: [],
  card: false,
  phone: false,
  ...o,
});
const page = (answer: unknown, url = "https://demo.test/signup") => ({
  url: () => url,
  evaluate: () => Promise.resolve(answer),
});

Deno.test("terms record: a sign-up is told from a sign-in", () => {
  assert(madeAccount(NEW));
  assert(madeAccount(["site -> signup-link/clicked"]));
  assert(!madeAccount(OLD));
  assert(!madeAccount(["site -> sso/clicked", "site -> terms/clicked"])); // changed terms on an old account
  assert(!madeAccount(["provider:google -> consent/clicked"])); // a grant given again
  assert(!madeAccount(["site -> signup-link/clicked (tried sign-up)"]));
  assert(!madeAccount(null));
});

Deno.test("terms record: the first look at a box is its default; links lose query and fragment", async () => {
  const w = termsWatch(["demo.test"]);
  await w.look(page(raw()));
  await w.look(page(raw({ boxes: [box(true)], phone: true })));
  await w.look(
    page(
      raw({ agreements: [], boxes: [], scopes: ["See your primary email address"] }),
      "https://accounts.google.com/signin/oauth/consent",
    ),
  );
  assertEquals(w.record(NEW, true, new Date("2026-12-17T10:00:00Z")), {
    seen: "2026-12-17",
    google: ["See your primary email address"],
    agreements: [{ text: agree.text, links: ["https://demo.test/terms"] }],
    boxes: [box(false)],
    asked: { card: false, phone: true },
    signUp: true,
  });
  assertEquals(w.record(OLD, true)!.asked, { phone: true }); // a sign-in can't say a card is never asked for
  assertEquals(w.record(null, true), null);
});

Deno.test("terms record: other sites are not looked at, and a page that hangs or throws is nothing", async () => {
  let asked = 0;
  const w = termsWatch(["demo.test"], undefined, 20);
  await w.look({ url: () => "https://elsewhere.test/", evaluate: () => Promise.resolve(++asked) });
  assertEquals(asked, 0);
  await w.look({ url: () => "https://demo.test/", evaluate: () => Promise.reject(new Error("navigating")) });
  let t: ReturnType<typeof setTimeout> | undefined;
  await w.look({
    url: () => "https://demo.test/",
    evaluate: () => new Promise((ok) => t = setTimeout(() => ok(raw()), 60_000)),
  });
  clearTimeout(t);
  assertEquals(w.record(NEW, true), null);
});

Deno.test("terms record: emails, names, ids and key-shaped text are dropped", () => {
  const r = cleanRecord({
    seen: "2026-12-17",
    signUp: true,
    google: ["See jane" + "@" + "example.com", "Associate you with your personal info"],
    agreements: [
      { text: "Jane, by continuing you agree to the Terms.", links: [] },
      { text: "You agree for account 12345678.", links: [] },
      { text: "You agree with token zz_" + "a1".repeat(12), links: [] },
      { text: agree.text, links: ["https://demo.test/u/" + "a1".repeat(12), "http://demo.test/t", agree.links[0]] },
    ],
    boxes: [],
    values: { name: "Jane" },
  }, ["jane"]);
  assertEquals(r, {
    seen: "2026-12-17",
    google: ["Associate you with your personal info"],
    agreements: [{ text: agree.text, links: ["https://demo.test/terms"] }],
    boxes: [],
    signUp: true,
  });
});

Deno.test("terms record: saved 0600 by the helper's get; a sign-in never replaces a sign-up", async () => {
  const home = await Deno.makeTempDir();
  fs.allow(home);
  const rec = { seen: "2026-12-17", google: [], agreements: [agree], boxes: [] };
  assert(await saveTermsRecord(home, "demo", { ...rec, signUp: false }));
  await Deno.writeTextFile(
    `${home}/browser.json`,
    JSON.stringify({ playwright: { profile: "Default", runner: { deno: "/x/deno", dir: home } } }),
  );
  const r = await pwMint(home, { site: "demo", label: "t", recipe: { format: "keystand.recipe/2", site: "demo" } }, {
    spawn: () =>
      Promise.resolve({
        out: JSON.stringify({ error: "stopped", termsSeen: { ...rec, signUp: true } }),
        err: "",
        code: 1,
        timedOut: false,
      }),
    env: () => undefined,
  });
  assert(r.error && !("termsSeen" in r));
  const read = async () => JSON.parse(await Deno.readTextFile(termsPath(home, "demo")));
  assertEquals((await read()).signUp, true, JSON.stringify(r));
  if (Deno.build.os !== "windows") assertEquals((await Deno.stat(termsPath(home, "demo"))).mode! & 0o777, 0o600);
  assert(!await saveTermsRecord(home, "demo", { ...rec, signUp: false }));
  assertEquals((await read()).signUp, true);
  assert(!await saveTermsRecord(home, "../demo", { ...rec, signUp: true }));
  await Deno.remove(home, { recursive: true });
});

Deno.test("terms collect: writes a real sign-up into phases, refuses a sign-in and anything personal", async () => {
  const home = await Deno.makeTempDir(), dir = await Deno.makeTempDir();
  fs.allow(home);
  fs.allow(dir);
  await Deno.mkdir(`${dir}/phases`);
  await Deno.mkdir(`${home}/terms`);
  const file = `${dir}/phases/demo.json`;
  await Deno.writeTextFile(file, JSON.stringify({ site: "demo", phases: { signUp: { screens: [] } } }));
  const put = (o: Record<string, unknown>) =>
    Deno.writeTextFile(
      termsPath(home, "demo"),
      JSON.stringify({ seen: "2026-12-17", google: [], agreements: [agree], boxes: [], signUp: true, ...o }),
    );
  await put({ signUp: false });
  assert((await collect(home, dir, "demo"))!.includes("sign-in"));
  await put({ agreements: [agree, { text: "you agree, jane" + "@" + "personal-mail.net", links: [] }] });
  assert(await collect(home, dir, "demo"));
  assert(!(await Deno.readTextFile(file)).includes("terms"));
  await put({ asked: { card: false, phone: true } });
  assertEquals(await collect(home, dir, "demo"), null);
  assertEquals(JSON.parse(await Deno.readTextFile(file)).phases.signUp.terms, {
    seen: "2026-12-17",
    google: [],
    agreements: [{ text: agree.text, links: ["https://demo.test/terms"] }],
    boxes: [],
    asked: { card: false, phone: true },
  });
  assert((await collect(home, dir, "nope"))!.includes("no readable"));
  await Deno.remove(home, { recursive: true });
  await Deno.remove(dir, { recursive: true });
});

Deno.test("terms collect: a site with no phases file is published as seen on a real sign-up", async () => {
  const home = await Deno.makeTempDir(), dir = await Deno.makeTempDir();
  fs.allow(home);
  fs.allow(dir);
  await Deno.mkdir(`${home}/terms`);
  const rec = { seen: "2026-12-17", google: [], agreements: [agree], boxes: [], signUp: true };
  await Deno.writeTextFile(termsPath(home, "flat"), JSON.stringify(rec));
  assert((await collect(home, dir, "flat"))!.includes("no recipe"));
  await Deno.writeTextFile(`${dir}/flat.json`, "{}");
  await Deno.mkdir(`${dir}/terms`);
  await Deno.writeTextFile(`${dir}/terms/flat.json`, JSON.stringify({ ...rec, seen: "2026-12-01" }));
  assertEquals((await readTerms(dir, ["flat"])).flat.from, "page");
  assertEquals(await collect(home, dir, "flat"), null);
  assertEquals(await readTerms(dir, ["flat"]), {
    flat: {
      seen: "2026-12-17",
      google: [],
      agreements: [{ text: agree.text, links: ["https://demo.test/terms"] }],
      boxes: [],
    },
  });
  await Deno.remove(home, { recursive: true });
  await Deno.remove(dir, { recursive: true });
});

const HTML = `<!doctype html><title>t</title>
  <p>By signing up, you agree to our <a href="https://demo.test/terms?ref=x#top">Terms</a> and <a href="https://demo.test/privacy">Privacy Policy</a>.</p>
  <label><input type=checkbox required> I agree to the Terms of Service</label>
  <label><input type=checkbox checked id=m> Send me marketing emails</label>
  <label><input type=checkbox> Remember this device</label>
  <label>Phone number <input type=tel value="5551234"></label>
  <input autocomplete="cc-number" placeholder="Card number" style="display:none">`;

Deno.test({
  name: "terms record: the in-page look on a fixture sign-up page, which it leaves as it was",
  ignore: !(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE")),
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      const p = s.page as any;
      await p.context().route(
        "https://demo.test/**",
        // deno-lint-ignore no-explicit-any
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: HTML }),
      );
      await p.goto("https://demo.test/signup");
      const before = await p.content();
      const w = termsWatch(["demo.test"], undefined, 10_000);
      await w.look(p);
      assertEquals(await p.content(), before);
      const rec = w.record(NEW, true, new Date("2026-12-17T10:00:00Z"))!;
      assertEquals(rec.agreements, [{
        text: "By signing up, you agree to our Terms and Privacy Policy.",
        links: ["https://demo.test/terms", "https://demo.test/privacy"],
      }]);
      assertEquals(rec.boxes, [
        { question: "I agree to the Terms of Service", tickedByDefault: false, required: true, links: [] },
        { question: "Send me marketing emails", tickedByDefault: true, required: false, links: [] },
      ]);
      assertEquals(rec.asked, { card: false, phone: true });
      assert(!JSON.stringify(rec).includes("5551234"));
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
