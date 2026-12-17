// The Muse recorder in a real browser (KEYSTAND_PW_LIVE=1 or KEYSTAND_PW_CORE=...); skipped otherwise.
import { pwTest } from "./_pw_tier.ts";
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { keyReader } from "../../tools/muse/check.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const LABEL = "ks-muse-ab12";
const FAKE = "fake0123456789".repeat(2) + "ab";
const HTML = `<!doctype html><meta charset=utf-8><title>Keys</title><h1>API Keys</h1>
<input id=name placeholder="Name"><button id=add>Add key</button>
<table><tbody id=rows><tr><td>Production</td><td><button id=delprod>Delete</button></td></tr></tbody></table>
<label><input type=checkbox id=agree> I agree</label><button id=closeacct disabled>Close My Account</button>
<script>
window.asked = [];
window.confirm = (m) => { asked.push(m); return false; }; // the browser's own popup: here, a person saying Cancel
let msg = 'Delete this API key?';
const del = (b) => { if (confirm(msg)) b.closest('tr').remove(); };
delprod.onclick = () => del(delprod);
add.onclick = () => { const tr = document.createElement('tr');
  tr.innerHTML = '<td>${LABEL}</td><td><code>${FAKE}</code></td><td>Key ending in Q9ZX</td><td>ks_Hd7Qm...</td><td>${
  "\u2022".repeat(8)
}W7KP</td><td><button id=delours>Delete</button></td>';
  rows.appendChild(tr); tr.querySelector('button').onclick = (e) => del(e.target); };
agree.onchange = () => { closeacct.disabled = !agree.checked; };
</script>`;

pwTest({
  name: "muse recorder: the row, what each click changed, and OK only for deleting the test key",
  ignore: !HAVE,
  async fn() {
    const js = (await Deno.readTextFile(`${ROOT}/tools/muse/recorder.js`)).replace(
      "__KS_LABEL__",
      JSON.stringify(LABEL),
    );
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir, { headless: true });
    try {
      // deno-lint-ignore no-explicit-any
      const p = s.page as any;
      await p.context().route(
        "https://muse.test/**",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: HTML }),
      );
      await p.goto("https://muse.test/keys");
      let raw = "";
      const poll = async () => {
        const out: string = await p.evaluate(js);
        raw += out;
        // deno-lint-ignore no-explicit-any
        return JSON.parse(out) as any[];
      };
      const act = async (f: () => Promise<unknown>) => {
        await f();
        await p.waitForTimeout(1400);
        return await poll();
      };
      await poll();

      let ev = await act(() => p.click("#add"));
      assertEquals(ev.map((e) => e.kind).filter((k) => k !== "question"), ["click", "effect"]);
      assert(!raw.includes("Hd7Qm"), "nor the first characters of a masked key");
      assert(ev[1].changed.rowsAdded[0].includes(LABEL));

      // someone else's row: the recorder does not answer, the popup stays the browser's (Cancel here)
      ev = await act(() => p.click("#delprod"));
      let click = ev.find((e) => e.kind === "click");
      assertEquals([click.row.text, click.row.isTestKey, click.sameName], ["Production Delete", false, 2]);
      assertEquals(ev.find((e) => e.kind === "popup").answered, "left to the browser");
      assertEquals(await p.locator("#rows tr").count(), 2);

      // our row, but the popup is about something bigger: not answered
      await p.evaluate("msg = 'Delete all API keys on this account?'");
      ev = await act(() => p.click("#delours"));
      assertEquals(ev.find((e) => e.kind === "popup").answered, "left to the browser");
      assertEquals(await p.locator("#rows tr").count(), 2);

      // our row, the right popup: answered OK, and the row going is recorded
      await p.evaluate("msg = 'Delete this API key?'");
      ev = await act(() => p.click("#delours"));
      click = ev.find((e) => e.kind === "click");
      assertEquals(click.row.isTestKey, true);
      assertEquals(ev.find((e) => e.kind === "popup").answered, "ok");
      assert(ev.find((e) => e.kind === "effect").changed.rowsRemoved[0].includes(LABEL));
      assertEquals(await p.locator("#rows tr").count(), 1);

      // a greyed-out button that a tick enables
      ev = await act(() => p.click("#agree"));
      assertEquals(ev.find((e) => e.kind === "effect").changed.enabled, ["Close My Account"]);

      assert(!raw.includes(FAKE), "a key value must never be recorded");
      assert(!/Q9ZX|W7KP/.test(raw), "not even a key's last characters");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

const ASKS = `<!doctype html><meta charset=utf-8><title>Welcome</title><h1>Create your account</h1>
<div class="cookie-banner" style="position:fixed;bottom:0">We use cookies to track you. <button>Accept all</button><button id=reject>Reject</button></div>
<form onsubmit="return false">
 <fieldset><legend>How big is your team?</legend>
  <label><input type=radio name=size value=1> Just me</label>
  <label><input type=radio name=size value=2 id=team> 2-10 people</label></fieldset>
 <label>Where did you hear about us?
  <select id=src><option>Pick one</option><option>Twitter</option><option>A friend</option></select></label>
 <label><input type=checkbox id=news checked required> Send me product news and offers from partners</label>
 <label><input type=checkbox id=tos required> I am 18 or older and accept the <a href="https://asks.test/terms?ref=abc">Terms</a></label>
 <label>Company <input id=company placeholder="Company name"></label>
 <p>By continuing you agree to our <a href="https://asks.test/privacy">Privacy Policy</a> and to model training on your data.</p>
 <button id=toast>Save</button><button id=warn>Continue</button>
</form>
<script>
toast.onclick = () => { const t = document.createElement('div'); t.setAttribute('role','status');
  t.textContent = 'Heads up: free keys expire after 30 days'; document.body.appendChild(t); setTimeout(() => t.remove(), 700); };
warn.onclick = () => alert('Your trial ends in 14 days');
</script>`;

pwTest({
  name: "muse recorder: questions, pre-ticked boxes, agreements, banners, short-lived toasts and alerts",
  ignore: !HAVE,
  async fn() {
    const js = (await Deno.readTextFile(`${ROOT}/tools/muse/recorder.js`)).replace(
      "__KS_LABEL__",
      JSON.stringify(LABEL),
    );
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir, { headless: true });
    try {
      // deno-lint-ignore no-explicit-any
      const p = s.page as any;
      await p.context().route(
        "https://asks.test/**",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: ASKS }),
      );
      p.on("dialog", (d: any) => d.accept());
      await p.goto("https://asks.test/signup");
      // deno-lint-ignore no-explicit-any
      const all: any[] = [];
      const poll = async () => void all.push(...JSON.parse(await p.evaluate(js)));
      await poll();
      const find = (f: (e: any) => boolean) => all.find(f);

      // on screen, nobody has touched anything
      const banner = find((e) => e.kind === "seen" && e.what === "cookies");
      assertEquals(banner?.buttons, ["Accept all", "Reject"]);
      const size = find((e) => e.kind === "question" && e.question === "How big is your team?");
      assertEquals([size?.type, size?.options], ["radio", ["Just me", "2-10 people"]]);
      const src = find((e) => e.kind === "question" && e.type === "select");
      assertEquals(src?.options, ["Pick one", "Twitter", "A friend"]);
      assert(src?.question.startsWith("Where did you hear about us?"));
      const news = find((e) => e.kind === "question" && /product news/.test(e.question));
      assertEquals([news?.ticked, news?.required], [true, true]);
      const tos = find((e) => e.kind === "question" && /18 or older/.test(e.question));
      assertEquals([tos?.ticked, tos?.links], [false, ["https://asks.test/terms"]]);
      assert(find((e) => e.kind === "question" && e.type === "text" && e.question === "Company"));
      const fine = find((e) => e.kind === "seen" && e.what === "agreement");
      assert(/model training on your data/.test(fine?.text));
      assertEquals(fine?.links, ["https://asks.test/privacy"]);

      // gone again long before the next poll
      await p.click("#toast");
      await p.waitForTimeout(1600);
      await poll();
      assert(find((e) => e.kind === "seen" && /free keys expire after 30 days/.test(e.text)), "short-lived toast");

      await p.click("#warn");
      await p.waitForTimeout(300);
      await poll();
      assertEquals(find((e) => e.kind === "popup" && e.type === "alert")?.text, "Your trial ends in 14 days");

      // what was answered, but never what was typed
      await p.click("#team");
      await p.selectOption("#src", { label: "A friend" });
      await p.click("#news");
      await p.fill("#company", "Sekrit Holdings");
      await p.waitForTimeout(300);
      await poll();
      const answers = all.filter((e) => e.kind === "answer").map((e) => `${e.question} = ${e.answer}`);
      assert(answers.includes("How big is your team? = 2-10 people"), answers.join(" | "));
      assert(answers.some((a) => /Where did you hear.* = A friend$/.test(a)), answers.join(" | "));
      assert(answers.some((a) => /product news.* = unticked$/.test(a)), answers.join(" | "));
      assert(!JSON.stringify(all).includes("Sekrit"), "typed text is never recorded");

      // each thing once, however many times we poll
      const n = all.length;
      await poll();
      await poll();
      assertEquals(all.length, n);
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

const ONCE = `<!doctype html><meta charset=utf-8><title>Keys</title><h1>API Keys</h1>
<table><tbody><tr><td>${LABEL}</td><td>
 <button id=edit><svg class="lucide lucide-pencil" width=16 height=16></svg></button>
 <button id=bin><svg class="lucide lucide-trash-2" width=16 height=16></svg></button></td></tr></tbody></table>
<div role=dialog id=other><h2>Invite a teammate</h2><input value="${"invite9".repeat(5)}"></div>
<div role=dialog id=shown hidden><h2>Create API Key</h2><p>Your new API key has been created. Copy it now.</p>
 <input readonly value="${FAKE}"><button>Copy</button></div>`;

pwTest({
  name: "muse recorder: which icon was clicked in the row, and a key shown once in a dialog",
  ignore: !HAVE,
  async fn() {
    const js = (await Deno.readTextFile(`${ROOT}/tools/muse/recorder.js`)).replace(
      "__KS_LABEL__",
      JSON.stringify(LABEL),
    );
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir, { headless: true });
    try {
      // deno-lint-ignore no-explicit-any
      const p = s.page as any;
      await p.context().route(
        "https://once.test/**",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: ONCE }),
      );
      await p.goto("https://once.test/keys");
      await p.evaluate(js);
      await p.click("#bin");
      // deno-lint-ignore no-explicit-any
      const click = (JSON.parse(await p.evaluate(js)) as any[]).find((e) => e.kind === "click");
      assertEquals(click.row.isTestKey, true);
      assertEquals(click.row.button, { index: 1, of: 2 });
      assert(click.icon.includes("lucide-trash-2"), click.icon);

      // not while only some other dialog is open, and only once the site says the key was created
      assertEquals(await p.evaluate(keyReader(LABEL)), "");
      await p.evaluate("shown.hidden = false");
      assertEquals(await p.evaluate(keyReader(LABEL)), FAKE);
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});

const COPY = `<!doctype html><meta charset=utf-8><title>Keys</title><h1>API Keys</h1>
<input id=search placeholder="L"><input id=team placeholder="Enter team name">
<table><tbody><tr><td>${LABEL}</td><td>fc-&hellip;</td><td><button id=copy>Copy</button></td></tr></tbody></table>
<script>
const s = 'Latest news in AI'; let n = 1;
setInterval(() => { n = n % s.length + 1; search.placeholder = s.slice(0, n); }, 90);
copy.onclick = () => navigator.clipboard.writeText('${FAKE}').catch(() => {});
</script>`;

pwTest({
  name: "muse recorder: a placeholder that types itself is not a question, and a copied key is read for the check",
  ignore: !HAVE,
  async fn() {
    const js = (await Deno.readTextFile(`${ROOT}/tools/muse/recorder.js`)).replace(
      "__KS_LABEL__",
      JSON.stringify(LABEL),
    );
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir, { headless: true });
    try {
      // deno-lint-ignore no-explicit-any
      const p = s.page as any;
      await p.context().route(
        "https://copy.test/**",
        (r: any) => r.fulfill({ status: 200, contentType: "text/html", body: COPY }),
      );
      await p.goto("https://copy.test/keys");
      let raw = "";
      for (let i = 0; i < 9; i++) {
        raw += await p.evaluate(js);
        await p.waitForTimeout(450);
      }
      assert(raw.includes("Enter team name"), "a placeholder that holds still is still a question");
      assert(!/"question":"L/.test(raw), raw);

      assertEquals(await p.evaluate(keyReader(LABEL)), "");
      await p.click("#copy");
      raw += await p.evaluate(js);
      assertEquals(await p.evaluate(keyReader(LABEL)), FAKE);
      assert(!raw.includes(FAKE), "a copied key is never in the recording");
      assert(!(await p.evaluate("JSON.stringify(sessionStorage)")).includes(FAKE), "nor in the page's storage");
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
