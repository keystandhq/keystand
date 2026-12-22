// `revoke.method: "auto"` (decided 2026-12-19 by the maintainer; docs/revoke-simple.md "Method auto") on fake pages in a
// real Chromium (KEYSTAND_PW_CORE; KEYSTAND_PW_ALL=1). Each case says which controls were pressed, in order (every
// click on the page is logged, so "pressed once" and "never pressed" are both read from the log), the answer, and on a
// stop the reason code. Placeholder names only.
import { pwTest } from "./_pw_tier.ts";
import { assertEquals } from "./_assert.ts";
import { launchFresh } from "../../tools/pw_connect.ts";
import { DISPATCHED, revokeRow } from "../../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../../src/playwright/rows.ts";

const HAVE = !!(Deno.env.get("KEYSTAND_PW_CORE") || Deno.env.get("KEYSTAND_PW_LIVE"));
const NAME = "ks-k7f2-autotest";
const OTHER = "production-backend";

interface Opts {
  confirm?: "dialog" | "none" | "native" | "native-other" | "inline" | "popover";
  /** what the confirm dialog says; {name} is our key's name, {other} the other key's */
  dialogText?: string;
  confirmText?: string;
  /** the dialog has a text field: the confirm is disabled until it holds our name ("name") or this word */
  typed?: string;
  box?: boolean;
  menu?: Array<[text: string, act: string]>;
  menuKind?: "role" | "li";
  /** the delete is a DELETE request that names our key; the row stays until a reload */
  request?: boolean;
  /** what a reload shows once the key is gone: the list (default), or a keys page with no row and no "empty" words */
  after?: "list" | "bare" | "spinner" | "back";
  /** the site says so in a toast when the delete is done */
  toast?: boolean;
  /** the list lives at this path only (the keys page shows a link to it) */
  css?: string;
  /** where a menu or dialog is put: a box that was on the page all along (default), or a new box appended straight to
   * <body> each time, the way Radix, MUI and Headless UI portals do */
  portal?: "body";
  /** a tooltip that names the control while the pointer is on it, in a box with no role (the role on a hidden child) */
  radixTip?: boolean;
  toolbar?: boolean;
}
interface Case {
  name: string;
  body: string;
  o?: Opts;
  args?: Record<string, unknown>;
  presses: string[];
  result: string;
}

const tr = (k: string, name: string, mask: string, actions: string) =>
  `<tr data-k="${k}"><td>${name}</td><td>${mask}</td><td>Created 2 days ago</td><td class=act>${actions}</td></tr>`;
const table = (...rows: string[]) =>
  `<table><thead><tr><th scope=col>Name</th><th scope=col>Key</th><th scope=col>Created</th><th scope=col></th></tr></thead><tbody>${
    rows.join("")
  }</tbody></table>`;
const DEL = `<button class=del data-act=ask>Delete</button>`;
const theirs = (actions = DEL) => tr("theirs", OTHER, "sk-...aaaa", actions);
const ours = (actions: string) => tr("ours", NAME, "sk-...zzzz", actions);
const svg = (inner: string, cls = "") =>
  `<svg${cls ? ` class="${cls}"` : ""} width=14 height=14 viewBox="0 0 24 24">${inner}</svg>`;
const TRASH_PATH = `<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>`;
const BLOB = (n: number) => svg(`<path d="M${n} ${n}l5 5l-5 5z"/>`);

function fake(body: string, o: Opts = {}): string {
  return `<!doctype html><title>keys</title><style>${
    o.css ?? ""
  } .pop{position:absolute;top:8px;right:8px;background:#fff} li.mi{cursor:pointer}</style>
<h1>API Keys</h1>${
    o.toolbar
      ? `<div id=bar><label><input type=checkbox id=all> Select all</label><button id=bulk data-act=bulk>Delete selected</button></div>`
      : ""
  }
<main id=main>${body}</main><div id=portal></div>
<script>
const S = ${JSON.stringify({ name: NAME, other: OTHER, ...o })};
const $ = (id) => document.getElementById(id);
const log = (x) => { localStorage.log = (localStorage.log || "") + x + "\\n"; };
const gone = JSON.parse(localStorage.gone || "[]");
const h = (tag, at, ...kids) => { const e = document.createElement(tag); for (const k in (at || {})) { if (k === "on") e.onclick = at[k]; else e.setAttribute(k, at[k]); } e.append(...kids); return e; };
const say = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.replace(/ /g, ".") : "") + ":" + (e.innerText || "").trim().slice(0, 18) + (e.closest("[data-k]") ? "@" + e.closest("[data-k]").dataset.k : "");
document.addEventListener("click", (e) => { const c = e.target.closest("button, a, [role=menuitem], li, input, [data-act]") || e.target; log("click " + say(c)); }, true);
const apply = () => {
  document.querySelectorAll("[data-k]").forEach((r) => { if (gone.includes(r.dataset.k)) r.remove(); });
  if (S.after === "bare" && gone.length) $("main").replaceChildren(h("p", {}, "Manage the API keys of your workspace here."));
};
// "back": the row leaves the page when deleted and is there again on every load (the delete did not hold).
// "spinner": once the key is gone, a load shows a list that never finishes drawing.
if (S.after === "spinner" && gone.length) $("main").replaceChildren(h("p", { "aria-busy": "true", class: "spinner" }, "Loading…"));
else if (S.after !== "back") apply();
let cur = null;
const finish = () => {
  const k = cur;
  if (S.request) { fetch("/api/keys/" + (k === "ours" ? S.name : S.other), { method: "DELETE" }).then(() => { gone.push(k); localStorage.gone = JSON.stringify(gone); }); return; }
  gone.push(k); localStorage.gone = JSON.stringify(gone); apply();
  if (S.toast) { const t = h("div", { role: "status", class: "toast" }, "API key deleted"); document.body.append(t); setTimeout(() => t.remove(), 2500); }
};
const closeAll = () => { $("portal").replaceChildren(); document.querySelectorAll("body > [data-portal]").forEach((e) => e.remove()); };
const put = (x) => { if (S.portal === "body") { const w = h("div", { "data-portal": "" }, h("div", { class: "overlay" }), x); document.body.append(w); } else $("portal").append(x); };
if (S.radixTip) document.addEventListener("mouseover", (e) => {
  const b = e.target.closest && e.target.closest("button[aria-label]");
  document.querySelectorAll("body > [data-tip-box]").forEach((x) => x.remove());
  if (b) document.body.append(h("div", { "data-tip-box": "" }, h("div", { class: "tipbox" }, b.getAttribute("aria-label"), h("span", { role: "tooltip", style: "position:absolute;width:1px;height:1px;overflow:hidden" }, b.getAttribute("aria-label")))));
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { log("escape"); closeAll(); } });
const text = (t) => t.replace("{name}", S.name).replace("{other}", S.other);
const ask = () => {
  const c = S.confirm || "dialog";
  if (c === "none") return finish();
  if (c === "native" || c === "native-other") { const ok = confirm(c === "native" ? "Delete this key?" : "Leave page?"); log("native " + ok); if (ok) finish(); return; }
  if (c === "inline") {
    const cell = document.querySelector('[data-k="' + cur + '"] .act');
    const s = h("span", { class: "sure" }, "Are you sure? ");
    s.append(h("button", { class: "yes", on: () => finish() }, "Yes"), h("button", { class: "no", on: () => s.remove() }, "No"));
    cell.append(s); return;
  }
  const ok = h("button", { id: "cf", on: () => { closeAll(); finish(); } }, S.confirmText || "Delete");
  const box = h("div", c === "popover" ? { class: "pop" } : { role: "dialog", class: "pop" }, h("p", {}, text(S.dialogText || "Delete this key? This cannot be undone.")));
  const need = { typed: !!S.typed, box: !!S.box };
  const sync = () => { ok.disabled = need.typed || need.box; };
  if (S.typed) {
    const want = S.typed === "name" ? S.name : S.typed;
    const inp = h("input", { type: "text", id: "typed" });
    inp.oninput = () => { log("typed " + (inp.value === S.name ? "{name}" : inp.value)); need.typed = inp.value !== want; sync(); };
    box.append(inp);
  }
  if (S.box) {
    const cb = h("input", { type: "checkbox", id: "understand" });
    cb.onchange = () => { need.box = !cb.checked; sync(); };
    box.append(h("label", {}, cb, " I understand this key will stop working"));
  }
  sync();
  box.append(h("button", { id: "cancel", on: closeAll }, "Cancel"), ok);
  put(box);
};
const acts = {
  ask, del: () => finish(), copy: () => {}, edit: () => {},
  bulk: () => { log("BULK"); },
  rename: () => { put(h("div", { role: "dialog", class: "pop" }, h("p", {}, "Rename this key"), h("input", { type: "text" }), h("button", { on: closeAll }, "Cancel"), h("button", { id: "save", on: closeAll }, "Save"))); },
  menu: () => {
    const li = S.menuKind === "li";
    const m = h(li ? "ul" : "div", li ? { class: "pop dropdown" } : { role: "menu", class: "pop" });
    for (const [t, a] of (S.menu || [["Edit", "rename"], ["Delete", "ask"]])) m.append(h(li ? "li" : "div", li ? { class: "mi", on: () => { closeAll(); acts[a](); } } : { role: "menuitem", on: () => { closeAll(); acts[a](); } }, t));
    put(m);
  },
};
document.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => { cur = b.closest("[data-k]") ? b.closest("[data-k]").dataset.k : cur; acts[b.dataset.act](); }));
document.querySelectorAll("[data-hint]").forEach((b) => {
  b.addEventListener("mouseenter", () => { const t = h("div", { role: "tooltip", class: "pop" }, b.dataset.hint); t.id = "tip"; document.body.append(t); });
  b.addEventListener("mouseleave", () => { const t = $("tip"); if (t) t.remove(); });
});
</script>`;
}

const ok = "revoked:list";
const KEBAB = `<button class=kebab aria-haspopup=menu aria-label="Open menu" data-act=menu>${
  svg(`<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>`)
}</button>`;

const CASES: Case[] = [
  {
    name: "a Delete button in a table row, a dialog with Delete: deleted, each pressed once, the other row never",
    body: table(theirs(), ours(DEL)),
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: 'an aria-label only ("Delete API key <name>"), no dialog: deleted, proved by the delete request',
    body: table(
      theirs(`<button class=x aria-label="Delete API key ${OTHER}" data-act=del>${BLOB(1)}</button>`),
      ours(`<button class=x aria-label="Delete API key ${NAME}" data-act=del>${BLOB(1)}</button>`),
    ),
    o: { request: true },
    presses: ["click button.x:@ours"],
    result: "revoked:request",
  },
  {
    name: "an icon-only trash named by its <svg><title>: deleted",
    body: table(
      theirs(),
      ours(`<button class=ic data-act=ask>${svg(`<title>Trash</title><path d="M1 1h9"/>`)}</button>`),
    ),
    presses: ["click button.ic:@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "an icon-only trash known by its class (lucide-trash-2) beside a copy icon: deleted, copy never pressed",
    body: table(
      theirs(),
      ours(
        `<button class=cp data-act=copy>${svg(`<path d="M1 1h2"/>`, "lucide lucide-copy")}</button>` +
          `<button class=ic data-act=ask>${svg(`<path d="M1 1h2"/>`, "lucide lucide-trash-2")}</button>`,
      ),
    ),
    presses: ["click button.ic:@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: 'an icon with no name, a tooltip "Revoke" on hover (a hover is not a press): deleted',
    body: table(
      theirs(),
      ours(
        `<button class=cp data-act=copy data-hint="Copy key">${BLOB(2)}</button>` +
          `<button class=ic data-act=ask data-hint="Revoke">${BLOB(3)}</button>`,
      ),
    ),
    o: { confirmText: "Revoke key", dialogText: "Revoke this key?" },
    presses: ["click button.ic:@ours", "click button#cf:Revoke key"],
    result: ok,
  },
  {
    name: "an icon with no name at all whose path is a known trash shape: deleted",
    body: table(
      theirs(),
      ours(
        `<button class=cp data-act=copy>${
          svg(`<path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1z"/>`)
        }</button><button class=ic data-act=ask>${svg(TRASH_PATH)}</button>`,
      ),
    ),
    presses: ["click button.ic:@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "three icons with no name, none of a known shape: two-controls, nothing pressed",
    body: table(
      theirs(),
      ours(
        `<button class=a data-act=copy>${BLOB(4)}</button><button class=b data-act=edit>${
          BLOB(5)
        }</button><button class=c data-act=ask>${BLOB(6)}</button>`,
      ),
    ),
    presses: [],
    result: "error:step-failed:two-controls",
  },
  {
    name:
      "a kebab (aria-haspopup), a portal menu with Edit / Delete: the item outside the row is pressed, because our press opened it",
    body: table(theirs(KEBAB), ours(KEBAB)),
    presses: ["click button.kebab:@ours", "click div:Delete", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "a control drawn only while the pointer is over the row (hover-revealed): deleted",
    body: table(theirs(KEBAB), ours(KEBAB)),
    o: { css: "tr .kebab{display:none} tr:hover .kebab{display:inline-block}" },
    presses: ["click button.kebab:@ours", "click div:Delete", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: 'statsig: a control named "ThreeDot", its items plain <li>s in another layer: deleted',
    body: table(
      theirs(`<button class=td aria-label="ThreeDot" data-act=menu>${BLOB(7)}</button>`),
      ours(`<button class=td aria-label="ThreeDot" data-act=menu>${BLOB(7)}</button>`),
    ),
    o: { menuKind: "li", menu: [["Edit", "rename"], ["Delete Key", "ask"]] },
    presses: ["click button.td:@ours", "click li.mi:Delete Key", "click button#cf:Delete"],
    result: ok,
  },
  {
    name:
      'mux: an icon-only row button with no name in the last cell, a menu item "Revoke", a confirm "Revoke": deleted',
    body: table(
      theirs(`<button class=more data-act=menu>${BLOB(8)}</button>`),
      ours(`<button class=more data-act=menu>${BLOB(8)}</button>`),
    ),
    o: { menu: [["Revoke", "ask"]], confirmText: "Revoke", dialogText: "Revoke this access token?" },
    presses: ["click button.more:@ours", "click div:Revoke", "click button#cf:Revoke"],
    result: ok,
  },
  {
    name:
      'vapi: a row button "Delete API Key", its dialog in a portal appended straight to <body>, confirm "Delete API Key": deleted',
    body: table(theirs(), ours(`<button class=del data-act=ask>Delete API Key</button>`)),
    o: { portal: "body", confirmText: "Delete API Key", dialogText: "Are you sure you want to delete this API key?" },
    presses: ["click button.del:Delete API Key@ours", "click button#cf:Delete API Key"],
    result: ok,
  },
  {
    name:
      'ultravox: "Key options" (aria-label, a Radix-style tooltip on hover), a menu appended straight to <body> with "Revoke", a dialog there with "Revoke key": deleted',
    body: table(theirs(), ours(`<button class=kebab aria-label="Key options" data-act=menu>${BLOB(4)}</button>`)),
    o: {
      portal: "body",
      radixTip: true,
      menu: [["Revoke", "ask"]],
      confirmText: "Revoke key",
      dialogText: "Revoke this API key? Apps using it will stop working.",
    },
    presses: ["click button.kebab:@ours", "click div:Revoke", "click button#cf:Revoke key"],
    result: ok,
  },
  {
    name: "a menu with Delete and Delete all: Delete is pressed, Delete all never",
    body: table(theirs(KEBAB), ours(KEBAB)),
    o: { menu: [["Delete all keys", "bulk"], ["Delete", "ask"]] },
    presses: ["click button.kebab:@ours", "click div:Delete", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: 'an inline confirm inside the row ("Are you sure? Yes / No"): Yes is pressed',
    body: table(theirs(), ours(DEL)),
    o: { confirm: "inline" },
    presses: ["click button.del:Delete@ours", "click button.yes:Yes@ours"],
    result: ok,
  },
  {
    name: "a popover confirm with no dialog role: its one delete button is pressed",
    body: table(theirs(), ours(DEL)),
    o: { confirm: "popover", confirmText: "Yes, delete" },
    presses: ["click button.del:Delete@ours", "click button#cf:Yes, delete"],
    result: ok,
  },
  {
    name: "a typed confirm that wants our key's name: typed into the dialog's one field, then confirmed",
    body: table(theirs(), ours(DEL)),
    o: { typed: "name", dialogText: "To confirm, type the name of the key below." },
    presses: ["click button.del:Delete@ours", "typed {name}", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "a typed confirm that quotes a word (type DELETE): that word is typed, letters only",
    body: table(theirs(), ours(DEL)),
    o: { typed: "DELETE", dialogText: "This cannot be undone. Type DELETE to confirm." },
    presses: ["click button.del:Delete@ours", "typed DELETE", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: 'an "I understand" box in the delete dialog is ticked, then the confirm pressed',
    body: table(theirs(), ours(DEL)),
    o: { box: true },
    presses: ["click button.del:Delete@ours", "click input#understand:", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "a native confirm our press opened that asks about a delete is answered OK",
    body: table(theirs(), ours(DEL)),
    o: { confirm: "native" },
    presses: ["click button.del:Delete@ours", "native true"],
    result: ok,
  },
  {
    name: 'a native prompt that is not a delete question ("Leave page?") is answered Cancel, and the revoke stops',
    body: table(theirs(), ours(DEL)),
    o: { confirm: "native-other" },
    presses: ["click button.del:Delete@ours", "native false"],
    result: "error:step-failed:native-prompt",
  },
  {
    name: "a dialog that names another key that is on the list: another-keys-row, closed, nothing confirmed",
    body: table(theirs(), ours(DEL)),
    o: { dialogText: "Delete {other}? This cannot be undone." },
    presses: ["click button.del:Delete@ours", "escape"],
    result: "error:revoke-refused:another-keys-row",
  },
  {
    name: "hyperbolic: a dialog that shows our key's mask in another format is still ours: deleted",
    body: table(theirs(), ours(DEL)),
    o: { dialogText: "Delete key sk-••••••••zzzz? This cannot be undone." },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "our row has no control and the row beside it has one: opener-not-found, the neighbour never pressed",
    body: table(theirs(), ours("")),
    presses: [],
    result: "error:step-failed:opener-not-found",
  },
  {
    name: "a list built from plain boxes (no table): our box is the row, its Delete is pressed, the other box's never",
    body:
      `<div class=list><div class=item data-k=theirs><span>${OTHER}</span><span>sk-...aaaa</span><span class=act>${DEL}</span></div>` +
      `<div class=item data-k=ours><span>${NAME}</span><span>sk-...zzzz</span><span class=act>${DEL}</span></div></div>`,
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name:
      "the row's one unnamed control opens a rename dialog, not a delete: Escape, opener-not-found, no second press",
    body: table(
      theirs(`<button class=q data-act=rename>${BLOB(9)}</button>`),
      ours(`<button class=q data-act=rename>${BLOB(9)}</button>`),
    ),
    presses: ["click button.q:@ours", "escape"],
    result: "error:step-failed:opener-not-found",
  },
  {
    name: "two rows show our name cut to its random part: a tie, nothing pressed",
    body: table(theirs(), tr("ours", "ks-k7f2-…", "sk-...zzzz", DEL), tr("twin", "ks-k7f2-…", "sk-...yyyy", DEL)),
    presses: [],
    result: "error:match-tie:two-rows",
  },
  {
    name: "only another key's row that merely starts like ours: a low-probability match asks, nothing pressed",
    body: table(tr("theirs", "keystand-demo-key-2", "sk-...aaaa", DEL)),
    args: { name: "keystand-demo-key" },
    presses: [],
    result: "error:confirm-match:approval-needed",
  },
  {
    name: 'a select-all box and a "Delete selected" toolbar are never touched; our row\'s own Delete is used',
    body: table(
      tr("theirs", `<input type=checkbox class=sel> ${OTHER}`, "sk-...aaaa", DEL),
      tr("ours", `<input type=checkbox class=sel> ${NAME}`, "sk-...zzzz", DEL),
    ),
    o: { toolbar: true },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "a regenerate button is never a delete: a row with only Regenerate stops with opener-not-found",
    body: table(
      theirs(),
      ours(`<button class=rg data-act=del>Regenerate</button><button class=rs data-act=del>Reset</button>`),
    ),
    presses: [],
    result: "error:step-failed:opener-not-found",
  },
  {
    name: 'proof: a design system whose real buttons carry a "skeleton" class (Bitrise) is not a page still loading',
    body: `<button class="button skeleton">Set up</button><button class="button skeleton">New token</button>` +
      table(ours(DEL)),
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: 'proof: a reload that draws a keys page with no row and no "empty" words proves nothing: pressed, unverified',
    body: table(ours(DEL)),
    o: { after: "bare" },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: "unverified:proof-unclear",
  },
  {
    name: "verify (revoke.verify, Muse's own check): the list page loaded again, drawn, our key absent: the list proof",
    body: table(ours(DEL)),
    o: { after: "bare" },
    args: {
      verify: [{ action: "goto", path: "/keys" }, { action: "wait-list-drawn" }, {
        action: "expect-absent",
        text: "{label}",
      }],
    },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "verify: the row left the page and is there again when the list is loaded: still-there, never called deleted",
    body: table(theirs(), ours(DEL)),
    o: { after: "back" },
    args: {
      verify: [{ action: "goto", path: "/keys" }, { action: "wait-list-drawn" }, {
        action: "expect-absent",
        text: "{label}",
      }],
    },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: "error:step-failed:still-there",
  },
  {
    name: "verify: the list never draws after the load: no proof, pressed, unverified",
    body: table(theirs(), ours(DEL)),
    o: { after: "spinner" },
    args: {
      verify: [{ action: "goto", path: "/keys" }, { action: "wait-list-drawn" }, {
        action: "expect-absent",
        text: "{label}",
      }],
    },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: "unverified:proof-unclear",
  },
  {
    name: 'verify: a toast alone ("API key deleted") is not a proof: pressed, unverified',
    body: table(ours(DEL)),
    o: { after: "bare", toast: true },
    args: { verify: [{ action: "expect-text", text: "API key deleted" }] },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: "unverified:proof-unclear",
  },
  {
    name: "verify: the toast, then the list loaded again without our key, one row fewer: the list proof",
    body: table(theirs(), ours(DEL)),
    o: { toast: true },
    args: {
      verify: [
        { action: "expect-text", text: "API key deleted" },
        { action: "reload" },
        { action: "wait-list-drawn" },
        { action: "expect-count-drops" },
        { action: "expect-absent" },
      ],
    },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: ok,
  },
  {
    name: "verify: words the page never showed: the check does not hold, pressed, unverified",
    body: table(theirs(), ours(DEL)),
    args: {
      verify: [{ action: "expect-text", text: "Key revoked for good" }, { action: "reload" }, {
        action: "expect-absent",
      }],
    },
    presses: ["click button.del:Delete@ours", "click button#cf:Delete"],
    result: "unverified:proof-unclear",
  },
  {
    name: "one method per recipe: method auto with a named control is refused, nothing pressed",
    body: table(theirs(), ours(DEL)),
    args: { rowButton: "Delete" },
    presses: [],
    result: "error:revoke-refused:refused",
  },
];

pwTest({
  name: "revoke auto: fake pages (icon-only, hover, menus, confirms, typed, box, native, refusals, proof)",
  ignore: !HAVE,
  async fn(t) {
    const only = Deno.env.get("KEYSTAND_AUTO_ONLY");
    const dir = await Deno.makeTempDir({ prefix: "keystand-pw-" });
    const s = await launchFresh(dir);
    const engine = (await loadEngineSource())!;
    try {
      // deno-lint-ignore no-explicit-any
      const ctx = (s.page as any).context();
      let i = 0;
      for (const c of CASES) {
        const host = `auto${i++}.test`;
        if (only && !c.name.includes(only)) continue;
        // deno-lint-ignore no-explicit-any
        await ctx.route(`https://${host}/**`, (r: any) => {
          if (r.request().method() === "DELETE") {
            return r.fulfill({ status: 200, contentType: "application/json", body: "{}" });
          }
          return r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fake(c.body, c.o) });
        });
        await t.step(c.name, async () => {
          const page = await ctx.newPage();
          try {
            const before = DISPATCHED.named;
            const out = await revokeRow(page, engine, {
              url: `https://${host}/keys`,
              domains: [host],
              name: NAME,
              method: "auto",
              ...(c.args ?? {}),
            });
            assertEquals(DISPATCHED.named, before, "the named method never runs for a method auto job");
            const presses = String(await page.evaluate(() => localStorage.getItem("log")).catch(() => "") ?? "")
              .split("\n").filter(Boolean);
            // deno-lint-ignore no-explicit-any
            const o = out as any;
            const result = "error" in o
              ? `error:${o.errorInfo.kind}:${o.errorInfo.why}`
              : o.revoked
              ? `revoked:${o.proof}`
              : o.unverified
              ? `unverified:${o.why}`
              : `not:${o.alreadyGone ? "already-gone" : ""}`;
            assertEquals({ presses, result }, { presses: c.presses, result: c.result }, JSON.stringify(o));
          } finally {
            await page.close().catch(() => {});
          }
        });
      }
    } finally {
      await s.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  },
});
