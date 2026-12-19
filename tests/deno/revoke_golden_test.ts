// Backward compatibility of the recipe-named revoke (runRevoke) across the change that added `revoke.method: "auto"`
// (decided 2026-12-19): for every revoke shape in use by a shipped recipe, the same presses in the same order, and the
// same answer, as on the commit before auto. The golden file (tests/fixtures/revoke_golden/presses.json) was written on
// that parent commit (KEYSTAND_GOLDEN_WRITE=1) by this same test, which uses nothing the change added.
// Fake pages in a real Chromium (KEYSTAND_PW_CORE; KEYSTAND_PW_ALL=1). Placeholder names only.
import { pwTest } from "./_pw_tier.ts";
import { assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const WRITE = Deno.env.get("KEYSTAND_GOLDEN_WRITE") === "1";
const GOLDEN = new URL("../fixtures/revoke_golden/presses.json", import.meta.url);
const NAME = "ks-k7f2-golden";

interface Shape {
  /** the sites whose shipped recipe has this shape (docs only) */
  sites: string;
  opener: "named" | "selector";
  menu?: boolean;
  typed?: boolean;
  openVia?: boolean;
  confirm: "dialog" | "none" | "native" | "overlay" | "inline";
  goneStatus?: boolean;
  /** the recipe's revoke block for this page */
  revoke: Record<string, unknown>;
  site?: string;
  host?: string;
}

const OVERLAY = "Delete this API key? This will remove access for all apps and integrations that use this key.";
const SHAPES: Record<string, Shape> = {
  "named+menu+dialog": {
    sites: "airtable anthropic cal cartesia …",
    opener: "named",
    menu: true,
    confirm: "dialog",
    revoke: { rowButton: "More", menuItem: "Delete", confirmButton: "Delete key" },
  },
  "named+dialog": {
    sites: "agnes bfl braintrust cohere …",
    opener: "named",
    confirm: "dialog",
    revoke: { rowButton: "Delete", confirmButton: "Delete key" },
  },
  "named+typed+dialog": {
    sites: "agentmail algolia apify clerk honeycomb langsmith",
    opener: "named",
    typed: true,
    confirm: "dialog",
    revoke: { rowButton: "Delete", confirmValue: NAME, confirmButton: "Delete key" },
  },
  "selector+dialog": {
    sites: "groq hyperbolic mistral speechmatics voyage zai",
    opener: "selector",
    confirm: "dialog",
    revoke: { rowButtonSelector: "button.trash", confirmButton: "Delete key" },
  },
  "named+menu+typed+dialog": {
    sites: "assemblyai friendli resend supabase-publishable supabase-secret",
    opener: "named",
    menu: true,
    typed: true,
    confirm: "dialog",
    revoke: { rowButton: "More", menuItem: "Delete", confirmValue: NAME, confirmButton: "Delete key" },
  },
  "selector+menu+dialog": {
    sites: "axiom posthog xata",
    opener: "selector",
    menu: true,
    confirm: "dialog",
    revoke: { rowButtonSelector: "button.trash", menuItem: "Delete", confirmButton: "Delete key" },
  },
  "named+openVia+dialog": {
    sites: "e2b laminar llamacloud",
    opener: "named",
    openVia: true,
    confirm: "dialog",
    revoke: { rowButton: "Delete", openVia: "API Keys", confirmButton: "Delete key" },
  },
  "overlay": {
    sites: "deepgram",
    opener: "named",
    confirm: "overlay",
    site: "deepgram",
    host: "console.deepgram.com",
    revoke: { rowButton: "Delete", overlayConfirm: OVERLAY, confirmButton: "Delete key" },
  },
  "goneStatus": {
    sites: "lumalabs",
    opener: "named",
    confirm: "dialog",
    goneStatus: true,
    revoke: { rowButton: "Delete", confirmButton: "Delete key", goneStatus: "Revoked" },
  },
  "menu+openVia": {
    sites: "mixedbread",
    opener: "named",
    menu: true,
    openVia: true,
    confirm: "dialog",
    revoke: { rowButton: "More", menuItem: "Delete", openVia: "API Keys", confirmButton: "Delete key" },
  },
  "selector+typed": {
    sites: "novita",
    opener: "selector",
    typed: true,
    confirm: "dialog",
    revoke: { rowButtonSelector: "button.trash", confirmValue: NAME, confirmButton: "Delete key" },
  },
  "selector+menu+typed": {
    sites: "pinecone",
    opener: "selector",
    menu: true,
    typed: true,
    confirm: "dialog",
    revoke: { rowButtonSelector: "button.trash", menuItem: "Delete", confirmValue: NAME, confirmButton: "Delete key" },
  },
  "menu+goneStatus+openVia": {
    sites: "runway",
    opener: "named",
    menu: true,
    openVia: true,
    confirm: "dialog",
    goneStatus: true,
    revoke: {
      rowButton: "More",
      menuItem: "Delete",
      openVia: "API Keys",
      confirmButton: "Delete key",
      goneStatus: "Revoked",
    },
  },
  "no-confirm": {
    sites: "smallest",
    opener: "named",
    confirm: "none",
    revoke: { rowButton: "Delete" },
  },
  "selector+menu+openVia": {
    sites: "trigger-dev",
    opener: "selector",
    menu: true,
    openVia: true,
    confirm: "dialog",
    revoke: { rowButtonSelector: "button.trash", menuItem: "Delete", openVia: "API Keys", confirmButton: "Delete key" },
  },
  "native": {
    sites: "weatherapi",
    opener: "named",
    confirm: "native",
    revoke: { rowButton: "Delete", nativeConfirm: "Are you sure you want to delete this key" },
  },
  "inline": {
    sites: "(engine 14 inlineConfirm)",
    opener: "named",
    confirm: "inline",
    revoke: { rowButton: "Delete", confirmButton: "Yes", inlineConfirm: true },
  },
};

/** A keys page of one shape. Every click, typed value and native prompt is written to localStorage.log in order. */
function fake(s: Shape): string {
  const opener = s.opener === "selector"
    ? `<button class="op trash" type=button><svg width=12 height=12><rect width=12 height=12></rect></svg></button>`
    : `<button class=op type=button${s.menu ? " aria-haspopup=menu" : ""}>${s.menu ? "More" : "Delete"}</button>`;
  const row = (k: string, name: string, mask: string) =>
    `<tr data-k="${k}"><td>${name}</td><td>${mask}</td><td class=st>Active</td><td class=act>${opener}</td></tr>`;
  return `<!doctype html><title>keys</title><h1>Console</h1>
${s.openVia ? `<a href="#" id=nav>API Keys</a>` : ""}
<div id=list${s.openVia ? ' style="display:none"' : ""}>
<table><thead><tr><th scope=col>Name</th><th scope=col>Key</th><th scope=col>Status</th><th scope=col></th></tr></thead>
<tbody>${row("theirs", "production", "sk-...aaaa")}${row("ours", NAME, "sk-...zzzz")}</tbody></table></div>
<div id=menu role=menu style="display:none;position:absolute;top:10px;right:10px"><div role=menuitem id=mi-edit>Edit</div><div role=menuitem id=mi-del>Delete</div></div>
<div id=dlg role=dialog style="display:none"><p>Delete this key?</p>${
    s.typed ? `<input type=text id=typed>` : ""
  }<button id=cancel type=button>Cancel</button><button id=cf type=button${
    s.typed ? " disabled" : ""
  }>Delete key</button></div>
<div id=ov style="display:none;position:fixed;top:40px;left:40px;background:#fff;padding:8px"></div>
<script>
const S = ${JSON.stringify({ confirm: s.confirm, gone: !!s.goneStatus, name: NAME, overlay: OVERLAY, menu: !!s.menu })};
const $ = (id) => document.getElementById(id);
const log = (x) => { localStorage.log = (localStorage.log || "") + x + "\\n"; };
const gone = JSON.parse(localStorage.gone || "[]");
const say = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.className && typeof e.className === "string" ? "." + e.className.replace(/ /g, ".") : "") + ":" + (e.innerText || "").trim().slice(0, 16) + (e.closest("tr") ? "@" + e.closest("tr").dataset.k : "");
document.addEventListener("click", (e) => log("click " + say(e.target.closest("button, a, [role=menuitem]") || e.target)), true);
const btn = (text, cls, fn) => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.className = cls; b.onclick = fn; return b; };
if ($("nav")) $("nav").onclick = (e) => { e.preventDefault(); $("list").style.display = "block"; };
const apply = () => document.querySelectorAll("tr[data-k]").forEach((r) => {
  if (!gone.includes(r.dataset.k)) return;
  if (S.gone) { r.querySelector(".st").textContent = "Revoked"; } else r.remove();
});
apply();
let cur = null;
const finish = () => { gone.push(cur); localStorage.gone = JSON.stringify(gone); apply(); };
const ask = () => {
  if (S.confirm === "none") return finish();
  if (S.confirm === "native") { const ok = confirm("Are you sure you want to delete this key?"); log("native " + ok); if (ok) finish(); return; }
  if (S.confirm === "inline") {
    const cell = document.querySelector('tr[data-k="' + cur + '"] .act');
    const y = btn("Yes", "yes", () => finish());
    const n = btn("No", "no", () => { y.remove(); n.remove(); });
    cell.append(y, n); return;
  }
  if (S.confirm === "overlay") {
    const o = $("ov"); o.replaceChildren();
    const p = document.createElement("p"); p.textContent = S.overlay;
    o.append(p, btn("Cancel", "ovc", () => { o.style.display = "none"; }), btn("Delete key", "ovd", () => { o.style.display = "none"; o.replaceChildren(); finish(); }));
    o.style.display = "block"; return;
  }
  $("dlg").style.display = "block";
};
document.querySelectorAll("tr[data-k] button.op").forEach((b) => b.onclick = () => {
  cur = b.closest("tr").dataset.k;
  if (S.menu) $("menu").style.display = "block"; else ask();
});
$("mi-del").onclick = () => { $("menu").style.display = "none"; ask(); };
$("mi-edit").onclick = () => { $("menu").style.display = "none"; };
if ($("typed")) $("typed").oninput = () => { log("typed " + ($("typed").value === S.name ? "{name}" : $("typed").value)); $("cf").disabled = $("typed").value !== S.name; };
$("cf").onclick = () => { $("dlg").style.display = "none"; finish(); };
$("cancel").onclick = () => { $("dlg").style.display = "none"; };
</script>`;
}

pwTest({
  name:
    "golden: every revoke shape a shipped recipe uses presses the same controls in the same order as before method auto",
  ignore: !HAVE,
  async fn(t) {
    const golden: Record<string, unknown> = WRITE ? {} : JSON.parse(await Deno.readTextFile(GOLDEN));
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    const engine = (await loadEngineSource())!;
    try {
      // deno-lint-ignore no-explicit-any
      const ctx = (s.page as any).context();
      let i = 0;
      for (const [name, shape] of Object.entries(SHAPES)) {
        const host = shape.host ?? `shape${i++}.test`;
        const domain = host.split(".").slice(-2).join(".");
        await ctx.route(
          `https://${host}/**`,
          // deno-lint-ignore no-explicit-any
          (r: any) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fake(shape) }),
        );
        await t.step(name, async () => {
          const page = await ctx.newPage();
          try {
            const out = await revokeRow(page, engine, {
              url: `https://${host}/keys`,
              domains: [domain],
              name: NAME,
              ...(shape.site ? { site: shape.site } : {}),
              ...shape.revoke,
            });
            const presses = String(await page.evaluate(() => localStorage.getItem("log")).catch(() => "") ?? "")
              .split("\n").filter(Boolean);
            // deno-lint-ignore no-explicit-any
            const o = out as any;
            const got = {
              presses,
              result: "error" in o
                ? `error:${o.errorInfo.kind}:${String(o.error).slice(0, 80)}`
                : `${o.revoked ? "revoked" : o.unverified ? "unverified" : o.alreadyGone ? "already-gone" : "not"}:${
                  o.proof ?? ""
                }:${o.by ?? ""}`,
            };
            if (WRITE) golden[name] = got;
            else assertEquals(got, golden[name]);
          } finally {
            await page.close().catch(() => {});
          }
        });
      }
      if (WRITE) {
        await Deno.mkdir(new URL("./", GOLDEN), { recursive: true });
        await Deno.writeTextFile(GOLDEN, JSON.stringify(golden, null, 2) + "\n");
      }
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
