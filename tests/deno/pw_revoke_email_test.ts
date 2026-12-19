// A delete finished by an emailed confirmation (`revoke.emailConfirm`) in a real Chromium on a stand-in page
// (KEYSTAND_PW_CORE; KEYSTAND_PW_ALL=1), for both delete methods: the recipe's named controls and method auto. The mail
// is a fake source handed in as the reader (no mailbox). The stand-in site keeps the key until its emailed link is opened
// (or its emailed code is typed): the row stays listed after Delete is confirmed. Placeholder names only.
import { pwTest } from "./_pw_tier.ts";
import { assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const NAME = "ks-k7f2-mailtest";
// deno-lint-ignore no-explicit-any
type Any = any;

/** The keys list. Delete, then "Delete token" in a dialog, only asks for the delete: `pending` is set and the row stays.
 * With `code`, the dialog then asks for the emailed code and deletes when it is right. /confirm-delete deletes. */
const page = (code: boolean) =>
  `<!doctype html><title>keys</title><h1>API tokens</h1>
<table><thead><tr><th scope=col>Name</th><th scope=col>Token</th><th scope=col></th></tr></thead><tbody id=tb></tbody></table>
<div id=portal></div>
<script>
const log = (x) => { localStorage.log = (localStorage.log || "") + x + "\\n"; };
const names = () => ["production-backend", ...(localStorage.gone ? [] : ["${NAME}"])];
if (location.pathname.startsWith("/confirm-delete")) {
  if (localStorage.pending) { localStorage.gone = "1"; log("link opened"); }
  document.body.innerHTML = "<h1>Token deleted</h1><p>The API token was deleted.</p>";
} else {
  for (const n of names()) {
    const tr = document.createElement("tr");
    tr.innerHTML = "<td>" + n + "</td><td>tok_...zz</td><td><button>Delete</button></td>";
    tr.querySelector("button").onclick = () => {
      log("delete " + n);
      const d = document.createElement("div");
      d.setAttribute("role", "dialog");
      d.innerHTML = "<p>Delete the token " + n + "?</p><button id=yes>Delete token</button><button>Cancel</button>";
      d.querySelector("#yes").onclick = () => {
        log("confirm " + n);
        localStorage.pending = "1";
        d.innerHTML = ${
    code
      ? `"<p>Enter the code we emailed you to confirm deleting this token.</p><input type=text id=c><button id=send>Confirm</button>"; d.querySelector("#send").onclick = () => { log("code sent"); if (d.querySelector("#c").value === "482913") { localStorage.gone = "1"; location.reload(); } };`
      : `"<p>Check your email to confirm the deletion of this token.</p>";`
  }
      };
      document.getElementById("portal").append(d);
    };
    document.getElementById("tb").append(tr);
  }
}
</script>`;

interface Case {
  name: string;
  method: "named" | "auto";
  code?: boolean;
  /** what the fake mail source answers (null: no reader at all, the settings keep mail closed) */
  mail: ((host: string) => Any) | null;
  log: string[];
  result: string;
}
const link = (host: string) => ({
  link: () => Promise.resolve({ url: `https://${host}/confirm-delete?t=placeholder` }),
});
const CASES: Case[] = [
  {
    name: "named, link: the emailed link is opened once and the reloaded list proves the delete",
    method: "named",
    mail: link,
    log: [`delete ${NAME}`, `confirm ${NAME}`, "link opened"],
    result: "revoked list",
  },
  {
    name: "auto, link: the same, with no control named by the recipe",
    method: "auto",
    mail: link,
    log: [`delete ${NAME}`, `confirm ${NAME}`, "link opened"],
    result: "revoked list",
  },
  {
    name: "named, code: the emailed code is typed into the dialog and sent once",
    method: "named",
    code: true,
    mail: () => ({ code: () => Promise.resolve("482913") }),
    log: [`delete ${NAME}`, `confirm ${NAME}`, "code sent"],
    result: "revoked list",
  },
  {
    name: "auto, code: the same",
    method: "auto",
    code: true,
    mail: () => ({ code: () => Promise.resolve("482913") }),
    log: [`delete ${NAME}`, `confirm ${NAME}`, "code sent"],
    result: "revoked list",
  },
  {
    name: "named, no mail arrives: pressed once, pending, nothing more pressed",
    method: "named",
    mail: () => ({ link: () => Promise.resolve({ reason: "no-email" }) }),
    log: [`delete ${NAME}`, `confirm ${NAME}`],
    result: "pending email-confirm-pending",
  },
  {
    name: "auto, mail closed by the settings: pressed once, pending",
    method: "auto",
    mail: null,
    log: [`delete ${NAME}`, `confirm ${NAME}`],
    result: "pending email-confirm-pending",
  },
  {
    name: "named, the emailed link is off the site's domains: not opened, pending",
    method: "named",
    mail: () => ({ link: () => Promise.resolve({ url: "https://elsewhere.test/confirm-delete?t=placeholder" }) }),
    log: [`delete ${NAME}`, `confirm ${NAME}`],
    result: "pending email-confirm-pending",
  },
];

pwTest({
  name:
    "revoke.emailConfirm in a browser: link and code, both methods; no mail, mail closed and an off-domain link are pending",
  ignore: !HAVE,
  async fn(t) {
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    const engine = (await loadEngineSource())!;
    try {
      const ctx = (s.page as Any).context();
      let i = 0;
      for (const c of CASES) {
        const host = `mail${i++}.test`;
        await ctx.route(
          `https://${host}/**`,
          (r: Any) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: page(!!c.code) }),
        );
        await t.step(c.name, async () => {
          const p = await ctx.newPage();
          try {
            const out: Any = await revokeRow(p, engine, {
              url: `https://${host}/keys`,
              domains: [host],
              name: NAME,
              emailConfirm: c.code ? { from: host, kind: "code", button: "Confirm" } : { from: host, kind: "link" },
              ...(c.method === "auto"
                ? { method: "auto" }
                : { rowButton: "Delete", confirmButton: "Delete token", simple: true } as Any),
            }, { mail: c.mail ? c.mail(host) : null });
            await p.goto(`https://${host}/keys`).catch(() => {});
            const log = String(await p.evaluate(() => localStorage.getItem("log") ?? "")).trim().split("\n");
            const result = out.revoked
              ? `revoked ${out.proof}`
              : out.emailPending
              ? `pending ${out.why}`
              : `error ${out.errorInfo?.why ?? out.error}`;
            assertEquals({ log, result }, { log: c.log, result: c.result }, JSON.stringify(out));
          } finally {
            await p.close().catch(() => {});
          }
        });
      }
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
