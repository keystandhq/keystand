// The Muse recorder in a real browser (KEYSTAND_PW_LIVE=1 or KEYSTAND_PW_CORE=...); skipped otherwise.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { launchFresh } from "../../tools/pw_connect.ts";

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
  tr.innerHTML = '<td>${LABEL}</td><td><code>${FAKE}</code></td><td>Key ending in Q9ZX</td><td>${
  "\u2022".repeat(8)
}W7KP</td><td><button id=delours>Delete</button></td>';
  rows.appendChild(tr); tr.querySelector('button').onclick = (e) => del(e.target); };
agree.onchange = () => { closeacct.disabled = !agree.checked; };
</script>`;

Deno.test({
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
      assertEquals(ev.map((e) => e.kind), ["click", "effect"]);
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
