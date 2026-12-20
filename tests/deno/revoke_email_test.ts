// A delete the site finishes by an emailed confirmation (`revoke.emailConfirm`, decided 2026-12-19). Everything here runs on
// plain data: a fake mail source (rows judged by the real reader's own rules, tools/pw_gmail.ts codeFromRows) and a fake
// page (counted elements, recorded presses). No mailbox, no browser, no site. Placeholder values only.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT } from "./_helpers.ts";
import * as fs from "../../src/core/fs.ts";
import {
  cleanEmailConfirm,
  EMAIL_CONFIRM_PENDING,
  emailConfirmProblems,
  subjectOk,
} from "../../src/core/recipe/email_confirm.ts";
import { type EmailConfirmUi, finishByEmail, type Loc, type MailQuery } from "../../src/playwright/revoke_email.ts";
import { runRevoke } from "../../src/playwright/revoke.ts";
import { codeFromRows, type MailRow } from "../../tools/pw_gmail.ts";
import { revokeMail } from "../../tools/pw_job.ts";
import { senderMatches } from "../../src/extension/replay.ts";
import { ENGINE_FEATURES, publishGate, recipeMinEngine, REVOKE_EMAIL_ENGINE } from "../../src/core/recipe/features.ts";
import { ENGINE } from "../../src/core/resolve.ts";
import { phasesFromRecording, type RecRow } from "../../src/core/recipe/muse_phases.ts";
import { lintPhases } from "../../src/core/recipe/phases.ts";
import { convertV2ToV3 } from "../../src/core/recipe/convert3.ts";
import { pwRevoke } from "../../src/helper/pwjob.ts";
import { startHelper } from "../../src/helper/server.ts";
import { revokeRoute } from "../../src/helper/phase4.ts";
import { Flow } from "../../src/helper/flow.ts";
import { Secret } from "../../src/helper/stores/base.ts";
import { ledgerFor } from "../../src/core/db.ts";
import { WHY_KINDS } from "../../src/core/telemetry.ts";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;
allowTestRoots();
const DOMAINS = ["demo.test", "app.demo.test"];
const PRESS = Date.parse("2026-12-19T10:00:30Z");
const NOW = PRESS + 90_000;
const LINK = "https://app.demo.test/confirm-delete?t=placeholder";

// ------------------------------------------------------------------------------------------ fakes
/** A fake page: what is on it by name, and everything that was done to it, in order. */
function fakePage(
  o: { fields?: number; dialogButtons?: Obj; pageButtons?: Obj; captcha?: boolean; lands?: string } = {},
) {
  const did: string[] = [];
  let at = "https://app.demo.test/keys";
  const loc = (n: () => number, what: string): Loc => ({
    count: () => Promise.resolve(n()),
    click: () => (did.push(`click ${what}`), Promise.resolve()),
    fill: (v: string) => (did.push(`fill ${what} ${v.length} chars`), Promise.resolve()),
  });
  const ui: EmailConfirmUi = {
    url: () => at,
    goto: (u) => {
      did.push(`goto ${new URL(u).origin}${new URL(u).pathname}`);
      at = o.lands ?? u;
      return Promise.resolve();
    },
    wait: () => Promise.resolve(),
    captcha: () => Promise.resolve(!!o.captcha),
    codeFields: () => loc(() => o.fields ?? 0, "code-field"),
    dialogButtons: (name) => loc(() => o.dialogButtons?.[name] ?? 0, `dialog:${name}`),
    pageButtons: (name) => loc(() => o.pageButtons?.[name] ?? 0, `page:${name}`),
  };
  return { ui, did };
}

/** A fake mailbox: the messages in it, read by the rules of the sign-in readers. The code source is the real row judge
 * (codeFromRows); the link source applies the same sender, time and subject rules to one link per message. */
interface Msg extends MailRow {
  link?: string;
}
function mailbox(msgs: Msg[]) {
  const asked: MailQuery[] = [];
  const fresh = (q: MailQuery) =>
    msgs.filter((m) =>
      m.at !== null && m.at >= Math.floor(q.after / 60_000) * 60_000 &&
      m.emails.length > 0 && m.emails.every((e) => senderMatches(e, q.from)) && subjectOk(q.subjectRe, m.subject)
    ).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return {
    asked,
    code: (q: MailQuery) => (asked.push(q), Promise.resolve(codeFromRows(msgs, { ...q, domains: DOMAINS }, NOW))),
    link: (q: MailQuery) => {
      asked.push(q);
      const m = fresh(q)[0];
      return Promise.resolve(m?.link ? { url: m.link } : { reason: "no-email" });
    },
  };
}
const msg = (o: Partial<Msg>): Msg => ({
  emails: ["no-reply@demo.test"],
  name: "",
  subject: "Confirm deletion of your API key",
  snippet: "",
  at: PRESS + 20_000,
  ...o,
});
const ctx = (mail: Obj | null) => ({ domains: DOMAINS, pressedAt: PRESS, mail });
const isPending = (r: Awaited<ReturnType<typeof finishByEmail>>) =>
  !r.done && r.why === EMAIL_CONFIRM_PENDING && r.reason.startsWith(EMAIL_CONFIRM_PENDING);

// ------------------------------------------------------------------------------------------ the link shape
Deno.test("email confirm (link): the one mail after the press is read, its link opened once, on the site's domains", async () => {
  const box = mailbox([msg({ link: LINK })]);
  const p = fakePage();
  const r = await finishByEmail(p.ui, { from: "demo.test", kind: "link" }, ctx(box));
  assertEquals(r, { done: true, how: "link" });
  assertEquals(p.did, ["goto https://app.demo.test/confirm-delete"]);
  assertEquals(box.asked.length, 1);
  assertEquals([box.asked[0].from, box.asked[0].after], ["demo.test", PRESS]); // only this sender, nothing before the press
});

Deno.test("email confirm (link): the page's one button of the recipe's name is pressed once; two, or none, are not", async () => {
  const spec = { from: "demo.test", kind: "link", button: "Confirm deletion" };
  const one = fakePage({ pageButtons: { "Confirm deletion": 1 } });
  assertEquals((await finishByEmail(one.ui, spec, ctx(mailbox([msg({ link: LINK })])))).done, true);
  assertEquals(one.did, ["goto https://app.demo.test/confirm-delete", "click page:Confirm deletion"]);
  for (const n of [0, 2]) {
    const p = fakePage({ pageButtons: { "Confirm deletion": n } });
    const r = await finishByEmail(p.ui, spec, ctx(mailbox([msg({ link: LINK })])));
    assert(isPending(r), JSON.stringify(r));
    assert(!p.did.some((d) => d.startsWith("click")), p.did.join());
  }
});

Deno.test("email confirm (link): an off-domain, http or user-info link is refused and never opened", async () => {
  for (
    const url of [
      "https://evil.test/confirm-delete?t=x",
      "https://demo.test.evil.test/confirm",
      "http://app.demo.test/confirm-delete",
      "https://user:pw@app.demo.test/confirm",
      "https://app.demo.test:8443/confirm",
      "not a url",
    ]
  ) {
    const p = fakePage();
    // a reader that hands back whatever the mail held: the runner judges the link itself, before any navigation
    const r = await finishByEmail(
      p.ui,
      { from: "demo.test", kind: "link" },
      ctx({ link: () => Promise.resolve({ url }) }),
    );
    assert(isPending(r) && /not opened/.test((r as Obj).reason), `${url}: ${JSON.stringify(r)}`);
    assertEquals(p.did, [], url);
    assert(!(r as Obj).reason.includes("evil"), "a reason never carries the link");
  }
  // the reader's own refusal (tools/pw_gmail.ts: link-off-domain) reads the same
  const p = fakePage();
  const r = await finishByEmail(
    p.ui,
    { from: "demo.test", kind: "link" },
    ctx({ link: () => Promise.resolve({ reason: "link-off-domain" }) }),
  );
  assert(isPending(r) && /not opened/.test((r as Obj).reason));
  assertEquals(p.did, []);
});

Deno.test("email confirm (link): a link that lands off the site's domains stops there, its button never pressed", async () => {
  const p = fakePage({ lands: "https://elsewhere.test/login", pageButtons: { Confirm: 1 } });
  const r = await finishByEmail(
    p.ui,
    { from: "demo.test", kind: "link", button: "Confirm" },
    ctx(mailbox([msg({ link: LINK })])),
  );
  assert(isPending(r) && /led off/.test((r as Obj).reason), JSON.stringify(r));
  assertEquals(p.did, ["goto https://app.demo.test/confirm-delete"]);
});

// ------------------------------------------------------------------------------------------ the code shape
Deno.test("email confirm (code): the code is typed into the dialog's one field and its button pressed once", async () => {
  const box = mailbox([msg({ subject: "Your confirmation code", snippet: "Use 482913 to confirm the deletion" })]);
  const p = fakePage({ fields: 1, dialogButtons: { Confirm: 1 } });
  const r = await finishByEmail(p.ui, { from: "demo.test", kind: "code", button: "Confirm" }, ctx(box));
  assertEquals(r, { done: true, how: "code" });
  assertEquals(p.did, ["fill code-field 6 chars", "click dialog:Confirm"]);
  assert(!JSON.stringify(r).includes("482913"));
});

Deno.test("email confirm (code): no single field asking for it means no mail is read at all", async () => {
  for (const fields of [0, 2]) {
    const box = mailbox([msg({ snippet: "482913" })]);
    const p = fakePage({ fields, dialogButtons: { Confirm: 1 } });
    const r = await finishByEmail(p.ui, { from: "demo.test", kind: "code", button: "Confirm" }, ctx(box));
    assert(isPending(r), JSON.stringify(r));
    assertEquals([box.asked.length, p.did.length], [0, 0]);
  }
});

Deno.test("email confirm (code): behind a CAPTCHA no mail is read; without one button the code is not typed", async () => {
  const box = mailbox([msg({ snippet: "482913" })]);
  const cap = fakePage({ fields: 1, dialogButtons: { Confirm: 1 }, captcha: true });
  assert(isPending(await finishByEmail(cap.ui, { from: "demo.test", kind: "code", button: "Confirm" }, ctx(box))));
  assertEquals([box.asked.length, cap.did.length], [0, 0]);
  const two = fakePage({ fields: 1, dialogButtons: { Confirm: 2 } });
  assert(isPending(await finishByEmail(two.ui, { from: "demo.test", kind: "code", button: "Confirm" }, ctx(box))));
  assertEquals(two.did, []);
});

// ------------------------------------------------------------------------------------------ what is never read
Deno.test("email confirm: mail from another sender is ignored, whatever it says", async () => {
  const others = [
    msg({ emails: ["no-reply@evil.test"], snippet: "482913", link: "https://app.demo.test/confirm-delete?t=evil" }),
    msg({ emails: ["no-reply@demo.test.evil.test"], snippet: "482913", link: LINK }),
    msg({ emails: ["no-reply@evil-demo.test"], snippet: "482913", link: LINK }),
    // a thread someone else replied into is spoiled
    msg({ emails: ["no-reply@demo.test", "someone@evil.test"], snippet: "482913", link: LINK }),
  ];
  const code = fakePage({ fields: 1, dialogButtons: { Confirm: 1 } });
  assert(isPending(
    await finishByEmail(code.ui, { from: "demo.test", kind: "code", button: "Confirm" }, ctx(mailbox(others))),
  ));
  assertEquals(code.did, []);
  const link = fakePage();
  assert(isPending(await finishByEmail(link.ui, { from: "demo.test", kind: "link" }, ctx(mailbox(others)))));
  assertEquals(link.did, []);
});

Deno.test("email confirm: mail older than the press, or with another subject, is ignored", async () => {
  const spec = { from: "demo.test", kind: "code", button: "Confirm", subjectRe: "^Confirm deletion" };
  const stale = mailbox([msg({ at: PRESS - 5 * 60_000, snippet: "111111" })]);
  const other = mailbox([msg({ subject: "Your sign-in code", snippet: "222222" })]);
  for (const box of [stale, other]) {
    const p = fakePage({ fields: 1, dialogButtons: { Confirm: 1 } });
    assert(isPending(await finishByEmail(p.ui, spec, ctx(box))));
    assertEquals(p.did, []);
  }
  // the right one beside them is the one that is used
  const both = mailbox([
    msg({ at: PRESS - 5 * 60_000, snippet: "111111" }),
    msg({ subject: "Your sign-in code", snippet: "222222", at: PRESS + 40_000 }),
    msg({ snippet: "333333", at: PRESS + 20_000 }),
  ]);
  const p = fakePage({ fields: 1, dialogButtons: { Confirm: 1 } });
  assertEquals((await finishByEmail(p.ui, spec, ctx(both))).done, true);
  assertEquals(
    codeFromRows([msg({ snippet: "333333" })], {
      from: "demo.test",
      after: PRESS,
      domains: DOMAINS,
      subjectRe: "^Nope",
    }, NOW),
    null,
  );
  assertEquals(subjectOk("^Confirm", "confirm deletion"), true);
  assertEquals(subjectOk("Confirm", "Confirm"), false); // not anchored: not a pattern we run
});

Deno.test("email confirm: no mail within the wait is 'pending', nothing opened, typed or pressed", async () => {
  const link = fakePage();
  const r = await finishByEmail(link.ui, { from: "demo.test", kind: "link" }, ctx(mailbox([])));
  assert(isPending(r) && /no confirmation email arrived/.test((r as Obj).reason), JSON.stringify(r));
  assertEquals(link.did, []);
  const code = fakePage({ fields: 1, dialogButtons: { Confirm: 1 } });
  const c = await finishByEmail(code.ui, { from: "demo.test", kind: "code", button: "Confirm" }, ctx(mailbox([])));
  assert(isPending(c) && /no confirmation code arrived/.test((c as Obj).reason));
  assertEquals(code.did, []);
  // a reader that throws is the same as no mail
  const boom = await finishByEmail(
    fakePage().ui,
    { from: "demo.test", kind: "link" },
    ctx({ link: () => Promise.reject(new Error("x")) }),
  );
  assert(isPending(boom));
});

Deno.test("email confirm: with mail closed by the settings (no reader) nothing is read and the page is not touched", async () => {
  for (
    const [spec, word] of [[{ from: "demo.test", kind: "link" }, "magic_links"], [{
      from: "demo.test",
      kind: "code",
      button: "Confirm",
    }, "email_codes"]] as const
  ) {
    for (const mail of [null, {}]) {
      const p = fakePage({ fields: 1, dialogButtons: { Confirm: 1 } });
      const r = await finishByEmail(p.ui, spec, ctx(mail));
      assert(isPending(r) && (r as Obj).reason.includes(word), JSON.stringify(r));
      assertEquals(p.did, []);
    }
  }
  // the code reader never stands in for the link reader, nor the other way round
  const onlyCode = mailbox([msg({ link: LINK, snippet: "482913" })]);
  assert(
    isPending(await finishByEmail(fakePage().ui, { from: "demo.test", kind: "link" }, ctx({ code: onlyCode.code }))),
  );
  assertEquals(onlyCode.asked.length, 0);
});

Deno.test("revokeMail: readers only as the job's policy allows; no policy, no reader", async () => {
  const args = {
    url: "https://app.demo.test/keys",
    domains: DOMAINS,
    emailConfirm: { from: "demo.test", kind: "link" },
  };
  const raw = (policy?: Obj) => ({ profileEmail: "me@example.org", ...(policy ? { policy } : {}) });
  assertEquals(await revokeMail({}, args, raw()), null);
  assertEquals(await revokeMail({}, args, raw({ email_codes: false, magic_links: false })), null);
  assertEquals(Object.keys((await revokeMail({}, args, raw({ email_codes: true })))!), ["code"]);
  assertEquals(Object.keys((await revokeMail({}, args, raw({ magic_links: true })))!), ["link"]);
  // a recipe without emailConfirm never gets a reader, whatever the settings say
  const { emailConfirm: _e, ...plain } = args;
  assertEquals(await revokeMail({}, plain, raw({ email_codes: true, magic_links: true })), null);
});

// ------------------------------------------------------------------------------------------ the recipe field
const recipe = (emailConfirm: unknown, more: Obj = {}) => ({
  domains: DOMAINS,
  check: {},
  revoke: { rowButton: "Delete", emailConfirm, ...more },
});
const problems = (ec: unknown, more: Obj = {}) => emailConfirmProblems(ec, recipe(ec, more));

Deno.test("emailConfirm lint: the two shapes pass; the sender is a domain of the recipe's own", () => {
  assertEquals(problems({ from: "demo.test", kind: "link" }), []);
  assertEquals(
    problems({ from: "mail.demo.test", kind: "link", since: "press", subjectRe: "^Confirm (?:the )?deletion" }),
    [],
  );
  assertEquals(problems({ from: "demo.test", kind: "code", button: "Confirm" }), []);
  for (
    const bad of [
      "nope",
      { kind: "link" },
      { from: "no-reply@demo.test", kind: "link" }, // never an address
      { from: "demo", kind: "link" },
      { from: "evil.test", kind: "link" }, // off the recipe's domains
      { from: "demo.test", kind: "open" },
      { from: "demo.test", kind: "code" }, // a code needs its button
      { from: "demo.test", kind: "link", subjectRe: "Confirm" }, // not anchored
      { from: "demo.test", kind: "link", subjectRe: "^(?=x)" },
      { from: "demo.test", kind: "link", since: 10 },
      { from: "demo.test", kind: "link", button: "Delete all keys" },
      { from: "demo.test", kind: "link", url: "https://demo.test/x" },
    ]
  ) assert(problems(bad).length > 0, JSON.stringify(bad));
  assert(problems({ from: "demo.test", kind: "link" }, { expire: { option: "Now" } }).length > 0);
  assertEquals(cleanEmailConfirm({ from: "evil.test", kind: "link" }, DOMAINS), null);
  assertEquals(cleanEmailConfirm({ from: "demo.test", kind: "link", note: "n" }, DOMAINS), {
    from: "demo.test",
    kind: "link",
  });
});

Deno.test("emailConfirm: a malformed one is refused by the runner before anything is pressed", async () => {
  const target = (emailConfirm: unknown, more: Obj = {}) => ({
    site: "demo",
    domains: DOMAINS,
    keysPage: "https://app.demo.test/keys",
    revoke: { rowText: "{label}", rowButton: "Delete", emailConfirm, ...more },
  });
  // the page is an empty object: touching it at all would throw
  for (
    const t of [
      target({ from: "evil.test", kind: "link" }),
      target({ from: "demo.test", kind: "code" }),
      target({ from: "demo.test", kind: "link" }, { expire: { option: "Now" } }),
    ]
  ) {
    const r = await runRevoke({} as never, t as never, { label: "ks-test", key: "placeholder" });
    assertEquals([r.status, /nothing was pressed/.test(String(r.reason))], ["refused", true]);
  }
});

Deno.test("emailConfirm: gated at engine 15, so the feed never serves it to an engine that would misread it", () => {
  const r = { site: "demo", revoke: { rowButton: "Delete", emailConfirm: { from: "demo.test", kind: "link" } } };
  assertEquals(recipeMinEngine(r), REVOKE_EMAIL_ENGINE);
  assertEquals(recipeMinEngine({ site: "demo", revoke: { rowButton: "Delete" } }), 1); // unchanged without it
  assert(ENGINE_FEATURES.some((f) => f.engine === 15 && f.paths.includes("revoke.emailConfirm")));
  assert(REVOKE_EMAIL_ENGINE <= ENGINE, "served since ENGINE 15");
  let threw = false;
  try {
    publishGate(r, REVOKE_EMAIL_ENGINE - 1);
  } catch {
    threw = true;
  }
  assert(threw, "a recipe with emailConfirm must not publish under an engine-14 cap");
});

Deno.test("emailConfirm: format 3 has no field for it, so the conversion refuses the delete rather than lose it", () => {
  const v2 = {
    site: "demo",
    domains: DOMAINS,
    steps: [],
    revoke: { rowText: "{label}", rowButton: "Delete", emailConfirm: { from: "demo.test", kind: "link" } },
  };
  const un = convertV2ToV3(v2).unmapped;
  assert(un.some((u) => /emailConfirm/.test(u)), un.join());
});

// ------------------------------------------------------------------------------------------ Muse capture
const L = "ks-muse-ab12cd34";
const P = "app.demo.test/keys";
const st = (o: Partial<RecRow>): RecRow => ({ kind: "step", do: "click", role: "button", page: P, ...o });
const recording = (after: RecRow[]): RecRow[] => [
  { kind: "run", label: L, domain: "demo.test" },
  st({ text: "API Keys", role: "link" }),
  st({ text: "Add Key" }),
  st({ do: "fill", role: "textbox", text: "Name", value: L, el: { tag: "input", name: "name" } }),
  st({ text: "Create Token", creates_key: true }),
  st({ text: "Delete", row: L, el: { tag: "button", inRow: L } }),
  st({ text: "Delete", el: { tag: "button", inDialog: true } }),
  ...after,
  { kind: "done", page: P },
];

Deno.test("muse converter: an email_confirm row becomes revoke.emailConfirm, sender = the site's own domain; it lints", () => {
  const p = phasesFromRecording(recording([{ kind: "email_confirm", wants: "link", page: P }]));
  const ec = (p.revoke as Obj).emailConfirm;
  assertEquals([ec.from, ec.kind, ec.button], ["demo.test", "link", undefined]);
  assert(p.notes.some((n) => /emailed link/.test(n)));
  const head = {
    site: "demo",
    domains: DOMAINS,
    envVar: "DEMO_API_KEY",
    startUrl: `https://${P}`,
    keysPage: `https://${P}`,
    loginPatterns: ["/login"],
    learnedBy: "agent",
    learnedAt: "2026-12-19T00:00:00Z",
    verified: { level: "docs-only", at: "2026-12-19", notes: "starter stub, not proven" },
  };
  const phased = { ...head, phases: { ...p, deleteAccount: { status: "not-mapped" } } };
  delete (phased.phases as Obj).notes;
  assertEquals(lintPhases(phased, "demo"), []);
  // a code: the dialog's confirm is the button the code is sent with
  const c = phasesFromRecording(recording([{ kind: "email_confirm", wants: "code", page: P }]));
  assertEquals([(c.revoke as Obj).emailConfirm.kind, (c.revoke as Obj).emailConfirm.button], ["code", "Delete"]);
  // and a recording without the row is written exactly as before
  assertEquals("emailConfirm" in (phasesFromRecording(recording([])).revoke as Obj), false);
});

// ------------------------------------------------------------------------------------------ the helper
Deno.test("pwRevoke: the mail settings cross to the runner only for a recipe with emailConfirm", async () => {
  const home = await Deno.makeTempDir({ prefix: "keystand-emailrev-" });
  fs.allow(home);
  try {
    await Deno.writeTextFile(
      `${home}/browser.json`,
      JSON.stringify({
        backend: "playwright",
        playwright: {
          profile: "Default",
          at: "2026-12-19T00:00:00Z",
          where: "environment",
          runner: { dir: ROOT, deno: Deno.execPath() },
        },
      }),
    );
    const sent: Obj[] = [];
    const spawn = (_c: string, _a: string[], o: { stdin: string }) => {
      sent.push(JSON.parse(o.stdin));
      return Promise.resolve({
        out: JSON.stringify({
          ok: true,
          data: { revoked: false, unverified: true, emailPending: true, proof: "unverified" },
        }),
        err: "",
        code: 0,
        timedOut: false,
      });
    };
    const policy = { sign_in: true, email_codes: true, magic_links: false, revoke_approval: "trusted", stores: ["x"] };
    const args = { url: "https://app.demo.test/keys", domains: DOMAINS };
    const plain = await pwRevoke(home, args, { spawn, policy });
    const mailed = await pwRevoke(home, {
      ...args,
      emailConfirm: { from: "demo.test", kind: "code", button: "Confirm" },
    }, { spawn, policy });
    assertEquals("policy" in sent[0], false);
    assertEquals([sent[1].policy.email_codes, sent[1].policy.magic_links], [true, false]);
    assert(!("revoke_approval" in sent[1].policy) && !("stores" in sent[1].policy)); // only the sign-in part
    assertEquals([plain.data.emailPending, mailed.data.emailPending], [true, true]);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
});

const HAVE_RECIPES = (() => {
  try {
    Deno.statSync(`${ROOT}/recipes/deepgram.json`);
    return true;
  } catch {
    return false;
  }
})();

async function helperRun(runnerData: Obj, check: boolean | null) {
  const home = await Deno.makeTempDir({ prefix: "keystand-emailrev-" });
  fs.allow(home);
  const kr = `${home}/.keystand`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/config.json`, JSON.stringify({ keychain: false }));
  await Deno.writeTextFile(
    `${kr}/browser.json`,
    JSON.stringify({
      backend: "playwright",
      playwright: {
        profile: "Default",
        at: "2026-12-19T00:00:00Z",
        where: "environment",
        runner: { dir: ROOT, deno: Deno.execPath() },
      },
    }),
  );
  const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}/recipes/deepgram.json`));
  recipe.keysPage = "https://console.deepgram.com/keys";
  recipe.revoke = {
    rowButton: "Delete",
    confirmButton: "Delete key",
    emailConfirm: { from: "deepgram.com", kind: "link" },
  };
  await Deno.writeTextFile(`${kr}/recipes/deepgram.json`, JSON.stringify(recipe));
  const lg = ledgerFor(kr);
  await lg.edit((es: Obj[]) => {
    es.push({
      v: 2,
      id: "a1b2c3d4e5f6",
      site: "deepgram",
      label: "ks-k7f2-demo",
      account: null,
      status: "active",
      origin: "created",
      owner: "yours",
      source: "extension",
      sha256: "0".repeat(64),
      pointers: [],
      createdAt: "2026-12-18T10:00:00Z",
      siteRecord: { confidence: "certain", display: "dg_...wxyz", rowBy: "display" },
    });
  });
  const realRead = Flow.prototype.readKey;
  Flow.prototype.readKey = () => Promise.resolve(new Secret("placeholder-not-a-key"));
  const jobs: Obj[] = [];
  let checks = 0, slept = 0;
  const h = await startHelper({
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${kr}/feed`, bundled: null },
    registry: JSON.parse(await Deno.readTextFile(`${ROOT}/sites/registry.json`)),
    repo: ROOT,
    port: 0,
    pollSeconds: 1,
    ackSeconds: 3,
    jobSeconds: 5,
    approvalSeconds: 1,
    feedEverySeconds: null,
    log: () => {},
    sleep: () => (slept++, Promise.resolve()),
    pwSpawn: (_c: string, _a: string[], o: { stdin: string }) => {
      jobs.push(JSON.parse(o.stdin));
      return Promise.resolve({ out: JSON.stringify(runnerData), err: "", code: 0, timedOut: false });
    },
  });
  // deno-lint-ignore no-explicit-any
  (h as any).verdictFor = () => (checks++, Promise.resolve([check, null]));
  try {
    const [, body] = await revokeRoute(h, { id: "a1b2c3d4e5f6", yes: true, terminal_yes: true });
    const stored = (await lg.load()).find((e: Obj) => e.id === "a1b2c3d4e5f6");
    return { body: body as Obj, stored: stored as Obj, jobs, checks, slept };
  } finally {
    Flow.prototype.readKey = realRead;
    await h.stop();
    (lg as Obj).close?.();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}
const pendingData = {
  ok: true,
  data: { display: "dg_...wxyz", revoked: false, unverified: true, emailPending: true, proof: "unverified" },
};

Deno.test({
  name:
    "helper: pressed, mail not acted on, the key still works => partial email_confirm_pending (not a failure), stores and ledger kept, no recheck wait",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(pendingData, true);
    assertEquals([r.body.status, r.body.action, r.body.reason, r.body.proof, r.stored.status], [
      "partial",
      "revoked-unverified",
      "email_confirm_pending",
      "unverified",
      "active",
    ]);
    assertEquals([r.checks, r.slept, r.jobs.length], [1, 0, 1]); // one check, no waiting it out, one job: nothing retried
    // the job carried the recipe's emailConfirm and the person's mail settings (the defaults: emailed codes on, links off)
    assertEquals(r.jobs[0].args.emailConfirm, { from: "deepgram.com", kind: "link" });
    assertEquals([r.jobs[0].policy.email_codes, r.jobs[0].policy.magic_links], [true, false]);
    assert(Object.hasOwn(WHY_KINDS, "email_confirm_pending"));
  },
});

Deno.test({
  name: "helper: pressed, mail not acted on, no check answer => the same pending answer",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(pendingData, null);
    assertEquals([r.body.reason, r.stored.status], ["email_confirm_pending", "active"]);
  },
});

Deno.test({
  name: "helper: pressed, mail not acted on, but the key already answers 401 => revoked, proof 'check'",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun(pendingData, false);
    assertEquals([r.body.action, r.body.proof, r.stored.status], ["revoked", "check", "revoked"]);
  },
});

Deno.test({
  name: "helper: the emailed confirmation was acted on and the list proves it => revoked as any delete",
  ignore: !HAVE_RECIPES,
  async fn() {
    const r = await helperRun({ ok: true, data: { display: "dg_...wxyz", revoked: true, proof: "list" } }, false);
    assertEquals([r.body.action, r.stored.status], ["revoked", "revoked"]);
  },
});

// ------------------------------------------------------------------------------------------ with method auto
import { revokeAuto } from "../../src/playwright/revoke_auto.ts";
import { whyOfHelper, whyOfReason } from "../../src/core/revoke_why.ts";
import { lintV1 } from "../../src/core/recipe/lint_v1.ts";

Deno.test("method auto: a malformed emailConfirm is refused before anything is pressed (the page is never touched)", async () => {
  const r = await revokeAuto({} as never, "", {
    url: "https://app.demo.test/keys",
    domains: DOMAINS,
    name: "ks-test",
    method: "auto",
    emailConfirm: { from: "evil.test", kind: "link" },
  });
  assert(
    "error" in r && r.errorInfo.kind === "revoke-refused" && /nothing was pressed/.test(r.error),
    JSON.stringify(r),
  );
});

Deno.test("reason codes: a delete waiting on its mail is email-confirm-pending, from the runner and from the helper", () => {
  assertEquals(
    whyOfReason("unverified", "email-confirm-pending: no confirmation email arrived in time"),
    "email-confirm-pending",
  );
  assertEquals(whyOfReason("unverified", "the keys list did not load again"), "proof-unclear");
  assertEquals(whyOfHelper("email_confirm_pending"), "email-confirm-pending");
});

Deno.test("lint: emailConfirm goes with method auto as with named controls, and both gate at engine 15", () => {
  const base = {
    site: "demo",
    domains: DOMAINS,
    envVar: "DEMO_API_KEY",
    startUrl: "https://app.demo.test/keys",
    keysPage: "https://app.demo.test/keys",
    loginPatterns: ["/login"],
    steps: [],
    learnedBy: "agent",
    verified: { level: "docs-only" },
  };
  const about = (rv: Obj) => lintV1({ ...base, revoke: rv }, "demo")[0].filter((e) => /emailConfirm/.test(e));
  assertEquals(about({ method: "auto", rowText: "{label}", emailConfirm: { from: "demo.test", kind: "link" } }), []);
  assertEquals(
    about({ rowText: "{label}", rowButton: "Delete", emailConfirm: { from: "demo.test", kind: "link" } }),
    [],
  );
  assert(about({ method: "auto", rowText: "{label}", emailConfirm: { from: "evil.test", kind: "link" } }).length > 0);
  assertEquals(
    recipeMinEngine({ revoke: { method: "auto", emailConfirm: { from: "demo.test", kind: "link" } } }),
    REVOKE_EMAIL_ENGINE,
  );
});
