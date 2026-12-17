import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { checkKey } from "../../tools/pw_check.ts";
import { codeFromRows } from "../../tools/pw_gmail.ts";
import { getKey } from "../../tools/pw_get.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const fake = (status: number) =>
  ((_u: unknown, _i: unknown) => Promise.resolve(new Response(null, { status }))) as unknown as typeof fetch;

Deno.test("playwright check: 2xx valid, 401/403 invalid, others unknown, off-domain refused; the key goes only in the named header", async () => {
  const recipe = {
    domains: ["api.x.com"],
    check: { url: "https://api.x.com/v1/me", header: "Authorization", value: "Bearer {key}" },
  };
  assertEquals(await checkKey(recipe, "k", fake(200)), "valid");
  assertEquals(await checkKey(recipe, "k", fake(401)), "invalid");
  assertEquals(await checkKey(recipe, "k", fake(500)), "unknown");
  assertEquals(await checkKey({ domains: ["api.x.com"] }, "k", fake(200)), "none");
  assertEquals(
    await checkKey({ ...recipe, check: { ...recipe.check, url: "https://evil.com/v1/me" } }, "k", fake(200)),
    "unknown",
  );
  let seen: RequestInit | undefined, seenUrl = "";
  await checkKey(
    recipe,
    "sk-secret",
    ((u: string, i: RequestInit) => {
      seen = i;
      seenUrl = u;
      return Promise.resolve(new Response(null, { status: 200 }));
    }) as unknown as typeof fetch,
  );
  assertEquals((seen!.headers as Record<string, string>).Authorization, "Bearer sk-secret");
  assert(!seenUrl.includes("sk-secret"));
});

Deno.test("playwright check: a POST body goes with its content type (JSON, or a form when the recipe says so)", async () => {
  const sent = async (extra: Record<string, string>) => {
    let h: Record<string, string> = {};
    await checkKey(
      { domains: ["api.x.com"], check: { url: "https://api.x.com/v1/e", header: "Authorization", ...extra } },
      "k",
      ((_u: string, i: RequestInit) => {
        h = i.headers as Record<string, string>;
        return Promise.resolve(new Response(null, { status: 200 }));
      }) as unknown as typeof fetch,
    );
    return h["Content-Type"];
  };
  assertEquals(await sent({ method: "POST", body: "{}" }), "application/json");
  assertEquals(await sent({ method: "POST", body: "a=1", bodyType: "form" }), "application/x-www-form-urlencoded");
  assertEquals(await sent({}), undefined);
});

Deno.test("playwright gmail: the newest message from the sender, within the window, that carries a code", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  const row = (name: string, subject: string, snippet: string, minAgo: number | null) => ({
    emails: [`no-reply@${name}.com`],
    name,
    subject,
    snippet,
    at: minAgo === null ? null : now - minAgo * 60_000,
  });
  const rows = [
    row("vercel", "Your Vercel security code", "Your code is 482913. It expires soon", 2),
    row("vercel", "Your Vercel security code", "Your code is 111111", 40), // too old
    row("other", "Code 999999", "x", 1), // other sender
  ];
  assertEquals(codeFromRows(rows, { from: "vercel", since: 5 }, now), "482913");
  assertEquals(codeFromRows(rows, { from: "vercel", since: 1 }, now), null);
  assertEquals(codeFromRows(rows, { from: "nobody", since: 5 }, now), null);
  const mail = (email: string, name: string, code: string) => ({
    emails: [email],
    name,
    subject: `Your code is ${code}`,
    snippet: "",
    at: now - 1000,
  });
  // the display name never counts, nor a look-alike domain
  for (const e of ["x@evil.example", "x@example.com.evil.example", "x@evil-example.example"]) {
    assertEquals(codeFromRows([mail(e, "example", "111222")], { from: "example.com", since: 5 }, now), null, e);
    assertEquals(codeFromRows([mail(e, "example.com", "111222")], { from: "example.com", since: 5 }, now), null, e);
  }
  assertEquals(
    codeFromRows([mail("a@mail.example.com", "x", "111222")], { from: "example.com", since: 5 }, now),
    "111222",
  );
  // two different matching senders: no guess
  const two = [mail("a@example.com", "a", "111222"), mail("b@example.com", "b", "333444")];
  assertEquals(codeFromRows(two, { from: "example.com", since: 5 }, now), null);
});

const HTML = `<!doctype html><title>Keys</title><button id=open>Create API Key</button>
<div id=dlg style="display:none"><input name="keyName"><button role="combobox" data-state="closed" id=cb>No expiration</button>
<div role="listbox" id=lb style="display:none"><div role=option id=o30>30 days (Jan 14)</div></div><button id=submit>Submit</button></div><div id=out></div>
<script>const $=(i)=>document.getElementById(i);
$('open').onclick=()=>{$('dlg').style.display='block'};
$('cb').onclick=()=>{$('lb').style.display='block';$('cb').setAttribute('data-state','open')};
$('o30').onclick=()=>{$('lb').style.display='none';$('cb').setAttribute('data-state','closed');$('cb').textContent='30 days'};
$('submit').onclick=()=>{$('dlg').style.display='none';$('out').innerHTML='<p>key: <code>gsk_'+'Qq1Ww2Ee3Rr4Tt5Yy6Uu7Ii8Oo9Pp0Aa'+'</code></p>'};</script>`;

Deno.test({
  name:
    "playwright get: canary stops at the create button; --yes mints, checks and hands the key to the delivery once; the result holds no key",
  ignore: !HAVE,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const session = await launchFresh(dir);
    try {
      // deno-lint-ignore no-explicit-any
      await (session.page as any).context().route(
        "https://console.groq.com/**",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: HTML }),
      );
      const delivered: string[] = [];
      const deliver = (_s: string, _l: string, k: string) => {
        delivered.push(k);
        return Promise.resolve({ ok: true });
      };
      const base = {
        site: "groq",
        label: "ks-test-groq",
        mode: "fresh" as const,
        session,
        deliver,
        fetchFn: fake(200),
      };
      const c = await getKey({ ...base, mint: false });
      assertEquals(c.status, "canary-ok");
      assertEquals(delivered.length, 0);
      const m = await getKey({ ...base, mint: true });
      assertEquals(m.status, "minted");
      assertEquals(m.check, "valid");
      assertEquals(m.delivered, true);
      assertEquals(delivered.length, 1);
      assert(delivered[0].startsWith("gsk_"));
      assert(!JSON.stringify(m).includes("Qq1Ww2Ee3"));
    } finally {
      await session.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
    assert(ROOT.length > 0);
  },
});

Deno.test("an emailed code is never looked for without a sender: Gmail is not even opened", async () => {
  const { emailCodeReader } = await import("../../tools/pw_gmail.ts");
  let opened = 0;
  const read = emailCodeReader(() => {
    opened++;
    throw new Error("opened");
  }, "() => null");
  for (const q of [{}, { from: "" }, { from: "  " }]) if (await read(q) !== null) throw new Error("expected null");
  if (opened) throw new Error("Gmail was opened");
});

Deno.test("pw_get hands the key over with the prefix of the recipe that made it, none included", async () => {
  const { addArgs } = await import("../../tools/pw_get.ts");
  assertEquals(addArgs("acme", "l", ""), ["add", "acme", "--label", "l", "--prefix", "", "--stdin", "--json"]);
  assertEquals(addArgs("acme", "l", "ak_").slice(4, 6), ["--prefix", "ak_"]);
  assertEquals(addArgs("acme", "l"), ["add", "acme", "--label", "l", "--stdin", "--json"]);
});

Deno.test("pw check: a GraphQL 200 that says Not Authorized is not a working key", async () => {
  const { checkKey } = await import("../../tools/pw_check.ts");
  const recipe = {
    domains: ["example.test"],
    check: { url: "https://api.example.test/graphql/v2", header: "Authorization", method: "POST", body: "{}" },
  };
  const answer = (body: unknown) => (() => Promise.resolve(Response.json(body))) as typeof fetch;
  const ask = (body: unknown) => checkKey(recipe, "placeholder", answer(body));
  const got = [
    await ask({ data: { me: { id: "1" } } }),
    await ask({ errors: [{ message: "Not Authorized" }], data: null }),
    await ask({ errors: [{ message: "upstream timed out" }], data: null }),
  ];
  if (got.join() !== "valid,invalid,unknown") throw new Error(got.join());
});

Deno.test("pw welcome: nothing is pressed on a waitlist or access application", async () => {
  const { answerWelcome } = await import("../../tools/pw_get.ts");
  let pressed = 0;
  const press = { first: () => ({ click: () => (pressed++, Promise.resolve()) }) };
  const page = {
    url: () => "https://app.example.test/waiting_room",
    waitForTimeout: () => Promise.resolve(),
    evaluate: () => Promise.resolve("We need more information to approve your account. Submit"),
    getByText: () => press,
    getByRole: () => press,
  };
  // deno-lint-ignore no-explicit-any
  const did = await answerWelcome(page as any, ["example.test"], "someone@example.test");
  if (pressed || did.join() !== "stopped: a waitlist or access application") throw new Error(`${pressed} ${did}`);
});

Deno.test("pw gmail: a code is taken only from a sender on the recipe's own domains", () => {
  const now = Date.now();
  const rows = [{ emails: ["noreply@other.example"], name: "", subject: "Your code 111222", snippet: "", at: now }];
  assertEquals(codeFromRows(rows, { from: "other.example", domains: ["app.kimi.test"] }, now), null);
  assertEquals(codeFromRows(rows, { from: "other.example", domains: ["app.other.example"] }, now), "111222");
});
